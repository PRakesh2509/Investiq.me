/**
 * InvestIQ Pre-Market Intelligence & Opening Strategy Engine (`premarket-engine.ts`)
 *
 * Pure, deterministic, zero-I/O analytical engine handling:
 * 1. NSE IST schedule tracking (09:00-09:15 Pre-Market, 09:15-09:45 Opening Observation,
 *    post-09:45 Opportunity Activation, holidays/weekends/special sessions).
 * 2. Configurable Pre-Market Sentiment Scoring (-100 to +100) across:
 *    - Gift Nifty & Asian Markets (35%)
 *    - US Markets (20%)
 *    - India VIX & Volatility Adjustment (15%, strictly non-directional risk/confidence damper)
 *    - NSE Advances & Declines (30%, zero-safe A/D ratio)
 * 3. Opening Confirmation Monitor (09:15-09:45 IST) & contradiction detection vs pre-market bias.
 * 4. Post-09:45 Opportunity Gate (BUY CALL Candidate / BUY PUT Candidate / WATCHLIST / HOLD / NO TRADE).
 * 5. Honest historical evaluation & calibration breakdown (never fabricates history).
 */

export const PREMARKET_MODEL_VERSION = "PREMARKET_SCORER_v1.0";

export type FeedFreshnessStatus = "LIVE" | "DELAYED" | "LAST_CLOSE" | "STALE" | "UNAVAILABLE";
export type FeedStatus = "OK" | "UNAVAILABLE" | "STALE" | "ERROR";

export type PremarketPhase =
  | "WEEKEND"
  | "HOLIDAY"
  | "PRE_DAWN"
  | "PRE_MARKET_COLLECTION"
  | "OPENING_OBSERVATION"
  | "POST_OBSERVATION_ACTIVE"
  | "POST_MARKET";

export type PremarketSentimentClassification =
  | "Strong Positive"
  | "Positive"
  | "Neutral / Mixed"
  | "Negative"
  | "Strong Negative"
  | "Insufficient Data";

export type VolatilityRegime = "LOW" | "ELEVATED" | "HIGH" | "UNAVAILABLE";

export interface PremarketConfig {
  version: string;
  weights: {
    giftNiftyAsia: number;
    usMarkets: number;
    indiaVix: number;
    nseBreadth: number;
  };
  vixThresholds: {
    lowUpper: number;
    elevatedUpper: number;
  };
  sentimentBrackets: {
    strongPositiveMin: number;
    positiveMin: number;
    negativeMax: number;
    strongNegativeMax: number;
  };
  staleThresholdMinutes: {
    intradayIndex: number;
    globalCloseHours: number;
  };
  minOpportunityConfidence: number;
}

export const DEFAULT_PREMARKET_CONFIG: PremarketConfig = {
  version: PREMARKET_MODEL_VERSION,
  weights: {
    giftNiftyAsia: 0.35,
    usMarkets: 0.2,
    indiaVix: 0.15,
    nseBreadth: 0.3,
  },
  vixThresholds: {
    lowUpper: 15,
    elevatedUpper: 20,
  },
  sentimentBrackets: {
    strongPositiveMin: 60,
    positiveMin: 25,
    negativeMax: -25,
    strongNegativeMax: -60,
  },
  staleThresholdMinutes: {
    intradayIndex: 20,
    globalCloseHours: 72,
  },
  minOpportunityConfidence: 58,
};

export interface IndexQuotePoint {
  id: string;
  name: string;
  symbol: string;
  region: "GIFT_NIFTY" | "ASIA" | "US" | "INDIA" | "VOLATILITY";
  price: number | null;
  prevClose: number | null;
  changeAbs: number | null;
  changePct: number | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  volume?: number | null;
  source: string;
  sourceDetail?: string;
  timestampIso: string | null;
  freshnessStatus: FeedFreshnessStatus;
  status: FeedStatus;
  note?: string;
}

export type BreadthSessionType =
  | "PRE_OPEN"
  | "OPENING_SESSION"
  | "LIVE_SESSION"
  | "POST_MARKET"
  | "UNAVAILABLE";

export interface NseBreadthSnapshot {
  advances: number | null;
  declines: number | null;
  unchanged: number | null;
  totalStocks: number | null;
  advanceDeclineRatio: number | null;
  advanceDeclineRatioDisplay: string;
  sessionType: BreadthSessionType;
  universeLabel: string;
  source: string;
  timestampIso: string | null;
  freshnessStatus: FeedFreshnessStatus;
  status: FeedStatus;
  note?: string;
}

export interface OvernightGlobalEvent {
  headline: string;
  category: string;
  source: string;
  timestampIso: string;
  exposure: "LOW" | "MEDIUM" | "HIGH";
}

export interface PremarketScheduleState {
  istDateStr: string;
  istTimeStr: string;
  minutesSinceMidnightIst: number;
  isTradingDay: boolean;
  isHoliday: boolean;
  holidayName: string | null;
  isSpecialSession: boolean;
  specialSessionName: string | null;
  phase: PremarketPhase;
  phaseLabel: string;
  phaseDescription: string;
  isPreMarketCollectionWindow: boolean;
  isOpeningObservationWindow: boolean;
  isPostObservationActive: boolean;
  canEvaluateOpportunities: boolean;
  nextMilestoneIst: string;
}

export interface PremarketComponentBreakdown {
  id: "giftNiftyAsia" | "usMarkets" | "indiaVixVolatility" | "nseBreadth";
  label: string;
  weight: number;
  rawScore: number | null; // -100..+100 for directional, null when unavailable or non-directional
  weightedContribution: number;
  available: boolean;
  source: string;
  timestampIso: string | null;
  freshnessStatus: FeedFreshnessStatus;
  summary: string;
}

export interface PremarketSentimentResult {
  version: string;
  score: number | null; // -100..+100
  classification: PremarketSentimentClassification;
  expectedDirection:
    | "GAP_UP_BIAS"
    | "MILD_POSITIVE"
    | "RANGE_BOUND_NEUTRAL"
    | "MILD_NEGATIVE"
    | "GAP_DOWN_BIAS"
    | "INSUFFICIENT_DATA";
  confidence: number; // 0..100 (evidence/agreement rating, NOT probability)
  dataCoveragePct: number;
  volatilityRegime: VolatilityRegime;
  volatilityLabel: string;
  volatilityDampener: number;
  indiaVixValue: number | null;
  indiaVixChangePct: number | null;
  components: PremarketComponentBreakdown[];
  supportingReasons: string[];
  conflictingSignals: string[];
  missingInputs: string[];
  disclaimer: string;
  computedAtIso: string;
}

export interface OpeningObservationInput {
  schedule: PremarketScheduleState;
  premarketSentiment: PremarketSentimentResult;
  nifty: IndexQuotePoint | null;
  bankNifty: IndexQuotePoint | null;
  openingRange?: {
    high: number | null;
    low: number | null;
    vwap: number | null;
    volumeRatio: number | null;
    barsCount: number;
    lastBarIso: string | null;
    source: string;
  } | null;
  breadth: NseBreadthSnapshot | null;
  pcr: number | null;
  futuresBasisPct: number | null;
  sectors?: Array<{ name: string; avgChangePct: number }>;
}

export type OpeningGapType = "GAP_UP" | "GAP_DOWN" | "FLAT" | "UNAVAILABLE";
export type OpeningBehaviorType =
  | "STRONG_BUYING"
  | "STRONG_SELLING"
  | "SIDEWAYS"
  | "GAP_UP_REVERSAL"
  | "GAP_DOWN_REVERSAL"
  | "EARLY_CONSOLIDATION"
  | "UNAVAILABLE";

export interface OpeningObservationReport {
  status:
    | "AWAITING_OPEN"
    | "OBSERVING_915_945"
    | "CONFIRMED_POST_945"
    | "SESSION_CLOSED"
    | "UNAVAILABLE";
  gapType: OpeningGapType;
  gapPct: number | null;
  behavior: OpeningBehaviorType;
  alignmentWithPremarket:
    | "CONFIRMED"
    | "PARTIAL_ALIGNMENT"
    | "CONTRADICTED"
    | "PENDING_OPEN"
    | "UNAVAILABLE";
  contradictionDetected: boolean;
  contradictionReason: string | null;
  niftyOpen: number | null;
  niftyCurrent: number | null;
  niftyHigh: number | null;
  niftyLow: number | null;
  niftyChangePct: number | null;
  bankNiftyCurrent: number | null;
  bankNiftyChangePct: number | null;
  openingRangeHigh: number | null;
  openingRangeLow: number | null;
  vwap: number | null;
  priceVsVwap: "ABOVE_VWAP" | "BELOW_VWAP" | "AT_VWAP" | "UNAVAILABLE";
  sectorLeaders: Array<{ name: string; avgChangePct: number }>;
  sectorLaggards: Array<{ name: string; avgChangePct: number }>;
  summaryNotes: string[];
  timestampIso: string | null;
}

export type OpportunityClassification =
  | "BUY CALL Candidate"
  | "BUY PUT Candidate"
  | "WATCHLIST"
  | "HOLD / WAIT"
  | "NO TRADE";

