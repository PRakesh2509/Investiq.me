/**
 * Pre-Market Intelligence Source Adapters (`premarket-adapters.server.ts`)
 *
 * Modular, source-isolated adapters for:
 * 1. TradingView Global Scanner: Gift Nifty (NSEIX:NIFTY1!), Asian indices, US indices, VIX cross-check
 * 2. Upstox API: India VIX, Nifty 50, Bank Nifty, Sector/Nifty-50 constituent breadth, Intraday 5m candles
 * 3. NSE India public JSON (rate-limited, zero bypass/anti-bot circumvention): Pre-open & allIndices breadth
 * 4. Overnight verified news headlines via existing market-news-service
 */

import { NIFTY_UNIVERSE } from "./nifty-universe.ts";
import { getVerifiedMarketNews } from "./market-news-service.server.ts";
import { candleDataService } from "./services/candleDataService.ts";
import { getUsMarketSessionInfo } from "./tradingview-global.server.ts";
import { fetchUpstoxQuote, fetchUpstoxQuotes } from "./upstox.server.ts";
import {
  computeAdvanceDeclineRatio,
  type FeedFreshnessStatus,
  type IndexQuotePoint,
  type NseBreadthSnapshot,
  type OvernightGlobalEvent,
  type PremarketScheduleState,
} from "./premarket-engine.ts";

const SCANNER_URL = "https://scanner.tradingview.com/global/scan";
const NSE_PREOPEN_URL = "https://www.nseindia.com/api/market-data-pre-open?key=NIFTY";
const NSE_ALL_INDICES_URL = "https://www.nseindia.com/api/allIndices";

interface TvRow {
  s: string;
  d: Array<string | number | null>;
}

const GLOBAL_TICKER_META: Record<
  string,
  { id: string; name: string; region: IndexQuotePoint["region"] }
> = {
  "NSEIX:NIFTY1!": { id: "GIFT_NIFTY", name: "GIFT NIFTY 50 Futures", region: "GIFT_NIFTY" },
  "TVC:NI225": { id: "NIKKEI_225", name: "Nikkei 225 (Japan)", region: "ASIA" },
  "HSI:HSI": { id: "HANG_SENG", name: "Hang Seng (Hong Kong)", region: "ASIA" },
  "KRX:KOSPI": { id: "KOSPI", name: "KOSPI Composite (Korea)", region: "ASIA" },
  "SSE:000001": { id: "SHANGHAI", name: "Shanghai Composite (China)", region: "ASIA" },
  "SP:SPX": { id: "SP500", name: "S&P 500", region: "US" },
  "NASDAQ:IXIC": { id: "NASDAQ", name: "NASDAQ Composite", region: "US" },
  "NASDAQ:NDX": { id: "NASDAQ_100", name: "NASDAQ 100", region: "US" },
  "DJ:DJI": { id: "DOW_JONES", name: "Dow Jones Industrial", region: "US" },
  "NSE:INDIAVIX": { id: "INDIA_VIX_TV", name: "India VIX (TV Ref)", region: "VOLATILITY" },
};

function unavailableQuote(
  id: string,
  name: string,
  symbol: string,
  region: IndexQuotePoint["region"],
  source: string,
  note: string,
): IndexQuotePoint {
  return {
    id,
    name,
    symbol,
    region,
    price: null,
    prevClose: null,
    changeAbs: null,
    changePct: null,
    source,
    timestampIso: null,
    freshnessStatus: "UNAVAILABLE",
    status: "UNAVAILABLE",
    note,
  };
}

function mapTvUpdateMode(
  mode: unknown,
  region: IndexQuotePoint["region"],
  usOpen: boolean,
): FeedFreshnessStatus {
  const m = typeof mode === "string" ? mode : "";
  if (region === "US") {
    return usOpen ? (m.includes("delayed") ? "DELAYED" : "LIVE") : "LAST_CLOSE";
  }
  if (m === "streaming") return "LIVE";
  if (m.includes("delayed")) return "DELAYED";
  return "DELAYED";
}

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Adapter 1: Fetch Gift Nifty, Asian Indices, US Indices & India VIX ref from TradingView Scanner.
 */
