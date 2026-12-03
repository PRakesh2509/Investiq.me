from __future__ import annotations

import hashlib
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.models.schemas import MarketSessionPhase
from app.workers import QuantOrchestrator
from providers.groww import (
    AllowlistedGrowwClient,
    AllowlistedGrowwFeedClient,
    GrowwAuthManager,
    GrowwDataValidator,
    GrowwInstrumentsService,
    GrowwLiveFeedClient,
    GrowwMarketScheduler,
    GrowwOptionChainService,
    ProhibitedGrowwEndpointError,
    assert_allowed_groww_url,
    next_groww_daily_expiry_ist,
)

IST = ZoneInfo("Asia/Kolkata")


def test_strict_personal_data_allowlist_blocks_all_account_and_order_endpoints():
    # Allowed market-data paths
    assert assert_allowed_groww_url("https://api.groww.in/v1/live-data/quote")
    assert assert_allowed_groww_url("https://api.groww.in/v1/option-chain/exchange/NSE/underlying/NIFTY")
    assert assert_allowed_groww_url("https://api.groww.in/v1/historical/candles")
    assert assert_allowed_groww_url("https://growwapi-assets.groww.in/instruments/instrument.csv")

    # Deprecated endpoints blocked
    with pytest.raises(ProhibitedGrowwEndpointError):
        assert_allowed_groww_url("https://api.groww.in/v1/historical/candle/range")

    # Personal holdings/positions/funds/profile/orders/trades strictly blocked
    for bad in (
        "https://api.groww.in/v1/holdings/user",
        "https://api.groww.in/v1/positions/user",
        "https://api.groww.in/v1/user/detail",
        "https://api.groww.in/v1/margins/detail/user",
        "https://api.groww.in/v1/order/create",
        "https://api.groww.in/v1/order/trades/123",
    ):
        with pytest.raises(ProhibitedGrowwEndpointError):
            assert_allowed_groww_url(bad)

    class DummySdk:
        EXCHANGE_NSE = "NSE"

        def get_quote(self, **_kw):
            return {"ltp": 100}

        def get_holdings_for_user(self):
            raise AssertionError("Should never execute")

        def get_user_profile(self):
            raise AssertionError("Should never execute")

        def get_positions_for_user(self):
            raise AssertionError("Should never execute")

        def place_order(self, **_kw):
            raise AssertionError("Should never execute")

    guarded = AllowlistedGrowwClient(DummySdk())
    assert guarded.EXCHANGE_NSE == "NSE"
    assert guarded.get_quote()["ltp"] == 100
    for forbidden_method in ("get_holdings_for_user", "get_user_profile", "get_positions_for_user", "place_order"):
        with pytest.raises(ProhibitedGrowwEndpointError):
            getattr(guarded, forbidden_method)()

    class DummyFeed:
        def subscribe_index_value(self, *_a):
            return True

        def subscribe_fno_order_updates(self, *_a):
            raise AssertionError("Should never execute")

        def subscribe_fno_position_updates(self, *_a):
            raise AssertionError("Should never execute")

    gfeed = AllowlistedGrowwFeedClient(DummyFeed())
    assert gfeed.subscribe_index_value([]) is True
    for forbidden_feed in ("subscribe_fno_order_updates", "subscribe_fno_position_updates"):
        with pytest.raises(ProhibitedGrowwEndpointError):
            getattr(gfeed, forbidden_feed)()


def test_groww_auth_expiry_masking_and_approval_tracking():
    # Before 06:00 IST -> expires same day 06:00 IST; after 06:00 IST -> expires next day 06:00 IST
    t_early = datetime(2026, 12, 3, 5, 15, tzinfo=IST)
    exp_early = next_groww_daily_expiry_ist(t_early)
    assert exp_early == datetime(2026, 12, 3, 6, 0, tzinfo=IST)

    t_day = datetime(2026, 12, 3, 10, 0, tzinfo=IST)
    exp_day = next_groww_daily_expiry_ist(t_day)
    assert exp_day == datetime(2026, 12, 4, 6, 0, tzinfo=IST)

    auth = GrowwAuthManager(
        api_key="groww_secret_api_key_abcdef1234",
        api_secret="groww_api_secret_xyz9876",
    )
    status = auth.get_status()
    assert status["auth_mode"] == "API_KEY_SECRET_DAILY_APPROVAL"
    assert status["personal_data_access"] == "BLOCKED_BY_ALLOWLIST"
    # Never expose raw secrets in status JSON
    assert "abcdef1234" not in str(status) or "..." in str(status["masked_api_key"])
    assert "groww_api_secret_xyz9876" not in str(status)

    auth.mark_auth_failure("Daily approval required for groww_secret_api_key_abcdef1234", status_code=403)
    s2 = auth.get_status()
    assert s2["auth_status"] == "SUBSCRIPTION_REQUIRED"
    assert "groww_secret_api_key_abcdef1234" not in (s2["last_error"] or "")
    assert "[REDACTED]" in (s2["last_error"] or "")