export interface LiveOpportunityRawInput {
  underlying: "NIFTY 50" | "BANK NIFTY";
  spotPrice: number | null;
  vwap: number | null;
  openingRangeHigh: number | null;
  openingRangeLow: number | null;
  rsi14: number | null;
  ema9: number | null;
  ema21: number | null;
  volumeConfirmed: boolean | null;
  pcr: number | null;
  oiBuildup: string | null;
  supportLevel: number | null;
  resistanceLevel: number | null;
  expiry: string | null;
  bestCallStrike: number | null;
  bestCallPremium: number | null;
  bestCallDelta: number | null;
  bestCallIv: number | null;
  bestCallSpreadPct: number | null;
  bestCallGeekScore: number | null;
  bestPutStrike: number | null;
  bestPutPremium: number | null;
  bestPutDelta: number | null;
  bestPutIv: number | null;
  bestPutSpreadPct: number | null;
  bestPutGeekScore: number | null;
  chainFreshnessStatus: FeedFreshnessStatus;
  chainIsSimulated: boolean;
  dataTimestampIso: string | null;
}

export interface TradingOpportunityCandidate {
  underlying: string;
  contract: string | null;
  expiry: string | null;
  strike: number | null;
  optionType: "CE" | "PE" | "NONE";
  classification: OpportunityClassification;
  entryZone: { min: number; max: number } | null;
  stopLoss: number | null;
  targets: number[];
  riskRewardRatio: number | null;
  openingRangeState: "ABOVE_ORB" | "BELOW_ORB" | "INSIDE_ORB" | "UNAVAILABLE";
  supportingIndicators: string[];
  invalidationConditions: string[];
  confidenceScore: number;
  dataFreshness: FeedFreshnessStatus;
  timestampIso: string | null;
  gateReason: string;
}

export interface PremarketDailyRecord {
  dateIst: string; // YYYY-MM-DD
  recordedAtIso: string;
  phaseAtCapture: PremarketPhase;
  premarketScore: number | null;
  classification: PremarketSentimentClassification;
  confidence: number;
  giftNiftyPct: number | null;
  usCompositePct: number | null;
  indiaVix: number | null;
  volatilityRegime: VolatilityRegime;
  breadthAdRatio: number | null;
  niftyPrevClose: number | null;
  niftyOpen: number | null;
  niftyAt945: number | null;
  niftyHigh: number | null;
  niftyLow: number | null;
  niftyClose: number | null;
  actualDirection: "BULLISH" | "BEARISH" | "FLAT" | null;
  openingContradicted: boolean;
  majorEventTag?: string | null;
  outcomeFinalized: boolean;
}

export interface PremarketBacktestReport {
  totalRecordedDays: number;
  evaluatedDays: number;
  pendingDays: number;
  minSampleSizeForSignificance: number;
  statisticallySignificant: boolean;
  sufficiencyNote: string;
  directionalAccuracyPct: number | null;
  bullishPrecisionPct: number | null;
  bullishRecallPct: number | null;
  bearishPrecisionPct: number | null;
  bearishRecallPct: number | null;
  confusionMatrix: {
    predictedBullishActualBullish: number;
    predictedBullishActualBearish: number;
    predictedBearishActualBullish: number;
    predictedBearishActualBearish: number;
    predictedNeutralOrFlat: number;
  };
  calibrationByBracket: Array<{
    bracket: string;
    count: number;
    actualBullishPct: number | null;
    avgOpenGapPct: number | null;
    avgIntradayReturnPct: number | null;
  }>;
  performanceByVixRegime: Array<{
    regime: VolatilityRegime;
    count: number;
    directionalAccuracyPct: number | null;
  }>;
  performanceByEventTag: Array<{
    eventTag: string;
    count: number;
    directionalAccuracyPct: number | null;
  }>;
}

function round(n: number, dp = 2): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** Smooth bounded mapping from percentage move to [-100, +100]. */
export function normalizePctMoveToScore(pct: number, scalePct = 1.1): number {
  if (!Number.isFinite(pct) || scalePct <= 0) return 0;
  return round(100 * Math.tanh(pct / scalePct), 2);
}

/**
 * Resolve NSE IST trading phase from clock metadata.
 * Pure function — accepts explicit IST components so schedule & holiday boundaries are 100% unit-testable.
 */
export function resolvePremarketSchedule(params: {
  istDateStr: string;
  istTimeStr: string;
  dayOfWeek: number; // 0 = Sun .. 6 = Sat
  minutesSinceMidnightIst: number;
  isHoliday: boolean;
  holidayName?: string | null;
  specialSessionName?: string | null;
}): PremarketScheduleState {
  const {
    istDateStr,
    istTimeStr,
    dayOfWeek,
    minutesSinceMidnightIst: m,
    isHoliday,
    holidayName = null,
    specialSessionName = null,
  } = params;

  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
  const isSpecialSession = Boolean(specialSessionName);

  if (isHoliday) {
    return {
      istDateStr,
      istTimeStr,
      minutesSinceMidnightIst: m,
      isTradingDay: false,
      isHoliday: true,
      holidayName,
      isSpecialSession: false,
      specialSessionName: null,
      phase: "HOLIDAY",
      phaseLabel: `NSE Holiday${holidayName ? ` · ${holidayName}` : ""}`,
      phaseDescription:
        "Exchange closed for official NSE holiday. Displaying latest valid reference session; no intraday signals.",
      isPreMarketCollectionWindow: false,
      isOpeningObservationWindow: false,
      isPostObservationActive: false,
      canEvaluateOpportunities: false,
      nextMilestoneIst: "Next NSE Trading Day 09:00 IST",
    };
  }

  if (isWeekend && !isSpecialSession) {
    return {
      istDateStr,
      istTimeStr,
      minutesSinceMidnightIst: m,
      isTradingDay: false,
      isHoliday: false,
      holidayName: null,
      isSpecialSession: false,
      specialSessionName: null,
      phase: "WEEKEND",
      phaseLabel: "Weekend · NSE Closed",
      phaseDescription:
        "Indian equity derivatives closed for weekend. Showing last session close and global futures status.",
      isPreMarketCollectionWindow: false,
      isOpeningObservationWindow: false,
      isPostObservationActive: false,
      canEvaluateOpportunities: false,
      nextMilestoneIst: "Monday 09:00 IST Pre-Market Engine",
    };
  }

  if (m < 9 * 60) {
    return {
      istDateStr,
      istTimeStr,
      minutesSinceMidnightIst: m,
      isTradingDay: true,
      isHoliday: false,
      holidayName: null,
      isSpecialSession,
      specialSessionName,
      phase: "PRE_DAWN",
      phaseLabel: "Scheduled · Awaits 09:00 IST",
      phaseDescription:
        "Pre-market automation activates at 09:00 IST with global overnight cues and Gift Nifty futures.",
      isPreMarketCollectionWindow: false,
      isOpeningObservationWindow: false,
      isPostObservationActive: false,
      canEvaluateOpportunities: false,
      nextMilestoneIst: "09:00 IST Pre-Market Analysis",
    };
  }

  if (m < 9 * 60 + 15) {
    return {
      istDateStr,
      istTimeStr,
      minutesSinceMidnightIst: m,
      isTradingDay: true,
      isHoliday: false,
      holidayName: null,
      isSpecialSession,
      specialSessionName,
      phase: "PRE_MARKET_COLLECTION",
      phaseLabel: "09:00–09:15 IST · Pre-Market Analysis",
      phaseDescription:
        "Collecting Gift Nifty, Asian & US closes, India VIX, and pre-open breadth to estimate opening sentiment.",
      isPreMarketCollectionWindow: true,
      isOpeningObservationWindow: false,
      isPostObservationActive: false,
      canEvaluateOpportunities: false,
      nextMilestoneIst: "09:15 IST Market Open & 30m Observation",
    };
  }

  if (m < 9 * 60 + 45) {
    return {
      istDateStr,
      istTimeStr,
      minutesSinceMidnightIst: m,
      isTradingDay: true,
      isHoliday: false,
      holidayName: null,
      isSpecialSession,
      specialSessionName,
      phase: "OPENING_OBSERVATION",
      phaseLabel: "09:15–09:45 IST · Opening Volatility Observation",
      phaseDescription:
        "First 30-minute observation active. Monitoring Nifty/BankNifty opening range, VWAP & breadth before triggering F&O opportunities.",
      isPreMarketCollectionWindow: false,
      isOpeningObservationWindow: true,
      isPostObservationActive: false,
      canEvaluateOpportunities: false,
      nextMilestoneIst: "09:45 IST Opportunity Confirmation Unlock",
    };
  }

  if (m < 15 * 60 + 30) {
    return {
      istDateStr,
      istTimeStr,
      minutesSinceMidnightIst: m,
      isTradingDay: true,
      isHoliday: false,
      holidayName: null,
      isSpecialSession,
      specialSessionName,
      phase: "POST_OBSERVATION_ACTIVE",
      phaseLabel: "Post-09:45 IST · Confirmed Strategy Active",
      phaseDescription:
        "Opening observation complete. Live breakout, VWAP, OI, Greeks & liquidity filters evaluate F&O setups.",
      isPreMarketCollectionWindow: false,
      isOpeningObservationWindow: false,
      isPostObservationActive: true,
      canEvaluateOpportunities: true,
      nextMilestoneIst: "15:30 IST Session Close & EOD Recording",
    };
  }

  return {
    istDateStr,
    istTimeStr,
    minutesSinceMidnightIst: m,
    isTradingDay: true,
    isHoliday: false,
    holidayName: null,
    isSpecialSession,
    specialSessionName,
    phase: "POST_MARKET",
    phaseLabel: "Post-Market · Daily Outcome Recorded",
    phaseDescription:
      "NSE session ended at 15:30 IST. Pre-market sentiment compared against actual Nifty opening and close.",
    isPreMarketCollectionWindow: false,
    isOpeningObservationWindow: false,
    isPostObservationActive: false,
    canEvaluateOpportunities: false,
    nextMilestoneIst: "Next Trading Day 09:00 IST",
  };
}

