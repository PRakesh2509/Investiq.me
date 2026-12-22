/**
 * InvestIQ Geek Score Engine (0–100) — GEEK_SCORE_v1.0
 *
 * Independent, configurable, transparent scoring model evaluating BOTH Call (CE) and Put (PE)
 * setups separately without PE = 100 - CE symmetry shortcuts or fabricated inputs.
 *
 * Weighted components (configurable; normalized sum = 1.00):
 *   A. Market Trend & Direction            (20%)
 *   B. Options Chain & OI Analysis         (20%)
 *   C. Greeks & Exposure Analysis          (20%)
 *   D. Implied Volatility & Vol Regime     (15%)
 *   E. Technical Confirmation (4-Check)    (15%)
 *   F. Liquidity & Execution Quality       (10%)
 *
 * IMPORTANT: A Geek Score is a deterministic confluence rating — NEVER a probability of profit.
 */

import { adx, atr, ema, macd, rsi, vwap } from "./indicators.ts";
import type { Bar } from "./terminal.functions.ts";

export const GEEK_SCORE_VERSION = "GEEK_SCORE_v1.0";

export type GeekScoreComponentId =
  | "market_trend"
  | "options_chain"
  | "greeks_exposure"
  | "implied_volatility"
  | "technical_confirmation"
  | "liquidity_execution";

export type GeekMarketRegime =
  | "STRONG_BULLISH"
  | "WEAK_BULLISH"
  | "STRONG_BEARISH"
  | "WEAK_BEARISH"
  | "SIDEWAYS_RANGE_BOUND"
  | "HIGH_VOLATILITY"
  | "LOW_VOLATILITY"
  | "VOLATILITY_EXPANSION"
  | "VOLATILITY_CONTRACTION"
  | "EVENT_DRIVEN_UNCERTAIN"
  | "ABNORMAL_DISLOCATED_MARKET"
  | "INSUFFICIENT_DATA";

export type GeekClassificationLabel =
  | "Exceptional Setup"
  | "Very Strong"
  | "Strong"
  | "Moderate"
  | "Weak"
  | "Very Weak"
  | "Poor Setup"
  | "NOT ASSESSED – INSUFFICIENT DATA";

export type GeekEligibilityStatus =
  | "ELIGIBLE"
  | "CAUTION_WARNINGS_ACTIVE"
  | "NO_TRADE_LOW_CONVICTION"
  | "BLOCKED_HIGH_RISK"
  | "NOT_ASSESSED_INSUFFICIENT_DATA";

export type GeekComparisonOutcome =
  | "CE_OPPORTUNITY_STRONGER"
  | "PE_OPPORTUNITY_STRONGER"
  | "BOTH_DIRECTIONS_WEAK"
  | "BOTH_DIRECTIONS_CONFLICTING"
  | "NO_TRADE_DUE_TO_RISK"
  | "NOT_ASSESSED_INSUFFICIENT_DATA";

export type GeekRegimeCompatibility = "OPTIMAL" | "MODERATE" | "UNFAVORABLE";

export type GeekScoreWeights = Record<GeekScoreComponentId, number>;

export const DEFAULT_GEEK_SCORE_WEIGHTS: GeekScoreWeights = {
  market_trend: 0.2,
  options_chain: 0.2,
  greeks_exposure: 0.2,
  implied_volatility: 0.15,
  technical_confirmation: 0.15,
  liquidity_execution: 0.1,
};

export interface GeekStrikeEvaluationInput {
  strike: number;
  isAtm?: boolean;
  ceLtp: number | null;
  peLtp: number | null;
  ceBid?: number | null;
  ceAsk?: number | null;
  ceBidQty?: number | null;
  ceAskQty?: number | null;
  peBid?: number | null;
  peAsk?: number | null;
  peBidQty?: number | null;
  peAskQty?: number | null;
  ceOi: number;
  peOi: number;
  ceOiChange: number;
  peOiChange: number;
  ceVolume: number;
  peVolume: number;
  ceBuildup?: string;
  peBuildup?: string;
  ceIv: number | null;
  peIv: number | null;
  ceIvReliable?: boolean;
  peIvReliable?: boolean;
  ceDelta: number | null;
  peDelta: number | null;
  ceGamma: number | null;
  peGamma: number | null;
  ceTheta: number | null;
  peTheta: number | null;
  ceVega: number | null;
  peVega: number | null;
  netGexProxy?: number | null;
  netDex?: number | null;
  ceSpreadPct?: number | null;
  peSpreadPct?: number | null;
}

export interface GeekScoreEngineInput {
  instrument: string;
  expiry: string;
  spotPrice: number;
  futuresPrice?: number | null;
  futuresChangePct?: number | null;
  lotSize: number;
  daysToExpiry: number;
  bars: Bar[];
  /** True only when the trailing bar is a verified completed candle (never forming). */
  latestBarCompleted?: boolean;
  strikes: GeekStrikeEvaluationInput[];
  pcrOi: number | null;
  pcrVolume?: number | null;
  maxPainStrike: number | null;
  supportWallStrike: number | null;
  resistanceWallStrike: number | null;
  atmIv: number | null;
  hv20?: number | null;
  ivSkew?: number | null;
  ivRank?: number | null;
  ivPercentile?: number | null;
  ivTrend?: "IV_EXPANSION" | "IV_CONTRACTION" | "FLAT" | null;
  netGexProxy?: number | null;
  grossOiGex?: number | null;
  totalNetDex?: number | null;
  highImpactEventsCount?: number;
  isStale?: boolean;
  calculationTimestamp?: string;
  dataTimestamp?: string;
  weights?: Partial<GeekScoreWeights>;
}

export interface GeekComponentDetail {
  component_id: GeekScoreComponentId;
  label: string;
  weight: number;
  raw_score: number | null;
  weighted_contribution: number;
  available: boolean;
  regime_adjusted?: boolean;
  methodology: string;
  inputs: Record<string, string | number | boolean | null>;
  supporting_evidence: string[];
  opposing_evidence: string[];
  data_timestamp: string;
}

export interface GeekRiskGateResult {
  gate_id: string;
  name: string;
  severity: "HARD_REJECT" | "WARNING" | "PASS";
  passed: boolean;
  reason: string;
  observed: string;
}

export interface DirectionGeekScoreSummary {
  option_type: "CE" | "PE";
  raw_score: number | null;
  final_score: number | null;
  classification: GeekClassificationLabel;
  regime_compatibility: GeekRegimeCompatibility;
  selected_strike: number | null;
  selected_ltp: number | null;
  available_coverage_pct: number;
  eligibility_status: GeekEligibilityStatus;
  components: Record<GeekScoreComponentId, GeekComponentDetail>;
  supporting_factors: string[];
  opposing_factors: string[];
  risk_warnings: string[];
  hard_rejections: string[];
  risk_gates: GeekRiskGateResult[];
  /** Explicit 4-check checklist trace (e.g. 3 of 4 valid = 75/100 checklist score). */
  technical_checklist: {
    passed_count: number;
    total_count: number;
    checks: Array<{ id: string; label: string; passed: boolean; note: string }>;
  };
}

export interface GeekScorePayload {
  instrument: string;
  expiry: string;
  calculation_timestamp: string;
  data_timestamp: string;
  CE_score: number | null;
  PE_score: number | null;
  CE_classification: GeekClassificationLabel;
  PE_classification: GeekClassificationLabel;
  overall_classification: GeekClassificationLabel;
  market_regime: GeekMarketRegime;
  regime_evidence: string[];
  CE_regime_compatibility: GeekRegimeCompatibility;
  PE_regime_compatibility: GeekRegimeCompatibility;
  comparison_outcome: GeekComparisonOutcome;
  preferred_direction: "CE" | "PE" | "NONE";
  component_scores: {
    CE: Record<GeekScoreComponentId, number | null>;
    PE: Record<GeekScoreComponentId, number | null>;
  };
  component_weights: GeekScoreWeights;
  component_contributions: {
    CE: Record<GeekScoreComponentId, number>;
    PE: Record<GeekScoreComponentId, number>;
  };
  supporting_factors: string[];
  opposing_factors: string[];
  risk_warnings: string[];
  data_quality: {
    status: "LIVE_VERIFIED" | "PARTIAL_INPUTS" | "STALE" | "INSUFFICIENT_DATA";
    is_stale: boolean;
    ce_coverage_pct: number;
    pe_coverage_pct: number;
    missing_inputs: string[];
    explanation: string;
  };
  score_version: string;
  eligibility_status: GeekEligibilityStatus;
  disclaimer: string;
  directions: {
    CE: DirectionGeekScoreSummary;
    PE: DirectionGeekScoreSummary;
  };
  ai_explanation: {
    summary: string;
    why_ce: string;
    why_pe: string;
    ce_supporting: string[];
    pe_supporting: string[];
    opposing_factors: string[];
    invalidation_conditions: string[];
    strategy_suitability: string;
    disclaimer: string;
  };
}

function clamp(v: number, lo = 0, hi = 100): number {
  return Math.max(lo, Math.min(hi, v));
}

function lastNum(arr: (number | null)[]): number | null {
  for (let i = arr.length - 1; i >= 0; i--) {
    const v = arr[i];
    if (v !== null && Number.isFinite(v)) return v;
  }
  return null;
}

