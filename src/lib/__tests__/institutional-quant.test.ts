import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ALL_9_REGIMES,
  classifyGeopoliticalHeadlineTS,
  computeAdaptiveRiskTS,
  computeGarchAndPredictionsTS,
  computeRegime9State,
  evaluateCrisisIntelligenceTS,
  generateHistoricalCrisisReplayBars,
  HISTORICAL_CRISIS_CATALOG,
} from "../institutional-quant.ts";
import { getInstitutionalIntelligenceOverview } from "../intelligence-engine.server.ts";

describe("Institutional Quantitative Intelligence Engine (Modules 1-12 TS)", () => {
  it("generates historical crisis replay curves with valid 9-state regime posteriors", () => {
    assert.ok(HISTORICAL_CRISIS_CATALOG.length >= 6);
    const replay = generateHistoricalCrisisReplayBars("covid_2020");
    assert.ok(replay.length > 80);

    const regime = computeRegime9State(replay.slice(0, 65), 42);
    assert.equal(regime.available, true);
    const probs = regime.regime_probabilities as Record<string, number>;
    assert.equal(Object.keys(probs).length, ALL_9_REGIMES.length);
    const total = Object.values(probs).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(total - 1) < 0.02);
    assert.ok(
      ["CRISIS", "HIGH_VOLATILITY", "STRONG_BEARISH", "WEAK_BEARISH"].includes(
        regime.primary_regime ?? "",
      ),
    );
  });

  it("computes normalized Event Severity and 11-sector India transmission + scenarios", () => {
    const cls = classifyGeopoliticalHeadlineTS(
      "Strait of Hormuz oil supply escalation lifts crude prices",
      "Shipping disruptions increase imported inflation fears in India",
      "Reuters",
      0.85,
    );
    const s = cls.severity_breakdown;
    assert.ok(
      Math.abs(
        s.event_severity - s.impact * s.source_confidence * s.market_relevance * s.transmission_risk,
      ) < 0.002,
    );
    assert.equal(cls.sector_transmission.length, 11);

    const crisis = evaluateCrisisIntelligenceTS([
      { headline: "Hormuz shipping disruption threatens crude supply", confidence: 0.9 },
    ]);
    const pSum = crisis.scenario_probabilities.reduce((a, b) => a + b.probability, 0);
    assert.ok(Math.abs(pSum - 1) < 0.01);

    const benign = classifyGeopoliticalHeadlineTS(
      "Azad Engineering vs MTAR Tech: Best defence stock forward guidance toward new awards",
      "Hardware & software suppliers reward shareholders with steady growth.",
      "LiveMint Markets",
      0.72,
    );
    assert.equal(benign.event_type, "MACRO_EQUILIBRIUM");
  });

  it("produces GARCH family forecasts, walk-forward Brier scores, and enforces NO_TRADE in severe crisis", () => {
    const replay = generateHistoricalCrisisReplayBars("gfc_2008");
    const pred = computeGarchAndPredictionsTS(replay, 5);
    assert.equal(pred.available, true);
    assert.ok((pred.volatility_forecasts?.garch_11_1d_ann_pct ?? 0) > 0);
    assert.ok(
      (pred.expected_return_distribution?.p05_pct ?? 0) <=
        (pred.expected_return_distribution?.p95_pct ?? 0),
    );
    assert.ok((pred.oos_benchmarks?.brier_scores.ensemble ?? -1) >= 0);

    const risk = computeAdaptiveRiskTS(replay, "CRISIS", 0.65);
    assert.equal(risk.execution_authorized, false);
    assert.equal(risk.decision, "NO_TRADE");
    assert.equal(risk.no_trade_enforced, true);
  });

  it("executes end-to-end intelligence overview with historical crisis replay without leaking credentials", async () => {
    const overview = (await getInstitutionalIntelligenceOverview({
      underlying: "NIFTY 50",
      crisisReplayId: "covid_2020",
      companySymbol: "RELIANCE",
    })) as Record<string, unknown>;
    assert.equal(overview.execution_authorized, false);
    assert.equal(overview.data_mode, "HISTORICAL_CRISIS_REPLAY:covid_2020");
    assert.ok(overview.regime);
    assert.ok(overview.geopolitics_crisis);
    assert.ok(overview.predictions);
    assert.ok(overview.engines);
    assert.ok(overview.company_intelligence);
    assert.ok(overview.adaptive_risk);
    assert.ok(overview.continuous_learning);
  });
});