/**
 * Evaluate India VIX without conflating high/low VIX with bullish/bearish direction.
 */
export function classifyIndiaVix(
  vixQuote: IndexQuotePoint | null,
  config: PremarketConfig = DEFAULT_PREMARKET_CONFIG,
): {
  regime: VolatilityRegime;
  label: string;
  dampenerFactor: number;
  riskScore: number | null;
  confidencePenalty: number;
} {
  if (!vixQuote || vixQuote.status !== "OK" || vixQuote.price === null || vixQuote.price <= 0) {
    return {
      regime: "UNAVAILABLE",
      label: "India VIX unavailable",
      dampenerFactor: 0.9,
      riskScore: null,
      confidencePenalty: 10,
    };
  }

  const v = vixQuote.price;
  const chg = vixQuote.changePct ?? 0;

  if (v < config.vixThresholds.lowUpper) {
    return {
      regime: "LOW",
      label: `Relatively Lower Volatility (VIX ${v.toFixed(2)} < ${config.vixThresholds.lowUpper})`,
      dampenerFactor: chg > 10 ? 0.94 : 1.0,
      riskScore: round(clamp((v / config.vixThresholds.lowUpper) * 40, 10, 40), 1),
      confidencePenalty: 0,
    };
  }

  if (v <= config.vixThresholds.elevatedUpper) {
    return {
      regime: "ELEVATED",
      label: `Elevated Volatility (VIX ${v.toFixed(2)} in ${config.vixThresholds.lowUpper}-${config.vixThresholds.elevatedUpper})`,
      dampenerFactor: chg > 8 ? 0.85 : 0.9,
      riskScore: round(
        40 +
          ((v - config.vixThresholds.lowUpper) /
            Math.max(1, config.vixThresholds.elevatedUpper - config.vixThresholds.lowUpper)) *
            30,
        1,
      ),
      confidencePenalty: 6,
    };
  }

  return {
    regime: "HIGH",
    label: `High Volatility Regime (VIX ${v.toFixed(2)} > ${config.vixThresholds.elevatedUpper})`,
    dampenerFactor: chg > 10 ? 0.72 : 0.8,
    riskScore: round(clamp(70 + (v - config.vixThresholds.elevatedUpper) * 2.5, 70, 100), 1),
    confidencePenalty: 14,
  };
}

/**
 * Safely compute Advance / Decline ratio without division-by-zero errors.
 */
export function computeAdvanceDeclineRatio(
  advances: number | null,
  declines: number | null,
): { ratio: number | null; display: string } {
  if (
    advances === null ||
    declines === null ||
    !Number.isFinite(advances) ||
    !Number.isFinite(declines)
  ) {
    return { ratio: null, display: "Unavailable" };
  }
  if (advances === 0 && declines === 0) {
    return { ratio: null, display: "0 / 0 (No trades)" };
  }
  if (declines === 0 && advances > 0) {
    return { ratio: round(advances, 2), display: `${advances}:0 (All Adv)` };
  }
  const r = advances / declines;
  return { ratio: round(r, 2), display: `${r.toFixed(2)}` };
}

function classifyScoreBracket(
  score: number | null,
  brackets: PremarketConfig["sentimentBrackets"],
): PremarketSentimentClassification {
  if (score === null || !Number.isFinite(score)) return "Insufficient Data";
  if (score >= brackets.strongPositiveMin) return "Strong Positive";
  if (score >= brackets.positiveMin) return "Positive";
  if (score <= brackets.strongNegativeMax) return "Strong Negative";
  if (score <= brackets.negativeMax) return "Negative";
  return "Neutral / Mixed";
}

function expectedDirectionOf(
  score: number | null,
  brackets: PremarketConfig["sentimentBrackets"],
): PremarketSentimentResult["expectedDirection"] {
  if (score === null) return "INSUFFICIENT_DATA";
  if (score >= brackets.strongPositiveMin) return "GAP_UP_BIAS";
  if (score >= brackets.positiveMin) return "MILD_POSITIVE";
  if (score <= brackets.strongNegativeMax) return "GAP_DOWN_BIAS";
  if (score <= brackets.negativeMax) return "MILD_NEGATIVE";
  return "RANGE_BOUND_NEUTRAL";
}

