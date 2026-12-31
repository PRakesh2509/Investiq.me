import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  classifyVixRegime,
  evaluateIndianMarketSituation,
  formatStockFnoTradeHtml,
  resolveIndianMarketPhase,
  type IndexTradeEvaluation,
} from "../indian-market-trades.ts";
import type { Signal } from "../fno-engine.ts";

function makeIndex(overrides: Partial<IndexTradeEvaluation> = {}): IndexTradeEvaluation {
  return {
    symbol: "NIFTY",
    spot: 25450,
    changePct: 0.45,
    status: "BUY CALL",
    combinedScore: 84,
    grade: "A+ HIGH CONVICTION",
    contract: "NIFTY 25450 CE (2026-12-31)",
    expiry: "2026-12-31",
    strike: 25450,
    optionType: "CE",
    cmp: 118,
    stopLoss: 94,
    target1: 158,
    target2: 178,
    pcr: 1.18,
    regime: "STRONG_BULLISH",
    ...overrides,
  };
}

function makeStock(overrides: Partial<Signal> = {}): Signal {
  return {
    symbol: "RELIANCE",
    name: "Reliance Industries",
    grade: "A+",
    direction: "LONG",
    ltp: 1524,
    entry: 1520,
    target: 1560,
    stop: 1500,
    rr: 2.0,
    confidence: 86,
    confluences: ["Pivot R1", "CPR Narrow", "Volume 1.80x", "HTF UP"],
    timeframe: "15m / Daily bias",
    note: "Reclaim above GPZ with strong institutional volume.",
    ...overrides,
  };
}

describe("Indian Market Situation Trade Evaluator & Telegram Cards", () => {
  it("classifies IST trading phases & VIX volatility regimes accurately", () => {
    const opening = resolveIndianMarketPhase(new Date("2026-12-31T03:50:00Z"), false); // 09:20 IST Thu
    assert.equal(opening.phase, "OPENING_VOLATILITY");

    const confirmed = resolveIndianMarketPhase(new Date("2026-12-31T04:30:00Z"), false); // 10:00 IST Thu
    assert.equal(confirmed.phase, "CONFIRMED_SESSION");

    const closing = resolveIndianMarketPhase(new Date("2026-12-31T09:50:00Z"), false); // 15:20 IST Thu
    assert.equal(closing.phase, "CLOSING_RISK");

    const holiday = resolveIndianMarketPhase(new Date("2026-12-31T04:30:00Z"), true);
    assert.equal(holiday.phase, "CLOSED");

    assert.equal(classifyVixRegime(12.8).regime, "NORMAL_VOLATILITY");
    assert.equal(classifyVixRegime(17.5).minScoreThreshold, 70);
    assert.equal(classifyVixRegime(22.4).minScoreThreshold, 75);
  });

  it("picks bullish index CALLs and aligned LONG stocks in Strong Bullish session", () => {
    const plan = evaluateIndianMarketSituation({
      istDateStr: "2026-12-31",
      istTimeStr: "10:15 IST",
      istMinutesSinceMidnight: 10 * 60 + 15,
      isTradingDay: true,
      phase: "CONFIRMED_SESSION",
      indiaVix: 13.4,
      indiaVixChangePct: -2.1,
      indices: [
        makeIndex({ symbol: "NIFTY", combinedScore: 86 }),
        makeIndex({ symbol: "BANKNIFTY", status: "BUY CALL", combinedScore: 78, strike: 63500 }),
        makeIndex({ symbol: "FINNIFTY", status: "NO TRADE", combinedScore: 48, strike: null }),
      ],
      stockSetups: [
        makeStock({ symbol: "RELIANCE", direction: "LONG", confidence: 88 }),
        makeStock({ symbol: "INFY", direction: "SHORT", confidence: 89 }), // filtered out in bullish session
      ],
    });

    assert.equal(plan.situation, "STRONG_BULLISH_TREND");
    assert.equal(plan.actionableIndices.length, 2);
    assert.equal(plan.actionableStocks.length, 1);
    assert.equal(plan.actionableStocks[0]?.symbol, "RELIANCE");
    assert.equal(plan.cards.length, 3);
    assert.equal(plan.headerHtml.includes("Strong Bullish Trend"), true);
  });

  it("enforces higher conviction bar under High VIX and protects cash on automated Opening Volatility", () => {
    const highVixSideways = evaluateIndianMarketSituation({
      istDateStr: "2026-12-31",
      istTimeStr: "11:00 IST",
      istMinutesSinceMidnight: 11 * 60,
      isTradingDay: true,
      phase: "CONFIRMED_SESSION",
      indiaVix: 22.5,
      indiaVixChangePct: 12.0,
      indices: [
        makeIndex({ symbol: "NIFTY", status: "BUY PUT", optionType: "PE", combinedScore: 71 }),
      ],
      stockSetups: [],
    });
    assert.equal(highVixSideways.situation, "HIGH_VOLATILITY_NO_TRADE");
    assert.equal(highVixSideways.cards[0]?.kind, "MARKET_SITUATION");
    assert.equal(highVixSideways.cards[0]?.direction, "NO TRADE");

    const openingHold = evaluateIndianMarketSituation({
      istDateStr: "2026-12-31",
      istTimeStr: "09:20 IST",
      istMinutesSinceMidnight: 9 * 60 + 20,
      isTradingDay: true,
      phase: "OPENING_VOLATILITY",
      indiaVix: 13.0,
      indiaVixChangePct: 0,
      indices: [makeIndex({ symbol: "NIFTY", combinedScore: 88 })],
      stockSetups: [makeStock()],
      force: false,
    });
    assert.equal(openingHold.situation, "OPENING_VOLATILITY_HOLD");
    assert.equal(openingHold.actionableIndices.length, 0);
    assert.equal(openingHold.actionableStocks.length, 0);
  });

  it("surfaces Grade A+ Stock F&O setups when indices are choppy/sideways", () => {
    const plan = evaluateIndianMarketSituation({
      istDateStr: "2026-12-31",
      istTimeStr: "13:10 IST",
      istMinutesSinceMidnight: 13 * 60 + 10,
      isTradingDay: true,
      phase: "CONFIRMED_SESSION",
      indiaVix: 14.1,
      indiaVixChangePct: 0.4,
      indices: [
        makeIndex({ symbol: "NIFTY", status: "NO TRADE", combinedScore: 52, strike: null }),
        makeIndex({ symbol: "BANKNIFTY", status: "NO TRADE", combinedScore: 49, strike: null }),
      ],
      stockSetups: [makeStock({ symbol: "SBIN", name: "SBI", direction: "LONG", confidence: 85 })],
    });
    assert.equal(plan.situation, "SIDEWAYS_STOCK_SPECIFIC");
    assert.equal(plan.cards[0]?.kind, "STOCK_FNO");
    const stockHtml = formatStockFnoTradeHtml(plan.actionableStocks[0]!, "13:10 IST");
    assert.equal(stockHtml.includes("SBIN"), true);
    assert.equal(stockHtml.includes("Stop Loss"), true);
  });
});
