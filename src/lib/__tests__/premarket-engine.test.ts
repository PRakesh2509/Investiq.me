import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  classifyIndiaVix,
  computeAdvanceDeclineRatio,
  computePremarketSentiment,
  evaluateOpeningObservation,
  evaluatePostObservationOpportunities,
  evaluatePremarketBacktest,
  formatPremarketTelegramHtml,
  resolvePremarketSchedule,
  type IndexQuotePoint,
  type NseBreadthSnapshot,
  type PremarketDailyRecord,
} from "../premarket-engine.ts";

function makeQuote(overrides: Partial<IndexQuotePoint>): IndexQuotePoint {
  return {
    id: "TEST",
    name: "Test Index",
    symbol: "TEST",
    region: "ASIA",
    price: 100,
    prevClose: 100,
    changeAbs: 0,
    changePct: 0,
    source: "TestFeed",
    timestampIso: "2026-12-22T03:35:00.000Z",
    freshnessStatus: "LIVE",
    status: "OK",
    ...overrides,
  };
}

function makeBreadth(overrides: Partial<NseBreadthSnapshot>): NseBreadthSnapshot {
  const advances = overrides.advances ?? 30;
  const declines = overrides.declines ?? 20;
  const { ratio, display } = computeAdvanceDeclineRatio(advances, declines);
  return {
    advances,
    declines,
    unchanged: 0,
    totalStocks: (advances ?? 0) + (declines ?? 0),
    advanceDeclineRatio: ratio,
    advanceDeclineRatioDisplay: display,
    sessionType: "LIVE_SESSION",
    universeLabel: "NIFTY 50",
    source: "Upstox API",
    timestampIso: "2026-12-22T03:45:00.000Z",
    freshnessStatus: "LIVE",
    status: "OK",
    ...overrides,
  };
}

describe("resolvePremarketSchedule (IST trading phases & holidays)", () => {
  it("routes weekday trading windows accurately across 09:00, 09:15, 09:45, 15:30 IST", () => {
    const preDawn = resolvePremarketSchedule({
      istDateStr: "2026-12-22",
      istTimeStr: "08:59:00",
      dayOfWeek: 2,
      minutesSinceMidnightIst: 8 * 60 + 59,
      isHoliday: false,
    });
    assert.equal(preDawn.phase, "PRE_DAWN");
    assert.equal(preDawn.canEvaluateOpportunities, false);

    const collection = resolvePremarketSchedule({
      istDateStr: "2026-12-22",
      istTimeStr: "09:00:00",
      dayOfWeek: 2,
      minutesSinceMidnightIst: 9 * 60,
      isHoliday: false,
    });
    assert.equal(collection.phase, "PRE_MARKET_COLLECTION");
    assert.equal(collection.isPreMarketCollectionWindow, true);
    assert.equal(collection.canEvaluateOpportunities, false);

    const observation = resolvePremarketSchedule({
      istDateStr: "2026-12-22",
      istTimeStr: "09:15:00",
      dayOfWeek: 2,
      minutesSinceMidnightIst: 9 * 60 + 15,
      isHoliday: false,
    });
    assert.equal(observation.phase, "OPENING_OBSERVATION");
    assert.equal(observation.isOpeningObservationWindow, true);
    assert.equal(observation.canEvaluateOpportunities, false);

    const active = resolvePremarketSchedule({
      istDateStr: "2026-12-22",
      istTimeStr: "09:45:00",
      dayOfWeek: 2,
      minutesSinceMidnightIst: 9 * 60 + 45,
      isHoliday: false,
    });
    assert.equal(active.phase, "POST_OBSERVATION_ACTIVE");
    assert.equal(active.canEvaluateOpportunities, true);

    const postMarket = resolvePremarketSchedule({
      istDateStr: "2026-12-22",
      istTimeStr: "15:30:00",
      dayOfWeek: 2,
      minutesSinceMidnightIst: 15 * 60 + 30,
      isHoliday: false,
    });
    assert.equal(postMarket.phase, "POST_MARKET");
    assert.equal(postMarket.canEvaluateOpportunities, false);
  });

  it("handles weekends, NSE holidays, and special sessions separately", () => {
    const weekend = resolvePremarketSchedule({
      istDateStr: "2026-12-20",
      istTimeStr: "10:00:00",
      dayOfWeek: 0,
      minutesSinceMidnightIst: 600,
      isHoliday: false,
    });
    assert.equal(weekend.phase, "WEEKEND");
    assert.equal(weekend.isTradingDay, false);

    const holiday = resolvePremarketSchedule({
      istDateStr: "2026-12-25",
      istTimeStr: "10:00:00",
      dayOfWeek: 5,
      minutesSinceMidnightIst: 600,
      isHoliday: true,
      holidayName: "Christmas",
    });
    assert.equal(holiday.phase, "HOLIDAY");
    assert.match(holiday.phaseLabel, /Christmas/);

    const muhurat = resolvePremarketSchedule({
      istDateStr: "2026-11-08",
      istTimeStr: "10:00:00",
      dayOfWeek: 0,
      minutesSinceMidnightIst: 600,
      isHoliday: false,
      specialSessionName: "Muhurat Trading",
    });
    assert.equal(muhurat.isTradingDay, true);
    assert.equal(muhurat.isSpecialSession, true);
    assert.equal(muhurat.phase, "POST_OBSERVATION_ACTIVE");
  });
});

