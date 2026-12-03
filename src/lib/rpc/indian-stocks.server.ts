import { createServerFn } from "../server-fn.server.ts";
import { z } from "zod";
import { fetchGrowwChartCandles, fetchGrowwQuotes } from "../groww-quotes.server.ts";
import {
  ensureGrowwCredentialsLoaded,
  getUnifiedGrowwStatus,
  recordGrowwMarketDataSuccess,
} from "../groww-token-store.server.ts";
import { NIFTY_UNIVERSE, NiftyStock } from "../nifty-universe";
import {
  TtlCache,
  classifyFreshness,
  isAllowedInterval,
  isAllowedRange,
  isMarketOpenAt,
  isValidSymbol,
  parseSymbolList,
  type FreshnessStatus,
} from "../provider-utils.ts";

async function describeStockFeedFailure(subject: string) {
  await ensureGrowwCredentialsLoaded();
  const ts = getUnifiedGrowwStatus();
  if (!ts.configured) {
    return {
      statusCode: ts.statusCode,
      authError: ts.authError,
      validUntil: ts.validUntil,
      feedSource: "Groww API Not Connected",
      error: `Groww Market Data API is not connected. Add Groww API credentials in Admin Panel -> API Keys.`,
    };
  }
  if (ts.isExpired || ts.statusCode === "TOKEN_EXPIRED") {
    return {
      statusCode: ts.statusCode,
      authError: ts.authError,
      validUntil: ts.validUntil,
      feedSource: "Groww Token Expired",
      error: `Groww Access Token expired (${ts.validUntil ?? "06:00 AM IST daily"}). Renew authentication in Admin Panel -> Groww Connection.`,
    };
  }
  if (ts.statusCode === "SUBSCRIPTION_INACTIVE" || ts.statusCode === "APPROVAL_REQUIRED") {
    return {
      statusCode: ts.statusCode,
      authError: ts.authError,
      validUntil: ts.validUntil,
      feedSource: "Groww Approval / Subscription Required",
      error:
        ts.lastError ||
        `Live ${subject} require active Groww Market Data authorization & daily approval.`,
    };
  }
  if (ts.statusCode === "AUTH_REJECTED") {
    return {
      statusCode: ts.statusCode,
      authError: ts.authError,
      validUntil: ts.validUntil,
      feedSource: "Groww Auth Rejected",
      error: `Groww rejected authentication for ${subject}: ${ts.authError ?? "Verify your Groww API Key & Token."}`,
    };
  }
  return {
    statusCode: ts.statusCode,
    authError: ts.authError,
    validUntil: ts.validUntil,
    feedSource: "Groww Live Feed Unavailable",
    error: `Live price data for ${subject} was not returned by Groww Market Data API right now. Retry or try the 1D interval.`,
  };
}

export interface LiveStockQuote {
  symbol: string;
  name: string;
  sector: string;
  price: number;
  change: number;
  changePct: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  volume: number;
  high52: number;
  low52: number;
  week52Available: boolean;
  feedSource: string;
  freshnessStatus: FreshnessStatus;
}

const quoteCache = new TtlCache<{ quotes: LiveStockQuote[]; feedSource: string }>(10);
const round2 = (n: number) => +n.toFixed(2);

/**
 * Groww Market Data backed stock quotes for the Nifty universe or an arbitrary symbol list.
 */
export const getIndianStockQuotes = createServerFn({ method: "POST" })
  .validator((d) =>
    z
      .object({
        symbols: z.string().max(4000).optional(),
      })
      .optional()
      .parse(d),
  )
  .handler(async ({ data }) => {
    const rawSymbols = data?.symbols ? parseSymbolList(data.symbols, 120) : [];
    const isUniverse = rawSymbols.length === 0;
    const targetUniverse: NiftyStock[] = isUniverse
      ? NIFTY_UNIVERSE
      : rawSymbols.map((s) => {
          const clean = s.replace(/\.NS$/i, "").toUpperCase();
          const match = NIFTY_UNIVERSE.find((u) => u.symbol === clean);
          return match ?? { symbol: clean, name: clean, sector: "Other" };
        });

    const now = Date.now();
    const marketOpen = isMarketOpenAt(new Date(now), false);
    const ttlMs = marketOpen ? 10_000 : 60_000;
    const cacheKey = isUniverse
      ? "__UNIVERSE__"
      : targetUniverse
          .map((s) => s.symbol)
          .sort()
          .join(",");

    const hit = quoteCache.get(cacheKey, ttlMs);
    if (hit) {
      return {
        ok: true,
        quotes: hit.quotes,
        feedSource: hit.feedSource,
        isSimulated: false,
        freshnessStatus: marketOpen
          ? ("LIVE" as FreshnessStatus)
          : ("MARKET_CLOSED" as FreshnessStatus),
      };
    }

    try {
      const symbolsToFetch = targetUniverse.map((u) => u.symbol);
      const growwQuotes = await fetchGrowwQuotes(symbolsToFetch);
      const quotes: LiveStockQuote[] = [];

      for (let i = 0; i < targetUniverse.length; i++) {
        const item = targetUniverse[i];
        const q = growwQuotes[i];
        if (q && q.price > 0) {
          quotes.push({
            symbol: item.symbol,
            name: item.name,
            sector: item.sector,
            price: round2(q.price),
            change: round2(q.change),
            changePct: round2(q.changePct),
            open: round2(q.open),
            high: round2(q.high),
            low: round2(q.low),
            prevClose: round2(q.prevClose),
            volume: q.volume,
            high52: q.high52 ?? 0,
            low52: q.low52 ?? 0,
            week52Available: q.high52 !== undefined,
            feedSource: "Groww Live Direct Feed",
            freshnessStatus: marketOpen ? "LIVE" : "MARKET_CLOSED",
          });
        }
      }

      if (quotes.length > 0) {
        recordGrowwMarketDataSuccess(quotes[0].symbol);
        const payload = { quotes, feedSource: "Groww Live Direct Feed" };
        quoteCache.set(cacheKey, payload);
        return {
          ok: true,
          ...payload,
          isSimulated: false,
          freshnessStatus: marketOpen
            ? ("LIVE" as FreshnessStatus)
            : ("MARKET_CLOSED" as FreshnessStatus),
        };
      }
    } catch {
      // ignore
    }

    const stale = quoteCache.getStale(cacheKey, 24 * 3600_000);
    if (stale) {
      return {
        ok: true,
        quotes: stale.value.quotes,
        feedSource: "Groww Market Data (Cached)",
        isSimulated: false,
        freshnessStatus: marketOpen
          ? ("STALE" as FreshnessStatus)
          : ("MARKET_CLOSED" as FreshnessStatus),
      };
    }

    const diag = await describeStockFeedFailure("stock quotes");
    return {
      ok: false,
      quotes: [],
      feedSource: diag.feedSource,
      statusCode: diag.statusCode,
      authError: diag.authError,
      error: diag.error,
    };
  });

