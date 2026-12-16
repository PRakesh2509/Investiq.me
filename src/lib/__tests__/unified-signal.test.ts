import assert from "node:assert/strict";
import test from "node:test";
import {
  MIN_CLOSED_SIGNALS_REQUIRED,
  buildUnifiedSignalState,
  formatTimeIst,
  getIndianSessionClockIst,
} from "../../components/terminal/workstation/unifiedSignal.ts";
import {
  FNO_GLOSSARY_MAP,
  type GlossaryKey,
} from "../../components/terminal/workstation/glossary.ts";
import type { WorkstationData } from "../../components/terminal/workstation/types.ts";

function makeBaseData(overrides: Partial<WorkstationData> = {}): WorkstationData {
  return {
    ok: true,
    instrument: "NIFTY 50",
    name: "NIFTY 50",
    tag: "NSE F&O",
    tvSymbol: "NSE:NIFTY",
    spotPrice: 24550,
    change: 110,
    changePct: 0.45,
    open: 24440,
    high: 24590,
    low: 24410,
    volume: 120000,
    lotSize: 25,
    step: 50,
    currency: "₹",
    isMarketOpen: true,
    marketSessionText: "Open",
    timestampIst: "10:30:00 AM IST",
    direction: "BUY CALL",
    actionText: "BUY CALL",
    grade: "A+ SNIPER",
    confidenceScore: 86,
    rationale: "Bullish breakout above VWAP with Put writing support.",
    contractName: "NIFTY 24550 CE",
    expiryDate: "2026-12-24",
    spotEntry: 24550,
    recommendedPremium: 145,
    tp1: 195,
    tp2: 195,
    tp3: 195,
    stopLoss: 118,
    trailingSl: 118,
    peakWatermark: 145,
    trailingStatus: "Active",
    confluences: {
      structure: true,
      momentum: true,
      volume: true,
      trend: true,
      vix: true,
      timing: true,
      macro: true,
      passedCount: 7,
      totalCount: 7,
    },
    influencingNews: [],
    disclaimer: "Research only. Not a recommendation to trade.",
    strikes: [],
    expiries: ["2026-12-24"],
    selectedExpiry: "2026-12-24",
    pcr: 1.24,
    maxPain: 24500,
    callBuildup: "Short Covering",
    putBuildup: "Put Writing @ 24500",
    recentSignals: [],
    winRatePct: 83.3,
    winRateText: "Hidden until 30 closed signals (n=6)",
    profitFactor: 3.1,
    profitFactorText: "Hidden until 30 closed signals (n=6)",
    totalSignalsTracked: 6,
    isSimulated: false,
    dataSource: "Upstox Live Feed",
    freshnessStatus: "LIVE",
    asOf: Date.UTC(2026, 11, 16, 5, 0, 0),
    ...overrides,
  };
}

test("feed down or simulated data returns NO TRADE and zeroes out prices", () => {
  const simulated = makeBaseData({ ok: true, isSimulated: true });
  const state = buildUnifiedSignalState(simulated, { connected: false, configured: true });

  assert.equal(state.feedAvailable, false);
  assert.equal(state.verdict, "NO TRADE");
  assert.equal(state.spotPrice, 0);
  assert.equal(state.entryPrice, 0);
  assert.equal(state.stopLoss, 0);
  assert.equal(state.target, 0);
  assert.equal(state.contractName, "—");
  assert.ok(!state.gradeLabel.includes("A+"));
});

test("token missing or rejected sets feedAvailable=false with clear reason & last update time", () => {
  const missingState = buildUnifiedSignalState(makeBaseData({ grade: "UPSTOX_NOT_CONNECTED" }), {
    connected: false,
    configured: false,
    lastTickAt: "2026-12-16T04:15:00.000Z",
  });
  assert.equal(missingState.feedAvailable, false);
  assert.match(missingState.feedErrorReason ?? "", /not configured/i);
  assert.ok(missingState.lastSuccessfulUpdateIst?.includes("IST"));

  const rejectedState = buildUnifiedSignalState(makeBaseData(), {
    connected: false,
    configured: true,
    statusCode: "AUTH_REJECTED",
    authError: "Token rejected by broker (HTTP 401).",
  });
  assert.equal(rejectedState.feedAvailable, false);
  assert.match(rejectedState.feedErrorReason ?? "", /HTTP 401|rejected/i);
});

