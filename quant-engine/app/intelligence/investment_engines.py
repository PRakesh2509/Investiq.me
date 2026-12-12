from __future__ import annotations

from typing import Any, Optional

import numpy as np
import pandas as pd


def _compute_vwap(bars: pd.DataFrame) -> Optional[float]:
    if bars.empty or "volume" not in bars.columns:
        return None
    vol = pd.to_numeric(bars["volume"], errors="coerce").fillna(0.0)
    typ = (pd.to_numeric(bars["high"], errors="coerce") + pd.to_numeric(bars["low"], errors="coerce") + pd.to_numeric(bars["close"], errors="coerce")) / 3.0
    total_v = float(vol.sum())
    if total_v <= 0:
        return None
    return round(float((typ * vol).sum() / total_v), 2)


def run_intraday_engine(
    symbol: str,
    bars_intraday: pd.DataFrame,
    oi_imbalance: Optional[float] = None,
    atm_iv: Optional[float] = None,
    spread_pct: Optional[float] = None,
    geopolitical_severity: float = 0.15,
) -> dict[str, Any]:
    """
    Module 8A — Independent INTRADAY Engine (1m / 5m / 15m).
    Features: VWAP stretch, order-book/bar imbalance, volume burst, OI buildup, IV & spread risk.
    """
    if bars_intraday.empty or len(bars_intraday) < 15:
        return {
            "engine": "INTRADAY",
            "symbol": symbol,
            "available": False,
            "verdict": "NO_TRADE",
            "reason": "Minimum 15 intraday bars (1m/5m/15m) required.",
            "validation_metrics": {"target_horizon": "15m - 90m intraday", "feature_count": 7},
        }

    tail = bars_intraday.tail(30).copy()
    closes = pd.to_numeric(tail["close"], errors="coerce").dropna().to_numpy(dtype=float)
    vols = pd.to_numeric(tail["volume"], errors="coerce").fillna(1.0).to_numpy(dtype=float)
    opens = pd.to_numeric(tail["open"], errors="coerce").fillna(closes[0]).to_numpy(dtype=float)
    vwap = _compute_vwap(tail) or float(closes[-1])
    spot = float(closes[-1])

    vwap_dist_pct = ((spot - vwap) / max(vwap, 1e-6)) * 100.0
    avg_vol = max(float(np.mean(vols[:-1])), 1.0)
    vol_burst = float(vols[-1] / avg_vol)

    # Intraday order-flow / bar imbalance over last 5 candles
    recent_delta = closes[-5:] - opens[-5:]
    imbalance = float(np.sum(recent_delta * vols[-5:]) / max(np.sum(np.abs(recent_delta) * vols[-5:]), 1e-6))
    rets = np.diff(np.log(np.maximum(closes, 1e-6)))
    intraday_vol_pct = float(np.std(rets[-12:]) * np.sqrt(75 * 252) * 100.0) if len(rets) >= 5 else 15.0

    score = 50.0
    reasons_for: list[str] = []
    reasons_against: list[str] = []

    if vwap_dist_pct > 0.12 and imbalance > 0.15:
        score += 18.0
        reasons_for.append(f"Price (+{vwap_dist_pct:.2f}% above VWAP {vwap}) supported by positive flow imbalance ({imbalance:+.2f}).")
    elif vwap_dist_pct < -0.12 and imbalance < -0.15:
        score -= 18.0
        reasons_for.append(f"Price ({vwap_dist_pct:.2f}% below VWAP {vwap}) confirming selling pressure ({imbalance:+.2f}).")
    else:
        reasons_against.append("Spot hovering near VWAP without decisive intraday order-flow follow-through.")

    if vol_burst >= 1.4:
        score += 8.0 if imbalance >= 0 else -8.0
        reasons_for.append(f"Volume expansion {vol_burst:.2f}x recent average confirms institutional participation.")

    if oi_imbalance is not None and abs(oi_imbalance) >= 0.15:
        score += 9.0 * oi_imbalance
        reasons_for.append(f"Options OI skew ({oi_imbalance:+.2f}) aligns with intraday tape.")

    spread_ok = spread_pct is None or spread_pct <= 0.65
    event_safe = geopolitical_severity < 0.48
    if not spread_ok:
        reasons_against.append(f"Wide bid-ask spread ({spread_pct:.2f}%) degrades execution expectancy.")
    if not event_safe:
        reasons_against.append(f"Elevated geopolitical event risk ({geopolitical_severity:.2f}) blocks aggressive intraday risk.")

    if not spread_ok or not event_safe or abs(score - 50.0) < 12.0:
        verdict = "NO_TRADE"
    elif score >= 62.0:
        verdict = "BULLISH_CANDIDATE"
    else:
        verdict = "BEARISH_CANDIDATE"

    atr_est = spot * max(0.0025, (intraday_vol_pct / 100.0) / np.sqrt(252.0) * 0.45)
    stop_loss = round(spot - 1.5 * atr_est if verdict == "BULLISH_CANDIDATE" else spot + 1.5 * atr_est, 2)
    target = round(spot + 2.5 * atr_est if verdict == "BULLISH_CANDIDATE" else spot - 2.5 * atr_est, 2)

    return {
        "engine": "INTRADAY",
        "symbol": symbol,
        "available": True,
        "verdict": verdict,
        "score_0_100": round(min(100.0, max(0.0, score)), 1),
        "horizon": "1m / 5m / 15m (Intraday close)",
        "features": {
            "spot": round(spot, 2),
            "vwap": vwap,
            "vwap_distance_pct": round(vwap_dist_pct, 3),
            "volume_burst_ratio": round(vol_burst, 2),
            "bar_flow_imbalance": round(imbalance, 3),
            "oi_imbalance": oi_imbalance,
            "atm_iv_pct": atm_iv,
            "realized_intraday_vol_pct": round(intraday_vol_pct, 2),
            "liquidity_spread_pct": spread_pct,
            "event_risk_score": geopolitical_severity,
        },
        "risk_levels": {"entry_ref": round(spot, 2), "stop_loss": stop_loss, "target": target},
        "invalidation_condition": f"Break beyond {stop_loss} or event severity spiking above 0.50.",
        "reasons_for": reasons_for,
        "reasons_against": reasons_against,
        "validation_metrics": {"target_horizon": "next_3_to_6_candles", "expected_holding": "15m-90m", "distinct_model": "VWAP_Microstructure_v4"},
    }


