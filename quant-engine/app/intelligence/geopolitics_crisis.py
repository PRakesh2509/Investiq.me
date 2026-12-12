from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from enum import Enum
import math
from typing import Any, Optional

from .historical_engine import HISTORICAL_CRISIS_LIBRARY


class GeopoliticalEventType(str, Enum):
    WAR_OR_MILITARY_ESCALATION = "WAR_OR_MILITARY_ESCALATION"
    SANCTIONS_AND_TRADE_RESTRICTIONS = "SANCTIONS_AND_TRADE_RESTRICTIONS"
    OIL_AND_ENERGY_DISRUPTION = "OIL_AND_ENERGY_DISRUPTION"
    SHIPPING_CHOKEPOINT_DISRUPTION = "SHIPPING_CHOKEPOINT_DISRUPTION"
    INFLATION_OR_CURRENCY_SHOCK = "INFLATION_OR_CURRENCY_SHOCK"
    BANKING_FAILURE_OR_CREDIT_STRESS = "BANKING_FAILURE_OR_CREDIT_STRESS"
    GLOBAL_RECESSION_SLOWDOWN = "GLOBAL_RECESSION_SLOWDOWN"
    PANDEMIC_HEALTH_EMERGENCY = "PANDEMIC_HEALTH_EMERGENCY"
    CENTRAL_BANK_POLICY_DECISION = "CENTRAL_BANK_POLICY_DECISION"
    MACRO_EQUILIBRIUM = "MACRO_EQUILIBRIUM"


INDIA_SECTORS: tuple[str, ...] = (
    "Indian Equities",
    "Indian Banking",
    "Energy",
    "Defence",
    "Aviation",
    "IT",
    "Pharmaceuticals",
    "Metals",
    "Chemicals",
    "Automobiles",
    "Export-Oriented Industries",
)