export function classifyGeekScore(score: number | null): GeekClassificationLabel {
  if (score === null || !Number.isFinite(score)) return "NOT ASSESSED – INSUFFICIENT DATA";
  if (score >= 90) return "Exceptional Setup";
  if (score >= 80) return "Very Strong";
  if (score >= 70) return "Strong";
  if (score >= 60) return "Moderate";
  if (score >= 50) return "Weak";
  if (score >= 30) return "Very Weak";
  return "Poor Setup";
}

export function normalizeGeekWeights(partial?: Partial<GeekScoreWeights>): GeekScoreWeights {
  const raw: GeekScoreWeights = {
    market_trend: partial?.market_trend ?? DEFAULT_GEEK_SCORE_WEIGHTS.market_trend,
    options_chain: partial?.options_chain ?? DEFAULT_GEEK_SCORE_WEIGHTS.options_chain,
    greeks_exposure: partial?.greeks_exposure ?? DEFAULT_GEEK_SCORE_WEIGHTS.greeks_exposure,
    implied_volatility:
      partial?.implied_volatility ?? DEFAULT_GEEK_SCORE_WEIGHTS.implied_volatility,
    technical_confirmation:
      partial?.technical_confirmation ?? DEFAULT_GEEK_SCORE_WEIGHTS.technical_confirmation,
    liquidity_execution:
      partial?.liquidity_execution ?? DEFAULT_GEEK_SCORE_WEIGHTS.liquidity_execution,
  };
  const sum = Object.values(raw).reduce((a, b) => a + (Number.isFinite(b) && b > 0 ? b : 0), 0);
  if (sum <= 0) return { ...DEFAULT_GEEK_SCORE_WEIGHTS };
  return {
    market_trend: +(raw.market_trend / sum).toFixed(4),
    options_chain: +(raw.options_chain / sum).toFixed(4),
    greeks_exposure: +(raw.greeks_exposure / sum).toFixed(4),
    implied_volatility: +(raw.implied_volatility / sum).toFixed(4),
    technical_confirmation: +(raw.technical_confirmation / sum).toFixed(4),
    liquidity_execution: +(raw.liquidity_execution / sum).toFixed(4),
  };
}

interface ComputedIndicators {
  available: boolean;
  completedBarsCount: number;
  close: number | null;
  ema9: number | null;
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  rsi14: number | null;
  macdHist: number | null;
  macdLine: number | null;
  vwapVal: number | null;
  adx14: number | null;
  atr14: number | null;
  atrPct: number | null;
  momentumPct: number | null;
  hhHlStructure: boolean;
  lhLlStructure: boolean;
  swingHigh: number | null;
  swingLow: number | null;
  prevBarHigh: number | null;
  prevBarLow: number | null;
  prev5High: number | null;
  prev5Low: number | null;
  volRatio: number | null;
}

function extractIndicatorsFromCompletedBars(
  bars: Bar[],
  latestBarCompleted = true,
): ComputedIndicators {
  const completed =
    latestBarCompleted === false && bars.length > 1 ? bars.slice(0, -1) : bars.slice();

  if (completed.length < 21) {
    return {
      available: false,
      completedBarsCount: completed.length,
      close: completed.length > 0 ? completed[completed.length - 1].close : null,
      ema9: null,
      ema20: null,
      ema50: null,
      ema200: null,
      rsi14: null,
      macdHist: null,
      macdLine: null,
      vwapVal: null,
      adx14: null,
      atr14: null,
      atrPct: null,
      momentumPct: null,
      hhHlStructure: false,
      lhLlStructure: false,
      swingHigh: null,
      swingLow: null,
      prevBarHigh: null,
      prevBarLow: null,
      prev5High: null,
      prev5Low: null,
      volRatio: null,
    };
  }

  const closes = completed.map((b) => b.close);
  const last = completed[completed.length - 1];
  const e9 = lastNum(ema(closes, 9));
  const e20 = lastNum(ema(closes, 20));
  const e50 = completed.length >= 50 ? lastNum(ema(closes, 50)) : null;
  const e200 = completed.length >= 200 ? lastNum(ema(closes, 200)) : null;
  const r14 = lastNum(rsi(closes, 14));
  const mac = macd(closes);
  const mHist = lastNum(mac.histogram);
  const mLine = lastNum(mac.line);
  const vVal = lastNum(vwap(completed));
  const atrVal = lastNum(atr(completed, 14));
  const adxVal = completed.length >= 28 ? lastNum(adx(completed, 14)) : null;

  const refIdx = Math.max(0, completed.length - 6);
  const momentumPct =
    completed[refIdx].close > 0
      ? ((last.close - completed[refIdx].close) / completed[refIdx].close) * 100
      : null;

  // Higher-High / Higher-Low vs Lower-High / Lower-Low across last 12 completed bars vs preceding 12 bars
  let hhHlStructure = false;
  let lhLlStructure = false;
  if (completed.length >= 16) {
    const recent = completed.slice(-6);
    const prior = completed.slice(-12, -6);
    const rHigh = Math.max(...recent.map((b) => b.high));
    const rLow = Math.min(...recent.map((b) => b.low));
    const pHigh = Math.max(...prior.map((b) => b.high));
    const pLow = Math.min(...prior.map((b) => b.low));
    hhHlStructure = rHigh > pHigh && rLow >= pLow;
    lhLlStructure = rLow < pLow && rHigh <= pHigh;
  }

  const swingWindow = completed.slice(-20, -1);
  const swingHigh = swingWindow.length > 0 ? Math.max(...swingWindow.map((b) => b.high)) : null;
  const swingLow = swingWindow.length > 0 ? Math.min(...swingWindow.map((b) => b.low)) : null;
  const prev5 = completed.slice(-6, -1);
  const prev5High = prev5.length > 0 ? Math.max(...prev5.map((b) => b.high)) : null;
  const prev5Low = prev5.length > 0 ? Math.min(...prev5.map((b) => b.low)) : null;

  const volTail = completed.slice(-21, -1).map((b) => b.volume || 0);
  const avgVol = volTail.length > 0 ? volTail.reduce((a, b) => a + b, 0) / volTail.length : 0;
  const volRatio = avgVol > 0 && last.volume > 0 ? last.volume / avgVol : null;

  return {
    available: e9 !== null && e20 !== null && r14 !== null,
    completedBarsCount: completed.length,
    close: last.close,
    ema9: e9,
    ema20: e20,
    ema50: e50,
    ema200: e200,
    rsi14: r14,
    macdHist: mHist,
    macdLine: mLine,
    vwapVal: vVal,
    adx14: adxVal,
    atr14: atrVal,
    atrPct: atrVal !== null && last.close > 0 ? (atrVal / last.close) * 100 : null,
    momentumPct,
    hhHlStructure,
    lhLlStructure,
    swingHigh,
    swingLow,
    prevBarHigh: completed[completed.length - 2].high,
    prevBarLow: completed[completed.length - 2].low,
    prev5High,
    prev5Low,
    volRatio,
  };
}

