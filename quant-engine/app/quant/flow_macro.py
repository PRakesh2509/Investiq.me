from __future__ import annotations

from datetime import datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")

VERIFIED_MACRO_SOURCES = frozenset(
    {
        "RBI",
        "NSE_INDIA",
        "BSE_INDIA",
        "SEBI",
        "FEDERAL_RESERVE",
        "PIB_INDIA",
        "ECONOMIC_TIMES_RSS",
        "LIVEMINT_RSS",
        "MONEYCONTROL_RSS",
    }
)


def evaluate_institutional_flow_and_macro(
    india_vix: Optional[float],
    advances: Optional[int],
    declines: Optional[int],
    fii_net_cash_cr: Optional[float],
    dii_net_cash_cr: Optional[float],
    participant_fii_index_fut_net: Optional[int],
    sector_returns: dict[str, float],
    verified_events: list[dict[str, Any]],
    now: Optional[datetime] = None,
) -> dict[str, Any]:
    """
    Separates directly OBSERVED metrics from INFERRED directional regimes.
    Rejects social media / unverified sources and stale (>24h) breaking events from affecting scores.
    """
    ref_now = (now or datetime.now(IST)).astimezone(IST)

    # 1. Breadth score (observed advances vs declines)
    breadth_ratio: Optional[float] = None
    breadth_score = 0.0
    if advances is not None and declines is not None and (advances + declines) > 0:
        breadth_ratio = round(advances / (advances + declines), 4)
        breadth_score += (breadth_ratio - 0.5) * 120.0  # -60 to +60

    # 2. Institutional FII + DII net flow score
    if fii_net_cash_cr is not None:
        breadth_score += max(-25.0, min(25.0, fii_net_cash_cr / 100.0))
    if dII := dii_net_cash_cr:
        breadth_score += max(-15.0, min(15.0, dII / 150.0))
    if participant_fii_index_fut_net is not None:
        breadth_score += max(-20.0, min(20.0, participant_fii_index_fut_net / 2500.0))

    # 3. Verified Macro / RBI / US Fed / Geopolitical events (filter out stale & unverified)
    fresh_verified: list[dict[str, Any]] = []
    rejected_count = 0
    for ev in verified_events:
        source = str(ev.get("source") or "").upper()
        is_verified = bool(ev.get("is_verified")) and source in VERIFIED_MACRO_SOURCES
        ts_raw = ev.get("published_at")
        if isinstance(ts_raw, str):
            pub_dt = datetime.fromisoformat(ts_raw.replace("Z", "+00:00")).astimezone(IST)
        elif isinstance(ts_raw, datetime):
            pub_dt = ts_raw.astimezone(IST)
        else:
            rejected_count += 1
            continue

        age_hours = (ref_now - pub_dt).total_seconds() / 3600.0
        if not is_verified or age_hours > 24.0 or age_hours < -0.5:
            rejected_count += 1
            continue

        fresh_verified.append(
            {
                "source": source,
                "headline": ev.get("headline", ""),
                "published_at": pub_dt.isoformat(),
                "relevance": float(ev.get("relevance", 0.5)),
                "sentiment": float(ev.get("sentiment", 0.0)),  # [-1, +1]
                "confidence": float(ev.get("confidence", 0.7)),
                "event_impact": ev.get("event_impact", "MEDIUM"),
            }
        )

    macro_score = 0.0
    if fresh_verified:
        weighted_sum = sum(
            e["sentiment"] * e["relevance"] * e["confidence"] * 100.0 for e in fresh_verified
        )
        weight_tot = sum(e["relevance"] * e["confidence"] for e in fresh_verified)
        if weight_tot > 0:
            macro_score = weighted_sum / weight_tot

    top_sectors = sorted(sector_returns.items(), key=lambda kv: kv[1], reverse=True)
    vix_state = "UNKNOWN"
    if india_vix is not None:
        vix_state = (
            "COMPRESSED" if india_vix < 12.0 else ("ELEVATED" if india_vix > 20.0 else "NORMAL")
        )

    return {
        "observed": {
            "india_vix": india_vix,
            "vix_state": vix_state,
            "advances": advances,
            "declines": declines,
            "breadth_ratio": breadth_ratio,
            "fii_net_cash_cr": fii_net_cash_cr,
            "dii_net_cash_cr": dii_net_cash_cr,
            "participant_fii_index_fut_net": participant_fii_index_fut_net,
            "leading_sectors": top_sectors[:3],
            "lagging_sectors": top_sectors[-3:] if len(top_sectors) >= 3 else [],
            "verified_events": fresh_verified,
            "rejected_stale_or_unverified_count": rejected_count,
        },
        "inferred": {
            "normalized_breadth_institutional_score": round(max(-100.0, min(100.0, breadth_score)), 2),
            "normalized_macro_news_score": round(max(-100.0, min(100.0, macro_score)), 2),
            "high_impact_event_active": any(e["event_impact"] == "HIGH" for e in fresh_verified),
        },
    }
