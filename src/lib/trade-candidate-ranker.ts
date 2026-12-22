/**
 * Trade Candidate Generation, Multi-Criteria Ranking & Risk Management Engine (Phase 7 & 8)
 *
 * Implements:
 * 1. Candidate Generation from verified live option chain contracts
 * 2. Greeks & Scenario Payoff integration (net of brokerage, STT, GST, slippage)
 * 3. Hard Risk Gates (Capital preservation, lot limits, spread caps, expiry-day decay, staleness)
 * 4. Deterministic Ranking by Risk-Adjusted Expectancy
 * 5. Explicit NO TRADE decision state when criteria or risk gates fail
 * 6. Paper Trading Execution Support
 */

import type {
  NormalizedOptionChain,
  NormalizedOptionRow,
} from "./options-data-provider.server.ts";
import { calculateTradeScore, type TradeScoringInput } from "./trade-scoring-service.ts";
import { detectMarketRegime, type RegimeDetectionResult } from "./regime-detection.ts";
import {
  simulateStrategyScenarios,
  type OptionLeg,
  type StrategyScenarioReport,
} from "./scenario-simulator.ts";
import type { RealizedStrategyPerformance } from "./strategy-backtest.ts";

export type StrategyType = "LONG_CALL" | "LONG_PUT" | "BULL_CALL_SPREAD" | "BEAR_PUT_SPREAD";

export interface CandidateLeg {
  strike: number;
  type: "CE" | "PE";
  action: "BUY" | "SELL";
  price: number;
  bid: number | null;
  ask: number | null;
  spreadPct: number | null;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  iv: number;
}

export interface CandidateDataProvenance {
  dataSource: string;
  provider: string;
  freshnessStatus: string;
  quoteAgeSec: number | null;
  isSimulated: boolean;
  technicalSource: "REAL_CANDLES" | "UNAVAILABLE";
  sessionPhase: string;
}

export interface TradeCandidate {
  id: string;
  rank: number;
  instrument: string;
  expiry: string;
  strategy: StrategyType;
  direction: "BULLISH" | "BEARISH";
  title: string;
  summary: string;
  legs: CandidateLeg[];
  entryPremium: number; // Net premium per unit
  recommendedLots: number;
  totalDebitRequired: number; // For recommended lots * lotSize
  maxRiskAmount: number; // Max ₹/$ at stop-loss risk
  entryRange: { min: number; max: number };
  target1: number;
  target2: number;
  stopLoss: number;
  trailingSlStep: number;
  riskRewardRatio: number;
  /** Equal-weight mean net P&L across hypothetical stress scenarios (NOT a statistical expected EV). */
  scenarioMeanNetPnl: number;
  /** Suppressed (`null`): equal-weight stress mean cannot be reported as empirical Expected Net P&L. */
  expectedNetPnl: number | null;
  /** Suppressed (`null`): directional heuristic cannot be reported as calibrated PoP without OOS validation. */
  calibratedPopPct: number | null;
  isPopCalibrated: false;
  empiricalClaimsSuppressed: true;
  empiricalSuppressionReason: string;
  spreadPct: number | null;
  compositeScore: number;
  dataCoveragePct: number;
  aggregateGreeks: {
    netDelta: number;
    netGamma: number;
    netThetaPerDay: number;
    netVegaPerPoint: number;
  };
  supportingEvidence: string[];
  opposingRisks: string[];
  invalidationTriggers: string[];
  riskGateChecks: {
    passed: boolean;
    checks: Array<{ name: string; passed: boolean; message: string }>;
  };
  dataProvenance: CandidateDataProvenance;
  scenarioSimulation: StrategyScenarioReport;
  timestamp: string;
}

export interface NoTradeDecision {
  isNoTrade: true;
  reasonCode:
    | "LOW_EDGE_CONFLUENCE"
    | "HIGH_EVENT_RISK"
    | "RANGE_BOUND_CHOP"
    | "EXPIRY_THETA_DECAY_TRAP"
    | "EXCESSIVE_SPREAD"
    | "DATA_STALE_OR_INSUFFICIENT"
    | "MARKET_CLOSED"
    | "RISK_BUDGET_EXCEEDED";
  headline: string;
  summary: string;
  evidence: string[];
  marketRegime: string;
  capitalPreservationMessage: string;
  reevaluationTriggers: string[];
  timestamp: string;
}

export interface RiskConstraintsConfig {
  accountCapital: number; // e.g. ₹30,000
  maxRiskPerTradePct: number; // e.g. 2.0%
  maxLotsAllowed: number; // e.g. 10
  maxBidAskSpreadPct: number; // e.g. 1.5%
  maxAllowedStalenessSec: number; // e.g. 180s
  minCompositeScoreThreshold: number; // e.g. 60
  disallowOtmOnExpiryAfternoon: boolean; // default true
  /** Fail closed on delayed feeds (e.g., 15m CBOE feed) unless explicitly opted in. */
  disallowDelayedForExecution?: boolean;
  /** Fail closed when legs lack a valid two-sided bid/ask quote. */
  requireTwoSidedQuotes?: boolean;
}

export const DEFAULT_RISK_CONSTRAINTS: RiskConstraintsConfig = {
  accountCapital: 30000,
  maxRiskPerTradePct: 2.0,
  maxLotsAllowed: 10,
  maxBidAskSpreadPct: 1.5,
  maxAllowedStalenessSec: 180,
  minCompositeScoreThreshold: 50,
  disallowOtmOnExpiryAfternoon: true,
  disallowDelayedForExecution: true,
  requireTwoSidedQuotes: true,
};

export interface CandidateRankingContext {
  session?: {
    isMarketOpen: boolean;
    canGenerateFreshCandidates: boolean;
    phase: string;
    sessionText?: string;
    isExpiryAfternoon?: boolean;
  };
  macroSentiment?: TradeScoringInput["macroSentiment"];
  realizedPerformance?: RealizedStrategyPerformance;
  nowMs?: number;
}

export interface CandidateRankingOutput {
  instrument: string;
  spotPrice: number;
  regime: RegimeDetectionResult;
  rankedCandidates: TradeCandidate[];
  topRecommendation: TradeCandidate | null;
  noTradeDecision: NoTradeDecision | null;
  riskConstraints: RiskConstraintsConfig;
  dataProvenance: CandidateDataProvenance;
  evaluatedAt: string;
}