export function computePremarketSentiment(params: {
  giftNifty: IndexQuotePoint | null;
  asianIndices: IndexQuotePoint[];
  usIndices: IndexQuotePoint[];
  indiaVix: IndexQuotePoint | null;
  nseBreadth: NseBreadthSnapshot | null;
  nowIso?: string;
  config?: PremarketConfig;
}): PremarketSentimentResult {
  const cfg = params.config ?? DEFAULT_PREMARKET_CONFIG;
  const computedAtIso = params.nowIso ?? new Date().toISOString();
  const supportingReasons: string[] = [];
  const conflictingSignals: string[] = [];
  const missingInputs: string[] = [];

  // 1. Gift Nifty + Asian Markets (35%)
  const giftValid =
    params.giftNifty &&
    params.giftNifty.status === "OK" &&
    params.giftNifty.changePct !== null &&
    Number.isFinite(params.giftNifty.changePct);
  const validAsia = params.asianIndices.filter(
    (x) => x.status === "OK" && x.changePct !== null && Number.isFinite(x.changePct),
  );

  let giftAsiaScore: number | null = null;
  let giftAsiaFresh: FeedFreshnessStatus = "UNAVAILABLE";
  let giftAsiaSummary = "Gift Nifty & Asian markets unavailable.";
  if (giftValid && validAsia.length > 0) {
    const giftScore = normalizePctMoveToScore(params.giftNifty!.changePct!, 1.0);
    const asiaAvgPct = validAsia.reduce((acc, q) => acc + (q.changePct ?? 0), 0) / validAsia.length;
    const asiaScore = normalizePctMoveToScore(asiaAvgPct, 1.3);
    giftAsiaScore = round(giftScore * 0.65 + asiaScore * 0.35, 1);
    giftAsiaFresh = params.giftNifty!.freshnessStatus;
    giftAsiaSummary = `Gift Nifty ${params.giftNifty!.changePct! >= 0 ? "+" : ""}${params.giftNifty!.changePct!.toFixed(2)}% | Asia basket avg ${asiaAvgPct >= 0 ? "+" : ""}${asiaAvgPct.toFixed(2)}% (${validAsia.length} indices)`;
    if (
      Math.sign(giftScore) !== 0 &&
      Math.sign(asiaScore) !== 0 &&
      Math.sign(giftScore) !== Math.sign(asiaScore)
    ) {
      conflictingSignals.push("Gift Nifty diverges from broader Asian session direction.");
    }
    if (Math.abs(params.giftNifty!.changePct!) >= 0.25) {
      supportingReasons.push(
        `Gift Nifty ${params.giftNifty!.changePct! > 0 ? "positive" : "negative"} (${params.giftNifty!.changePct!.toFixed(2)}%) provides an opening cue (not guaranteed).`,
      );
    }
  } else if (giftValid) {
    giftAsiaScore = round(normalizePctMoveToScore(params.giftNifty!.changePct!, 1.0), 1);
    giftAsiaFresh = params.giftNifty!.freshnessStatus;
    giftAsiaSummary = `Gift Nifty ${params.giftNifty!.changePct! >= 0 ? "+" : ""}${params.giftNifty!.changePct!.toFixed(2)}% (Asian indices missing)`;
    missingInputs.push("Asian peer indices unavailable");
  } else if (validAsia.length > 0) {
    const asiaAvgPct = validAsia.reduce((acc, q) => acc + (q.changePct ?? 0), 0) / validAsia.length;
    giftAsiaScore = round(normalizePctMoveToScore(asiaAvgPct, 1.3), 1);
    giftAsiaFresh = validAsia[0]!.freshnessStatus;
    giftAsiaSummary = `Asia basket avg ${asiaAvgPct >= 0 ? "+" : ""}${asiaAvgPct.toFixed(2)}% (Gift Nifty unavailable)`;
    missingInputs.push("Gift Nifty live feed unavailable");
  } else {
    missingInputs.push("Gift Nifty & Asian market feeds unavailable");
  }

  // 2. US Markets (20%)
  const validUs = params.usIndices.filter(
    (x) =>
      (x.status === "OK" || x.freshnessStatus === "LAST_CLOSE") &&
      x.changePct !== null &&
      Number.isFinite(x.changePct),
  );
  const staleUsCount = params.usIndices.filter((x) => x.status === "STALE").length;
  let usScore: number | null = null;
  let usFresh: FeedFreshnessStatus = "UNAVAILABLE";
  let usSummary = "US market close data unavailable.";
  if (validUs.length > 0) {
    const avgUsPct = validUs.reduce((acc, x) => acc + (x.changePct ?? 0), 0) / validUs.length;
    usScore = round(normalizePctMoveToScore(avgUsPct, 1.25), 1);
    usFresh = validUs[0]!.freshnessStatus;
    const signs = new Set(
      validUs.filter((u) => Math.abs(u.changePct ?? 0) >= 0.15).map((u) => Math.sign(u.changePct!)),
    );
    if (signs.size > 1) {
      usScore = round(usScore * 0.65, 1);
      conflictingSignals.push("US indices finished mixed across S&P 500, NASDAQ and Dow Jones.");
      usSummary = `Mixed US session (avg ${avgUsPct >= 0 ? "+" : ""}${avgUsPct.toFixed(2)}% across ${validUs.length} indices)`;
    } else {
      usSummary = `US close avg ${avgUsPct >= 0 ? "+" : ""}${avgUsPct.toFixed(2)}% across ${validUs.length} indices`;
      if (Math.abs(avgUsPct) >= 0.35) {
        supportingReasons.push(
          `US close broadly ${avgUsPct > 0 ? "positive" : "negative"} (${avgUsPct.toFixed(2)}%).`,
        );
      }
    }
  } else if (staleUsCount > 0) {
    missingInputs.push("US market close data rejected as stale");
    usSummary = "US market close marked stale and excluded from score.";
  } else {
    missingInputs.push("US market indices unavailable");
  }

  // 3. India VIX (15%, NON-DIRECTIONAL volatility & confidence damper)
  const vixInfo = classifyIndiaVix(params.indiaVix, cfg);
  if (vixInfo.regime === "UNAVAILABLE") {
    missingInputs.push("India VIX unavailable (using conservative 0.90x risk damper)");
  } else if (vixInfo.regime === "HIGH") {
    conflictingSignals.push(
      `High India VIX (${params.indiaVix!.price!.toFixed(2)}) expands expected intraday swings — non-directional risk caution applied.`,
    );
  } else if (vixInfo.regime === "ELEVATED") {
    conflictingSignals.push(
      `Elevated India VIX (${params.indiaVix!.price!.toFixed(2)}) warrants moderate position sizing.`,
    );
  } else {
    supportingReasons.push(
      `Lower India VIX (${params.indiaVix!.price!.toFixed(2)}) indicates calmer implied variance (not a bullish signal by itself).`,
    );
  }

  // 4. NSE Advances & Declines (30%)
  let breadthScore: number | null = null;
  let breadthFresh: FeedFreshnessStatus = "UNAVAILABLE";
  let breadthSummary = "NSE market breadth unavailable.";
  const b = params.nseBreadth;
  if (
    b &&
    b.status === "OK" &&
    b.advances !== null &&
    b.declines !== null &&
    b.advances + b.declines > 0
  ) {
    const active = b.advances + b.declines;
    const netPct = ((b.advances - b.declines) / active) * 100; // -100..+100
    breadthScore = round(clamp(netPct * 1.15, -100, 100), 1);
    breadthFresh = b.freshnessStatus;
    breadthSummary = `${b.advances} Adv / ${b.declines} Dec (A/D ${b.advanceDeclineRatioDisplay}, ${b.sessionType.replace(/_/g, " ")})`;
    if (Math.abs(netPct) < 12) {
      conflictingSignals.push("NSE breadth is balanced/mixed between advances and declines.");
    } else {
      supportingReasons.push(
        `NSE ${b.sessionType.replace(/_/g, " ").toLowerCase()} breadth is ${netPct > 0 ? "positive" : "negative"} (${b.advances} adv vs ${b.declines} dec).`,
      );
    }
  } else {
    missingInputs.push(
      b?.note
        ? `NSE Breadth unavailable (${b.note})`
        : "NSE pre-open/live Advances & Declines unavailable",
    );
  }

  // Combine directional components + VIX volatility dampener
  const directionalComponents = [
    { weight: cfg.weights.giftNiftyAsia, score: giftAsiaScore },
    { weight: cfg.weights.usMarkets, score: usScore },
    { weight: cfg.weights.nseBreadth, score: breadthScore },
  ];
  const availableDirectional = directionalComponents.filter((c) => c.score !== null);
  const availableDirWeight = availableDirectional.reduce((s, c) => s + c.weight, 0);
  const maxDirWeight = cfg.weights.giftNiftyAsia + cfg.weights.usMarkets + cfg.weights.nseBreadth;

  let finalScore: number | null = null;
  if (availableDirectional.length === 0 || availableDirWeight <= 0) {
    finalScore = null;
  } else {
    const rawDirectionalMean =
      availableDirectional.reduce((s, c) => s + (c.score ?? 0) * c.weight, 0) / availableDirWeight;
    let damped = rawDirectionalMean * vixInfo.dampenerFactor;
    // Safeguard: never claim strong directional consensus from fewer than 2 directional components
    if (availableDirectional.length < 2) {
      damped = clamp(damped, -45, 45);
      conflictingSignals.push(
        "Directional score capped within ±45 because fewer than 2 independent directional feeds are active.",
      );
    }
    finalScore = round(clamp(damped, -100, 100), 1);
  }

  const coverageWeight =
    availableDirWeight + (vixInfo.regime !== "UNAVAILABLE" ? cfg.weights.indiaVix : 0);
  const dataCoveragePct = round(
    (coverageWeight / Math.max(0.01, maxDirWeight + cfg.weights.indiaVix)) * 100,
    0,
  );

  // Check directional disagreement between available components
  const signs = availableDirectional
    .filter((c) => Math.abs(c.score ?? 0) >= 20)
    .map((c) => Math.sign(c.score!));
  const hasConflict = new Set(signs).size > 1;
  if (hasConflict) {
    conflictingSignals.push(
      "Global futures/closes and domestic breadth show opposing directional cues.",
    );
  }

  const rawConfidence = dataCoveragePct * 0.85 - vixInfo.confidencePenalty - (hasConflict ? 14 : 0);
  const confidence = finalScore === null ? 0 : Math.round(clamp(rawConfidence, 15, 95));

  const components: PremarketComponentBreakdown[] = [
    {
      id: "giftNiftyAsia",
      label: "Gift Nifty & Asian Markets",
      weight: cfg.weights.giftNiftyAsia,
      rawScore: giftAsiaScore,
      weightedContribution:
        giftAsiaScore !== null && availableDirWeight > 0
          ? round(
              ((giftAsiaScore * cfg.weights.giftNiftyAsia) / availableDirWeight) * maxDirWeight,
              1,
            )
          : 0,
      available: giftAsiaScore !== null,
      source: params.giftNifty?.source ?? "Global Scanner",
      timestampIso: params.giftNifty?.timestampIso ?? null,
      freshnessStatus: giftAsiaFresh,
      summary: giftAsiaSummary,
    },
    {
      id: "usMarkets",
      label: "US Markets (SPX / NASDAQ / Dow)",
      weight: cfg.weights.usMarkets,
      rawScore: usScore,
      weightedContribution:
        usScore !== null && availableDirWeight > 0
          ? round(((usScore * cfg.weights.usMarkets) / availableDirWeight) * maxDirWeight, 1)
          : 0,
      available: usScore !== null,
      source: validUs[0]?.source ?? "Global Scanner",
      timestampIso: validUs[0]?.timestampIso ?? null,
      freshnessStatus: usFresh,
      summary: usSummary,
    },
    {
      id: "indiaVixVolatility",
      label: "India VIX & Volatility Filter (Non-Directional)",
      weight: cfg.weights.indiaVix,
      rawScore: null, // Strictly non-directional!
      weightedContribution: 0,
      available: vixInfo.regime !== "UNAVAILABLE",
      source: params.indiaVix?.source ?? "Upstox / NSE",
      timestampIso: params.indiaVix?.timestampIso ?? null,
      freshnessStatus: params.indiaVix?.freshnessStatus ?? "UNAVAILABLE",
      summary: `${vixInfo.label} · Risk dampener ${vixInfo.dampenerFactor.toFixed(2)}x`,
    },
    {
      id: "nseBreadth",
      label: "NSE Advances & Declines",
      weight: cfg.weights.nseBreadth,
      rawScore: breadthScore,
      weightedContribution:
        breadthScore !== null && availableDirWeight > 0
          ? round(((breadthScore * cfg.weights.nseBreadth) / availableDirWeight) * maxDirWeight, 1)
          : 0,
      available: breadthScore !== null,
      source: b?.source ?? "NSE India / Upstox Universe",
      timestampIso: b?.timestampIso ?? null,
      freshnessStatus: breadthFresh,
      summary: breadthSummary,
    },
  ];

  const classification = classifyScoreBracket(finalScore, cfg.sentimentBrackets);
  const expectedDirection = expectedDirectionOf(finalScore, cfg.sentimentBrackets);

  return {
    version: cfg.version,
    score: finalScore,
    classification,
    expectedDirection,
    confidence,
    dataCoveragePct,
    volatilityRegime: vixInfo.regime,
    volatilityLabel: vixInfo.label,
    volatilityDampener: vixInfo.dampenerFactor,
    indiaVixValue: params.indiaVix?.status === "OK" ? params.indiaVix.price : null,
    indiaVixChangePct: params.indiaVix?.status === "OK" ? params.indiaVix.changePct : null,
    components,
    supportingReasons,
    conflictingSignals,
    missingInputs,
    disclaimer:
      "Heuristic score (-100 to +100) for research only. Not a calibrated probability of opening direction.",
    computedAtIso,
  };
}

