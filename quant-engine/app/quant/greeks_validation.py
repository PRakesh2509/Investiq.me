from __future__ import annotations

from datetime import datetime
from typing import Optional
from zoneinfo import ZoneInfo

from app.models.schemas import BsmGreeksResult, GreeksValidationEntry, OptionContractQuote

IST = ZoneInfo("Asia/Kolkata")


def _diff(
    provider_val: Optional[float], calc_val: Optional[float]
) -> tuple[Optional[float], Optional[float]]:
    if provider_val is None or calc_val is None:
        return None, None
    abs_diff = round(calc_val - provider_val, 6)
    pct_diff = round((abs(abs_diff) / abs(provider_val)) * 100.0, 4) if abs(provider_val) > 1e-8 else None
    return abs_diff, pct_diff


def _classify_validation_status(
    solver_converged: bool,
    iv_abs_diff: Optional[float],
    delta_abs_diff: Optional[float],
    has_provider: bool,
) -> str:
    if not solver_converged:
        return "NON_CONVERGENT"
    if not has_provider:
        return "NO_PROVIDER_BASELINE"
    if (iv_abs_diff is not None and abs(iv_abs_diff) > 5.0) or (
        delta_abs_diff is not None and abs(delta_abs_diff) > 0.12
    ):
        return "DIVERGENT"
    if (iv_abs_diff is not None and abs(iv_abs_diff) > 1.5) or (
        delta_abs_diff is not None and abs(delta_abs_diff) > 0.04
    ):
        return "MINOR_DIVERGENCE"
    return "MATCH"


def build_greeks_validation_report(
    contracts: list[OptionContractQuote],
    calculated: list[BsmGreeksResult],
    timestamp: Optional[datetime] = None,
) -> dict:
    """
    Compares independent InvestIQ BSM-Dividend calculations against Upstox provider-supplied
    Greeks (Delta, Gamma, Theta, Vega, Rho, IV) side by side without ever overwriting one source
    with the other.
    """
    ts = timestamp or datetime.now(IST)
    calc_map = {(g.strike_price, g.option_type): g for g in calculated}
    entries: list[GreeksValidationEntry] = []

    iv_diffs: list[float] = []
    delta_diffs: list[float] = []
    rho_diffs: list[float] = []

    for c in contracts:
        g = calc_map.get((c.strike_price, c.option_type))
        if g is None:
            continue
        d_abs, d_pct = _diff(c.provider_delta, g.delta)
        g_abs, g_pct = _diff(c.provider_gamma, g.gamma)
        t_abs, t_pct = _diff(c.provider_theta, g.theta)
        v_abs, v_pct = _diff(c.provider_vega, g.vega)
        r_abs, r_pct = _diff(c.provider_rho, g.rho)
        iv_abs, iv_pct = _diff(c.provider_iv, g.implied_volatility)

        if iv_abs is not None:
            iv_diffs.append(abs(iv_abs))
        if d_abs is not None:
            delta_diffs.append(abs(d_abs))
        if r_abs is not None:
            rho_diffs.append(abs(r_abs))

        has_prov = any(
            v is not None
            for v in (
                c.provider_delta,
                c.provider_gamma,
                c.provider_theta,
                c.provider_vega,
                c.provider_rho,
                c.provider_iv,
            )
        )
        vstatus = _classify_validation_status(g.solver_converged, iv_abs, d_abs, has_prov)

        entries.append(
            GreeksValidationEntry(
                strike_price=c.strike_price,
                option_type=c.option_type,
                expiry_date=c.expiry_date,
                timestamp=ts,
                model_configuration={
                    "model_version": g.model_version,
                    "risk_free_rate": g.risk_free_rate,
                    "dividend_yield": g.dividend_yield,
                    "time_to_expiry_years": round(g.time_to_expiry_years, 6),
                },
                provider_delta=c.provider_delta,
                calculated_delta=g.delta,
                delta_abs_diff=d_abs,
                delta_pct_diff=d_pct,
                provider_gamma=c.provider_gamma,
                calculated_gamma=g.gamma,
                gamma_abs_diff=g_abs,
                gamma_pct_diff=g_pct,
                provider_theta=c.provider_theta,
                calculated_theta=g.theta,
                theta_abs_diff=t_abs,
                theta_pct_diff=t_pct,
                provider_vega=c.provider_vega,
                calculated_vega=g.vega,
                vega_abs_diff=v_abs,
                vega_pct_diff=v_pct,
                provider_rho=c.provider_rho,
                calculated_rho=g.rho,
                rho_abs_diff=r_abs,
                rho_pct_diff=r_pct,
                provider_iv=c.provider_iv,
                calculated_iv=g.implied_volatility,
                iv_abs_diff=iv_abs,
                iv_pct_diff=iv_pct,
                validation_status=vstatus,
            )
        )

    return {
        "timestamp": ts.isoformat(),
        "calculation_source": "INDEPENDENT_BSM_DIVIDEND_MODEL",
        "provider_baseline": "UPSTOX_MARKET_DATA",
        "model_version": calculated[0].model_version if calculated else "BSM_DIV_v1.2",
        "compared_contracts": len(entries),
        "converged_contracts": sum(1 for g in calculated if g.solver_converged),
        "non_convergent_contracts": sum(1 for g in calculated if not g.solver_converged),
        "mean_abs_iv_diff": round(sum(iv_diffs) / len(iv_diffs), 4) if iv_diffs else None,
        "mean_abs_delta_diff": round(sum(delta_diffs) / len(delta_diffs), 5) if delta_diffs else None,
        "mean_abs_rho_diff": round(sum(rho_diffs) / len(rho_diffs), 5) if rho_diffs else None,
        "entries": [e.model_dump(mode="json") for e in entries],
    }
