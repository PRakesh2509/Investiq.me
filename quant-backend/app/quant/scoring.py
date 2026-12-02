from __future__ import annotations

from datetime import datetime
from typing import Optional
from zoneinfo import ZoneInfo

from app.models.schemas import FactorScoreDetail, MultiFactorScoreResult

IST = ZoneInfo("Asia/Kolkata")

# Module 11 exact initial weights summing to 1.00 (100%)
FACTOR_WEIGHTS: dict[str, float] = {
    "options_positioning": 0.15,
    "greeks_and_gamma": 0.15,
    "iv_and_volatility": 0.15,
    "technical_analysis": 0.15,
    "futures_and_volume": 0.10,
    "market_breadth_institutional": 0.10,
    "news_and_macro": 0.05,
    "liquidity_and_execution": 0.05,
    "historical_strategy_performance": 0.10,
}


def _clamp100(val: float) -> float:
    return max(-100.0, min(100.0, float(val)))


def compute_multi_factor_score(
    underlying: str,
    factor_scores: dict[str, Optional[float]],
    factor_evidence: dict[str, str],
    market_regime: str,
    weights: Optional[dict[str, float]] = None,
    timestamp: Optional[datetime] = None,
) -> MultiFactorScoreResult:
    """
    Normalizes all 9 factors in [-100, +100].
    Formula: Final Score = Sum(Weight_i * Normalized Factor Score_i)
    Missing factors (None) contribute 0 and reduce data_quality_score proportionally.
    Final score explicitly does NOT represent probability of profit.
    """
    w_map = weights or FACTOR_WEIGHTS
    details: list[FactorScoreDetail] = []
    available_weight = 0.0
    final_sum = 0.0
    pos_scores: list[float] = []
    neg_scores: list[float] = []

    for name, weight in w_map.items():
        raw_val = factor_scores.get(name)
        ev = factor_evidence.get(name, "No evidence supplied")
        if raw_val is None:
            details.append(
                FactorScoreDetail(
                    factor_name=name,
                    weight=weight,
                    normalized_score=None,
                    weighted_contribution=0.0,
                    available=False,
                    evidence=ev,
                )
            )
            continue

        norm = round(_clamp100(raw_val), 2)
        contrib = round(weight * norm, 4)
        final_sum += contrib
        available_weight += weight
        if norm > 5.0:
            pos_scores.append(norm)
        elif norm < -5.0:
            neg_scores.append(abs(norm))

        details.append(
            FactorScoreDetail(
                factor_name=name,
                weight=weight,
                normalized_score=norm,
                weighted_contribution=contrib,
                available=True,
                evidence=ev,
            )
        )

    bullish_score = round(min(100.0, max(0.0, (final_sum + 100.0) / 2.0)), 2) if final_sum >= 0 else round(
        sum(d.weighted_contribution for d in details if d.weighted_contribution > 0), 2
    )
    bearish_score = round(min(100.0, max(0.0, (-final_sum + 100.0) / 2.0)), 2) if final_sum < 0 else round(
        abs(sum(d.weighted_contribution for d in details if d.weighted_contribution < 0)), 2
    )

    total_active = sum(1 for d in details if d.available and (d.normalized_score or 0) != 0)
    bull_count = sum(1 for d in details if (d.normalized_score or 0) > 10.0)
    bear_count = sum(1 for d in details if (d.normalized_score or 0) < -10.0)
    agreement = (
        round((max(bull_count, bear_count) / total_active) * 100.0, 2) if total_active > 0 else 0.0
    )

    conflicts: list[str] = []
    if bull_count > 0 and bear_count > 0:
        bull_names = [d.factor_name for d in details if (d.normalized_score or 0) > 10.0]
        bear_names = [d.factor_name for d in details if (d.normalized_score or 0) < -10.0]
        conflicts.append(f"Bullish [{', '.join(bull_names)}] vs Bearish [{', '.join(bear_names)}]")

    data_quality_score = round(available_weight * 100.0, 2)

    return MultiFactorScoreResult(
        underlying=underlying,
        timestamp=timestamp or datetime.now(IST),
        final_score=round(_clamp100(final_sum), 2),
        bullish_score=max(0.0, min(100.0, bullish_score)),
        bearish_score=max(0.0, min(100.0, bearish_score)),
        signal_agreement=agreement,
        conflicting_indicators=conflicts,
        data_quality_score=data_quality_score,
        market_regime=market_regime,
        factors=details,
    )
