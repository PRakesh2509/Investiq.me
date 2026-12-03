from __future__ import annotations

from collections import defaultdict
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from app.models.schemas import OptionContractQuote, OptionType

IST = ZoneInfo("Asia/Kolkata")


def classify_oi_buildup(price_change: float, oi_change: int) -> str:
    """
    Standard derivatives OI + Price confirmation taxonomy.
    Requires both price movement and OI movement before classifying direction.
    """
    if abs(oi_change) == 0 or abs(price_change) < 1e-6:
        return "NEUTRAL"
    if price_change > 0 and oi_change > 0:
        return "LONG_BUILDUP"
    if price_change < 0 and oi_change > 0:
        return "SHORT_BUILDUP"
    if price_change > 0 and oi_change < 0:
        return "SHORT_COVERING"
    return "LONG_UNWINDING"


def analyze_options_positioning(
    contracts: list[OptionContractQuote],
    spot_price: float,
    spot_change: float = 0.0,
) -> dict[str, Any]:
    """
    Analyzes CE/PE OI, OI change %, Volume/OI, PCR = PE_OI / CE_OI,
    strike-wise concentration, support/resistance hypotheses, and multi-leg buildup classification
    without blindly tagging CE OI buildup as bearish unless backed by price/spread confirmation.
    """
    by_strike: dict[float, dict[str, OptionContractQuote]] = defaultdict(dict)
    for c in contracts:
        by_strike[c.strike_price][c.option_type.value] = c

    total_ce_oi = sum(c.oi for c in contracts if c.option_type == OptionType.CE)
    total_pe_oi = sum(c.oi for c in contracts if c.option_type == OptionType.PE)
    total_ce_prev_oi = sum(c.prev_oi for c in contracts if c.option_type == OptionType.CE)
    total_pe_prev_oi = sum(c.prev_oi for c in contracts if c.option_type == OptionType.PE)

    total_ce_oi_chg = total_ce_oi - total_ce_prev_oi
    total_pe_oi_chg = total_pe_oi - total_pe_prev_oi

    pcr = round(total_pe_oi / total_ce_oi, 4) if total_ce_oi > 0 else None
    ce_oi_chg_pct = (
        round((total_ce_oi_chg / total_ce_prev_oi) * 100.0, 2) if total_ce_prev_oi > 0 else None
    )
    pe_oi_chg_pct = (
        round((total_pe_oi_chg / total_pe_prev_oi) * 100.0, 2) if total_pe_prev_oi > 0 else None
    )

    strike_rows: list[dict[str, Any]] = []
    highest_ce_oi = (-1, 0.0)
    highest_pe_oi = (-1, 0.0)
    buildup_counts = defaultdict(int)

    for strike in sorted(by_strike.keys()):
        ce = by_strike[strike].get("CE")
        pe = by_strike[strike].get("PE")

        ce_oi = ce.oi if ce else 0
        pe_oi = pe.oi if pe else 0
        ce_chg = (ce.oi - ce.prev_oi) if ce and ce.prev_oi > 0 else 0
        pe_chg = (pe.oi - pe.prev_oi) if pe and pe.prev_oi > 0 else 0
        ce_chg_pct = round((ce_chg / ce.prev_oi) * 100.0, 2) if ce and ce.prev_oi > 0 else None
        pe_chg_pct = round((pe_chg / pe.prev_oi) * 100.0, 2) if pe and pe.prev_oi > 0 else None

        ce_vol_oi = round(ce.volume / ce_oi, 3) if ce and ce_oi > 0 else 0.0
        pe_vol_oi = round(pe.volume / pe_oi, 3) if pe and pe_oi > 0 else 0.0

        ce_px_chg = (ce.ltp - ce.prev_close) if ce and ce.prev_close else 0.0
        pe_px_chg = (pe.ltp - pe.prev_close) if pe and pe.prev_close else 0.0
        ce_buildup = classify_oi_buildup(ce_px_chg, ce_chg)
        pe_buildup = classify_oi_buildup(pe_px_chg, pe_chg)
        buildup_counts[f"CE_{ce_buildup}"] += 1
        buildup_counts[f"PE_{pe_buildup}"] += 1

        if ce_oi > highest_ce_oi[0]:
            highest_ce_oi = (ce_oi, strike)
        if pe_oi > highest_pe_oi[0]:
            highest_pe_oi = (pe_oi, strike)

        strike_rows.append(
            {
                "strike": strike,
                "ce_oi": ce_oi,
                "ce_oi_change": ce_chg,
                "ce_oi_change_pct": ce_chg_pct,
                "ce_volume": ce.volume if ce else 0,
                "ce_vol_oi_ratio": ce_vol_oi,
                "ce_buildup": ce_buildup,
                "pe_oi": pe_oi,
                "pe_oi_change": pe_chg,
                "pe_oi_change_pct": pe_chg_pct,
                "pe_volume": pe.volume if pe else 0,
                "pe_vol_oi_ratio": pe_vol_oi,
                "pe_buildup": pe_buildup,
            }
        )

    hypotheses: list[str] = []
    if highest_ce_oi[0] > 0:
        # Confirm whether CE concentration behaves as resistance vs short-covering squeeze risk
        ce_wall = highest_ce_oi[1]
        if spot_price > ce_wall and spot_change > 0:
            hypotheses.append(
                f"Resistance test / short-covering candidate above high-CE wall {ce_wall}"
            )
        else:
            hypotheses.append(
                f"Call OI concentration hypothesis at {ce_wall} ({highest_ce_oi[0]:,} contracts) — requires price rejection confirmation"
            )
    if highest_pe_oi[0] > 0:
        pe_wall = highest_pe_oi[1]
        hypotheses.append(
            f"Put OI concentration hypothesis at {pe_wall} ({highest_pe_oi[0]:,} contracts) — support valid only while spot holds above {pe_wall}"
        )

    # Multi-evidence positioning bias
    bias_score = 0.0
    if pcr is not None:
        bias_score += max(-40.0, min(40.0, (pcr - 1.0) * 60.0))
    if buildup_counts["CE_SHORT_COVERING"] > buildup_counts["CE_SHORT_BUILDUP"] and spot_change > 0:
        bias_score += 25.0
    if buildup_counts["PE_SHORT_BUILDUP"] > buildup_counts["PE_LONG_UNWINDING"] and spot_change >= 0:
        bias_score += 20.0
    if buildup_counts["CE_SHORT_BUILDUP"] > buildup_counts["CE_SHORT_COVERING"] and spot_change <= 0:
        bias_score -= 25.0

    return {
        "timestamp": datetime.now(IST).isoformat(),
        "pcr": pcr,
        "total_ce_oi": total_ce_oi,
        "total_pe_oi": total_pe_oi,
        "total_ce_oi_change": total_ce_oi_chg,
        "total_pe_oi_change": total_pe_oi_chg,
        "ce_oi_change_pct": ce_oi_chg_pct,
        "pe_oi_change_pct": pe_oi_chg_pct,
        "resistance_strike_hypothesis": highest_ce_oi[1] if highest_ce_oi[0] > 0 else None,
        "support_strike_hypothesis": highest_pe_oi[1] if highest_pe_oi[0] > 0 else None,
        "hypotheses": hypotheses,
        "buildup_summary": dict(buildup_counts),
        "normalized_positioning_score": round(max(-100.0, min(100.0, bias_score)), 2),
        "strikes": strike_rows,
    }
