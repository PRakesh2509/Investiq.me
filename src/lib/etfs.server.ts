/**
 * Server ETF Engine Powered 100% by Groww Market Data API (`etfs.server.ts`)
 *
 * Runs concurrently alongside Upstox (Stocks & F&O use Upstox; ETFs use Groww):
 * - Instrument Master: Groww official `https://growwapi-assets.groww.in/instruments/instrument.csv`
 * - Live List Quotes: Groww `/v1/live-data/ltp` & `/v1/live-data/ohlc` (batches of 50)
 * - Live Detail Quote & Order Block (Top-5 Bid/Ask Depth): Groww `/v1/live-data/quote`
 * - Daily Historical OHLCV: Groww `/v1/historical/candles` (`1day` in <=2y chunks back to 2000-01-01,
 *   scanning backward from today IST & stopping once prior history empties, cached once per IST day)
 * - Live Intraday Graph: Groww `/v1/historical/candles` (`1minute`, `5minute`, `15minute`)
 * - Fail-Closed Auth: whenever the Groww Access Token is missing, expired (06:00 AM IST), or rejected,
 *   every ETF endpoint returns `status: "GROWW_UNAVAILABLE"` (never mixes stale or Upstox data).
 */

import { readVaultJson, writeVaultJson } from "./cloud-vault.server.ts";
import {
  buildDateRangeChunks,
  buildEtfOrderBookFromQuotePayload,
  buildMergedEtfCatalog,
  mergeGrowwCandles,
  parseGrowwCashInfCsv,
  parseGrowwOhlcField,
  unavailableHoldingsResult,
  type EtfDailyCandle,
  type EtfDetailSnapshot,
  type EtfExchange,
  type EtfListing,
  type EtfListSnapshot,
  type EtfOrderBook,
} from "./etfs.ts";
import { assertAllowedGrowwEndpoint } from "./groww-allowlist.ts";
import {
  buildGrowwRestHeaders,
  confirmAndHandleGrowwAuthFailure,
  ensureGrowwCredentialsLoaded,
  getGrowwCredentialsInternal,
  getUnifiedGrowwStatus,
  probeGrowwMarketDataToken,
  recordGrowwMarketDataSuccess,
} from "./groww-token-store.server.ts";

const GROWW_INSTRUMENT_CSV_URL = "https://growwapi-assets.groww.in/instruments/instrument.csv";
const EARLIEST_DAILY_DATE = "2000-01-01";
const CATALOG_CACHE_TTL_MS = 12 * 3600 * 1000;
const QUOTES_CACHE_TTL_MS = 45 * 1000;
const TOKEN_PROBE_TTL_MS = 120 * 1000;
const VAULT_ETF_INDEX_PATH = "vault/groww-etf-available-from-v1.json";

class GrowwAuthError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 401) {
    super(message);
    this.statusCode = statusCode;
  }
}

type CatalogCacheEntry = {
  istDateStr: string;
  fetchedAtMs: number;
  etfs: EtfListing[];
};

type QuoteCacheEntry = {
  fetchedAtMs: number;
  byKey: Map<
    string,
    { lastPrice: number; prevClose: number; dayChange: number; dayChangePct: number }
  >;
};

type DailyHistoryCacheEntry = {
  istDateStr: string;
  cachedAtMs: number;
  candles: EtfDailyCandle[];
  dataAvailableFrom: string | null;
  latestDate: string | null;
};

let catalogCache: CatalogCacheEntry | null = null;
let quotesCache: QuoteCacheEntry | null = null;
let lastTokenProbe: { token: string; ok: boolean; checkedAtMs: number; error?: string } | null =
  null;
const dailyHistoryCache = new Map<string, DailyHistoryCacheEntry>();
const discoveredFromByIsin = new Map<string, string>();
let vaultIndexLoaded = false;

function getIstClock(now = new Date()): { istDateStr: string; nowIstFormatted: string } {
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const istDateStr = ist.toISOString().slice(0, 10);
  const nowIstFormatted = `${istDateStr} ${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())}:${pad(ist.getUTCSeconds())}`;
  return { istDateStr, nowIstFormatted };
}

