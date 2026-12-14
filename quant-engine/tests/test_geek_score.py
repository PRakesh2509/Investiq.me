from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pandas as pd

from app.models.schemas import BsmGreeksResult, OptionContractQuote, OptionType
from app.quant.geek_score import (
    classify_geek_score,
    compute_geek_score_analysis,
    normalize_geek_weights,
)
from app.quant.technical import compute_indicators_for_df

IST = ZoneInfo("Asia/Kolkata")


def _make_df(direction: str = "UP", bars: int = 60) -> pd.DataFrame:
    px = 24400.0
    rows = []
    t0 = datetime(2026, 12, 14, 9, 15, tzinfo=IST)
    for i in range(bars):
        step = 18.0 if direction == "UP" else (-18.0 if direction == "DOWN" else (4.0 if i % 2 == 0 else -4.0))
        o = px
        c = round(px + step, 2)
        rows.append(
            {
                "timestamp": (t0 + timedelta(minutes=5 * i)).isoformat(),
                "open": o,
                "high": max(o, c) + 8.0,
                "low": min(o, c) - 8.0,
                "close": c,
                "volume": 25000,
                "is_completed": True,
            }
        )
        px = c
    return pd.DataFrame(rows)


def _make_chain(spot: float, spread_wide: bool = False):
    exp = date(2026, 12, 24)
    contracts = []
    greeks = []
    for k in (spot - 200, spot - 100, spot, spot + 100, spot + 200):
        k_r = round(k)
        ce_ltp = max(25.0, round(max(0.0, spot - k_r) + 125.0, 2))
        pe_ltp = max(25.0, round(max(0.0, k_r - spot) + 125.0, 2))
        sf = 0.08 if spread_wide else 0.004
        contracts.append(
            OptionContractQuote(
                strike_price=k_r,
                expiry_date=exp,
                option_type=OptionType.CE,
                ltp=ce_ltp,
                bid=round(ce_ltp * (1 - sf), 2),
                ask=round(ce_ltp * (1 + sf), 2),
                volume=180000,
                oi=3500000,
                prev_oi=3700000,
            )
        )
        contracts.append(
            OptionContractQuote(
                strike_price=k_r,
                expiry_date=exp,
                option_type=OptionType.PE,
                ltp=pe_ltp,
                bid=round(pe_ltp * (1 - sf), 2),
                ask=round(pe_ltp * (1 + sf), 2),
                volume=170000,
                oi=4200000,
                prev_oi=3600000,
            )
        )
        greeks.append(
            BsmGreeksResult(
                strike_price=k_r,
                option_type=OptionType.CE,
                expiry_date=exp,
                spot_price=spot,
                time_to_expiry_years=5 / 365.0,
                risk_free_rate=0.068,
                dividend_yield=0.012,
                implied_volatility=14.8,
                delta=0.52,
                gamma=0.0012,
                theta=-1.9,
                vega=9.2,
                solver_converged=True,
            )
        )
        greeks.append(
            BsmGreeksResult(
                strike_price=k_r,
                option_type=OptionType.PE,
                expiry_date=exp,
                spot_price=spot,
                time_to_expiry_years=5 / 365.0,
                risk_free_rate=0.068,
                dividend_yield=0.012,
                implied_volatility=16.5,
                delta=-0.48,
                gamma=0.0012,
                theta=-1.8,
                vega=9.1,
                solver_converged=True,
            )
        )
    return contracts, greeks


def test_python_geek_score_bullish_and_independence() -> None:
    w = normalize_geek_weights()
    assert abs(sum(w.values()) - 1.0) < 1e-6

    df = _make_df("UP", 60)
    spot = float(df["close"].iloc[-1])
    contracts, greeks = _make_chain(spot)
    tf = compute_indicators_for_df(df, "15m")

    res = compute_geek_score_analysis(
        instrument="NIFTY",
        expiry="2026-12-24",
        spot_price=spot,
        lot_size=75,
        days_to_expiry=5.0,
        contracts=contracts,
        greeks=greeks,
        positioning={
            "pcr": 1.28,
            "total_ce_oi": 12_000_000,
            "total_pe_oi": 15_360_000,
            "total_ce_oi_change": -250_000,
            "total_pe_oi_change": 740_000,
            "resistance_strike_hypothesis": round(spot + 400),
            "support_strike_hypothesis": round(spot - 200),
        },
        gex={"net_gex_proxy": 180_000.0, "gross_oi_gex": 420_000.0},
        vol={"atm_iv": 15.2, "hv_20": 14.0, "iv_skew": 1.7, "iv_trend": "FLAT"},
        tech={"available": True, "timeframes": {"15m": tf}},
        fut={"available": True, "price_change_pct": 0.45},
        momentum_pct=0.45,
    )

    assert res["CE_score"] is not None and res["PE_score"] is not None
    assert res["CE_score"] > res["PE_score"]
    assert abs((res["CE_score"] + res["PE_score"]) - 100.0) > 0.5
    assert res["comparison_outcome"] == "CE_OPPORTUNITY_STRONGER"
    assert res["market_regime"] == "STRONG_BULLISH"
    assert res["directions"]["CE"]["components"]["greeks_exposure"]["inputs"]["lotSizeNoDoubleCount"] == 75


def test_python_geek_score_risk_gates_and_insufficient_data() -> None:
    empty = compute_geek_score_analysis(
        instrument="NIFTY",
        expiry="2026-12-24",
        spot_price=0.0,
        lot_size=75,
        days_to_expiry=0.0,
        contracts=[],
        greeks=[],
        positioning={"pcr": None},
        gex={},
        vol={"atm_iv": None},
        tech={"available": False, "timeframes": {}},
        fut={"available": False},
    )
    assert empty["CE_score"] is None
    assert empty["eligibility_status"] == "NOT_ASSESSED_INSUFFICIENT_DATA"
    assert empty["CE_classification"] == classify_geek_score(None)

    df = _make_df("UP", 60)
    spot = float(df["close"].iloc[-1])
    contracts, greeks = _make_chain(spot, spread_wide=True)
    tf = compute_indicators_for_df(df, "15m")
    blocked = compute_geek_score_analysis(
        instrument="NIFTY",
        expiry="2026-12-24",
        spot_price=spot,
        lot_size=75,
        days_to_expiry=4.0,
        contracts=contracts,
        greeks=greeks,
        positioning={"pcr": 1.2, "total_ce_oi": 1000, "total_pe_oi": 1200, "total_ce_oi_change": 0, "total_pe_oi_change": 0},
        gex={},
        vol={"atm_iv": 15.0},
        tech={"available": True, "timeframes": {"15m": tf}},
        fut={"available": False},
        is_stale=True,
    )
    assert blocked["eligibility_status"] == "BLOCKED_HIGH_RISK"
    assert blocked["data_quality"]["status"] == "STALE"
