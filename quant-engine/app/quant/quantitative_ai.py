from __future__ import annotations

from typing import Any, Optional


def synthesize_deterministic_quant_brief(
    *,
    spot_price: float,
    atm_iv: Optional[float],
    hv_20: Optional[float],
    iv_skew: Optional[float],
    pcr_oi: Optional[float],
    pcr_volume: Optional[float],
    net_gex_proxy: float,
    gross_oi_gex: float,
    gamma_flip: Optional[float],
    total_net_dex: float,
    atm_daily_theta: Optional[float],
    futures_basis_pct: Optional[float] = None,
    regime_label: str = "SIDEWAYS",
) -> dict[str, Any]:
    """
    Phase 9 Deterministic AI Market Intelligence Layer.
    Consumes ONLY validated mathematical outputs (never invents prices or Greeks).
    Produces uncertainty-aware structured observations without promising direction or profit.
    """
    if spot_price <= 0:
        return {"available": False, "reason": "Valid spot price required for deterministic brief."}

    observations: list[str] = []
    risk_warnings: list[str] = []

    # 1. Volatility regime & IV vs HV context
    vol_view = "NORMAL_VOLATILITY"
    if atm_iv is not None and hv_20 is not None and hv_20 > 0:
        spread = atm_iv - hv_20
        if atm_iv >= 22.0 or spread >= 4.0:
            vol_view = "ELEVATED_IV_PREMIUM"
            observations.append(
                f"Option implied volatility ({atm_iv:.1f}%) trades +{spread:.1f}pp above 20D realized vol ({hv_20:.1f}%), signaling elevated event/hedging premium."
            )
            risk_warnings.append("Elevated IV carries mean-reversion / IV-crush risk if catalysts pass quietly.")
        elif atm_iv <= 11.5 or spread <= -2.5:
            vol_view = "COMPRESSED_VOLATILITY_EXPANSION_RISK"
            observations.append(
                f"Low implied volatility ({atm_iv:.1f}% vs HV-20 {hv_20:.1f}%) leaves option buyers exposed to cheap convexity if realized volatility expands."
            )
        else:
            observations.append(f"Implied volatility ({atm_iv:.1f}%) aligns closely with 20D realized vol ({hv_20:.1f}%).")
    elif atm_iv is not None:
        observations.append(f"ATM Implied Volatility is {atm_iv:.1f}%; historical volatility comparison awaits daily candle series.")

    # 2. IV Skew & Hedging Demand
    if iv_skew is not None:
        if iv_skew >= 2.5:
            observations.append(f"Put wing IV exceeds call wing by +{iv_skew:.1f}% (steep downside protective skew).")
        elif iv_skew <= -2.0:
            observations.append(f"Call wing IV trades above puts ({iv_skew:+.1f}%), reflecting upside call chasing.")

    # 3. Gamma & Delta Exposure Positioning
    if net_gex_proxy < 0:
        gamma_view = "NEGATIVE_ASSUMED_GAMMA_AMPLIFYING"
        observations.append(
            f"Assumed signed GEX proxy is negative vs Gross OI GEX {gross_oi_gex:,.0f}, a condition historically associated with wider intraday realized swings."
        )
        if gamma_flip is not None:
            observations.append(f"Estimated zero-gamma transition near {gamma_flip}; sustained spot breaks below flip can accelerate hedging flows.")
    else:
        gamma_view = "POSITIVE_ASSUMED_GAMMA_MEAN_REVERTING"
        observations.append(
            f"Assumed signed GEX proxy is positive (Gross OI GEX {gross_oi_gex:,.0f}), typically damping moderate intraday excursions toward high-OI strikes."
        )

    # 4. OI & Volume PCR + Net DEX
    if pcr_oi is not None:
        if pcr_oi >= 1.25:
            observations.append(f"OI PCR ({pcr_oi:.2f}) indicates heavier put writing/hedging below spot.")
        elif pcr_oi <= 0.72:
            observations.append(f"OI PCR ({pcr_oi:.2f}) indicates heavy call OI buildup above spot creating potential resistance.")

    if pcr_volume is not None and abs((pcr_volume or 1.0) - (pcr_oi or 1.0)) >= 0.30:
        observations.append(f"Intraday Volume PCR ({pcr_volume:.2f}) diverges from cumulative OI PCR ({pcr_oi:.2f}), highlighting active flow rotation.")

    # 5. Theta Decay & Futures Basis
    theta_note = (
        f"ATM daily Theta decay runs at {atm_daily_theta:.2f}/day per unit; front-expiry acceleration dominates multi-day holds."
        if atm_daily_theta is not None
        else "ATM Theta unavailable for near-zero DTE contracts."
    )
    if futures_basis_pct is not None:
        observations.append(f"Futures basis stands at {futures_basis_pct:+.3f}% relative to cash spot.")

    # Overall posture summary
    if vol_view == "ELEVATED_IV_PREMIUM" and net_gex_proxy < 0:
        posture = "HIGH_VOLATILITY_EXPANSION_CAUTION"
    elif total_net_dex > 0 and (pcr_oi or 1.0) >= 1.05:
        posture = "CONSTRUCTIVE_BULLISH_LEAN"
    elif total_net_dex < 0 and (pcr_oi or 1.0) <= 0.85:
        posture = "DEFENSIVE_BEARISH_LEAN"
    else:
        posture = "RANGE_BOUND_BALANCED"

    risk_warnings.append("All metrics derive strictly from validated BSM/Black-76 math and public OI; OI does not prove dealer side or guarantee direction.")

    return {
        "available": True,
        "market_posture": posture,
        "volatility_regime_view": vol_view,
        "gamma_positioning_view": gamma_view,
        "regime_context": regime_label,
        "theta_decay_note": theta_note,
        "observations": observations,
        "risk_warnings": risk_warnings,
        "methodology": "Deterministic mathematical synthesis over validated BSM/Black-76 Greeks, DEX, Gross vs Assumed GEX, IV/HV, and PCR (no LLM price estimation).",
    }
