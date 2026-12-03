import { createServerFn } from "../server-fn.server.ts";
import { z } from "zod";
import { fetchGrowwChartCandles, fetchGrowwQuote } from "../groww-quotes.server.ts";
import { ensureGrowwCredentialsLoaded, getUnifiedGrowwStatus } from "../groww-token-store.server.ts";
import { isValidSymbol, safeErrorMessage } from "../provider-utils.ts";

const SymbolSchema = z.string().min(1).max(32).refine(isValidSymbol, { message: "Invalid symbol" });

export type ChartPoint = { t: number; price: number; volume: number };

/**
 * Live chart data strictly over Groww Market Data API V2 (`/v1/historical/candles`).
 * Personal portfolio/holdings endpoints are strictly excluded.
 */
export const getLiveChart = createServerFn({ method: "POST" })
  .validator((d) =>
    z
      .object({
        growwSymbol: SymbolSchema,
        exchange: z.enum(["NSE", "BSE"]).default("NSE"),
        segment: z.enum(["CASH", "FNO"]).default("CASH"),
        intervalMinutes: z.number().int().min(1).max(1440).default(5),
        days: z.number().int().min(1).max(120).default(1),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    try {
      await ensureGrowwCredentialsLoaded();
      const range = data.days > 30 ? "3mo" : data.days > 5 ? "1mo" : data.days > 1 ? "5d" : "1d";
      const [candles, q] = await Promise.all([
        fetchGrowwChartCandles(data.growwSymbol, range, data.intervalMinutes),
        fetchGrowwQuote(data.growwSymbol, data.exchange, data.segment),
      ]);
      if (!candles || candles.length === 0) {
        return {
          ok: false as const,
          error: getUnifiedGrowwStatus().lastError || "Groww chart data unavailable",
          points: [] as ChartPoint[],
          previousClose: q?.prevClose ?? 0,
        };
      }
      const points: ChartPoint[] = candles.map((c) => ({
        t: c.t,
        price: c.price,
        volume: c.volume,
      }));
      return {
        ok: true as const,
        points,
        previousClose: q?.prevClose ?? points[0]?.price ?? 0,
        feedSource: "Groww Market Data API",
      };
    } catch (e) {
      return {
        ok: false as const,
        error: safeErrorMessage(e, "Groww chart fetch failed"),
        points: [] as ChartPoint[],
        previousClose: 0,
      };
    }
  });

/** Live market quote from Groww Market Data API. */
export const getGrowwQuote = createServerFn({ method: "POST" })
  .validator((d) =>
    z
      .object({
        growwSymbol: SymbolSchema,
        exchange: z.enum(["NSE", "BSE"]).default("NSE"),
        segment: z.enum(["CASH", "FNO"]).default("CASH"),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    try {
      const q = await fetchGrowwQuote(data.growwSymbol, data.exchange, data.segment);
      if (q) return { ok: true as const, quote: q };
      return {
        ok: false as const,
        error: getUnifiedGrowwStatus().lastError || "Groww quote unavailable",
      };
    } catch (e) {
      return { ok: false as const, error: safeErrorMessage(e, "quote failed") };
    }
  });

/** Safe non-secret status for Groww Market Data API (never exposes credentials). */
export const getGrowwStatus = createServerFn({ method: "GET" }).handler(async () => {
  await ensureGrowwCredentialsLoaded();
  const s = getUnifiedGrowwStatus();
  return {
    ok: true as const,
    status: s,
  };
});
