import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  analyzeGlobalTradingViewTrade,
  buildGlobalTradeSetupResult,
  getUsMarketSessionInfo,
  resolveGlobalSpec,
  type TradingViewGlobalQuote,
} from "../tradingview-global.server.ts";
import { setupToExternalSignal } from "../signals-api.server.ts";

function makeQuote(overrides: Partial<TradingViewGlobalQuote> = {}): TradingViewGlobalQuote {
  return {
    instrument: "S&P 500",
    tag: "SPX",
    name: "S&P 500",
    tvTicker: "SP:SPX",
    tvWidgetSymbol: "FOREXCOM:SPXUSD",
    price: 7420,
    open: 7390,
    high: 7430,
    low: 7385,
    change: 30,
    changePct: 0.41,
    volume: 1200000,
    futuresPrice: 7435,
    futuresChangePct: 0.45,
    intraday5m: {
      open: 7415,
      high: 7425,
      low: 7412,
      close: 7420,
      rsi: 61.5,
      ema10: 7412,
      ema20: 7404,
      vwap: 7408,
      atr: 14.5,
      recommendAll: 0.55,
    },
    rsi15m: 60.2,
    ema50_15m: 7395,
    ema10Daily: 7380,
    ema20Daily: 7340,
    recommend15m: 0.48,
    recommendDaily: 0.62,
    pivots: {
      middle: 7395,
      r1: 7440,
      r2: 7475,
      s1: 7360,
      s2: 7325,
      camR3: 7438,
      camS3: 7368,
    },
    fetchedAtMs: Date.now(),
    ...overrides,
  };
}

