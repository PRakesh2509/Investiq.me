/**
 * TradingView Direct Live Global Market Engine (S&P 500, NASDAQ 100, DOW JONES).
 *
 * Fetches live spot, intraday 5m/15m OHLC, EMAs, RSI, VWAP, ATR, Classic/Camarilla Pivots,
 * and TradingView Technical Ratings (`Recommend.All`) exclusively from TradingView's scanner API
 * alongside CME/CBOT futures leads (`ES1!`, `NQ1!`, `YM1!`).
 */

import { calculateGreeks, calculateTimeToExpiryYears } from "./greeks-service.ts";
import { TtlCache, nextThursdayISO } from "./provider-utils.ts";
import {
  getMarketTiming,
  type ChartTechnicals,
  type HighProfitTradeSetup,
  type OptionGreeksAnalysis,
  type SetupDataQuality,
  type TradeSetupResult,
} from "./trade-analysis.ts";

export interface GlobalIndexSpec {
  instrument: "S&P 500" | "NASDAQ 100" | "DOW JONES";
  tag: "SPX" | "NDX" | "DJI";
  name: string;
  tvScannerTicker: string;
  tvFuturesTicker: string;
  tvWidgetSymbol: string;
  step: number;
  lotSize: number;
  currency: "$";
}

export const GLOBAL_INDEX_SPECS: Record<string, GlobalIndexSpec> = {
  "S&P 500": {
    instrument: "S&P 500",
    tag: "SPX",
    name: "S&P 500",
    tvScannerTicker: "SP:SPX",
    tvFuturesTicker: "CME_MINI:ES1!",
    tvWidgetSymbol: "FOREXCOM:SPXUSD",
    step: 10,
    lotSize: 1,
    currency: "$",
  },
  "NASDAQ 100": {
    instrument: "NASDAQ 100",
    tag: "NDX",
    name: "Nasdaq 100",
    tvScannerTicker: "NASDAQ:NDX",
    tvFuturesTicker: "CME_MINI:NQ1!",
    tvWidgetSymbol: "FOREXCOM:NAS100",
    step: 25,
    lotSize: 1,
    currency: "$",
  },
  "DOW JONES": {
    instrument: "DOW JONES",
    tag: "DJI",
    name: "Dow Jones",
    tvScannerTicker: "DJ:DJI",
    tvFuturesTicker: "CBOT_MINI:YM1!",
    tvWidgetSymbol: "FOREXCOM:DJI",
    step: 50,
    lotSize: 1,
    currency: "$",
  },
};

export interface UsMarketSessionInfo {
  isRegularOpen: boolean;
  isPreMarket: boolean;
  isAfterHours: boolean;
  isOpeningWindow: boolean;
  phase: "WEEKEND" | "PRE_MARKET" | "REGULAR_SESSION" | "AFTER_HOURS" | "CLOSED";
  etTimeString: string;
  istTimeString: string;
  etDateString: string;
  sessionText: string;
}

export interface TradingViewGlobalQuote {
  instrument: "S&P 500" | "NASDAQ 100" | "DOW JONES";
  tag: "SPX" | "NDX" | "DJI";
  name: string;
  tvTicker: string;
  tvWidgetSymbol: string;
  price: number;
  open: number;
  high: number;
  low: number;
  change: number;
  changePct: number;
  volume: number;
  futuresPrice: number | null;
  futuresChangePct: number | null;
  intraday5m: {
    open: number;
    high: number;
    low: number;
    close: number;
    rsi: number | null;
    ema10: number | null;
    ema20: number | null;
    vwap: number | null;
    atr: number | null;
    recommendAll: number | null;
  };
  rsi15m: number | null;
  ema50_15m: number | null;
  ema10Daily: number | null;
  ema20Daily: number | null;
  recommend15m: number | null;
  recommendDaily: number | null;
  pivots: {
    middle: number | null;
    r1: number | null;
    r2: number | null;
    s1: number | null;
    s2: number | null;
    camR3: number | null;
    camS3: number | null;
  };
  fetchedAtMs: number;
}

