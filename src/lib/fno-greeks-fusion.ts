/**
 * Unified F&O Live + Geeks View Signal Fusion & Strike Optimizer.
 *
 * Combines:
 *   1. F&O Live Technicals (EMA 9/21, Supertrend, VWAP, RSI-14, Opening/Intraday Structure)
 *   2. Geeks View Surface (Delta, Gamma, Theta, Vega, IV, Net GEX proxy, Gamma Flip)
 *   3. Live Option Chain Positioning (PCR, Max Pain, Call Resistance Wall, Put Support Wall, OI Change)
 *   4. Execution & Liquidity Gates (Spread %, OI/Volume, Theta Decay Cap, Wall Headroom)
 *
 * Strictly market-data-only (zero fabricated prices, zero guaranteed-profit claims).
 */

import { calculateGreeks } from "./greeks-service.ts";
import type { FreshnessStatus } from "./provider-utils.ts";
import {
  formatPlainTextTradeMessage,
  formatTelegramTradeHtml,
  type PlainTradeBrief,
} from "./trade-message-formatter.ts";

export interface FusionOptionSide {
  ltp: number;
  bid?: number | null;
  ask?: number | null;
  oi: number;
  oiChg?: number;
  vol: number;
  iv: number;
  delta?: number | null;
  gamma?: number | null;
  theta?: number | null;
  vega?: number | null;
}

export interface FusionStrikeInput {
  strike: number;
  isAtm?: boolean;
  call: FusionOptionSide;
  put: FusionOptionSide;
}

export interface FusionConfluenceGates {
  structure: boolean;
  momentum: boolean;
  volume: boolean;
  trend: boolean;
  vix: boolean;
  timing: boolean;
  macro: boolean;
  passedCount: number;
  totalCount: number;
}

export interface ScoredOptionStrike {
  strike: number;
  optionType: "CE" | "PE";
  contractLabel: string;
  ltp: number;
  bid: number | null;
  ask: number | null;
  spreadPct: number | null;
  oi: number;
  oiChg: number;
  vol: number;
  iv: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  dailyThetaPct: number;
  score: number;
  deltaScore: number;
  thetaScore: number;
  liquidityScore: number;
  greeksSummaryNote: string;
}

export interface CombinedFnoGreekSummary {
  status: "BUY CALL" | "BUY PUT" | "NO TRADE";
  grade: string;
  combinedScore: number;
  selectedStrike: number | null;
  optionType: "CE" | "PE" | null;
  contract: string;
  expiry: string;
  cmp: number;
  buyZone: { min: number; max: number };
  stopLoss: number;
  target1: number;
  target2: number;
  target3: number;
  riskReward: string;
  lotSize: number;
  lotCost: number;
  riskPerLot: number;
  profitT1PerLot: number;
  profitT2PerLot: number;
  delta: number | null;
  thetaPerDay: number | null;
  gamma: number | null;
  vega: number | null;
  ivPct: number | null;
  dailyThetaPct: number | null;
  spreadPct: number | null;
  pcr: number;
  maxPain: number;
  supportWall: number;
  resistanceWall: number;
  netGexProxy: number | null;
  gammaFlip: number | null;
  chartReason: string;
  greeksReason: string;
  oiReason: string;
  actionRules: string[];
  noTradeReason?: string;
  waitForTrigger?: string;
  runnerUpStrikes: Array<{
    strike: number;
    optionType: "CE" | "PE";
    ltp: number;
    delta: number;
    theta: number;
    score: number;
  }>;
  plainTextMessage: string;
  telegramHtmlMessage: string;
}

export interface CombinedFnoGeekResult {
  direction: "BUY CALL" | "BUY PUT" | "NO TRADE";
  grade: string;
  confidenceScore: number;
  rationale: string;
  selectedStrike: number | null;
  optionType: "CE" | "PE" | null;
  contractName: string;
  recommendedPremium: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  confluences: FusionConfluenceGates;
  brief: PlainTradeBrief;
  summary: CombinedFnoGreekSummary;
}

