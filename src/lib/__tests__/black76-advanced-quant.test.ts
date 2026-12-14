import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  calculateBlack76SimplifiedTheta,
  calculateGreeks,
  calculateImpliedVolatility,
  evaluateLegIvWithReliability,
} from "../greeks-service.ts";
import { buildDeterministicQuantBrief } from "../quant-ai-analyzer.ts";
import { MASTER_STRESS_SCENARIOS, simulateStrategyScenarios } from "../scenario-simulator.ts";

describe("Phase 3-9 Black-76 Pricing, IV Reliability, Stress Simulator & Deterministic AI", () => {
  it("matches exact Black-76 call/put parity and Greek identities", () => {
    const F = 24850;
    const K = 24800;
    const T = 7 / 365;
    const r = 0.068;
    const sigma = 0.16;

    const ce = calculateGreeks({
      spot: 24800,
      futuresPrice: F,
      strike: K,
      timeToExpiryYears: T,
      volatility: sigma,
      riskFreeRate: r,
      dividendYield: 0,
      pricingModel: "BLACK_76_FUTURES",
      dteBasis: 365,
      type: "CE",
    });
    const pe = calculateGreeks({
      spot: 24800,
      futuresPrice: F,
      strike: K,
      timeToExpiryYears: T,
      volatility: sigma,
      riskFreeRate: r,
      dividendYield: 0,
      pricingModel: "BLACK_76_FUTURES",
      dteBasis: 365,
      type: "PE",
    });

    // Black-76 Call-Put parity: C - P = e^(-rT) * (F - K)
    const D = Math.exp(-r * T);
    assert.ok(Math.abs(ce.price - pe.price - D * (F - K)) < 0.06);
    // Call Delta - Put Delta = D * N(d1) - D * (N(d1) - 1) = D
    assert.ok(Math.abs(ce.delta - pe.delta - D) < 1e-3);
    // Equal Gamma & Vega for matching K, F, T, sigma
    assert.ok(Math.abs(ce.gamma - pe.gamma) < 1e-6);
    assert.ok(Math.abs(ce.vega - pe.vega) < 1e-3);

    // Simplified zero-discount Black-76 Theta is negative & finite
    const simpTheta = calculateBlack76SimplifiedTheta({
      futuresPrice: F,
      strike: K,
      timeToExpiryYears: T,
      volatility: sigma,
      riskFreeRate: r,
    });
    assert.ok(simpTheta < 0);

    // Round-trip Black-76 IV recovery
    const recoveredIv = calculateImpliedVolatility(ce.price, 24800, K, T, "CE", r, 0, {
      pricingModel: "BLACK_76_FUTURES",
      futuresPrice: F,
      dteBasis: 365,
    });
    assert.ok(Math.abs(recoveredIv - 16.0) < 0.15);
  });

  it("flags crossed bid/ask, wide illiquid spreads, zero T, and arbitrage violations cleanly", () => {
    const crossed = evaluateLegIvWithReliability({
      spot: 24800,
      strike: 24800,
      timeToExpiryYears: 7 / 365,
      type: "CE",
      ltp: 200,
      bid: 210,
      ask: 205,
    });
    assert.equal(crossed.ivReliable, false);
    assert.equal(crossed.ivPct, null);
    assert.ok(crossed.qualityFlags.includes("CROSSED_BID_ASK"));

    const wide = evaluateLegIvWithReliability({
      spot: 24800,
      strike: 24800,
      timeToExpiryYears: 7 / 365,
      type: "CE",
      ltp: 220,
      bid: 160,
      ask: 280,
      volume: 50,
      oi: 1000,
    });
    assert.equal(wide.ivReliable, false);
    assert.ok(wide.qualityFlags.includes("ILLIQUID_WIDE_SPREAD"));

    const nearZero = evaluateLegIvWithReliability({
      spot: 24800,
      strike: 24800,
      timeToExpiryYears: 0,
      type: "CE",
      ltp: 15,
    });
    assert.equal(nearZero.solverMethod, "SKIPPED_NEAR_EXPIRY");

    const arbBelow = evaluateLegIvWithReliability({
      spot: 25500,
      strike: 24000,
      timeToExpiryYears: 14 / 365,
      type: "CE",
      ltp: 200,
    });
    assert.equal(arbBelow.solverMethod, "ARBITRAGE_BOUND_VIOLATION");
  });

  it("runs Black-76 stress scenarios across all 4 Master Prompt scenarios & builds deterministic AI brief", () => {
    const sim = simulateStrategyScenarios(
      "NIFTY ATM Call",
      [
        {
          id: "l1",
          strike: 24800,
          type: "CE",
          action: "BUY",
          quantity: 75,
          entryPrice: 220,
          currentPrice: 220,
          iv: 15.0,
        },
      ],
      24800,
      7,
      75,
      MASTER_STRESS_SCENARIOS,
      0.068,
      0.012,
      { pricingModel: "BLACK_76_FUTURES", futuresPrice: 24860, dteBasis: 365 },
    );

    assert.equal(sim.pricingModelUsed, "BLACK_76_FUTURES");
    assert.equal(sim.scenarios.length, 4);
    assert.ok(sim.theoreticalSimulationDisclaimer?.includes("NOT actual executable"));
    // Call loses value on Spot 0% / IV -3pp + T+1d
    assert.ok(sim.scenarios[2].netPnl < 0);

    const brief = buildDeterministicQuantBrief({
      spotPrice: 24800,
      atmIv: 24.5,
      hv20: 14.0,
      ivSkew: 3.8,
      pcrOi: 1.32,
      pcrVolume: 0.92,
      netGexProxy: -2_500_000,
      grossOiGex: 12_000_000,
      gammaFlip: 24750,
      totalNetDex: 500_000,
      atmDailyTheta: -18.5,
      futuresBasisPct: 0.24,
    });
    assert.equal(brief.available, true);
    assert.equal(brief.market_posture, "HIGH_VOLATILITY_CONDITIONS");
    assert.ok(brief.observations.length >= 4);
  });
});