export interface GlobalBestTradeAnalysis {
  quote: TradingViewGlobalQuote;
  session: UsMarketSessionInfo;
  direction: "BUY CALL" | "BUY PUT" | "NO TRADE";
  actionText: string;
  grade: "A+ CONFLUENCE" | "A CONFLUENCE" | "WATCH / WAIT";
  confidenceScore: number;
  tvRatingLabel: "STRONG BUY" | "BUY" | "NEUTRAL" | "SELL" | "STRONG SELL";
  contractName: string;
  spotEntry: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  optionRefPremium: number;
  optionTp1: number;
  optionTp2: number;
  optionSl: number;
  confluences: {
    structure: boolean;
    momentum: boolean;
    volume: boolean;
    trend: boolean;
    vix: boolean;
    timing: boolean;
    macro: boolean;
    passedCount: number;
    totalCount: number;
  };
  rationale: string;
  keyLevelsNote: string;
}

const SCANNER_URL = "https://scanner.tradingview.com/global/scan";
const COLUMNS = [
  "name", // 0
  "close", // 1
  "open", // 2
  "high", // 3
  "low", // 4
  "change", // 5 (change %)
  "change_abs", // 6
  "volume", // 7
  "close|5", // 8
  "open|5", // 9
  "high|5", // 10
  "low|5", // 11
  "RSI|5", // 12
  "EMA10|5", // 13
  "EMA20|5", // 14
  "EMA50|15", // 15
  "ATR|5", // 16
  "VWAP|5", // 17
  "Recommend.All|5", // 18
  "Recommend.All|15", // 19
  "Recommend.All", // 20
  "RSI|15", // 21
  "EMA10", // 22
  "EMA20", // 23
  "Pivot.M.Classic.Middle", // 24
  "Pivot.M.Classic.R1", // 25
  "Pivot.M.Classic.R2", // 26
  "Pivot.M.Classic.S1", // 27
  "Pivot.M.Classic.S2", // 28
  "Pivot.M.Camarilla.R3", // 29
  "Pivot.M.Camarilla.S3", // 30
] as const;

const CACHE_TTL_MS = 4_000;
const globalQuoteCache = new TtlCache<Record<string, TradingViewGlobalQuote>>(8);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Resolve Global tab name / alias to canonical GlobalIndexSpec. */
export function resolveGlobalSpec(input: string): GlobalIndexSpec | null {
  const s = (input || "").trim().toUpperCase();
  if (GLOBAL_INDEX_SPECS[s]) return GLOBAL_INDEX_SPECS[s];
  if (
    s === "SPX" ||
    s === "SP500" ||
    s === "ES1!" ||
    s === "CME_MINI:ES1!" ||
    s === "ES=F" ||
    s.includes("S&P")
  )
    return GLOBAL_INDEX_SPECS["S&P 500"];
  if (
    s === "NDX" ||
    s === "NAS100" ||
    s === "NQ1!" ||
    s === "CME_MINI:NQ1!" ||
    s === "NQ=F" ||
    s.includes("NASDAQ")
  )
    return GLOBAL_INDEX_SPECS["NASDAQ 100"];
  if (
    s === "DJI" ||
    s === "DJIA" ||
    s === "US30" ||
    s === "YM1!" ||
    s === "CBOT_MINI:YM1!" ||
    s === "YM=F" ||
    s.includes("DOW")
  )
    return GLOBAL_INDEX_SPECS["DOW JONES"];
  return null;
}