export interface AnalyzeCombinedInput {
  instrument: string;
  symbolTag: string;
  expiry: string;
  spot: number;
  lotSize: number;
  step: number;
  strikes: FusionStrikeInput[];
  ema9: number;
  ema21: number;
  vwap: number;
  supertrendDir: "UP" | "DOWN" | "FLAT" | string;
  rsi14?: number | null;
  volume?: number;
  pcr: number;
  maxPain: number;
  timeToExpiryYears: number;
  riskFreeRate?: number;
  dividendYield?: number;
  netGexProxy?: number | null;
  gammaFlip?: number | null;
  isMarketOpen: boolean;
  /** Session phase label (e.g. NORMAL_SESSION, CLOSED, HOLIDAY, WEEKEND). */
  sessionPhase?: string;
  /** Upstream freshness status for fail-closed gating. */
  freshnessStatus?: FreshnessStatus;
  /** True when the quote/chain was returned from stale cache fallback. */
  isStale?: boolean;
  /** True only for synthetic/simulated feeds (always blocked for trade generation). */
  isSimulated?: boolean;
  currencySymbol?: string;
  terminalUrl?: string;
  timestampIst?: string;
  /** Optional explicit override when technical candles are not present (e.g. cold cache). */
  technicalsAvailable?: boolean;
}

function roundTick(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.max(0.05, Math.round(v * 20) / 20);
}

function fmtStrike(v: number): string {
  return Math.round(v).toLocaleString("en-IN");
}

function resolveSideGreeks(
  side: FusionOptionSide,
  spot: number,
  strike: number,
  tYears: number,
  optionType: "CE" | "PE",
  r: number,
  q: number,
): { delta: number; gamma: number; theta: number; vega: number; iv: number; valid: boolean } {
  const hasProviderGreeks =
    typeof side.delta === "number" &&
    Number.isFinite(side.delta) &&
    typeof side.theta === "number" &&
    Number.isFinite(side.theta) &&
    (Math.abs(side.delta) > 0.0001 || Math.abs(side.theta) > 0.0001);

  const ivPct = side.iv > 0 ? side.iv : 0;
  // Cap physically impossible expiry-day instantaneous theta explosions (> option price) at -ltp
  const boundTheta = (rawTheta: number) =>
    side.ltp > 0 && rawTheta < 0 ? Math.max(-side.ltp, rawTheta) : rawTheta;

  if (hasProviderGreeks) {
    return {
      delta: side.delta as number,
      gamma: typeof side.gamma === "number" && Number.isFinite(side.gamma) ? side.gamma : 0,
      theta: boundTheta(side.theta as number),
      vega: typeof side.vega === "number" && Number.isFinite(side.vega) ? side.vega : 0,
      iv: ivPct,
      valid: ivPct > 0 || Math.abs(side.delta as number) > 0,
    };
  }

  if (ivPct <= 0) {
    return { delta: 0, gamma: 0, theta: 0, vega: 0, iv: 0, valid: false };
  }

  const ivDec = Math.max(0.04, Math.min(2.5, ivPct / 100));
  const calc = calculateGreeks({
    spot,
    strike,
    timeToExpiryYears: Math.max(tYears, 1 / 365 / 24),
    riskFreeRate: r,
    dividendYield: q,
    volatility: ivDec,
    type: optionType,
  });

  return {
    delta: calc.delta,
    gamma: calc.gamma,
    theta: boundTheta(calc.theta),
    vega: calc.vega,
    iv: ivPct,
    valid: true,
  };
}

export function findOiWalls(
  strikes: FusionStrikeInput[],
  fallbackSpot: number,
): {
  supportWall: number;
  resistanceWall: number;
  totalCallOi: number;
  totalPutOi: number;
  totalCallOiChg: number;
  totalPutOiChg: number;
  atmStrike: number;
  atmIv: number;
} {
  let maxCallOi = -1;
  let maxPutOi = -1;
  let resistanceWall = fallbackSpot;
  let supportWall = fallbackSpot;
  let totalCallOi = 0;
  let totalPutOi = 0;
  let totalCallOiChg = 0;
  let totalPutOiChg = 0;
  let atmStrike = fallbackSpot;
  let atmDiff = Infinity;
  let atmIv = 0;

  for (const row of strikes) {
    const cOi = row.call.oi ?? 0;
    const pOi = row.put.oi ?? 0;
    totalCallOi += cOi;
    totalPutOi += pOi;
    totalCallOiChg += row.call.oiChg ?? 0;
    totalPutOiChg += row.put.oiChg ?? 0;

    if (cOi > maxCallOi) {
      maxCallOi = cOi;
      resistanceWall = row.strike;
    }
    if (pOi > maxPutOi) {
      maxPutOi = pOi;
      supportWall = row.strike;
    }
    const d = Math.abs(row.strike - fallbackSpot);
    if (d < atmDiff) {
      atmDiff = d;
      atmStrike = row.strike;
      const ivC = row.call.iv > 0 ? row.call.iv : 0;
      const ivP = row.put.iv > 0 ? row.put.iv : 0;
      if (ivC && ivP) atmIv = (ivC + ivP) / 2;
      else if (ivC || ivP) atmIv = ivC || ivP;
    }
  }

  return {
    supportWall,
    resistanceWall,
    totalCallOi,
    totalPutOi,
    totalCallOiChg,
    totalPutOiChg,
    atmStrike,
    atmIv,
  };
}

