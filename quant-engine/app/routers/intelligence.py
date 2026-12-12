from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Query, Request
import numpy as np
import pandas as pd
from pydantic import BaseModel, Field

from app.intelligence import (
    ContinuousLearningManager,
    HistoricalCrisisEngine,
    analyze_market_regime,
    compute_adaptive_portfolio_risk,
    evaluate_company_intelligence,
    evaluate_geopolitical_and_crisis_state,
    run_comprehensive_validation_suite,
    run_intraday_engine,
    run_long_term_engine,
    run_quantitative_prediction_suite,
    run_swing_engine,
)
from providers.intel import MultiSourceIntelligenceHub

router = APIRouter(prefix="/api/intelligence", tags=["Institutional Intelligence"])

_intel_hub = MultiSourceIntelligenceHub()
_learning_mgr = ContinuousLearningManager(min_observations_for_retrain=40)


class GeopoliticalAnalysisRequest(BaseModel):
    events: list[dict[str, Any]] = Field(default_factory=list)
    realized_vol_pct: float = 15.0
    india_vix: Optional[float] = None
    regime_crisis_prob: float = 0.05


class CompanyResearchRequest(BaseModel):
    symbol: str = "RELIANCE"
    sector: str = "Energy"
    spot_price: Optional[float] = None
    filing_snapshot: Optional[dict[str, Any]] = None
    recent_filings: list[dict[str, Any]] = Field(default_factory=list)
    macro_risk_score: float = 0.25


class ValidationSuiteRequest(BaseModel):
    symbol: str = "NIFTY"
    crisis_id: str = "covid_2020"
    lot_size: int = 75
    candles: Optional[list[dict[str, Any]]] = None


class PredictionOutcomeRequest(BaseModel):
    prediction_id: str
    actual_outcome: str
    actual_return_pct: float


@router.get("/sources")
async def get_multi_source_status(symbol: Optional[str] = Query(default=None)) -> dict[str, Any]:
    return await _intel_hub.gather_status(symbol=symbol)


@router.get("/crises")
async def list_historical_crises(category: Optional[str] = Query(default=None)) -> dict[str, Any]:
    return {
        "benchmark_type": "HISTORICAL_CRISIS_LIBRARY",
        "events": HistoricalCrisisEngine.list_events(category=category),
    }


@router.get("/crisis-replay/{crisis_id}")
async def get_crisis_replay_validation(crisis_id: str) -> dict[str, Any]:
    df = HistoricalCrisisEngine.generate_crisis_replay_bars(crisis_id=crisis_id)
    regime = analyze_market_regime(df)
    preds = run_quantitative_prediction_suite(df)
    risk = compute_adaptive_portfolio_risk(
        returns_series=df["close"].pct_change().dropna().to_numpy(dtype=float),
        regime_name=str(regime.get("primary_regime") or "CRISIS"),
        geopolitical_severity=0.45,
        execution_enabled=False,
    )
    return {
        "benchmark_type": "HISTORICAL_CRISIS_REPLAY",
        "crisis": HistoricalCrisisEngine.get_event(crisis_id).to_dict(),
        "regime_detection": regime,
        "prediction_suite": preds,
        "adaptive_risk": risk,
    }