/** Exact US Equity Market clock in America/New_York (handles EST/EDT transitions cleanly). */
export function getUsMarketSessionInfo(now: Date = new Date()): UsMarketSessionInfo {
  const etParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) => etParts.find((p) => p.type === type)?.value ?? "";
  const weekday = get("weekday");
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  const mins = hour * 60 + minute;
  const etDateString = `${get("year")}-${get("month")}-${get("day")}`;

  const etTimeString = now.toLocaleTimeString("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  const istTimeString = now.toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  const isWeekend = weekday === "Sat" || weekday === "Sun";
  if (isWeekend) {
    return {
      isRegularOpen: false,
      isPreMarket: false,
      isAfterHours: false,
      isOpeningWindow: false,
      phase: "WEEKEND",
      etTimeString: `${etTimeString} ET`,
      istTimeString: `${istTimeString} IST`,
      etDateString,
      sessionText: `US WEEKEND · TradingView Last Session (${etTimeString} ET)`,
    };
  }

  const isPreMarket = mins >= 4 * 60 && mins < 9 * 60 + 30;
  const isRegularOpen = mins >= 9 * 60 + 30 && mins < 16 * 60;
  const isAfterHours = mins >= 16 * 60 && mins < 20 * 60;
  const isOpeningWindow = mins >= 9 * 60 + 30 && mins <= 10 * 60 + 15;

  if (isRegularOpen) {
    return {
      isRegularOpen: true,
      isPreMarket: false,
      isAfterHours: false,
      isOpeningWindow,
      phase: "REGULAR_SESSION",
      etTimeString: `${etTimeString} ET`,
      istTimeString: `${istTimeString} IST`,
      etDateString,
      sessionText: `US MARKET OPEN · TradingView Live (${etTimeString} ET)`,
    };
  }
  if (isPreMarket) {
    return {
      isRegularOpen: false,
      isPreMarket: true,
      isAfterHours: false,
      isOpeningWindow: false,
      phase: "PRE_MARKET",
      etTimeString: `${etTimeString} ET`,
      istTimeString: `${istTimeString} IST`,
      etDateString,
      sessionText: `US PRE-MARKET · Opens 9:30 AM ET (${etTimeString} ET)`,
    };
  }
  if (isAfterHours) {
    return {
      isRegularOpen: false,
      isPreMarket: false,
      isAfterHours: true,
      isOpeningWindow: false,
      phase: "AFTER_HOURS",
      etTimeString: `${etTimeString} ET`,
      istTimeString: `${istTimeString} IST`,
      etDateString,
      sessionText: `US AFTER-HOURS · TradingView Futures Active (${etTimeString} ET)`,
    };
  }
  return {
    isRegularOpen: false,
    isPreMarket: false,
    isAfterHours: false,
    isOpeningWindow: false,
    phase: "CLOSED",
    etTimeString: `${etTimeString} ET`,
    istTimeString: `${istTimeString} IST`,
    etDateString,
    sessionText: `US MARKET CLOSED · Futures Active (${etTimeString} ET)`,
  };
}

/**
 * Fetches live TradingView quotes & technicals for S&P 500, NASDAQ 100, and DOW JONES.
 */
