import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeCombinedFnoAndGreeks, type FusionStrikeInput } from "../fno-greeks-fusion.ts";
import { formatPlainTextTradeMessage, formatTelegramTradeHtml } from "../trade-message-formatter.ts";

function makeStrikeChain(spot: number): FusionStrikeInput[] {
  const strikes = [24400, 24450, 24500, 24550, 24600, 24650, 24700, 24750, 24800];
  return strikes.map((s) => {
    const isAtm = s === 24600;
    const dist = s - spot;
    const callLtp = Math.max(12, +(Math.max(0, spot - s) + 115 - Math.abs(dist) * 0.25).toFixed(2));
    const putLtp = Math.max(12, +(Math.max(0, s - spot) + 115 - Math.abs(dist) * 0.25).toFixed(2));
    return {
      strike: s,
      isAtm,
      call: {
        ltp: callLtp,
        bid: +(callLtp * 0.996).toFixed(2),
        ask: +(callLtp * 1.004).toFixed(2),
        oi: s === 24800 ? 6_500_000 : 1_800_000,
        oiChg: 120_000,
        vol: s === 24600 || s === 24550 ? 2_200_000 : 900_000,
        iv: 13.5,
      },
      put: {
        ltp: putLtp,
        bid: +(putLtp * 0.996).toFixed(2),
        ask: +(putLtp * 1.004).toFixed(2),
        oi: s === 24400 ? 6_800_000 : 1_900_000,
        oiChg: 180_000,
        vol: s === 24600 || s === 24650 ? 2_100_000 : 950_000,
        iv: 14.0,
      },
    };
  });
}