def run_swing_engine(
    symbol: str,
    bars_daily: pd.DataFrame,
    benchmark_daily: Optional[pd.DataFrame] = None,
    sector_momentum_pct: Optional[float] = None,
    fii_net_cr: Optional[float] = None,
    regime_name: str = "SIDEWAYS",
) -> dict[str, Any]:
    """
    Module 8B — Independent SWING Engine (Daily / Weekly 3-15 trading days).
    Features: Multi-week momentum, Relative Strength vs Benchmark, Sector rotation, Vol compression, Institutional flows.
    """
    if bars_daily.empty or len(bars_daily) < 25:
        return {
            "engine": "SWING",
            "symbol": symbol,
            "available": False,
            "verdict": "NO_TRADE",
            "reason": "Minimum 25 daily candles required for swing momentum and relative strength.",
        }

    closes = pd.to_numeric(bars_daily["close"], errors="coerce").dropna().to_numpy(dtype=float)
    spot = float(closes[-1])
    ret_5d = ((spot / closes[-6]) - 1.0) * 100.0
    ret_20d = ((spot / closes[-21]) - 1.0) * 100.0
    sma20 = float(np.mean(closes[-20:]))

    rel_strength = ret_20d
    if benchmark_daily is not None and len(benchmark_daily) >= 21:
        b_closes = pd.to_numeric(benchmark_daily["close"], errors="coerce").dropna().to_numpy(dtype=float)
        if len(b_closes) >= 21:
            bench_20d = ((b_closes[-1] / b_closes[-21]) - 1.0) * 100.0
            rel_strength = ret_20d - bench_20d

    rets = np.diff(np.log(np.maximum(closes, 1e-6)))
    vol_20 = float(np.std(rets[-20:]) * np.sqrt(252) * 100.0)

    score = 50.0
    reasons_for: list[str] = []
    reasons_against: list[str] = []

    if spot > sma20 and ret_20d > 1.5:
        score += 15.0
        reasons_for.append(f"Daily trend above 20-DMA ({sma20:.2f}) with +{ret_20d:.2f}% 20D return.")
    elif spot < sma20 and ret_20d < -1.5:
        score -= 15.0
        reasons_for.append(f"Daily trend weak below 20-DMA ({sma20:.2f}) with {ret_20d:.2f}% 20D return.")

    if abs(rel_strength) >= 2.0:
        score += 8.0 if rel_strength > 0 else -8.0
        reasons_for.append(f"Relative strength vs benchmark at {rel_strength:+.2f}% over 20 sessions.")

    if sector_momentum_pct is not None:
        score += np.clip(sector_momentum_pct * 1.5, -8.0, 8.0)

    if fii_net_cr is not None:
        score += 6.0 if fii_net_cr > 500 else (-6.0 if fii_net_cr < -1000 else 0.0)
        if fii_net_cr < -1000:
            reasons_against.append(f"Net FII outflows ({fii_net_cr:+.0f} Cr) create overhead resistance.")

    if regime_name in ("CRISIS", "LIQUIDITY_STRESS", "HIGH_VOLATILITY"):
        reasons_against.append(f"Market regime {regime_name} penalizes multi-day swing holding.")
        verdict = "NO_TRADE"
    elif score >= 63.0:
        verdict = "BULLISH_SWING"
    elif score <= 37.0:
        verdict = "BEARISH_SWING"
    else:
        verdict = "NO_TRADE"
        reasons_against.append("Swing composite conviction below 63/37 asymmetric edge threshold.")

    swing_band = spot * max(0.02, (vol_20 / 100.0) * np.sqrt(10.0 / 252.0))
    stop_loss = round(spot - 1.1 * swing_band if verdict == "BULLISH_SWING" else spot + 1.1 * swing_band, 2)
    target = round(spot + 2.2 * swing_band if verdict == "BULLISH_SWING" else spot - 2.2 * swing_band, 2)

    return {
        "engine": "SWING",
        "symbol": symbol,
        "available": True,
        "verdict": verdict,
        "score_0_100": round(min(100.0, max(0.0, score)), 1),
        "horizon": "3 to 15 Trading Days (Daily/Weekly)",
        "features": {
            "spot": round(spot, 2),
            "ret_5d_pct": round(ret_5d, 2),
            "ret_20d_pct": round(ret_20d, 2),
            "relative_strength_pct": round(rel_strength, 2),
            "sector_momentum_pct": sector_momentum_pct,
            "fii_net_cr": fii_net_cr,
            "volatility_20d_ann_pct": round(vol_20, 2),
            "regime_filter": regime_name,
        },
        "risk_levels": {"entry_ref": round(spot, 2), "stop_loss": stop_loss, "target": target},
        "invalidation_condition": f"Daily close beyond {stop_loss} or transition into CRISIS/HIGH_VOLATILITY regime.",
        "reasons_for": reasons_for,
        "reasons_against": reasons_against,
        "validation_metrics": {"target_horizon": "10_trading_days", "distinct_model": "Swing_RelStrength_Flow_v4"},
    }


