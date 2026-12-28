import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BRIEF_DISCLAIMER_FOOTER,
  BRIEF_INDICES,
  BRIEF_VOLATILITY_REMINDER,
  buildPreMarketFiveIndexBrief,
  computeRealizedVolatility20d,
  formatPreMarketBriefTelegramHtml,
  type BriefRawInputs,
} from "../premarket-brief-engine.ts";

function makeCloses(n = 25, start = 50000, dailyPct = 0.005): number[] {
  const out = [start];
  for (let i = 1; i < n; i++) {
    const sign = i % 2 === 0 ? 1 : -1;
    out.push(Number((out[i - 1]! * (1 + sign * dailyPct)).toFixed(2)));
  }
  return out;
}

function makeRawInputs(overrides: Partial<BriefRawInputs> = {}): BriefRawInputs {
  const rv = computeRealizedVolatility20d(makeCloses());
  const makeIdx = (index: (typeof BRIEF_INDICES)[number], prevClose: number) => ({
    index,
    previousClose: prevClose,
    indicativeOpen: null,
    realizedVol20d: rv,
    source: "Upstox API",
  });

  return {
    istDateStr: "2026-12-28",
    istTimeStr: "09:00:05",
    minutesSinceMidnightIst: 9 * 60,
    isTradingDay: true,
    upstoxConnected: true,
    upstoxStatusReason: "Active",
    giftNiftyPrice: 25200, // +0.80% over 25000 -> +1 signal
    giftNiftySource: "TradingView (NSEIX:NIFTY1!)",
    sp500ChangePct: 0.7,
    nasdaqChangePct: 0.9, // avg +0.80% -> +1 signal
    dowChangePct: 0.45,
    usSource: "TradingView Global",
    indiaVix: 13.5, // <= 15 -> normal volatility
    indiaVixSource: "Upstox API",
    breadth: {
      advances: 35,
      declines: 15, // 2.33 > 1.2 -> +1 signal
      unchanged: 0,
      mode: "computed",
      source: "Upstox Constituents",
    },
    indices: {
      "NIFTY 50": makeIdx("NIFTY 50", 25000),
      "BANK NIFTY": makeIdx("BANK NIFTY", 53000),
      SENSEX: makeIdx("SENSEX", 82500),
      FINNIFTY: makeIdx("FINNIFTY", 24200),
      MIDCPNIFTY: makeIdx("MIDCPNIFTY", 12800),
    },
    ...overrides,
  };
}

describe("computeRealizedVolatility20d", () => {
  it("computes sample std dev of 20 log returns and rejects insufficient history", () => {
    const shortRes = computeRealizedVolatility20d([100, 101, 102]);
    assert.equal(shortRes.status, "UNAVAILABLE");
    assert.equal(shortRes.dailyVolPct, null);

    const validRes = computeRealizedVolatility20d(makeCloses(21, 50000, 0.01));
    assert.equal(validRes.status, "AVAILABLE");
    assert.equal(validRes.sampleReturnsCount, 20);
    assert.ok((validRes.dailyVolPct ?? 0) > 0.5);
    assert.ok((validRes.annualizedVolPct ?? 0) > 5);
  });
});