def test_groww_validator_rejects_invalid_duplicate_out_of_order_crossed_and_stale():
    val = GrowwDataValidator(max_live_age_seconds=90.0)
    t0 = datetime(2026, 12, 3, 10, 0, 0, tzinfo=IST)
    t1 = t0 + timedelta(seconds=2)

    # Null / zero price
    bad = val.validate_tick(instrument="NIFTY", exchange="NSE", segment="CASH", ltp=0.0, now=t0)
    assert bad.validation_status == "INVALID"

    # Crossed bid/ask
    crossed = val.validate_tick(instrument="NIFTY", exchange="NSE", segment="FNO", ltp=150.0, bid=152.0, ask=151.0, now=t0)
    assert crossed.validation_status == "INVALID"

    # Valid tick at t1
    ok = val.validate_tick(instrument="NIFTY", exchange="NSE", segment="CASH", ltp=24650.5, exchange_timestamp=t1, now=t1)
    assert ok.validation_status == "VALID"

    # Duplicate tick at exact same t1 and price
    dup = val.validate_tick(instrument="NIFTY", exchange="NSE", segment="CASH", ltp=24650.5, exchange_timestamp=t1, now=t1)
    assert dup.validation_status == "DUPLICATE"

    # Out-of-order tick at earlier t0
    ooo = val.validate_tick(instrument="NIFTY", exchange="NSE", segment="CASH", ltp=24640.0, exchange_timestamp=t0, now=t1)
    assert ooo.validation_status == "OUT_OF_ORDER"

    # Stale detection when disconnected or old timestamp
    stale_status, _ = val.classify_freshness(t0, now=t0 + timedelta(minutes=25), market_open=True)
    assert stale_status == "STALE"
    disc_status, _ = val.classify_freshness(t0, now=t0 + timedelta(seconds=5), market_open=True, feed_disconnected=True)
    assert disc_status == "STALE"


def test_groww_option_chain_parser_and_live_feed_ingest():
    auth = GrowwAuthManager()
    val = GrowwDataValidator()
    inst = GrowwInstrumentsService(auth)
    oc_svc = GrowwOptionChainService(auth, inst, val)
    feed = GrowwLiveFeedClient(auth, inst, val)

    parsed = oc_svc.parse_option_chain_payload(
        raw={
            "underlying_ltp": 24600.0,
            "strikes": {
                "24600": {
                    "CE": {
                        "ltp": 145.5,
                        "open_interest": 1200000,
                        "prev_oi": 1000000,
                        "volume": 50000,
                        "bid_price": 145.0,
                        "ask_price": 146.0,
                        "trading_symbol": "NIFTY26DEC24600CE",
                        "greeks": {"iv": 13.8, "delta": 0.52, "gamma": 0.0012, "theta": -11.4, "vega": 9.8, "rho": 0.14},
                    },
                    "PE": {
                        "ltp": 132.0,
                        "open_interest": 1350000,
                        "prev_oi": 1150000,
                        "volume": 62000,
                        "bid_price": 131.5,
                        "ask_price": 132.5,
                        "trading_symbol": "NIFTY26DEC24600PE",
                        "greeks": {"iv": 14.4, "delta": -0.48, "gamma": 0.0012, "theta": -10.9, "vega": 9.8, "rho": -0.13},
                    },
                }
            },
        },
        underlying="NIFTY",
        expiry_date="2026-12-10",
        market_open=True,
    )
    assert parsed is not None
    assert len(parsed["contracts"]) == 2
    ce = parsed["contracts"][0]
    assert ce.provider_iv == 13.8
    assert ce.provider_rho == 0.14

    ticks = feed.ingest_feed_snapshot(
        index_map={"NSE": {"CASH": {"NIFTY": {"value": 24612.25, "tsInMillis": int(datetime.now(IST).timestamp() * 1000) + 1500}}}},
        market_open=True,
    )
    assert len(ticks) == 1
    assert ticks[0].ltp == 24612.25


@pytest.mark.asyncio
async def test_market_scheduler_premarket_regular_and_holiday_phases():
    auth = GrowwAuthManager()
    inst = GrowwInstrumentsService(auth)
    sched = GrowwMarketScheduler(auth, inst)

    # Republic Day holiday -> idle
    res_hol = await sched.step(
        active_underlyings=["NIFTY"],
        now=datetime(2026, 1, 26, 11, 0, tzinfo=IST),
    )
    assert res_hol == "HOLIDAY_OR_WEEKEND_IDLE"

    # Regular session tick
    called = []

    async def _tick():
        called.append(True)

    res_reg = await sched.step(
        active_underlyings=["NIFTY"],
        live_tick_fn=_tick,
        now=datetime(2026, 12, 3, 11, 0, tzinfo=IST),
    )
    assert res_reg == "LIVE_MARKET_CYCLE"
    assert len(called) == 1


def test_ipo_and_groww_status_endpoints_never_expose_secrets():
    cfg = Settings(
        GROWW_API_KEY="my_groww_api_key_secret_9999",
        GROWW_API_SECRET="my_groww_api_secret_8888",
        REDIS_URL="",
        DATABASE_URL="",
    )
    app = create_app(enable_background_loops=False, settings=cfg)
    with TestClient(app) as client:
        st = client.get("/api/groww/status").json()
        assert st["ok"] is True
        assert st["groww"]["personal_data_access"] == "BLOCKED_BY_ALLOWLIST"
        assert "my_groww_api_key_secret_9999" not in str(st)
        assert "my_groww_api_secret_8888" not in str(st)

        # Bad symbol rejected in Stock Intelligence
        bad_stock = client.get("/api/stocks/intelligence?symbol=BAD/SYM&exchange=NSE").json()
        assert bad_stock["ok"] is False