describe("India VIX & Advance/Decline edge cases", () => {
  it("handles zero declines safely without Infinity or NaN", () => {
    const zeroDec = computeAdvanceDeclineRatio(42, 0);
    assert.equal(zeroDec.ratio, 42);
    assert.match(zeroDec.display, /All Adv/);

    const bothZero = computeAdvanceDeclineRatio(0, 0);
    assert.equal(bothZero.ratio, null);

    const missing = computeAdvanceDeclineRatio(null, 12);
    assert.equal(missing.ratio, null);
  });

  it("treats India VIX strictly as non-directional volatility/risk modifier", () => {
    const lowVix = classifyIndiaVix(
      makeQuote({ region: "VOLATILITY", price: 12.2, changePct: -2 }),
    );
    const highVix = classifyIndiaVix(
      makeQuote({ region: "VOLATILITY", price: 24.5, changePct: 14 }),
    );

    assert.equal(lowVix.regime, "LOW");
    assert.equal(highVix.regime, "HIGH");
    assert.ok(highVix.dampenerFactor < lowVix.dampenerFactor);

    // High VIX must NOT push a neutral market bullish or bearish
    const sentimentLow = computePremarketSentiment({
      giftNifty: makeQuote({ region: "GIFT_NIFTY", changePct: 0.9 }),
      asianIndices: [makeQuote({ region: "ASIA", changePct: 0.8 })],
      usIndices: [makeQuote({ region: "US", changePct: 0.7, freshnessStatus: "LAST_CLOSE" })],
      indiaVix: makeQuote({ region: "VOLATILITY", price: 12.0, changePct: -2 }),
      nseBreadth: makeBreadth({ advances: 40, declines: 10 }),
    });
    const sentimentHigh = computePremarketSentiment({
      giftNifty: makeQuote({ region: "GIFT_NIFTY", changePct: 0.9 }),
      asianIndices: [makeQuote({ region: "ASIA", changePct: 0.8 })],
      usIndices: [makeQuote({ region: "US", changePct: 0.7, freshnessStatus: "LAST_CLOSE" })],
      indiaVix: makeQuote({ region: "VOLATILITY", price: 25.0, changePct: 12 }),
      nseBreadth: makeBreadth({ advances: 40, declines: 10 }),
    });

    const vixComp = sentimentHigh.components.find((c) => c.id === "indiaVixVolatility");
    assert.equal(vixComp?.rawScore, null);
    assert.equal(vixComp?.weightedContribution, 0);
    assert.ok((sentimentHigh.score ?? 0) < (sentimentLow.score ?? 0));
    assert.ok(sentimentHigh.confidence < sentimentLow.confidence);
  });

  it("caps directional extremity when fewer than 2 directional components are available", () => {
    const partial = computePremarketSentiment({
      giftNifty: makeQuote({ region: "GIFT_NIFTY", changePct: 2.5 }),
      asianIndices: [],
      usIndices: [],
      indiaVix: null,
      nseBreadth: null,
    });
    assert.ok(partial.score !== null);
    assert.ok(Math.abs(partial.score!) <= 45);
    assert.ok(partial.missingInputs.length >= 2);
  });
});