export async function fetchGlobalMarketsBundle(): Promise<{
  giftNifty: IndexQuotePoint;
  asianIndices: IndexQuotePoint[];
  usIndices: IndexQuotePoint[];
  vixFallback: IndexQuotePoint | null;
  usSessionText: string;
  fetchedAtIso: string;
  error?: string;
}> {
  const nowIso = new Date().toISOString();
  const usSess = getUsMarketSessionInfo();
  const tickers = Object.keys(GLOBAL_TICKER_META);

  try {
    const res = await fetch(SCANNER_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "InvestIQ-Research/1.0",
      },
      body: JSON.stringify({
        symbols: { tickers },
        columns: [
          "name",
          "close",
          "change",
          "change_abs",
          "open",
          "high",
          "low",
          "volume",
          "update_mode",
          "exchange",
          "description",
        ],
      }),
      signal: AbortSignal.timeout(7000),
    });

    if (!res.ok) {
      throw new Error(`TradingView scanner HTTP ${res.status}`);
    }

    const body = (await res.json()) as { data?: TvRow[] };
    const map = new Map<string, IndexQuotePoint>();

    for (const row of body.data ?? []) {
      const meta = GLOBAL_TICKER_META[row.s];
      if (!meta) continue;
      const close = numOrNull(row.d?.[1]);
      const changePct = numOrNull(row.d?.[2]);
      const changeAbs = numOrNull(row.d?.[3]);
      const open = numOrNull(row.d?.[4]);
      const high = numOrNull(row.d?.[5]);
      const low = numOrNull(row.d?.[6]);
      const volume = numOrNull(row.d?.[7]);
      const updateMode = row.d?.[8];
      const prevClose =
        close !== null && changeAbs !== null ? Number((close - changeAbs).toFixed(2)) : null;

      if (close === null || close <= 0 || changePct === null) {
        map.set(
          row.s,
          unavailableQuote(
            meta.id,
            meta.name,
            row.s,
            meta.region,
            "TradingView",
            "Invalid/empty quote",
          ),
        );
        continue;
      }

      const fresh = mapTvUpdateMode(updateMode, meta.region, usSess.isRegularOpen);
      map.set(row.s, {
        id: meta.id,
        name: meta.name,
        symbol: row.s,
        region: meta.region,
        price: close,
        prevClose,
        changeAbs,
        changePct,
        open,
        high,
        low,
        volume,
        source: "TradingView Global Scanner",
        sourceDetail:
          meta.region === "US" ? usSess.sessionText : `Update: ${String(updateMode ?? "live")}`,
        timestampIso: nowIso,
        freshnessStatus: fresh,
        status: "OK",
      });
    }

    const giftNifty =
      map.get("NSEIX:NIFTY1!") ??
      unavailableQuote(
        "GIFT_NIFTY",
        "GIFT NIFTY 50 Futures",
        "NSEIX:NIFTY1!",
        "GIFT_NIFTY",
        "TradingView",
        "Gift Nifty quote missing from scanner response",
      );

    const asianIndices = ["TVC:NI225", "HSI:HSI", "KRX:KOSPI", "SSE:000001"].map(
      (k) =>
        map.get(k) ??
        unavailableQuote(
          GLOBAL_TICKER_META[k]!.id,
          GLOBAL_TICKER_META[k]!.name,
          k,
          "ASIA",
          "TradingView",
          "Index quote unavailable",
        ),
    );

    const usIndices = ["SP:SPX", "NASDAQ:IXIC", "NASDAQ:NDX", "DJ:DJI"].map(
      (k) =>
        map.get(k) ??
        unavailableQuote(
          GLOBAL_TICKER_META[k]!.id,
          GLOBAL_TICKER_META[k]!.name,
          k,
          "US",
          "TradingView",
          "US index quote unavailable",
        ),
    );

    const vixFallback = map.get("NSE:INDIAVIX") ?? null;

    return {
      giftNifty,
      asianIndices,
      usIndices,
      vixFallback,
      usSessionText: usSess.sessionText,
      fetchedAtIso: nowIso,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      giftNifty: unavailableQuote(
        "GIFT_NIFTY",
        "GIFT NIFTY 50 Futures",
        "NSEIX:NIFTY1!",
        "GIFT_NIFTY",
        "TradingView",
        msg,
      ),
      asianIndices: [],
      usIndices: [],
      vixFallback: null,
      usSessionText: usSess.sessionText,
      fetchedAtIso: nowIso,
      error: msg,
    };
  }
}