function normalizeIvPct(ivRaw: number | undefined): number | null {
  if (typeof ivRaw !== "number" || !Number.isFinite(ivRaw) || ivRaw <= 0) return null;
  // Provider stores decimal IV on `greeks.iv` (0.145) and percent IV on `impliedVolatility` (14.5).
  return ivRaw <= 3 ? +(ivRaw * 100).toFixed(2) : +ivRaw.toFixed(2);
}

function resolveIstHour(ms: number): number {
  const ist = new Date(ms + 330 * 60_000);
  return ist.getUTCHours();
}

function buildNoTradeResult(params: {
  instrument: string;
  spotPrice: number;
  regime: RegimeDetectionResult;
  cfg: RiskConstraintsConfig;
  provenance: CandidateDataProvenance;
  reasonCode: NoTradeDecision["reasonCode"];
  headline: string;
  summary: string;
  evidence: string[];
  triggers: string[];
  nowIso: string;
}): CandidateRankingOutput {
  return {
    instrument: params.instrument,
    spotPrice: Number.isFinite(params.spotPrice) ? params.spotPrice : 0,
    regime: params.regime,
    rankedCandidates: [],
    topRecommendation: null,
    noTradeDecision: {
      isNoTrade: true,
      reasonCode: params.reasonCode,
      headline: params.headline,
      summary: params.summary,
      evidence: params.evidence,
      marketRegime: params.regime.label,
      capitalPreservationMessage:
        "Capital preservation is prioritized. Stand aside until validated live market depth, risk limits, and strategy edge align.",
      reevaluationTriggers: params.triggers,
      timestamp: params.nowIso,
    },
    riskConstraints: params.cfg,
    dataProvenance: params.provenance,
    evaluatedAt: params.nowIso,
  };
}

function inspectChainLegs(
  legs: OptionLeg[],
  rows: NormalizedOptionRow[],
): {
  validQuotes: boolean;
  crossedMarket: boolean;
  twoSidedAvailable: boolean;
  worstSpreadPct: number | null;
  legDetails: Array<{ bid: number | null; ask: number | null; spreadPct: number | null }>;
  errorReason: string | null;
} {
  const rowMap = new Map<number, NormalizedOptionRow>();
  for (const r of rows) rowMap.set(r.strike, r);

  let validQuotes = true;
  let crossedMarket = false;
  let twoSidedAvailable = true;
  let worstSpreadPct: number | null = null;
  let errorReason: string | null = null;
  const legDetails: Array<{ bid: number | null; ask: number | null; spreadPct: number | null }> = [];

  for (const leg of legs) {
    const row = rowMap.get(leg.strike);
    const side = row ? (leg.type === "CE" ? row.ce : row.pe) : undefined;
    const bid = side?.bid ?? null;
    const ask = side?.ask ?? null;

    if (!Number.isFinite(leg.entryPrice) || leg.entryPrice <= 0 || !Number.isFinite(leg.iv) || leg.iv <= 0) {
      validQuotes = false;
      errorReason = `Missing or invalid premium/IV on ${leg.strike} ${leg.type}.`;
    }

    if (bid !== null && ask !== null && bid > 0 && ask > 0) {
      if (bid > ask) {
        crossedMarket = true;
        validQuotes = false;
        errorReason = `Crossed bid/ask quote (${bid} > ${ask}) on ${leg.strike} ${leg.type}.`;
        legDetails.push({ bid, ask, spreadPct: null });
        continue;
      }
      const mid = (bid + ask) / 2;
      const sp = mid > 0 ? +(((ask - bid) / mid) * 100).toFixed(2) : null;
      if (sp !== null && (worstSpreadPct === null || sp > worstSpreadPct)) {
        worstSpreadPct = sp;
      }
      legDetails.push({ bid, ask, spreadPct: sp });
    } else {
      twoSidedAvailable = false;
      legDetails.push({ bid, ask, spreadPct: null });
    }
  }

  return { validQuotes, crossedMarket, twoSidedAvailable, worstSpreadPct, legDetails, errorReason };
}

/**
 * Generate, evaluate, and rank candidate options strategies with fail-closed gates.
 */