test("failing VIX risk gate forces NO TRADE, names failed gate, and never shows A+", () => {
  const data = makeBaseData({
    direction: "BUY CALL",
    grade: "A+ SNIPER",
    confluences: {
      structure: true,
      momentum: true,
      volume: true,
      trend: true,
      vix: false,
      timing: true,
      macro: true,
      passedCount: 6,
      totalCount: 7,
    },
  });

  const state = buildUnifiedSignalState(data, { connected: true, configured: true });
  assert.equal(state.verdict, "NO TRADE");
  assert.ok(state.failedGates.includes("VIX gate failed."));
  assert.ok(!state.gradeLabel.includes("A+"));
  assert.equal(state.entryPrice, 0);
  assert.equal(state.stopLoss, 0);
  assert.equal(state.target, 0);
});

test("Indian market clock correctly reports Open vs Closed in IST", () => {
  // 2026-12-16 (Wednesday) 10:00 IST == 04:30 UTC -> Open
  const openClock = getIndianSessionClockIst(new Date(Date.UTC(2026, 11, 16, 4, 30, 0)));
  assert.equal(openClock.isOpen, true);
  assert.equal(openClock.statusLabel, "Open");
  assert.ok(openClock.nowIst.includes("IST"));

  // 2026-12-16 (Wednesday) 15:45 IST == 10:15 UTC -> Closed
  const closedAfterHours = getIndianSessionClockIst(new Date(Date.UTC(2026, 11, 16, 10, 15, 0)));
  assert.equal(closedAfterHours.isOpen, false);
  assert.equal(closedAfterHours.statusLabel, "Closed");

  // 2026-12-19 (Saturday) 11:00 IST -> Closed
  const weekend = getIndianSessionClockIst(new Date(Date.UTC(2026, 11, 19, 5, 30, 0)));
  assert.equal(weekend.isOpen, false);
  assert.equal(weekend.statusLabel, "Closed");

  assert.ok(formatTimeIst(Date.UTC(2026, 11, 16, 5, 0, 0)).includes("IST"));
});

test("win rate and profit factor stay hidden until at least 30 closed signals exist", () => {
  const closedSix = Array.from({ length: 6 }, (_, i) => ({
    id: `sig-${i}`,
    type: "BUY CE" as const,
    contract: "NIFTY 24500 CE",
    timeStr: "10:00 AM IST",
    spot: 24500,
    entryPrice: 120,
    exitPrice: 150,
    rationale: "Test",
    target: 150,
    stop: 96,
    status: "TARGET HIT" as const,
    pnlPoints: 30,
  }));

  const stateUnder30 = buildUnifiedSignalState(
    makeBaseData({ recentSignals: closedSix, winRatePct: 83.3, profitFactor: 3.1 }),
    { connected: true, configured: true },
  );
  assert.equal(stateUnder30.minSampleForStats, 30);
  assert.equal(stateUnder30.closedSignalCount, 6);
  assert.equal(stateUnder30.statsReady, false);
  assert.equal(stateUnder30.winRatePct, null);
  assert.equal(stateUnder30.profitFactor, null);

  const closedThirty = Array.from({ length: MIN_CLOSED_SIGNALS_REQUIRED }, (_, i) => ({
    ...closedSix[0],
    id: `sig-30-${i}`,
  }));
  const stateAt30 = buildUnifiedSignalState(
    makeBaseData({ recentSignals: closedThirty, winRatePct: 68.5, profitFactor: 2.1 }),
    { connected: true, configured: true },
  );
  assert.equal(stateAt30.statsReady, true);
  assert.equal(stateAt30.closedSignalCount, 30);
  assert.equal(stateAt30.winRatePct, 68.5);
  assert.equal(stateAt30.profitFactor, 2.1);
});

test("glossary covers all required plain-language F&O terms", () => {
  const required: GlossaryKey[] = [
    "ATM",
    "OI",
    "PCR",
    "IV",
    "DELTA",
    "THETA",
    "VWAP",
    "SUPERTREND",
    "CONFLUENCE",
  ];
  for (const key of required) {
    assert.ok(FNO_GLOSSARY_MAP[key], `Missing glossary entry for ${key}`);
    assert.ok(FNO_GLOSSARY_MAP[key].plainMeaning.length > 10);
  }
});
