from __future__ import annotations

from typing import Any, Optional

from app.quant.positioning import classify_oi_buildup


def analyze_futures(
    futures_ltp: Optional[float],
    futures_prev_close: Optional[float],
    spot_ltp: float,
    spot_prev_close: Optional[float],
    futures_oi: Optional[int],
    futures_prev_oi: Optional[int],
    futures_volume: Optional[int],
    next_month_oi: Optional[int] = None,
) -> dict[str, Any]:
    """
    Analyzes Futures vs Spot basis, OI changes, rollover %, divergence,
    and confirmed buildup state.
    """
    if futures_ltp is None or futures_ltp <= 0 or spot_ltp <= 0:
        return {
            "available": False,
            "reason": "Futures LTP or Spot LTP unavailable from Upstox futures market data feed.",
        }

    basis = round(futures_ltp - spot_ltp, 2)
    basis_pct = round((basis / spot_ltp) * 100.0, 4)
    regime = "PREMIUM" if basis > 0 else ("DISCOUNT" if basis < 0 else "PARITY")

    fut_px_chg = (futures_ltp - futures_prev_close) if futures_prev_close else 0.0
    spot_px_chg = (spot_ltp - spot_prev_close) if spot_prev_close else 0.0
    oi_val = futures_oi or 0
    prev_oi_val = futures_prev_oi or 0
    oi_chg = oi_val - prev_oi_val if prev_oi_val > 0 else 0

    buildup = classify_oi_buildup(fut_px_chg, oi_chg)
    rollover_pct: Optional[float] = None
    if next_month_oi is not None and (oi_val + next_month_oi) > 0:
        rollover_pct = round((next_month_oi / (oi_val + next_month_oi)) * 100.0, 2)

    divergence: Optional[str] = None
    if futures_prev_close and spot_prev_close:
        fut_ret = (futures_ltp - futures_prev_close) / futures_prev_close
        spot_ret = (spot_ltp - spot_prev_close) / spot_prev_close
        if (fut_ret - spot_ret) > 0.002:
            divergence = "FUTURES_OUTPERFORMING_SPOT_PREMIUM_EXPANSION"
        elif (spot_ret - fut_ret) > 0.002:
            divergence = "FUTURES_LAGGING_SPOT_BASIS_COMPRESSION"
        else:
            divergence = "ALIGNED"

    vol_confirmed = bool(futures_volume and futures_volume > 0)
    score = 0.0
    if buildup == "LONG_BUILDUP" and vol_confirmed:
        score += 55.0
    elif buildup == "SHORT_COVERING" and vol_confirmed:
        score += 35.0
    elif buildup == "SHORT_BUILDUP" and vol_confirmed:
        score -= 55.0
    elif buildup == "LONG_UNWINDING" and vol_confirmed:
        score -= 35.0

    return {
        "available": True,
        "futures_ltp": round(futures_ltp, 2),
        "spot_ltp": round(spot_ltp, 2),
        "basis": basis,
        "basis_pct": basis_pct,
        "cost_of_carry_state": regime,
        "oi": oi_val,
        "prev_oi": prev_oi_val,
        "oi_change": oi_chg,
        "volume": futures_volume or 0,
        "rollover_pct": rollover_pct,
        "buildup_type": buildup,
        "volume_confirmed": vol_confirmed,
        "futures_spot_divergence": divergence,
        "normalized_futures_score": round(max(-100.0, min(100.0, score)), 2),
    }