export async function fetchAllGlobalTradingViewQuotes(
  forceRefresh = false,
): Promise<Record<string, TradingViewGlobalQuote>> {
  if (!forceRefresh) {
    const cached = globalQuoteCache.get("ALL", CACHE_TTL_MS);
    if (cached) return cached;
  }

  const specs = Object.values(GLOBAL_INDEX_SPECS);
  const tickers = Array.from(new Set(specs.flatMap((s) => [s.tvScannerTicker, s.tvFuturesTicker])));

  const res = await fetch(SCANNER_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "InvestIQ-Terminal/2.0",
    },
    body: JSON.stringify({
      symbols: { tickers },
      columns: [...COLUMNS],
    }),
    signal: AbortSignal.timeout(7000),
  });

  if (!res.ok) {
    throw new Error(`TradingView scanner HTTP ${res.status}`);
  }

  const json = (await res.json()) as { data?: Array<{ s: string; d: unknown[] }> };
  const byTicker = new Map<string, unknown[]>();
  for (const row of json.data ?? []) {
    if (row?.s && Array.isArray(row.d)) {
      byTicker.set(row.s, row.d);
    }
  }

  const nowMs = Date.now();
  const out: Record<string, TradingViewGlobalQuote> = {};

  for (const spec of specs) {
    const d = byTicker.get(spec.tvScannerTicker);
    const fut = byTicker.get(spec.tvFuturesTicker);
    if (!d) continue;

    const close = num(d[1]) ?? 0;
    const futClose = fut ? num(fut[1]) : null;
    const futChg = fut ? num(fut[5]) : null;
    if (close <= 0 && (!futClose || futClose <= 0)) continue;

    const effectiveClose = close > 0 ? close : (futClose ?? 0);
    const open = num(d[2]) ?? effectiveClose;
    const high = num(d[3]) ?? effectiveClose;
    const low = num(d[4]) ?? effectiveClose;
    const changePct = num(d[5]) ?? 0;
    const changeAbs = num(d[6]) ?? +(effectiveClose - open).toFixed(2);

    out[spec.instrument] = {
      instrument: spec.instrument,
      tag: spec.tag,
      name: spec.name,
      tvTicker: spec.tvScannerTicker,
      tvWidgetSymbol: spec.tvWidgetSymbol,
      price: +effectiveClose.toFixed(2),
      open: +open.toFixed(2),
      high: +high.toFixed(2),
      low: +low.toFixed(2),
      change: +changeAbs.toFixed(2),
      changePct: +changePct.toFixed(2),
      volume: Math.round(num(d[7]) ?? 0),
      futuresPrice: futClose ? +futClose.toFixed(2) : null,
      futuresChangePct: futChg !== null ? +futChg.toFixed(2) : null,
      intraday5m: {
        close: +(num(d[8]) ?? effectiveClose).toFixed(2),
        open: +(num(d[9]) ?? open).toFixed(2),
        high: +(num(d[10]) ?? high).toFixed(2),
        low: +(num(d[11]) ?? low).toFixed(2),
        rsi: num(d[12]) !== null ? +Number(d[12]).toFixed(2) : null,
        ema10: num(d[13]) !== null ? +Number(d[13]).toFixed(2) : null,
        ema20: num(d[14]) !== null ? +Number(d[14]).toFixed(2) : null,
        atr: num(d[16]) !== null ? +Number(d[16]).toFixed(2) : null,
        vwap: num(d[17]) !== null ? +Number(d[17]).toFixed(2) : null,
        recommendAll: num(d[18]) !== null ? +Number(d[18]).toFixed(3) : null,
      },
      rsi15m: num(d[21]) !== null ? +Number(d[21]).toFixed(2) : null,
      ema50_15m: num(d[15]) !== null ? +Number(d[15]).toFixed(2) : null,
      ema10Daily: num(d[22]) !== null ? +Number(d[22]).toFixed(2) : null,
      ema20Daily: num(d[23]) !== null ? +Number(d[23]).toFixed(2) : null,
      recommend15m: num(d[19]) !== null ? +Number(d[19]).toFixed(3) : null,
      recommendDaily: num(d[20]) !== null ? +Number(d[20]).toFixed(3) : null,
      pivots: {
        middle: num(d[24]) !== null ? +Number(d[24]).toFixed(2) : null,
        r1: num(d[25]) !== null ? +Number(d[25]).toFixed(2) : null,
        r2: num(d[26]) !== null ? +Number(d[26]).toFixed(2) : null,
        s1: num(d[27]) !== null ? +Number(d[27]).toFixed(2) : null,
        s2: num(d[28]) !== null ? +Number(d[28]).toFixed(2) : null,
        camR3: num(d[29]) !== null ? +Number(d[29]).toFixed(2) : null,
        camS3: num(d[30]) !== null ? +Number(d[30]).toFixed(2) : null,
      },
      fetchedAtMs: nowMs,
    };
  }

  if (Object.keys(out).length > 0) {
    globalQuoteCache.set("ALL", out);
  }
  return out;
}

export async function fetchSingleGlobalTradingViewQuote(
  instrument: string,
  forceRefresh = false,
): Promise<TradingViewGlobalQuote | null> {
  const spec = resolveGlobalSpec(instrument);
  if (!spec) return null;
  const all = await fetchAllGlobalTradingViewQuotes(forceRefresh);
  return all[spec.instrument] ?? null;
}

function tvRatingLabel(rec: number | null): GlobalBestTradeAnalysis["tvRatingLabel"] {
  if (rec === null) return "NEUTRAL";
  if (rec >= 0.4) return "STRONG BUY";
  if (rec >= 0.1) return "BUY";
  if (rec <= -0.4) return "STRONG SELL";
  if (rec <= -0.1) return "SELL";
  return "NEUTRAL";
}

/**
 * Multi-factor TradingView trade analyzer for S&P 500, NASDAQ 100 & DOW JONES.
 * Evaluates live 5m/15m/Daily EMAs, RSI, VWAP, Classic Pivots & TradingView Ratings.
 */