describe("Combined F&O Live + Geeks View Fusion Engine", () => {
  it("produces an actionable BUY CALL setup with Greek-validated strike and plain-English trade message", () => {
    const res = analyzeCombinedFnoAndGreeks({
      instrument: "NIFTY 50",
      symbolTag: "NIFTY",
      expiry: "2026-12-17",
      spot: 24605,
      lotSize: 25,
      step: 50,
      strikes: makeStrikeChain(24605),
      ema9: 24595,
      ema21: 24560,
      vwap: 24580,
      supertrendDir: "UP",
      rsi14: 61,
      volume: 0, // Even if cash index quote reports 0 volume, chain volume validates
      pcr: 1.24,
      maxPain: 24600,
      timeToExpiryYears: 4 / 365,
      isMarketOpen: true,
    });

    assert.equal(res.direction, "BUY CALL");
    assert.ok(res.selectedStrike !== null && res.selectedStrike >= 24500 && res.selectedStrike <= 24700);
    assert.equal(res.optionType, "CE");
    assert.ok(res.recommendedPremium > 0);
    assert.ok(res.stopLoss > 0 && res.stopLoss < res.recommendedPremium);
    assert.ok(res.tp1 > res.recommendedPremium);
    assert.ok(res.tp2 > res.tp1);
    assert.ok(res.summary.riskPerLot > 0);
    assert.ok(res.summary.profitT2PerLot > res.summary.riskPerLot);
    assert.equal(res.summary.plainTextMessage.includes("BUY CALL"), true);
    assert.equal(res.summary.plainTextMessage.includes("WHY THIS TRADE"), true);
    assert.equal(res.summary.plainTextMessage.includes("SIMPLE ACTION RULES"), true);
    assert.equal(res.summary.telegramHtmlMessage.includes("BUY CALL"), true);
  });

  it("evaluates bearish alignment symmetrically so BUY PUT triggers cleanly with Put Greeks", () => {
    const chain = makeStrikeChain(24595).map((r) => ({
      ...r,
      call: { ...r.call, oiChg: 420_000 },
      put: { ...r.put, oiChg: -90_000 },
    }));
    const res = analyzeCombinedFnoAndGreeks({
      instrument: "NIFTY 50",
      symbolTag: "NIFTY",
      expiry: "2026-12-17",
      spot: 24595,
      lotSize: 25,
      step: 50,
      strikes: chain,
      ema9: 24610,
      ema21: 24655,
      vwap: 24630,
      supertrendDir: "DOWN",
      rsi14: 38,
      volume: 12000,
      pcr: 0.78,
      maxPain: 24550,
      timeToExpiryYears: 4 / 365,
      isMarketOpen: true,
    });

    assert.equal(res.direction, "BUY PUT");
    assert.equal(res.optionType, "PE");
    assert.ok(res.summary.delta !== null && res.summary.delta < 0);
    assert.equal(res.summary.plainTextMessage.includes("BUY PUT"), true);
    assert.equal(res.summary.plainTextMessage.includes("Stop Loss"), true);
  });

  it("blocks entries cleanly with NO TRADE when spot sits directly against dominant Call OI wall or spreads are illiquid", () => {
    const resWall = analyzeCombinedFnoAndGreeks({
      instrument: "NIFTY 50",
      symbolTag: "NIFTY",
      expiry: "2026-12-17",
      spot: 24795, // Right against 24800 massive Call OI wall (<0.08% headroom)
      lotSize: 25,
      step: 50,
      strikes: makeStrikeChain(24795),
      ema9: 24785,
      ema21: 24740,
      vwap: 24760,
      supertrendDir: "UP",
      rsi14: 62,
      volume: 5000,
      pcr: 1.15,
      maxPain: 24700,
      timeToExpiryYears: 4 / 365,
      isMarketOpen: true,
    });

    assert.equal(resWall.direction, "NO TRADE");
    assert.ok(resWall.summary.noTradeReason?.includes("Resistance Wall"));
    assert.equal(resWall.summary.plainTextMessage.includes("NO TRADE"), true);

    const wideSpreadChain = makeStrikeChain(24605).map((r) => ({
      ...r,
      call: { ...r.call, bid: 80, ask: 95 }, // >17% spread -> rejected!
    }));
    const resWide = analyzeCombinedFnoAndGreeks({
      instrument: "NIFTY 50",
      symbolTag: "NIFTY",
      expiry: "2026-12-17",
      spot: 24605,
      lotSize: 25,
      step: 50,
      strikes: wideSpreadChain,
      ema9: 24595,
      ema21: 24560,
      vwap: 24580,
      supertrendDir: "UP",
      rsi14: 60,
      volume: 5000,
      pcr: 1.2,
      maxPain: 24600,
      timeToExpiryYears: 4 / 365,
      isMarketOpen: true,
    });
    assert.equal(resWide.direction, "NO TRADE");
  });

  it("fails closed to NO TRADE on stale, delayed, simulated, closed-market, or missing-IV option data", () => {
    const base = {
      instrument: "NIFTY 50",
      symbolTag: "NIFTY",
      expiry: "2026-12-17",
      spot: 24605,
      lotSize: 25,
      step: 50,
      strikes: makeStrikeChain(24605),
      ema9: 24595,
      ema21: 24560,
      vwap: 24580,
      supertrendDir: "UP",
      rsi14: 61,
      volume: 12000,
      pcr: 1.24,
      maxPain: 24600,
      timeToExpiryYears: 4 / 365,
    };

    const staleRes = analyzeCombinedFnoAndGreeks({
      ...base,
      isMarketOpen: true,
      freshnessStatus: "STALE",
      isStale: true,
    });
    assert.equal(staleRes.direction, "NO TRADE");
    assert.equal(staleRes.recommendedPremium, 0);

    const delayedRes = analyzeCombinedFnoAndGreeks({
      ...base,
      isMarketOpen: true,
      freshnessStatus: "DELAYED",
    });
    assert.equal(delayedRes.direction, "NO TRADE");

    const simRes = analyzeCombinedFnoAndGreeks({
      ...base,
      isMarketOpen: true,
      freshnessStatus: "LIVE",
      isSimulated: true,
    });
    assert.equal(simRes.direction, "NO TRADE");

    const closedRes = analyzeCombinedFnoAndGreeks({
      ...base,
      isMarketOpen: false,
      freshnessStatus: "MARKET_CLOSED",
      sessionPhase: "HOLIDAY",
    });
    assert.equal(closedRes.direction, "NO TRADE");
    assert.match(closedRes.summary.noTradeReason ?? "", /closed/i);

    const noIvStrikes = makeStrikeChain(24605).map((r) => ({
      ...r,
      call: { ...r.call, iv: 0, delta: undefined, theta: undefined },
    }));
    const noIvRes = analyzeCombinedFnoAndGreeks({
      ...base,
      strikes: noIvStrikes,
      isMarketOpen: true,
      freshnessStatus: "LIVE",
    });
    assert.equal(noIvRes.direction, "NO TRADE");
  });

  it("escapes HTML safely in Telegram cards while preserving clear plain-English text", () => {
    const sample = {
      status: "BUY CALL" as const,
      instrument: "NIFTY <TEST>",
      contract: "NIFTY 24600 CE",
      expiry: "2026-12-17",
      grade: "A+ HIGH CONVICTION",
      combinedScore: 90,
      spotPrice: 24605,
      buyZoneMin: 118,
      buyZoneMax: 122,
      cmp: 120,
      stopLoss: 97,
      target1: 160,
      target2: 177.5,
      riskReward: "1 : 2.50",
      lotSize: 25,
      lotCost: 3000,
      riskPerLot: 575,
      profitT1PerLot: 1000,
      profitT2PerLot: 1438,
      chartReason: "Trend > VWAP & Supertrend UP",
      greeksReason: "Delta 0.52 with low daily decay",
      oiReason: "Support at 24500",
      actionRules: ["Enter between ₹118–₹122", "Move SL to cost at T1"],
    };
    const html = formatTelegramTradeHtml(sample);
    const text = formatPlainTextTradeMessage(sample);
    assert.equal(html.includes("&amp;"), true);
    assert.equal(html.includes("<TEST>"), false);
    assert.equal(text.includes("Buy Zone"), true);
    assert.equal(text.includes("Stop Loss"), true);
  });

  it("caps physically impossible 0DTE Upstox instantaneous theta at the option premium", () => {
    const expiryChain = makeStrikeChain(24605).map((r) => ({
      ...r,
      call: {
        ...r.call,
        ltp: 24.5,
        delta: 0.52,
        theta: -1632.23,
        gamma: 0.004,
        vega: 1.2,
      },
    }));
    const res = analyzeCombinedFnoAndGreeks({
      instrument: "NIFTY 50",
      symbolTag: "NIFTY",
      expiry: "2026-12-22",
      spot: 24605,
      lotSize: 65,
      step: 50,
      strikes: expiryChain,
      ema9: 24595,
      ema21: 24560,
      vwap: 24580,
      supertrendDir: "UP",
      rsi14: 60,
      volume: 10000,
      pcr: 1.2,
      maxPain: 24600,
      timeToExpiryYears: 0.0005,
      isMarketOpen: true,
    });
    assert.ok(Math.abs(res.summary.thetaPerDay ?? 0) <= 24.5);
  });
});
