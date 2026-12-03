from __future__ import annotations

import math
from typing import Any, Optional

import numpy as np

from app.models.schemas import BsmGreeksResult, OptionType


def historical_volatility(closes: list[float], window: int = 20, trading_days: int = 252) -> Optional[float]:
    if len(closes) < window + 1:
        return None
    arr = np.asarray(closes[-(window + 1) :], dtype=float)
    if np.any(arr <= 0):
        return None
    log_rets = np.diff(np.log(arr))
    std = float(np.std(log_rets, ddof=1))
    return round(std * math.sqrt(trading_days) * 100.0, 2)


def realized_volatility(intraday_closes: list[float], annualization_periods: float = 252.0 * 75.0) -> Optional[float]:
    if len(intraday_closes) < 10:
        return None
    arr = np.asarray(intraday_closes, dtype=float)
    if np.any(arr <= 0):
        return None
    log_rets = np.diff(np.log(arr))
    std = float(np.std(log_rets, ddof=1))
    return round(std * math.sqrt(annualization_periods) * 100.0, 2)


def analyze_volatility(
    greeks: list[BsmGreeksResult],
    spot_price: float,
    historical_iv_series: list[float],
    daily_closes: list[float],
    intraday_closes: list[float],
    term_structure: Optional[list[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """
    Computes ATM IV, IV Rank, IV Percentile, Smile, Skew, Term Structure, HV/RV,
    IV Expansion/Contraction, and Volatility Regime classification.
    """
    valid = [g for g in greeks if g.solver_converged and g.implied_volatility is not None]
    if not valid or spot_price <= 0:
        return {
            "available": False,
            "atm_iv": None,
            "iv_regime": "NORMAL_VOLATILITY",
            "reason": "No converged independent IV points available.",
        }

    strikes = sorted({g.strike_price for g in valid})
    atm_strike = min(strikes, key=lambda k: abs(k - spot_price))
    atm_ivs = [
        g.implied_volatility
        for g in valid
        if g.strike_price == atm_strike and g.implied_volatility is not None
    ]
    atm_iv = round(sum(atm_ivs) / len(atm_ivs), 2) if atm_ivs else None

    # IV Smile across strikes
    smile_map: dict[float, dict[str, Optional[float]]] = {}
    for g in valid:
        row = smile_map.setdefault(g.strike_price, {"strike": g.strike_price, "ce_iv": None, "pe_iv": None})
        if g.option_type == OptionType.CE:
            row["ce_iv"] = g.implied_volatility
        else:
            row["pe_iv"] = g.implied_volatility

    smile = [smile_map[k] for k in sorted(smile_map.keys())]

    # Skew = ~2% OTM PE IV minus ~2% OTM CE IV
    otm_pe = [g for g in valid if g.option_type == OptionType.PE and g.strike_price <= spot_price * 0.985]
    otm_ce = [g for g in valid if g.option_type == OptionType.CE and g.strike_price >= spot_price * 1.015]
    iv_skew: Optional[float] = None
    if otm_pe and otm_ce:
        pe_ref = max(otm_pe, key=lambda x: x.strike_price)
        ce_ref = min(otm_ce, key=lambda x: x.strike_price)
        if pe_ref.implied_volatility is not None and ce_ref.implied_volatility is not None:
            iv_skew = round(pe_ref.implied_volatility - ce_ref.implied_volatility, 2)

    iv_rank: Optional[float] = None
    iv_percentile: Optional[float] = None
    iv_trend = "FLAT"
    if atm_iv is not None and len(historical_iv_series) >= 5:
        iv_min = min(historical_iv_series)
        iv_max = max(historical_iv_series)
        if iv_max > iv_min:
            iv_rank = round(((atm_iv - iv_min) / (iv_max - iv_min)) * 100.0, 2)
        below = sum(1 for x in historical_iv_series if x <= atm_iv)
        iv_percentile = round((below / len(historical_iv_series)) * 100.0, 2)
        recent_avg = sum(historical_iv_series[-5:]) / 5.0
        if atm_iv > recent_avg * 1.05:
            iv_trend = "IV_EXPANSION"
        elif atm_iv < recent_avg * 0.95:
            iv_trend = "IV_CONTRACTION"

    hv_20 = historical_volatility(daily_closes, window=20)
    rv_intraday = realized_volatility(intraday_closes)
    iv_rv_spread = round(atm_iv - hv_20, 2) if (atm_iv is not None and hv_20 is not None) else None

    if atm_iv is not None and (atm_iv < 12.0 or (iv_rank is not None and iv_rank < 25.0)):
        regime = "LOW_VOLATILITY"
    elif atm_iv is not None and (atm_iv > 20.0 or (iv_rank is not None and iv_rank > 75.0)):
        regime = "HIGH_VOLATILITY"
    else:
        regime = "NORMAL_VOLATILITY"

    return {
        "available": True,
        "atm_strike": atm_strike,
        "atm_iv": atm_iv,
        "iv_rank": iv_rank,
        "iv_percentile": iv_percentile,
        "iv_skew": iv_skew,
        "iv_smile": smile,
        "iv_term_structure": term_structure or [],
        "hv_20": hv_20,
        "rv_intraday": rv_intraday,
        "iv_rv_spread": iv_rv_spread,
        "iv_trend": iv_trend,
        "iv_regime": regime,
    }
