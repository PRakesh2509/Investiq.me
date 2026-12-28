/**
 * Server ETF Engine (`etfs.server.ts`)
 *
 * Data Policy (Upstox API ONLY for market data):
 * - Instrument Master: official compressed JSON (`NSE.json.gz`, `BSE.json.gz`) from `assets.upstox.com`
 * - Live Quotes: Upstox `/v2/market-quote/quotes` in controlled batches
 * - Historical Daily OHLCV: Upstox V3 (`/v3/historical-candle/:key/days/1/:to/:from` in 10-year chunks
 *   from 2000-01-01 to today IST) with V2 1-year fallback if needed
 * - Server Daily Caching: catalog, historical OHLCV, and discovered `dataAvailableFrom` dates are
 *   cached once per IST trading day (in-memory isolate + Cloud Vault metadata index when configured)
 * - Fail-Closed Auth: whenever the Upstox token is missing, expired, or rejected, returns
 *   `status: "UPSTOX_UNAVAILABLE"` cleanly on every ETF endpoint
 * - Holdings: zero placeholders/estimates — returns honest `UNAVAILABLE` state until a structured,
 *   machine-readable official NSE/AMC disclosure source is available
 */

import { readVaultJson, writeVaultJson } from "./cloud-vault.server.ts";
import {
  buildDateRangeChunks,
  buildMergedEtfCatalog,
  mergeDailyOhlcvCandles,
  unavailableHoldingsResult,
  type EtfDetailSnapshot,
  type EtfListing,
  type EtfListSnapshot,
  type UpstoxInstrumentRow,
} from "./etfs.ts";
import { assertAllowedUpstoxEndpoint } from "./upstox-allowlist.ts";
import {
  resolveUpstoxAccessToken,
  upstoxGet,
  UpstoxAuthError,
  verifyUpstoxToken,
} from "./upstox.server.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
} from "./upstox-token-store.server.ts";

const NSE_INSTRUMENTS_URL =
  "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz";
const BSE_INSTRUMENTS_URL =
  "https://assets.upstox.com/market-quote/instruments/exchange/BSE.json.gz";

const EARLIEST_UPSTOX_DAILY_DATE = "2000-01-01";
const CATALOG_CACHE_TTL_MS = 12 * 3600 * 1000;
const QUOTES_CACHE_TTL_MS = 45 * 1000;
const TOKEN_PROBE_TTL_MS = 120 * 1000;
const VAULT_ETF_INDEX_PATH = "vault/etf-available-from-v1.json";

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

type DetailCacheEntry = {
  istDateStr: string;
  cachedAtMs: number;
  snapshot: EtfDetailSnapshot;
};

let catalogCache: CatalogCacheEntry | null = null;
let quotesCache: QuoteCacheEntry | null = null;
let lastTokenProbe: { token: string; ok: boolean; checkedAtMs: number; error?: string } | null =
  null;
const detailDailyCache = new Map<string, DetailCacheEntry>();
const discoveredFromByIsin = new Map<string, string>();
let vaultIndexLoaded = false;

function getIstDateStr(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  return `${map.year ?? "2026"}-${map.month ?? "01"}-${map.day ?? "01"}`;
}