/**
 * Evaluate 09:15-09:45 AM IST opening behavior & contradiction against pre-market sentiment.
 */
export function evaluateOpeningObservation(
  input: OpeningObservationInput,
): OpeningObservationReport {
  const { schedule, premarketSentiment, nifty, bankNifty, openingRange, breadth, sectors } = input;
  const sortedSectors = [...(sectors ?? [])].sort((a, b) => b.avgChangePct - a.avgChangePct);
  const sectorLeaders = sortedSectors.slice(0, 3);
  const sectorLaggards = sortedSectors.slice(-3).reverse();

  if (
    !schedule.isTradingDay ||
    schedule.phase === "PRE_DAWN" ||
    schedule.phase === "PRE_MARKET_COLLECTION"
  ) {
    return {
      status: "AWAITING_OPEN",
      gapType: "UNAVAILABLE",
      gapPct: null,
      behavior: "UNAVAILABLE",
      alignmentWithPremarket: "PENDING_OPEN",
      contradictionDetected: false,
      contradictionReason: null,
      niftyOpen: nifty?.open ?? null,
      niftyCurrent: nifty?.price ?? null,
      niftyHigh: nifty?.high ?? null,
      niftyLow: nifty?.low ?? null,
      niftyChangePct: nifty?.changePct ?? null,
      bankNiftyCurrent: bankNifty?.price ?? null,
      bankNiftyChangePct: bankNifty?.changePct ?? null,
      openingRangeHigh: null,
      openingRangeLow: null,
      vwap: openingRange?.vwap ?? null,
      priceVsVwap: "UNAVAILABLE",
      sectorLeaders,
      sectorLaggards,
      summaryNotes: ["Awaiting 09:15 IST cash market open to begin 30-minute observation."],
      timestampIso: nifty?.timestampIso ?? null,
    };
  }

  const niftyOpen = nifty?.open ?? null;
  if (
    !nifty ||
    nifty.price === null ||
    niftyOpen === null ||
    nifty.prevClose === null ||
    nifty.prevClose <= 0
  ) {
    return {
      status: "UNAVAILABLE",
      gapType: "UNAVAILABLE",
      gapPct: null,
      behavior: "UNAVAILABLE",
      alignmentWithPremarket: "UNAVAILABLE",
      contradictionDetected: false,
      contradictionReason: null,
      niftyOpen,
      niftyCurrent: nifty?.price ?? null,
      niftyHigh: nifty?.high ?? null,
      niftyLow: nifty?.low ?? null,
      niftyChangePct: nifty?.changePct ?? null,
      bankNiftyCurrent: bankNifty?.price ?? null,
      bankNiftyChangePct: bankNifty?.changePct ?? null,
      openingRangeHigh: openingRange?.high ?? null,
      openingRangeLow: openingRange?.low ?? null,
      vwap: openingRange?.vwap ?? null,
      priceVsVwap: "UNAVAILABLE",
      sectorLeaders,
      sectorLaggards,
      summaryNotes: ["Nifty 50 live/open price unavailable for opening confirmation."],
      timestampIso: nifty?.timestampIso ?? null,
    };
  }

  const gapPct = round(((niftyOpen - nifty.prevClose) / nifty.prevClose) * 100, 2);
  const gapType: OpeningGapType = gapPct >= 0.3 ? "GAP_UP" : gapPct <= -0.3 ? "GAP_DOWN" : "FLAT";
  const fromOpenPct = ((nifty.price - niftyOpen) / niftyOpen) * 100;

  const vwap = openingRange?.vwap ?? null;
  let priceVsVwap: OpeningObservationReport["priceVsVwap"] = "UNAVAILABLE";
  if (vwap !== null && vwap > 0) {
    const rel = ((nifty.price - vwap) / vwap) * 100;
    priceVsVwap = rel > 0.05 ? "ABOVE_VWAP" : rel < -0.05 ? "BELOW_VWAP" : "AT_VWAP";
  }

  const breadthPositive =
    breadth && breadth.status === "OK" && breadth.advances !== null && breadth.declines !== null
      ? breadth.advances > breadth.declines * 1.25
      : null;
  const breadthNegative =
    breadth && breadth.status === "OK" && breadth.advances !== null && breadth.declines !== null
      ? breadth.declines > breadth.advances * 1.25
      : null;

  let behavior: OpeningBehaviorType = "SIDEWAYS";
  if (
    gapType === "GAP_UP" &&
    (fromOpenPct <= -0.25 || (priceVsVwap === "BELOW_VWAP" && breadthNegative))
  ) {
    behavior = "GAP_UP_REVERSAL";
  } else if (
    gapType === "GAP_DOWN" &&
    (fromOpenPct >= 0.25 || (priceVsVwap === "ABOVE_VWAP" && breadthPositive))
  ) {
    behavior = "GAP_DOWN_REVERSAL";
  } else if (fromOpenPct >= 0.3 && priceVsVwap !== "BELOW_VWAP" && breadthNegative !== true) {
    behavior = "STRONG_BUYING";
  } else if (fromOpenPct <= -0.3 && priceVsVwap !== "ABOVE_VWAP" && breadthPositive !== true) {
    behavior = "STRONG_SELLING";
  } else if (Math.abs(fromOpenPct) < 0.2) {
    behavior = schedule.isOpeningObservationWindow ? "EARLY_CONSOLIDATION" : "SIDEWAYS";
  }

  const preScore = premarketSentiment.score;
  let contradictionDetected = false;
  let contradictionReason: string | null = null;
  let alignment: OpeningObservationReport["alignmentWithPremarket"] = "PARTIAL_ALIGNMENT";

  if (preScore !== null) {
    const preBullish = preScore >= DEFAULT_PREMARKET_CONFIG.sentimentBrackets.positiveMin;
    const preBearish = preScore <= DEFAULT_PREMARKET_CONFIG.sentimentBrackets.negativeMax;
    const openBullish =
      behavior === "STRONG_BUYING" ||
      behavior === "GAP_DOWN_REVERSAL" ||
      (gapType === "GAP_UP" && fromOpenPct >= 0 && priceVsVwap === "ABOVE_VWAP");
    const openBearish =
      behavior === "STRONG_SELLING" ||
      behavior === "GAP_UP_REVERSAL" ||
      (gapType === "GAP_DOWN" && fromOpenPct <= 0 && priceVsVwap === "BELOW_VWAP");

    if (preBullish && openBearish) {
      contradictionDetected = true;
      alignment = "CONTRADICTED";
      contradictionReason = `Pre-market was ${premarketSentiment.classification} (${preScore}), but opening shows ${behavior.replace(/_/g, " ")} with Nifty ${fromOpenPct.toFixed(2)}% from open${priceVsVwap === "BELOW_VWAP" ? " below VWAP" : ""}. Bullish pre-market expectation contradicted.`;
    } else if (preBearish && openBullish) {
      contradictionDetected = true;
      alignment = "CONTRADICTED";
      contradictionReason = `Pre-market was ${premarketSentiment.classification} (${preScore}), but opening shows ${behavior.replace(/_/g, " ")} with Nifty +${fromOpenPct.toFixed(2)}% from open${priceVsVwap === "ABOVE_VWAP" ? " above VWAP" : ""}. Bearish pre-market expectation contradicted.`;
    } else if (
      (preBullish && openBullish) ||
      (preBearish && openBearish) ||
      (!preBullish && !preBearish && behavior === "SIDEWAYS")
    ) {
      alignment = "CONFIRMED";
    }
  } else {
    alignment = "UNAVAILABLE";
  }

  const summaryNotes: string[] = [
    `Gap: ${gapType.replace(/_/g, " ")} (${gapPct >= 0 ? "+" : ""}${gapPct.toFixed(2)}%) | Move from open: ${fromOpenPct >= 0 ? "+" : ""}${fromOpenPct.toFixed(2)}%`,
    `Opening behavior: ${behavior.replace(/_/g, " ")}`,
  ];
  if (openingRange?.high != null && openingRange?.low != null) {
    summaryNotes.push(
      `30m Opening Range: ${openingRange.low.toFixed(1)} – ${openingRange.high.toFixed(1)} (${openingRange.barsCount} bars)`,
    );
  }
  if (contradictionReason) summaryNotes.push(contradictionReason);

  return {
    status:
      schedule.phase === "OPENING_OBSERVATION"
        ? "OBSERVING_915_945"
        : schedule.phase === "POST_MARKET"
          ? "SESSION_CLOSED"
          : "CONFIRMED_POST_945",
    gapType,
    gapPct,
    behavior,
    alignmentWithPremarket: alignment,
    contradictionDetected,
    contradictionReason,
    niftyOpen,
    niftyCurrent: nifty.price,
    niftyHigh: nifty.high ?? null,
    niftyLow: nifty.low ?? null,
    niftyChangePct: nifty.changePct ?? null,
    bankNiftyCurrent: bankNifty?.price ?? null,
    bankNiftyChangePct: bankNifty?.changePct ?? null,
    openingRangeHigh: openingRange?.high ?? null,
    openingRangeLow: openingRange?.low ?? null,
    vwap,
    priceVsVwap,
    sectorLeaders,
    sectorLaggards,
    summaryNotes,
    timestampIso: nifty.timestampIso ?? schedule.istTimeStr,
  };
}