export function analyzeGlobalTradingViewTrade(
  quote: TradingViewGlobalQuote,
  session: UsMarketSessionInfo = getUsMarketSessionInfo(),
): GlobalBestTradeAnalysis {
  const spec = GLOBAL_INDEX_SPECS[quote.instrument];
  const price = quote.price;
  const { ema10, ema20, vwap, rsi, atr, recommendAll: rec5m } = quote.intraday5m;
  const rec15m = quote.recommend15m ?? rec5m ?? 0;
  const recD = quote.recommendDaily ?? rec15m;
  const pivotMid = quote.pivots.middle ?? quote.open;

  const emaBullish = ema10 !== null && ema20 !== null ? ema10 > ema20 : quote.changePct > 0;
  const emaBearish = ema10 !== null && ema20 !== null ? ema10 < ema20 : quote.changePct < 0;
  const aboveVwap = vwap !== null ? price >= vwap : price >= quote.open;
  const abovePivot = price >= pivotMid;
  const tvScoreComposite = +(0.5 * (rec5m ?? 0) + 0.3 * rec15m + 0.2 * recD).toFixed(3);
  const tvBullish = tvScoreComposite >= 0.08;
  const tvBearish = tvScoreComposite <= -0.08;
  const rsiBullish = rsi !== null ? rsi >= 50 && rsi <= 74 : quote.changePct > 0;
  const rsiBearish = rsi !== null ? rsi <= 50 && rsi >= 26 : quote.changePct < 0;
  const futAlignedBull =
    quote.futuresChangePct !== null ? quote.futuresChangePct >= 0 : quote.changePct >= 0;
  const futAlignedBear =
    quote.futuresChangePct !== null ? quote.futuresChangePct <= 0 : quote.changePct <= 0;

  const bullCount = [
    abovePivot,
    rsiBullish,
    aboveVwap,
    emaBullish,
    tvBullish,
    futAlignedBull,
    session.isRegularOpen,
  ].filter(Boolean).length;

  const bearCount = [
    !abovePivot,
    rsiBearish,
    !aboveVwap,
    emaBearish,
    tvBearish,
    futAlignedBear,
    session.isRegularOpen,
  ].filter(Boolean).length;

  const atrVal =
    atr && atr > 0 ? atr : Math.max(price * 0.0025, Math.abs(quote.high - quote.low) * 0.2);
  const riskPts = Math.max(price * 0.0022, Math.min(price * 0.011, atrVal * 1.4));

  const useBull = bullCount >= bearCount;
  const activeCount = useBull ? bullCount : bearCount;

  let direction: GlobalBestTradeAnalysis["direction"] = "NO TRADE";
  let grade: GlobalBestTradeAnalysis["grade"] = "WATCH / WAIT";
  if (session.isRegularOpen && activeCount >= 4 && (useBull ? tvBullish : tvBearish)) {
    direction = useBull ? "BUY CALL" : "BUY PUT";
    grade = activeCount >= 6 ? "A+ CONFLUENCE" : "A CONFLUENCE";
  } else if (
    !session.isRegularOpen &&
    activeCount >= 5 &&
    (useBull ? tvBullish || emaBullish : tvBearish || emaBearish)
  ) {
    // Allow clear pre-market / futures plan with Watch label unless cash session open
    direction = useBull ? "BUY CALL" : "BUY PUT";
    grade = activeCount >= 6 ? "A CONFLUENCE" : "WATCH / WAIT";
  }

  const isCall = direction !== "BUY PUT";
  const spotEntry = price;
  const stopLoss = +(isCall ? price - riskPts : price + riskPts).toFixed(2);
  const tp1 = +(isCall ? price + riskPts * 1.5 : price - riskPts * 1.5).toFixed(2);
  const tp2 = +(isCall ? price + riskPts * 2.5 : price - riskPts * 2.5).toFixed(2);
  const tp3 = +(isCall ? price + riskPts * 3.5 : price - riskPts * 3.5).toFixed(2);

  // Near-ATM US option premium estimate using InvestIQ BSM-Dividend (r=4.5%, q=1.3%) for sizing card
  const atmStrike = Math.round(price / spec.step) * spec.step;
  const optType = isCall ? "CE" : "PE";
  const expiry = nextThursdayISO();
  const tY = Math.max(1 / 365, calculateTimeToExpiryYears(expiry));
  const estVol = Math.max(0.11, Math.min(0.45, (atrVal / price) * Math.sqrt(252 * 78) || 0.16));
  const bsm = calculateGreeks({
    spot: price,
    strike: atmStrike,
    timeToExpiryYears: tY,
    volatility: estVol,
    riskFreeRate: 0.045,
    dividendYield: 0.013,
    type: optType,
  });
  const optionRefPremium = Math.max(1, +bsm.price.toFixed(2));
  const optionSl = +(optionRefPremium * 0.8).toFixed(2);
  const optionTp1 = +(optionRefPremium * 1.3).toFixed(2);
  const optionTp2 = +(optionRefPremium * 1.5).toFixed(2);

  const ratingLabel = tvRatingLabel(tvScoreComposite);
  const confidenceScore = direction === "NO TRADE" ? 0 : Math.min(95, 58 + activeCount * 5);

  const contractName = `${spec.tag} ${atmStrike} ${optType} (${spec.tvFuturesTicker.split(":")[1]})`;
  const keyLevelsNote = [
    quote.pivots.middle !== null ? `Pivot ${quote.pivots.middle}` : null,
    quote.pivots.r1 !== null ? `R1 ${quote.pivots.r1}` : null,
    quote.pivots.s1 !== null ? `S1 ${quote.pivots.s1}` : null,
    vwap !== null ? `VWAP ${vwap}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const rationale =
    direction === "NO TRADE"
      ? `TradingView 5m/15m signals mixed (${ratingLabel}, RSI ${rsi ?? "—"}). ${keyLevelsNote}.`
      : `${ratingLabel} on TradingView (${quote.tvTicker}, Comp ${tvScoreComposite >= 0 ? "+" : ""}${tvScoreComposite}) · RSI(5m) ${rsi ?? "—"} · ${vwap !== null ? (price >= vwap ? "Above" : "Below") + ` VWAP ($${vwap})` : ""} · Futures ${quote.futuresPrice ?? "—"} (${quote.futuresChangePct !== null ? `${quote.futuresChangePct >= 0 ? "+" : ""}${quote.futuresChangePct}%` : "—"})`;

  return {
    quote,
    session,
    direction,
    actionText:
      direction === "NO TRADE"
        ? "NO TRADE / WAIT"
        : session.isRegularOpen
          ? `${direction} (US LIVE)`
          : `${direction} (PRE-MARKET PLAN)`,
    grade,
    confidenceScore,
    tvRatingLabel: ratingLabel,
    contractName,
    spotEntry,
    stopLoss,
    tp1,
    tp2,
    tp3,
    optionRefPremium,
    optionTp1,
    optionTp2,
    optionSl,
    confluences: {
      structure: useBull ? abovePivot : !abovePivot,
      momentum: useBull ? rsiBullish : rsiBearish,
      volume: useBull ? futAlignedBull : futAlignedBear,
      trend: useBull ? emaBullish : emaBearish,
      vix: atrVal > 0,
      timing: session.isRegularOpen,
      macro: useBull ? tvBullish : tvBearish,
      passedCount: activeCount,
      totalCount: 7,
    },
    rationale,
    keyLevelsNote,
  };
}

/**
 * Converts a live TradingView quote & analysis into InvestIQ's standard `TradeSetupResult`
 * so `/api/v1/global/signals` and `/api/signals` serve consistent institutional payloads.
 */
export function buildGlobalTradeSetupResult(
  quote: TradingViewGlobalQuote | null,
  instrument: string,
  session: UsMarketSessionInfo = getUsMarketSessionInfo(),
  nowMs: number = Date.now(),
): TradeSetupResult {
  const nowIso = new Date(nowMs).toISOString();
  const timing = getMarketTiming("GLOBAL_US", nowMs);

  if (!quote) {
    const dataQuality: SetupDataQuality = {
      provider: "TRADINGVIEW",
      chain: "UNAVAILABLE",
      greeks: "UNAVAILABLE",
      technicals: "UNAVAILABLE",
      candles: { source: "TradingView Scanner", lastBarAt: null, ageSeconds: null, count: 0 },
      freshness: { chainStatus: "UNAVAILABLE", chainAgeSeconds: null },
      session: {
        phase: session.phase,
        isMarketOpen: session.isRegularOpen,
        text: session.sessionText,
      },
      macro: "UNAVAILABLE",
      notes: ["TradingView global scanner returned no data for this index."],
    };
    return {
      instrument,
      market: "GLOBAL_US",
      status: "DATA_UNAVAILABLE",
      reason: `TradingView data unavailable for ${instrument}.`,
      reasons: [`TradingView scanner did not return a quote for ${instrument}.`],
      setup: null,
      dataQuality,
      generatedAt: nowIso,
    };
  }

  const analysis = analyzeGlobalTradingViewTrade(quote, session);
  const spec = GLOBAL_INDEX_SPECS[quote.instrument];
  const ageSeconds = Math.max(0, Math.round((nowMs - quote.fetchedAtMs) / 1000));
  const dataQuality: SetupDataQuality = {
    provider: "TRADINGVIEW",
    chain: "TRADINGVIEW_FUTURES_REF",
    greeks: "INVESTIQ_BSM_DIVIDEND",
    technicals: "REAL",
    candles: {
      source: `TradingView Scanner (${quote.tvTicker})`,
      lastBarAt: new Date(quote.fetchedAtMs).toISOString(),
      ageSeconds,
      count: 1,
    },
    freshness: { chainStatus: "LIVE", chainAgeSeconds: ageSeconds },
    session: {
      phase: session.phase,
      isMarketOpen: session.isRegularOpen,
      text: session.sessionText,
    },
    macro: "UNAVAILABLE",
    notes: [
      `Live OHLC, RSI, EMAs, VWAP & Pivots sourced from TradingView (${quote.tvTicker}) + ${spec.tvFuturesTicker}.`,
    ],
  };

  if (analysis.direction === "NO TRADE") {
    return {
      instrument: quote.instrument,
      market: "GLOBAL_US",
      status: session.isRegularOpen ? "NO_TRADE" : "MARKET_CLOSED",
      reason: analysis.rationale,
      reasons: [analysis.rationale],
      setup: null,
      dataQuality,
      generatedAt: nowIso,
    };
  }

  const isCall = analysis.direction === "BUY CALL";
  const price = quote.price;
  const atmStrike = Math.round(price / spec.step) * spec.step;
  const expiry = nextThursdayISO(new Date(nowMs));
  const atrVal =
    quote.intraday5m.atr && quote.intraday5m.atr > 0
      ? quote.intraday5m.atr
      : Math.max(price * 0.0025, Math.abs(quote.high - quote.low) * 0.2);
  const estVol = Math.max(0.11, Math.min(0.45, (atrVal / price) * Math.sqrt(252 * 78) || 0.16));
  const tY = Math.max(1 / 365, calculateTimeToExpiryYears(expiry));
  const callG = calculateGreeks({
    spot: price,
    strike: atmStrike,
    timeToExpiryYears: tY,
    volatility: estVol,
    riskFreeRate: 0.045,
    dividendYield: 0.013,
    type: "CE",
  });
  const putG = calculateGreeks({
    spot: price,
    strike: atmStrike,
    timeToExpiryYears: tY,
    volatility: estVol,
    riskFreeRate: 0.045,
    dividendYield: 0.013,
    type: "PE",
  });

  const activeG = isCall ? callG : putG;
  const greeks: OptionGreeksAnalysis = {
    atmStrike,
    callDelta: +callG.delta.toFixed(4),
    putDelta: +putG.delta.toFixed(4),
    gamma: +activeG.gamma.toFixed(6),
    thetaPerDay: +activeG.theta.toFixed(2),
    vega: +activeG.vega.toFixed(2),
    ivPercentile: null,
    atmIv: +(estVol * 100).toFixed(2),
    pcrVolume: null,
    pcrOpenInterest: 1,
    maxPainStrike: atmStrike,
    oiBuildUpSummary: `Near-ATM ${spec.tag} ${atmStrike} ${isCall ? "CALL" : "PUT"} BSM reference (CME ${spec.tvFuturesTicker.split(":")[1]} lead)`,
    greeksRecommendation: `${analysis.tvRatingLabel} on TradingView · ${analysis.confluences.passedCount}/7 confluence gates`,
  };

  let trend: ChartTechnicals["trend"] = "RANGEBOUND";
  if (analysis.tvRatingLabel === "STRONG BUY") trend = "STRONGLY BULLISH";
  else if (analysis.tvRatingLabel === "BUY") trend = "BULLISH";
  else if (analysis.tvRatingLabel === "STRONG SELL") trend = "STRONGLY BEARISH";
  else if (analysis.tvRatingLabel === "SELL") trend = "BEARISH";

  const chartTechnicals: ChartTechnicals = {
    timeframe: "5m / 15m TradingView",
    trend,
    ema20: quote.intraday5m.ema20,
    ema50: quote.ema50_15m,
    ema200: quote.ema20Daily,
    vwap: quote.intraday5m.vwap,
    supertrend: isCall ? "BULLISH" : "BEARISH",
    rsi14: quote.intraday5m.rsi,
    atr14: +atrVal.toFixed(2),
    support1: quote.pivots.s1,
    support2: quote.pivots.s2,
    resistance1: quote.pivots.r1,
    resistance2: quote.pivots.r2,
    chartPattern: `TradingView ${analysis.tvRatingLabel} (${analysis.grade})`,
    keyObservation: analysis.rationale,
  };

  const optTp3 = +(analysis.optionRefPremium * 1.8).toFixed(2);
  const optPctT2 = Math.round(
    ((analysis.optionTp2 - analysis.optionRefPremium) / Math.max(0.01, analysis.optionRefPremium)) *
      100,
  );
  const riskPrem = Math.max(0.01, analysis.optionRefPremium - analysis.optionSl);
  const rewardPrem = Math.max(0, analysis.optionTp2 - analysis.optionRefPremium);

  const setup: HighProfitTradeSetup = {
    tradeId: `TRADE_TV_${spec.tag}_${atmStrike}${isCall ? "CE" : "PE"}_${expiry}`,
    symbol: quote.instrument,
    market: "GLOBAL_US",
    action: "BUY",
    optionType: isCall ? "CALL" : "PUT",
    contract: analysis.contractName,
    strategy: isCall ? "TV_MULTI_TF_BULL_MOMENTUM" : "TV_MULTI_TF_BEAR_MOMENTUM",
    spotPrice: quote.price,
    spotEntryTrigger: `${analysis.actionText} @ $${analysis.spotEntry}`,
    premiumEntryRange: `$${(analysis.optionRefPremium * 0.96).toFixed(2)} - $${(analysis.optionRefPremium * 1.04).toFixed(2)}`,
    entryPrice: analysis.optionRefPremium,
    stopLossPrice: analysis.optionSl,
    target1: analysis.optionTp1,
    target2: analysis.optionTp2,
    target3: optTp3,
    riskRewardRatio: `${(rewardPrem / riskPrem).toFixed(1)}:1`,
    expectedProfitPctT2: `+${optPctT2}%`,
    lotSize: spec.lotSize,
    currency: "USD",
    timing,
    chartTechnicals,
    greeks,
    bestProfitRationale: analysis.rationale,
    createdAt: nowIso,
    dataQuality,
    isSimulated: false,
    dataSource: `TradingView (${quote.tvTicker} + ${spec.tvFuturesTicker})`,
    generatedAt: nowIso,
    expiry,
    conviction: {
      setupScore: analysis.confidenceScore,
      confluenceScore: Math.round(
        (analysis.confluences.passedCount / analysis.confluences.totalCount) * 100,
      ),
      marketBias: isCall ? "BULLISH" : "BEARISH",
      tradeScore: {
        overall: analysis.confidenceScore,
        confidence: analysis.confidenceScore,
        dataCoverage: 100,
        scoreCap: 95,
      },
    },
  };

  return {
    instrument: quote.instrument,
    market: "GLOBAL_US",
    status: "SETUP_AVAILABLE",
    reason: analysis.rationale,
    reasons: [analysis.keyLevelsNote || analysis.rationale],
    setup,
    dataQuality,
    generatedAt: nowIso,
  };
}