async function growwApiGetJson<T = Record<string, unknown>>(
  fullUrl: string,
  token: string,
): Promise<T> {
  const safeUrl = assertAllowedGrowwEndpoint(fullUrl);
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(safeUrl, {
      headers: buildGrowwRestHeaders(token, false),
      signal: AbortSignal.timeout(8000),
    });

    const json = (await res.json().catch(() => null)) as
      | (T & {
          status?: string;
          payload?: T;
          error?: { displayMessage?: string; message?: string };
        })
      | null;

    if (!res.ok || json?.status === "FAILURE") {
      const msg =
        json?.error?.displayMessage || json?.error?.message || `Groww API HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) {
        const confirmed = await confirmAndHandleGrowwAuthFailure(res.status, msg, token);
        if (confirmed) throw new GrowwAuthError(msg, res.status);
        throw new Error(msg);
      }
      if (res.status >= 500 && attempt === 0) continue;
      throw new Error(msg);
    }

    recordGrowwMarketDataSuccess();
    return (json && "payload" in json && json.payload ? json.payload : json) as T;
  }
  throw new Error("Groww request failed");
}

async function loadVaultDiscoveredFromIndex(): Promise<void> {
  if (vaultIndexLoaded) return;
  vaultIndexLoaded = true;
  try {
    const res = await readVaultJson<Record<string, string>>(VAULT_ETF_INDEX_PATH);
    if (res.found && res.data && typeof res.data === "object") {
      for (const [isin, dateStr] of Object.entries(res.data)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
          discoveredFromByIsin.set(isin, dateStr);
        }
      }
    }
  } catch {
    /* Cloud Vault optional */
  }
}

async function persistDiscoveredFromDate(isin: string, dateStr: string): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return;
  if (discoveredFromByIsin.get(isin) === dateStr) return;
  discoveredFromByIsin.set(isin, dateStr);
  try {
    const obj: Record<string, string> = {};
    for (const [k, v] of discoveredFromByIsin.entries()) obj[k] = v;
    await writeVaultJson(VAULT_ETF_INDEX_PATH, obj);
  } catch {
    /* Cloud Vault optional */
  }
}

async function requireActiveGrowwToken(
  forceProbe = false,
  request?: Request,
): Promise<{ ok: true; token: string } | { ok: false; reason: string }> {
  await ensureGrowwCredentialsLoaded(false, request);
  const status = getUnifiedGrowwStatus();
  const creds = getGrowwCredentialsInternal();
  const token = creds?.accessToken?.trim() || "";

  if (!token) {
    return {
      ok: false,
      reason:
        "Groww ETF Access Token is missing or disconnected. Paste your daily Groww Access Token in Admin Panel -> API Keys.",
    };
  }

  if (status.isExpired) {
    return {
      ok: false,
      reason:
        status.lastError ||
        "Groww Access Token expired at 06:00 AM IST. Paste today's Groww Access Token in Admin Panel.",
    };
  }

  const nowMs = Date.now();
  const savedMs = status.savedAt ? Date.parse(status.savedAt) : 0;
  const lastValMs = status.validatedAt ? Date.parse(status.validatedAt) : 0;

  if (!forceProbe && status.authStatus === "SUBSCRIPTION_REQUIRED" && status.lastError) {
    return { ok: false, reason: status.lastError };
  }

  const cachedValid =
    !forceProbe &&
    lastTokenProbe &&
    lastTokenProbe.token === token &&
    (!savedMs || lastTokenProbe.checkedAtMs >= savedMs) &&
    nowMs - lastTokenProbe.checkedAtMs < TOKEN_PROBE_TTL_MS;

  if (!forceProbe && !cachedValid && lastValMs && nowMs - lastValMs < TOKEN_PROBE_TTL_MS) {
    lastTokenProbe = { token, ok: true, checkedAtMs: lastValMs };
    return { ok: true, token };
  }

  if (cachedValid && lastTokenProbe) {
    return lastTokenProbe.ok
      ? { ok: true, token }
      : { ok: false, reason: lastTokenProbe.error ?? "Groww Access Token rejected." };
  }

  const probe = await probeGrowwMarketDataToken(token);
  if (!probe.ok && (probe.status === 401 || probe.status === 403)) {
    const reason =
      probe.status === 403
        ? `Groww Free Tier / Subscription limit (HTTP 403): ${probe.message}. Groww Free Tier (Rs 0/mo) excludes /v1/live-data/* and /v1/historical/* (paid Market Data API subscription required on Groww Web).`
        : `Groww rejected Access Token (HTTP ${probe.status}): ${probe.message}`;
    lastTokenProbe = { token, ok: false, checkedAtMs: nowMs, error: reason };
    return { ok: false, reason };
  }

  lastTokenProbe = { token, ok: true, checkedAtMs: nowMs };
  return { ok: true, token };
}

async function getMergedGrowwEtfCatalogForToday(
  istDateStr: string,
  forceRefresh = false,
): Promise<EtfListing[]> {
  if (
    !forceRefresh &&
    catalogCache &&
    catalogCache.istDateStr === istDateStr &&
    Date.now() - catalogCache.fetchedAtMs < CATALOG_CACHE_TTL_MS
  ) {
    return catalogCache.etfs;
  }

  await loadVaultDiscoveredFromIndex();
  const url = assertAllowedGrowwEndpoint(GROWW_INSTRUMENT_CSV_URL);
  const res = await fetch(url, {
    headers: { Accept: "text/csv,*/*" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`Groww instrument CSV returned HTTP ${res.status}`);
  }
  const csvText = await res.text();
  const rows = parseGrowwCashInfCsv(csvText);
  const etfs = buildMergedEtfCatalog(rows);
  catalogCache = { istDateStr, fetchedAtMs: Date.now(), etfs };
  return etfs;
}

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

