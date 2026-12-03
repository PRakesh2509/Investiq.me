from __future__ import annotations

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

from app.models.schemas import OptionContractQuote, OptionType
from app.quant.bsm_greeks import IndependentGreeksEngine, bsm_price_and_greeks, compute_time_to_expiry_years
from app.quant.flow_macro import evaluate_institutional_flow_and_macro
from app.quant.futures import analyze_futures
from app.quant.gamma_exposure import compute_gamma_exposure
from app.quant.positioning import analyze_options_positioning, classify_oi_buildup
from app.quant.technical import compute_indicators_for_df
from app.quant.volatility import analyze_volatility, historical_volatility

IST = ZoneInfo("Asia/Kolkata")


def test_positioning_and_buildup_taxonomy():
    assert classify_oi_buildup(12.0, 5000) == "LONG_BUILDUP"
    assert classify_oi_buildup(-8.0, 4000) == "SHORT_BUILDUP"
    assert classify_oi_buildup(9.0, -3000) == "SHORT_COVERING"
    assert classify_oi_buildup(-6.0, -2000) == "LONG_UNWINDING"
    assert classify_oi_buildup(0.0, 2000) == "NEUTRAL"

    exp = date(2026, 12, 10)
    contracts = [
        OptionContractQuote(strike_price=24500, expiry_date=exp, option_type=OptionType.CE, ltp=220, prev_close=200, oi=1_000_000, prev_oi=900_000, volume=80000),
        OptionContractQuote(strike_price=24500, expiry_date=exp, option_type=OptionType.PE, ltp=95, prev_close=110, oi=1_500_000, prev_oi=1_200_000, volume=95000),
    ]
    res = analyze_options_positioning(contracts, spot_price=24600, spot_change=85.0)
    assert res["pcr"] == 1.5
    assert res["support_strike_hypothesis"] == 24500
    assert res["resistance_strike_hypothesis"] == 24500


def test_volatility_and_gex_proxy_and_futures():
    now = datetime(2026, 12, 1, 12, 0, tzinfo=IST)
    exp = date(2026, 12, 10)
    T = compute_time_to_expiry_years(exp, now)
    spot = 24500.0
    contracts = []
    for k, iv in ((24000.0, 0.17), (24500.0, 0.145), (25000.0, 0.135)):
        ce_p = bsm_price_and_greeks(spot, k, T, 0.068, 0.012, iv, OptionType.CE)["price"]
        pe_p = bsm_price_and_greeks(spot, k, T, 0.068, 0.012, iv, OptionType.PE)["price"]
        contracts.append(OptionContractQuote(strike_price=k, expiry_date=exp, option_type=OptionType.CE, ltp=ce_p, oi=500000, prev_oi=450000, volume=10000))
        contracts.append(OptionContractQuote(strike_price=k, expiry_date=exp, option_type=OptionType.PE, ltp=pe_p, oi=650000, prev_oi=600000, volume=12000))

    greeks = IndependentGreeksEngine().evaluate_chain(contracts, spot_price=spot, now=now)
    closes = [24000.0 + i * 20.0 * ((-1) ** i) for i in range(30)]
    hv = historical_volatility(closes, window=20)
    assert hv is not None and hv > 0

    vol = analyze_volatility(greeks, spot, [11.0, 12.0, 13.0, 16.0, 18.0], closes, closes[-15:])
    assert vol["available"] is True
    assert abs(vol["atm_iv"] - 14.5) < 0.25
    assert vol["iv_skew"] is not None and vol["iv_skew"] > 0  # OTM PE > OTM CE IV

    gex = compute_gamma_exposure(contracts, greeks, spot_price=spot, lot_size=75)
    assert gex["is_proxy"] is True
    assert gex["proxy_label"] == "OI_BASED_GEX_PROXY"
    assert len(gex["strikes"]) == 3

    fut = analyze_futures(24580.0, 24500.0, 24500.0, 24450.0, 12_000_000, 11_000_000, 95_000, next_month_oi=3_000_000)
    assert fut["available"] is True
    assert fut["basis"] == 80.0
    assert fut["cost_of_carry_state"] == "PREMIUM"
    assert fut["buildup_type"] == "LONG_BUILDUP"
    assert fut["rollover_pct"] == 20.0


def test_technicals_excludes_incomplete_forming_candle():
    n = 60
    closes = np.linspace(24000.0, 24600.0, n)
    df = pd.DataFrame({
        "open": closes - 10.0,
        "high": closes + 25.0,
        "low": closes - 20.0,
        "close": closes,
        "volume": np.full(n, 10000.0),
        "is_completed": [True] * (n - 1) + [False],
    })
    # Deliberately corrupt trailing incomplete forming candle
    df.loc[n - 1, "close"] = 18000.0
    rep = compute_indicators_for_df(df, "5m")
    assert rep["available"] is True
    assert rep["has_incomplete_forming_candle"] is True
    # Must reflect the 59th closed candle (~24590), NOT 18000!
    assert rep["candle_close"] > 24500.0


def test_flow_macro_rejects_unverified_and_stale_news():
    now = datetime(2026, 12, 1, 14, 0, tzinfo=IST)
    events = [
        {
            "source": "RBI",
            "headline": "RBI keeps repo steady",
            "published_at": (now - timedelta(hours=2)).isoformat(),
            "sentiment": 0.4,
            "relevance": 0.9,
            "confidence": 0.9,
            "is_verified": True,
            "event_impact": "HIGH",
        },
        {
            "source": "RANDOM_SOCIAL_HANDLE",
            "headline": "Fake rumor",
            "published_at": (now - timedelta(minutes=15)).isoformat(),
            "sentiment": -1.0,
            "is_verified": False,
        },
        {
            "source": "NSE_INDIA",
            "headline": "Stale event from 3 days ago",
            "published_at": (now - timedelta(hours=72)).isoformat(),
            "sentiment": -0.8,
            "is_verified": True,
        },
    ]
    res = evaluate_institutional_flow_and_macro(
        india_vix=13.4, advances=35, declines=15,
        fii_net_cash_cr=1200.0, dii_net_cash_cr=800.0,
        participant_fii_index_fut_net=15000, sector_returns={"IT": 1.2, "BANK": 0.8, "AUTO": -0.4},
        verified_events=events, now=now,
    )
    assert len(res["observed"]["verified_events"]) == 1
    assert res["observed"]["rejected_stale_or_unverified_count"] == 2
    assert res["observed"]["breadth_ratio"] == 0.7
    assert res["inferred"]["high_impact_event_active"] is True