export function rankTradeCandidates(
  instrument: string,
  chain: NormalizedOptionChain,
  spotPrice: number,
  changePct: number,
  lotSize: number,
  macroSentimentScore = 50,
  highImpactEventsCount = 0,
  riskConfig: Partial<RiskConstraintsConfig> = {},
  technicals?: TradeScoringInput["technical"],
  context?: CandidateRankingContext,
): CandidateRankingOutput {
  const cfg: RiskConstraintsConfig = { ...DEFAULT_RISK_CONSTRAINTS, ...riskConfig };
  const nowMs = context?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const strikes = Array.isArray(chain?.strikes) ? chain.strikes : [];
  const rawProviderTs =
    typeof chain?.providerTimestamp === "number" &&
    Number.isFinite(chain.providerTimestamp) &&
    chain.providerTimestamp > 0
      ? chain.providerTimestamp
      : null;
  const rawRetrievedTs =
    typeof chain?.retrievedAt === "number" &&
    Number.isFinite(chain.retrievedAt) &&
    chain.retrievedAt > 0
      ? chain.retrievedAt
      : null;
  // Use the older timestamp when both exist so caching old quotes does not hide staleness.
  const effectiveQuoteTs =
    rawProviderTs !== null && rawRetrievedTs !== null
      ? Math.min(rawProviderTs, rawRetrievedTs)
      : (rawProviderTs ?? rawRetrievedTs);
  const quoteAgeSec =
    effectiveQuoteTs !== null ? Math.max(0, Math.round((nowMs - effectiveQuoteTs) / 1000)) : null;

  const hasCompleteRealTechnicals =
    technicals !== undefined &&
    technicals.simulated !== true &&
    typeof technicals.ema9 === "number" &&
    Number.isFinite(technicals.ema9) &&
    technicals.ema9 > 0 &&
    typeof technicals.ema21 === "number" &&
    Number.isFinite(technicals.ema21) &&
    technicals.ema21 > 0 &&
    typeof technicals.rsi === "number" &&
    Number.isFinite(technicals.rsi);

  const techAgeSec =
    technicals?.dataTimestamp !== undefined &&
    Number.isFinite(technicals.dataTimestamp) &&
    technicals.dataTimestamp > 0
      ? Math.max(0, Math.round((nowMs - technicals.dataTimestamp) / 1000))
      : null;
  const isTechnicalStale =
    technicals?.stale === true ||
    (techAgeSec !== null && techAgeSec > cfg.maxAllowedStalenessSec);

  const sessionPhase = context?.session?.phase ?? (chain.freshnessStatus === "MARKET_CLOSED" ? "CLOSED" : "UNSPECIFIED");
  const provenance: CandidateDataProvenance = {
    dataSource: chain?.dataSource ?? "unknown",
    provider: chain?.provider ?? "unknown",
    freshnessStatus: chain?.freshnessStatus ?? "STALE",
    quoteAgeSec,
    isSimulated: Boolean(chain?.isSimulated),
    technicalSource: hasCompleteRealTechnicals && !isTechnicalStale ? "REAL_CANDLES" : "UNAVAILABLE",
    sessionPhase,
  };

  const atmStrikeRow = strikes.find((s) => s.isAtm);
  const atmIvRaw =
    atmStrikeRow?.ce?.impliedVolatility && atmStrikeRow.ce.impliedVolatility > 0
      ? atmStrikeRow.ce.impliedVolatility
      : normalizeIvPct(atmStrikeRow?.ce?.greeks?.iv) ?? undefined;

  // 1. Detect deterministic market regime without fabricating missing indicators
  const regime = detectMarketRegime({
    instrument,
    spotPrice: Number.isFinite(spotPrice) && spotPrice > 0 ? spotPrice : 0,
    changePct,
    ema9: hasCompleteRealTechnicals ? technicals?.ema9 : undefined,
    ema21: hasCompleteRealTechnicals ? technicals?.ema21 : undefined,
    vwap: hasCompleteRealTechnicals ? technicals?.vwap : undefined,
    rsi: hasCompleteRealTechnicals ? technicals?.rsi : undefined,
    atmIv: atmIvRaw,
    pcr: chain?.pcr > 0 ? chain.pcr : undefined,
    highImpactEventsCount,
  });

  // 2. Fail-closed pre-checks: missing, invalid, simulated, stale, delayed, closed, or missing candles
  if (!Number.isFinite(spotPrice) || spotPrice <= 0 || !Number.isFinite(lotSize) || lotSize <= 0) {
    return buildNoTradeResult({
      instrument,
      spotPrice,
      regime,
      cfg,
      provenance,
      reasonCode: "DATA_STALE_OR_INSUFFICIENT",
      headline: "NO TRADE RECOMMENDED: INVALID SPOT OR CONTRACT LOT SIZE",
      summary: "Spot price or contract lot size is missing or non-positive.",
      evidence: [
        `Observed spot: ${spotPrice}; lotSize: ${lotSize}`,
        `Source: ${provenance.provider} (${provenance.dataSource})`,
      ],
      triggers: ["Wait for valid live underlying quote and contract metadata"],
      nowIso,
    });
  }

  if (chain.isSimulated) {
    return buildNoTradeResult({
      instrument,
      spotPrice,
      regime,
      cfg,
      provenance,
      reasonCode: "DATA_STALE_OR_INSUFFICIENT",
      headline: "NO TRADE RECOMMENDED: SIMULATED OPTION CHAIN BLOCKED",
      summary:
        "The active option chain is marked SIMULATED. Trade candidate recommendations never use synthetic or model-generated quotes.",
      evidence: [
        `Provider: ${provenance.provider} (${provenance.dataSource})`,
        "Provenance flag `isSimulated: true` fails the live data integrity gate.",
      ],
      triggers: ["Connect an authorized live Upstox Market Data API feed"],
      nowIso,
    });
  }

  if (chain.unavailable || strikes.length < 5) {
    return buildNoTradeResult({
      instrument,
      spotPrice,
      regime,
      cfg,
      provenance,
      reasonCode: "DATA_STALE_OR_INSUFFICIENT",
      headline: "NO TRADE RECOMMENDED: INSUFFICIENT OPTION CHAIN DATA",
      summary:
        "The option chain is unavailable or has fewer than 5 active strikes. Liquidity and pricing cannot be validated safely.",
      evidence: [
        `Available strikes: ${strikes.length}`,
        `Source: ${provenance.provider} (${provenance.dataSource})`,
      ],
      triggers: ["Wait for full option chain feed reconnection"],
      nowIso,
    });
  }

  if (context?.session && (!context.session.isMarketOpen || !context.session.canGenerateFreshCandidates)) {
    return buildNoTradeResult({
      instrument,
      spotPrice,
      regime,
      cfg,
      provenance,
      reasonCode: "MARKET_CLOSED",
      headline: `NO TRADE RECOMMENDED: MARKET CLOSED (${context.session.phase})`,
      summary:
        context.session.sessionText ||
        "Exchange derivatives session is not active for fresh intraday entries.",
      evidence: [
        `Session phase: ${context.session.phase}`,
        `Source: ${provenance.provider} (${provenance.freshnessStatus})`,
      ],
      triggers: ["Wait for regular exchange market open (09:15 IST NSE / US regular session)"],
      nowIso,
    });
  }

  if (chain.freshnessStatus === "MARKET_CLOSED") {
    return buildNoTradeResult({
      instrument,
      spotPrice,
      regime,
      cfg,
      provenance,
      reasonCode: "MARKET_CLOSED",
      headline: "NO TRADE RECOMMENDED: MARKET SESSION CLOSED",
      summary: "Option chain reports MARKET_CLOSED freshness. Fresh trade entries are disabled.",
      evidence: [`Freshness: ${chain.freshnessStatus}`, `Provider: ${provenance.provider}`],
      triggers: ["Wait for next regular market session"],
      nowIso,
    });
  }

  const isDataStale =
    chain.stale === true ||
    chain.freshnessStatus === "STALE" ||
    quoteAgeSec === null ||
    quoteAgeSec > cfg.maxAllowedStalenessSec;
  if (isDataStale) {
    return buildNoTradeResult({
      instrument,
      spotPrice,
      regime,
      cfg,
      provenance,
      reasonCode: "DATA_STALE_OR_INSUFFICIENT",
      headline: "NO TRADE RECOMMENDED: STALE OR UNTIMESTAMPED OPTION CHAIN",
      summary:
        quoteAgeSec === null
          ? "Option chain lacked a valid provider timestamp; freshness fails closed."
          : `Option quotes are ${quoteAgeSec}s old (limit: ${cfg.maxAllowedStalenessSec}s) or flagged stale.`,
      evidence: [
        `Provider: ${provenance.provider} (${provenance.dataSource})`,
        `Freshness status: ${chain.freshnessStatus}${chain.stale ? " (cached fallback)" : ""}`,
        `Quote age: ${quoteAgeSec === null ? "missing timestamp" : `${quoteAgeSec}s`}`,
      ],
      triggers: ["Wait for fresh real-time option chain snapshot within staleness limit"],
      nowIso,
    });
  }

  if (chain.freshnessStatus === "DELAYED" && cfg.disallowDelayedForExecution !== false) {
    return buildNoTradeResult({
      instrument,
      spotPrice,
      regime,
      cfg,
      provenance,
      reasonCode: "DATA_STALE_OR_INSUFFICIENT",
      headline: "NO TRADE RECOMMENDED: DELAYED FEED BLOCKED FOR EXECUTION",
      summary:
        "The market feed is marked DELAYED. Delayed quotes cannot safely size stop-losses or live F&O entries.",
      evidence: [
        `Provider: ${provenance.provider} (${provenance.dataSource})`,
        `Freshness status: DELAYED (${quoteAgeSec ?? "?"}s lag)`,
      ],
      triggers: ["Switch to a real-time authorized feed for live trade candidates"],
      nowIso,
    });
  }

  if (!hasCompleteRealTechnicals || isTechnicalStale) {
    return buildNoTradeResult({
      instrument,
      spotPrice,
      regime,
      cfg,
      provenance,
      reasonCode: "DATA_STALE_OR_INSUFFICIENT",
      headline: "NO TRADE RECOMMENDED: REAL TECHNICAL INDICATORS UNAVAILABLE OR STALE",
      summary: isTechnicalStale
        ? "Intraday candle indicators are stale; technical confirmation cannot be verified."
        : "Real 5-minute candle indicators (EMA9, EMA21, RSI) are unavailable. No directional setup is fabricated.",
      evidence: [
        `Technical source: ${provenance.technicalSource}`,
        ...(techAgeSec !== null ? [`Candle age: ${techAgeSec}s`] : []),
      ],
      triggers: ["Wait for fresh completed intraday candles (>= 30 bars) from Upstox"],
      nowIso,
    });
  }

  const atmIndex = strikes.findIndex((s) => s.isAtm);
  const safeAtmIndex = atmIndex >= 0 ? atmIndex : Math.floor(strikes.length / 2);
  const atmStrike = strikes[safeAtmIndex];
  const otmCallStrike = strikes[Math.min(strikes.length - 1, safeAtmIndex + 1)];
  const otmPutStrike = strikes[Math.max(0, safeAtmIndex - 1)];

  const currentHourIst = resolveIstHour(nowMs);
  const isExpiryAfternoon =
    Boolean(context?.session?.isExpiryAfternoon) ||
    (Number.isFinite(chain.daysToExpiry) && chain.daysToExpiry <= 0.25 && currentHourIst >= 14);

  const resolveLegIv = (leg: { impliedVolatility?: number; greeks?: { iv?: number } }) =>
    leg.impliedVolatility && leg.impliedVolatility > 0
      ? leg.impliedVolatility
      : normalizeIvPct(leg.greeks?.iv) ?? 0;

  // 3. Formulate Candidate Strategies from verified strikes
  const rawCandidates: Array<{
    strategy: StrategyType;
    direction: "BULLISH" | "BEARISH";
    legs: OptionLeg[];
    candidateLegs: Array<Omit<CandidateLeg, "bid" | "ask" | "spreadPct">>;
    title: string;
    summary: string;
  }> = [];

  const atmCallIv = resolveLegIv(atmStrike.ce);
  const atmPutIv = resolveLegIv(atmStrike.pe);

  // Candidate 1: Long ATM Call
  rawCandidates.push({
    strategy: "LONG_CALL",
    direction: "BULLISH",
    legs: [
      {
        id: `leg-ce-${atmStrike.strike}`,
        strike: atmStrike.strike,
        type: "CE",
        action: "BUY",
        quantity: lotSize,
        entryPrice: atmStrike.ce.ltp,
        currentPrice: atmStrike.ce.ltp,
        iv: atmCallIv,
      },
    ],
    candidateLegs: [
      {
        strike: atmStrike.strike,
        type: "CE",
        action: "BUY",
        price: atmStrike.ce.ltp,
        delta: atmStrike.ce.greeks.delta,
        gamma: atmStrike.ce.greeks.gamma,
        theta: atmStrike.ce.greeks.thetaPerDay,
        vega: atmStrike.ce.greeks.vegaPerPoint,
        iv: atmCallIv,
      },
    ],
    title: `${instrument} ATM Call Buy (${atmStrike.strike} CE)`,
    summary: "Directional long gamma setup capturing spot momentum and upward trend continuation.",
  });

  // Candidate 2: Long ATM Put
  rawCandidates.push({
    strategy: "LONG_PUT",
    direction: "BEARISH",
    legs: [
      {
        id: `leg-pe-${atmStrike.strike}`,
        strike: atmStrike.strike,
        type: "PE",
        action: "BUY",
        quantity: lotSize,
        entryPrice: atmStrike.pe.ltp,
        currentPrice: atmStrike.pe.ltp,
        iv: atmPutIv,
      },
    ],
    candidateLegs: [
      {
        strike: atmStrike.strike,
        type: "PE",
        action: "BUY",
        price: atmStrike.pe.ltp,
        delta: atmStrike.pe.greeks.delta,
        gamma: atmStrike.pe.greeks.gamma,
        theta: atmStrike.pe.greeks.thetaPerDay,
        vega: atmStrike.pe.greeks.vegaPerPoint,
        iv: atmPutIv,
      },
    ],
    title: `${instrument} ATM Put Buy (${atmStrike.strike} PE)`,
    summary:
      "Directional short-delta setup capturing intraday breakdown below VWAP and bearish follow-through.",
  });

  // Candidate 3: Bull Call Spread (Buy ATM Call, Sell OTM Call)
  if (otmCallStrike && otmCallStrike.strike > atmStrike.strike) {
    const otmCallIv = resolveLegIv(otmCallStrike.ce);
    rawCandidates.push({
      strategy: "BULL_CALL_SPREAD",
      direction: "BULLISH",
      legs: [
        {
          id: `bcs-buy-${atmStrike.strike}`,
          strike: atmStrike.strike,
          type: "CE",
          action: "BUY",
          quantity: lotSize,
          entryPrice: atmStrike.ce.ltp,
          currentPrice: atmStrike.ce.ltp,
          iv: atmCallIv,
        },
        {
          id: `bcs-sell-${otmCallStrike.strike}`,
          strike: otmCallStrike.strike,
          type: "CE",
          action: "SELL",
          quantity: lotSize,
          entryPrice: otmCallStrike.ce.ltp,
          currentPrice: otmCallStrike.ce.ltp,
          iv: otmCallIv,
        },
      ],
      candidateLegs: [
        {
          strike: atmStrike.strike,
          type: "CE",
          action: "BUY",
          price: atmStrike.ce.ltp,
          delta: atmStrike.ce.greeks.delta,
          gamma: atmStrike.ce.greeks.gamma,
          theta: atmStrike.ce.greeks.thetaPerDay,
          vega: atmStrike.ce.greeks.vegaPerPoint,
          iv: atmCallIv,
        },
        {
          strike: otmCallStrike.strike,
          type: "CE",
          action: "SELL",
          price: otmCallStrike.ce.ltp,
          delta: otmCallStrike.ce.greeks.delta,
          gamma: otmCallStrike.ce.greeks.gamma,
          theta: otmCallStrike.ce.greeks.thetaPerDay,
          vega: otmCallStrike.ce.greeks.vegaPerPoint,
          iv: otmCallIv,
        },
      ],
      title: `${instrument} Bull Call Spread (${atmStrike.strike} CE / ${otmCallStrike.strike} CE)`,
      summary:
        "Defined-risk vertical debit spread mitigating theta decay and capping volatility exposure.",
    });
  }

  // Candidate 4: Bear Put Spread (Buy ATM Put, Sell OTM Put)
  if (otmPutStrike && otmPutStrike.strike < atmStrike.strike) {
    const otmPutIv = resolveLegIv(otmPutStrike.pe);
    rawCandidates.push({
      strategy: "BEAR_PUT_SPREAD",
      direction: "BEARISH",
      legs: [
        {
          id: `bps-buy-${atmStrike.strike}`,
          strike: atmStrike.strike,
          type: "PE",
          action: "BUY",
          quantity: lotSize,
          entryPrice: atmStrike.pe.ltp,
          currentPrice: atmStrike.pe.ltp,
          iv: atmPutIv,
        },
        {
          id: `bps-sell-${otmPutStrike.strike}`,
          strike: otmPutStrike.strike,
          type: "PE",
          action: "SELL",
          quantity: lotSize,
          entryPrice: otmPutStrike.pe.ltp,
          currentPrice: otmPutStrike.pe.ltp,
          iv: otmPutIv,
        },
      ],
      candidateLegs: [
        {
          strike: atmStrike.strike,
          type: "PE",
          action: "BUY",
          price: atmStrike.pe.ltp,
          delta: atmStrike.pe.greeks.delta,
          gamma: atmStrike.pe.greeks.gamma,
          theta: atmStrike.pe.greeks.thetaPerDay,
          vega: atmStrike.pe.greeks.vegaPerPoint,
          iv: atmPutIv,
        },
        {
          strike: otmPutStrike.strike,
          type: "PE",
          action: "SELL",
          price: otmPutStrike.pe.ltp,
          delta: otmPutStrike.pe.greeks.delta,
          gamma: otmPutStrike.pe.greeks.gamma,
          theta: otmPutStrike.pe.greeks.thetaPerDay,
          vega: otmPutStrike.pe.greeks.vegaPerPoint,
          iv: otmPutIv,
        },
      ],
      title: `${instrument} Bear Put Spread (${atmStrike.strike} PE / ${otmPutStrike.strike} PE)`,
      summary:
        "Defined-risk vertical debit spread with reduced vega sensitivity and limited downside capital risk.",
    });
  }

  // 4. Evaluate Each Candidate with Scenario Simulator, Real Spreads & Hard Risk Gates
  const evaluatedCandidates: TradeCandidate[] = [];
  let spreadGateFailureCount = 0;
  let budgetGateFailureCount = 0;
  let quoteIntegrityFailureCount = 0;

  for (const raw of rawCandidates) {
    const legInspection = inspectChainLegs(raw.legs, strikes);
    const scenarioSim = simulateStrategyScenarios(
      raw.title,
      raw.legs,
      spotPrice,
      chain.daysToExpiry,
      lotSize,
    );

    const buyTotal = raw.legs
      .filter((l) => l.action === "BUY")
      .reduce((sum, l) => sum + l.entryPrice, 0);
    const sellTotal = raw.legs
      .filter((l) => l.action === "SELL")
      .reduce((sum, l) => sum + l.entryPrice, 0);
    const debitPositive = buyTotal - sellTotal > 0;
    const netPremium = Math.max(0.05, +(buyTotal - sellTotal).toFixed(2));

    const entryMin = +(netPremium * 0.98).toFixed(2);
    const entryMax = +(netPremium * 1.02).toFixed(2);
    const stopLoss = +(netPremium * 0.8).toFixed(2); // Hard 20% premium stop loss
    const target1 = +(netPremium * 1.3).toFixed(2); // 1.5R target
    const target2 = +(netPremium * 1.5).toFixed(2); // 2.5R target
    const trailingStep = +(netPremium * 0.05).toFixed(2);

    const riskPerUnit = +(netPremium - stopLoss).toFixed(2);
    const rewardPerUnit = +(target1 - netPremium).toFixed(2);
    const riskReward = riskPerUnit > 0 ? +(rewardPerUnit / riskPerUnit).toFixed(2) : 1.5;

    // Strict Position Sizing & Risk Budget Check (never silently force 1 lot over budget)
    const maxRiskBudget = (cfg.accountCapital * cfg.maxRiskPerTradePct) / 100;
    const riskPerLot = riskPerUnit * lotSize;
    const rawLots = riskPerLot > 0 ? Math.floor(maxRiskBudget / riskPerLot) : 0;
    const recommendedLots = Math.min(cfg.maxLotsAllowed, rawLots);
    const effectiveLots = Math.max(1, recommendedLots); // used only for non-zero scenario telemetry
    const totalDebitRequired = +(netPremium * lotSize * recommendedLots).toFixed(2);
    const maxRiskAmount = +(riskPerLot * recommendedLots).toFixed(2);
    const singleLotCost = +(netPremium * lotSize).toFixed(2);
    const passesBudget =
      rawLots >= 1 &&
      maxRiskAmount <= maxRiskBudget * 1.001 &&
      totalDebitRequired <= cfg.accountCapital;

    const firstLegIvPct = raw.candidateLegs[0]?.iv ?? 0;
    const firstLegIvDec = firstLegIvPct > 0 ? firstLegIvPct / 100 : undefined;

    // 7-Factor Score using ONLY verified inputs (no fabricated technicals, spread, headlines, or performance)
    const scoreResult = calculateTradeScore({
      instrument,
      spotPrice,
      changePct,
      intendedDirection: raw.direction === "BULLISH" ? "CALL" : "PUT",
      nowMs,
      technical: {
        rsi: technicals?.rsi,
        ema9: technicals?.ema9,
        ema21: technicals?.ema21,
        vwap: technicals?.vwap,
        supertrendBullish: technicals?.supertrendBullish,
        dataTimestamp: technicals?.dataTimestamp ?? effectiveQuoteTs ?? undefined,
        simulated: false,
        stale: isTechnicalStale,
      },
      greeks:
        firstLegIvDec !== undefined && legInspection.validQuotes
          ? {
              delta: scenarioSim.aggregateGreeks.netDelta / (lotSize * 1),
              gamma: scenarioSim.aggregateGreeks.netGamma / (lotSize * 1),
              thetaPerDay: scenarioSim.aggregateGreeks.netThetaPerDay / (lotSize * 1),
              vegaPerPoint: scenarioSim.aggregateGreeks.netVegaPerPoint / (lotSize * 1),
              iv: firstLegIvDec,
              daysToExpiry: chain.daysToExpiry,
              strike: raw.candidateLegs[0]?.strike ?? spotPrice,
              isAtm: true,
              dataTimestamp: effectiveQuoteTs ?? undefined,
              simulated: Boolean(chain.isSimulated),
              stale: isDataStale,
            }
          : undefined,
      openInterest: {
        pcr: chain.pcr,
        maxPainStrike: chain.maxPainStrike,
        callOiChangeTotal: chain.totalCallOi,
        putOiChangeTotal: chain.totalPutOi,
        dataTimestamp: effectiveQuoteTs ?? undefined,
        simulated: Boolean(chain.isSimulated),
        stale: isDataStale,
      },
      macroSentiment: context?.macroSentiment
        ? context.macroSentiment
        : Number.isFinite(macroSentimentScore) && highImpactEventsCount !== undefined
          ? {
              sentimentScore:
                macroSentimentScore > 1 || macroSentimentScore < -1
                  ? +((macroSentimentScore - 50) / 50).toFixed(3)
                  : macroSentimentScore,
              highImpactEventsCount,
              dataTimestamp: effectiveQuoteTs ?? undefined,
            }
          : undefined,
      liquidity:
        legInspection.worstSpreadPct !== null
          ? {
              bidAskSpreadPct: legInspection.worstSpreadPct,
              avgLotVolume: raw.legs[0]?.strike
                ? strikes.find((r) => r.strike === raw.legs[0].strike)?.[
                    raw.legs[0].type === "CE" ? "ce" : "pe"
                  ].volume
                : undefined,
              dataTimestamp: effectiveQuoteTs ?? undefined,
              simulated: Boolean(chain.isSimulated),
              stale: isDataStale,
            }
          : undefined,
      performance:
        context?.realizedPerformance && context.realizedPerformance.available
          ? {
              winRatePct: context.realizedPerformance.winRatePct,
              profitFactor: context.realizedPerformance.profitFactor,
              sampleSignalsCount: context.realizedPerformance.sampleSignalsCount,
            }
          : undefined,
      session: context?.session,
    });

    // Hard Risk Gate Checks (Never overridden by high score)
    const riskGateChecks: Array<{ name: string; passed: boolean; message: string }> = [];

    // Gate 1: Data Freshness & Quote Validity
    const quotesOk = legInspection.validQuotes && debitPositive && !legInspection.crossedMarket;
    if (!quotesOk) quoteIntegrityFailureCount++;
    riskGateChecks.push({
      name: "Quote Integrity & Data Freshness",
      passed: !isDataStale && quotesOk,
      message: !quotesOk
        ? legInspection.errorReason || "Invalid leg premium, IV, or negative spread debit"
        : `Market quotes verified within threshold (${quoteAgeSec}s old)`,
    });

    // Gate 2: Expiry Day Theta Trap Check
    const isOtmLong = raw.strategy === "LONG_CALL" || raw.strategy === "LONG_PUT";
    const failsExpiryTrap = cfg.disallowOtmOnExpiryAfternoon && isExpiryAfternoon && isOtmLong;
    riskGateChecks.push({
      name: "Expiry Day Volatility Guard",
      passed: !failsExpiryTrap,
      message: failsExpiryTrap
        ? "Expiry day afternoon: Rapid theta decay makes naked option purchases hazardous"
        : "Expiry decay profile within acceptable bounds",
    });

    // Gate 3: Real Bid-Ask Spread & Two-Sided Liquidity Check
    const requireTwoSided = cfg.requireTwoSidedQuotes !== false;
    const spreadPct = legInspection.worstSpreadPct;
    const passesSpread =
      spreadPct !== null
        ? spreadPct <= cfg.maxBidAskSpreadPct
        : !requireTwoSided;
    if (!passesSpread) spreadGateFailureCount++;
    riskGateChecks.push({
      name: "Liquidity & Bid-Ask Spread",
      passed: passesSpread,
      message:
        spreadPct === null
          ? requireTwoSided
            ? "Two-sided bid/ask quote unavailable; liquidity cannot be verified"
            : "Two-sided quote missing (permissive override)"
          : passesSpread
            ? `Spread at ${spreadPct}% satisfies execution standard (<= ${cfg.maxBidAskSpreadPct}%)`
            : `Spread at ${spreadPct}% exceeds safety threshold (${cfg.maxBidAskSpreadPct}%)`,
    });

    // Gate 4: Risk Budget & Capital Affordability
    if (!passesBudget) budgetGateFailureCount++;
    riskGateChecks.push({
      name: "Capital & Risk Budget",
      passed: passesBudget,
      message: passesBudget
        ? `1-${effectiveLots} lot risk ₹${maxRiskAmount.toFixed(0)} fits ₹${maxRiskBudget.toFixed(0)} (${cfg.maxRiskPerTradePct}% of ₹${cfg.accountCapital})`
        : rawLots < 1
          ? `Single-lot SL risk (₹${riskPerLot.toFixed(0)}) exceeds max risk budget (₹${maxRiskBudget.toFixed(0)})`
          : `Debit required (₹${singleLotCost.toFixed(0)}) exceeds capital constraints`,
    });

    // Gate 5: Directional Regime Suitability
    let regimeAligned = true;
    if (regime.regime === "TRENDING_BULLISH" && raw.direction === "BEARISH") regimeAligned = false;
    if (regime.regime === "TRENDING_BEARISH" && raw.direction === "BULLISH") regimeAligned = false;
    if (
      regime.regime === "RANGE_BOUND" &&
      (raw.strategy === "LONG_CALL" || raw.strategy === "LONG_PUT")
    ) {
      regimeAligned = false;
    }
    riskGateChecks.push({
      name: "Regime Alignment",
      passed: regimeAligned,
      message: regimeAligned
        ? `Strategy aligns with ${regime.label} market regime`
        : `Strategy conflicts with current ${regime.label} regime`,
    });

    // Gate 6: Quality Score Minimum & 7-Factor Risk Gate Alignment
    const scorePassed =
      scoreResult.overallScore >= cfg.minCompositeScoreThreshold && scoreResult.allHardRiskPassed;
    riskGateChecks.push({
      name: "Minimum Score & Hard Risk Gate",
      passed: scorePassed,
      message: scorePassed
        ? `Confluence Score ${scoreResult.overallScore}/100 and hard data/risk checks passed`
        : !scoreResult.allHardRiskPassed
          ? `Blocked by hard scoring risk gate: ${scoreResult.riskChecks
              .filter((r) => !r.passed && r.severity !== "INFO")
              .map((r) => r.id)
              .join(", ")}`
          : `Score ${scoreResult.overallScore}/100 below minimum threshold (${cfg.minCompositeScoreThreshold})`,
    });

    const allGatesPassed = riskGateChecks.every((c) => c.passed);

    // Non-probabilistic unweighted stress-test mean (never claim this is statistical Expected Net P&L)
    const scenarioMeanNetPnl = +(
      scenarioSim.scenarios.reduce((acc, s) => acc + s.netPnl, 0) /
      Math.max(1, scenarioSim.scenarios.length)
    ).toFixed(2);

    const isGlobal =
      ["S&P 500", "NASDAQ 100", "DOW JONES", "SP500", "NASDAQ100", "DOWJONES"].includes(
        (instrument || "").toUpperCase().replace(/\s+/g, ""),
      ) ||
      (instrument || "").toUpperCase().includes("S&P") ||
      (instrument || "").toUpperCase().includes("NASDAQ") ||
      (instrument || "").toUpperCase().includes("DOW");
    const curSymbol = isGlobal ? "$" : "₹";

    const empiricalSuppressionReason =
      "No out-of-sample calibrated option-return model or realized signal ledger is attached; calibrated PoP and statistical expected EV are suppressed.";

    const supportingEvidence: string[] = [
      `${regime.label}: Indicator structure aligns with ${raw.direction.toLowerCase()} bias`,
      `Hypothetical stress mean across equal-weighted shocks (non-probabilistic, net of est. fees): ${curSymbol}${scenarioMeanNetPnl}`,
      `Risk:Reward target 1:${riskReward} with capped 20% premium stop-loss`,
      `PCR at ${chain.pcr.toFixed(2)} and ${spreadPct !== null ? `bid/ask spread ${spreadPct}%` : "liquidity check"}`,
    ];

    const opposingRisks: string[] = [
      `Theta decay costs ${curSymbol}${Math.abs(scenarioSim.aggregateGreeks.netThetaPerDay)}/day on position carry`,
      `Implied Volatility crush could shave ~${curSymbol}${(Math.abs(scenarioSim.aggregateGreeks.netVegaPerPoint) * 3).toFixed(2)} per 3% IV drop`,
      `Empirical win probability & EV are unverified offline; stop-loss is not guaranteed across gaps`,
    ];

    const invalidationTriggers: string[] = [
      `Spot moves beyond stop-loss level (option falls to ${curSymbol}${stopLoss.toFixed(2)})`,
      `${isGlobal ? "CBOE VIX" : "India VIX"} or ATM IV contracts sharply`,
      `Regime shifts against ${raw.direction} on 5M/15M closes`,
    ];

    const dataCoveragePct = Math.round(scoreResult.dataCoverage * 100);
    const enrichedLegs: CandidateLeg[] = raw.candidateLegs.map((l, idx) => ({
      ...l,
      bid: legInspection.legDetails[idx]?.bid ?? null,
      ask: legInspection.legDetails[idx]?.ask ?? null,
      spreadPct: legInspection.legDetails[idx]?.spreadPct ?? null,
    }));

    evaluatedCandidates.push({
      id: `candidate-${raw.strategy.toLowerCase()}-${nowMs}`,
      rank: 1,
      instrument,
      expiry: chain.expiryDate,
      strategy: raw.strategy,
      direction: raw.direction,
      title: raw.title,
      summary: raw.summary,
      legs: enrichedLegs,
      entryPremium: netPremium,
      recommendedLots,
      totalDebitRequired,
      maxRiskAmount,
      entryRange: { min: entryMin, max: entryMax },
      target1,
      target2,
      stopLoss,
      trailingSlStep: trailingStep,
      riskRewardRatio: riskReward,
      scenarioMeanNetPnl,
      expectedNetPnl: null,
      calibratedPopPct: null,
      isPopCalibrated: false,
      empiricalClaimsSuppressed: true,
      empiricalSuppressionReason,
      spreadPct,
      compositeScore: scoreResult.overallScore,
      dataCoveragePct,
      aggregateGreeks: scenarioSim.aggregateGreeks,
      supportingEvidence,
      opposingRisks,
      invalidationTriggers,
      riskGateChecks: {
        passed: allGatesPassed,
        checks: riskGateChecks,
      },
      dataProvenance: provenance,
      scenarioSimulation: scenarioSim,
      timestamp: nowIso,
    });
  }

  // 5. Filter for candidates passing Hard Risk Gates, then rank by stress-scenario ratio + score
  const passingCandidates = evaluatedCandidates
    .filter((c) => c.riskGateChecks.passed)
    .sort((a, b) => {
      const scoreA = a.scenarioMeanNetPnl / Math.max(1, a.maxRiskAmount) + a.compositeScore / 100;
      const scoreB = b.scenarioMeanNetPnl / Math.max(1, b.maxRiskAmount) + b.compositeScore / 100;
      return scoreB - scoreA;
    });

  passingCandidates.forEach((c, idx) => {
    c.rank = idx + 1;
  });

  // 6. Check for NO TRADE Condition
  let noTradeDecision: NoTradeDecision | null = null;

  if (
    passingCandidates.length === 0 ||
    regime.regime === "EVENT_DRIVEN" ||
    regime.regime === "INSUFFICIENT_DATA"
  ) {
    let reasonCode: NoTradeDecision["reasonCode"] = "LOW_EDGE_CONFLUENCE";
    let headline = "NO TRADE RECOMMENDED: RISK THRESHOLDS NOT MET";
    let summary =
      "All candidate options setups failed one or more hard risk gates (spread, risk budget, regime alignment, or score threshold).";

    if (regime.regime === "INSUFFICIENT_DATA") {
      reasonCode = "DATA_STALE_OR_INSUFFICIENT";
      headline = "NO TRADE RECOMMENDED: INSUFFICIENT MARKET INPUTS";
      summary = regime.description;
    } else if (regime.regime === "EVENT_DRIVEN") {
      reasonCode = "HIGH_EVENT_RISK";
      headline = "NO TRADE RECOMMENDED: EVENT-DRIVEN MARKET RISK";
      summary =
        "Major macroeconomic announcement / geopolitical development active. Elevated IV crush risk makes directional long options hazardous.";
    } else if (quoteIntegrityFailureCount === rawCandidates.length) {
      reasonCode = "DATA_STALE_OR_INSUFFICIENT";
      headline = "NO TRADE RECOMMENDED: INVALID OPTION QUOTES";
      summary = "Leg premiums, IVs, or crossed bid/ask markets failed contract validation.";
    } else if (spreadGateFailureCount === rawCandidates.length) {
      reasonCode = "EXCESSIVE_SPREAD";
      headline = "NO TRADE RECOMMENDED: BID-ASK SPREAD / LIQUIDITY FAILURE";
      summary = `Bid-ask spread exceeds ${cfg.maxBidAskSpreadPct}% limit or two-sided quotes are unavailable.`;
    } else if (isExpiryAfternoon) {
      reasonCode = "EXPIRY_THETA_DECAY_TRAP";
      headline = "NO TRADE RECOMMENDED: EXPIRY AFTERNOON THETA TRAP";
      summary =
        "Post-14:00 IST expiry gamma and rapid theta decay risk makes naked long option purchases disadvantageous.";
    } else if (budgetGateFailureCount === rawCandidates.length) {
      reasonCode = "RISK_BUDGET_EXCEEDED";
      headline = "NO TRADE RECOMMENDED: EXCEEDS CAPITAL / RISK BUDGET";
      summary = `Every candidate structure requires more single-lot stop-loss risk than ${cfg.maxRiskPerTradePct}% of ₹${cfg.accountCapital} allows.`;
    } else if (regime.regime === "RANGE_BOUND") {
      reasonCode = "RANGE_BOUND_CHOP";
      headline = "NO TRADE RECOMMENDED: RANGE-BOUND MARKET CHOP";
      summary =
        "Underlying spot is oscillating without clear directional edge; long options face uncompensated theta decay.";
    }

    noTradeDecision = {
      isNoTrade: true,
      reasonCode,
      headline,
      summary,
      evidence: [
        `Market Regime: ${regime.label} (${regime.description})`,
        `Risk gate evaluations: ${passingCandidates.length} of ${rawCandidates.length} candidate setups passed safety criteria`,
        `Data provenance: ${provenance.provider} · ${provenance.freshnessStatus} · Quote age ${provenance.quoteAgeSec ?? "N/A"}s`,
      ],
      marketRegime: regime.label,
      capitalPreservationMessage:
        "Standing aside preserves capital whenever data freshness, spread limits, risk budgets, or market regime criteria fail.",
      reevaluationTriggers: [
        "Wait for spot trend alignment across EMA9 / EMA21 / VWAP with tight two-sided spreads",
        "Wait for high-impact event uncertainty to settle",
        "Adjust capital/risk budget or wait for lower-premium defined-risk spreads",
      ],
      timestamp: nowIso,
    };
  }

  return {
    instrument,
    spotPrice,
    regime,
    rankedCandidates: noTradeDecision ? [] : passingCandidates,
    topRecommendation: noTradeDecision ? null : (passingCandidates[0] ?? null),
    noTradeDecision,
    riskConstraints: cfg,
    dataProvenance: provenance,
    evaluatedAt: nowIso,
  };
}