@router.get("/overview")
async def get_terminal_intelligence_overview(
    request: Request,
    underlying: str = Query(default="NIFTY"),
) -> dict[str, Any]:
    orch = getattr(request.app.state, "orchestrator", None)
    clean_sym = orch.instruments.normalize_underlying(underlying) if orch else underlying.upper()

    bars_daily = pd.DataFrame()
    bars_intraday = pd.DataFrame()
    spot_price: Optional[float] = None
    data_mode = "UPSTOX_DISCONNECTED"

    if orch is not None and orch.upstox_auth.is_configured():
        token = orch.upstox_auth.get_active_token()
        if token:
            try:
                inst_key = orch.instruments.resolve_instrument_key(clean_sym)
                if inst_key:
                    d_bars = await orch.market_data.get_historical_candles(inst_key, interval="day", limit=160)
                    i_bars = await orch.market_data.get_historical_candles(inst_key, interval="5minute", limit=60)
                    if d_bars:
                        bars_daily = pd.DataFrame(d_bars)
                        spot_price = float(bars_daily["close"].iloc[-1])
                        data_mode = "UPSTOX_LIVE_HISTORICAL"
                    if i_bars:
                        bars_intraday = pd.DataFrame(i_bars)
            except Exception:
                pass

    sources = await _intel_hub.gather_status(symbol=clean_sym)
    geo_events = sources.get("adapters", {}).get("geopolitics", {}).get("payload", {}).get("events", []) or []

    regime = (
        analyze_market_regime(bars_daily)
        if not bars_daily.empty
        else {"available": False, "reason": "Upstox historical candles required for live HMM/BOCPD regime calculation.", "primary_regime": None}
    )
    predictions = (
        run_quantitative_prediction_suite(bars_daily)
        if not bars_daily.empty
        else {"available": False, "reason": "Upstox historical candles required for ML/GARCH forecasts."}
    )

    cr_prob = float((regime.get("regime_probabilities") or {}).get("CRISIS", 0.05))
    rv_ann = float((regime.get("diagnostics") or {}).get("rv_20_ann_pct", 15.0))
    crisis = evaluate_geopolitical_and_crisis_state(geo_events, realized_vol_pct=rv_ann, regime_crisis_prob=cr_prob)

    intraday = run_intraday_engine(
        symbol=clean_sym,
        bars_intraday=bars_intraday,
        geopolitical_severity=float(crisis.get("aggregate_severity", 0.15)),
    )
    swing = run_swing_engine(
        symbol=clean_sym,
        bars_daily=bars_daily,
        regime_name=str(regime.get("primary_regime") or "SIDEWAYS"),
    )
    company = evaluate_company_intelligence(
        symbol=clean_sym,
        spot_price=spot_price,
        recent_filings=sources.get("adapters", {}).get("corporate_filings", {}).get("payload", {}).get("filings", []),
        macro_risk_score=float(crisis.get("aggregate_severity", 0.2)),
    )
    long_term = run_long_term_engine(company)

    rets = bars_daily["close"].pct_change().dropna().to_numpy(dtype=float) if not bars_daily.empty else None
    risk = compute_adaptive_portfolio_risk(
        returns_series=rets,
        regime_name=str(regime.get("primary_regime") or "SIDEWAYS"),
        geopolitical_severity=float(crisis.get("aggregate_severity", 0.15)),
        execution_enabled=False,
    )

    if predictions.get("available"):
        ens = predictions["ensemble"]
        _learning_mgr.record_prediction(
            engine_horizon="SWING",
            symbol=clean_sym,
            model_version=predictions["model_version"],
            feature_snapshot={"spot": spot_price or 0.0, "rv20": rv_ann},
            predicted_probs={"UP": ens["prob_up"], "DOWN": ens["prob_down"]},
            expected_return_pct=predictions["expected_return_distribution"]["expected_mean_pct"],
        )

    learning = _learning_mgr.evaluate_drift_and_promotion(
        baseline_returns=rets[:-20] if rets is not None and len(rets) > 40 else None,
        recent_returns=rets[-20:] if rets is not None and len(rets) > 40 else None,
        champion_oos_brier=predictions.get("ensemble", {}).get("oos_brier_score") if predictions.get("available") else None,
    )

    return {
        "underlying": clean_sym,
        "data_mode": data_mode,
        "spot_price": spot_price,
        "execution_authorized": False,
        "multi_source_intelligence": sources,
        "regime": regime,
        "geopolitics_crisis": crisis,
        "predictions": predictions,
        "engines": {"intraday": intraday, "swing": swing, "long_term": long_term},
        "company_intelligence": company,
        "adaptive_risk": risk,
        "continuous_learning": learning,
    }


@router.post("/geopolitics")
async def analyze_geopolitics(req: GeopoliticalAnalysisRequest) -> dict[str, Any]:
    return evaluate_geopolitical_and_crisis_state(
        events=req.events,
        realized_vol_pct=req.realized_vol_pct,
        india_vix=req.india_vix,
        regime_crisis_prob=req.regime_crisis_prob,
    )


@router.post("/company")
async def analyze_company(req: CompanyResearchRequest) -> dict[str, Any]:
    report = evaluate_company_intelligence(
        symbol=req.symbol,
        sector=req.sector,
        spot_price=req.spot_price,
        filing_snapshot=req.filing_snapshot,
        recent_filings=req.recent_filings,
        macro_risk_score=req.macro_risk_score,
    )
    long_term = run_long_term_engine(report)
    return {"company_intelligence": report, "long_term_engine": long_term}


@router.post("/validate")
async def run_validation(req: ValidationSuiteRequest) -> dict[str, Any]:
    if req.candles and len(req.candles) >= 85:
        df = pd.DataFrame(req.candles)
        source_mode = "SUPPLIED_CHRONOLOGICAL_CANDLES"
    else:
        df = HistoricalCrisisEngine.generate_crisis_replay_bars(crisis_id=req.crisis_id)
        source_mode = f"HISTORICAL_CRISIS_REPLAY:{req.crisis_id}"
    suite = run_comprehensive_validation_suite(df, symbol=req.symbol.upper(), lot_size=req.lot_size, crisis_id=req.crisis_id)
    return {"source_mode": source_mode, **suite}


@router.post("/learning/outcome")
async def record_prediction_outcome(req: PredictionOutcomeRequest) -> dict[str, Any]:
    updated = _learning_mgr.record_outcome(req.prediction_id, req.actual_outcome, req.actual_return_pct)
    return {"updated": updated is not None, "entry": updated}
