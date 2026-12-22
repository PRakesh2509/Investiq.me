/**
 * Pre-Market Intelligence & Opening Strategy Orchestrator (`premarket-service.server.ts`)
 *
 * Ties together:
 * - IST Trading Schedule (`tradingSessionService` + `resolvePremarketSchedule`)
 * - Pluggable Source Adapters (`premarket-adapters.server.ts`)
 * - Pure Deterministic Sentiment, Opening Contradiction & Opportunity Engine (`premarket-engine.ts`)
 * - Existing Quantitative & Options Intelligence (`fnoMarketDataService`, `fnoSignalAnalysisService`, `getWorkerGeekScore`)
 * - Cloud Vault + Optional Supabase persistence & Backtesting evaluation
 */

import { appUrl } from "./app-url.ts";
import { readVaultJson, writeVaultJson } from "./cloud-vault.server.ts";
import { NIFTY_UNIVERSE, sectorOf } from "./nifty-universe.ts";
import { getWorkerGeekScore } from "./quant-worker.server.ts";
import { fnoMarketDataService } from "./services/fnoMarketDataService.ts";
import { optionsGreeksDataService } from "./services/optionsGreeksDataService.ts";
import { greeksAnalysisService } from "./services/greeksAnalysisService.ts";
import { fnoSignalAnalysisService } from "./services/fnoSignalAnalysisService.ts";
import { TtlSingleFlightCache } from "./services/ttlSingleFlightCache.ts";
import { tradingSessionService } from "./services/tradingSessionService.ts";
import {
  DEFAULT_PREMARKET_CONFIG,
  computePremarketSentiment,
  evaluateOpeningObservation,
  evaluatePostObservationOpportunities,
  evaluatePremarketBacktest,
  formatPremarketTelegramHtml,
  resolvePremarketSchedule,
  type IndexQuotePoint,
  type LiveOpportunityRawInput,
  type NseBreadthSnapshot,
  type OpeningObservationReport,
  type OvernightGlobalEvent,
  type PremarketBacktestReport,
  type PremarketConfig,
  type PremarketDailyRecord,
  type PremarketScheduleState,
  type PremarketSentimentResult,
  type PremarketTelegramGainer,
  type TradingOpportunityCandidate,
} from "./premarket-engine.ts";
import {
  fetchGlobalMarketsBundle,
  fetchIndianIndicesAndVix,
  fetchNseBreadthAndSectors,
  fetchOpeningRangeMetrics,
  fetchOvernightEventsAdapter,
} from "./premarket-adapters.server.ts";

import { getBotToken, resolveChatIds as resolveTgChatIds, sendToMany } from "./telegram.server.ts";
import { fetchUpstoxQuotes } from "./upstox.server.ts";

const VAULT_HISTORY_PATH = "vault/premarket-history.json";
const VAULT_TG_SENT_PATH = "vault/premarket-telegram-sent.json";
const MAX_HISTORY_DAYS = 250;

export interface PremarketIntelligenceSnapshot {
  config: PremarketConfig;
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
  sectors: Array<{ name: string; avgChangePct: number }>;
  overnightEvents: OvernightGlobalEvent[];
  sentiment: PremarketSentimentResult;
  openingObservation: OpeningObservationReport;
  opportunities: {
    gateStatus:
      | "ACTIVE_POST_945"
      | "LOCKED_OBSERVATION_915_945"
      | "LOCKED_PRE_915"
      | "MARKET_CLOSED";
    gateReason: string;
    items: TradingOpportunityCandidate[];
  };
  backtest: PremarketBacktestReport;
  recentHistory: PremarketDailyRecord[];
  generatedAtIso: string;
}

const snapshotCache = new TtlSingleFlightCache<PremarketIntelligenceSnapshot>({
  ttlMs: 20_000,
  maxEntries: 4,
});

const memoryHistoryCache: PremarketDailyRecord[] = [];
const automatedMilestonesMemory = new Set<string>();
const sentTelegramDatesMemory = new Set<string>();