async function fetchBatchLtpOhlcForEtfs(
  etfs: EtfListing[],
  token: string,
  forceRefresh = false,
): Promise<
  Map<string, { lastPrice: number; prevClose: number; dayChange: number; dayChangePct: number }>
> {
  const symKeys = etfs.map((e) => `${e.primaryExchange}_${e.primaryTradingSymbol}`);
  if (
    !forceRefresh &&
    quotesCache &&
    Date.now() - quotesCache.fetchedAtMs < QUOTES_CACHE_TTL_MS &&
    symKeys.every((k) => quotesCache!.byKey.has(k))
  ) {
    return quotesCache.byKey;
  }

  const byKey = new Map<
    string,
    { lastPrice: number; prevClose: number; dayChange: number; dayChangePct: number }
  >();

  // Groww supports up to 50 exchange_symbols per LTP/OHLC call
  const chunks: string[][] = [];
  for (let i = 0; i < symKeys.length; i += 50) {
    chunks.push(symKeys.slice(i, i + 50));
  }

  for (let i = 0; i < chunks.length; i += 4) {
    const wave = chunks.slice(i, i + 4);
    await Promise.all(
      wave.map(async (chunk) => {
        const qs = new URLSearchParams({
          segment: "CASH",
          exchange_symbols: chunk.join(","),
        });
        const [ltpObj, ohlcObj] = await Promise.all([
          growwApiGetJson<Record<string, unknown>>(
            `https://api.groww.in/v1/live-data/ltp?${qs.toString()}`,
            token,
          ).catch((e) => {
            if (e instanceof GrowwAuthError) throw e;
            return {} as Record<string, unknown>;
          }),
          growwApiGetJson<Record<string, unknown>>(
            `https://api.groww.in/v1/live-data/ohlc?${qs.toString()}`,
            token,
          ).catch((e) => {
            if (e instanceof GrowwAuthError) throw e;
            return {} as Record<string, unknown>;
          }),
        ]);

        for (const key of chunk) {
          const rawLtp = ltpObj[key];
          const ltp = num(
            typeof rawLtp === "object" && rawLtp !== null
              ? (rawLtp as { ltp?: unknown }).ltp
              : rawLtp,
          );
          const ohlcRaw = ohlcObj[key];
          const ohlcInner =
            typeof ohlcRaw === "object" && ohlcRaw !== null && "ohlc" in ohlcRaw
              ? (ohlcRaw as { ohlc?: unknown }).ohlc
              : ohlcRaw;
          const ohlc = parseGrowwOhlcField(ohlcInner);
          const price = ltp > 0 ? ltp : num(ohlc.close);
          if (!(price > 0)) continue;

          const prevClose = num(ohlc.close) > 0 ? num(ohlc.close) : price;
          const dayChange = +(price - prevClose).toFixed(2);
          const dayChangePct = prevClose > 0 ? +((dayChange / prevClose) * 100).toFixed(2) : 0;
          byKey.set(key, {
            lastPrice: +price.toFixed(2),
            prevClose,
            dayChange,
            dayChangePct,
          });
        }
      }),
    );
  }

  quotesCache = { fetchedAtMs: Date.now(), byKey };
  return byKey;
}