/**
 * Evaluates liquid strikes within ±2 steps of ATM using Delta efficiency, Theta safety,
 * spread tightness, OI/Volume depth, and room before OI resistance/support walls.
 */
export function scoreStrikesForDirection(params: {
  strikes: FusionStrikeInput[];
  direction: "CE" | "PE";
  spot: number;
  step: number;
  atmStrike: number;
  atmIv: number;
  supportWall: number;
  resistanceWall: number;
  timeToExpiryYears: number;
  symbolTag: string;
  expiry: string;
  riskFreeRate?: number;
  dividendYield?: number;
}): { best: ScoredOptionStrike | null; ranked: ScoredOptionStrike[]; rejectedReasons: string[] } {
  const {
    strikes,
    direction,
    spot,
    step,
    atmStrike,
    atmIv,
    supportWall,
    resistanceWall,
    timeToExpiryYears,
    symbolTag,
    expiry,
    riskFreeRate = 0.068,
    dividendYield = 0.012,
  } = params;

  const maxDist = Math.max(step * 2.5, spot * 0.015);
  const windowRows = strikes.filter((s) => Math.abs(s.strike - atmStrike) <= maxDist);
  const pool = windowRows.length ? windowRows : strikes;

  const maxPoolOi = Math.max(
    1,
    ...pool.map((r) => (direction === "CE" ? r.call.oi : r.put.oi) || 0),
  );
  const maxPoolVol = Math.max(
    1,
    ...pool.map((r) => (direction === "CE" ? r.call.vol : r.put.vol) || 0),
  );

  const ranked: ScoredOptionStrike[] = [];
  const rejectedReasons: string[] = [];

  for (const row of pool) {
    const side = direction === "CE" ? row.call : row.put;
    if (!side || !Number.isFinite(side.ltp) || side.ltp <= 1) continue;

    const hasTwoSided =
      typeof side.bid === "number" &&
      typeof side.ask === "number" &&
      side.bid > 0 &&
      side.ask >= side.bid;
    const spreadPct = hasTwoSided
      ? +(((side.ask! - side.bid!) / ((side.ask! + side.bid!) / 2)) * 100).toFixed(2)
      : null;

    if (spreadPct !== null && spreadPct > 3.0) {
      rejectedReasons.push(`${row.strike} ${direction} rejected (wide spread ${spreadPct}%)`);
      continue;
    }

    const gk = resolveSideGreeks(
      side,
      spot,
      row.strike,
      timeToExpiryYears,
      direction,
      riskFreeRate,
      dividendYield,
    );
    if (!gk.valid) {
      rejectedReasons.push(`${row.strike} ${direction} rejected (missing valid IV/Greeks)`);
      continue;
    }
    const absDelta = Math.abs(gk.delta);
    const absTheta = Math.abs(gk.theta);
    const dailyThetaPct = side.ltp > 0 ? +((absTheta / side.ltp) * 100).toFixed(2) : 0;

    // 1. Delta responsiveness (0..38): 0.45..0.65 is optimal balance of sensitivity & cost
    let deltaScore = 10;
    if (absDelta >= 0.45 && absDelta <= 0.65) {
      deltaScore = 38 - Math.abs(absDelta - 0.55) * 40;
    } else if (absDelta >= 0.35 && absDelta <= 0.75) {
      deltaScore = 24 - Math.abs(absDelta - 0.55) * 35;
    } else if (absDelta < 0.28) {
      deltaScore = 4; // Low-delta OTM decay trap
    } else {
      deltaScore = 16; // Deep ITM lower leverage
    }

    // 2. Theta safety (0..26)
    let thetaScore = 26;
    if (dailyThetaPct > 14) thetaScore = 2;
    else if (dailyThetaPct > 10) thetaScore = 10;
    else if (dailyThetaPct > 6) thetaScore = 17;
    else if (dailyThetaPct > 3.5) thetaScore = 22;

    // 3. Liquidity & spread tightness (0..24)
    const oiRatio = (side.oi || 0) / maxPoolOi;
    const volRatio = (side.vol || 0) / maxPoolVol;
    let liquidityScore = oiRatio * 12 + volRatio * 8;
    if (spreadPct !== null) {
      liquidityScore += spreadPct <= 0.6 ? 4 : spreadPct <= 1.4 ? 2 : 0;
    } else {
      liquidityScore += 2;
    }

    // 4. IV fairness & Wall alignment (0..12)
    let ivWallScore = 8;
    if (atmIv > 0 && gk.iv > atmIv * 1.35) ivWallScore -= 4;
    if (direction === "CE" && resistanceWall > spot && row.strike <= resistanceWall) {
      ivWallScore += 4;
    } else if (direction === "PE" && supportWall < spot && row.strike >= supportWall) {
      ivWallScore += 4;
    } else if (
      (direction === "CE" && row.strike > resistanceWall) ||
      (direction === "PE" && row.strike < supportWall)
    ) {
      ivWallScore -= 4;
    }

    const total = Math.max(0, Math.min(100, +(deltaScore + thetaScore + liquidityScore + ivWallScore).toFixed(1)));
    const expirySuffix = expiry ? ` (${expiry})` : "";

    ranked.push({
      strike: row.strike,
      optionType: direction,
      contractLabel: `${symbolTag} ${row.strike} ${direction}${expirySuffix}`,
      ltp: +side.ltp.toFixed(2),
      bid: side.bid ?? null,
      ask: side.ask ?? null,
      spreadPct,
      oi: side.oi || 0,
      oiChg: side.oiChg ?? 0,
      vol: side.vol || 0,
      iv: +gk.iv.toFixed(2),
      delta: +gk.delta.toFixed(3),
      gamma: +gk.gamma.toFixed(5),
      theta: +gk.theta.toFixed(2),
      vega: +gk.vega.toFixed(2),
      dailyThetaPct,
      score: total,
      deltaScore: +deltaScore.toFixed(1),
      thetaScore: +thetaScore.toFixed(1),
      liquidityScore: +liquidityScore.toFixed(1),
      greeksSummaryNote: `Delta ${absDelta.toFixed(2)} moves ~₹${(absDelta * 10).toFixed(1)} per 10 pt ${symbolTag} move; Theta -₹${absTheta.toFixed(1)}/day (${dailyThetaPct.toFixed(1)}%/day); IV ${gk.iv.toFixed(1)}%`,
    });
  }

  ranked.sort((a, b) => b.score - a.score || b.oi - a.oi || Math.abs(b.delta) - Math.abs(a.delta));
  return { best: ranked[0] ?? null, ranked, rejectedReasons };
}

