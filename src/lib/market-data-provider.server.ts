/**
 * Real-quote / real-bar access layer shared by the terminal, charts and screeners.
 *
 * Primary Market Data Provider: Groww Trade & Market Data API (`groww`).
 * Supports optional secondary authorized feeds (`upstox`, `custom_rest`) configured
 * in Admin Panel. Never falls back to unverified scrapers or simulated prices.
 */
import { fetchGrowwChartCandles, fetchGrowwQuote } from "./groww-quotes.server.ts";
import {
  ensureGrowwCredentialsLoaded,
  getUnifiedGrowwStatus,
  recordGrowwMarketDataSuccess,
} from "./groww-token-store.server.ts";
import {
  ensureMarketDataProviderLoaded,
  getMarketDataStoreState,
  recordMarketDataError,
  recordMarketDataTick,
  resolveActiveMarketDataProvider,
} from "./market-data-store.server.ts";
import { fetchUpstoxCandles, fetchUpstoxQuote } from "./upstox.server.ts";
import {
  classifyFreshness,
  fetchWithRetry,
  isMarketOpenAt,
  type FreshnessStatus,
} from "./provider-utils.ts";
import { aggregateBars, type OhlcBar } from "./provider-parsers.ts";

export { aggregateBars, type OhlcBar };

export type InstrumentQuoteSource = "groww" | "upstox" | "custom_rest";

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
  growwSymbol?: string;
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
  const sym = req.growwSymbol || req.symbol || "";
  if (!sym) return null;

  await ensureGrowwCredentialsLoaded();
  await ensureMarketDataProviderLoaded();
  const provider = resolveActiveMarketDataProvider();
  const store = getMarketDataStoreState();
  const now = Date.now();
  const marketOpen = isMarketOpenAt(new Date(now), Boolean(req.isGlobal));

  if (provider === "groww") {
    const growwStatus = getUnifiedGrowwStatus();
    if (!growwStatus.connected || growwStatus.isExpired) return null;
    try {
      const q = await fetchGrowwQuote(sym);
      if (!q || q.price <= 0) return null;
      recordGrowwMarketDataSuccess(q.symbol);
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
        high52: q.high52,
        low52: q.low52,
        currency: "INR",
        source: "groww",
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
      recordMarketDataError(err instanceof Error ? err.message : "Groww quote failed");
      return null;
    }
  }

  if (provider === "upstox" && store.accessToken) {
    try {
      const q = await fetchUpstoxQuote(sym, store.accessToken);
      if (!q || q.price <= 0) return null;
      recordMarketDataTick(sym);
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
        asOfMs: q.timestampMs,
        freshnessStatus: classifyFreshness({
          asOfMs: q.timestampMs,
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
  isGlobal?: boolean;
  groww?: { symbol: string; range: string; minutes?: number };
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
  const sym = req.groww?.symbol || req.symbol || "";
  const range = req.groww?.range || req.range || "5d";
  const minutes = req.groww?.minutes || 5;
  if (!sym) return null;

  await ensureGrowwCredentialsLoaded();
  await ensureMarketDataProviderLoaded();
  const provider = resolveActiveMarketDataProvider();
  const store = getMarketDataStoreState();
  const now = Date.now();
  const marketOpen = isMarketOpenAt(new Date(now), Boolean(req.isGlobal));

  if (provider === "groww") {
    const growwStatus = getUnifiedGrowwStatus();
    if (!growwStatus.connected || growwStatus.isExpired) return null;
    try {
      const candles = await fetchGrowwChartCandles(sym, range, minutes);
      if (!candles || candles.length === 0) return null;
      recordGrowwMarketDataSuccess(sym);
      recordMarketDataTick(sym);

      const bars: OhlcBar[] = candles.map((c) => ({
        time: Math.floor(c.t / 1000),
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.price,
        volume: c.volume,
      }));

      const lastBar = bars[bars.length - 1];
      const asOfMs = lastBar ? lastBar.time * 1000 : now;

      return {
        bars,
        currency: "INR",
        price: lastBar?.close ?? 0,
        prevClose: bars[0]?.close ?? lastBar?.close ?? 0,
        source: "groww",
        asOfMs,
        freshnessStatus: classifyFreshness({ asOfMs, nowMs: now, marketOpen, feed: "realtime" }),
        marketOpen,
      };
    } catch (err) {
      recordMarketDataError(err instanceof Error ? err.message : "Groww historical bars failed");
      return null;
    }
  }

  if (provider === "upstox" && store.accessToken) {
    try {
      const bars = await fetchUpstoxCandles(sym, range, minutes, store.accessToken);
      if (!bars || bars.length === 0) return null;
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