def run_long_term_engine(
    company_intel: dict[str, Any],
    macro_stance_score: float = 0.5,
) -> dict[str, Any]:
    """
    Module 8C — Independent LONG-TERM Fundamental Investment Engine (1Q - 3Y+).
    Evaluates quarterly/annual growth, ROE/ROCE, FCF conversion, Debt safety, Valuation,
    Order book backlog quality (non-guaranteed!), Governance, and Macro fit.
    """
    symbol = company_intel.get("symbol", "UNKNOWN")
    facts = company_intel.get("reported_facts", {})
    fin = facts.get("financials", {})
    val = facts.get("valuation", {})
    gov = facts.get("management_governance", {})
    bus = facts.get("business", {})
    est = company_intel.get("analytical_estimates", {})

    health = est.get("fundamental_health_score")
    if health is None:
        return {
            "engine": "LONG_TERM",
            "symbol": symbol,
            "available": False,
            "verdict": "INSUFFICIENT_FILINGS",
            "reason": "Timestamped corporate financial statements unavailable for fundamental conviction.",
            "reasons_for": [],
            "reasons_against": ["Missing reported quarterly/annual balance sheet & cash-flow data."],
        }

    score = 0.65 * float(health) + 35.0 * max(0.0, min(1.0, macro_stance_score))
    reasons_for: list[str] = []
    reasons_against: list[str] = list(facts.get("risk_profile", {}).get("active_risk_flags", []))

    if fin.get("roce_pct") is not None and fin["roce_pct"] >= 16.0:
        reasons_for.append(f"Capital efficiency strong (ROCE = {fin['roce_pct']}%).")
    if fin.get("free_cash_flow_cr") is not None and fin["free_cash_flow_cr"] > 0:
        reasons_for.append(f"Positive Free Cash Flow generation ({fin['free_cash_flow_cr']} Cr).")
    if val.get("peg_ratio") is not None and val["peg_ratio"] <= 1.2:
        reasons_for.append(f"Reasonable growth-adjusted valuation (PEG = {val['peg_ratio']}).")
    if bus.get("order_book_value_cr") is not None:
        reasons_against.append("Order-book disclosures are unguaranteed backlog — subject to execution & cancellation risks.")
    if gov.get("promoter_pledge_pct") is not None and gov["promoter_pledge_pct"] > 5.0:
        reasons_against.append(f"Promoter pledge at {gov['promoter_pledge_pct']}% reduces margin of safety.")

    verdict = "ACCUMULATE_RESEARCH" if score >= 68.0 and not reasons_against else ("WATCHLIST_HOLD" if score >= 50.0 else "AVOID_WEAK_FUNDAMENTALS")
    return {
        "engine": "LONG_TERM",
        "symbol": symbol,
        "available": True,
        "verdict": verdict,
        "score_0_100": round(min(100.0, max(0.0, score)), 1),
        "horizon": "1 Year - 3+ Years (Quarterly/Annual Filings)",
        "invalidation_condition": "Two consecutive quarters of OCF deterioration, debt/equity > 1.5, or adverse regulatory notice.",
        "reasons_for": reasons_for,
        "reasons_against": reasons_against,
        "validation_metrics": {"target_horizon": "4_quarters_to_12_quarters", "distinct_model": "Fundamental_Compounding_v4"},
    }
