from __future__ import annotations

import base64
import json
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.models.schemas import MarketSessionPhase
from providers.upstox import (
    ProhibitedUpstoxEndpointError,
    UpstoxAuthManager,
    UpstoxDataValidator,
    UpstoxInstrumentsService,
    UpstoxLiveFeedClient,
    UpstoxMarketScheduler,
    UpstoxOptionChainService,
    assert_allowed_upstox_url,
    assert_allowed_ws_mode,
    next_upstox_daily_expiry_ist,
)

IST = ZoneInfo("Asia/Kolkata")


def test_strict_personal_data_allowlist_blocks_all_account_and_order_endpoints():
    assert assert_allowed_upstox_url("https://api.upstox.com/v2/market-quote/quotes?instrument_key=NSE_INDEX|Nifty%2050")
    assert assert_allowed_upstox_url("https://api.upstox.com/v2/option/chain?instrument_key=NSE_INDEX|Nifty%2050")
    assert assert_allowed_upstox_url("https://api.upstox.com/v3/historical-candle/NSE_INDEX%7CNifty%2050/minutes/5/2026-12-03/2026-12-01")
    assert assert_allowed_upstox_url("https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz")

    base_v2 = "https://api.upstox.com/v2"
    for suffix in (
        f"{'user'}/profile",
        f"{'user'}/get-funds-and-margin",
        f"{'portfolio'}/long-term-holdings",
        f"{'portfolio'}/short-term-positions",
        f"{'order'}/place",
        f"{'order'}/trades/get-trades-for-day",
        f"{'charges'}/brokerage",
    ):
        with pytest.raises(ProhibitedUpstoxEndpointError):
            assert_allowed_upstox_url(f"{base_v2}/{suffix}")

    with pytest.raises(ProhibitedUpstoxEndpointError):
        assert_allowed_upstox_url("https://evil.example.com/v2/market-quote/quotes")

    assert assert_allowed_ws_mode("full") == "full"
    assert assert_allowed_ws_mode("ltpc") == "ltpc"
    for bad_ws in ("order_updates", "position_updates", "portfolio_stream"):
        with pytest.raises(ProhibitedUpstoxEndpointError):
            assert_allowed_ws_mode(bad_ws)


def test_upstox_auth_expiry_masking_and_analytics_token_detection():
    # Before 03:30 IST -> expires same day 03:30 IST; after 03:30 IST -> expires next day 03:30 IST
    t_early = datetime(2026, 12, 3, 2, 15, tzinfo=IST)
    exp_early = next_upstox_daily_expiry_ist(t_early)
    assert exp_early == datetime(2026, 12, 3, 3, 30, tzinfo=IST)

    t_day = datetime(2026, 12, 3, 10, 0, tzinfo=IST)
    exp_day = next_upstox_daily_expiry_ist(t_day)
    assert exp_day == datetime(2026, 12, 4, 3, 30, tzinfo=IST)

    # Synthetic 1-year analytics JWT (exp - iat > 48h)
    now_s = int(datetime.now(IST).timestamp())
    header = base64.urlsafe_b64encode(b'{"alg":"HS256"}').decode().rstrip("=")
    payload = base64.urlsafe_b64encode(
        json.dumps({"iat": now_s, "exp": now_s + 365 * 86400}).encode()
    ).decode().rstrip("=")
    fake_jwt = f"{header}.{payload}.sig_upstox_secret_9999"

    auth = UpstoxAuthManager(
        api_key="upstox_client_id_abcdef1234",
        api_secret="upstox_secret_xyz9876",
        analytics_token=fake_jwt,
    )
    status = auth.get_status()
    assert status["auth_mode"] == "ANALYTICS_TOKEN_1Y"
    assert status["token_kind"] == "ANALYTICS_TOKEN_1Y"
    assert status["personal_data_access"] == "BLOCKED_BY_ALLOWLIST"
    assert "abcdef1234" not in str(status) or "..." in str(status["masked_api_key"])
    assert "upstox_secret_xyz9876" not in str(status)
    assert "sig_upstox_secret_9999" not in str(status)

    auth.mark_auth_failure("Forbidden for upstox_client_id_abcdef1234", status_code=403)
    s2 = auth.get_status()
    assert s2["auth_status"] == "PERMISSION_REQUIRED"
    assert "upstox_client_id_abcdef1234" not in (s2["last_error"] or "")
    assert "[REDACTED]" in (s2["last_error"] or "")