# Normalized baseline transmission multipliers per event category across 11 Indian sectors (-1.0 adverse to +1.0 tailwind)
_SECTOR_TRANSMISSION_MATRIX: dict[GeopoliticalEventType, dict[str, float]] = {
    GeopoliticalEventType.WAR_OR_MILITARY_ESCALATION: {
        "Indian Equities": -0.65,
        "Indian Banking": -0.55,
        "Energy": -0.45,
        "Defence": 0.85,
        "Aviation": -0.82,
        "IT": 0.10,
        "Pharmaceuticals": 0.15,
        "Metals": 0.35,
        "Chemicals": -0.40,
        "Automobiles": -0.50,
        "Export-Oriented Industries": -0.35,
    },
    GeopoliticalEventType.OIL_AND_ENERGY_DISRUPTION: {
        "Indian Equities": -0.60,
        "Indian Banking": -0.45,
        "Energy": -0.75,
        "Defence": 0.25,
        "Aviation": -0.90,
        "IT": 0.15,
        "Pharmaceuticals": 0.05,
        "Metals": -0.15,
        "Chemicals": -0.70,
        "Automobiles": -0.65,
        "Export-Oriented Industries": -0.30,
    },
    GeopoliticalEventType.SHIPPING_CHOKEPOINT_DISRUPTION: {
        "Indian Equities": -0.45,
        "Indian Banking": -0.25,
        "Energy": -0.55,
        "Defence": 0.30,
        "Aviation": -0.50,
        "IT": 0.0,
        "Pharmaceuticals": -0.20,
        "Metals": -0.35,
        "Chemicals": -0.60,
        "Automobiles": -0.45,
        "Export-Oriented Industries": -0.75,
    },
    GeopoliticalEventType.SANCTIONS_AND_TRADE_RESTRICTIONS: {
        "Indian Equities": -0.40,
        "Indian Banking": -0.35,
        "Energy": -0.30,
        "Defence": 0.20,
        "Aviation": -0.25,
        "IT": -0.45,
        "Pharmaceuticals": 0.10,
        "Metals": -0.55,
        "Chemicals": 0.25,
        "Automobiles": -0.35,
        "Export-Oriented Industries": -0.72,
    },
    GeopoliticalEventType.INFLATION_OR_CURRENCY_SHOCK: {
        "Indian Equities": -0.58,
        "Indian Banking": -0.52,
        "Energy": -0.40,
        "Defence": 0.0,
        "Aviation": -0.65,
        "IT": 0.45,
        "Pharmaceuticals": 0.30,
        "Metals": 0.20,
        "Chemicals": -0.35,
        "Automobiles": -0.55,
        "Export-Oriented Industries": 0.25,
    },
    GeopoliticalEventType.BANKING_FAILURE_OR_CREDIT_STRESS: {
        "Indian Equities": -0.72,
        "Indian Banking": -0.92,
        "Energy": -0.25,
        "Defence": -0.10,
        "Aviation": -0.35,
        "IT": -0.40,
        "Pharmaceuticals": 0.05,
        "Metals": -0.35,
        "Chemicals": -0.25,
        "Automobiles": -0.55,
        "Export-Oriented Industries": -0.30,
    },
    GeopoliticalEventType.GLOBAL_RECESSION_SLOWDOWN: {
        "Indian Equities": -0.65,
        "Indian Banking": -0.50,
        "Energy": 0.35,
        "Defence": -0.15,
        "Aviation": -0.55,
        "IT": -0.82,
        "Pharmaceuticals": 0.20,
        "Metals": -0.78,
        "Chemicals": -0.55,
        "Automobiles": -0.48,
        "Export-Oriented Industries": -0.80,
    },
    GeopoliticalEventType.PANDEMIC_HEALTH_EMERGENCY: {
        "Indian Equities": -0.78,
        "Indian Banking": -0.72,
        "Energy": -0.60,
        "Defence": -0.10,
        "Aviation": -0.95,
        "IT": 0.40,
        "Pharmaceuticals": 0.80,
        "Metals": -0.50,
        "Chemicals": 0.20,
        "Automobiles": -0.75,
        "Export-Oriented Industries": -0.45,
    },
    GeopoliticalEventType.CENTRAL_BANK_POLICY_DECISION: {
        "Indian Equities": 0.25,
        "Indian Banking": 0.40,
        "Energy": 0.05,
        "Defence": 0.10,
        "Aviation": 0.15,
        "IT": 0.15,
        "Pharmaceuticals": 0.05,
        "Metals": 0.15,
        "Chemicals": 0.10,
        "Automobiles": 0.35,
        "Export-Oriented Industries": 0.10,
    },
    GeopoliticalEventType.MACRO_EQUILIBRIUM: {s: 0.05 for s in INDIA_SECTORS},
}

_KEYWORDS: dict[GeopoliticalEventType, tuple[tuple[str, ...], float]] = {
    GeopoliticalEventType.WAR_OR_MILITARY_ESCALATION: (
        ("war", "missile", "airstrike", "military", "conflict", "escalation", "border", "attack", "nato", "drone"),
        0.88,
    ),
    GeopoliticalEventType.OIL_AND_ENERGY_DISRUPTION: (
        ("crude", "brent", "opec", "refinery", "oil supply", "hormuz", "pipeline", "lng", "barrel"),
        0.84,
    ),
    GeopoliticalEventType.SHIPPING_CHOKEPOINT_DISRUPTION: (
        ("shipping", "red sea", "suez", "freight", "container", "port", "maritime", "blockade"),
        0.76,
    ),
    GeopoliticalEventType.SANCTIONS_AND_TRADE_RESTRICTIONS: (
        ("sanction", "tariff", "trade war", "export ban", "embargo", "import duty", "restriction"),
        0.74,
    ),
    GeopoliticalEventType.BANKING_FAILURE_OR_CREDIT_STRESS: (
        ("bank failure", "bank run", "insolvency", "default", "liquidity crisis", "nbfc", "fdic", "bailout"),
        0.90,
    ),
    GeopoliticalEventType.INFLATION_OR_CURRENCY_SHOCK: (
        ("inflation", "cpi surge", "rupee", "usd/inr", "currency crisis", "depreciation", "yield spike"),
        0.72,
    ),
    GeopoliticalEventType.GLOBAL_RECESSION_SLOWDOWN: (
        ("recession", "contraction", "pmi slump", "layoffs", "hard landing", "global slowdown"),
        0.78,
    ),
    GeopoliticalEventType.PANDEMIC_HEALTH_EMERGENCY: (
        ("pandemic", "lockdown", "quarantine", "outbreak", "virus", "who emergency"),
        0.85,
    ),
    GeopoliticalEventType.CENTRAL_BANK_POLICY_DECISION: (
        ("rbi", "mpc", "repo rate", "fomc", "federal reserve", "ecb", "rate cut", "rate hike", "monetary policy"),
        0.58,
    ),
}


