/**
 * Groww Market Data API v1 Client — Strict Market-Data-Only Scope.
 *
 * Strictly permits ONLY market quotes, LTP, OHLC, historical candles,
 * option chains, and expiries via `groww-quotes.server.ts` + `groww-allowlist.ts`.
 * Personal holdings, positions, profile, funds, and orders are blocked.
 */

import {
  fetchGrowwChartCandles,
  fetchGrowwQuote,
  fetchGrowwQuotes,
  growwApiGetJson,
  type GrowwNormalizedQuote,
} from "./groww-quotes.server.ts";
import {
  ensureGrowwCredentialsLoaded,
  getUnifiedGrowwStatus,
} from "./groww-token-store.server.ts";

export type GrowwSegment = "CASH" | "FNO";

export type GrowwQuote = {
  symbol: string;
  price: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  volume: number;
  change: number;
  changePct: number;
};

export type GrowwCandle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export async function growwLtp(exchangeSymbols: string[], segment: GrowwSegment = "CASH") {
  const syms = exchangeSymbols.map((s) => s.replace(/^[A-Z]+_/, ""));
  const quotes = await fetchGrowwQuotes(syms, segment);
  const out: Record<string, number> = {};
  quotes.forEach((q, idx) => {
    if (q) out[exchangeSymbols[idx]] = q.price;
  });
  return out;
}

export async function growwQuote(
  tradingSymbol: string,
  exchange: "NSE" | "BSE" = "NSE",
  segment: GrowwSegment = "CASH",
): Promise<GrowwQuote> {
  const q: GrowwNormalizedQuote | null = await fetchGrowwQuote(tradingSymbol, exchange, segment);
  if (q) return q;
  return {
    symbol: tradingSymbol,
    price: 0,
    open: 0,
    high: 0,
    low: 0,
    prevClose: 0,
    volume: 0,
    change: 0,
    changePct: 0,
  };
}

export async function growwCandles(opts: {
  tradingSymbol: string;
  exchange?: string;
  segment?: GrowwSegment;
  start: number;
  end: number;
  intervalMinutes?: number;
}): Promise<GrowwCandle[]> {
  const range = opts.end - opts.start > 5 * 86_400_000 ? "1mo" : "5d";
  const c = await fetchGrowwChartCandles(opts.tradingSymbol, range, opts.intervalMinutes);
  if (!c) return [];
  return c.map((row) => ({
    time: Math.floor(row.t / 1000),
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.price,
    volume: row.volume,
  }));
}

export async function growwConnectionStatus() {
  await ensureGrowwCredentialsLoaded();
  const s = getUnifiedGrowwStatus();
  return {
    provider: s.provider,
    configured: s.configured,
    authStatus: s.authStatus,
    marketDataSubscriptionStatus: s.marketDataSubscriptionStatus,
    lastSuccessfulConnection: s.lastSuccessfulConnection,
    lastSuccessfulMarketDataTimestamp: s.lastSuccessfulMarketDataTimestamp,
    tokenExpiry: s.tokenExpiry,
    lastError: s.lastError,
    personalDataAccess: s.personalDataAccess,
    allowlistEnforced: true,
    probeNote: typeof growwApiGetJson === "function",
  };
}
