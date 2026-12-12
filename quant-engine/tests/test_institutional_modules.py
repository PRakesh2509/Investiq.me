from __future__ import annotations

from datetime import datetime, timezone

from fastapi.testclient import TestClient
import numpy as np
import pandas as pd
import pytest

from app.config import Settings
from app.intelligence import (
    ContinuousLearningManager,
    HistoricalCrisisEngine,
    PointInTimeStore,
    analyze_market_regime,
    classify_event_text,
    compute_adaptive_portfolio_risk,
    evaluate_company_intelligence,
    evaluate_geopolitical_and_crisis_state,
    run_comprehensive_validation_suite,
    run_intraday_engine,
    run_long_term_engine,
    run_quantitative_prediction_suite,
    run_swing_engine,
)
from app.main import create_app
from providers.intel.multi_source import CorporateFilingsAdapter, GlobalMarketsAdapter


def _make_trend_bars(n: int = 120, drift: float = 0.0012, vol: float = 0.008, seed: int = 7) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    rets = rng.normal(drift, vol, size=n)
    closes = 22000.0 * np.exp(np.cumsum(rets))
    opens = np.concatenate([[22000.0], closes[:-1]])
    highs = np.maximum(opens, closes) * 1.004
    lows = np.minimum(opens, closes) * 0.996
    vols = rng.integers(800_000, 1_800_000, size=n)
    ts = pd.date_range("2026-01-01", periods=n, freq="D", tz="UTC")
    return pd.DataFrame(
        {
            "ts": [t.isoformat() for t in ts],
            "available_from_ts": [t.isoformat() for t in ts],
            "open": opens,
            "high": highs,
            "low": lows,
            "close": closes,
            "volume": vols,
        }
    )


def test_module1_order_classification_and_no_fabricated_quotes() -> None:
    cls_res = CorporateFilingsAdapter.classify_filing(
        "Company bags Rs 1,200 Cr Letter of Award (LoA) for power transmission project"
    )
    assert cls_res["is_order_announcement"] is True
    assert cls_res["revenue_recognition_status"] == "ORDER_ANNOUNCEMENT_UNRECOGNIZED"
    assert "NOT treated as guaranteed" in (cls_res["warning"] or "")

    gm = GlobalMarketsAdapter().build_snapshot(live_quotes=None)
    assert gm.available is False
    assert gm.payload["available_count"] == 0
    assert all(row["price"] is None for row in gm.payload["benchmarks"])


def test_module2_point_in_time_guard_and_crisis_library() -> None:
    records = [
        {"ts": "2026-01-01T00:00:00Z", "available_from_ts": "2026-01-02T00:00:00Z", "val": 1},
        {"ts": "2026-01-05T00:00:00Z", "available_from_ts": "2026-01-10T00:00:00Z", "val": 2},
    ]
    pit = PointInTimeStore.filter_as_of(records, "2026-01-05T12:00:00Z")
    assert len(pit) == 1 and pit[0]["val"] == 1

    future_df = pd.DataFrame([{"ts": "2026-06-01T00:00:00Z", "close": 100.0}])
    with pytest.raises(ValueError, match="Point-in-time violation"):
        PointInTimeStore.assert_no_future_leakage(future_df, datetime(2026, 5, 1, tzinfo=timezone.utc))

    crises = HistoricalCrisisEngine.list_events()
    ids = {c["crisis_id"] for c in crises}
    assert {"gfc_2008", "covid_2020", "russia_ukraine_2022", "iran_israel_escalation", "oil_supply_shock"} <= ids

    replay = HistoricalCrisisEngine.generate_crisis_replay_bars("covid_2020")
    assert len(replay) > 80
    assert (replay["benchmark_type"] == "HISTORICAL_CRISIS_REPLAY").all()


def test_module3_regime_hmm_bocpd_9state_detection() -> None:
    crisis_df = HistoricalCrisisEngine.generate_crisis_replay_bars("covid_2020")
    shock_slice = crisis_df.iloc[:65].copy()
    reg = analyze_market_regime(shock_slice, india_vix=42.0)
    assert reg["available"] is True
    probs = reg["regime_probabilities"]
    assert abs(sum(probs.values()) - 1.0) < 0.02
    assert len(probs) == 9
    assert reg["primary_regime"] in ("CRISIS", "HIGH_VOLATILITY", "STRONG_BEARISH", "WEAK_BEARISH")
    assert reg["bocpd"]["available"] is True


def test_module4_geopolitical_severity_and_sector_transmission() -> None:
    classified = classify_event_text(
        headline="Middle East oil supply disruption threatens Hormuz shipping corridor",
        summary="Crude surges 12% triggering imported inflation fears for India.",
        source_name="Reuters Energy Wire",
        source_confidence=0.88,
    )
    sb = classified["severity_breakdown"]
    expected = round(sb["impact"] * sb["source_confidence"] * sb["market_relevance"] * sb["transmission_risk"], 4)
    assert abs(sb["event_severity"] - expected) <= 1e-4
    assert len(classified["sector_transmission"]) == 11

    agg = evaluate_geopolitical_and_crisis_state(
        [{"headline": "Strait of Hormuz blockade sparks Brent spike", "source": "Reuters", "confidence": 0.9}],
        realized_vol_pct=24.0,
    )
    prob_sum = sum(s["probability"] for s in agg["scenario_probabilities"])
    assert abs(prob_sum - 1.0) < 0.01
    assert len(agg["historical_analogues"]) >= 1


