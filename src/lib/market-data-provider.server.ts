/**
 * Real-quote / real-bar access layer shared by the terminal, charts and screeners.
 *
 * Primary Market Data Provider: Upstox Market Data API (`upstox`).
 * Supports optional secondary authorized relay (`custom_rest`) configured
 * in Admin Panel. Never falls back to unverified scrapers or simulated prices.
 */
import {
  ensureMarketDataProviderLoaded,
  recordMarketDataError,
  recordMarketDataTick,
  getMarketDataStoreState,
  resolveActiveMarketDataProvider,
} from "./market-data-store.server.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
  recordUpstoxMarketDataSuccess,
} from "./upstox-token-store.server.ts";
import { fetchUpstoxCandles, fetchUpstoxQuote } from "./upstox.server.ts";
import {
  classifyFreshness,
  fetchWithRetry,
  isMarketOpenAt,
  type FreshnessStatus,
} from "./provider-utils.ts";
import { aggregateBars, type OhlcBar } from "./provider-parsers.ts";

export { aggregateBars, type OhlcBar };

export type InstrumentQuoteSource = "upstox" | "custom_rest";

export interface InstrumentQuote {
  symbol: string;
  name?: string;
  price: number;
  prevClose: number;
  change: number;
  changePct: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  high52?: number;
  low52?: number;
  currency: string;
  source: InstrumentQuoteSource;
  asOfMs: number;
  freshnessStatus: FreshnessStatus;
  marketOpen: boolean;
}

export interface QuoteRequest {
  symbol?: string;
  upstoxSymbol?: string;
  isGlobal?: boolean;
}

function buildCustomHeaders(store: { accessToken: string; apiKey: string }): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const secret = store.accessToken || store.apiKey;
  if (secret) {
    headers.Authorization = `Bearer ${secret}`;
    headers["x-api-key"] = secret;
  }
  return headers;
}

export async function getInstrumentQuote(req: QuoteRequest): Promise<InstrumentQuote | null> {
  const sym = req.upstoxSymbol || req.symbol || "";
  if (!sym) return null;

  await ensureUpstoxCredentialsLoaded();
  await ensureMarketDataProviderLoaded();
  const provider = resolveActiveMarketDataProvider();
  const store = getMarketDataStoreState();
  const now = Date.now();
  const marketOpen = isMarketOpenAt(new Date(now), Boolean(req.isGlobal));

  if (provider === "upstox") {
    const upstoxStatus = getUnifiedUpstoxStatus();
    if (!upstoxStatus.connected || upstoxStatus.isExpired) return null;
    try {
      const q = await fetchUpstoxQuote(sym);
      if (!q || q.price <= 0) return null;
      recordUpstoxMarketDataSuccess(q.symbol);
      recordMarketDataTick(q.symbol);
      return {
        symbol: q.symbol,
        name: q.symbol,
        price: q.price,
        prevClose: q.prevClose,
        change: q.change,
        changePct: q.changePct,
        open: q.open,
        high: q.high,
        low: q.low,
        volume: q.volume,
        currency: "INR",
        source: "upstox",
        asOfMs: q.timestampMs || now,
        freshnessStatus: classifyFreshness({
          asOfMs: q.timestampMs || now,
          nowMs: now,
          marketOpen,
          feed: "realtime",
        }),
        marketOpen,
      };
    } catch (err) {
      recordMarketDataError(err instanceof Error ? err.message : "Upstox quote failed");
      return null;
    }
  }

  if (provider === "custom_rest" && store.baseUrl) {
    try {
      const res = await fetchWithRetry(
        `${store.baseUrl}/quote?symbol=${encodeURIComponent(sym)}`,
        { headers: buildCustomHeaders(store) },
        { timeoutMs: 8000, retries: 1 },
      );
      if (!res.ok) {
        recordMarketDataError(`Custom Market Data quote HTTP ${res.status}`);
        return null;
      }
      const j = (await res.json()) as Record<string, unknown>;
      const price = Number(j.price ?? j.ltp ?? 0);
      if (!Number.isFinite(price) || price <= 0) return null;
      const open = Number(j.open ?? price) || price;
      const high = Number(j.high ?? price) || price;
      const low = Number(j.low ?? price) || price;
      const prevClose = Number(j.prevClose ?? j.close ?? open) || price;
      const change = +(price - prevClose).toFixed(2);
      const changePct = prevClose > 0 ? +((change / prevClose) * 100).toFixed(2) : 0;
      const asOfMs = Number(j.timestampMs ?? now) || now;
      recordMarketDataTick(sym);
      return {
        symbol: sym.toUpperCase(),
        name: sym.toUpperCase(),
        price,
        prevClose,
        change,
        changePct,
        open,
        high,
        low,
        volume: Number(j.volume ?? 0) || 0,
        currency: typeof j.currency === "string" ? j.currency : "INR",
        source: "custom_rest",
        asOfMs,
        freshnessStatus: classifyFreshness({ asOfMs, nowMs: now, marketOpen, feed: "realtime" }),
        marketOpen,
      };
    } catch (err) {
      recordMarketDataError(err instanceof Error ? err.message : "Custom Market Data quote failed");
      return null;
    }
  }

  return null;
}

