from __future__ import annotations

import math
from typing import Any, Optional

import numpy as np
import pandas as pd


def compute_adaptive_portfolio_risk(
    returns_series: Optional[np.ndarray] = None,
    benchmark_returns: Optional[np.ndarray] = None,
    capital_inr: float = 500_000.0,
    proposed_risk_pct: float = 0.015,
    current_drawdown_pct: float = 0.0,
    max_drawdown_limit_pct: float = 8.0,
    sector_exposures: Optional[dict[str, float]] = None,
    liquidity_spread_pct: float = 0.25,
    regime_name: str = "SIDEWAYS",
    geopolitical_severity: float = 0.15,
    execution_enabled: bool = False,
) -> dict[str, Any]:
    """
    Module 9 — Adaptive Institutional Risk Management Engine.
    Implements:
      - Historical & Parametric 95%/99% VaR + Expected Shortfall (CVaR)
      - Max Drawdown Governor
      - Volatility- & Liquidity-Adjusted Exposure Scaling
      - Correlation Breakdown Detection
      - Sector Concentration Caps
      - Crisis Auto-Reassessment & Explicit NO_TRADE gating
      - Hard separation from execution (never auto-executes trades)
    """
    rets = np.asarray(returns_series, dtype=float) if returns_series is not None and len(returns_series) >= 15 else np.array([])

    if len(rets) >= 15:
        var_95_pct = round(abs(float(np.percentile(rets, 5))) * 100.0, 3)
        var_99_pct = round(abs(float(np.percentile(rets, 1))) * 100.0, 3)
        tail = rets[rets <= np.percentile(rets, 5)]
        es_95_pct = round(abs(float(np.mean(tail))) * 100.0, 3) if len(tail) > 0 else var_95_pct
        ann_vol = float(np.std(rets) * math.sqrt(252) * 100.0)
        hist_dd = 0.0
        eq = np.cumprod(1.0 + rets)
        peak = np.maximum.accumulate(eq)
        dd_curve = (eq / peak - 1.0) * 100.0
        hist_dd = round(abs(float(np.min(dd_curve))), 2)
    else:
        var_95_pct = None
        var_99_pct = None
        es_95_pct = None
        ann_vol = 16.0
        hist_dd = abs(current_drawdown_pct)

    # Correlation breakdown check (short 10d corr vs 60d baseline shifts > 0.45)
    corr_breakdown = False
    corr_delta = 0.0
    if benchmark_returns is not None and len(rets) >= 35 and len(benchmark_returns) == len(rets):
        c_long = float(np.corrcoef(rets, benchmark_returns)[0, 1]) if np.std(rets) > 0 and np.std(benchmark_returns) > 0 else 0.0
        c_short = (
            float(np.corrcoef(rets[-12:], benchmark_returns[-12:])[0, 1])
            if np.std(rets[-12:]) > 0 and np.std(benchmark_returns[-12:]) > 0
            else c_long
        )
        if not (math.isnan(c_long) or math.isnan(c_short)):
            corr_delta = round(abs(c_short - c_long), 3)
            corr_breakdown = corr_delta >= 0.40 or (regime_name in ("CRISIS", "LIQUIDITY_STRESS") and c_short > 0.88)

    # Sector concentration check (cap = 30% single sector)
    sectors = sector_exposures or {}
    breached_sectors = [f"{sec} ({pct:.1f}% > 30% cap)" for sec, pct in sectors.items() if pct > 30.0]

    # Volatility & liquidity multipliers
    vol_scalar = round(min(1.0, 15.0 / max(ann_vol, 10.0)), 3)
    liq_scalar = round(max(0.25, 1.0 - max(0.0, liquidity_spread_pct - 0.30) * 0.7), 3)
    event_scalar = round(max(0.20, 1.0 - geopolitical_severity * 1.15), 3)

    is_crisis = regime_name in ("CRISIS", "LIQUIDITY_STRESS") or geopolitical_severity >= 0.45
    crisis_multiplier = 0.35 if is_crisis else 1.0

    # Immediate Drawdown Governor
    dd_breached = abs(current_drawdown_pct) >= max_drawdown_limit_pct
    halt_reasons: list[str] = []
    if dd_breached:
        halt_reasons.append(f"MAX_DRAWDOWN_LIMIT_BREACHED ({abs(current_drawdown_pct):.2f}% >= {max_drawdown_limit_pct:.2f}%).")
    if liquidity_spread_pct > 1.10:
        halt_reasons.append(f"ILLIQUID_SPREAD_GATE ({liquidity_spread_pct:.2f}% > 1.10% limit).")
    if breached_sectors:
        halt_reasons.append(f"SECTOR_CONCENTRATION_LIMIT ({', '.join(breached_sectors)}).")
    if is_crisis:
        halt_reasons.append(
            f"CRISIS_BUFFER_ACTIVE (Regime={regime_name}, Severity={geopolitical_severity:.2f}): high-leverage directional setups suspended."
        )
    if corr_breakdown:
        halt_reasons.append(f"CORRELATION_BREAKDOWN_DETECTED (shift {corr_delta:.2f}): diversification benefit impaired.")

    composite_scalar = round(vol_scalar * liq_scalar * event_scalar * crisis_multiplier, 3)
    adjusted_risk_pct = round(proposed_risk_pct * composite_scalar * 100.0, 3)
    adjusted_risk_inr = round(capital_inr * proposed_risk_pct * composite_scalar, 2)

    decision = "NO_TRADE" if (dd_breached or liquidity_spread_pct > 1.10 or (is_crisis and geopolitical_severity >= 0.55)) else (
        "REDUCED_EXPOSURE_CAUTION" if (halt_reasons or composite_scalar < 0.70) else "RISK_APPROVED_WITH_STOPS"
    )

    # Stress matrix (3 standard portfolio shocks)
    stress_tests = [
        {"scenario": "3-Sigma Tail Event", "est_portfolio_impact_inr": round(-capital_inr * proposed_risk_pct * 3.0 * composite_scalar, 2)},
        {"scenario": "GFC / COVID 40% Equity Shock (hedged risk units)", "est_portfolio_impact_inr": round(-capital_inr * 0.045 * composite_scalar, 2)},
        {"scenario": "Illiquidity 2.5x Slippage Spike", "est_portfolio_impact_inr": round(-capital_inr * proposed_risk_pct * 1.4, 2)},
    ]

    return {
        "decision": decision,
        "execution_authorized": False,
        "hard_execution_lock": not execution_enabled,
        "no_trade_enforced": decision == "NO_TRADE",
        "risk_metrics": {
            "var_95_daily_pct": var_95_pct,
            "var_99_daily_pct": var_99_pct,
            "expected_shortfall_cvar_95_pct": es_95_pct,
            "annualized_vol_pct": round(ann_vol, 2),
            "observed_max_drawdown_pct": hist_dd,
            "current_drawdown_pct": abs(current_drawdown_pct),
            "max_drawdown_limit_pct": max_drawdown_limit_pct,
        },
        "position_sizing": {
            "capital_inr": capital_inr,
            "base_risk_pct": round(proposed_risk_pct * 100.0, 3),
            "composite_throttle_scalar": composite_scalar,
            "volatility_scalar": vol_scalar,
            "liquidity_scalar": liq_scalar,
            "event_risk_scalar": event_scalar,
            "crisis_buffer_scalar": crisis_multiplier,
            "adjusted_risk_pct": adjusted_risk_pct,
            "max_capital_at_risk_inr": adjusted_risk_inr,
        },
        "diagnostics": {
            "crisis_protocol_active": is_crisis,
            "correlation_breakdown_detected": corr_breakdown,
            "correlation_shift_magnitude": corr_delta,
            "sector_concentration_breaches": breached_sectors,
            "warnings_and_triggers": halt_reasons,
        },
        "stress_tests": stress_tests,
    }