describe("buildPreMarketFiveIndexBrief exact formula & risk rules", () => {
  it("produces Bullish strong composite +1.0 with High confidence when all 3 agree and VIX <= 15", () => {
    const brief = buildPreMarketFiveIndexBrief(makeRawInputs());
    assert.equal(brief.status, "OK");
    assert.equal(brief.runStage, "FIRST_0900");
    assert.equal(brief.compositeScore, 1);
    assert.equal(brief.bias, "Bullish");
    assert.equal(brief.strength, "strong");
    assert.equal(brief.confidence, "High");
    assert.equal(brief.vixRegime, "normal volatility");
    assert.equal(brief.indices.length, 5);

    const nifty = brief.indices.find((i) => i.index === "NIFTY 50")!;
    const bank = brief.indices.find((i) => i.index === "BANK NIFTY")!;
    assert.equal(nifty.gapSourceLabel, "gift");
    assert.equal(nifty.estimatedOpen, 25200);
    assert.equal(nifty.expectedRange?.volatilityBasis, "INDIA_VIX");
    assert.equal(bank.gapSourceLabel, "proxy");
    assert.equal(bank.expectedRange?.volatilityBasis, "BANK_NIFTY_20D_RV");
    assert.ok(nifty.expectedRange && nifty.expectedRange.low < nifty.estimatedOpen!);
    assert.ok(nifty.expectedRange && nifty.expectedRange.high > nifty.estimatedOpen!);
  });

  it("applies VIX > 15 by widening range and lowering confidence one level without changing bias", () => {
    const normal = buildPreMarketFiveIndexBrief(makeRawInputs({ indiaVix: 13.5 }));
    const elevated = buildPreMarketFiveIndexBrief(makeRawInputs({ indiaVix: 17.0 }));

    assert.equal(normal.bias, elevated.bias);
    assert.equal(normal.compositeScore, elevated.compositeScore);
    assert.equal(elevated.vixRegime, "elevated volatility");
    assert.equal(normal.confidence, "High");
    assert.equal(elevated.confidence, "Medium");

    const nWidth = normal.indices[0]!.expectedRange!.high - normal.indices[0]!.expectedRange!.low;
    const eWidth =
      elevated.indices[0]!.expectedRange!.high - elevated.indices[0]!.expectedRange!.low;
    assert.ok(eWidth > nWidth);
  });

  it("re-weights when breadth is unavailable and outputs Insufficient data when < 2 signals exist", () => {
    const noBreadth = buildPreMarketFiveIndexBrief(
      makeRawInputs({
        breadth: {
          advances: null,
          declines: null,
          unchanged: null,
          mode: "unavailable",
          source: "Upstox",
        },
      }),
    );
    // 0.45*(+1) + 0.30*(+1) reweighted by 0.75 => +1.0, 2 agreeing signals => Medium confidence
    assert.equal(noBreadth.bias, "Bullish");
    assert.equal(noBreadth.compositeScore, 1);
    assert.equal(noBreadth.confidence, "Medium");
    assert.ok(noBreadth.unavailableInputs.some((x) => x.includes("breadth")));

    const oneSignalOnly = buildPreMarketFiveIndexBrief(
      makeRawInputs({
        sp500ChangePct: null,
        nasdaqChangePct: null,
        breadth: {
          advances: null,
          declines: null,
          unchanged: null,
          mode: "unavailable",
          source: "Upstox",
        },
      }),
    );
    assert.equal(oneSignalOnly.bias, "Insufficient data");
    assert.equal(oneSignalOnly.compositeScore, null);
    assert.equal(oneSignalOnly.strength, null);
  });

  it("halting on missing/rejected Upstox token emits UPSTOX_UNAVAILABLE and short Telegram notice", () => {
    const halted = buildPreMarketFiveIndexBrief(
      makeRawInputs({
        upstoxConnected: false,
        upstoxStatusReason: "Upstox token expired",
      }),
    );
    assert.equal(halted.status, "UPSTOX_UNAVAILABLE");
    assert.equal(halted.bias, "Insufficient data");

    const msg = formatPreMarketBriefTelegramHtml(halted);
    assert.match(msg, /Pre-market data unavailable/);
    assert.match(msg, new RegExp(BRIEF_DISCLAIMER_FOOTER));
  });

  it("formats full 5-index Telegram alert with exact reminder and footer under 4096 chars", () => {
    const refresh = buildPreMarketFiveIndexBrief(
      makeRawInputs({ istTimeStr: "09:10:02", minutesSinceMidnightIst: 9 * 60 + 10 }),
    );
    assert.equal(refresh.runStage, "REFRESH_0910");
    const msg = formatPreMarketBriefTelegramHtml(refresh);
    for (const idx of BRIEF_INDICES) {
      assert.ok(msg.includes(idx), `Missing ${idx} in Telegram message`);
    }
    assert.ok(msg.includes("[proxy]"));
    assert.ok(msg.includes(BRIEF_VOLATILITY_REMINDER));
    assert.ok(msg.includes(BRIEF_DISCLAIMER_FOOTER));
    assert.ok(msg.length < 4096);
  });
});