export interface StockChartPoint {
  t: string;
  fullTime: string;
  price: number;
  volume: number;
  open?: number;
  high?: number;
  low?: number;
  timestamp: number;
}

export interface StockChartMeta {
  open: number;
  dayHigh: number;
  dayLow: number;
  regularMarketVolume: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  regularMarketPrice?: number;
  previousClose?: number;
  currency?: string;
}

export const getLiveStockChart = createServerFn({ method: "GET" })
  .validator((d) =>
    z
      .object({
        symbol: z.string().min(1).max(32).refine(isValidSymbol, "Invalid symbol"),
        range: z.string().refine(isAllowedRange, "Unsupported range").default("1d"),
        interval: z.string().refine(isAllowedInterval, "Unsupported interval").default("5m"),
      })
      .parse(d),
  )
  .handler(
    async ({
      data,
    }): Promise<{
      ok: boolean;
      points: StockChartPoint[];
      meta?: StockChartMeta;
      feedSource: string;
      statusCode?: string;
      authError?: string | null;
      error?: string;
      isSimulated?: boolean;
    }> => {
      const cleanSym = data.symbol
        .replace(/\.NS$/i, "")
        .replace(/\.BO$/i, "")
        .replace(/^\^/, "")
        .toUpperCase();

      try {
        const intervalMins =
          data.interval === "1m"
            ? 1
            : data.interval === "15m"
              ? 15
              : data.interval === "60m" || data.interval === "1h"
                ? 60
                : data.interval === "1d"
                  ? 1440
                  : 5;

        const growwCandles = await fetchGrowwChartCandles(cleanSym, data.range, intervalMins);
        if (growwCandles && growwCandles.length > 0) {
          recordGrowwMarketDataSuccess(cleanSym);
          const is1d = data.range === "1d";
          const is5d = data.range === "5d";
          const points: StockChartPoint[] = growwCandles.map((c) => {
            const d = new Date(c.t);
            const t = is1d
              ? d.toLocaleTimeString("en-IN", {
                  timeZone: "Asia/Kolkata",
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: true,
                })
              : is5d
                ? d.toLocaleString("en-IN", {
                    timeZone: "Asia/Kolkata",
                    day: "2-digit",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: true,
                  })
                : d.toLocaleString("en-IN", {
                    timeZone: "Asia/Kolkata",
                    day: "2-digit",
                    month: "short",
                    ...(data.range === "5y" || data.range === "max" ? { year: "numeric" } : {}),
                  });
            const fullTime =
              d.toLocaleString("en-IN", {
                timeZone: "Asia/Kolkata",
                day: "2-digit",
                month: "short",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                hour12: true,
              }) + " IST";
            return {
              t,
              fullTime,
              price: round2(c.price),
              volume: c.volume,
              open: round2(c.open),
              high: round2(c.high),
              low: round2(c.low),
              timestamp: d.getTime(),
            };
          });
          const chartMeta: StockChartMeta = {
            open: round2(growwCandles[0].open),
            dayHigh: round2(Math.max(...growwCandles.map((c) => c.high))),
            dayLow: round2(Math.min(...growwCandles.map((c) => c.low))),
            regularMarketVolume: growwCandles.reduce((s, c) => s + c.volume, 0),
            regularMarketPrice: points[points.length - 1]?.price ?? 0,
            previousClose: points[0]?.price ?? 0,
            currency: "INR",
          };
          return {
            ok: true,
            points,
            meta: chartMeta,
            feedSource: "Groww Historical",
            isSimulated: false,
          };
        }
      } catch {
        // ignore
      }

      const diag = await describeStockFeedFailure(`${cleanSym} chart candles`);
      return {
        ok: false,
        points: [],
        feedSource: diag.feedSource,
        statusCode: diag.statusCode,
        authError: diag.authError,
        error: diag.error,
        isSimulated: false,
      };
    },
  );