function classifyGeekMarketRegime(
  input: GeekScoreEngineInput,
  ind: ComputedIndicators,
): { regime: GeekMarketRegime; evidence: string[] } {
  const evidence: string[] = [];

  if (!input.spotPrice || input.spotPrice <= 0 || !ind.available) {
    evidence.push("Missing valid spot price or insufficient completed candle bars (<21).");
    return { regime: "INSUFFICIENT_DATA", evidence };
  }

  const events = input.highImpactEventsCount ?? 0;
  const iv = input.atmIv;
  const hv = input.hv20;
  const adxV = ind.adx14 ?? 20;
  const atrPct = ind.atrPct ?? 0.25;

  // Abnormal / Dislocated Market check (> 2.2% 5-bar intraday swing or extreme >32% IV + negative GEX dislocation)
  if ((ind.momentumPct !== null && Math.abs(ind.momentumPct) >= 2.2) || (iv !== null && iv >= 32)) {
    evidence.push(
      `Rapid price displacement (${ind.momentumPct?.toFixed(2) ?? "—"}%) / extreme IV (${iv?.toFixed(1) ?? "—"}%) signals dislocated volatility.`,
    );
    return { regime: "ABNORMAL_DISLOCATED_MARKET", evidence };
  }

  if (events >= 2 || (events > 0 && iv !== null && iv >= 22)) {
    evidence.push(
      `${events} high-impact macro/event risk(s) active with IV ${iv?.toFixed(1) ?? "—"}%.`,
    );
    return { regime: "EVENT_DRIVEN_UNCERTAIN", evidence };
  }

  if (input.ivTrend === "IV_EXPANSION" && iv !== null && (hv == null || iv > hv + 2.5)) {
    evidence.push(`IV expanding (${iv.toFixed(1)}% vs HV20 ${hv?.toFixed(1) ?? "—"}%).`);
    return { regime: "VOLATILITY_EXPANSION", evidence };
  }

  if (input.ivTrend === "IV_CONTRACTION" && iv !== null && iv < 14) {
    evidence.push(`IV contracting (${iv.toFixed(1)}%) — vega drag risk for option buyers.`);
    return { regime: "VOLATILITY_CONTRACTION", evidence };
  }

  if (iv !== null && iv >= 22) {
    evidence.push(`Elevated ATM IV (${iv.toFixed(1)}%) puts market in High Volatility regime.`);
    return { regime: "HIGH_VOLATILITY", evidence };
  }

  if (iv !== null && iv <= 11.2 && atrPct < 0.16 && adxV < 18) {
    evidence.push(
      `Compressed ATM IV (${iv.toFixed(1)}%), narrow ATR (${atrPct.toFixed(2)}%), and weak ADX (${adxV.toFixed(1)}).`,
    );
    return { regime: "LOW_VOLATILITY", evidence };
  }

  const px = ind.close ?? input.spotPrice;
  const aboveEma20 = ind.ema20 !== null && px > ind.ema20;
  const belowEma20 = ind.ema20 !== null && px < ind.ema20;
  const emaBull = ind.ema9 !== null && ind.ema20 !== null && ind.ema9 > ind.ema20;
  const emaBear = ind.ema9 !== null && ind.ema20 !== null && ind.ema9 < ind.ema20;
  const aboveVwap = ind.vwapVal === null || px >= ind.vwapVal;
  const belowVwap = ind.vwapVal === null || px <= ind.vwapVal;

  if (
    adxV >= 24 &&
    emaBull &&
    aboveEma20 &&
    aboveVwap &&
    (ind.rsi14 ?? 50) >= 56 &&
    ind.hhHlStructure
  ) {
    evidence.push(
      `ADX ${adxV.toFixed(1)} trend + EMA9>EMA20 + HH/HL structure + RSI ${ind.rsi14?.toFixed(1)}.`,
    );
    return { regime: "STRONG_BULLISH", evidence };
  }
  if (
    adxV >= 24 &&
    emaBear &&
    belowEma20 &&
    belowVwap &&
    (ind.rsi14 ?? 50) <= 44 &&
    ind.lhLlStructure
  ) {
    evidence.push(
      `ADX ${adxV.toFixed(1)} downtrend + EMA9<EMA20 + LH/LL structure + RSI ${ind.rsi14?.toFixed(1)}.`,
    );
    return { regime: "STRONG_BEARISH", evidence };
  }
  if (emaBull && aboveEma20 && (ind.rsi14 ?? 50) >= 52 && adxV >= 15) {
    evidence.push(
      `Mild bullish drift (EMA9>EMA20, RSI ${ind.rsi14?.toFixed(1)}, ADX ${adxV.toFixed(1)}).`,
    );
    return { regime: "WEAK_BULLISH", evidence };
  }
  if (emaBear && belowEma20 && (ind.rsi14 ?? 50) <= 48 && adxV >= 15) {
    evidence.push(
      `Mild bearish drift (EMA9<EMA20, RSI ${ind.rsi14?.toFixed(1)}, ADX ${adxV.toFixed(1)}).`,
    );
    return { regime: "WEAK_BEARISH", evidence };
  }

  evidence.push(
    `Consolidation / choppy action (ADX ${adxV.toFixed(1)}, RSI ${ind.rsi14?.toFixed(1) ?? "—"}).`,
  );
  return { regime: "SIDEWAYS_RANGE_BOUND", evidence };
}

function getRegimeCompatibility(
  direction: "CE" | "PE",
  regime: GeekMarketRegime,
): GeekRegimeCompatibility {
  if (regime === "INSUFFICIENT_DATA" || regime === "ABNORMAL_DISLOCATED_MARKET") {
    return "UNFAVORABLE";
  }
  if (direction === "CE") {
    if (regime === "STRONG_BULLISH") return "OPTIMAL";
    if (
      regime === "WEAK_BULLISH" ||
      regime === "VOLATILITY_EXPANSION" ||
      regime === "LOW_VOLATILITY"
    ) {
      return "MODERATE";
    }
    return "UNFAVORABLE";
  }
  if (regime === "STRONG_BEARISH") return "OPTIMAL";
  if (
    regime === "WEAK_BEARISH" ||
    regime === "VOLATILITY_EXPANSION" ||
    regime === "HIGH_VOLATILITY"
  ) {
    return "MODERATE";
  }
  return "UNFAVORABLE";
}

function selectTargetStrikeForDirection(
  direction: "CE" | "PE",
  strikes: GeekStrikeEvaluationInput[],
  spotPrice: number,
): GeekStrikeEvaluationInput | null {
  if (!strikes.length || spotPrice <= 0) return null;
  const nearStrikes = strikes
    .filter((s) => Math.abs(s.strike - spotPrice) / spotPrice <= 0.025)
    .sort((a, b) => Math.abs(a.strike - spotPrice) - Math.abs(b.strike - spotPrice));
  const pool = nearStrikes.length > 0 ? nearStrikes : strikes;

  let best: GeekStrikeEvaluationInput | null = null;
  let bestScore = -Infinity;
  for (const row of pool) {
    const ltp = direction === "CE" ? row.ceLtp : row.peLtp;
    const delta = direction === "CE" ? row.ceDelta : row.peDelta;
    const oi = direction === "CE" ? row.ceOi : row.peOi;
    const vol = direction === "CE" ? row.ceVolume : row.peVolume;
    const spread = direction === "CE" ? row.ceSpreadPct : row.peSpreadPct;
    if (!ltp || ltp <= 0) continue;

    // Prefer liquid near-ATM |delta| ~ 0.45-0.60 contracts with tight spreads
    const absD = delta !== null ? Math.abs(delta) : 0.5;
    const deltaPenalty = Math.abs(absD - 0.52) * 55;
    const spreadPenalty = spread !== null && spread !== undefined ? spread * 12 : 8;
    const liqBonus = Math.min(25, Math.log10(1 + oi + vol) * 3.5);
    const s = 100 - deltaPenalty - spreadPenalty + liqBonus;
    if (s > bestScore) {
      bestScore = s;
      best = row;
    }
  }
  return best;
}

