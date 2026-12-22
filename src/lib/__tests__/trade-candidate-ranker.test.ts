import test from "node:test";
import assert from "node:assert/strict";
import { rankTradeCandidates, type RiskConstraintsConfig } from "../trade-candidate-ranker.ts";
import type {
  NormalizedOptionChain,
  NormalizedOptionRow,
} from "../options-data-provider.server.ts";

function createMockOptionChain(): NormalizedOptionChain {
  const strikes = [24800, 24900, 25000, 25100, 25200];
  const baseRows = strikes.map((strike) => {
    const isAtm = strike === 25000;
    return {
      strike,
      isAtm,
      call: {
        instrumentIdentifier: `NIFTY26OCT${strike}CE`,
        type: "CE" as const,
        strikePrice: strike,
        ltp: isAtm ? 145 : strike < 25000 ? 280 : 65,
        bid: 144,
        bidQty: 1800,
        ask: 146,
        askQty: 2400,
        volume: 850000,
        openInterest: 4200000,
        prevOpenInterest: 3900000,
        oiChange: 300000,
        oiChangePct: 7.69,
        impliedVolatility: 14.5,
        delta: isAtm ? 0.52 : strike < 25000 ? 0.75 : 0.3,
        gamma: 0.00045,
        theta: -12.5,
        vega: 18.2,
        rho: 0.04,
        greeks: {
          delta: isAtm ? 0.52 : strike < 25000 ? 0.75 : 0.3,
          gamma: 0.00045,
          theta: -12.5,
          thetaPerDay: -12.5,
          vega: 18.2,
          vegaPerPoint: 18.2,
          rho: 0.04,
          iv: 14.5,
          impliedVolatility: 14.5,
          intrinsicValue: 0,
          timeValue: 145,
        },
        greeksSource: "CALCULATED_BLACK_SCHOLES" as const,
        isItm: strike < 25000,
        isAtm,
      },
      put: {
        instrumentIdentifier: `NIFTY26OCT${strike}PE`,
        type: "PE" as const,
        strikePrice: strike,
        ltp: isAtm ? 138 : strike < 25000 ? 55 : 265,
        bid: 137,
        bidQty: 2100,
        ask: 139,
        askQty: 1900,
        volume: 720000,
        openInterest: 3800000,
        prevOpenInterest: 3600000,
        oiChange: 200000,
        oiChangePct: 5.55,
        impliedVolatility: 15.2,
        delta: isAtm ? -0.48 : strike < 25000 ? -0.25 : -0.7,
        gamma: 0.00045,
        theta: -11.8,
        vega: 18.0,
        rho: -0.04,
        greeks: {
          delta: isAtm ? -0.48 : strike < 25000 ? -0.25 : -0.7,
          gamma: 0.00045,
          theta: -11.8,
          thetaPerDay: -11.8,
          vega: 18.0,
          vegaPerPoint: 18.0,
          rho: -0.04,
          iv: 15.2,
          impliedVolatility: 15.2,
          intrinsicValue: 0,
          timeValue: 138,
        },
        greeksSource: "CALCULATED_BLACK_SCHOLES" as const,
        isItm: strike > 25000,
        isAtm,
      },
    };
  });

  // Link ce/pe aliases
  const rows: NormalizedOptionRow[] = baseRows.map((r) => ({ ...r, ce: r.call, pe: r.put }));

  return {
    symbol: "NIFTY 50",
    underlyingPrice: 25000,
    expiryDate: "2026-10-22",
    availableExpiries: ["2026-10-22"],
    atmStrike: 25000,
    daysToExpiry: 2,
    timestamp: new Date().toISOString(),
    pcr: 1.15,
    pcrDefinition: "Put OI / Call OI",
    maxPain: 25000,
    maxPainStrike: 25000,
    totalCallOi: 18500000,
    totalPutOi: 21275000,
    totalCallVolume: 4200000,
    totalPutVolume: 3900000,
    rows,
    strikes: rows,
    provider: "Internal Baseline",
    providerTimestamp: Date.now(),
    retrievedAt: Date.now(),
    freshnessStatus: "LIVE",
    dataQualityNotes: ["Calibrated baseline mock feed"],
  };
}