@dataclass
class SeverityBreakdown:
    impact: float            # [0, 1] scale
    source_confidence: float # [0, 1] scale
    market_relevance: float  # [0, 1] scale
    transmission_risk: float # [0, 1] scale
    event_severity: float    # Impact * Source Confidence * Market Relevance * Transmission Risk
    scale_definition: str = "All four factors strictly normalized on [0.0, 1.0]; Event Severity in [0.0, 1.0]."


def classify_event_text(
    headline: str,
    summary: str = "",
    source_name: str = "Verified Wire",
    source_confidence: float = 0.78,
    published_ts: Optional[str] = None,
) -> dict[str, Any]:
    text = f"{headline} {summary}".lower()
    best_type = GeopoliticalEventType.MACRO_EQUILIBRIUM
    best_hits = 0
    base_impact = 0.25

    for evt_type, (words, weight) in _KEYWORDS.items():
        hits = sum(1 for w in words if w in text)
        if hits > best_hits:
            best_hits = hits
            best_type = evt_type
            base_impact = weight

    # Escalation / intensity boosters normalized strictly to [0, 1]
    intensity_boost = 0.0
    if any(w in text for w in ("emergency", "severe", "surge", "halt", "crisis", "full-scale")):
        intensity_boost += 0.10
    if any(w in text for w in ("ease", "truce", "ceasefire", "talks", "calm", "pause", "stabilize")):
        intensity_boost -= 0.16

    impact = round(min(1.0, max(0.05, base_impact + intensity_boost if best_hits > 0 else 0.20)), 4)
    conf = round(min(1.0, max(0.05, float(source_confidence))), 4)

    # Indian & global market relevance
    india_direct = any(w in text for w in ("india", "rbi", "nifty", "rupee", "inr", "mumbai", "nse", "sebi", "crude"))
    relevance = round(min(1.0, max(0.25, 0.85 if india_direct else (0.70 if best_hits >= 2 else 0.50))), 4)

    # Direct supply-chain/oil/banking transmission multiplier
    transmission = round(
        min(
            1.0,
            max(
                0.20,
                0.82
                if best_type
                in (
                    GeopoliticalEventType.OIL_AND_ENERGY_DISRUPTION,
                    GeopoliticalEventType.BANKING_FAILURE_OR_CREDIT_STRESS,
                    GeopoliticalEventType.WAR_OR_MILITARY_ESCALATION,
                )
                else 0.58,
            ),
        ),
        4,
    )

    severity = round(impact * conf * relevance * transmission, 4)
    breakdown = SeverityBreakdown(
        impact=impact,
        source_confidence=conf,
        market_relevance=relevance,
        transmission_risk=transmission,
        event_severity=severity,
    )

    sector_map = _SECTOR_TRANSMISSION_MATRIX[best_type]
    sector_transmission = [
        {
            "sector": sec,
            "sensitivity": round(score, 2),
            "severity_weighted_impact": round(score * severity, 4),
            "stance": "TAILWIND" if score >= 0.2 else ("HEADWIND" if score <= -0.25 else "MIXED_NEUTRAL"),
        }
        for sec, score in sector_map.items()
    ]

    return {
        "headline": headline,
        "source": source_name,
        "publication_ts": published_ts or datetime.now(timezone.utc).isoformat(),
        "event_type": best_type.value,
        "severity_breakdown": asdict(breakdown),
        "sector_transmission": sector_transmission,
        "directional_disclaimer": "Headline event alone NEVER predicts market direction; aggregated with regime and volatility states.",
    }


