import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  classifyGeekScore,
  computeGeekScoreAnalysis,
  DEFAULT_GEEK_SCORE_WEIGHTS,
  normalizeGeekWeights,
  type GeekStrikeEvaluationInput,
} from "../geek-score-engine.ts";
import type { Bar } from "../terminal.functions.ts";

function buildBars(trend: "UP" | "DOWN" | "FLAT", count = 60, vol = 12000): Bar[] {
  const out: Bar[] = [];
  let px = 24400;
  const start = 1765680000;
  for (let i = 0; i < count; i++) {
    const step =
      trend === "UP"
        ? i > count - 8
          ? 24
          : 12
        : trend === "DOWN"
          ? i > count - 8
            ? -24
            : -12
          : Math.sin(i * 0.9) * 8;
    const open = px;
    const close = +(px + step).toFixed(2);
    const high = +(Math.max(open, close) + 10).toFixed(2);
    const low = +(Math.min(open, close) - 10).toFixed(2);
    out.push({
      time: start + i * 300,
      open,
      high,
      low,
      close,
      volume: vol,
    });
    px = close;
  }
  return out;
}

function buildChain(spot: number, opts?: { spreadWide?: boolean }): GeekStrikeEvaluationInput[] {
  const strikes = [spot - 200, spot - 100, spot, spot + 100, spot + 200].map((k) => Math.round(k));
  return strikes.map((strike, idx) => {
    const ceLtp = Math.max(25, +(Math.max(0, spot - strike) + 125).toFixed(2));
    const peLtp = Math.max(25, +(Math.max(0, strike - spot) + 125).toFixed(2));
    const spreadFrac = opts?.spreadWide ? 0.08 : 0.004;
    return {
      strike,
      isAtm: idx === 2,
      ceLtp,
      peLtp,
      ceBid: +(ceLtp * (1 - spreadFrac)).toFixed(2),
      ceAsk: +(ceLtp * (1 + spreadFrac)).toFixed(2),
      peBid: +(peLtp * (1 - spreadFrac)).toFixed(2),
      peAsk: +(peLtp * (1 + spreadFrac)).toFixed(2),
      ceOi: idx === 4 ? 5_200_000 : 1_800_000,
      peOi: idx === 0 ? 5_600_000 : 1_900_000,
      ceOiChange: -240_000,
      peOiChange: 680_000,
      ceVolume: 240_000,
      peVolume: 210_000,
      ceBuildup: "SHORT_COVERING",
      peBuildup: "LONG_BUILDUP",
      ceIv: 14.5,
      peIv: 17.2,
      ceIvReliable: true,
      peIvReliable: true,
      ceDelta: idx === 2 ? 0.52 : idx < 2 ? 0.68 : 0.35,
      peDelta: idx === 2 ? -0.48 : idx < 2 ? -0.31 : -0.66,
      ceGamma: 0.0012,
      peGamma: 0.0012,
      ceTheta: -1.8,
      peTheta: -1.7,
      ceVega: 9.5,
      peVega: 9.4,
      ceSpreadPct: opts?.spreadWide ? 8.0 : 0.4,
      peSpreadPct: opts?.spreadWide ? 8.0 : 0.4,
    };
  });
}