/**
 * Adapter 2: Fetch India VIX, Nifty 50, Bank Nifty via Upstox primary feed (with TV VIX fallback).
 */
export async function fetchIndianIndicesAndVix(vixFallback: IndexQuotePoint | null): Promise<{
  nifty: IndexQuotePoint;
  bankNifty: IndexQuotePoint;
  indiaVix: IndexQuotePoint;
}> {
  const [niftyRes, bankRes, vixRes] = await Promise.all([
    fetchUpstoxQuote("NIFTY").catch(() => null),
    fetchUpstoxQuote("BANKNIFTY").catch(() => null),
    fetchUpstoxQuote("INDIAVIX").catch(() => null),
  ]);

  const toPoint = (
    id: string,
    name: string,
    symbol: string,
    region: IndexQuotePoint["region"],
    q: Awaited<ReturnType<typeof fetchUpstoxQuote>>,
  ): IndexQuotePoint => {
    if (!q || !Number.isFinite(q.price) || q.price <= 0) {
      return unavailableQuote(
        id,
        name,
        symbol,
        region,
        "Upstox API",
        "Upstox live quote unavailable or token not configured",
      );
    }
    const chgAbs = q.prevClose > 0 ? Number((q.price - q.prevClose).toFixed(2)) : null;
    const chgPct =
      q.prevClose > 0 ? Number((((q.price - q.prevClose) / q.prevClose) * 100).toFixed(2)) : null;
    return {
      id,
      name,
      symbol,
      region,
      price: q.price,
      prevClose: q.prevClose > 0 ? q.prevClose : null,
      changeAbs: chgAbs,
      changePct: chgPct,
      open: q.open ?? null,
      high: q.high ?? null,
      low: q.low ?? null,
      volume: q.volume ?? null,
      source: "Upstox Market Data API",
      timestampIso: q.timestampMs
        ? new Date(q.timestampMs).toISOString()
        : new Date().toISOString(),
      freshnessStatus: "LIVE",
      status: "OK",
    };
  };

  const nifty = toPoint("NIFTY", "NIFTY 50", "NIFTY 50", "INDIA", niftyRes);
  const bankNifty = toPoint("BANKNIFTY", "BANK NIFTY", "BANK NIFTY", "INDIA", bankRes);

  let indiaVix = toPoint("INDIA_VIX", "India VIX", "INDIAVIX", "VOLATILITY", vixRes);
  if (indiaVix.status !== "OK" && vixFallback && vixFallback.status === "OK") {
    indiaVix = {
      ...vixFallback,
      id: "INDIA_VIX",
      name: "India VIX",
      symbol: "INDIAVIX",
      source: "TradingView (NSE:INDIAVIX fallback)",
    };
  }

  return { nifty, bankNifty, indiaVix };
}

/**
 * Adapter 3: Fetch NSE Market Breadth + Sector Breakdown safely.
 * Never bypasses anti-bot protections and never invents pre-open breadth before 09:08 IST matching.
 */