def test_module5_prediction_models_garch_monte_carlo_benchmarks() -> None:
    df = _make_trend_bars(140)
    res = run_quantitative_prediction_suite(df, horizon_bars=5, n_mc_paths=300)
    assert res["available"] is True
    ens = res["ensemble"]
    assert abs(ens["prob_up"] + ens["prob_down"] - 1.0) < 1e-4
    vol = res["volatility_forecasts"]
    assert vol["available"] is True
    assert vol["garch_11_1d_ann_pct"] > 0 and vol["egarch_1d_ann_pct"] > 0 and vol["gjr_garch_1d_ann_pct"] > 0
    dist = res["expected_return_distribution"]
    assert dist["p05_pct"] <= dist["median_pct"] <= dist["p95_pct"]
    assert "logistic_regression" in res["oos_benchmarks"]["accuracies"]
    assert "buy_and_hold_benchmark" in res["oos_benchmarks"]["accuracies"]


def test_module7_8_9_10_12_pipeline() -> None:
    df = _make_trend_bars(130)
    company = evaluate_company_intelligence(
        symbol="RELIANCE",
        sector="Energy",
        spot_price=2850.0,
        filing_snapshot={
            "as_of_filing_ts": "2026-10-25T16:30:00Z",
            "revenue_cr": 900000.0,
            "pat_cr": 72000.0,
            "eps_ttm": 105.0,
            "roe_pct": 14.5,
            "roce_pct": 15.8,
            "debt_to_equity": 0.42,
            "free_cash_flow_cr": 32000.0,
            "order_book_cr": 45000.0,
            "historical_median_pe": 25.0,
        },
    )
    assert company["data_status"] == "FILING_VERIFIED"
    assert company["reported_facts"]["valuation"]["pe_ratio"] is not None
    assert "NEVER treated as guaranteed" in company["reported_facts"]["business"]["order_recognition_rule"]

    intraday = run_intraday_engine("NIFTY", df.tail(35), geopolitical_severity=0.72)
    assert intraday["verdict"] == "NO_TRADE"  # Blocked safely by severe geopolitical risk!
    swing = run_swing_engine("NIFTY", df)
    assert swing["available"] is True
    lt = run_long_term_engine(company)
    assert lt["available"] is True and lt["score_0_100"] > 0

    rets = df["close"].pct_change().dropna().to_numpy(dtype=float)
    risk_normal = compute_adaptive_portfolio_risk(rets, regime_name="STRONG_BULLISH", execution_enabled=True)
    assert risk_normal["execution_authorized"] is False  # Module 9 hard rule: never auto-execute
    risk_dd = compute_adaptive_portfolio_risk(
        rets, current_drawdown_pct=11.0, max_drawdown_limit_pct=8.0, regime_name="CRISIS", geopolitical_severity=0.65
    )
    assert risk_dd["decision"] == "NO_TRADE" and risk_dd["no_trade_enforced"] is True

    cl = ContinuousLearningManager(min_observations_for_retrain=40)
    rec = cl.record_prediction("SWING", "NIFTY", "v4", {"rv": 14.0}, {"UP": 0.62, "DOWN": 0.38}, 1.2)
    out = cl.record_outcome(rec["prediction_id"], "UP", 1.5)
    assert out is not None and out["brier_error"] is not None
    gate = cl.evaluate_drift_and_promotion(rets[:50], rets[50:], challenger_oos_brier=0.18, champion_oos_brier=0.22)
    assert gate["champion_challenger_gate"]["challenger_promoted"] is False  # blocked below 40 observations

    val = run_comprehensive_validation_suite(df, symbol="NIFTY", crisis_id="covid_2020")
    assert val["available"] is True
    assert val["crisis_replay"]["crisis_detection_delay_bars"] >= 1
    assert "sharpe_ratio" in val["oos_models"]["ensemble_gbdt_logreg"]


def test_fastapi_intelligence_routes() -> None:
    app = create_app(enable_background_loops=False, settings=Settings())
    with TestClient(app) as client:
        r_crises = client.get("/api/intelligence/crises")
        assert r_crises.status_code == 200
        assert len(r_crises.json()["events"]) >= 8

        r_replay = client.get("/api/intelligence/crisis-replay/gfc_2008")
        assert r_replay.status_code == 200
        assert r_replay.json()["crisis"]["crisis_id"] == "gfc_2008"

        r_geo = client.post(
            "/api/intelligence/geopolitics",
            json={"events": [{"headline": "RBI MPC keeps repo rate steady amid easing CPI", "source": "RBI"}], "realized_vol_pct": 14.0},
        )
        assert r_geo.status_code == 200
        assert len(r_geo.json()["scenario_probabilities"]) == 4

        r_val = client.post("/api/intelligence/validate", json={"symbol": "NIFTY", "crisis_id": "russia_ukraine_2022"})
        assert r_val.status_code == 200
        assert r_val.json()["available"] is True
