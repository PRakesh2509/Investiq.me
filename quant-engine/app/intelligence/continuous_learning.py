from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import math
from typing import Any, Optional
import uuid

import numpy as np


@dataclass
class PredictionLedgerEntry:
    prediction_id: str
    engine_horizon: str
    symbol: str
    model_version: str
    data_ts: str
    forecast_horizon_minutes: int
    feature_snapshot: dict[str, float]
    predicted_probs: dict[str, float]
    expected_return_pct: float
    actual_outcome: Optional[str] = None
    actual_return_pct: Optional[float] = None
    brier_error: Optional[float] = None
    abs_error: Optional[float] = None
    evaluated_at: Optional[str] = None


class ContinuousLearningManager:
    """
    Module 10 — Continuous Prediction Ledger, Drift Monitor (PSI + KS) & Champion/Challenger Gate.
    Refuses unvalidated Challenger promotion until `min_observations` real outcomes are recorded.
    """

    def __init__(self, min_observations_for_retrain: int = 40) -> None:
        self.min_observations = min_observations_for_retrain
        self.ledger: dict[str, PredictionLedgerEntry] = {}
        self.champion_version: str = "ENSEMBLE_GBDT_RF_LR_GARCH_v4.0"
        self.challenger_version: str = "CHALLENGER_REGIME_WEIGHTED_v4.1"

    def record_prediction(
        self,
        engine_horizon: str,
        symbol: str,
        model_version: str,
        feature_snapshot: dict[str, float],
        predicted_probs: dict[str, float],
        expected_return_pct: float,
        forecast_horizon_minutes: int = 60,
        data_ts: Optional[str] = None,
    ) -> dict[str, Any]:
        pid = str(uuid.uuid4())
        entry = PredictionLedgerEntry(
            prediction_id=pid,
            engine_horizon=engine_horizon,
            symbol=symbol.upper(),
            model_version=model_version,
            data_ts=data_ts or datetime.now(timezone.utc).isoformat(),
            forecast_horizon_minutes=forecast_horizon_minutes,
            feature_snapshot=feature_snapshot,
            predicted_probs=predicted_probs,
            expected_return_pct=round(float(expected_return_pct), 4),
        )
        self.ledger[pid] = entry
        return asdict(entry)

    def record_outcome(
        self,
        prediction_id: str,
        actual_outcome: str,
        actual_return_pct: float,
    ) -> Optional[dict[str, Any]]:
        entry = self.ledger.get(prediction_id)
        if entry is None:
            return None
        p_up = float(entry.predicted_probs.get("UP", 0.5))
        y_true = 1.0 if actual_return_pct > 0.0 else 0.0
        entry.actual_outcome = actual_outcome
        entry.actual_return_pct = round(float(actual_return_pct), 4)
        entry.brier_error = round((p_up - y_true) ** 2, 4)
        entry.abs_error = round(abs(entry.expected_return_pct - float(actual_return_pct)), 4)
        entry.evaluated_at = datetime.now(timezone.utc).isoformat()
        return asdict(entry)

    @staticmethod
    def compute_population_stability_index(baseline: np.ndarray, current: np.ndarray, bins: int = 6) -> float:
        """Population Stability Index (PSI): <0.10 stable, 0.10-0.25 monitor, >0.25 significant drift."""
        if len(baseline) < 10 or len(current) < 10:
            return 0.0
        quantiles = np.linspace(0.0, 1.0, bins + 1)
        edges = np.quantile(baseline, quantiles)
        edges[0] = -np.inf
        edges[-1] = np.inf
        # Ensure strictly increasing cutoffs when baseline is near-constant
        for i in range(1, len(edges)):
            if edges[i] <= edges[i - 1]:
                edges[i] = edges[i - 1] + 1e-6

        b_counts, _ = np.histogram(baseline, bins=edges)
        c_counts, _ = np.histogram(current, bins=edges)
        b_pct = np.maximum(b_counts / max(len(baseline), 1), 1e-4)
        c_pct = np.maximum(c_counts / max(len(current), 1), 1e-4)
        psi = float(np.sum((c_pct - b_pct) * np.log(c_pct / b_pct)))
        return round(max(0.0, psi), 4)

    @staticmethod
    def compute_ks_statistic(baseline: np.ndarray, current: np.ndarray) -> float:
        if len(baseline) < 8 or len(current) < 8:
            return 0.0
        pooled = np.sort(np.concatenate([baseline, current]))
        cdf_b = np.searchsorted(np.sort(baseline), pooled, side="right") / len(baseline)
        cdf_c = np.searchsorted(np.sort(current), pooled, side="right") / len(current)
        return round(float(np.max(np.abs(cdf_b - cdf_c))), 4)

    def evaluate_drift_and_promotion(
        self,
        baseline_returns: Optional[np.ndarray] = None,
        recent_returns: Optional[np.ndarray] = None,
        challenger_oos_brier: Optional[float] = None,
        champion_oos_brier: Optional[float] = None,
        challenger_observations: Optional[int] = None,
    ) -> dict[str, Any]:
        evaluated = [e for e in self.ledger.values() if e.evaluated_at is not None]
        obs_count = challenger_observations if challenger_observations is not None else len(evaluated)

        psi = 0.0
        ks = 0.0
        if baseline_returns is not None and recent_returns is not None:
            psi = self.compute_population_stability_index(baseline_returns, recent_returns)
            ks = self.compute_ks_statistic(baseline_returns, recent_returns)

        drift_status = "CRITICAL_DRIFT" if psi >= 0.25 else ("MODERATE_SHIFT" if psi >= 0.12 else "STABLE")

        mean_brier = round(float(np.mean([e.brier_error for e in evaluated if e.brier_error is not None])), 4) if evaluated else champion_oos_brier
        mean_mae = round(float(np.mean([e.abs_error for e in evaluated if e.abs_error is not None])), 4) if evaluated else None

        enough_obs = obs_count >= self.min_observations
        retrain_allowed = enough_obs and (drift_status == "CRITICAL_DRIFT" or obs_count >= self.min_observations * 2)

        # Champion/Challenger promotion rule: require min_observations AND strict OOS Brier improvement
        beats_champ = (
            challenger_oos_brier is not None
            and champion_oos_brier is not None
            and challenger_oos_brier < champion_oos_brier - 0.005
        )
        promote_challenger = bool(enough_obs and beats_champ and drift_status != "CRITICAL_DRIFT")

        return {
            "champion_version": self.champion_version,
            "challenger_version": self.challenger_version,
            "ledger_total_predictions": len(self.ledger),
            "ledger_evaluated_predictions": len(evaluated),
            "min_observations_gate": self.min_observations,
            "adequate_observations_met": enough_obs,
            "retrain_recommended": retrain_allowed,
            "drift_monitoring": {
                "psi": psi,
                "ks_statistic": ks,
                "status": drift_status,
            },
            "rolling_performance": {
                "mean_brier_error": mean_brier,
                "mean_abs_return_error_pct": mean_mae,
            },
            "champion_challenger_gate": {
                "challenger_promoted": promote_challenger,
                "reason": (
                    "Challenger passed observation count gate and improved OOS Brier score."
                    if promote_challenger
                    else f"Unvalidated candidate blocked from production ({obs_count}/{self.min_observations} observations evaluated)."
                ),
            },
        }