function evaluateDirectionGeekScore(
  direction: "CE" | "PE",
  input: GeekScoreEngineInput,
  ind: ComputedIndicators,
  regime: GeekMarketRegime,
  weights: GeekScoreWeights,
  dataTs: string,
): DirectionGeekScoreSummary {
  const isCe = direction === "CE";
  const px = ind.close ?? input.spotPrice;
  const targetRow = selectTargetStrikeForDirection(direction, input.strikes, input.spotPrice);
  const missingInputs: string[] = [];

  // ── COMPONENT A: Market Trend & Direction (20%) ───────────────────────────
  let trendComp: GeekComponentDetail;
  if (!ind.available || ind.ema9 === null || ind.ema20 === null || ind.rsi14 === null) {
    missingInputs.push("completed_candles_trend");
    trendComp = {
      component_id: "market_trend",
      label: "Market Trend & Direction",
      weight: weights.market_trend,
      raw_score: null,
      weighted_contribution: 0,
      available: false,
      methodology: "EMA(9/20/50/200) + VWAP + RSI(14) + MACD + ADX(14) + HH/HL structure",
      inputs: { completedBarsCount: ind.completedBarsCount },
      supporting_evidence: [],
      opposing_evidence: ["Insufficient completed candles (<21) for trend indicators"],
      data_timestamp: dataTs,
    };
  } else {
    let score = 50;
    const sup: string[] = [];
    const opp: string[] = [];

    // 1. VWAP alignment (max +-12)
    if (ind.vwapVal !== null) {
      const favorable = isCe ? px > ind.vwapVal : px < ind.vwapVal;
      if (favorable) {
        score += 12;
        sup.push(
          `Price ${px.toFixed(1)} is ${isCe ? "above" : "below"} VWAP (${ind.vwapVal.toFixed(1)})`,
        );
      } else {
        score -= 12;
        opp.push(
          `Price ${px.toFixed(1)} trades ${isCe ? "below" : "above"} VWAP (${ind.vwapVal.toFixed(1)})`,
        );
      }
    }

    // 2. EMA multi-period alignment (dampened against MACD overlap; max +-14)
    const emaStackFav = isCe ? ind.ema9 > ind.ema20 : ind.ema9 < ind.ema20;
    const ema50Fav =
      ind.ema50 !== null ? (isCe ? ind.ema20 > ind.ema50 : ind.ema20 < ind.ema50) : null;
    const ema200Fav = ind.ema200 !== null ? (isCe ? px > ind.ema200 : px < ind.ema200) : null;

    if (emaStackFav && (ema50Fav ?? true)) {
      score += 14;
      sup.push(
        `EMA9 (${ind.ema9.toFixed(1)}) & EMA20 (${ind.ema20.toFixed(1)}) aligned ${isCe ? "bullish" : "bearish"}`,
      );
    } else if (!emaStackFav && ema50Fav === false) {
      score -= 14;
      opp.push(`EMA9/20/50 hierarchy opposes ${direction} bias`);
    } else {
      score -= 3;
      opp.push("Short- and medium-term EMAs show mixed alignment");
    }
    if (ema200Fav === true) {
      score += 5;
      sup.push(
        `Macro filter: price ${isCe ? "above" : "below"} EMA200 (${ind.ema200!.toFixed(1)})`,
      );
    } else if (ema200Fav === false) {
      score -= 5;
      opp.push(`Trading counter to EMA200 (${ind.ema200!.toFixed(1)})`);
    }

    // 3. RSI & MACD regime-aware momentum (do NOT over-reward correlated extremes; max +-12)
    const rsiFav = isCe ? ind.rsi14 >= 54 && ind.rsi14 <= 72 : ind.rsi14 <= 46 && ind.rsi14 >= 28;
    const rsiExtremeExhaustion = isCe ? ind.rsi14 > 78 : ind.rsi14 < 22;
    const macdFav = ind.macdHist !== null && (isCe ? ind.macdHist > 0 : ind.macdHist < 0);

    if (rsiFav && macdFav) {
      score += 12;
      sup.push(
        `RSI(14)=${ind.rsi14.toFixed(1)} & MACD hist (${ind.macdHist?.toFixed(2)}) confirm momentum`,
      );
    } else if (rsiExtremeExhaustion) {
      score -= 6;
      opp.push(`RSI(14)=${ind.rsi14.toFixed(1)} is extended (exhaustion risk)`);
    } else if (!rsiFav && !macdFav) {
      score -= 11;
      opp.push(
        `Momentum opposing: RSI=${ind.rsi14.toFixed(1)}, MACD=${ind.macdHist?.toFixed(2) ?? "—"}`,
      );
    } else {
      opp.push("Momentum indicators partially split between RSI and MACD");
    }

    // 4. Price Structure HH/HL or LH/LL + ADX trend strength (max +-12)
    const structFav = isCe ? ind.hhHlStructure : ind.lhLlStructure;
    const structOpp = isCe ? ind.lhLlStructure : ind.hhHlStructure;
    if (structFav) {
      score += 8;
      sup.push(
        isCe
          ? "Higher-High / Higher-Low swing structure intact"
          : "Lower-High / Lower-Low swing structure intact",
      );
    } else if (structOpp) {
      score -= 9;
      opp.push(
        isCe
          ? "Lower-High / Lower-Low downtrend opposing Calls"
          : "Higher-High / Higher-Low uptrend opposing Puts",
      );
    }
    if (ind.adx14 !== null) {
      if (ind.adx14 >= 22 && structFav) {
        score += 6;
        sup.push(`Strong directional ADX(14)=${ind.adx14.toFixed(1)}`);
      } else if (ind.adx14 < 15) {
        score = 50 + (score - 50) * 0.55; // Dampen trend edge in sideways chop
        opp.push(
          `Low ADX(14)=${ind.adx14.toFixed(1)} signals weak/sideways trend — trend score dampened`,
        );
      }
    }

    // Regime dampening for directional setups during choppy sideways regime
    const regimeAdj = regime === "SIDEWAYS_RANGE_BOUND" ? 0.85 : 1.0;
    const raw = +clamp(50 + (score - 50) * regimeAdj).toFixed(2);
    trendComp = {
      component_id: "market_trend",
      label: "Market Trend & Direction",
      weight: weights.market_trend,
      raw_score: raw,
      weighted_contribution: +(raw * weights.market_trend).toFixed(2),
      available: true,
      regime_adjusted: regimeAdj < 1.0,
      methodology:
        "EMA(9/20/50/200) + VWAP + RSI(14) + MACD + ADX(14) + HH/HL with sideways chop dampening",
      inputs: {
        spotPrice: px,
        vwap: ind.vwapVal,
        ema9: ind.ema9,
        ema20: ind.ema20,
        ema50: ind.ema50,
        ema200: ind.ema200,
        rsi14: ind.rsi14,
        macdHist: ind.macdHist,
        adx14: ind.adx14,
        atrPct: ind.atrPct !== null ? +ind.atrPct.toFixed(3) : null,
      },
      supporting_evidence: sup,
      opposing_evidence: opp,
      data_timestamp: dataTs,
    };
  }

  // ── COMPONENT B: Options Chain & OI Analysis (20%) ────────────────────────
  let oiComp: GeekComponentDetail;
  if (!input.strikes.length || input.pcrOi === null) {
    missingInputs.push("options_chain_oi");
    oiComp = {
      component_id: "options_chain",
      label: "Options Chain & OI Analysis",
      weight: weights.options_chain,
      raw_score: null,
      weighted_contribution: 0,
      available: false,
      methodology:
        "CE/PE OI + OI Change + Price confirmation (buildup taxonomy) + bounded PCR + S/R walls",
      inputs: {},
      supporting_evidence: [],
      opposing_evidence: ["Option chain OI snapshot unavailable"],
      data_timestamp: dataTs,
    };
  } else {
    const totalCeOi = input.strikes.reduce((s, r) => s + r.ceOi, 0);
    const totalPeOi = input.strikes.reduce((s, r) => s + r.peOi, 0);
    const totalCeOiChg = input.strikes.reduce((s, r) => s + r.ceOiChange, 0);
    const totalPeOiChg = input.strikes.reduce((s, r) => s + r.peOiChange, 0);
    const pcr = input.pcrOi;
    const atmBucket = input.strikes.filter(
      (r) => Math.abs(r.strike - input.spotPrice) / input.spotPrice <= 0.01,
    );
    const callShortCovCount = atmBucket.filter(
      (r) => r.ceBuildup === "SHORT_COVERING" || r.ceOiChange < 0,
    ).length;
    const putShortCovCount = atmBucket.filter(
      (r) => r.peBuildup === "SHORT_COVERING" || r.peOiChange < 0,
    ).length;
    const spotMoved = ind.momentumPct !== null && Math.abs(ind.momentumPct) >= 0.08;
    const oiChgAvailable = totalCeOiChg !== 0 || totalPeOiChg !== 0;

    let score = 50;
    const sup: string[] = [];
    const opp: string[] = [];

    if (!oiChgAvailable || !spotMoved) {
      opp.push(
        "OI change vs price confirmation inconclusive — interpreting static walls cautiously",
      );
    } else {
      const priceUp = (ind.momentumPct ?? 0) > 0;
      if (isCe) {
        if (totalPeOiChg > 0 && priceUp) {
          score += 14;
          sup.push(
            `Put writing / buildup (+${totalPeOiChg.toLocaleString("en-IN")} PE OI) confirmed by positive spot drift`,
          );
        }
        if (totalCeOiChg < 0 && priceUp) {
          score += 10;
          sup.push(
            `Call unwinding (${totalCeOiChg.toLocaleString("en-IN")} CE OI) squeezing upside`,
          );
        } else if (totalCeOiChg > totalPeOiChg * 1.4 && !priceUp) {
          score -= 14;
          opp.push("Fresh Call writing outpacing Put additions while spot lags");
        }
        if (callShortCovCount > 0) score += 4;
      } else {
        if (totalCeOiChg > 0 && !priceUp) {
          score += 14;
          sup.push(
            `Call writing / short buildup (+${totalCeOiChg.toLocaleString("en-IN")} CE OI) confirmed by weak price action`,
          );
        }
        if (totalPeOiChg < 0 && !priceUp) {
          score += 10;
          sup.push(
            `Put unwinding (${totalPeOiChg.toLocaleString("en-IN")} PE OI) weakening downside support`,
          );
        } else if (totalPeOiChg > totalCeOiChg * 1.4 && priceUp) {
          score -= 14;
          opp.push("Put additions outpacing Call writing during spot recovery");
        }
        if (putShortCovCount > 0) score += 4;
      }
    }

    // Bounded PCR effect (+-8 pts max so PCR alone NEVER drives high directional conviction)
    if (isCe) {
      if (pcr >= 1.15 && pcr <= 1.7) {
        score += 8;
        sup.push(`Supportive PCR (${pcr.toFixed(2)})`);
      } else if (pcr < 0.78) {
        score -= 7;
        opp.push(`Low PCR (${pcr.toFixed(2)}) shows heavy overhead Call OI`);
      }
    } else {
      if (pcr <= 0.85 && pcr >= 0.45) {
        score += 8;
        sup.push(`Bearish-leaning PCR (${pcr.toFixed(2)})`);
      } else if (pcr > 1.3) {
        score -= 7;
        opp.push(`High PCR (${pcr.toFixed(2)}) reflects put support below spot`);
      }
    }

    // Futures price confirmation & OI wall headroom (+-8)
    if (input.futuresChangePct !== null && input.futuresChangePct !== undefined) {
      if ((isCe && input.futuresChangePct > 0.1) || (!isCe && input.futuresChangePct < -0.1)) {
        score += 6;
        sup.push(
          `Futures momentum (${input.futuresChangePct >= 0 ? "+" : ""}${input.futuresChangePct.toFixed(2)}%) aligns with ${direction}`,
        );
      } else if (
        (isCe && input.futuresChangePct < -0.15) ||
        (!isCe && input.futuresChangePct > 0.15)
      ) {
        score -= 6;
        opp.push(
          `Futures move (${input.futuresChangePct.toFixed(2)}%) diverges against ${direction}`,
        );
      }
    }

    if (isCe && input.resistanceWallStrike && input.resistanceWallStrike > 0) {
      const distPct = ((input.resistanceWallStrike - input.spotPrice) / input.spotPrice) * 100;
      if (distPct <= 0.18 && distPct >= -0.2) {
        score -= 9;
        opp.push(
          `Spot pressing directly into Call OI Resistance Wall @ ${input.resistanceWallStrike}`,
        );
      } else if (distPct >= 0.5) {
        score += 6;
        sup.push(
          `${distPct.toFixed(2)}% headroom before Call OI wall @ ${input.resistanceWallStrike}`,
        );
      }
    } else if (!isCe && input.supportWallStrike && input.supportWallStrike > 0) {
      const distPct = ((input.spotPrice - input.supportWallStrike) / input.spotPrice) * 100;
      if (distPct <= 0.18 && distPct >= -0.2) {
        score -= 9;
        opp.push(`Spot resting right atop Put OI Support Wall @ ${input.supportWallStrike}`);
      } else if (distPct >= 0.5) {
        score += 6;
        sup.push(`${distPct.toFixed(2)}% room above Put OI wall @ ${input.supportWallStrike}`);
      }
    }

    const raw = +clamp(score).toFixed(2);
    oiComp = {
      component_id: "options_chain",
      label: "Options Chain & OI Analysis",
      weight: weights.options_chain,
      raw_score: raw,
      weighted_contribution: +(raw * weights.options_chain).toFixed(2),
      available: true,
      methodology: "Price-confirmed OI buildup/unwinding + bounded PCR/MaxPain + OI wall headroom",
      inputs: {
        totalCeOi,
        totalPeOi,
        totalCeOiChg,
        totalPeOiChg,
        pcrOi: +pcr.toFixed(2),
        pcrVolume: input.pcrVolume ?? null,
        maxPain: input.maxPainStrike,
        supportWall: input.supportWallStrike,
        resistanceWall: input.resistanceWallStrike,
        oiConfirmationReliable: oiChgAvailable && spotMoved,
      },
      supporting_evidence: sup,
      opposing_evidence: opp,
      data_timestamp: dataTs,
    };
  }

  // ── COMPONENT C: Greeks & Exposure Analysis (20%) ─────────────────────────
  const delta = targetRow ? (isCe ? targetRow.ceDelta : targetRow.peDelta) : null;
  const gamma = targetRow ? (isCe ? targetRow.ceGamma : targetRow.peGamma) : null;
  const theta = targetRow ? (isCe ? targetRow.ceTheta : targetRow.peTheta) : null;
  const vega = targetRow ? (isCe ? targetRow.ceVega : targetRow.peVega) : null;
  const optLtp = targetRow ? (isCe ? targetRow.ceLtp : targetRow.peLtp) : null;

  let greeksComp: GeekComponentDetail;
  if (!targetRow || delta === null || theta === null || !optLtp || optLtp <= 0) {
    missingInputs.push(`greeks_${direction.toLowerCase()}`);
    greeksComp = {
      component_id: "greeks_exposure",
      label: "Greeks & Exposure Analysis",
      weight: weights.greeks_exposure,
      raw_score: null,
      weighted_contribution: 0,
      available: false,
      methodology:
        "Black-76/BSM contract Delta, Gamma stability, Daily Theta burn vs ATR move, Vega & Assumed GEX/DEX",
      inputs: {},
      supporting_evidence: [],
      opposing_evidence: [`Validated Black-76/BSM Greeks unavailable for ${direction} contract`],
      data_timestamp: dataTs,
    };
  } else {
    let score = 55;
    const sup: string[] = [];
    const opp: string[] = [];
    const absDelta = Math.abs(delta);
    // Bound 0DTE instantaneous theta magnitude by the option premium itself
    const effectiveThetaAbs =
      input.daysToExpiry < 1 ? Math.min(Math.abs(theta), optLtp) : Math.abs(theta);
    const dailyThetaPct = (effectiveThetaAbs / optLtp) * 100;

    // Delta suitability (0.35 - 0.65 optimal directional sensitivity; too low OTM decays out)
    if (absDelta >= 0.4 && absDelta <= 0.65) {
      score += 14;
      sup.push(
        `${targetRow.strike} ${direction} Delta=${delta.toFixed(2)} sits in balanced directional band`,
      );
    } else if (absDelta >= 0.25 && absDelta < 0.4) {
      score += 4;
      opp.push(`Lower OTM Delta (${delta.toFixed(2)}) requires larger spot move to pay off`);
    } else {
      score -= 8;
      opp.push(`Extreme Delta (${delta.toFixed(2)}) lowers convexity or increases capital cost`);
    }

    // Theta decay burden vs remaining DTE & ATR move
    if (dailyThetaPct <= 2.2) {
      score += 12;
      sup.push(
        `Contained daily Theta burn (-₹${Math.abs(theta).toFixed(2)}/day = ${dailyThetaPct.toFixed(1)}% of LTP)`,
      );
    } else if (dailyThetaPct > 4.5 || input.daysToExpiry < 1.0) {
      score -= 16;
      opp.push(
        `Steep Theta decay (${dailyThetaPct.toFixed(1)}%/day, DTE ${input.daysToExpiry.toFixed(1)}d) demands fast move`,
      );
    } else {
      score -= 5;
      opp.push(`Moderate Theta burn (${dailyThetaPct.toFixed(1)}%/day)`);
    }

    // Expected ATR capture vs 1-day Theta cost
    if (ind.atr14 !== null && ind.atr14 > 0) {
      const expectedGainPerAtr = absDelta * ind.atr14;
      if (expectedGainPerAtr >= Math.abs(theta) * 1.8) {
        score += 8;
        sup.push(
          `ATR expected option move (₹${expectedGainPerAtr.toFixed(1)}) comfortably exceeds daily Theta (₹${Math.abs(theta).toFixed(1)})`,
        );
      } else {
        score -= 7;
        opp.push(
          `1-bar ATR move (₹${expectedGainPerAtr.toFixed(1)}) thin relative to daily Theta (₹${Math.abs(theta).toFixed(1)})`,
        );
      }
    }

    // Gamma stability & GEX proxy regime context
    if (gamma !== null && gamma > 0 && input.daysToExpiry <= 0.6) {
      score -= 6;
      opp.push("Near-expiry high Gamma pinning / whipsaw risk active");
    }
    if (input.totalNetDex !== null && input.totalNetDex !== undefined) {
      if ((isCe && input.totalNetDex > 0) || (!isCe && input.totalNetDex < 0)) {
        score += 5;
        sup.push(`Aggregate chain Net DEX aligns with ${direction} bias`);
      }
    }

    const raw = +clamp(score).toFixed(2);
    greeksComp = {
      component_id: "greeks_exposure",
      label: "Greeks & Exposure Analysis",
      weight: weights.greeks_exposure,
      raw_score: raw,
      weighted_contribution: +(raw * weights.greeks_exposure).toFixed(2),
      available: true,
      methodology:
        "Contract Delta band + Theta/LTP burn vs ATR capture + DTE/Gamma stability + Gross/Net Exposure",
      inputs: {
        strike: targetRow.strike,
        delta: +delta.toFixed(4),
        gamma: gamma !== null ? +gamma.toFixed(5) : null,
        thetaPerDay: +theta.toFixed(2),
        dailyThetaPct: +dailyThetaPct.toFixed(2),
        vega: vega !== null ? +vega.toFixed(2) : null,
        daysToExpiry: +input.daysToExpiry.toFixed(2),
        netGexProxy: input.netGexProxy ?? null,
        totalNetDex: input.totalNetDex ?? null,
        lotSizeNoDoubleCount: input.lotSize,
      },
      supporting_evidence: sup,
      opposing_evidence: opp,
      data_timestamp: dataTs,
    };
  }

  // ── COMPONENT D: Implied Volatility & Volatility Regime (15%) ─────────────
  const legIv = targetRow ? (isCe ? targetRow.ceIv : targetRow.peIv) : null;
  const effIv = legIv ?? input.atmIv;
  const ivReliable = targetRow
    ? isCe
      ? targetRow.ceIvReliable !== false
      : targetRow.peIvReliable !== false
    : false;

  let ivComp: GeekComponentDetail;
  if (effIv === null || !Number.isFinite(effIv) || effIv <= 0) {
    missingInputs.push(`implied_volatility_${direction.toLowerCase()}`);
    ivComp = {
      component_id: "implied_volatility",
      label: "Implied Volatility & Regime",
      weight: weights.implied_volatility,
      raw_score: null,
      weighted_contribution: 0,
      available: false,
      methodology: "ATM/Contract IV vs HV-20 spread + Put-Call IV Skew + IV Trend/Rank",
      inputs: {},
      supporting_evidence: [],
      opposing_evidence: ["Converged option Implied Volatility unavailable"],
      data_timestamp: dataTs,
    };
  } else {
    let score = 58;
    const sup: string[] = [];
    const opp: string[] = [];

    if (!ivReliable) {
      score -= 10;
      opp.push(`IV (${effIv.toFixed(1)}%) flagged as wider-spread / thinner quote`);
    }
    // Neither blindly reward low IV nor penalize medium IV; compare IV vs HV20 and event/crush risk
    if (input.hv20 !== null && input.hv20 !== undefined && input.hv20 > 0) {
      const spread = effIv - input.hv20;
      if (spread >= -1.5 && spread <= 3.0) {
        score += 12;
        sup.push(`IV (${effIv.toFixed(1)}%) fairly priced vs 20D HV (${input.hv20.toFixed(1)}%)`);
      } else if (spread > 6.0) {
        score -= 16;
        opp.push(
          `IV trades +${spread.toFixed(1)}pp rich over HV-20 (elevated IV-crush risk for buyers)`,
        );
      } else if (spread < -2.0 && regime !== "SIDEWAYS_RANGE_BOUND") {
        score += 10;
        sup.push(
          `IV (${effIv.toFixed(1)}%) discounts recent 20D realized vol (${input.hv20.toFixed(1)}%)`,
        );
      }
    } else if (effIv >= 10 && effIv <= 20) {
      score += 8;
      sup.push(`Normal IV pricing (${effIv.toFixed(1)}%; historical HV/IV Rank awaits history)`);
    } else if (effIv > 25) {
      score -= 14;
      opp.push(`Elevated IV (${effIv.toFixed(1)}%) makes naked option premiums expensive`);
    }

    // Skew alignment (steep put skew raises PE cost; favorable call skew lowers CE relative cost)
    if (input.ivSkew !== null && input.ivSkew !== undefined) {
      if (isCe && input.ivSkew >= 1.5 && input.ivSkew <= 5.0) {
        score += 6;
        sup.push(`Put wing skew (+${input.ivSkew.toFixed(1)}%) keeps OTM Calls reasonably priced`);
      } else if (!isCe && input.ivSkew > 4.5) {
        score -= 7;
        opp.push(`Elevated Put skew (+${input.ivSkew.toFixed(1)}%) adds relative cost to Puts`);
      }
    }

    if (input.ivTrend === "IV_CONTRACTION") {
      score -= 6;
      opp.push("Active IV contraction creates Vega headwind for long buyers");
    } else if (input.ivTrend === "IV_EXPANSION") {
      score += 5;
      sup.push("Expanding IV provides positive Vega tailwind for directional entries");
    }

    const raw = +clamp(score).toFixed(2);
    ivComp = {
      component_id: "implied_volatility",
      label: "Implied Volatility & Regime",
      weight: weights.implied_volatility,
      raw_score: raw,
      weighted_contribution: +(raw * weights.implied_volatility).toFixed(2),
      available: true,
      methodology:
        "IV vs HV20 pricing + Skew impact + IV Rank/Percentile (only when history exists) + Regime fit",
      inputs: {
        contractIvPct: +effIv.toFixed(2),
        atmIvPct: input.atmIv,
        hv20Pct: input.hv20 ?? null,
        ivSkewPct: input.ivSkew ?? null,
        ivRank: input.ivRank ?? null,
        ivPercentile: input.ivPercentile ?? null,
        ivTrend: input.ivTrend ?? null,
        ivReliable,
      },
      supporting_evidence: sup,
      opposing_evidence: opp,
      data_timestamp: dataTs,
    };
  }

  // ── COMPONENT E: Technical Confirmation (15% — 4 Explicit Checklist Checks) ─
  let techComp: GeekComponentDetail;
  let checklist: DirectionGeekScoreSummary["technical_checklist"];
  if (!ind.available || ind.close === null) {
    missingInputs.push(`technical_confirmation_${direction.toLowerCase()}`);
    checklist = {
      passed_count: 0,
      total_count: 4,
      checks: [
        {
          id: "completed_breakout",
          label: "Completed-candle breakout/breakdown",
          passed: false,
          note: "Insufficient completed candles",
        },
        {
          id: "momentum_agreement",
          label: "Momentum agrees with direction",
          passed: false,
          note: "Unavailable",
        },
        { id: "retest_hold", label: "Retest/VWAP level holds", passed: false, note: "Unavailable" },
        {
          id: "opposing_wall_clear",
          label: "No immediate opposing wall blocks move",
          passed: false,
          note: "Unavailable",
        },
      ],
    };
    techComp = {
      component_id: "technical_confirmation",
      label: "Technical Confirmation (4-Check)",
      weight: weights.technical_confirmation,
      raw_score: null,
      weighted_contribution: 0,
      available: false,
      methodology:
        "4 deterministic completed-candle checks (each 25 pts): Breakout/Breakdown, Momentum, Retest Hold, Wall Clearance",
      inputs: { completedBarsCount: ind.completedBarsCount },
      supporting_evidence: [],
      opposing_evidence: ["Completed candle bars (<21) unavailable for technical confirmation"],
      data_timestamp: dataTs,
    };
  } else {
    const closePx = ind.close;
    // 1. Completed-candle breakout (CE) / breakdown (PE)
    const breakoutOk = isCe
      ? Boolean(
          (ind.prev5High !== null && closePx >= ind.prev5High * 0.9995) ||
          (ind.prevBarHigh !== null &&
            closePx > ind.prevBarHigh &&
            ind.ema9 !== null &&
            closePx > ind.ema9),
        )
      : Boolean(
          (ind.prev5Low !== null && closePx <= ind.prev5Low * 1.0005) ||
          (ind.prevBarLow !== null &&
            closePx < ind.prevBarLow &&
            ind.ema9 !== null &&
            closePx < ind.ema9),
        );

    // 2. Momentum agrees (RSI + MACD + volume if available)
    const momOk = isCe
      ? (ind.rsi14 ?? 50) >= 53 && (ind.macdHist === null || ind.macdHist > 0)
      : (ind.rsi14 ?? 50) <= 47 && (ind.macdHist === null || ind.macdHist < 0);

    // 3. Retest / support hold above key dynamic level (VWAP or EMA20)
    const refSupport = ind.vwapVal ?? ind.ema20 ?? closePx;
    const retestHoldOk = isCe
      ? closePx >= refSupport * 0.999 && (ind.ema20 === null || closePx >= ind.ema20 * 0.9985)
      : closePx <= refSupport * 1.001 && (ind.ema20 === null || closePx <= ind.ema20 * 1.0015);

    // 4. Opposing S/R / OI Wall headroom
    const oppWall = isCe ? input.resistanceWallStrike : input.supportWallStrike;
    const wallDistPct =
      oppWall && oppWall > 0
        ? (isCe
            ? (oppWall - input.spotPrice) / input.spotPrice
            : (input.spotPrice - oppWall) / input.spotPrice) * 100
        : 1.0;
    const minRoomPct = Math.max(0.25, (ind.atrPct ?? 0.25) * 0.8);
    const wallClearOk = oppWall === null || wallDistPct >= minRoomPct;

    const checks = [
      {
        id: "completed_breakout",
        label: isCe ? "Completed-candle breakout" : "Completed-candle breakdown",
        passed: breakoutOk,
        note: breakoutOk
          ? `Closed ${isCe ? "above" : "below"} prior structure cleanly on completed bar`
          : `No confirmed ${isCe ? "upside breakout" : "downside breakdown"} close on completed bar`,
      },
      {
        id: "momentum_agreement",
        label: "Momentum agrees with direction",
        passed: momOk,
        note: momOk
          ? `RSI=${ind.rsi14?.toFixed(1)}, MACD hist=${ind.macdHist?.toFixed(2) ?? "—"}`
          : `RSI=${ind.rsi14?.toFixed(1)} / MACD hist=${ind.macdHist?.toFixed(2) ?? "—"} lacks confirmation`,
      },
      {
        id: "retest_hold",
        label: isCe ? "VWAP/EMA20 support holds" : "VWAP/EMA20 resistance caps",
        passed: retestHoldOk,
        note: `Spot ${closePx.toFixed(1)} vs ref ${refSupport.toFixed(1)}`,
      },
      {
        id: "opposing_wall_clear",
        label: "Opposing wall clearance",
        passed: wallClearOk,
        note: wallClearOk
          ? `${wallDistPct.toFixed(2)}% headroom clear`
          : `Opposing ${isCe ? "Call" : "Put"} wall @ ${oppWall} only ${wallDistPct.toFixed(2)}% away`,
      },
    ];
    checklist = {
      passed_count: checks.filter((c) => c.passed).length,
      total_count: 4,
      checks,
    };
    const raw = +(checklist.passed_count * 25).toFixed(2);
    techComp = {
      component_id: "technical_confirmation",
      label: "Technical Confirmation (4-Check)",
      weight: weights.technical_confirmation,
      raw_score: raw,
      weighted_contribution: +(raw * weights.technical_confirmation).toFixed(2),
      available: true,
      methodology: `4-check completed-candle checklist (${checklist.passed_count}/4 valid = ${raw}/100 checklist score; NOT a probability of profit)`,
      inputs: {
        passedChecks: checklist.passed_count,
        totalChecks: 4,
        checklistNote: `${checklist.passed_count}/4 checks valid`,
        volRatio: ind.volRatio !== null ? +ind.volRatio.toFixed(2) : null,
      },
      supporting_evidence: checks.filter((c) => c.passed).map((c) => `${c.label}: ${c.note}`),
      opposing_evidence: checks.filter((c) => !c.passed).map((c) => `${c.label}: ${c.note}`),
      data_timestamp: dataTs,
    };
  }

  // ── COMPONENT F: Liquidity & Execution Quality (10%) ──────────────────────
  const targetOi = targetRow ? (isCe ? targetRow.ceOi : targetRow.peOi) : 0;
  const targetVol = targetRow ? (isCe ? targetRow.ceVolume : targetRow.peVolume) : 0;
  const bidPx = targetRow ? (isCe ? targetRow.ceBid : targetRow.peBid) : null;
  const askPx = targetRow ? (isCe ? targetRow.ceAsk : targetRow.peAsk) : null;
  const hasTwoSided = bidPx != null && askPx != null && bidPx > 0 && askPx >= bidPx;
  const rawSpreadPct = targetRow ? (isCe ? targetRow.ceSpreadPct : targetRow.peSpreadPct) : null;
  const spreadPct =
    rawSpreadPct !== null && rawSpreadPct !== undefined
      ? rawSpreadPct
      : hasTwoSided
        ? +(((askPx! - bidPx!) / ((askPx! + bidPx!) / 2)) * 100).toFixed(2)
        : null;

  let liqComp: GeekComponentDetail;
  if (!targetRow || !optLtp || optLtp <= 0) {
    missingInputs.push(`liquidity_${direction.toLowerCase()}`);
    liqComp = {
      component_id: "liquidity_execution",
      label: "Liquidity & Execution Quality",
      weight: weights.liquidity_execution,
      raw_score: null,
      weighted_contribution: 0,
      available: false,
      methodology: "Bid-Ask Spread % + Two-Sided Depth + OI/Volume + Quote Freshness",
      inputs: {},
      supporting_evidence: [],
      opposing_evidence: ["Target contract quote unavailable for execution audit"],
      data_timestamp: dataTs,
    };
  } else {
    let score = 60;
    const sup: string[] = [];
    const opp: string[] = [];

    if (spreadPct !== null && spreadPct !== undefined) {
      if (spreadPct <= 0.6) {
        score += 22;
        sup.push(`Tight bid-ask spread (${spreadPct.toFixed(2)}%)`);
      } else if (spreadPct <= 1.5) {
        score += 10;
        sup.push(`Tradable spread (${spreadPct.toFixed(2)}%)`);
      } else {
        score -= Math.min(35, Math.round(spreadPct * 8));
        opp.push(`Wide bid-ask spread (${spreadPct.toFixed(2)}%) raises slippage risk`);
      }
    } else if (!hasTwoSided) {
      score -= 12;
      opp.push("Two-sided bid/ask quote missing — cannot verify live slippage cleanly");
    }

    if (targetVol >= 50000 && targetOi >= 100000) {
      score += 18;
      sup.push(
        `Deep liquidity (OI ${targetOi.toLocaleString("en-IN")}, Vol ${targetVol.toLocaleString("en-IN")})`,
      );
    } else if (targetVol < 500 || targetOi < 2000) {
      score -= 22;
      opp.push(`Thin volume/OI (OI ${targetOi}, Vol ${targetVol}) risks poor fills`);
    } else {
      score += 6;
      sup.push(
        `Moderate activity (OI ${targetOi.toLocaleString("en-IN")}, Vol ${targetVol.toLocaleString("en-IN")})`,
      );
    }

    if (input.isStale) {
      score -= 25;
      opp.push("Stale market data penalizes execution readiness");
    }

    const raw = +clamp(score).toFixed(2);
    liqComp = {
      component_id: "liquidity_execution",
      label: "Liquidity & Execution Quality",
      weight: weights.liquidity_execution,
      raw_score: raw,
      weighted_contribution: +(raw * weights.liquidity_execution).toFixed(2),
      available: true,
      methodology: "Spread %, two-sided depth, Volume & OI minimum thresholds, and quote freshness",
      inputs: {
        strike: targetRow.strike,
        ltp: optLtp,
        bid: bidPx ?? null,
        ask: askPx ?? null,
        spreadPct: spreadPct ?? null,
        volume: targetVol,
        oi: targetOi,
        isStale: Boolean(input.isStale),
      },
      supporting_evidence: sup,
      opposing_evidence: opp,
      data_timestamp: dataTs,
    };
  }

  // ── Aggregate Components & Independent Risk Gates ─────────────────────────
  const comps: Record<GeekScoreComponentId, GeekComponentDetail> = {
    market_trend: trendComp,
    options_chain: oiComp,
    greeks_exposure: greeksComp,
    implied_volatility: ivComp,
    technical_confirmation: techComp,
    liquidity_execution: liqComp,
  };

  const allComps = Object.values(comps);
  const availWeight = allComps.filter((c) => c.available).reduce((s, c) => s + c.weight, 0);
  const coveragePct = +(availWeight * 100).toFixed(1);
  // Strict: never divide by availWeight to inflate incomplete scores! Sum weighted contributions only.
  const rawComposite =
    availWeight >= 0.45
      ? +allComps.reduce((s, c) => s + c.weighted_contribution, 0).toFixed(2)
      : null;

  // Risk gates (strict separation from score)
  const riskGates: GeekRiskGateResult[] = [];
  if (!input.spotPrice || input.spotPrice <= 0) {
    riskGates.push({
      gate_id: "valid_spot",
      name: "Underlying Spot Validated",
      severity: "HARD_REJECT",
      passed: false,
      reason: "Missing or non-positive underlying spot price.",
      observed: String(input.spotPrice),
    });
  }
  if (input.isStale) {
    riskGates.push({
      gate_id: "freshness",
      name: "Market Data Freshness",
      severity: "HARD_REJECT",
      passed: false,
      reason: "Market data flagged as stale — cannot treat score as live actionable signal.",
      observed: "STALE",
    });
  }
  if (availWeight < 0.65) {
    riskGates.push({
      gate_id: "coverage",
      name: "Factor Data Coverage",
      severity: "HARD_REJECT",
      passed: false,
      reason: `Insufficient component coverage (${coveragePct}% < 65% required).`,
      observed: `${coveragePct}%`,
    });
  }
  if (input.daysToExpiry <= 0) {
    riskGates.push({
      gate_id: "expiry_valid",
      name: "Contract Expiry Validity",
      severity: "HARD_REJECT",
      passed: false,
      reason: "Contract expired or zero remaining time to expiry.",
      observed: `${input.daysToExpiry}d`,
    });
  }
  if (spreadPct !== null && spreadPct !== undefined && spreadPct > 3.5) {
    riskGates.push({
      gate_id: "spread_cap",
      name: "Liquidity Spread Limit",
      severity: "HARD_REJECT",
      passed: false,
      reason: `Bid-ask spread (${spreadPct.toFixed(2)}%) exceeds 3.5% hard execution limit.`,
      observed: `${spreadPct.toFixed(2)}%`,
    });
  }
  if (effIv !== null && effIv > 28) {
    riskGates.push({
      gate_id: "extreme_iv",
      name: "Extreme IV Caution",
      severity: "WARNING",
      passed: false,
      reason: `Elevated option IV (${effIv.toFixed(1)}%) carries sharp crush risk.`,
      observed: `${effIv.toFixed(1)}%`,
    });
  }
  if (theta !== null && optLtp && optLtp > 0) {
    const gatedThetaAbs =
      input.daysToExpiry < 1 ? Math.min(Math.abs(theta), optLtp) : Math.abs(theta);
    const thetaBurnPct = (gatedThetaAbs / optLtp) * 100;
    if (thetaBurnPct > 4.5) {
      riskGates.push({
        gate_id: "theta_burn",
        name: "Accelerated Theta Burn",
        severity: "WARNING",
        passed: false,
        reason: `Daily Theta decay exceeds 4.5% of premium (${thetaBurnPct.toFixed(1)}%).`,
        observed: `${thetaBurnPct.toFixed(1)}%/day`,
      });
    }
  }

  const hardRejects = riskGates.filter((g) => g.severity === "HARD_REJECT").map((g) => g.reason);
  const warnings = riskGates.filter((g) => g.severity === "WARNING").map((g) => g.reason);
  const compat = getRegimeCompatibility(direction, regime);

  let eligibility: GeekEligibilityStatus = "ELIGIBLE";
  if (rawComposite === null || availWeight < 0.65) {
    eligibility = "NOT_ASSESSED_INSUFFICIENT_DATA";
  } else if (hardRejects.length > 0) {
    eligibility = "BLOCKED_HIGH_RISK";
  } else if (rawComposite < 60) {
    eligibility = "NO_TRADE_LOW_CONVICTION";
  } else if (warnings.length > 0) {
    eligibility = "CAUTION_WARNINGS_ACTIVE";
  }

  const finalScore = eligibility === "NOT_ASSESSED_INSUFFICIENT_DATA" ? null : rawComposite;

  const supAll = allComps.flatMap((c) => c.supporting_evidence).slice(0, 6);
  const oppAll = allComps.flatMap((c) => c.opposing_evidence).slice(0, 6);

  return {
    option_type: direction,
    raw_score: rawComposite,
    final_score: finalScore,
    classification: classifyGeekScore(finalScore),
    regime_compatibility: compat,
    selected_strike: targetRow?.strike ?? null,
    selected_ltp: optLtp ?? null,
    available_coverage_pct: coveragePct,
    eligibility_status: eligibility,
    components: comps,
    supporting_factors: supAll,
    opposing_factors: oppAll,
    risk_warnings: warnings,
    hard_rejections: hardRejects,
    risk_gates: riskGates,
    technical_checklist: checklist,
  };
}