describe("Opening observation & contradiction detector (09:15-09:45 IST)", () => {
  it("flags contradiction when Positive pre-market opens with Gap-Up Reversal & selling below VWAP", () => {
    const schedule = resolvePremarketSchedule({
      istDateStr: "2026-12-22",
      istTimeStr: "09:30:00",
      dayOfWeek: 2,
      minutesSinceMidnightIst: 9 * 60 + 30,
      isHoliday: false,
    });
    const premarket = computePremarketSentiment({
      giftNifty: makeQuote({ region: "GIFT_NIFTY", changePct: 1.0 }),
      asianIndices: [makeQuote({ region: "ASIA", changePct: 0.9 })],
      usIndices: [makeQuote({ region: "US", changePct: 0.8, freshnessStatus: "LAST_CLOSE" })],
      indiaVix: makeQuote({ region: "VOLATILITY", price: 13.5, changePct: -1 }),
      nseBreadth: makeBreadth({ advances: 38, declines: 12 }),
    });
    assert.ok((premarket.score ?? 0) >= 25);

    const report = evaluateOpeningObservation({
      schedule,
      premarketSentiment: premarket,
      nifty: makeQuote({
        id: "NIFTY",
        region: "INDIA",
        prevClose: 25000,
        open: 25150, // +0.6% Gap-Up
        price: 25030, // -0.48% from open (Reversal)
        high: 25160,
        low: 25015,
        changePct: 0.12,
      }),
      bankNifty: makeQuote({ id: "BANKNIFTY", region: "INDIA", price: 53000, changePct: -0.4 }),
      openingRange: {
        high: 25160,
        low: 25015,
        vwap: 25095,
        volumeRatio: 1.4,
        barsCount: 4,
        lastBarIso: "2026-12-22T04:00:00Z",
        source: "Upstox",
      },
      breadth: makeBreadth({ advances: 14, declines: 36 }),
      pcr: 0.72,
      futuresBasisPct: -0.1,
    });

    assert.equal(report.gapType, "GAP_UP");
    assert.equal(report.behavior, "GAP_UP_REVERSAL");
    assert.equal(report.contradictionDetected, true);
    assert.equal(report.alignmentWithPremarket, "CONTRADICTED");
  });
});