function extractIstParts(now: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  const second = Number(get("second"));
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return {
    dateStr: `${year}-${month}-${day}`,
    timeString: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`,
    dayOfWeek: weekdayMap[get("weekday")] ?? now.getUTCDay(),
    totalMinutes: hour * 60 + minute,
  };
}

function buildCurrentSchedule(now = new Date()): PremarketScheduleState {
  const ist = extractIstParts(now);
  const sessionInfo = tradingSessionService.getSessionInfo(now, "NIFTY 50");
  const isHoliday = sessionInfo.phase === "HOLIDAY";
  const holidayName =
    isHoliday && sessionInfo.sessionText.includes(":")
      ? (sessionInfo.sessionText.split(":")[1]?.trim() ?? null)
      : null;

  return resolvePremarketSchedule({
    istDateStr: ist.dateStr,
    istTimeStr: ist.timeString,
    dayOfWeek: ist.dayOfWeek,
    minutesSinceMidnightIst: ist.totalMinutes,
    isHoliday,
    holidayName,
    specialSessionName: null,
  });
}

interface SupabaseObsRow {
  date_ist: string;
  recorded_at: string;
  phase_at_capture: PremarketDailyRecord["phaseAtCapture"];
  premarket_score: number | null;
  classification: PremarketDailyRecord["classification"];
  confidence: number;
  gift_nifty_pct: number | null;
  us_composite_pct: number | null;
  india_vix: number | null;
  volatility_regime: PremarketDailyRecord["volatilityRegime"];
  breadth_ad_ratio: number | null;
  nifty_prev_close: number | null;
  nifty_open: number | null;
  nifty_at_945: number | null;
  nifty_high: number | null;
  nifty_low: number | null;
  nifty_close: number | null;
  actual_direction: PremarketDailyRecord["actualDirection"];
  opening_contradicted: boolean;
  major_event_tag: string | null;
  outcome_finalized: boolean;
}

type LoosePremarketSb = {
  from: (table: string) => {
    select: (cols: string) => {
      order: (
        col: string,
        opts: { ascending: boolean },
      ) => {
        limit: (n: number) => PromiseLike<{
          data: SupabaseObsRow[] | null;
          error: { message?: string } | null;
        }>;
      };
    };
    upsert: (
      row: Record<string, unknown>,
      opts: { onConflict: string },
    ) => PromiseLike<{ error: { message?: string } | null }>;
  };
};

async function loadHistoryRecords(): Promise<PremarketDailyRecord[]> {
  // 1. Try Cloud Vault first
  const vault = await readVaultJson<{ records?: PremarketDailyRecord[] }>(VAULT_HISTORY_PATH);
  if (vault.found && Array.isArray(vault.data?.records)) {
    return vault.data.records;
  }

  // 2. Fallback to optional Supabase service client if configured
  try {
    const { tryGetServiceClient } = await import("../integrations/supabase/client.server.ts");
    const sb = tryGetServiceClient() as unknown as LoosePremarketSb | null;
    if (sb) {
      const { data, error } = await sb
        .from("premarket_daily_observations")
        .select("*")
        .order("date_ist", { ascending: false })
        .limit(MAX_HISTORY_DAYS);
      if (!error && Array.isArray(data)) {
        return data.map((row) => ({
          dateIst: row.date_ist,
          recordedAtIso: row.recorded_at,
          phaseAtCapture: row.phase_at_capture,
          premarketScore: row.premarket_score,
          classification: row.classification,
          confidence: row.confidence,
          giftNiftyPct: row.gift_nifty_pct,
          usCompositePct: row.us_composite_pct,
          indiaVix: row.india_vix,
          volatilityRegime: row.volatility_regime,
          breadthAdRatio: row.breadth_ad_ratio,
          niftyPrevClose: row.nifty_prev_close,
          niftyOpen: row.nifty_open,
          niftyAt945: row.nifty_at_945,
          niftyHigh: row.nifty_high,
          niftyLow: row.nifty_low,
          niftyClose: row.nifty_close,
          actualDirection: row.actual_direction,
          openingContradicted: Boolean(row.opening_contradicted),
          majorEventTag: row.major_event_tag ?? null,
          outcomeFinalized: Boolean(row.outcome_finalized),
        }));
      }
    }
  } catch {
    // Graceful degradation when Supabase table or service role isn't present
  }

  return [...memoryHistoryCache];
}

async function saveDailyObservationRecord(record: PremarketDailyRecord): Promise<void> {
  // Update in-isolate list immediately
  const existing = await loadHistoryRecords();
  const idx = existing.findIndex((r) => r.dateIst === record.dateIst);
  const merged = [...existing];
  if (idx >= 0) {
    merged[idx] = {
      ...merged[idx]!,
      ...record,
      // Keep original 09:00-09:15 premarket score locked once captured for that trading date!
      premarketScore: merged[idx]!.premarketScore ?? record.premarketScore,
      classification:
        merged[idx]!.phaseAtCapture === "PRE_MARKET_COLLECTION"
          ? merged[idx]!.classification
          : record.classification,
      niftyAt945: merged[idx]!.niftyAt945 ?? record.niftyAt945,
    };
  } else {
    merged.unshift(record);
  }
  const trimmed = merged
    .sort((a, b) => b.dateIst.localeCompare(a.dateIst))
    .slice(0, MAX_HISTORY_DAYS);

  memoryHistoryCache.length = 0;
  memoryHistoryCache.push(...trimmed);

  await writeVaultJson(VAULT_HISTORY_PATH, {
    updatedAt: new Date().toISOString(),
    records: trimmed,
  }).catch(() => false);

  try {
    const { tryGetServiceClient } = await import("../integrations/supabase/client.server.ts");
    const sb = tryGetServiceClient() as unknown as LoosePremarketSb | null;
    if (sb) {
      const target = trimmed.find((r) => r.dateIst === record.dateIst) ?? record;
      await sb.from("premarket_daily_observations").upsert(
        {
          date_ist: target.dateIst,
          recorded_at: target.recordedAtIso,
          phase_at_capture: target.phaseAtCapture,
          premarket_score: target.premarketScore,
          classification: target.classification,
          confidence: target.confidence,
          gift_nifty_pct: target.giftNiftyPct,
          us_composite_pct: target.usCompositePct,
          india_vix: target.indiaVix,
          volatility_regime: target.volatilityRegime,
          breadth_ad_ratio: target.breadthAdRatio,
          nifty_prev_close: target.niftyPrevClose,
          nifty_open: target.niftyOpen,
          nifty_at_945: target.niftyAt945,
          nifty_high: target.niftyHigh,
          nifty_low: target.niftyLow,
          nifty_close: target.niftyClose,
          actual_direction: target.actualDirection,
          opening_contradicted: target.openingContradicted,
          major_event_tag: target.majorEventTag ?? null,
          outcome_finalized: target.outcomeFinalized,
        },
        { onConflict: "date_ist" },
      );
    }
  } catch {
    // Non-blocking: Vault/memory already updated
  }
}

async function buildLiveOpportunityInput(
  underlying: "NIFTY 50" | "BANK NIFTY",
  orb: { high: number | null; low: number | null; vwap: number | null; volumeRatio: number | null },
): Promise<LiveOpportunityRawInput> {
  const shortSymbol = underlying === "BANK NIFTY" ? "BANKNIFTY" : "NIFTY";
  try {
    const [marketSnap, greeksSnap, geekRes] = await Promise.all([
      fnoMarketDataService.getMarketSnapshot(underlying).catch(() => null),
      optionsGreeksDataService.getGreeksSnapshot(underlying).catch(() => null),
      getWorkerGeekScore({ underlying: shortSymbol }).catch(() => null),
    ]);

    const gPayload =
      geekRes && "geek_score" in geekRes && geekRes.geek_score ? geekRes.geek_score : undefined;

    if (!marketSnap || !greeksSnap) {
      return {
        underlying,
        spotPrice: marketSnap?.underlyingPrice ?? null,
        vwap: orb.vwap,
        openingRangeHigh: orb.high,
        openingRangeLow: orb.low,
        rsi14: null,
        ema9: null,
        ema21: null,
        volumeConfirmed: orb.volumeRatio !== null ? orb.volumeRatio >= 1.15 : null,
        pcr: marketSnap?.pcr ?? null,
        oiBuildup: null,
        supportLevel: null,
        resistanceLevel: null,
        expiry: marketSnap?.expiryDate ?? null,
        bestCallStrike: null,
        bestCallPremium: null,
        bestCallDelta: null,
        bestCallIv: null,
        bestCallSpreadPct: null,
        bestCallGeekScore: gPayload?.CE_score ?? null,
        bestPutStrike: null,
        bestPutPremium: null,
        bestPutDelta: null,
        bestPutIv: null,
        bestPutSpreadPct: null,
        bestPutGeekScore: gPayload?.PE_score ?? null,
        chainFreshnessStatus: "UNAVAILABLE",
        chainIsSimulated: marketSnap?.isSimulated ?? true,
        dataTimestampIso: marketSnap?.timestamp ?? null,
      };
    }

    const greeksReport = greeksAnalysisService.analyzeGreeks(greeksSnap);
    const analysis = fnoSignalAnalysisService.analyzeCombinedSignal(marketSnap, greeksReport);

    // Select ATM or Geek-Score preferred strike
    const atmStrike = gPayload?.directions?.CE?.selected_strike ?? marketSnap.atmStrike;
    const ceRow =
      marketSnap.rows.find((r) => r.strike === atmStrike) ??
      marketSnap.rows.find((r) => r.isAtm) ??
      marketSnap.rows[Math.floor(marketSnap.rows.length / 2)];
    const peStrike = gPayload?.directions?.PE?.selected_strike ?? atmStrike;
    const peRow = marketSnap.rows.find((r) => r.strike === peStrike) ?? ceRow;

    const spreadOf = (bid: number | null, ask: number | null): number | null => {
      if (bid === null || ask === null || bid <= 0 || ask < bid) return null;
      const mid = (bid + ask) / 2;
      return Number((((ask - bid) / mid) * 100).toFixed(2));
    };

    const isInvalidChain =
      !marketSnap.validation.isValid ||
      marketSnap.validation.freshnessStatus === "INSUFFICIENT_DATA" ||
      marketSnap.validation.freshnessStatus === "MARKET_CLOSED";

    return {
      underlying,
      spotPrice: marketSnap.underlyingPrice,
      vwap: orb.vwap ?? analysis.technical.vwap,
      openingRangeHigh: orb.high,
      openingRangeLow: orb.low,
      rsi14: analysis.technical.rsi14,
      ema9: analysis.technical.ema9,
      ema21: analysis.technical.ema21,
      volumeConfirmed:
        analysis.technical.volumeConfirmed ??
        (orb.volumeRatio !== null ? orb.volumeRatio >= 1.15 : null),
      pcr: analysis.positioning.pcr,
      oiBuildup: analysis.positioning.oiBuildup,
      supportLevel: analysis.technical.pivotSupport,
      resistanceLevel: analysis.technical.pivotResistance,
      expiry: marketSnap.expiryDate,
      bestCallStrike: ceRow?.strike ?? null,
      bestCallPremium: ceRow?.ce.ltp ?? null,
      bestCallDelta: ceRow?.ce.greeks.delta ?? null,
      bestCallIv: ceRow?.ce.greeks.iv ?? null,
      bestCallSpreadPct: ceRow ? spreadOf(ceRow.ce.bid, ceRow.ce.ask) : null,
      bestCallGeekScore: gPayload?.CE_score ?? null,
      bestPutStrike: peRow?.strike ?? null,
      bestPutPremium: peRow?.pe.ltp ?? null,
      bestPutDelta: peRow?.pe.greeks.delta ?? null,
      bestPutIv: peRow?.pe.greeks.iv ?? null,
      bestPutSpreadPct: peRow ? spreadOf(peRow.pe.bid, peRow.pe.ask) : null,
      bestPutGeekScore: gPayload?.PE_score ?? null,
      chainFreshnessStatus: isInvalidChain
        ? "STALE"
        : marketSnap.validation.freshnessStatus === "DELAYED"
          ? "DELAYED"
          : "LIVE",
      chainIsSimulated: marketSnap.isSimulated,
      dataTimestampIso: marketSnap.chainTimestamp || marketSnap.timestamp,
    };
  } catch {
    return {
      underlying,
      spotPrice: null,
      vwap: orb.vwap,
      openingRangeHigh: orb.high,
      openingRangeLow: orb.low,
      rsi14: null,
      ema9: null,
      ema21: null,
      volumeConfirmed: null,
      pcr: null,
      oiBuildup: null,
      supportLevel: null,
      resistanceLevel: null,
      expiry: null,
      bestCallStrike: null,
      bestCallPremium: null,
      bestCallDelta: null,
      bestCallIv: null,
      bestCallSpreadPct: null,
      bestCallGeekScore: null,
      bestPutStrike: null,
      bestPutPremium: null,
      bestPutDelta: null,
      bestPutIv: null,
      bestPutSpreadPct: null,
      bestPutGeekScore: null,
      chainFreshnessStatus: "UNAVAILABLE",
      chainIsSimulated: false,
      dataTimestampIso: null,
    };
  }
}

async function computeFreshOverview(): Promise<PremarketIntelligenceSnapshot> {
  const now = new Date();
  const nowIso = now.toISOString();
  const schedule = buildCurrentSchedule(now);

  const [globalBundle, breadthAndSectors, overnightEvents, niftyOrb, bankOrb, history] =
    await Promise.all([
      fetchGlobalMarketsBundle(),
      fetchNseBreadthAndSectors(schedule),
      fetchOvernightEventsAdapter(),
      fetchOpeningRangeMetrics("NIFTY 50", schedule.istDateStr),
      fetchOpeningRangeMetrics("BANK NIFTY", schedule.istDateStr),
      loadHistoryRecords(),
    ]);

  const indianMarkets = await fetchIndianIndicesAndVix(globalBundle.vixFallback);

  const sentiment = computePremarketSentiment({
    giftNifty: globalBundle.giftNifty,
    asianIndices: globalBundle.asianIndices,
    usIndices: globalBundle.usIndices,
    indiaVix: indianMarkets.indiaVix,
    nseBreadth: breadthAndSectors.breadth,
    nowIso,
    config: DEFAULT_PREMARKET_CONFIG,
  });

  const openingObservation = evaluateOpeningObservation({
    schedule,
    premarketSentiment: sentiment,
    nifty: indianMarkets.nifty,
    bankNifty: indianMarkets.bankNifty,
    openingRange: niftyOrb,
    breadth: breadthAndSectors.breadth,
    pcr: null,
    futuresBasisPct: null,
    sectors: breadthAndSectors.sectors,
  });

  let candidatesRaw: LiveOpportunityRawInput[] = [];
  if (schedule.canEvaluateOpportunities) {
    candidatesRaw = await Promise.all([
      buildLiveOpportunityInput("NIFTY 50", niftyOrb),
      buildLiveOpportunityInput("BANK NIFTY", bankOrb),
    ]);
  }

  const oppEval = evaluatePostObservationOpportunities({
    schedule,
    premarketSentiment: sentiment,
    openingObservation,
    candidatesRaw,
    config: DEFAULT_PREMARKET_CONFIG,
  });

  const backtest = evaluatePremarketBacktest(history, DEFAULT_PREMARKET_CONFIG);

  return {
    config: DEFAULT_PREMARKET_CONFIG,
    schedule,
    globalMarkets: {
      giftNifty: globalBundle.giftNifty,
      asianIndices: globalBundle.asianIndices,
      usIndices: globalBundle.usIndices,
      usSessionText: globalBundle.usSessionText,
    },
    indianMarkets,
    breadth: breadthAndSectors.breadth,
    sectors: breadthAndSectors.sectors,
    overnightEvents,
    sentiment,
    openingObservation,
    opportunities: {
      gateStatus: oppEval.gateStatus,
      gateReason: oppEval.gateReason,
      items: oppEval.opportunities,
    },
    backtest,
    recentHistory: history.slice(0, 15),
    generatedAtIso: nowIso,
  };
}

export async function getPremarketIntelligenceOverview(
  forceRefresh = false,
): Promise<PremarketIntelligenceSnapshot> {
  if (forceRefresh) snapshotCache.clear();
  return snapshotCache.getOrCompute("overview", () => computeFreshOverview());
}

export async function getPremarketHistoricalReport(): Promise<{
  records: PremarketDailyRecord[];
  backtest: PremarketBacktestReport;
  generatedAtIso: string;
}> {
  const records = await loadHistoryRecords();
  return {
    records,
    backtest: evaluatePremarketBacktest(records, DEFAULT_PREMARKET_CONFIG),
    generatedAtIso: new Date().toISOString(),
  };
}

/**
 * Automated IST phase execution called by scheduled cron dispatchers.
 * Dedupes per date+milestone and records pre-market, open, 09:45, and 15:30 EOD milestones.
 */
export async function runAutomatedPremarketPhase(): Promise<{
  executed: boolean;
  milestone: string;
  istDateStr: string;
  istTimeStr: string;
  score: number | null;
  classification: string;
}> {
  const snapshot = await getPremarketIntelligenceOverview(true);
  const { schedule, sentiment, globalMarkets, indianMarkets, breadth, openingObservation } =
    snapshot;

  if (!schedule.isTradingDay) {
    return {
      executed: false,
      milestone: schedule.phase,
      istDateStr: schedule.istDateStr,
      istTimeStr: schedule.istTimeStr,
      score: sentiment.score,
      classification: sentiment.classification,
    };
  }

  let milestone = "OBSERVATION_PING";
  if (schedule.phase === "PRE_MARKET_COLLECTION") milestone = "PREMARKET_0900";
  else if (schedule.phase === "OPENING_OBSERVATION") milestone = "OPEN_0915";
  else if (
    schedule.phase === "POST_OBSERVATION_ACTIVE" &&
    schedule.minutesSinceMidnightIst <= 10 * 60 + 5
  )
    milestone = "CONFIRM_0945";
  else if (schedule.phase === "POST_MARKET") milestone = "EOD_1530";

  const dedupeKey = `${schedule.istDateStr}:${milestone}`;
  if (automatedMilestonesMemory.has(dedupeKey)) {
    return {
      executed: false,
      milestone: `${milestone}_ALREADY_RECORDED`,
      istDateStr: schedule.istDateStr,
      istTimeStr: schedule.istTimeStr,
      score: sentiment.score,
      classification: sentiment.classification,
    };
  }

  const validUs = globalMarkets.usIndices.filter((x) => x.changePct !== null);
  const usAvg =
    validUs.length > 0
      ? Number((validUs.reduce((s, u) => s + (u.changePct ?? 0), 0) / validUs.length).toFixed(2))
      : null;

  const nifty = indianMarkets.nifty;
  const open = nifty.open ?? null;
  const prevClose = nifty.prevClose ?? null;
  const close = schedule.phase === "POST_MARKET" ? nifty.price : null;
  let actualDirection: PremarketDailyRecord["actualDirection"] = null;
  if (schedule.phase === "POST_MARKET" && close !== null && prevClose !== null && prevClose > 0) {
    const chg = ((close - prevClose) / prevClose) * 100;
    actualDirection = chg >= 0.15 ? "BULLISH" : chg <= -0.15 ? "BEARISH" : "FLAT";
  }

  const record: PremarketDailyRecord = {
    dateIst: schedule.istDateStr,
    recordedAtIso: snapshot.generatedAtIso,
    phaseAtCapture: schedule.phase,
    premarketScore: sentiment.score,
    classification: sentiment.classification,
    confidence: sentiment.confidence,
    giftNiftyPct: globalMarkets.giftNifty.changePct,
    usCompositePct: usAvg,
    indiaVix: sentiment.indiaVixValue,
    volatilityRegime: sentiment.volatilityRegime,
    breadthAdRatio: breadth.advanceDeclineRatio,
    niftyPrevClose: prevClose,
    niftyOpen: open,
    niftyAt945:
      milestone === "CONFIRM_0945" || schedule.minutesSinceMidnightIst >= 9 * 60 + 45
        ? nifty.price
        : null,
    niftyHigh: nifty.high ?? null,
    niftyLow: nifty.low ?? null,
    niftyClose: close,
    actualDirection,
    openingContradicted: openingObservation.contradictionDetected,
    majorEventTag: snapshot.overnightEvents.find((e) => e.exposure === "HIGH")?.category ?? null,
    outcomeFinalized: schedule.phase === "POST_MARKET" && actualDirection !== null,
  };

  await saveDailyObservationRecord(record);
  automatedMilestonesMemory.add(dedupeKey);

  return {
    executed: true,
    milestone,
    istDateStr: schedule.istDateStr,
    istTimeStr: schedule.istTimeStr,
    score: sentiment.score,
    classification: sentiment.classification,
  };
}

async function wasPremarketTelegramSentToday(istDateStr: string): Promise<boolean> {
  if (sentTelegramDatesMemory.has(istDateStr)) return true;

  const vault = await readVaultJson<{ dates?: string[] }>(VAULT_TG_SENT_PATH);
  if (vault.found && Array.isArray(vault.data?.dates) && vault.data.dates.includes(istDateStr)) {
    sentTelegramDatesMemory.add(istDateStr);
    return true;
  }

  try {
    const { tryGetServiceClient } = await import("../integrations/supabase/client.server.ts");
    const sb = tryGetServiceClient() as unknown as LoosePremarketSb | null;
    if (sb) {
      const { data, error } = await sb
        .from("premarket_execution_logs")
        .select("date_ist")
        .order("executed_at", { ascending: false })
        .limit(10);
      if (!error && Array.isArray(data)) {
        const hit = data.some(
          (row) =>
            row.date_ist === istDateStr &&
            (row as unknown as { milestone?: string }).milestone === "TELEGRAM_PREMARKET_0900",
        );
        if (hit) {
          sentTelegramDatesMemory.add(istDateStr);
          return true;
        }
      }
    }
  } catch {
    // Non-blocking dedupe check
  }

  return false;
}

async function markPremarketTelegramSentToday(
  istDateStr: string,
  score: number | null,
  classification: string,
): Promise<void> {
  sentTelegramDatesMemory.add(istDateStr);

  const vault = await readVaultJson<{ dates?: string[] }>(VAULT_TG_SENT_PATH);
  const existing = Array.isArray(vault.data?.dates) ? vault.data.dates : [];
  const nextDates = Array.from(new Set([istDateStr, ...existing])).slice(0, 60);
  await writeVaultJson(VAULT_TG_SENT_PATH, {
    updatedAt: new Date().toISOString(),
    dates: nextDates,
  }).catch(() => false);

  try {
    const { tryGetServiceClient } = await import("../integrations/supabase/client.server.ts");
    const sb = tryGetServiceClient() as unknown as {
      from: (t: string) => { insert: (r: Record<string, unknown>) => PromiseLike<unknown> };
    } | null;
    if (sb) {
      await sb.from("premarket_execution_logs").insert({
        date_ist: istDateStr,
        milestone: "TELEGRAM_PREMARKET_0900",
        score,
        classification,
        status: "SENT",
        notes: "Dispatched before 09:15 IST",
      });
    }
  } catch {
    // Non-blocking telemetry log
  }
}

async function fetchTopPreviousCloseGainers(limit = 5): Promise<PremarketTelegramGainer[]> {
  try {
    const raw = await fetchUpstoxQuotes(NIFTY_UNIVERSE.map((s) => s.symbol));
    const list: PremarketTelegramGainer[] = [];
    NIFTY_UNIVERSE.forEach((meta, idx) => {
      const q = raw[idx];
      if (!q || !Number.isFinite(q.price) || q.price <= 0 || !Number.isFinite(q.changePct)) {
        return;
      }
      if (q.changePct > 0) {
        list.push({
          symbol: meta.symbol,
          name: meta.name,
          sector: sectorOf(meta.symbol),
          price: q.price,
          changePct: q.changePct,
        });
      }
    });
    return list.sort((a, b) => b.changePct - a.changePct).slice(0, limit);
  } catch {
    return [];
  }
}

export interface SendPremarketTelegramResult {
  ok: boolean;
  sent: number;
  skipped: number;
  delivered: number;
  recipients: number;
  gainers: number;
  istDateStr: string;
  istTimeStr: string;
  premarketScore: number | null;
  classification: string;
  expectedDirection: string;
  confidence: number;
  reason?: string;
  errors: string[];
}

/**
 * Send full Pre-Market Prediction & Analysis (Gift Nifty, Asia, US, VIX, NSE Breadth,
 * Composite Sentiment Score & Top Movers) via Telegram.
 * Automated scheduled calls only send on NSE trading days BEFORE 09:15 IST and dedupe daily.
 */
export async function sendPremarketTelegramAlert(options?: {
  force?: boolean;
  chatIds?: string[];
}): Promise<SendPremarketTelegramResult> {
  const force = Boolean(options?.force);
  const snapshot = await getPremarketIntelligenceOverview(true);
  const { schedule, sentiment } = snapshot;

  if (!force && !schedule.isTradingDay) {
    return {
      ok: true,
      sent: 0,
      skipped: 1,
      delivered: 0,
      recipients: 0,
      gainers: 0,
      istDateStr: schedule.istDateStr,
      istTimeStr: schedule.istTimeStr,
      premarketScore: sentiment.score,
      classification: sentiment.classification,
      expectedDirection: sentiment.expectedDirection,
      confidence: sentiment.confidence,
      reason: `Pre-market Telegram alert skipped (${schedule.phaseLabel})`,
      errors: [],
    };
  }

  if (!force && schedule.minutesSinceMidnightIst >= 9 * 60 + 15) {
    return {
      ok: true,
      sent: 0,
      skipped: 1,
      delivered: 0,
      recipients: 0,
      gainers: 0,
      istDateStr: schedule.istDateStr,
      istTimeStr: schedule.istTimeStr,
      premarketScore: sentiment.score,
      classification: sentiment.classification,
      expectedDirection: sentiment.expectedDirection,
      confidence: sentiment.confidence,
      reason: `Skipped automated pre-market Telegram because IST clock (${schedule.istTimeStr}) is already >= 09:15 IST`,
      errors: [],
    };
  }

  if (!force && (await wasPremarketTelegramSentToday(schedule.istDateStr))) {
    return {
      ok: true,
      sent: 0,
      skipped: 1,
      delivered: 0,
      recipients: 0,
      gainers: 0,
      istDateStr: schedule.istDateStr,
      istTimeStr: schedule.istTimeStr,
      premarketScore: sentiment.score,
      classification: sentiment.classification,
      expectedDirection: sentiment.expectedDirection,
      confidence: sentiment.confidence,
      reason: `Pre-market Telegram analysis already sent today (${schedule.istDateStr})`,
      errors: [],
    };
  }

  const token = getBotToken();
  if (!token) {
    return {
      ok: false,
      sent: 0,
      skipped: 0,
      delivered: 0,
      recipients: 0,
      gainers: 0,
      istDateStr: schedule.istDateStr,
      istTimeStr: schedule.istTimeStr,
      premarketScore: sentiment.score,
      classification: sentiment.classification,
      expectedDirection: sentiment.expectedDirection,
      confidence: sentiment.confidence,
      errors: ["TELEGRAM_BOT_TOKEN not configured"],
    };
  }

  const chatIds = resolveTgChatIds(options?.chatIds);
  const topGainers = await fetchTopPreviousCloseGainers(5);
  const html = formatPremarketTelegramHtml(snapshot, topGainers, appUrl("/desktop"));
  const res = await sendToMany(token, chatIds, html, { delayMs: 150 });

  if (res.delivered > 0 && !force) {
    await markPremarketTelegramSentToday(
      schedule.istDateStr,
      sentiment.score,
      sentiment.classification,
    );
  }

  return {
    ok: res.errors.length === 0 || res.delivered > 0,
    sent: res.delivered,
    skipped: 0,
    delivered: res.delivered,
    recipients: chatIds.length,
    gainers: topGainers.length,
    istDateStr: schedule.istDateStr,
    istTimeStr: schedule.istTimeStr,
    premarketScore: sentiment.score,
    classification: sentiment.classification,
    expectedDirection: sentiment.expectedDirection,
    confidence: sentiment.confidence,
    errors: res.errors,
  };
}