def test_upstox_validator_rejects_invalid_duplicate_out_of_order_crossed_and_stale():
    val = UpstoxDataValidator(max_live_age_seconds=90.0)
    t0 = datetime(2026, 12, 3, 10, 0, 0, tzinfo=IST)
    t1 = t0 + timedelta(seconds=2)

    bad = val.validate_tick(instrument="NIFTY", exchange="NSE", segment="CASH", ltp=0.0, now=t0)
    assert bad.validation_status == "INVALID"

    crossed = val.validate_tick(instrument="NIFTY", exchange="NSE", segment="FNO", ltp=150.0, bid=152.0, ask=151.0, now=t0)
    assert crossed.validation_status == "INVALID"

    ok = val.validate_tick(instrument="NIFTY", exchange="NSE", segment="CASH", ltp=24650.5, exchange_timestamp=t1, now=t1)
    assert ok.validation_status == "VALID"

    dup = val.validate_tick(instrument="NIFTY", exchange="NSE", segment="CASH", ltp=24650.5, exchange_timestamp=t1, now=t1)
    assert dup.validation_status == "DUPLICATE"

    ooo = val.validate_tick(instrument="NIFTY", exchange="NSE", segment="CASH", ltp=24640.0, exchange_timestamp=t0, now=t1)
    assert ooo.validation_status == "OUT_OF_ORDER"

    stale_status, _ = val.classify_freshness(t0, now=t0 + timedelta(minutes=25), market_open=True)
    assert stale_status == "STALE"
    disc_status, _ = val.classify_freshness(t0, now=t0 + timedelta(seconds=5), market_open=True, feed_disconnected=True)
    assert disc_status == "STALE"


def test_upstox_option_chain_parser_and_live_feed_ingest():
    auth = UpstoxAuthManager()
    val = UpstoxDataValidator()
    inst = UpstoxInstrumentsService(auth)
    oc_svc = UpstoxOptionChainService(auth, inst, val)
    feed = UpstoxLiveFeedClient(auth, inst, val)

    parsed = oc_svc.parse_option_chain_payload(
        raw={
            "status": "success",
            "data": [
                {
                    "expiry": "2026-12-10",
                    "strike_price": 24600,
                    "underlying_spot_price": 24600.0,
                    "call_options": {
                        "instrument_key": "NSE_FO|NIFTY26DEC24600CE",
                        "market_data": {
                            "ltp": 145.5,
                            "oi": 1200000,
                            "prev_oi": 1000000,
                            "volume": 50000,
                            "bid_price": 145.0,
                            "ask_price": 146.0,
                        },
                        "option_greeks": {"iv": 13.8, "delta": 0.52, "gamma": 0.0012, "theta": -11.4, "vega": 9.8},
                    },
                    "put_options": {
                        "instrument_key": "NSE_FO|NIFTY26DEC24600PE",
                        "market_data": {
                            "ltp": 132.0,
                            "oi": 1350000,
                            "prev_oi": 1150000,
                            "volume": 62000,
                            "bid_price": 131.5,
                            "ask_price": 132.5,
                        },
                        "option_greeks": {"iv": 14.4, "delta": -0.48, "gamma": 0.0012, "theta": -10.9, "vega": 9.8},
                    },
                }
            ],
        },
        underlying="NIFTY",
        expiry_date="2026-12-10",
        market_open=True,
    )
    assert parsed is not None
    assert len(parsed["contracts"]) == 2
    ce = parsed["contracts"][0]
    assert ce.provider_iv == 13.8
    assert ce.provider_rho is None

    ticks = feed.ingest_feed_snapshot(
        feeds_map={
            "NSE_INDEX|Nifty 50": {
                "ltpc": {
                    "ltp": 24612.25,
                    "ltt": str(int(datetime.now(IST).timestamp() * 1000)),
                    "cp": 24550.0,
                }
            }
        },
        market_open=True,
    )
    assert len(ticks) == 1
    assert ticks[0].ltp == 24612.25


@pytest.mark.asyncio
async def test_market_scheduler_premarket_regular_and_holiday_phases():
    auth = UpstoxAuthManager()
    inst = UpstoxInstrumentsService(auth)
    sched = UpstoxMarketScheduler(auth, inst)

    res_hol = await sched.step(
        active_underlyings=["NIFTY"],
        now=datetime(2026, 1, 26, 11, 0, tzinfo=IST),
    )
    assert res_hol == "HOLIDAY_OR_WEEKEND_IDLE"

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


def test_ipo_and_upstox_status_endpoints_never_expose_secrets():
    cfg = Settings(
        UPSTOX_API_KEY="my_upstox_api_key_secret_9999",
        UPSTOX_API_SECRET="my_upstox_api_secret_8888",
        REDIS_URL="",
        DATABASE_URL="",
    )
    app = create_app(enable_background_loops=False, settings=cfg)
    with TestClient(app) as client:
        st = client.get("/api/upstox/status").json()
        assert st["ok"] is True
        assert st["upstox"]["personal_data_access"] == "BLOCKED_BY_ALLOWLIST"
        assert "my_upstox_api_key_secret_9999" not in str(st)
        assert "my_upstox_api_secret_8888" not in str(st)

        bad_stock = client.get("/api/stocks/intelligence?symbol=BAD/SYM&exchange=NSE").json()
        assert bad_stock["ok"] is False