async function fetchSingleGrowwQuoteAndOrderBook(
  etf: EtfListing,
  token: string,
): Promise<{
  lastPrice: number | null;
  prevClose: number | null;
  dayChange: number | null;
  dayChangePct: number | null;
  orderBook: EtfOrderBook | null;
}> {
  const candidates: Array<{ exchange: EtfExchange; tradingSymbol: string }> = [
    { exchange: etf.primaryExchange, tradingSymbol: etf.primaryTradingSymbol },
  ];
  if (etf.bseTradingSymbol && etf.primaryExchange !== "BSE") {
    candidates.push({ exchange: "BSE", tradingSymbol: etf.bseTradingSymbol });
  }

  for (const c of candidates) {
    try {
      const qs = new URLSearchParams({
        exchange: c.exchange,
        segment: "CASH",
        trading_symbol: c.tradingSymbol,
      });
      const payload = await growwApiGetJson<Record<string, unknown>>(
        `https://api.groww.in/v1/live-data/quote?${qs.toString()}`,
        token,
      );
      const orderBook = buildEtfOrderBookFromQuotePayload(payload, c);
      const ohlc = parseGrowwOhlcField(payload.ohlc);
      const lastPrice =
        orderBook?.lastPrice ?? (ohlc.close && ohlc.close > 0 ? +ohlc.close.toFixed(2) : null);

      const rawDayChg =
        typeof payload.day_change === "number" && Number.isFinite(payload.day_change)
          ? payload.day_change
          : null;
      const rawDayChgPct =
        typeof payload.day_change_perc === "number" && Number.isFinite(payload.day_change_perc)
          ? payload.day_change_perc
          : null;
      const prevClose =
        lastPrice !== null && rawDayChg !== null
          ? +(lastPrice - rawDayChg).toFixed(2)
          : ohlc.close && ohlc.close > 0
            ? ohlc.close
            : lastPrice;
      const dayChange =
        rawDayChg !== null
          ? +rawDayChg.toFixed(2)
          : lastPrice !== null && prevClose !== null
            ? +(lastPrice - prevClose).toFixed(2)
            : null;
      const dayChangePct =
        rawDayChgPct !== null
          ? +rawDayChgPct.toFixed(2)
          : dayChange !== null && prevClose && prevClose > 0
            ? +((dayChange / prevClose) * 100).toFixed(2)
            : null;

      return { lastPrice, prevClose, dayChange, dayChangePct, orderBook };
    } catch (err) {
      if (err instanceof GrowwAuthError) throw err;
    }
  }

  return {
    lastPrice: null,
    prevClose: null,
    dayChange: null,
    dayChangePct: null,
    orderBook: null,
  };
}