describe("TradingView Global Market Engine", () => {
  test("resolves S&P 500, NASDAQ 100, and DOW JONES aliases strictly", () => {
    assert.strictEqual(resolveGlobalSpec("S&P 500")?.tag, "SPX");
    assert.strictEqual(resolveGlobalSpec("spx")?.tvScannerTicker, "SP:SPX");
    assert.strictEqual(resolveGlobalSpec("es1!")?.tag, "SPX");
    assert.strictEqual(resolveGlobalSpec("NASDAQ 100")?.tag, "NDX");
    assert.strictEqual(resolveGlobalSpec("nas100")?.tvScannerTicker, "NASDAQ:NDX");
    assert.strictEqual(resolveGlobalSpec("DOW JONES")?.tag, "DJI");
    assert.strictEqual(resolveGlobalSpec("dji")?.tvFuturesTicker, "CBOT_MINI:YM1!");
    assert.strictEqual(resolveGlobalSpec("NIFTY 50"), null);
  });

  test("computes America/New_York session status accurately across open, pre-market, after-hours, and weekend", () => {
    // 2026-07-15 14:00 UTC = 10:00 AM ET (EDT) -> regular open + opening window
    const summerOpen = getUsMarketSessionInfo(new Date("2026-07-15T14:00:00Z"));
    assert.strictEqual(summerOpen.isRegularOpen, true);
    assert.strictEqual(summerOpen.isOpeningWindow, true);
    assert.strictEqual(summerOpen.phase, "REGULAR_SESSION");

    // 2026-12-02 15:00 UTC = 10:00 AM ET (EST) -> regular open + opening window
    const winterOpen = getUsMarketSessionInfo(new Date("2026-12-02T15:00:00Z"));
    assert.strictEqual(winterOpen.isRegularOpen, true);
    assert.strictEqual(winterOpen.isOpeningWindow, true);
    assert.strictEqual(winterOpen.phase, "REGULAR_SESSION");

    // 2026-12-02 13:30 UTC = 08:30 AM ET (EST) -> pre-market
    const pre = getUsMarketSessionInfo(new Date("2026-12-02T13:30:00Z"));
    assert.strictEqual(pre.isRegularOpen, false);
    assert.strictEqual(pre.isPreMarket, true);
    assert.strictEqual(pre.phase, "PRE_MARKET");

    // 2026-12-02 22:00 UTC = 05:00 PM ET (EST) -> after-hours
    const after = getUsMarketSessionInfo(new Date("2026-12-02T22:00:00Z"));
    assert.strictEqual(after.isAfterHours, true);
    assert.strictEqual(after.phase, "AFTER_HOURS");

    // 2026-12-05 Saturday
    const wknd = getUsMarketSessionInfo(new Date("2026-12-05T15:00:00Z"));
    assert.strictEqual(wknd.phase, "WEEKEND");
    assert.strictEqual(wknd.isRegularOpen, false);
  });

  test("generates A+ BUY CALL setup when bullish confluences align during US open", () => {
    const openSession = getUsMarketSessionInfo(new Date("2026-12-02T15:00:00Z"));
    const analysis = analyzeGlobalTradingViewTrade(makeQuote(), openSession);

    assert.strictEqual(analysis.direction, "BUY CALL");
    assert.strictEqual(analysis.grade, "A+ CONFLUENCE");
    assert.strictEqual(analysis.confluences.passedCount, 7);
    assert.ok(analysis.tp1 > analysis.spotEntry);
    assert.ok(analysis.tp2 > analysis.tp1);
    assert.ok(analysis.stopLoss < analysis.spotEntry);
    assert.ok(analysis.optionRefPremium >= 1);
    assert.strictEqual(analysis.tvRatingLabel, "STRONG BUY");
  });

  test("generates A+ BUY PUT setup when bearish confluences align during US open", () => {
    const openSession = getUsMarketSessionInfo(new Date("2026-12-02T15:00:00Z"));
    const bearQuote = makeQuote({
      instrument: "NASDAQ 100",
      tag: "NDX",
      name: "Nasdaq 100",
      tvTicker: "NASDAQ:NDX",
      price: 27100,
      open: 27320,
      high: 27350,
      low: 27080,
      change: -220,
      changePct: -0.81,
      futuresPrice: 27120,
      futuresChangePct: -0.85,
      intraday5m: {
        open: 27130,
        high: 27140,
        low: 27095,
        close: 27100,
        rsi: 36.2,
        ema10: 27140,
        ema20: 27195,
        vwap: 27210,
        atr: 65,
        recommendAll: -0.62,
      },
      recommend15m: -0.55,
      recommendDaily: -0.45,
      pivots: {
        middle: 27250,
        r1: 27400,
        r2: 27550,
        s1: 27050,
        s2: 26900,
        camR3: 27360,
        camS3: 27040,
      },
    });

    const analysis = analyzeGlobalTradingViewTrade(bearQuote, openSession);
    assert.strictEqual(analysis.direction, "BUY PUT");
    assert.strictEqual(analysis.grade, "A+ CONFLUENCE");
    assert.ok(analysis.tp1 < analysis.spotEntry);
    assert.ok(analysis.stopLoss > analysis.spotEntry);
    assert.strictEqual(analysis.tvRatingLabel, "STRONG SELL");
  });

  test("returns NO TRADE when signals are mixed or neutral", () => {
    const openSession = getUsMarketSessionInfo(new Date("2026-12-02T15:00:00Z"));
    const chopQuote = makeQuote({
      price: 7400,
      changePct: 0.01,
      futuresChangePct: -0.02,
      intraday5m: {
        open: 7399,
        high: 7402,
        low: 7398,
        close: 7400,
        rsi: 50.1,
        ema10: 7400,
        ema20: 7400,
        vwap: 7400,
        atr: 10,
        recommendAll: 0.01,
      },
      recommend15m: 0.02,
      recommendDaily: 0.0,
    });

    const analysis = analyzeGlobalTradingViewTrade(chopQuote, openSession);
    assert.strictEqual(analysis.direction, "NO TRADE");
    assert.strictEqual(analysis.grade, "WATCH / WAIT");
    assert.strictEqual(analysis.confidenceScore, 0);
  });

  test("buildGlobalTradeSetupResult builds USD setup convertible to US_FNO external signal", () => {
    const openSession = getUsMarketSessionInfo(new Date("2026-12-02T15:00:00Z"));
    const nowMs = Date.parse("2026-12-02T15:00:00Z");
    const result = buildGlobalTradeSetupResult(makeQuote(), "S&P 500", openSession, nowMs);

    assert.strictEqual(result.status, "SETUP_AVAILABLE");
    assert.ok(result.setup);
    assert.strictEqual(result.setup.market, "GLOBAL_US");
    assert.strictEqual(result.setup.currency, "USD");
    assert.strictEqual(result.setup.isSimulated, false);
    assert.ok(result.setup.dataSource?.includes("TradingView"));

    const ext = setupToExternalSignal(result.setup);
    assert.ok(ext);
    assert.strictEqual(ext.market, "US_FNO");
    assert.strictEqual(ext.instrument, "SPX");
    assert.strictEqual(ext.currency, "USD");
  });
});