test("rankTradeCandidates generates and ranks candidates during trending market and suppresses unsupported empirical claims", () => {
  const nowMs = Date.parse("2026-10-22T05:30:00.000Z"); // Thursday 11:00 IST open session
  const chain = createMockOptionChain();
  chain.providerTimestamp = nowMs - 5_000;
  chain.retrievedAt = nowMs;

  const result = rankTradeCandidates(
    "NIFTY 50",
    chain,
    25045, // Spot up +0.45%
    0.45,
    75, // Lot size
    65, // Bullish macro sentiment
    0, // No high-impact events
    { accountCapital: 150_000, maxRiskPerTradePct: 2.0 },
    {
      ema9: 25030,
      ema21: 24980,
      vwap: 25005,
      rsi: 61.5,
      supertrendBullish: true,
      dataTimestamp: nowMs - 10_000,
    },
    {
      nowMs,
      session: {
        isMarketOpen: true,
        canGenerateFreshCandidates: true,
        phase: "NORMAL_SESSION",
      },
    },
  );

  assert.ok(result.rankedCandidates.length > 0, "Should generate passing trade candidates");
  const top = result.topRecommendation;
  assert.ok(top);
  assert.equal(top.rank, 1);
  assert.ok(top.compositeScore >= 50, "Top candidate should pass score threshold");
  assert.ok(top.riskGateChecks.passed, "Top candidate must pass all hard risk gates");
  assert.equal(result.noTradeDecision, null, "Should not trigger NO TRADE when setups are valid");

  // Unsupported empirical claims must be suppressed rather than synthesized
  assert.equal(top.calibratedPopPct, null);
  assert.equal(top.isPopCalibrated, false);
  assert.equal(top.expectedNetPnl, null);
  assert.equal(top.empiricalClaimsSuppressed, true);
  assert.ok(Number.isFinite(top.scenarioMeanNetPnl));
  assert.equal(
    top.supportingEvidence.some((e) => e.includes("Expected net P&L")),
    false,
  );
});

test("rankTradeCandidates triggers explicit NO TRADE decision during high event risk", () => {
  const nowMs = Date.parse("2026-10-22T05:30:00.000Z");
  const chain = createMockOptionChain();
  chain.providerTimestamp = nowMs - 5_000;
  chain.retrievedAt = nowMs;

  const result = rankTradeCandidates(
    "NIFTY 50",
    chain,
    25000,
    0.02,
    75,
    30, // Adverse sentiment
    4, // 4 High-impact macro events -> triggers EVENT_DRIVEN regime
    { accountCapital: 150_000 },
    {
      ema9: 25005,
      ema21: 24995,
      vwap: 25000,
      rsi: 52,
      supertrendBullish: true,
      dataTimestamp: nowMs - 5_000,
    },
    {
      nowMs,
      session: { isMarketOpen: true, canGenerateFreshCandidates: true, phase: "NORMAL_SESSION" },
    },
  );

  assert.ok(result.noTradeDecision, "Must trigger NO TRADE during high event risk");
  assert.equal(result.noTradeDecision.isNoTrade, true);
  assert.equal(result.noTradeDecision.reasonCode, "HIGH_EVENT_RISK");
  assert.ok(result.noTradeDecision.capitalPreservationMessage.length > 0);
  assert.ok(result.noTradeDecision.reevaluationTriggers.length > 0);
  assert.equal(
    result.topRecommendation,
    null,
    "No candidate should be recommended during NO TRADE",
  );
});