/**
 * Evaluate post-09:45 IST opportunities strictly respecting opening confirmation,
 * liquidity (bid-ask spread), Greeks, and real price-action rules.
 */
export function evaluatePostObservationOpportunities(params: {
  schedule: PremarketScheduleState;
  premarketSentiment: PremarketSentimentResult;
  openingObservation: OpeningObservationReport;
  candidatesRaw: LiveOpportunityRawInput[];
  config?: PremarketConfig;
}): {
  gateStatus: "ACTIVE_POST_945" | "LOCKED_OBSERVATION_915_945" | "LOCKED_PRE_915" | "MARKET_CLOSED";
  gateReason: string;
  opportunities: TradingOpportunityCandidate[];
} {
  const cfg = params.config ?? DEFAULT_PREMARKET_CONFIG;
  const { schedule, premarketSentiment, openingObservation, candidatesRaw } = params;

  if (!schedule.isTradingDay || schedule.phase === "POST_MARKET") {
    return {
      gateStatus: "MARKET_CLOSED",
      gateReason:
        "NSE market is closed. No live F&O execution candidates emitted outside trading hours.",
      opportunities: [],
    };
  }
  if (schedule.phase === "PRE_DAWN" || schedule.phase === "PRE_MARKET_COLLECTION") {
    return {
      gateStatus: "LOCKED_PRE_915",
      gateReason: "Waiting for 09:15 IST open and 09:15–09:45 IST opening volatility observation.",
      opportunities: [],
    };
  }
  if (schedule.phase === "OPENING_OBSERVATION") {
    return {
      gateStatus: "LOCKED_OBSERVATION_915_945",
      gateReason:
        "09:15–09:45 IST opening volatility observation active. Aggressive F&O directional entries unlock at 09:45 IST.",
      opportunities: [],
    };
  }

  const opportunities = candidatesRaw.map((raw): TradingOpportunityCandidate => {
    const supporting: string[] = [];
    const invalidation: string[] = [];

    if (
      raw.spotPrice === null ||
      raw.chainIsSimulated ||
      raw.chainFreshnessStatus === "UNAVAILABLE" ||
      raw.chainFreshnessStatus === "STALE"
    ) {
      return {
        underlying: raw.underlying,
        contract: null,
        expiry: raw.expiry,
        strike: null,
        optionType: "NONE",
        classification: "NO TRADE",
        entryZone: null,
        stopLoss: null,
        targets: [],
        riskRewardRatio: null,
        openingRangeState: "UNAVAILABLE",
        supportingIndicators: [],
        invalidationConditions: [
          raw.chainIsSimulated
            ? "Option chain is simulated / non-live."
            : `Market/option chain feed status is ${raw.chainFreshnessStatus}.`,
        ],
        confidenceScore: 0,
        dataFreshness: raw.chainFreshnessStatus,
        timestampIso: raw.dataTimestampIso,
        gateReason:
          "Hard safety gate: refused candidate due to missing, stale, or simulated option data.",
      };
    }

    let orbState: TradingOpportunityCandidate["openingRangeState"] = "UNAVAILABLE";
    if (raw.openingRangeHigh !== null && raw.openingRangeLow !== null) {
      orbState =
        raw.spotPrice > raw.openingRangeHigh
          ? "ABOVE_ORB"
          : raw.spotPrice < raw.openingRangeLow
            ? "BELOW_ORB"
            : "INSIDE_ORB";
    }

    const bullishVwap = raw.vwap !== null ? raw.spotPrice > raw.vwap : null;
    const bearishVwap = raw.vwap !== null ? raw.spotPrice < raw.vwap : null;
    const bullishEma = raw.ema9 !== null && raw.ema21 !== null ? raw.ema9 > raw.ema21 : null;
    const bearishEma = raw.ema9 !== null && raw.ema21 !== null ? raw.ema9 < raw.ema21 : null;

    let bullPts = 0;
    let bearPts = 0;

    if (orbState === "ABOVE_ORB") {
      bullPts += 25;
      supporting.push(
        `Price broke above 30m Opening Range High (${raw.openingRangeHigh?.toFixed(1)})`,
      );
    } else if (orbState === "BELOW_ORB") {
      bearPts += 25;
      supporting.push(
        `Price broke below 30m Opening Range Low (${raw.openingRangeLow?.toFixed(1)})`,
      );
    }

    if (bullishVwap) {
      bullPts += 18;
      supporting.push(`Trading above VWAP (${raw.vwap?.toFixed(1)})`);
    } else if (bearishVwap) {
      bearPts += 18;
      supporting.push(`Trading below VWAP (${raw.vwap?.toFixed(1)})`);
    }

    if (bullishEma) bullPts += 15;
    if (bearishEma) bearPts += 15;

    if (raw.rsi14 !== null) {
      if (raw.rsi14 >= 54 && raw.rsi14 <= 74) bullPts += 14;
      if (raw.rsi14 <= 46 && raw.rsi14 >= 26) bearPts += 14;
    }

    if (raw.pcr !== null) {
      if (raw.pcr >= 1.15) bullPts += 12;
      if (raw.pcr <= 0.85) bearPts += 12;
    }

    if (raw.volumeConfirmed) {
      if (bullPts > bearPts) bullPts += 8;
      else if (bearPts > bullPts) bearPts += 8;
      supporting.push("Opening volume confirmation active");
    }

    if (!openingObservation.contradictionDetected && premarketSentiment.score !== null) {
      if (premarketSentiment.score >= 25) bullPts += 8;
      if (premarketSentiment.score <= -25) bearPts += 8;
    }

    const preferCall = bullPts >= bearPts;
    const dominantScore = Math.max(bullPts, bearPts);
    const gapScore = Math.abs(bullPts - bearPts);
    const strike = preferCall ? raw.bestCallStrike : raw.bestPutStrike;
    const premium = preferCall ? raw.bestCallPremium : raw.bestPutPremium;
    const delta = preferCall ? raw.bestCallDelta : raw.bestPutDelta;
    const spreadPct = preferCall ? raw.bestCallSpreadPct : raw.bestPutSpreadPct;
    const geekScore = preferCall ? raw.bestCallGeekScore : raw.bestPutGeekScore;
    const iv = preferCall ? raw.bestCallIv : raw.bestPutIv;

    // Combine with Geek Score when available
    const combinedConfidence = Math.round(
      clamp(geekScore !== null ? dominantScore * 0.55 + geekScore * 0.45 : dominantScore, 0, 96),
    );

    if (spreadPct !== null && spreadPct > 3.5) {
      invalidation.push(`Option bid-ask spread wide (${spreadPct.toFixed(2)}% > 3.5% limit)`);
    }
    if (premarketSentiment.volatilityRegime === "HIGH") {
      invalidation.push("High India VIX regime increases stop-hunting & IV crush risk");
    }
    if (openingObservation.contradictionDetected) {
      invalidation.push("Pre-market bias was contradicted at open — follow live price action only");
    }
    if (raw.vwap !== null) {
      invalidation.push(
        preferCall
          ? `15m close back below VWAP (${raw.vwap.toFixed(1)}) invalidates bullish continuation`
          : `15m close back above VWAP (${raw.vwap.toFixed(1)}) invalidates bearish continuation`,
      );
    }

    // Hard check on contract pricing & liquidity
    if (strike === null || premium === null || premium <= 0) {
      return {
        underlying: raw.underlying,
        contract: null,
        expiry: raw.expiry,
        strike: null,
        optionType: "NONE",
        classification: "NO TRADE",
        entryZone: null,
        stopLoss: null,
        targets: [],
        riskRewardRatio: null,
        openingRangeState: orbState,
        supportingIndicators: supporting,
        invalidationConditions: [...invalidation, "Valid liquid option strike price unavailable"],
        confidenceScore: combinedConfidence,
        dataFreshness: raw.chainFreshnessStatus,
        timestampIso: raw.dataTimestampIso,
        gateReason: "No liquid contract strike/premium available from Upstox option chain.",
      };
    }

    const optType: "CE" | "PE" = preferCall ? "CE" : "PE";
    const contract = `${raw.underlying.replace(/\s+/g, "")} ${strike} ${optType}${raw.expiry ? ` (${raw.expiry})` : ""}`;

    // Liquidity / spread / chop gate
    const spreadTooWide = spreadPct !== null && spreadPct > 3.5;
    const riskMultiplier = premarketSentiment.volatilityRegime === "HIGH" ? 0.25 : 0.18;
    const stopLoss = round(Math.max(1, premium * (1 - riskMultiplier)), 2);
    const riskUnit = Math.max(0.5, premium - stopLoss);
    const t1 = round(premium + riskUnit * 1.5, 2);
    const t2 = round(premium + riskUnit * 2.5, 2);
    const riskRewardRatio = 2.0;

    let classification: OpportunityClassification = "HOLD / WAIT";
    let gateReason = "Setup waiting for clearer breakout/VWAP & Geek Score alignment.";

    if (spreadTooWide) {
      classification = "NO TRADE";
      gateReason = `Rejected due to wide option bid-ask spread (${spreadPct?.toFixed(2)}%).`;
    } else if (orbState === "INSIDE_ORB" && gapScore < 20) {
      classification = "HOLD / WAIT";
      gateReason =
        "Price remains inside 09:15–09:45 opening range with mixed directional evidence.";
    } else if (
      combinedConfidence >= cfg.minOpportunityConfidence &&
      gapScore >= 18 &&
      orbState !== "INSIDE_ORB" &&
      (geekScore === null || geekScore >= 58)
    ) {
      classification = preferCall ? "BUY CALL Candidate" : "BUY PUT Candidate";
      gateReason = `Confirmed post-09:45 ${orbState === "ABOVE_ORB" ? "ORB breakout" : "ORB breakdown"} with VWAP & Greeks confluence.`;
    } else if (combinedConfidence >= 48 && gapScore >= 12) {
      classification = "WATCHLIST";
      gateReason =
        "Emerging directional tilt; wait for full ORB break or higher Geek Score confirmation.";
    } else {
      classification = "NO TRADE";
      gateReason = "Insufficient confluence or conflicting trend/OI readings.";
    }

    if (delta !== null) supporting.push(`Option Delta ${delta.toFixed(2)}`);
    if (iv !== null) supporting.push(`IV ${iv.toFixed(1)}%`);
    if (geekScore !== null) supporting.push(`Geek Score ${geekScore.toFixed(0)}/100`);

    return {
      underlying: raw.underlying,
      contract,
      expiry: raw.expiry,
      strike,
      optionType: optType,
      classification,
      entryZone: { min: round(premium * 0.97, 2), max: round(premium * 1.03, 2) },
      stopLoss,
      targets: [t1, t2],
      riskRewardRatio,
      openingRangeState: orbState,
      supportingIndicators: supporting,
      invalidationConditions: invalidation,
      confidenceScore: combinedConfidence,
      dataFreshness: raw.chainFreshnessStatus,
      timestampIso: raw.dataTimestampIso,
      gateReason,
    };
  });

  return {
    gateStatus: "ACTIVE_POST_945",
    gateReason: "Post-09:45 IST strategy confirmation engine active.",
    opportunities,
  };
}