def evaluate_geopolitical_and_crisis_state(
    events: list[dict[str, Any]],
    realized_vol_pct: float = 14.5,
    india_vix: Optional[float] = None,
    regime_crisis_prob: float = 0.05,
) -> dict[str, Any]:
    """
    Aggregates classified geopolitical/macro events into:
      - Portfolio-level normalized severity index [0, 1]
      - 11-sector net Indian transmission scores
      - Matched Historical Crisis Analogues (Module 2 -> Module 4)
      - 4-Scenario Statistical Probability Matrix (Base, Bullish, Bearish, Severe Stress) summing to 1.0
    """
    classified = [
        classify_event_text(
            headline=str(e.get("headline") or ""),
            summary=str(e.get("summary") or e.get("factSummary") or ""),
            source_name=str(e.get("source") or "External Feed"),
            source_confidence=float(e.get("confidence") or 0.75),
            published_ts=e.get("publishedAt") or e.get("publication_ts"),
        )
        for e in events
        if e.get("headline")
    ]

    if not classified:
        classified = [
            classify_event_text(
                headline="No acute external crisis wire supplied; baseline statistical monitoring active.",
                source_name="InvestIQ Internal Monitor",
                source_confidence=0.90,
            )
        ]

    # Aggregate severity from the top 4 non-equilibrium risk events (avoids false saturation on high news volume)
    risk_sevs = sorted(
        (
            c["severity_breakdown"]["event_severity"]
            for c in classified
            if c["event_type"] != GeopoliticalEventType.MACRO_EQUILIBRIUM.value
        ),
        reverse=True,
    )[:4]
    if not risk_sevs:
        risk_sevs = [max((c["severity_breakdown"]["event_severity"] for c in classified), default=0.05)]
    survival = 1.0
    for s in risk_sevs:
        survival *= (1.0 - min(0.95, s * 0.72))
    aggregate_severity = round(min(1.0, max(0.0, 1.0 - survival)), 4)

    # Aggregate 11-sector exposure across active events
    sector_accum = {sec: 0.0 for sec in INDIA_SECTORS}
    for c in classified:
        for row in c["sector_transmission"]:
            sector_accum[row["sector"]] += float(row["severity_weighted_impact"])
    norm_factor = max(len(classified) ** 0.5, 1.0)
    sector_summary = [
        {
            "sector": sec,
            "net_transmission_score": round(max(-1.0, min(1.0, sector_accum[sec] / norm_factor)), 4),
            "direction": (
                "BENEFICIARY"
                if sector_accum[sec] / norm_factor >= 0.10
                else ("ADVERSE_EXPOSURE" if sector_accum[sec] / norm_factor <= -0.10 else "NEUTRAL")
            ),
        }
        for sec in INDIA_SECTORS
    ]

    # Match top historical crisis analogues
    active_types = {c["event_type"] for c in classified}
    analogues: list[dict[str, Any]] = []
    for crisis in HISTORICAL_CRISIS_LIBRARY:
        sim = 0.25
        cat_u = crisis.category.upper()
        if "WAR" in active_types or GeopoliticalEventType.WAR_OR_MILITARY_ESCALATION.value in active_types:
            if "WAR" in cat_u or "GEOPOLITICAL" in cat_u:
                sim += 0.45
        if GeopoliticalEventType.OIL_AND_ENERGY_DISRUPTION.value in active_types and "OIL" in cat_u or "GEOPOLITICAL" in cat_u:
            sim += 0.30
        if GeopoliticalEventType.BANKING_FAILURE_OR_CREDIT_STRESS.value in active_types and "BANKING" in cat_u:
            sim += 0.45
        if GeopoliticalEventType.INFLATION_OR_CURRENCY_SHOCK.value in active_types and "INFLATION" in cat_u:
            sim += 0.40
        if GeopoliticalEventType.PANDEMIC_HEALTH_EMERGENCY.value in active_types and "PANDEMIC" in cat_u:
            sim += 0.50
        analogues.append(
            {
                "crisis_id": crisis.crisis_id,
                "title": crisis.title,
                "similarity_score": round(min(0.98, sim), 3),
                "historical_nifty_drawdown_pct": crisis.nifty_drawdown_pct,
                "historical_vix_peak": crisis.india_vix_peak,
                "recovery_trading_days": crisis.recovery_trading_days,
                "affected_sectors": list(crisis.affected_sectors),
            }
        )
    analogues.sort(key=lambda x: x["similarity_score"], reverse=True)

    # Statistical 4-Scenario Probability Estimator using logistic softmax over volatility & severity
    vol_eff = max(float(india_vix or realized_vol_pct), 8.0)
    stress_signal = 2.4 * aggregate_severity + 2.2 * float(regime_crisis_prob) + max(0.0, (vol_eff - 15.0) / 14.0)

    logits = {
        "BASE": 1.65 - 0.55 * stress_signal,
        "BULLISH": 0.90 - 0.95 * stress_signal,
        "BEARISH": 0.45 + 0.70 * stress_signal,
        "SEVERE_STRESS": -1.40 + 1.35 * stress_signal,
    }
    exps = {k: math.exp(max(-10.0, min(10.0, v))) for k, v in logits.items()}
    z = sum(exps.values())
    scenarios = [
        {
            "scenario": "BASE",
            "label": "Base Case (Range-Bound / Macro Digestion)",
            "probability": round(exps["BASE"] / z, 4),
            "expected_30d_nifty_band_pct": [-2.5, 3.0],
        },
        {
            "scenario": "BULLISH",
            "label": "Bullish Case (De-escalation & Flows Support)",
            "probability": round(exps["BULLISH"] / z, 4),
            "expected_30d_nifty_band_pct": [2.5, 6.5],
        },
        {
            "scenario": "BEARISH",
            "label": "Bearish Case (Sticky Vol & Risk-Off Flows)",
            "probability": round(exps["BEARISH"] / z, 4),
            "expected_30d_nifty_band_pct": [-6.5, -2.0],
        },
        {
            "scenario": "SEVERE_STRESS",
            "label": "Severe Stress Case (Tail Shock / Liquidity Contagion)",
            "probability": round(exps["SEVERE_STRESS"] / z, 4),
            "expected_30d_nifty_band_pct": [-18.0, -7.0],
        },
    ]

    risk_tier = (
        "CRITICAL"
        if aggregate_severity >= 0.42 or stress_signal >= 2.2
        else ("ELEVATED" if aggregate_severity >= 0.25 or stress_signal >= 1.25 else ("MODERATE" if aggregate_severity >= 0.14 else "BENIGN"))
    )

    return {
        "risk_tier": risk_tier,
        "aggregate_severity": aggregate_severity,
        "formula": "Event Severity = Impact * Source Confidence * Market Relevance * Transmission Risk (each in [0, 1])",
        "events": classified,
        "india_sector_transmission": sector_summary,
        "historical_analogues": analogues[:4],
        "scenario_probabilities": scenarios,
        "modeling_rule": "Multiple statistical scenarios estimated from severity, volatility and regime posteriors; headlines never act as standalone trade triggers.",
    }