test("rankTradeCandidates fails closed on missing, simulated, stale, delayed, closed, invalid, and over-budget inputs", () => {
  const nowMs = Date.parse("2026-10-21T05:30:00.000Z"); // Wednesday 11:00 IST
  const openSession = {
    nowMs,
    session: { isMarketOpen: true, canGenerateFreshCandidates: true, phase: "NORMAL_SESSION" },
  };
  const validTech = {
    ema9: 25030,
    ema21: 24980,
    vwap: 25005,
    rsi: 61.5,
    supertrendBullish: true,
    dataTimestamp: nowMs - 5_000,
  };

  // 1. Missing real technicals
  const freshChain = createMockOptionChain();
  freshChain.providerTimestamp = nowMs - 5_000;
  freshChain.retrievedAt = nowMs;
  const missingTechRes = rankTradeCandidates(
    "NIFTY 50",
    freshChain,
    25045,
    0.45,
    75,
    65,
    0,
    { accountCapital: 150_000 },
    undefined,
    openSession,
  );
  assert.equal(missingTechRes.rankedCandidates.length, 0);
  assert.equal(missingTechRes.noTradeDecision?.reasonCode, "DATA_STALE_OR_INSUFFICIENT");

  // 2. Simulated option chain
  const simChain = createMockOptionChain();
  simChain.isSimulated = true;
  simChain.providerTimestamp = nowMs;
  const simRes = rankTradeCandidates(
    "NIFTY 50",
    simChain,
    25045,
    0.45,
    75,
    65,
    0,
    { accountCapital: 150_000 },
    validTech,
    openSession,
  );
  assert.equal(simRes.rankedCandidates.length, 0);
  assert.equal(simRes.noTradeDecision?.reasonCode, "DATA_STALE_OR_INSUFFICIENT");

  // 3. Stale quote age + missing timestamps fail closed
  const staleChain = createMockOptionChain();
  staleChain.providerTimestamp = nowMs - 600_000; // 10 min old > 180s
  staleChain.retrievedAt = nowMs;
  const staleRes = rankTradeCandidates(
    "NIFTY 50",
    staleChain,
    25045,
    0.45,
    75,
    65,
    0,
    { accountCapital: 150_000 },
    validTech,
    openSession,
  );
  assert.equal(staleRes.rankedCandidates.length, 0);
  assert.equal(staleRes.noTradeDecision?.reasonCode, "DATA_STALE_OR_INSUFFICIENT");

  const untimestamped = createMockOptionChain();
  untimestamped.providerTimestamp = 0;
  untimestamped.retrievedAt = 0;
  const noTsRes = rankTradeCandidates(
    "NIFTY 50",
    untimestamped,
    25045,
    0.45,
    75,
    65,
    0,
    { accountCapital: 150_000 },
    validTech,
    openSession,
  );
  assert.equal(noTsRes.noTradeDecision?.reasonCode, "DATA_STALE_OR_INSUFFICIENT");

  // 4. Delayed feed blocked for execution
  const delayedChain = createMockOptionChain();
  delayedChain.providerTimestamp = nowMs - 30_000;
  delayedChain.freshnessStatus = "DELAYED";
  const delayedRes = rankTradeCandidates(
    "NIFTY 50",
    delayedChain,
    25045,
    0.45,
    75,
    65,
    0,
    { accountCapital: 150_000 },
    validTech,
    openSession,
  );
  assert.equal(delayedRes.rankedCandidates.length, 0);
  assert.equal(delayedRes.noTradeDecision?.reasonCode, "DATA_STALE_OR_INSUFFICIENT");

  // 5. Market closed / holiday session blocked
  const closedRes = rankTradeCandidates(
    "NIFTY 50",
    freshChain,
    25045,
    0.45,
    75,
    65,
    0,
    { accountCapital: 150_000 },
    validTech,
    {
      nowMs,
      session: { isMarketOpen: false, canGenerateFreshCandidates: false, phase: "HOLIDAY" },
    },
  );
  assert.equal(closedRes.rankedCandidates.length, 0);
  assert.equal(closedRes.noTradeDecision?.reasonCode, "MARKET_CLOSED");

  // 6. Crossed / invalid quotes rejected
  const crossedChain = createMockOptionChain();
  crossedChain.providerTimestamp = nowMs;
  crossedChain.rows = crossedChain.rows.map((r) => ({
    ...r,
    call: { ...r.call, bid: 170, ask: 140 },
    ce: { ...r.ce, bid: 170, ask: 140 },
    put: { ...r.put, bid: 170, ask: 140 },
    pe: { ...r.pe, bid: 170, ask: 140 },
  }));
  crossedChain.strikes = crossedChain.rows;
  const crossedRes = rankTradeCandidates(
    "NIFTY 50",
    crossedChain,
    25045,
    0.45,
    75,
    65,
    0,
    { accountCapital: 150_000 },
    validTech,
    openSession,
  );
  assert.equal(crossedRes.rankedCandidates.length, 0);
  assert.equal(crossedRes.noTradeDecision?.reasonCode, "DATA_STALE_OR_INSUFFICIENT");

  // 7. Exceeding capital risk budget rejects oversized single lot cleanly
  const overBudgetRes = rankTradeCandidates(
    "NIFTY 50",
    freshChain,
    25045,
    0.45,
    75,
    65,
    0,
    { accountCapital: 30_000, maxRiskPerTradePct: 1.0 } as Partial<RiskConstraintsConfig>,
    validTech,
    openSession,
  );
  assert.equal(overBudgetRes.rankedCandidates.length, 0);
  assert.equal(overBudgetRes.noTradeDecision?.reasonCode, "RISK_BUDGET_EXCEEDED");
});
