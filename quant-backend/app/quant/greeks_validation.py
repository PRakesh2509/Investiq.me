from __future__ import annotations

from datetime import datetime
from typing import Optional
from zoneinfo import ZoneInfo

from app.models.schemas import BsmGreeksResult, GreeksValidationEntry, OptionContractQuote

IST = ZoneInfo("Asia/Kolkata")


def _diff(dhan_val: Optional[float], calc_val: Optional[float]) -> tuple[Optional[float], Optional[float]]:
    if dhan_val is None or calc_val is None:
        return None, None
    abs_diff = round(calc_val - dhan_val, 6)
    pct_diff = round((abs(abs_diff) / abs(dhan_val)) * 100.0, 4) if abs(dhan_val) > 1e-8 else None
    return abs_diff, pct_diff


def build_greeks_validation_report(
    contracts: list[OptionContractQuote],
    calculated: list[BsmGreeksResult],
    timestamp: Optional[datetime] = None,
) -> dict:
    """
    Compares independent BSM calculations against Dhan-provided Greeks without ever overwriting
    independent calculations.
    """
    ts = timestamp or datetime.now(IST)
    calc_map = {(g.strike_price, g.option_type): g for g in calculated}
    entries: list[GreeksValidationEntry] = []

    iv_diffs: list[float] = []
    delta_diffs: list[float] = []

    for c in contracts:
        g = calc_map.get((c.strike_price, c.option_type))
        if g is None:
            continue
        d_abs, d_pct = _diff(c.dhan_delta, g.delta)
        g_abs, g_pct = _diff(c.dhan_gamma, g.gamma)
        t_abs, t_pct = _diff(c.dhan_theta, g.theta)
        v_abs, v_pct = _diff(c.dhan_vega, g.vega)
        iv_abs, iv_pct = _diff(c.dhan_iv, g.implied_volatility)

        if iv_abs is not None:
            iv_diffs.append(abs(iv_abs))
        if d_abs is not None:
            delta_diffs.append(abs(d_abs))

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
                dhan_delta=c.dhan_delta,
                calculated_delta=g.delta,
                delta_abs_diff=d_abs,
                delta_pct_diff=d_pct,
                dhan_gamma=c.dhan_gamma,
                calculated_gamma=g.gamma,
                gamma_abs_diff=g_abs,
                gamma_pct_diff=g_pct,
                dhan_theta=c.dhan_theta,
                calculated_theta=g.theta,
                theta_abs_diff=t_abs,
                theta_pct_diff=t_pct,
                dhan_vega=c.dhan_vega,
                calculated_vega=g.vega,
                vega_abs_diff=v_abs,
                vega_pct_diff=v_pct,
                dhan_iv=c.dhan_iv,
                calculated_iv=g.implied_volatility,
                iv_abs_diff=iv_abs,
                iv_pct_diff=iv_pct,
            )
        )

    return {
        "timestamp": ts.isoformat(),
        "calculation_source": "INDEPENDENT_BSM_DIVIDEND_MODEL",
        "model_version": calculated[0].model_version if calculated else "BSM_DIV_v1.2",
        "compared_contracts": len(entries),
        "mean_abs_iv_diff": round(sum(iv_diffs) / len(iv_diffs), 4) if iv_diffs else None,
        "mean_abs_delta_diff": round(sum(delta_diffs) / len(delta_diffs), 5) if delta_diffs else None,
        "entries": [e.model_dump(mode="json") for e in entries],
    }