/**
 * Core Unified Decision Engine fusing F&O Live chart indicators with Geeks View Greeks & OI positioning.
 */
export function analyzeCombinedFnoAndGreeks(input: AnalyzeCombinedInput): CombinedFnoGeekResult {
  const cur = input.currencySymbol ?? "₹";
  const step = Math.max(1, input.step);
  const lotSize = Math.max(1, input.lotSize);
  const wallInfo = findOiWalls(input.strikes, input.spot);
  const hasChain = input.spot > 0 && input.strikes.length > 0;
  const technicalsOk = input.technicalsAvailable !== false && input.ema9 > 0 && input.ema21 > 0;

  // Chain volume is often reliable even when index quote volume is 0.
  const chainVolume = input.strikes.reduce((s, r) => s + (r.call.vol || 0) + (r.put.vol || 0), 0);
  const hasVolume = (input.volume ?? 0) > 1000 || chainVolume > 1000;

  const stUpper = String(input.supertrendDir || "FLAT").toUpperCase();
  const isSupertrendUp = stUpper === "UP" || stUpper === "BULLISH";
  const isSupertrendDown = stUpper === "DOWN" || stUpper === "BEARISH";
  const hasVwap = input.vwap > 0;
  const isAboveVwap = hasVwap ? input.spot >= input.vwap : input.spot >= input.ema9;
  const isBelowVwap = hasVwap ? input.spot <= input.vwap : input.spot <= input.ema9;
  const isEmaBullish = input.ema9 > input.ema21;
  const isEmaBearish = input.ema9 < input.ema21;

  // Directional positioning check (symmetrical so Bearish PUT setups score accurately!)
  const pcrBullish = input.pcr >= 0.98 || wallInfo.totalPutOiChg > wallInfo.totalCallOiChg;
  const pcrBearish = input.pcr <= 0.96 || wallInfo.totalCallOiChg > wallInfo.totalPutOiChg;

  // Check if Spot is trapped right under Resistance Wall (calls) or right above Support Wall (puts)
  const callHeadroomPct =
    wallInfo.resistanceWall > input.spot
      ? ((wallInfo.resistanceWall - input.spot) / input.spot) * 100
      : 0;
  const putHeadroomPct =
    wallInfo.supportWall < input.spot
      ? ((input.spot - wallInfo.supportWall) / input.spot) * 100
      : 0;

  const bullChartVotes =
    (isSupertrendUp ? 1 : 0) + (isEmaBullish ? 1 : 0) + (isAboveVwap ? 1 : 0);
  const bearChartVotes =
    (isSupertrendDown ? 1 : 0) + (isEmaBearish ? 1 : 0) + (isBelowVwap ? 1 : 0);

  let bias: "CALL" | "PUT" | "NONE" = "NONE";
  if (hasChain && technicalsOk) {
    if (bullChartVotes >= 2 && isEmaBullish && (isSupertrendUp || isAboveVwap)) {
      bias = "CALL";
    } else if (bearChartVotes >= 2 && isEmaBearish && (isSupertrendDown || isBelowVwap)) {
      bias = "PUT";
    }
  }

  const candidateDir: "CE" | "PE" = bias === "PUT" ? "PE" : "CE";
  const strikeSelection = hasChain
    ? scoreStrikesForDirection({
        strikes: input.strikes,
        direction: candidateDir,
        spot: input.spot,
        step,
        atmStrike: wallInfo.atmStrike,
        atmIv: wallInfo.atmIv,
        supportWall: wallInfo.supportWall,
        resistanceWall: wallInfo.resistanceWall,
        timeToExpiryYears: input.timeToExpiryYears,
        symbolTag: input.symbolTag,
        expiry: input.expiry,
        riskFreeRate: input.riskFreeRate,
        dividendYield: input.dividendYield,
      })
    : { best: null, ranked: [], rejectedReasons: ["Option chain unavailable"] };

  const bestStrike = strikeSelection.best;

  // Evaluate RSI exhaustion guard
  const rsiVal = input.rsi14 ?? null;
  const rsiOkay =
    rsiVal === null
      ? true
      : bias === "CALL"
        ? rsiVal >= 45 && rsiVal <= 76
        : bias === "PUT"
          ? rsiVal <= 55 && rsiVal >= 24
          : false;

  // Evaluate Greeks safety guard
  const greeksHealthy =
    bestStrike !== null &&
    Math.abs(bestStrike.delta) >= 0.32 &&
    bestStrike.dailyThetaPct <= 14 &&
    bestStrike.score >= 55;

  const activeStructure = bias === "PUT" ? isSupertrendDown : isSupertrendUp;
  const activeMomentum = bias === "PUT" ? isEmaBearish : isEmaBullish;
  const activeTrend = bias === "PUT" ? isBelowVwap : isAboveVwap;
  const activePositioning = bias === "PUT" ? pcrBearish : pcrBullish;
  const activeTiming = hasChain && technicalsOk && rsiOkay;
  const activeMacro = hasChain && greeksHealthy;

  const confluences: FusionConfluenceGates = {
    structure: bias !== "NONE" && activeStructure,
    momentum: bias !== "NONE" && activeMomentum,
    volume: hasChain && hasVolume,
    trend: bias !== "NONE" && activeTrend,
    vix: hasChain && bias !== "NONE" && activePositioning,
    timing: activeTiming,
    macro: activeMacro,
    passedCount: 0,
    totalCount: 7,
  };
  confluences.passedCount = [
    confluences.structure,
    confluences.momentum,
    confluences.volume,
    confluences.trend,
    confluences.vix,
    confluences.timing,
    confluences.macro,
  ].filter(Boolean).length;

  // Compute combined score (Chart 45% + Greeks 30% + OI/PCR Positioning 25%)
  const chartScore =
    bias === "NONE"
      ? 20
      : (activeStructure ? 18 : 4) +
        (activeMomentum ? 15 : 3) +
        (activeTrend ? 12 : 4);
  const greekScore = bestStrike ? Math.round((bestStrike.score / 100) * 30) : 0;
  const oiScore =
    bias === "NONE"
      ? 8
      : (activePositioning ? 15 : 5) +
        ((bias === "CALL" && callHeadroomPct > 0.25) || (bias === "PUT" && putHeadroomPct > 0.25)
          ? 10
          : 4);
  const combinedScore = Math.max(0, Math.min(100, chartScore + greekScore + oiScore));

  // Wall & chop checks so we stay safely in cash on bad setups
  const wallTooClose =
    (bias === "CALL" && wallInfo.resistanceWall > input.spot && callHeadroomPct < 0.08) ||
    (bias === "PUT" && wallInfo.supportWall < input.spot && putHeadroomPct < 0.08);

  const pinningNearMaxPain =
    input.timeToExpiryYears < 1.2 / 365 &&
    Math.abs(input.spot - input.maxPain) < step * 0.45 &&
    (input.netGexProxy ?? 0) > 0;

  let noTradeReason = "";
  let waitForTrigger = "";
  if (input.isSimulated) {
    noTradeReason = "Simulated option data cannot generate live trade setups.";
    waitForTrigger = "Connect an authorized live Upstox Market Data API feed.";
  } else if (!hasChain) {
    noTradeReason = "Live Upstox Spot & Option Chain data are required before generating any trade.";
    waitForTrigger = "Connect Upstox Market Data API in Admin Panel -> API Keys.";
  } else if (input.isStale || input.freshnessStatus === "STALE") {
    noTradeReason = "Option chain or spot quote is stale. Stale data is blocked from issuing live trades.";
    waitForTrigger = "Wait for fresh real-time Upstox quote & option chain synchronization.";
  } else if (input.freshnessStatus === "DELAYED") {
    noTradeReason = "Market feed is delayed (>90s lag). Delayed quotes cannot authorize live intraday F&O setups.";
    waitForTrigger = "Switch to or restore real-time streaming quotes before evaluating entries.";
  } else if (!input.isMarketOpen || input.freshnessStatus === "MARKET_CLOSED") {
    noTradeReason = `Market session is closed (${input.sessionPhase ?? "OUTSIDE_HOURS"}). Fresh intraday trade setups are disabled.`;
    waitForTrigger = "Stand aside until the regular exchange market session opens.";
  } else if (!technicalsOk) {
    noTradeReason = "Waiting for enough live price candles to confirm EMA & Supertrend direction.";
    waitForTrigger = `Monitor ${input.symbolTag} until 5m/1m candles confirm clear trend.`;
  } else if (wallTooClose) {
    noTradeReason =
      bias === "CALL"
        ? `Spot (${fmtStrike(input.spot)}) is right underneath strong Call Resistance Wall at ${fmtStrike(wallInfo.resistanceWall)}. Upside room before ceiling is tiny.`
        : `Spot (${fmtStrike(input.spot)}) is right on top of strong Put Support Wall at ${fmtStrike(wallInfo.supportWall)}. Downside room before floor is tiny.`;
    waitForTrigger =
      bias === "CALL"
        ? `Buy Call only after ${input.symbolTag} closes cleanly above ${fmtStrike(wallInfo.resistanceWall)}.`
        : `Buy Put only after ${input.symbolTag} breaks cleanly below ${fmtStrike(wallInfo.supportWall)}.`;
  } else if (bias === "NONE" || confluences.passedCount < 5 || combinedScore < 62) {
    noTradeReason = `Market is sideways or mixed right now (Score ${combinedScore}/100, PCR ${input.pcr.toFixed(2)}). Indicators & Option Chain do not clearly agree.`;
    waitForTrigger = `Wait for ${input.symbolTag} to break cleanly above ${fmtStrike(wallInfo.resistanceWall)} (for Call) or below ${fmtStrike(wallInfo.supportWall)} (for Put).`;
  } else if (!bestStrike || !greeksHealthy) {
    noTradeReason =
      strikeSelection.rejectedReasons[0] ||
      "Option Greeks check blocked trade: high time-decay risk or wide bid/ask spread on near strikes.";
    waitForTrigger = "Wait for tighter spreads or stronger directional momentum away from ATM theta.";
  } else if (!rsiOkay) {
    noTradeReason =
      bias === "CALL"
        ? `Price already stretched (RSI ${rsiVal?.toFixed(0)} overbought) — chasing Calls here risks sudden pullback.`
        : `Price already stretched (RSI ${rsiVal?.toFixed(0)} oversold) — chasing Puts here risks sudden bounce.`;
    waitForTrigger = "Wait for a small pullback toward VWAP / EMA-9 for a safer entry.";
  } else if (pinningNearMaxPain && !activeStructure) {
    noTradeReason = `Near expiry Max Pain pinning around ${fmtStrike(input.maxPain)} with positive GEX keeps price rangebound and decays option buyers.`;
    waitForTrigger = `Wait for a strong expansion move away from ${fmtStrike(input.maxPain)}.`;
  }

  const finalDirection: "BUY CALL" | "BUY PUT" | "NO TRADE" = noTradeReason
    ? "NO TRADE"
    : bias === "CALL"
      ? "BUY CALL"
      : "BUY PUT";

  const cmp = finalDirection !== "NO TRADE" && bestStrike ? bestStrike.ltp : 0;
  const slPct = bestStrike && bestStrike.dailyThetaPct > 8 ? 0.16 : 0.19;
  const stopLoss = cmp > 0 ? roundTick(cmp * (1 - slPct)) : 0;
  const riskPerUnit = Math.max(0.5, cmp - stopLoss);
  const tp1 = cmp > 0 ? roundTick(cmp + riskPerUnit * 1.75) : 0;
  const tp2 = cmp > 0 ? roundTick(cmp + riskPerUnit * 2.5) : 0;
  const tp3 = cmp > 0 ? roundTick(cmp + riskPerUnit * 3.5) : 0;
  const buyMin = cmp > 0 ? roundTick(cmp * 0.985) : 0;
  const buyMax = cmp > 0 ? roundTick(cmp * 1.015) : 0;

  const lotCost = cmp > 0 ? Math.round(cmp * lotSize) : 0;
  const riskPerLot = cmp > 0 ? Math.round(riskPerUnit * lotSize) : 0;
  const profitT1PerLot = cmp > 0 ? Math.round((tp1 - cmp) * lotSize) : 0;
  const profitT2PerLot = cmp > 0 ? Math.round((tp2 - cmp) * lotSize) : 0;

  const grade =
    finalDirection === "NO TRADE"
      ? "HOLD / WAIT"
      : combinedScore >= 84 && confluences.passedCount >= 6
        ? "A+ HIGH CONVICTION"
        : "A SOLID SETUP";

  const chartReason =
    finalDirection === "BUY CALL"
      ? `Spot (${fmtStrike(input.spot)}) is holding above EMA 9/21 and VWAP${input.vwap > 0 ? ` (${fmtStrike(input.vwap)})` : ""}, with Supertrend Bullish${rsiVal ? ` and healthy RSI ${rsiVal.toFixed(0)}` : ""}. Buyers control momentum.`
      : finalDirection === "BUY PUT"
        ? `Spot (${fmtStrike(input.spot)}) broke below EMA 9/21 and VWAP${input.vwap > 0 ? ` (${fmtStrike(input.vwap)})` : ""}, with Supertrend Bearish${rsiVal ? ` and weak RSI ${rsiVal.toFixed(0)}` : ""}. Sellers dominate momentum.`
        : noTradeReason || "Chart trend and momentum indicators are sideways.";

  const greeksReason =
    bestStrike !== null
      ? `${bestStrike.strike} ${bestStrike.optionType} picked for best Greeks balance: Delta ${Math.abs(bestStrike.delta).toFixed(2)} (fast option response), daily Theta decay -${cur}${Math.abs(bestStrike.theta).toFixed(1)} (${bestStrike.dailyThetaPct.toFixed(1)}%/day), IV ${bestStrike.iv.toFixed(1)}%${bestStrike.spreadPct !== null ? `, tight ${bestStrike.spreadPct.toFixed(2)}% spread` : ""}.`
      : "No liquid strike met Delta, Theta, and spread quality thresholds.";

  const oiReason = `PCR is ${input.pcr.toFixed(2)} with strong Put Support at ${fmtStrike(wallInfo.supportWall)} and Call Resistance at ${fmtStrike(wallInfo.resistanceWall)} (Max Pain ${fmtStrike(input.maxPain)}).`;

  const actionRules =
    finalDirection === "NO TRADE"
      ? [
          "Do not force any trade in sideways or unconfirmed conditions.",
          waitForTrigger || "Wait for F&O Live chart and Geeks View score to align above 62/100.",
        ]
      : [
          `Enter only between ${cur}${buyMin.toFixed(2)} and ${cur}${buyMax.toFixed(2)} — do not chase if price jumps >3% above zone.`,
          `At Target 1 (${cur}${tp1.toFixed(2)}), book 50% quantity and shift Stop Loss to entry (${cur}${cmp.toFixed(2)}) for a risk-free runner.`,
          `Exit immediately if option falls to Stop Loss (${cur}${stopLoss.toFixed(2)}) or Spot reverses across ${hasVwap ? `VWAP ${fmtStrike(input.vwap)}` : `EMA 21 ${fmtStrike(input.ema21)}`}.`,
        ];

  const contractName =
    finalDirection !== "NO TRADE" && bestStrike ? bestStrike.contractLabel : "—";

  const brief: PlainTradeBrief = {
    status: finalDirection,
    instrument: input.instrument,
    contract: contractName,
    expiry: input.expiry || "Near Expiry",
    grade,
    combinedScore,
    spotPrice: input.spot,
    buyZoneMin: buyMin,
    buyZoneMax: buyMax,
    cmp,
    stopLoss,
    target1: tp1,
    target2: tp2,
    target3: tp3,
    riskReward: "1 : 2.50",
    lotSize,
    lotCost,
    riskPerLot,
    profitT1PerLot,
    profitT2PerLot,
    currencySymbol: cur,
    greeksSummary: bestStrike
      ? {
          delta: bestStrike.delta,
          thetaPerDay: bestStrike.theta,
          gamma: bestStrike.gamma,
          ivPct: bestStrike.iv,
          netGexProxy: input.netGexProxy ?? null,
        }
      : undefined,
    oiWalls: {
      pcr: input.pcr,
      maxPain: input.maxPain,
      supportWall: wallInfo.supportWall,
      resistanceWall: wallInfo.resistanceWall,
    },
    chartReason,
    greeksReason,
    oiReason,
    actionRules,
    noTradeReason: finalDirection === "NO TRADE" ? noTradeReason : undefined,
    waitForTrigger: finalDirection === "NO TRADE" ? waitForTrigger : undefined,
    sourceLabel: "F&O Live + Geeks View · Upstox",
    terminalUrl: input.terminalUrl,
    timestampIst: input.timestampIst,
  };

  const plainTextMessage = formatPlainTextTradeMessage(brief);
  const telegramHtmlMessage = formatTelegramTradeHtml(brief);

  const summary: CombinedFnoGreekSummary = {
    status: finalDirection,
    grade,
    combinedScore,
    selectedStrike: finalDirection !== "NO TRADE" && bestStrike ? bestStrike.strike : null,
    optionType: finalDirection !== "NO TRADE" && bestStrike ? bestStrike.optionType : null,
    contract: contractName,
    expiry: input.expiry || "Near Expiry",
    cmp,
    buyZone: { min: buyMin, max: buyMax },
    stopLoss,
    target1: tp1,
    target2: tp2,
    target3: tp3,
    riskReward: "1 : 2.50",
    lotSize,
    lotCost,
    riskPerLot,
    profitT1PerLot,
    profitT2PerLot,
    delta: bestStrike?.delta ?? null,
    thetaPerDay: bestStrike?.theta ?? null,
    gamma: bestStrike?.gamma ?? null,
    vega: bestStrike?.vega ?? null,
    ivPct: bestStrike?.iv ?? null,
    dailyThetaPct: bestStrike?.dailyThetaPct ?? null,
    spreadPct: bestStrike?.spreadPct ?? null,
    pcr: input.pcr,
    maxPain: input.maxPain,
    supportWall: wallInfo.supportWall,
    resistanceWall: wallInfo.resistanceWall,
    netGexProxy: input.netGexProxy ?? null,
    gammaFlip: input.gammaFlip ?? null,
    chartReason,
    greeksReason,
    oiReason,
    actionRules,
    noTradeReason: finalDirection === "NO TRADE" ? noTradeReason : undefined,
    waitForTrigger: finalDirection === "NO TRADE" ? waitForTrigger : undefined,
    runnerUpStrikes: strikeSelection.ranked.slice(0, 3).map((s) => ({
      strike: s.strike,
      optionType: s.optionType,
      ltp: s.ltp,
      delta: s.delta,
      theta: s.theta,
      score: s.score,
    })),
    plainTextMessage,
    telegramHtmlMessage,
  };

  const rationale =
    finalDirection === "NO TRADE"
      ? `${noTradeReason} ${waitForTrigger}`.trim()
      : `${chartReason} ${greeksReason}`;

  return {
    direction: finalDirection,
    grade,
    confidenceScore: combinedScore,
    rationale,
    selectedStrike: summary.selectedStrike,
    optionType: summary.optionType,
    contractName,
    recommendedPremium: cmp,
    stopLoss,
    tp1,
    tp2,
    tp3,
    confluences,
    brief,
    summary,
  };
}