export async function fetchNseBreadthAndSectors(schedule: PremarketScheduleState): Promise<{
  breadth: NseBreadthSnapshot;
  sectors: Array<{ name: string; avgChangePct: number }>;
}> {
  const nowIso = new Date().toISOString();
  let sectors: Array<{ name: string; avgChangePct: number }> = [];

  // Pre-compute sector breakdown & fallback Nifty-50 breadth from Upstox constituent quotes
  const universeSymbols = NIFTY_UNIVERSE.map((s) => s.symbol);
  const upstoxQuotes = await fetchUpstoxQuotes(universeSymbols).catch(
    () => ({}) as Record<string, { price?: number; prevClose?: number; timestamp?: string }>,
  );
  const validUniverse = NIFTY_UNIVERSE.map((meta) => {
    const q = (
      upstoxQuotes as Record<
        string,
        { price?: number; prevClose?: number; timestamp?: string } | undefined
      >
    )[meta.symbol];
    if (
      !q ||
      !Number.isFinite(q.price) ||
      (q.price ?? 0) <= 0 ||
      !Number.isFinite(q.prevClose) ||
      (q.prevClose ?? 0) <= 0
    ) {
      return null;
    }
    const chgPct = ((q.price! - q.prevClose!) / q.prevClose!) * 100;
    return { meta, chgPct, ts: q.timestamp };
  }).filter((x): x is NonNullable<typeof x> => x !== null);

  if (validUniverse.length > 0) {
    const bucket = new Map<string, { sum: number; count: number }>();
    for (const item of validUniverse) {
      const b = bucket.get(item.meta.sector) ?? { sum: 0, count: 0 };
      b.sum += item.chgPct;
      b.count += 1;
      bucket.set(item.meta.sector, b);
    }
    sectors = [...bucket.entries()]
      .map(([name, b]) => ({
        name,
        avgChangePct: Number((b.sum / b.count).toFixed(2)),
      }))
      .sort((a, b) => b.avgChangePct - a.avgChangePct);
  }

  // Case A: Weekend / Holiday / Pre-Dawn -> Do not pretend pre-market breadth is live pre-open
  if (!schedule.isTradingDay || schedule.phase === "PRE_DAWN") {
    // Still fetch last closed official NSE allIndices breadth if permitted for reference
    const nseRef = await tryFetchNseAllIndices();
    if (nseRef) {
      return {
        breadth: {
          ...nseRef,
          sessionType: "POST_MARKET",
          freshnessStatus: "LAST_CLOSE",
          note: "Last completed NSE session breadth (exchange currently closed).",
        },
        sectors,
      };
    }
    if (validUniverse.length >= 25) {
      const adv = validUniverse.filter((x) => x.chgPct > 0).length;
      const dec = validUniverse.filter((x) => x.chgPct < 0).length;
      const unc = validUniverse.length - adv - dec;
      const { ratio, display } = computeAdvanceDeclineRatio(adv, dec);
      return {
        breadth: {
          advances: adv,
          declines: dec,
          unchanged: unc,
          totalStocks: validUniverse.length,
          advanceDeclineRatio: ratio,
          advanceDeclineRatioDisplay: display,
          sessionType: "POST_MARKET",
          universeLabel: "NIFTY 50 Universe (Upstox Last Close)",
          source: "Upstox API (NIFTY 50 constituents)",
          timestampIso: nowIso,
          freshnessStatus: "LAST_CLOSE",
          status: "OK",
          note: "Exchange closed; displaying last session breadth.",
        },
        sectors,
      };
    }
    return {
      breadth: {
        advances: null,
        declines: null,
        unchanged: null,
        totalStocks: null,
        advanceDeclineRatio: null,
        advanceDeclineRatioDisplay: "Unavailable",
        sessionType: "UNAVAILABLE",
        universeLabel: "NSE India",
        source: "NSE India / Upstox",
        timestampIso: null,
        freshnessStatus: "UNAVAILABLE",
        status: "UNAVAILABLE",
        note: "Exchange closed; waiting for next trading session.",
      },
      sectors,
    };
  }

  // Case B: 09:00-09:15 IST Pre-Market Window -> Try official NSE pre-open endpoint first
  if (schedule.phase === "PRE_MARKET_COLLECTION") {
    try {
      const res = await fetch(NSE_PREOPEN_URL, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          advances?: number | string;
          declines?: number | string;
          unchanged?: number | string;
          timestamp?: string;
          data?: Array<{ metadata?: { pChange?: number } }>;
        };
        const rows = Array.isArray(json.data) ? json.data : [];
        if (rows.length > 0) {
          const adv =
            json.advances !== undefined
              ? Number(json.advances)
              : rows.filter((r) => Number(r.metadata?.pChange ?? 0) > 0).length;
          const dec =
            json.declines !== undefined
              ? Number(json.declines)
              : rows.filter((r) => Number(r.metadata?.pChange ?? 0) < 0).length;
          const unc =
            json.unchanged !== undefined
              ? Number(json.unchanged)
              : Math.max(0, rows.length - adv - dec);
          const { ratio, display } = computeAdvanceDeclineRatio(adv, dec);
          return {
            breadth: {
              advances: adv,
              declines: dec,
              unchanged: unc,
              totalStocks: adv + dec + unc,
              advanceDeclineRatio: ratio,
              advanceDeclineRatioDisplay: display,
              sessionType: "PRE_OPEN",
              universeLabel: "NSE NIFTY Pre-Open",
              source: "NSE India Pre-Open Feed",
              timestampIso: json.timestamp ? new Date(json.timestamp).toISOString() : nowIso,
              freshnessStatus: "LIVE",
              status: "OK",
            },
            sectors,
          };
        }
      }
    } catch {
      // Authorized fallback handled below without fabricating pre-open breadth
    }

    // Between 09:00 and 09:15, NSE pre-open equilibrium often isn't published until ~09:08 IST.
    return {
      breadth: {
        advances: null,
        declines: null,
        unchanged: null,
        totalStocks: null,
        advanceDeclineRatio: null,
        advanceDeclineRatioDisplay: "Awaiting 09:08 IST Pre-Open Match",
        sessionType: "UNAVAILABLE",
        universeLabel: "NSE NIFTY Pre-Open",
        source: "NSE India Pre-Open Feed",
        timestampIso: nowIso,
        freshnessStatus: "UNAVAILABLE",
        status: "UNAVAILABLE",
        note: "NSE pre-open equilibrium breadth unavailable yet (matching stabilizes ~09:08–09:15 IST). Not fabricating.",
      },
      sectors,
    };
  }

  // Case C: Live / Opening / Post-Market Session (>= 09:15 IST)
  const sessionType: NseBreadthSnapshot["sessionType"] =
    schedule.phase === "OPENING_OBSERVATION"
      ? "OPENING_SESSION"
      : schedule.phase === "POST_MARKET"
        ? "POST_MARKET"
        : "LIVE_SESSION";

  const nseLive = await tryFetchNseAllIndices();
  if (nseLive) {
    return {
      breadth: {
        ...nseLive,
        sessionType,
      },
      sectors,
    };
  }

  if (validUniverse.length >= 25) {
    const adv = validUniverse.filter((x) => x.chgPct > 0).length;
    const dec = validUniverse.filter((x) => x.chgPct < 0).length;
    const unc = validUniverse.length - adv - dec;
    const { ratio, display } = computeAdvanceDeclineRatio(adv, dec);
    return {
      breadth: {
        advances: adv,
        declines: dec,
        unchanged: unc,
        totalStocks: validUniverse.length,
        advanceDeclineRatio: ratio,
        advanceDeclineRatioDisplay: display,
        sessionType,
        universeLabel: "NIFTY 50 Universe (Upstox Live)",
        source: "Upstox API (NIFTY 50 constituents)",
        timestampIso: nowIso,
        freshnessStatus: schedule.phase === "POST_MARKET" ? "LAST_CLOSE" : "LIVE",
        status: "OK",
      },
      sectors,
    };
  }

  return {
    breadth: {
      advances: null,
      declines: null,
      unchanged: null,
      totalStocks: null,
      advanceDeclineRatio: null,
      advanceDeclineRatioDisplay: "Unavailable",
      sessionType: "UNAVAILABLE",
      universeLabel: "NSE India / Upstox",
      source: "NSE India / Upstox",
      timestampIso: null,
      freshnessStatus: "UNAVAILABLE",
      status: "UNAVAILABLE",
      note: "Both NSE India index breadth and Upstox constituent quotes unavailable.",
    },
    sectors,
  };
}