async function fetchGrowwDailyHistoryChunked(
  etf: EtfListing,
  istDateStr: string,
  token: string,
): Promise<{
  candles: EtfDailyCandle[];
  dataAvailableFrom: string | null;
  latestDate: string | null;
}> {
  const target = {
    exchange: etf.primaryExchange,
    tradingSymbol: etf.primaryTradingSymbol,
    growwSymbol: etf.primaryGrowwSymbol,
  };
  // Scan backward from newest 2-year chunk cleanly within Groww 1,080-day per-request cap
  const chunksDesc = buildDateRangeChunks(EARLIEST_DAILY_DATE, istDateStr, 2).reverse();
  const collected: unknown[][][] = [];
  let consecutiveEmptyBeforeData = 0;

  for (let i = 0; i < chunksDesc.length; i += 3) {
    const wave = chunksDesc.slice(i, i + 3);
    const waveArrays = await Promise.all(
      wave.map(async (chunk) => {
        const startTime = `${chunk.fromDate} 09:00:00`;
        const endTime = `${chunk.toDate} 15:35:00`;
        try {
          const qsV2 = new URLSearchParams({
            exchange: target.exchange,
            segment: "CASH",
            groww_symbol: target.growwSymbol,
            start_time: startTime,
            end_time: endTime,
            candle_interval: "1day",
          });
          const res = await growwApiGetJson<{ candles?: unknown[][] }>(
            `https://api.groww.in/v1/historical/candles?${qsV2.toString()}`,
            token,
          );
          if (Array.isArray(res?.candles) && res.candles.length > 0) {
            return res.candles;
          }
        } catch (err) {
          if (err instanceof GrowwAuthError) throw err;
        }

        // Clean fallback to Groww /v1/historical/candle/range if needed
        try {
          const qsV1 = new URLSearchParams({
            exchange: target.exchange,
            segment: "CASH",
            trading_symbol: target.tradingSymbol,
            start_time: startTime,
            end_time: endTime,
            interval_in_minutes: "1440",
          });
          const res = await growwApiGetJson<{ candles?: unknown[][] }>(
            `https://api.groww.in/v1/historical/candle/range?${qsV1.toString()}`,
            token,
          );
          return Array.isArray(res?.candles) ? res.candles : [];
        } catch (err) {
          if (err instanceof GrowwAuthError) throw err;
          return [];
        }
      }),
    );

    let waveHadData = false;
    for (const arr of waveArrays) {
      if (arr.length > 0) {
        waveHadData = true;
        collected.push(arr);
      }
    }
    if (waveHadData) {
      consecutiveEmptyBeforeData = 0;
    } else if (collected.length > 0) {
      consecutiveEmptyBeforeData++;
      if (consecutiveEmptyBeforeData >= 1) break;
    }
  }

  return mergeGrowwCandles(collected, false);
}

async function fetchGrowwIntradayHistory(
  etf: EtfListing,
  timeframe: "live_1m" | "live_5m" | "live_15m",
  token: string,
): Promise<EtfDailyCandle[]> {
  const { nowIstFormatted } = getIstClock();
  const istStart = new Date(Date.now() - 3 * 86_400_000 + 5.5 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);
  const startTime = `${istStart} 09:15:00`;
  const candleInterval =
    timeframe === "live_1m" ? "1minute" : timeframe === "live_5m" ? "5minute" : "15minute";
  const intervalMins = timeframe === "live_1m" ? "1" : timeframe === "live_5m" ? "5" : "15";

  try {
    const qsV2 = new URLSearchParams({
      exchange: etf.primaryExchange,
      segment: "CASH",
      groww_symbol: etf.primaryGrowwSymbol,
      start_time: startTime,
      end_time: nowIstFormatted,
      candle_interval: candleInterval,
    });
    const res = await growwApiGetJson<{ candles?: unknown[][] }>(
      `https://api.groww.in/v1/historical/candles?${qsV2.toString()}`,
      token,
    );
    if (Array.isArray(res?.candles) && res.candles.length > 0) {
      return mergeGrowwCandles([res.candles], true).candles;
    }
  } catch (err) {
    if (err instanceof GrowwAuthError) throw err;
  }

  try {
    const qsV1 = new URLSearchParams({
      exchange: etf.primaryExchange,
      segment: "CASH",
      trading_symbol: etf.primaryTradingSymbol,
      start_time: startTime,
      end_time: nowIstFormatted,
      interval_in_minutes: intervalMins,
    });
    const res = await growwApiGetJson<{ candles?: unknown[][] }>(
      `https://api.groww.in/v1/historical/candle/range?${qsV1.toString()}`,
      token,
    );
    if (Array.isArray(res?.candles) && res.candles.length > 0) {
      return mergeGrowwCandles([res.candles], true).candles;
    }
  } catch (err) {
    if (err instanceof GrowwAuthError) throw err;
  }

  return [];
}