/**
 * Compute honest backtesting accuracy, precision/recall, confusion matrix,
 * and regime breakdown strictly from recorded finalized daily observations.
 */
export function evaluatePremarketBacktest(
  records: PremarketDailyRecord[],
  config: PremarketConfig = DEFAULT_PREMARKET_CONFIG,
): PremarketBacktestReport {
  const evaluated = records.filter(
    (r) => r.outcomeFinalized && r.premarketScore !== null && r.actualDirection !== null,
  );
  const pendingDays = records.length - evaluated.length;
  const minSampleSizeForSignificance = 20;

  let tpBull = 0;
  let fpBull = 0;
  let tpBear = 0;
  let fpBear = 0;
  let predNeutralOrFlat = 0;
  let directionalCorrect = 0;
  let directionalPredictedCount = 0;
  let actualBullTotal = 0;
  let actualBearTotal = 0;

  const brackets = [
    {
      key: "Strong Positive",
      match: (s: number) => s >= config.sentimentBrackets.strongPositiveMin,
    },
    {
      key: "Positive",
      match: (s: number) =>
        s >= config.sentimentBrackets.positiveMin && s < config.sentimentBrackets.strongPositiveMin,
    },
    {
      key: "Neutral / Mixed",
      match: (s: number) =>
        s > config.sentimentBrackets.negativeMax && s < config.sentimentBrackets.positiveMin,
    },
    {
      key: "Negative",
      match: (s: number) =>
        s <= config.sentimentBrackets.negativeMax && s > config.sentimentBrackets.strongNegativeMax,
    },
    {
      key: "Strong Negative",
      match: (s: number) => s <= config.sentimentBrackets.strongNegativeMax,
    },
  ];

  const bracketAccum = brackets.map((b) => ({
    bracket: b.key,
    count: 0,
    bullCount: 0,
    gapSum: 0,
    gapCount: 0,
    intradaySum: 0,
    intradayCount: 0,
  }));

  const vixMap = new Map<VolatilityRegime, { count: number; correct: number; dirCount: number }>();
  const eventMap = new Map<string, { count: number; correct: number; dirCount: number }>();

  for (const r of evaluated) {
    const s = r.premarketScore!;
    const predDir =
      s >= config.sentimentBrackets.positiveMin
        ? "BULLISH"
        : s <= config.sentimentBrackets.negativeMax
          ? "BEARISH"
          : "FLAT";
    const act = r.actualDirection!;

    if (act === "BULLISH") actualBullTotal += 1;
    if (act === "BEARISH") actualBearTotal += 1;

    if (predDir === "BULLISH") {
      directionalPredictedCount += 1;
      if (act === "BULLISH") {
        tpBull += 1;
        directionalCorrect += 1;
      } else if (act === "BEARISH") {
        fpBull += 1;
      }
    } else if (predDir === "BEARISH") {
      directionalPredictedCount += 1;
      if (act === "BEARISH") {
        tpBear += 1;
        directionalCorrect += 1;
      } else if (act === "BULLISH") {
        fpBear += 1;
      }
    } else {
      predNeutralOrFlat += 1;
    }

    const idx = brackets.findIndex((b) => b.match(s));
    if (idx >= 0) {
      const a = bracketAccum[idx]!;
      a.count += 1;
      if (act === "BULLISH") a.bullCount += 1;
      if (r.niftyOpen !== null && r.niftyPrevClose !== null && r.niftyPrevClose > 0) {
        a.gapSum += ((r.niftyOpen - r.niftyPrevClose) / r.niftyPrevClose) * 100;
        a.gapCount += 1;
      }
      if (r.niftyClose !== null && r.niftyOpen !== null && r.niftyOpen > 0) {
        a.intradaySum += ((r.niftyClose - r.niftyOpen) / r.niftyOpen) * 100;
        a.intradayCount += 1;
      }
    }

    const vr = vixMap.get(r.volatilityRegime) ?? { count: 0, correct: 0, dirCount: 0 };
    vr.count += 1;
    if (predDir !== "FLAT") {
      vr.dirCount += 1;
      if (predDir === act) vr.correct += 1;
    }
    vixMap.set(r.volatilityRegime, vr);

    if (r.majorEventTag && r.majorEventTag.trim()) {
      const ev = eventMap.get(r.majorEventTag) ?? { count: 0, correct: 0, dirCount: 0 };
      ev.count += 1;
      if (predDir !== "FLAT") {
        ev.dirCount += 1;
        if (predDir === act) ev.correct += 1;
      }
      eventMap.set(r.majorEventTag, ev);
    }
  }

  return {
    totalRecordedDays: records.length,
    evaluatedDays: evaluated.length,
    pendingDays,
    minSampleSizeForSignificance,
    statisticallySignificant: evaluated.length >= minSampleSizeForSignificance,
    sufficiencyNote:
      evaluated.length === 0
        ? "No finalized live trading days recorded yet. Historical accuracy cannot be claimed until live daily pre-market scores and 15:30 IST outcomes accumulate."
        : evaluated.length < minSampleSizeForSignificance
          ? `Only ${evaluated.length}/${minSampleSizeForSignificance} finalized sessions recorded so far; treat empirical metrics as preliminary.`
          : `Validated across ${evaluated.length} recorded sessions with finalized market outcomes.`,
    directionalAccuracyPct:
      directionalPredictedCount > 0
        ? round((directionalCorrect / directionalPredictedCount) * 100, 1)
        : null,
    bullishPrecisionPct: tpBull + fpBull > 0 ? round((tpBull / (tpBull + fpBull)) * 100, 1) : null,
    bullishRecallPct: actualBullTotal > 0 ? round((tpBull / actualBullTotal) * 100, 1) : null,
    bearishPrecisionPct: tpBear + fpBear > 0 ? round((tpBear / (tpBear + fpBear)) * 100, 1) : null,
    bearishRecallPct: actualBearTotal > 0 ? round((tpBear / actualBearTotal) * 100, 1) : null,
    confusionMatrix: {
      predictedBullishActualBullish: tpBull,
      predictedBullishActualBearish: fpBull,
      predictedBearishActualBullish: fpBear,
      predictedBearishActualBearish: tpBear,
      predictedNeutralOrFlat: predNeutralOrFlat,
    },
    calibrationByBracket: bracketAccum.map((a) => ({
      bracket: a.bracket,
      count: a.count,
      actualBullishPct: a.count > 0 ? round((a.bullCount / a.count) * 100, 1) : null,
      avgOpenGapPct: a.gapCount > 0 ? round(a.gapSum / a.gapCount, 2) : null,
      avgIntradayReturnPct: a.intradayCount > 0 ? round(a.intradaySum / a.intradayCount, 2) : null,
    })),
    performanceByVixRegime: (["LOW", "ELEVATED", "HIGH", "UNAVAILABLE"] as VolatilityRegime[]).map(
      (regime) => {
        const v = vixMap.get(regime);
        return {
          regime,
          count: v?.count ?? 0,
          directionalAccuracyPct:
            v && v.dirCount > 0 ? round((v.correct / v.dirCount) * 100, 1) : null,
        };
      },
    ),
    performanceByEventTag: [...eventMap.entries()].map(([eventTag, ev]) => ({
      eventTag,
      count: ev.count,
      directionalAccuracyPct: ev.dirCount > 0 ? round((ev.correct / ev.dirCount) * 100, 1) : null,
    })),
  };
}