describe("InvestIQ AI Geek Score Engine (0–100)", () => {
  it("normalizes configurable weights cleanly and verifies exact weighted summation", () => {
    const w = normalizeGeekWeights();
    const sum = Object.values(w).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1.0) < 1e-6);
    assert.equal(w.market_trend, DEFAULT_GEEK_SCORE_WEIGHTS.market_trend);

    const bars = buildBars("UP");
    const spot = bars[bars.length - 1].close;
    const res = computeGeekScoreAnalysis({
      instrument: "NIFTY",
      expiry: "2026-12-24",
      spotPrice: spot,
      futuresChangePct: 0.55,
      lotSize: 75,
      daysToExpiry: 5.0,
      bars,
      strikes: buildChain(spot),
      pcrOi: 1.32,
      pcrVolume: 1.24,
      maxPainStrike: spot,
      supportWallStrike: Math.round(spot - 200),
      resistanceWallStrike: Math.round(spot + 500),
      atmIv: 15.0,
      hv20: 14.2,
      ivSkew: 2.7,
    });

    assert.equal(res.score_version, "GEEK_SCORE_v1.0");
    assert.ok(res.CE_score !== null && res.PE_score !== null);
    // Strict independence check: CE + PE MUST NOT equal 100
    assert.notEqual(Math.round(res.CE_score + res.PE_score), 100);
    assert.ok(res.CE_score > res.PE_score);
    assert.equal(res.comparison_outcome, "CE_OPPORTUNITY_STRONGER");

    // Verify exact Σ(component_score * weight) arithmetic matches CE_score
    const ceSum = Object.values(res.component_contributions.CE).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(ceSum - res.CE_score) < 0.08);
    // Verify lotSize not double-counted in greeks component input
    assert.equal(res.directions.CE.components.greeks_exposure.inputs.lotSizeNoDoubleCount, 75);
  });

  it("evaluates bearish alignment strongly for PE independently of CE", () => {
    const bars = buildBars("DOWN");
    const spot = bars[bars.length - 1].close;
    const chain = buildChain(spot).map((r) => ({
      ...r,
      ceOiChange: 720_000,
      peOiChange: -310_000,
    }));
    const res = computeGeekScoreAnalysis({
      instrument: "BANKNIFTY",
      expiry: "2026-12-24",
      spotPrice: spot,
      futuresChangePct: -0.65,
      lotSize: 30,
      daysToExpiry: 5.0,
      bars,
      strikes: chain,
      pcrOi: 0.72,
      maxPainStrike: Math.round(spot - 200),
      supportWallStrike: Math.round(spot - 600),
      resistanceWallStrike: Math.round(spot + 200),
      atmIv: 15.8,
      hv20: 14.5,
      ivSkew: 2.1,
    });

    assert.ok(res.PE_score !== null && res.CE_score !== null);
    assert.ok(res.PE_score > res.CE_score);
    assert.equal(res.comparison_outcome, "PE_OPPORTUNITY_STRONGER");
    assert.equal(res.market_regime, "STRONG_BEARISH");
  });

  it("enforces hard risk gates for stale quotes, wide spreads, and insufficient data without fake scores", () => {
    const bars = buildBars("UP", 10); // Too few completed candles (<21)
    const missingRes = computeGeekScoreAnalysis({
      instrument: "NIFTY",
      expiry: "2026-12-24",
      spotPrice: 0,
      lotSize: 75,
      daysToExpiry: 0,
      bars,
      strikes: [],
      pcrOi: null,
      maxPainStrike: null,
      supportWallStrike: null,
      resistanceWallStrike: null,
      atmIv: null,
    });

    assert.equal(missingRes.CE_score, null);
    assert.equal(missingRes.PE_score, null);
    assert.equal(missingRes.CE_classification, "NOT ASSESSED – INSUFFICIENT DATA");
    assert.equal(missingRes.eligibility_status, "NOT_ASSESSED_INSUFFICIENT_DATA");

    const okBars = buildBars("UP", 60);
    const spot = okBars[okBars.length - 1].close;
    const wideRes = computeGeekScoreAnalysis({
      instrument: "FINNIFTY",
      expiry: "2026-12-24",
      spotPrice: spot,
      lotSize: 65,
      daysToExpiry: 4,
      bars: okBars,
      strikes: buildChain(spot, { spreadWide: true }),
      pcrOi: 1.2,
      maxPainStrike: spot,
      supportWallStrike: Math.round(spot - 300),
      resistanceWallStrike: Math.round(spot + 300),
      atmIv: 15.0,
      isStale: true,
    });
    assert.equal(wideRes.eligibility_status, "BLOCKED_HIGH_RISK");
    assert.equal(wideRes.data_quality.status, "STALE");
    assert.ok(wideRes.risk_warnings.some((w) => w.includes("stale") || w.includes("spread")));
  });

  it("classifies heuristic score brackets accurately without claiming win probability", () => {
    assert.equal(classifyGeekScore(94), "Exceptional Setup");
    assert.equal(classifyGeekScore(84), "Very Strong");
    assert.equal(classifyGeekScore(74), "Strong");
    assert.equal(classifyGeekScore(64), "Moderate");
    assert.equal(classifyGeekScore(54), "Weak");
    assert.equal(classifyGeekScore(38), "Very Weak");
    assert.equal(classifyGeekScore(18), "Poor Setup");
    assert.equal(classifyGeekScore(null), "NOT ASSESSED – INSUFFICIENT DATA");
  });

  it("caps physically impossible 0DTE instantaneous theta burn and derives bid/ask spread when omitted", () => {
    const bars = buildBars("UP", 60);
    const spot = bars[bars.length - 1].close;
    const strikes = buildChain(spot).map((s) => ({
      ...s,
      ceTheta: -1632.23,
      peTheta: -1632.23,
      ceLtp: 24.5,
      peLtp: 24.5,
      ceBid: 24.4,
      ceAsk: 24.55,
      peBid: 24.4,
      peAsk: 24.55,
      ceSpreadPct: undefined,
      peSpreadPct: undefined,
    }));
    const res = computeGeekScoreAnalysis({
      instrument: "NIFTY",
      expiry: "2026-12-22",
      spotPrice: spot,
      lotSize: 65,
      daysToExpiry: 0.05,
      bars,
      strikes,
      pcrOi: 1.05,
      maxPainStrike: Math.round(spot / 50) * 50,
      supportWallStrike: Math.round(spot - 100),
      resistanceWallStrike: Math.round(spot + 100),
      atmIv: 14.0,
    });
    const ceThetaPct = Number(res.directions.CE.components.greeks_exposure.inputs.dailyThetaPct);
    const ceSpreadPct = Number(res.directions.CE.components.liquidity_execution.inputs.spreadPct);
    assert.ok(Number.isFinite(ceThetaPct) && ceThetaPct <= 100, `Expected <=100%/day, got ${ceThetaPct}`);
    assert.ok(Number.isFinite(ceSpreadPct) && ceSpreadPct > 0 && ceSpreadPct < 1, `Expected tight derived spread, got ${ceSpreadPct}`);
  });
});