/**
 * Returns complete NSE + BSE ETF list merged by ISIN with live Groww LTP/day-change.
 * Fails closed (`status: "GROWW_UNAVAILABLE"`) when Groww token is missing, expired, or rejected.
 */
export async function getEtfListSnapshot(
  forceRefresh = false,
  request?: Request,
): Promise<EtfListSnapshot> {
  const { istDateStr } = getIstClock();
  const auth = await requireActiveGrowwToken(forceRefresh, request);
  if (!auth.ok) {
    return {
      ok: false,
      status: "GROWW_UNAVAILABLE",
      error: auth.reason,
      source: "Groww API (Token Required)",
      istDateStr,
      fetchedAtIso: new Date().toISOString(),
      totalCount: 0,
      etfs: [],
    };
  }

  try {
    const catalog = await getMergedGrowwEtfCatalogForToday(istDateStr, forceRefresh);
    const quotesMap = await fetchBatchLtpOhlcForEtfs(catalog, auth.token, forceRefresh);

    const enriched: EtfListing[] = catalog.map((item) => {
      const q =
        quotesMap.get(`${item.primaryExchange}_${item.primaryTradingSymbol}`) ??
        (item.bseTradingSymbol ? quotesMap.get(`BSE_${item.bseTradingSymbol}`) : undefined);
      const cachedHist = dailyHistoryCache.get(`${item.isin}:${istDateStr}`);
      const knownFrom =
        cachedHist?.dataAvailableFrom ?? discoveredFromByIsin.get(item.isin) ?? null;

      return {
        ...item,
        lastPrice: q?.lastPrice ?? null,
        prevClose: q?.prevClose ?? null,
        dayChange: q?.dayChange ?? null,
        dayChangePct: q?.dayChangePct ?? null,
        dataAvailableFrom: knownFrom,
      };
    });

    return {
      ok: true,
      status: "OK",
      source: "Groww Official Instrument Master (NSE + BSE) & Live Quotes API",
      istDateStr,
      fetchedAtIso: new Date().toISOString(),
      totalCount: enriched.length,
      etfs: enriched,
    };
  } catch (err) {
    if (err instanceof GrowwAuthError) {
      lastTokenProbe = {
        token: auth.token,
        ok: false,
        checkedAtMs: Date.now(),
        error: err.message,
      };
      return {
        ok: false,
        status: "GROWW_UNAVAILABLE",
        error: err.message,
        source: "Groww API (Token Rejected)",
        istDateStr,
        fetchedAtIso: new Date().toISOString(),
        totalCount: 0,
        etfs: [],
      };
    }
    throw err;
  }
}

/**
 * Fetches full Groww daily history (cached per trading day), live intraday graph (`1m`/`5m`/`15m`),
 * and Live Order Block / Market Depth for a single ETF by ISIN or symbol.
 */