/**
 * Compute full dual-direction CE & PE Geek Scores + Regime + Risk Gates + AI Explanation.
 */
export function computeGeekScoreAnalysis(input: GeekScoreEngineInput): GeekScorePayload {
  const calcTs = input.calculationTimestamp ?? new Date().toISOString();
  const dataTs = input.dataTimestamp ?? calcTs;
  const weights = normalizeGeekWeights(input.weights);
  const indicators = extractIndicatorsFromCompletedBars(
    input.bars,
    input.latestBarCompleted ?? true,
  );
  const { regime, evidence: regimeEvidence } = classifyGeekMarketRegime(input, indicators);

  const ce = evaluateDirectionGeekScore("CE", input, indicators, regime, weights, dataTs);
  const pe = evaluateDirectionGeekScore("PE", input, indicators, regime, weights, dataTs);

  const ceBlocked = ce.eligibility_status === "BLOCKED_HIGH_RISK";
  const peBlocked = pe.eligibility_status === "BLOCKED_HIGH_RISK";
  const ceScore = ce.final_score;
  const peScore = pe.final_score;

  let comparison: GeekComparisonOutcome;
  let preferred: "CE" | "PE" | "NONE" = "NONE";
  let overallElig: GeekEligibilityStatus = "ELIGIBLE";

  if (ceScore === null && peScore === null) {
    comparison = "NOT_ASSESSED_INSUFFICIENT_DATA";
    overallElig = "NOT_ASSESSED_INSUFFICIENT_DATA";
  } else if (ceBlocked && peBlocked) {
    comparison = "NO_TRADE_DUE_TO_RISK";
    overallElig = "BLOCKED_HIGH_RISK";
  } else if (ceScore !== null && peScore !== null) {
    if (ceScore >= 60 && peScore >= 60 && Math.abs(ceScore - peScore) < 8) {
      comparison = "BOTH_DIRECTIONS_CONFLICTING";
      overallElig = "NO_TRADE_LOW_CONVICTION";
    } else if (ceScore < 60 && peScore < 60) {
      comparison = "BOTH_DIRECTIONS_WEAK";
      overallElig = "NO_TRADE_LOW_CONVICTION";
    } else if (ceScore >= peScore && !ceBlocked) {
      comparison = "CE_OPPORTUNITY_STRONGER";
      preferred = "CE";
      overallElig = ce.eligibility_status;
    } else if (!peBlocked) {
      comparison = "PE_OPPORTUNITY_STRONGER";
      preferred = "PE";
      overallElig = pe.eligibility_status;
    } else {
      comparison = "NO_TRADE_DUE_TO_RISK";
      overallElig = "BLOCKED_HIGH_RISK";
    }
  } else if (ceScore !== null && ceScore >= 60 && !ceBlocked) {
    comparison = "CE_OPPORTUNITY_STRONGER";
    preferred = "CE";
    overallElig = ce.eligibility_status;
  } else if (peScore !== null && peScore >= 60 && !peBlocked) {
    comparison = "PE_OPPORTUNITY_STRONGER";
    preferred = "PE";
    overallElig = pe.eligibility_status;
  } else {
    comparison = "BOTH_DIRECTIONS_WEAK";
    overallElig = "NO_TRADE_LOW_CONVICTION";
  }

  const bestScore =
    preferred === "CE"
      ? ceScore
      : preferred === "PE"
        ? peScore
        : Math.max(ceScore ?? -1, peScore ?? -1) >= 0
          ? Math.max(ceScore ?? 0, peScore ?? 0)
          : null;

  const missingSet = new Set<string>([
    ...Object.values(ce.components)
      .filter((c) => !c.available)
      .map((c) => c.component_id),
    ...Object.values(pe.components)
      .filter((c) => !c.available)
      .map((c) => c.component_id),
  ]);

  const dataStatus = input.isStale
    ? "STALE"
    : ceScore === null && peScore === null
      ? "INSUFFICIENT_DATA"
      : missingSet.size > 0
        ? "PARTIAL_INPUTS"
        : "LIVE_VERIFIED";

  const activeDir = preferred === "PE" ? pe : ce;
  const whyCe =
    ceScore !== null
      ? `CE Geek Score ${ceScore.toFixed(1)}/100 (${ce.classification}; regime ${ce.regime_compatibility}): ${ce.supporting_factors[0] ?? "balanced baseline"}.`
      : `CE Not Assessed (${ce.available_coverage_pct}% coverage).`;
  const whyPe =
    peScore !== null
      ? `PE Geek Score ${peScore.toFixed(1)}/100 (${pe.classification}; regime ${pe.regime_compatibility}): ${pe.supporting_factors[0] ?? "balanced baseline"}.`
      : `PE Not Assessed (${pe.available_coverage_pct}% coverage).`;

  return {
    instrument: input.instrument,
    expiry: input.expiry,
    calculation_timestamp: calcTs,
    data_timestamp: dataTs,
    CE_score: ceScore,
    PE_score: peScore,
    CE_classification: ce.classification,
    PE_classification: pe.classification,
    overall_classification: classifyGeekScore(bestScore),
    market_regime: regime,
    regime_evidence: regimeEvidence,
    CE_regime_compatibility: ce.regime_compatibility,
    PE_regime_compatibility: pe.regime_compatibility,
    comparison_outcome: comparison,
    preferred_direction: preferred,
    component_scores: {
      CE: {
        market_trend: ce.components.market_trend.raw_score,
        options_chain: ce.components.options_chain.raw_score,
        greeks_exposure: ce.components.greeks_exposure.raw_score,
        implied_volatility: ce.components.implied_volatility.raw_score,
        technical_confirmation: ce.components.technical_confirmation.raw_score,
        liquidity_execution: ce.components.liquidity_execution.raw_score,
      },
      PE: {
        market_trend: pe.components.market_trend.raw_score,
        options_chain: pe.components.options_chain.raw_score,
        greeks_exposure: pe.components.greeks_exposure.raw_score,
        implied_volatility: pe.components.implied_volatility.raw_score,
        technical_confirmation: pe.components.technical_confirmation.raw_score,
        liquidity_execution: pe.components.liquidity_execution.raw_score,
      },
    },
    component_weights: weights,
    component_contributions: {
      CE: {
        market_trend: ce.components.market_trend.weighted_contribution,
        options_chain: ce.components.options_chain.weighted_contribution,
        greeks_exposure: ce.components.greeks_exposure.weighted_contribution,
        implied_volatility: ce.components.implied_volatility.weighted_contribution,
        technical_confirmation: ce.components.technical_confirmation.weighted_contribution,
        liquidity_execution: ce.components.liquidity_execution.weighted_contribution,
      },
      PE: {
        market_trend: pe.components.market_trend.weighted_contribution,
        options_chain: pe.components.options_chain.weighted_contribution,
        greeks_exposure: pe.components.greeks_exposure.weighted_contribution,
        implied_volatility: pe.components.implied_volatility.weighted_contribution,
        technical_confirmation: pe.components.technical_confirmation.weighted_contribution,
        liquidity_execution: pe.components.liquidity_execution.weighted_contribution,
      },
    },
    supporting_factors: activeDir.supporting_factors,
    opposing_factors: activeDir.opposing_factors,
    risk_warnings: [
      ...new Set([
        ...ce.risk_warnings,
        ...pe.risk_warnings,
        ...ce.hard_rejections,
        ...pe.hard_rejections,
      ]),
    ],
    data_quality: {
      status: dataStatus,
      is_stale: Boolean(input.isStale),
      ce_coverage_pct: ce.available_coverage_pct,
      pe_coverage_pct: pe.available_coverage_pct,
      missing_inputs: [...missingSet],
      explanation:
        dataStatus === "LIVE_VERIFIED"
          ? "All 6 quantitative scoring components verified against live market inputs."
          : `Data quality ${dataStatus}; unavailable/stale components excluded cleanly without substitution.`,
    },
    score_version: GEEK_SCORE_VERSION,
    eligibility_status: overallElig,
    disclaimer:
      "Geek Score (0–100) measures deterministic multi-factor analytical alignment only; it is NOT a probability of profit and does NOT replace independent risk sizing.",
    directions: { CE: ce, PE: pe },
    ai_explanation: {
      summary:
        comparison === "CE_OPPORTUNITY_STRONGER"
          ? `${input.instrument} Call (CE) setup scores ${ceScore?.toFixed(1)}/100 (${ce.classification}) vs Put ${peScore?.toFixed(1) ?? "—"} in ${regime} regime.`
          : comparison === "PE_OPPORTUNITY_STRONGER"
            ? `${input.instrument} Put (PE) setup scores ${peScore?.toFixed(1)}/100 (${pe.classification}) vs Call ${ceScore?.toFixed(1) ?? "—"} in ${regime} regime.`
            : `${input.instrument} (${regime}): ${comparison.replace(/_/g, " ")} — standing aside (${ceScore?.toFixed(1) ?? "—"} CE / ${peScore?.toFixed(1) ?? "—"} PE).`,
      why_ce: whyCe,
      why_pe: whyPe,
      ce_supporting: ce.supporting_factors,
      pe_supporting: pe.supporting_factors,
      opposing_factors: activeDir.opposing_factors,
      invalidation_conditions: [
        ...(indicators.vwapVal
          ? [`Close through VWAP (₹${indicators.vwapVal.toFixed(1)}) invalidates intraday bias.`]
          : []),
        ...(indicators.ema20
          ? [`Sustained break across EMA20 (₹${indicators.ema20.toFixed(1)}) weakens structure.`]
          : []),
        ...(activeDir.risk_warnings.length > 0 ? activeDir.risk_warnings : []),
      ],
      strategy_suitability:
        preferred === "NONE"
          ? "NO TRADE — wait for directional regime & completed-candle confirmation."
          : activeDir.regime_compatibility === "OPTIMAL"
            ? `Directional ${preferred} buying aligned with ${regime} regime; monitor Theta (${activeDir.components.greeks_exposure.inputs.dailyThetaPct ?? "—"}%/day) and spread.`
            : `Selective ${preferred} approach only with defined stops; ${regime} regime warrants reduced sizing or defined-risk spreads.`,
      disclaimer:
        "Deterministic quantitative interpretation over calculated Greeks/OI/technical metrics; no profit guaranteed.",
    },
  };
}