describe("Post-09:45 opportunity gate & historical evaluation", () => {
  it("locks opportunity output during 09:15-09:45 IST observation window", () => {
    const schedule = resolvePremarketSchedule({
      istDateStr: "2026-12-22",
      istTimeStr: "09:40:00",
      dayOfWeek: 2,
      minutesSinceMidnightIst: 9 * 60 + 40,
      isHoliday: false,
    });
    const sentiment = computePremarketSentiment({
      giftNifty: makeQuote({ region: "GIFT_NIFTY", changePct: 0.8 }),
      asianIndices: [makeQuote({ region: "ASIA", changePct: 0.7 })],
      usIndices: [makeQuote({ region: "US", changePct: 0.6 })],
      indiaVix: makeQuote({ region: "VOLATILITY", price: 13.5, changePct: 0 }),
      nseBreadth: makeBreadth({ advances: 35, declines: 15 }),
    });
    const obs = evaluateOpeningObservation({
      schedule,
      premarketSentiment: sentiment,
      nifty: makeQuote({ region: "INDIA", prevClose: 25000, open: 25100, price: 25150 }),
      bankNifty: makeQuote({ region: "INDIA", prevClose: 53000, open: 53200, price: 53300 }),
      breadth: makeBreadth({ advances: 35, declines: 15 }),
      pcr: 1.2,
      futuresBasisPct: 0.1,
    });
    const res = evaluatePostObservationOpportunities({
      schedule,
      premarketSentiment: sentiment,
      openingObservation: obs,
      candidatesRaw: [],
    });
    assert.equal(res.gateStatus, "LOCKED_OBSERVATION_915_945");
    assert.equal(res.opportunities.length, 0);
  });

  it("refuses simulated or stale chains with NO TRADE after 09:45 IST and approves confirmed setup", () => {
    const schedule = resolvePremarketSchedule({
      istDateStr: "2026-12-22",
      istTimeStr: "10:15:00",
      dayOfWeek: 2,
      minutesSinceMidnightIst: 10 * 60 + 15,
      isHoliday: false,
    });
    const sentiment = computePremarketSentiment({
      giftNifty: makeQuote({ region: "GIFT_NIFTY", changePct: 0.8 }),
      asianIndices: [makeQuote({ region: "ASIA", changePct: 0.6 })],
      usIndices: [makeQuote({ region: "US", changePct: 0.5 })],
      indiaVix: makeQuote({ region: "VOLATILITY", price: 13.5, changePct: -1 }),
      nseBreadth: makeBreadth({ advances: 36, declines: 14 }),
    });
    const obs = evaluateOpeningObservation({
      schedule,
      premarketSentiment: sentiment,
      nifty: makeQuote({ region: "INDIA", prevClose: 25000, open: 25100, price: 25180 }),
      bankNifty: null,
      openingRange: {
        high: 25130,
        low: 25080,
        vwap: 25120,
        volumeRatio: 1.5,
        barsCount: 6,
        lastBarIso: "2026-12-22T04:45:00Z",
        source: "Upstox",
      },
      breadth: makeBreadth({ advances: 36, declines: 14 }),
      pcr: 1.25,
      futuresBasisPct: 0.15,
    });

    const out = evaluatePostObservationOpportunities({
      schedule,
      premarketSentiment: sentiment,
      openingObservation: obs,
      candidatesRaw: [
        {
          underlying: "NIFTY 50",
          spotPrice: 25180,
          vwap: 25120,
          openingRangeHigh: 25130,
          openingRangeLow: 25080,
          rsi14: 61,
          ema9: 25150,
          ema21: 25110,
          volumeConfirmed: true,
          pcr: 1.25,
          oiBuildup: "LONG_BUILDUP",
          supportLevel: 25050,
          resistanceLevel: 25300,
          expiry: "2026-12-24",
          bestCallStrike: 25200,
          bestCallPremium: 120,
          bestCallDelta: 0.52,
          bestCallIv: 13.8,
          bestCallSpreadPct: 0.6,
          bestCallGeekScore: 76,
          bestPutStrike: 25200,
          bestPutPremium: 110,
          bestPutDelta: -0.48,
          bestPutIv: 14.1,
          bestPutSpreadPct: 0.8,
          bestPutGeekScore: 34,
          chainFreshnessStatus: "LIVE",
          chainIsSimulated: false,
          dataTimestampIso: "2026-12-22T04:45:00Z",
        },
        {
          underlying: "BANK NIFTY",
          spotPrice: 53400,
          vwap: 53300,
          openingRangeHigh: 53350,
          openingRangeLow: 53100,
          rsi14: 58,
          ema9: 53350,
          ema21: 53280,
          volumeConfirmed: true,
          pcr: 1.1,
          oiBuildup: "CONGESTION",
          supportLevel: 53000,
          resistanceLevel: 53800,
          expiry: "2026-12-24",
          bestCallStrike: 53400,
          bestCallPremium: 240,
          bestCallDelta: 0.5,
          bestCallIv: 16,
          bestCallSpreadPct: 0.5,
          bestCallGeekScore: 72,
          bestPutStrike: 53400,
          bestPutPremium: 230,
          bestPutDelta: -0.5,
          bestPutIv: 16,
          bestPutSpreadPct: 0.6,
          bestPutGeekScore: 40,
          chainFreshnessStatus: "LIVE",
          chainIsSimulated: true, // must force NO TRADE!
          dataTimestampIso: "2026-12-22T04:45:00Z",
        },
      ],
    });

    assert.equal(out.gateStatus, "ACTIVE_POST_945");
    assert.equal(out.opportunities[0]?.classification, "BUY CALL Candidate");
    assert.equal(out.opportunities[1]?.classification, "NO TRADE");
  });

  it("evaluates empty and finalized historical records without fabricating accuracy", () => {
    const empty = evaluatePremarketBacktest([]);
    assert.equal(empty.evaluatedDays, 0);
    assert.equal(empty.directionalAccuracyPct, null);
    assert.equal(empty.statisticallySignificant, false);

    const sample: PremarketDailyRecord[] = [
      {
        dateIst: "2026-12-18",
        recordedAtIso: "2026-12-18T03:35:00Z",
        phaseAtCapture: "PRE_MARKET_COLLECTION",
        premarketScore: 48,
        classification: "Positive",
        confidence: 78,
        giftNiftyPct: 0.6,
        usCompositePct: 0.5,
        indiaVix: 13.4,
        volatilityRegime: "LOW",
        breadthAdRatio: 2.1,
        niftyPrevClose: 25000,
        niftyOpen: 25120,
        niftyAt945: 25140,
        niftyHigh: 25220,
        niftyLow: 25090,
        niftyClose: 25190,
        actualDirection: "BULLISH",
        openingContradicted: false,
        outcomeFinalized: true,
      },
      {
        dateIst: "2026-12-19",
        recordedAtIso: "2026-12-19T03:35:00Z",
        phaseAtCapture: "PRE_MARKET_COLLECTION",
        premarketScore: -52,
        classification: "Negative",
        confidence: 72,
        giftNiftyPct: -0.7,
        usCompositePct: -0.8,
        indiaVix: 17.5,
        volatilityRegime: "ELEVATED",
        breadthAdRatio: 0.42,
        niftyPrevClose: 25190,
        niftyOpen: 25050,
        niftyAt945: 25010,
        niftyHigh: 25070,
        niftyLow: 24940,
        niftyClose: 24960,
        actualDirection: "BEARISH",
        openingContradicted: false,
        majorEventTag: "FOMC Rate Reaction",
        outcomeFinalized: true,
      },
    ];
    const bt = evaluatePremarketBacktest(sample);
    assert.equal(bt.evaluatedDays, 2);
    assert.equal(bt.directionalAccuracyPct, 100);
    assert.equal(bt.bullishPrecisionPct, 100);
    assert.equal(bt.bearishPrecisionPct, 100);
    assert.equal(bt.performanceByEventTag[0]?.eventTag, "FOMC Rate Reaction");
    assert.equal(bt.statisticallySignificant, false);
  });
});