export async function getEtfDetailSnapshot(
  rawIsin: string,
  opts?: { forceRefresh?: boolean; timeframe?: string; request?: Request },
): Promise<EtfDetailSnapshot> {
  const { istDateStr } = getIstClock();
  const isin = String(rawIsin ?? "")
    .trim()
    .toUpperCase();
  const forceRefresh = Boolean(opts?.forceRefresh);
  const tfRaw = String(opts?.timeframe ?? "").toLowerCase();
  const intradayTimeframe: "live_1m" | "live_5m" | "live_15m" | null =
    tfRaw === "live_1m" || tfRaw === "live_5m" || tfRaw === "live_15m" ? tfRaw : null;

  const auth = await requireActiveGrowwToken(forceRefresh, opts?.request);
  if (!auth.ok) {
    return {
      ok: false,
      status: "GROWW_UNAVAILABLE",
      error: auth.reason,
      source: "Groww API (Token Required)",
      istDateStr,
      cachedForDay: false,
      etf: null,
      dataAvailableFrom: null,
      latestDate: null,
      history: [],
      intradayTimeframe,
      intradayHistory: [],
      orderBook: null,
      holdings: unavailableHoldingsResult(),
    };
  }

  try {
    const catalog = await getMergedGrowwEtfCatalogForToday(istDateStr, false);
    const base = catalog.find(
      (e) =>
        e.isin === isin ||
        e.symbol === isin ||
        e.altSymbol === isin ||
        e.primaryGrowwSymbol.toUpperCase() === isin,
    );
    if (!base) {
      return {
        ok: false,
        status: "NOT_FOUND",
        error: `No listed NSE/BSE ETF matched ISIN or symbol "${isin}" in Groww instrument master.`,
        source: "Groww Official Instrument Master",
        istDateStr,
        cachedForDay: false,
        etf: null,
        dataAvailableFrom: null,
        latestDate: null,
        history: [],
        intradayTimeframe,
        intradayHistory: [],
        orderBook: null,
        holdings: unavailableHoldingsResult(),
      };
    }

    const cacheKey = `${base.isin}:${istDateStr}`;
    let dailyEntry = !forceRefresh ? dailyHistoryCache.get(cacheKey) : undefined;
    const cachedForDay = Boolean(dailyEntry);

    const [liveQuote, intradayHistory] = await Promise.all([
      fetchSingleGrowwQuoteAndOrderBook(base, auth.token),
      intradayTimeframe
        ? fetchGrowwIntradayHistory(base, intradayTimeframe, auth.token)
        : Promise.resolve([]),
    ]);

    if (!dailyEntry) {
      const hist = await fetchGrowwDailyHistoryChunked(base, istDateStr, auth.token);
      if (hist.dataAvailableFrom) {
        await persistDiscoveredFromDate(base.isin, hist.dataAvailableFrom);
      }
      dailyEntry = {
        istDateStr,
        cachedAtMs: Date.now(),
        candles: hist.candles,
        dataAvailableFrom: hist.dataAvailableFrom,
        latestDate: hist.latestDate,
      };
      dailyHistoryCache.set(cacheKey, dailyEntry);
    }

    const enrichedEtf: EtfListing = {
      ...base,
      lastPrice: liveQuote.lastPrice,
      prevClose: liveQuote.prevClose,
      dayChange: liveQuote.dayChange,
      dayChangePct: liveQuote.dayChangePct,
      dataAvailableFrom: dailyEntry.dataAvailableFrom,
    };

    return {
      ok: true,
      status: "OK",
      source: "Groww Market Data API (Live Quote, Depth & V2 Historical Candles)",
      istDateStr,
      cachedForDay,
      etf: enrichedEtf,
      dataAvailableFrom: dailyEntry.dataAvailableFrom,
      latestDate: dailyEntry.latestDate,
      history: dailyEntry.candles,
      intradayTimeframe,
      intradayHistory,
      orderBook: liveQuote.orderBook,
      holdings: unavailableHoldingsResult(),
    };
  } catch (err) {
    if (err instanceof GrowwAuthError) {
      lastTokenProbe = {
        token: auth.token,
        ok: false,
        checkedAtMs: Date.now(),
        error: err.message,
      };
      return {
        ok: false,
        status: "GROWW_UNAVAILABLE",
        error: err.message,
        source: "Groww API (Token Rejected)",
        istDateStr,
        cachedForDay: false,
        etf: null,
        dataAvailableFrom: null,
        latestDate: null,
        history: [],
        intradayTimeframe,
        intradayHistory: [],
        orderBook: null,
        holdings: unavailableHoldingsResult(),
      };
    }
    throw err;
  }
}