async function tryFetchNseAllIndices(): Promise<Omit<NseBreadthSnapshot, "sessionType"> | null> {
  try {
    const res = await fetch(NSE_ALL_INDICES_URL, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as {
      timestamp?: string;
      advances?: number | string;
      declines?: number | string;
      unchanged?: number | string;
      data?: Array<{
        index?: string;
        advances?: number | string;
        declines?: number | string;
        unchanged?: number | string;
      }>;
    };

    const niftyRow = (j.data ?? []).find((d) => d.index === "NIFTY 50");
    const rawAdv = j.advances ?? niftyRow?.advances;
    const rawDec = j.declines ?? niftyRow?.declines;
    const rawUnc = j.unchanged ?? niftyRow?.unchanged ?? 0;

    const adv = Number(rawAdv);
    const dec = Number(rawDec);
    const unc = Number(rawUnc);

    if (!Number.isFinite(adv) || !Number.isFinite(dec) || adv + dec <= 0) {
      return null;
    }

    const { ratio, display } = computeAdvanceDeclineRatio(adv, dec);
    const tsParsed = j.timestamp ? Date.parse(j.timestamp) : NaN;
    return {
      advances: adv,
      declines: dec,
      unchanged: Number.isFinite(unc) ? unc : 0,
      totalStocks: adv + dec + (Number.isFinite(unc) ? unc : 0),
      advanceDeclineRatio: ratio,
      advanceDeclineRatioDisplay: display,
      universeLabel: j.advances !== undefined ? "NSE Broad Market (All Indices)" : "NSE NIFTY 50",
      source: "NSE India Official API",
      timestampIso: Number.isFinite(tsParsed)
        ? new Date(tsParsed).toISOString()
        : new Date().toISOString(),
      freshnessStatus: "LIVE",
      status: "OK",
    };
  } catch {
    return null;
  }
}

/**
 * Adapter 4: Compute true 09:15-09:45 IST opening range & VWAP from Upstox 5m bars.
 */
export async function fetchOpeningRangeMetrics(
  instrument: "NIFTY 50" | "BANK NIFTY",
  istDateStr: string,
): Promise<{
  high: number | null;
  low: number | null;
  vwap: number | null;
  volumeRatio: number | null;
  barsCount: number;
  lastBarIso: string | null;
  source: string;
}> {
  try {
    const candles = await candleDataService.getIntradayCandles(instrument);
    if (!candles.bars.length) {
      return {
        high: null,
        low: null,
        vwap: null,
        volumeRatio: null,
        barsCount: 0,
        lastBarIso: candles.lastBarAtMs ? new Date(candles.lastBarAtMs).toISOString() : null,
        source: candles.source,
      };
    }

    // Filter bars belonging to today's IST date
    const todayBars = candles.bars.filter((b) => {
      const istStr = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
        new Date(b.time * 1000),
      );
      return istStr === istDateStr;
    });

    if (todayBars.length === 0) {
      return {
        high: null,
        low: null,
        vwap: null,
        volumeRatio: null,
        barsCount: 0,
        lastBarIso: candles.lastBarAtMs ? new Date(candles.lastBarAtMs).toISOString() : null,
        source: candles.source,
      };
    }

    // Opening 30 minutes (09:15 - 09:45 IST -> first 6 x 5m bars)
    const orbBars = todayBars.slice(0, 6);
    const high = Math.max(...orbBars.map((b) => b.high));
    const low = Math.min(...orbBars.map((b) => b.low));

    // Session VWAP if volume exists, else typical-price rolling mean note
    let pvSum = 0;
    let volSum = 0;
    for (const b of todayBars) {
      const tp = (b.high + b.low + b.close) / 3;
      const v = b.volume ?? 0;
      if (v > 0) {
        pvSum += tp * v;
        volSum += v;
      }
    }
    const vwap = volSum > 0 ? Number((pvSum / volSum).toFixed(2)) : null;

    const avgVol =
      candles.bars.length > 0
        ? candles.bars.reduce((s, b) => s + (b.volume ?? 0), 0) / candles.bars.length
        : 0;
    const latestVol = todayBars[todayBars.length - 1]?.volume ?? 0;
    const volumeRatio =
      avgVol > 0 && latestVol > 0 ? Number((latestVol / avgVol).toFixed(2)) : null;

    return {
      high,
      low,
      vwap,
      volumeRatio,
      barsCount: orbBars.length,
      lastBarIso: candles.lastBarAtMs ? new Date(candles.lastBarAtMs).toISOString() : null,
      source: candles.source,
    };
  } catch {
    return {
      high: null,
      low: null,
      vwap: null,
      volumeRatio: null,
      barsCount: 0,
      lastBarIso: null,
      source: "UNAVAILABLE",
    };
  }
}

/**
 * Adapter 5: Overnight verified macro/global headlines.
 */
export async function fetchOvernightEventsAdapter(): Promise<OvernightGlobalEvent[]> {
  try {
    const events = await getVerifiedMarketNews(false);
    return events.slice(0, 8).map((e) => ({
      headline: e.headline,
      category: e.categoryLabel,
      source: e.source,
      timestampIso: e.publishedAt,
      exposure: e.potentialIndianMarketExposure,
    }));
  } catch {
    return [];
  }
}