async function gunzipJson<T>(url: string): Promise<T> {
  assertAllowedUpstoxEndpoint(url);
  const res = await fetch(url, {
    headers: { Accept: "application/json, application/gzip, */*" },
  });
  if (!res.ok) {
    throw new Error(`Upstox instrument master returned HTTP ${res.status} for ${url}`);
  }
  if (res.body && typeof DecompressionStream === "function") {
    const decompressed = res.body.pipeThrough(new DecompressionStream("gzip"));
    return (await new Response(decompressed).json()) as T;
  }
  const zlib = await import("node:zlib");
  const buf = Buffer.from(await res.arrayBuffer());
  return JSON.parse(zlib.gunzipSync(buf).toString("utf8")) as T;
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

/**
 * Verifies that an active, non-expired, accepted Upstox Access Token is present before any ETF fetch.
 * Never allows cached ETF pages to masquerade as live when Upstox authentication fails.
 */
async function requireActiveUpstoxToken(
  forceProbe = false,
): Promise<{ ok: true; token: string } | { ok: false; reason: string }> {
  await ensureUpstoxCredentialsLoaded();
  const status = getUnifiedUpstoxStatus();
  const token = await resolveUpstoxAccessToken().catch(() => "");

  if (!token) {
    return {
      ok: false,
      reason:
        "Upstox Access Token is missing or disconnected. Configure it in Admin Panel -> Upstox Connection.",
    };
  }

  if (status.connected === false && status.isExpired && status.tokenKind !== "ANALYTICS_1Y") {
    return {
      ok: false,
      reason:
        status.lastError ||
        "Upstox Access Token expired at 03:30 AM IST. Re-authenticate in Admin Panel.",
    };
  }

  const nowMs = Date.now();
  const lastValidatedMs = status.validatedAt ? Date.parse(status.validatedAt) : 0;
  const cachedProbeValid =
    !forceProbe &&
    lastTokenProbe &&
    lastTokenProbe.token === token &&
    nowMs - lastTokenProbe.checkedAtMs < TOKEN_PROBE_TTL_MS;

  if (
    !forceProbe &&
    !cachedProbeValid &&
    lastValidatedMs &&
    nowMs - lastValidatedMs < TOKEN_PROBE_TTL_MS
  ) {
    lastTokenProbe = { token, ok: true, checkedAtMs: lastValidatedMs };
    return { ok: true, token };
  }

  if (cachedProbeValid && lastTokenProbe) {
    return lastTokenProbe.ok
      ? { ok: true, token }
      : { ok: false, reason: lastTokenProbe.error ?? "Upstox Access Token rejected." };
  }

  const probe = await verifyUpstoxToken(token);
  if (!probe.ok && /401|403|unauthor|expired|invalid|token|rejected/i.test(probe.error ?? "")) {
    const reason = `Upstox rejected Access Token: ${probe.error ?? "Unauthorized"}`;
    lastTokenProbe = { token, ok: false, checkedAtMs: nowMs, error: reason };
    return { ok: false, reason };
  }

  lastTokenProbe = { token, ok: true, checkedAtMs: nowMs };
  return { ok: true, token };
}

/**
 * Loads the deduplicated, ISIN-merged NSE + BSE ETF catalog from Upstox's instrument master,
 * refreshed once per IST trading day.
 */
async function getMergedEtfCatalogForToday(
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

  const [nseRows, bseRows] = await Promise.all([
    gunzipJson<UpstoxInstrumentRow[]>(NSE_INSTRUMENTS_URL),
    gunzipJson<UpstoxInstrumentRow[]>(BSE_INSTRUMENTS_URL),
  ]);

  const etfs = buildMergedEtfCatalog(nseRows, bseRows);
  catalogCache = { istDateStr, fetchedAtMs: Date.now(), etfs };
  return etfs;
}

function parseQuoteItem(
  item: Record<string, unknown> | undefined,
): { lastPrice: number; prevClose: number; dayChange: number; dayChangePct: number } | null {
  if (!item || typeof item !== "object") return null;
  const ohlc =
    item.ohlc && typeof item.ohlc === "object" ? (item.ohlc as Record<string, unknown>) : {};
  const lastPriceRaw = Number(item.last_price);
  const rawClose = Number(ohlc.close);
  const price =
    Number.isFinite(lastPriceRaw) && lastPriceRaw > 0
      ? lastPriceRaw
      : Number.isFinite(rawClose) && rawClose > 0
        ? rawClose
        : 0;
  if (!(price > 0)) return null;

  const netChange =
    typeof item.net_change === "number" && Number.isFinite(item.net_change)
      ? item.net_change
      : undefined;
  const prevClose =
    netChange !== undefined && netChange !== 0
      ? +(price - netChange).toFixed(2)
      : Number.isFinite(rawClose) && rawClose > 0
        ? rawClose
        : price;
  const dayChange =
    netChange !== undefined ? +netChange.toFixed(2) : +(price - prevClose).toFixed(2);
  const dayChangePct = prevClose > 0 ? +((dayChange / prevClose) * 100).toFixed(2) : 0;

  return { lastPrice: +price.toFixed(2), prevClose, dayChange, dayChangePct };
}

async function fetchBatchQuotesForKeys(
  keys: string[],
  token: string,
  forceRefresh = false,
): Promise<
  Map<string, { lastPrice: number; prevClose: number; dayChange: number; dayChangePct: number }>
> {
  if (
    !forceRefresh &&
    quotesCache &&
    Date.now() - quotesCache.fetchedAtMs < QUOTES_CACHE_TTL_MS &&
    keys.every((k) => quotesCache!.byKey.has(k))
  ) {
    return quotesCache.byKey;
  }

  const byKey = new Map<
    string,
    { lastPrice: number; prevClose: number; dayChange: number; dayChangePct: number }
  >();
  const BATCH_SIZE = 100;
  const chunks: string[][] = [];
  for (let i = 0; i < keys.length; i += BATCH_SIZE) {
    chunks.push(keys.slice(i, i + BATCH_SIZE));
  }

  for (let i = 0; i < chunks.length; i += 4) {
    const wave = chunks.slice(i, i + 4);
    await Promise.all(
      wave.map(async (chunk) => {
        const json = (await upstoxGet(
          `/v2/market-quote/quotes?instrument_key=${encodeURIComponent(chunk.join(","))}`,
          token,
        )) as { data?: Record<string, Record<string, unknown>> };
        const dataObj = json?.data ?? {};
        const entries = Object.entries(dataObj);

        for (const reqKey of chunk) {
          const item =
            entries.find(([, val]) => val?.instrument_token === reqKey)?.[1] ??
            dataObj[reqKey] ??
            dataObj[reqKey.replace("|", ":")] ??
            entries.find(([, val]) => {
              const symPart = reqKey.split("|")[1]?.toUpperCase();
              return symPart && String(val?.symbol || "").toUpperCase() === symPart;
            })?.[1];
          const parsed = parseQuoteItem(item);
          if (parsed) byKey.set(reqKey, parsed);
        }
      }),
    );
  }

  if (keys.length > 50) {
    quotesCache = { fetchedAtMs: Date.now(), byKey };
  }
  return byKey;
}

async function fetchFullHistoryV3Chunked(
  instrumentKey: string,
  todayIst: string,
  token: string,
): Promise<{
  candles: ReturnType<typeof mergeDailyOhlcvCandles>["candles"];
  dataAvailableFrom: string | null;
  latestDate: string | null;
}> {
  const chunks10Y = buildDateRangeChunks(EARLIEST_UPSTOX_DAILY_DATE, todayIst, 10);
  const v3Results = await Promise.all(
    chunks10Y.map(async (chunk) => {
      try {
        const path = `/v3/historical-candle/${encodeURIComponent(instrumentKey)}/days/1/${chunk.toDate}/${chunk.fromDate}`;
        const json = (await upstoxGet(path, token)) as { data?: { candles?: unknown[][] } };
        return json?.data?.candles ?? [];
      } catch (err) {
        if (err instanceof UpstoxAuthError) throw err;
        return [];
      }
    }),
  );

  const mergedV3 = mergeDailyOhlcvCandles(v3Results);
  if (mergedV3.candles.length > 0) {
    return mergedV3;
  }

  // Fallback to Upstox V2 daily candles (1-year chunks) if V3 returned empty
  const chunks1Y = buildDateRangeChunks(EARLIEST_UPSTOX_DAILY_DATE, todayIst, 1).reverse();
  const v2RawArrays: unknown[][][] = [];
  for (let i = 0; i < chunks1Y.length; i += 4) {
    const wave = chunks1Y.slice(i, i + 4);
    const waveArrays = await Promise.all(
      wave.map(async (chunk) => {
        try {
          const path = `/v2/historical-candle/${encodeURIComponent(instrumentKey)}/day/${chunk.toDate}/${chunk.fromDate}`;
          const json = (await upstoxGet(path, token)) as { data?: { candles?: unknown[][] } };
          return json?.data?.candles ?? [];
        } catch (err) {
          if (err instanceof UpstoxAuthError) throw err;
          return [];
        }
      }),
    );
    let anyInWave = false;
    for (const arr of waveArrays) {
      if (arr.length > 0) {
        anyInWave = true;
        v2RawArrays.push(arr);
      }
    }
    // Once consecutive waves before listing return empty, stop scanning back to 2000
    if (!anyInWave && v2RawArrays.length > 0) break;
  }

  return mergeDailyOhlcvCandles(v2RawArrays);
}

/**
 * Returns the complete NSE + BSE ISIN-merged ETF catalog with live Upstox prices and any
 * already-discovered `dataAvailableFrom` dates. Fails closed if Upstox token is missing/rejected.
 */
export async function getEtfListSnapshot(forceRefresh = false): Promise<EtfListSnapshot> {
  const istDateStr = getIstDateStr();
  const auth = await requireActiveUpstoxToken(forceRefresh);
  if (!auth.ok) {
    return {
      ok: false,
      status: "UPSTOX_UNAVAILABLE",
      error: auth.reason,
      source: "Upstox API (Token Required)",
      istDateStr,
      fetchedAtIso: new Date().toISOString(),
      totalCount: 0,
      etfs: [],
    };
  }

  try {
    const catalog = await getMergedEtfCatalogForToday(istDateStr, forceRefresh);
    const keys = catalog.map((e) => e.primaryInstrumentKey);
    const quotesMap = await fetchBatchQuotesForKeys(keys, auth.token, forceRefresh);

    const enriched: EtfListing[] = catalog.map((item) => {
      const q =
        quotesMap.get(item.primaryInstrumentKey) ??
        (item.bseInstrumentKey ? quotesMap.get(item.bseInstrumentKey) : undefined);
      const cachedDetail = detailDailyCache.get(`${item.isin}:${istDateStr}`);
      const knownFrom =
        cachedDetail?.snapshot.dataAvailableFrom ?? discoveredFromByIsin.get(item.isin) ?? null;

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
      source: "Upstox Official Instrument Master (NSE + BSE) & Quotes API",
      istDateStr,
      fetchedAtIso: new Date().toISOString(),
      totalCount: enriched.length,
      etfs: enriched,
    };
  } catch (err) {
    if (err instanceof UpstoxAuthError) {
      lastTokenProbe = {
        token: auth.token,
        ok: false,
        checkedAtMs: Date.now(),
        error: err.message,
      };
      return {
        ok: false,
        status: "UPSTOX_UNAVAILABLE",
        error: err.message,
        source: "Upstox API (Token Rejected)",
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
 * Fetches full on-demand daily OHLCV history from Upstox (chunked and cached once per IST trading day),
 * live quote header, and honest holdings status for a single ETF identified by ISIN.
 */
export async function getEtfDetailSnapshot(
  rawIsin: string,
  forceRefresh = false,
): Promise<EtfDetailSnapshot> {
  const istDateStr = getIstDateStr();
  const isin = String(rawIsin ?? "")
    .trim()
    .toUpperCase();

  const auth = await requireActiveUpstoxToken(forceRefresh);
  if (!auth.ok) {
    return {
      ok: false,
      status: "UPSTOX_UNAVAILABLE",
      error: auth.reason,
      source: "Upstox API (Token Required)",
      istDateStr,
      cachedForDay: false,
      etf: null,
      dataAvailableFrom: null,
      latestDate: null,
      history: [],
      holdings: unavailableHoldingsResult(),
    };
  }

  try {
    const catalog = await getMergedEtfCatalogForToday(istDateStr, false);
    const base = catalog.find((e) => e.isin === isin || e.symbol === isin || e.altSymbol === isin);
    if (!base) {
      return {
        ok: false,
        status: "NOT_FOUND",
        error: `No listed NSE/BSE ETF matched ISIN or symbol "${isin}".`,
        source: "Upstox Official Instrument Master",
        istDateStr,
        cachedForDay: false,
        etf: null,
        dataAvailableFrom: null,
        latestDate: null,
        history: [],
        holdings: unavailableHoldingsResult(),
      };
    }

    const cacheKey = `${base.isin}:${istDateStr}`;
    const existingCache = !forceRefresh ? detailDailyCache.get(cacheKey) : undefined;
    const keysToFetch = [base.primaryInstrumentKey];
    if (base.bseInstrumentKey && base.bseInstrumentKey !== base.primaryInstrumentKey) {
      keysToFetch.push(base.bseInstrumentKey);
    }

    const liveQuotes = await fetchBatchQuotesForKeys(keysToFetch, auth.token, true);
    const liveQ =
      liveQuotes.get(base.primaryInstrumentKey) ??
      (base.bseInstrumentKey ? liveQuotes.get(base.bseInstrumentKey) : undefined);

    if (existingCache) {
      return {
        ...existingCache.snapshot,
        cachedForDay: true,
        etf: {
          ...existingCache.snapshot.etf!,
          lastPrice: liveQ?.lastPrice ?? existingCache.snapshot.etf?.lastPrice ?? null,
          prevClose: liveQ?.prevClose ?? existingCache.snapshot.etf?.prevClose ?? null,
          dayChange: liveQ?.dayChange ?? existingCache.snapshot.etf?.dayChange ?? null,
          dayChangePct: liveQ?.dayChangePct ?? existingCache.snapshot.etf?.dayChangePct ?? null,
        },
      };
    }

    let hist = await fetchFullHistoryV3Chunked(base.primaryInstrumentKey, istDateStr, auth.token);
    if (
      hist.candles.length === 0 &&
      base.bseInstrumentKey &&
      base.bseInstrumentKey !== base.primaryInstrumentKey
    ) {
      hist = await fetchFullHistoryV3Chunked(base.bseInstrumentKey, istDateStr, auth.token);
    }

    if (hist.dataAvailableFrom) {
      await persistDiscoveredFromDate(base.isin, hist.dataAvailableFrom);
    }

    const enrichedEtf: EtfListing = {
      ...base,
      lastPrice: liveQ?.lastPrice ?? null,
      prevClose: liveQ?.prevClose ?? null,
      dayChange: liveQ?.dayChange ?? null,
      dayChangePct: liveQ?.dayChangePct ?? null,
      dataAvailableFrom: hist.dataAvailableFrom,
    };

    const snapshot: EtfDetailSnapshot = {
      ok: true,
      status: "OK",
      source: "Upstox V3/V2 Historical Candles & Quotes API",
      istDateStr,
      cachedForDay: false,
      etf: enrichedEtf,
      dataAvailableFrom: hist.dataAvailableFrom,
      latestDate: hist.latestDate,
      history: hist.candles,
      holdings: unavailableHoldingsResult(),
    };

    detailDailyCache.set(cacheKey, { istDateStr, cachedAtMs: Date.now(), snapshot });
    return snapshot;
  } catch (err) {
    if (err instanceof UpstoxAuthError) {
      lastTokenProbe = {
        token: auth.token,
        ok: false,
        checkedAtMs: Date.now(),
        error: err.message,
      };
      return {
        ok: false,
        status: "UPSTOX_UNAVAILABLE",
        error: err.message,
        source: "Upstox API (Token Rejected)",
        istDateStr,
        cachedForDay: false,
        etf: null,
        dataAvailableFrom: null,
        latestDate: null,
        history: [],
        holdings: unavailableHoldingsResult(),
      };
    }
    throw err;
  }
}