export interface PremarketTelegramGainer {
  symbol: string;
  name: string;
  sector?: string;
  price: number;
  changePct: number;
}

export interface PremarketTelegramInput {
  schedule: PremarketScheduleState;
  globalMarkets: {
    giftNifty: IndexQuotePoint;
    asianIndices: IndexQuotePoint[];
    usIndices: IndexQuotePoint[];
    usSessionText: string;
  };
  indianMarkets: {
    nifty: IndexQuotePoint;
    bankNifty: IndexQuotePoint;
    indiaVix: IndexQuotePoint;
  };
  breadth: NseBreadthSnapshot;
  sentiment: PremarketSentimentResult;
  overnightEvents?: OvernightGlobalEvent[];
}

function escapeTgHtml(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtSignedTgPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "Unavailable";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function fmtTgPts(v: number | null | undefined, dp = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return v.toLocaleString("en-IN", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

/**
 * Pure Telegram HTML formatter for Pre-Market Intelligence Prediction & Analysis
 * (dispatched daily before 09:15 IST and via /premarket command).
 */
export function formatPremarketTelegramHtml(
  snapshot: PremarketTelegramInput,
  topGainers: PremarketTelegramGainer[] = [],
  dashboardUrl = "https://www.investiqq.me/desktop",
): string {
  const { schedule, globalMarkets, indianMarkets, breadth, sentiment, overnightEvents } = snapshot;

  const dirEmoji =
    sentiment.score === null
      ? "⚪"
      : sentiment.score >= 60
        ? "🟢🟢"
        : sentiment.score >= 25
          ? "🟢"
          : sentiment.score <= -60
            ? "🔴🔴"
            : sentiment.score <= -25
              ? "🔴"
              : "🟡";

  const scoreStr =
    sentiment.score !== null
      ? `${sentiment.score >= 0 ? "+" : ""}${sentiment.score.toFixed(1)} / 100`
      : "Unavailable";

  const gift = globalMarkets.giftNifty;
  const giftLine =
    gift.status === "OK" && gift.price !== null
      ? `${fmtTgPts(gift.price, 1)} (<b>${fmtSignedTgPct(gift.changePct)}</b>)`
      : "Unavailable";

  const validAsia = globalMarkets.asianIndices.filter(
    (x) => x.status === "OK" && x.changePct !== null,
  );
  const asiaLine =
    validAsia.length > 0
      ? validAsia
          .slice(0, 3)
          .map((x) => `${escapeTgHtml(x.name.split(" ")[0])} ${fmtSignedTgPct(x.changePct)}`)
          .join(" · ")
      : "Unavailable";

  const validUs = globalMarkets.usIndices.filter(
    (x) => (x.status === "OK" || x.freshnessStatus === "LAST_CLOSE") && x.changePct !== null,
  );
  const usLine =
    validUs.length > 0
      ? validUs
          .filter((x) => x.id !== "NASDAQ_100")
          .slice(0, 3)
          .map(
            (x) =>
              `${escapeTgHtml(x.name.replace(" Industrial", ""))} <b>${fmtSignedTgPct(x.changePct)}</b>`,
          )
          .join(" · ")
      : "Unavailable";

  const vix = indianMarkets.indiaVix;
  const vixLine =
    vix.status === "OK" && vix.price !== null
      ? `<b>${vix.price.toFixed(2)}</b> (${fmtSignedTgPct(vix.changePct)}) · <b>${sentiment.volatilityRegime}</b> · ${sentiment.volatilityDampener.toFixed(2)}x risk damper`
      : `Unavailable (${sentiment.volatilityDampener.toFixed(2)}x conservative damper)`;

  const breadthLine =
    breadth.status === "OK" && breadth.advances !== null && breadth.declines !== null
      ? `<b>${breadth.advances}</b> Adv / <b>${breadth.declines}</b> Dec (A/D ${escapeTgHtml(breadth.advanceDeclineRatioDisplay)}, ${escapeTgHtml(breadth.sessionType.replace(/_/g, " "))})`
      : escapeTgHtml(breadth.note ?? "Awaiting NSE 09:08 IST pre-open equilibrium");

  const lines: string[] = [
    `🌅 <b>InvestIQ — Pre-Market Prediction &amp; Analysis</b>`,
    `<i>${escapeTgHtml(schedule.istDateStr)} · ${escapeTgHtml(schedule.istTimeStr)} IST · ${escapeTgHtml(schedule.phaseLabel)}</i>`,
    ``,
    `${dirEmoji} <b>OUTLOOK: ${escapeTgHtml(sentiment.classification.toUpperCase())} (${escapeTgHtml(scoreStr)})</b>`,
    `• Expected Opening Bias: <b>${escapeTgHtml(sentiment.expectedDirection.replace(/_/g, " "))}</b>`,
    `• Evidence Confidence: <b>${sentiment.confidence}%</b> · Coverage: <b>${sentiment.dataCoveragePct}%</b>`,
    ``,
    `🌍 <b>GLOBAL &amp; DOMESTIC DRIVERS</b>`,
    `• <b>Gift Nifty</b>: ${giftLine}`,
    `• <b>Asian Markets</b>: ${asiaLine}`,
    `• <b>US Close</b>: ${usLine}`,
    `• <b>India VIX (Risk Filter)</b>: ${vixLine}`,
    `• <b>NSE Breadth</b>: ${breadthLine}`,
  ];

  if (sentiment.supportingReasons.length > 0) {
    lines.push(``, `✅ <b>SUPPORTING CUES</b>`);
    for (const r of sentiment.supportingReasons.slice(0, 3)) {
      lines.push(`• ${escapeTgHtml(r)}`);
    }
  }

  if (sentiment.conflictingSignals.length > 0) {
    lines.push(``, `⚠️ <b>RISKS &amp; CONFLICTS</b>`);
    for (const c of sentiment.conflictingSignals.slice(0, 3)) {
      lines.push(`• ${escapeTgHtml(c)}`);
    }
  }

  const keyEvents = (overnightEvents ?? []).slice(0, 2);
  if (keyEvents.length > 0) {
    lines.push(``, `📰 <b>OVERNIGHT CATALYSTS</b>`);
    for (const ev of keyEvents) {
      lines.push(`• ${escapeTgHtml(ev.headline)} <i>(${escapeTgHtml(ev.source)})</i>`);
    }
  }

  if (topGainers.length > 0) {
    lines.push(``, `🚀 <b>TOP PREVIOUS-CLOSE MOVERS</b>`);
    topGainers.slice(0, 5).forEach((g, idx) => {
      const sign = g.changePct >= 0 ? "+" : "";
      lines.push(
        `${idx + 1}. <code>${escapeTgHtml(g.symbol)}</code> ₹${fmtTgPts(g.price, 2)} (<b>${sign}${g.changePct.toFixed(2)}%</b>)${g.sector ? ` · ${escapeTgHtml(g.sector)}` : ""}`,
      );
    });
  }

  lines.push(
    ``,
    `⏱ <i>Opening Volatility Window: 09:15–09:45 IST (no blind pre-9:45 F&amp;O chase). Live dashboard:</i> ${escapeTgHtml(dashboardUrl)}`,
    `<i>Research bias only (not guaranteed / not investment advice).</i>`,
  );

  return lines.join("\n");
}