export interface BarsRequest {
  symbol?: string;
  interval?: string;
  range?: string;
  minutes?: number;
  isGlobal?: boolean;
  upstox?: { symbol: string; range: string; minutes?: number };
}

export interface BarsResult {
  bars: OhlcBar[];
  currency: string;
  price: number;
  prevClose: number;
  source: InstrumentQuoteSource;
  asOfMs: number;
  freshnessStatus: FreshnessStatus;
  marketOpen: boolean;
}

export async function getInstrumentBars(req: BarsRequest): Promise<BarsResult | null> {
  const sym = req.upstox?.symbol || req.symbol || "";
  const range = req.upstox?.range || req.range || "5d";
  const minutes = req.upstox?.minutes || req.minutes || 5;
  if (!sym) return null;

  await ensureUpstoxCredentialsLoaded();
  await ensureMarketDataProviderLoaded();
  const provider = resolveActiveMarketDataProvider();
  const store = getMarketDataStoreState();
  const now = Date.now();
  const marketOpen = isMarketOpenAt(new Date(now), Boolean(req.isGlobal));

  if (provider === "upstox") {
    const upstoxStatus = getUnifiedUpstoxStatus();
    if (!upstoxStatus.connected || upstoxStatus.isExpired) return null;
    try {
      const bars = await fetchUpstoxCandles(sym, range, minutes);
      if (!bars || bars.length === 0) return null;
      recordUpstoxMarketDataSuccess(sym);
      recordMarketDataTick(sym);
      const lastBar = bars[bars.length - 1];
      const asOfMs = lastBar ? lastBar.time * 1000 : now;
      return {
        bars,
        currency: "INR",
        price: lastBar?.close ?? 0,
        prevClose: bars[0]?.close ?? lastBar?.close ?? 0,
        source: "upstox",
        asOfMs,
        freshnessStatus: classifyFreshness({ asOfMs, nowMs: now, marketOpen, feed: "realtime" }),
        marketOpen,
      };
    } catch (err) {
      recordMarketDataError(err instanceof Error ? err.message : "Upstox historical bars failed");
      return null;
    }
  }

  if (provider === "custom_rest" && store.baseUrl) {
    try {
      const res = await fetchWithRetry(
        `${store.baseUrl}/candles?symbol=${encodeURIComponent(sym)}&range=${encodeURIComponent(range)}&interval=${encodeURIComponent(String(minutes))}`,
        { headers: buildCustomHeaders(store) },
        { timeoutMs: 10_000, retries: 1 },
      );
      if (!res.ok) {
        recordMarketDataError(`Custom Market Data candles HTTP ${res.status}`);
        return null;
      }
      const j = (await res.json()) as { bars?: Array<Record<string, unknown>> };
      const rawBars = Array.isArray(j.bars) ? j.bars : [];
      const bars: OhlcBar[] = rawBars
        .map((b) => {
          const rawT = Number(b.time ?? b.t ?? 0);
          const timeSec = rawT > 1e12 ? Math.floor(rawT / 1000) : Math.floor(rawT);
          const close = Number(b.close ?? b.price ?? 0);
          return {
            time: timeSec,
            open: Number(b.open ?? close) || close,
            high: Number(b.high ?? close) || close,
            low: Number(b.low ?? close) || close,
            close,
            volume: Number(b.volume ?? 0) || 0,
          };
        })
        .filter((b) => b.time > 0 && Number.isFinite(b.close) && b.close > 0)
        .sort((a, b) => a.time - b.time);
      if (bars.length === 0) return null;
      recordMarketDataTick(sym);
      const lastBar = bars[bars.length - 1];
      const asOfMs = lastBar.time * 1000;
      return {
        bars,
        currency: "INR",
        price: lastBar.close,
        prevClose: bars[0]?.close ?? lastBar.close,
        source: "custom_rest",
        asOfMs,
        freshnessStatus: classifyFreshness({ asOfMs, nowMs: now, marketOpen, feed: "realtime" }),
        marketOpen,
      };
    } catch (err) {
      recordMarketDataError(err instanceof Error ? err.message : "Custom Market Data candles failed");
      return null;
    }
  }

  return null;
}