describe("formatPremarketTelegramHtml", () => {
  it("renders full pre-market outlook, VIX damper, escaping HTML safely under 4096 chars", () => {
    const schedule = resolvePremarketSchedule({
      istDateStr: "2026-12-23",
      istTimeStr: "09:00:05",
      dayOfWeek: 3,
      minutesSinceMidnightIst: 9 * 60,
      isHoliday: false,
    });
    const gift = makeQuote({
      id: "GIFT_NIFTY",
      name: "GIFT NIFTY 50 Futures",
      region: "GIFT_NIFTY",
      price: 25620,
      changePct: 0.75,
    });
    const asia = [
      makeQuote({ id: "NIKKEI_225", name: "Nikkei 225", region: "ASIA", changePct: 0.9 }),
      makeQuote({ id: "HANG_SENG", name: "Hang Seng", region: "ASIA", changePct: 0.4 }),
    ];
    const us = [
      makeQuote({
        id: "SP500",
        name: "S&P 500",
        region: "US",
        changePct: 0.65,
        freshnessStatus: "LAST_CLOSE",
      }),
      makeQuote({
        id: "NASDAQ",
        name: "NASDAQ Composite",
        region: "US",
        changePct: 0.85,
        freshnessStatus: "LAST_CLOSE",
      }),
    ];
    const vix = makeQuote({
      id: "INDIA_VIX",
      name: "India VIX",
      region: "VOLATILITY",
      price: 13.4,
      changePct: -1.8,
    });
    const breadth = makeBreadth({ advances: 37, declines: 13, sessionType: "PRE_OPEN" });
    const sentiment = computePremarketSentiment({
      giftNifty: gift,
      asianIndices: asia,
      usIndices: us,
      indiaVix: vix,
      nseBreadth: breadth,
    });

    const html = formatPremarketTelegramHtml(
      {
        schedule,
        globalMarkets: {
          giftNifty: gift,
          asianIndices: asia,
          usIndices: us,
          usSessionText: "US Closed",
        },
        indianMarkets: {
          nifty: makeQuote({ id: "NIFTY", name: "NIFTY 50", region: "INDIA", price: 25465 }),
          bankNifty: makeQuote({
            id: "BANKNIFTY",
            name: "BANK NIFTY",
            region: "INDIA",
            price: 53100,
          }),
          indiaVix: vix,
        },
        breadth,
        sentiment,
        overnightEvents: [
          {
            headline: "Fed signals steady policy <Q4> & Brent oil cools",
            category: "Central Banks",
            source: "Reuters & Wire",
            timestampIso: "2026-12-23T02:00:00Z",
            exposure: "HIGH",
          },
        ],
      },
      [{ symbol: "INFY", name: "Infosys", sector: "IT", price: 1890, changePct: 2.35 }],
    );

    assert.ok(html.length > 200 && html.length < 4096);
    assert.match(html, /Pre-Market Prediction/);
    assert.match(html, /Gift Nifty/);
    assert.match(html, /India VIX \(Risk Filter\)/);
    assert.match(html, /Expected Opening Bias/);
    assert.match(html, /&lt;Q4&gt; &amp; Brent/);
    assert.match(html, /<code>INFY<\/code>/);
  });
});
