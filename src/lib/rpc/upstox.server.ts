import { createServerFn } from "../server-fn.server.ts";
import { z } from "zod";
import { safeErrorMessage } from "../provider-utils.ts";
import { fetchUpstoxChartCandles, fetchUpstoxQuote } from "../upstox.server.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
} from "../upstox-token-store.server.ts";

const SymbolSchema = z.string().trim().min(1).max(32);

/**
 * Live chart data strictly over Upstox Market Data API V3/V2 historical candles.
 */
export const getLiveChart = createServerFn({ method: "POST" })
  .validator((d) =>
    z
      .object({
        symbol: SymbolSchema.optional(),
        upstoxSymbol: SymbolSchema.optional(),
        intervalMinutes: z.number().int().min(1).max(1440).optional(),
        days: z.number().int().min(1).max(365).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const sym = data.upstoxSymbol || data.symbol || "";
    if (!sym) {
      return { ok: false as const, error: "symbol is required" };
    }
    try {
      await ensureUpstoxCredentialsLoaded();
      const range = data.days && data.days > 10 ? "1mo" : "5d";
      const [points, quote] = await Promise.all([
        fetchUpstoxChartCandles(sym, range, data.intervalMinutes ?? 5),
        fetchUpstoxQuote(sym),
      ]);
      if (!points || points.length === 0) {
        return {
          ok: false as const,
          error: getUnifiedUpstoxStatus().lastError || "Upstox chart data unavailable",
        };
      }
      const last = points[points.length - 1];
      return {
        ok: true as const,
        points: points.map((p) => ({ t: p.t, price: p.price, volume: p.volume })),
        price: quote?.price ?? last.price,
        prevClose: quote?.prevClose ?? points[0].price,
        previousClose: quote?.prevClose ?? points[0].price,
        open: quote?.open ?? points[0].open,
        high: quote?.high ?? Math.max(...points.map((p) => p.high)),
        low: quote?.low ?? Math.min(...points.map((p) => p.low)),
        volume: quote?.volume ?? points.reduce((s, p) => s + p.volume, 0),
        currency: "INR",
        feedSource: "Upstox Market Data API",
        isSimulated: false,
      };
    } catch (e) {
      return {
        ok: false as const,
        error: safeErrorMessage(e, "Upstox chart fetch failed"),
      };
    }
  });

/** Live market quote from Upstox Market Data API. */
export const getUpstoxQuote = createServerFn({ method: "POST" })
  .validator((d) =>
    z
      .object({
        symbol: SymbolSchema.optional(),
        upstoxSymbol: SymbolSchema.optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const sym = data.upstoxSymbol || data.symbol || "";
    if (!sym) return { ok: false as const, error: "symbol is required" };
    try {
      await ensureUpstoxCredentialsLoaded();
      const q = await fetchUpstoxQuote(sym);
      if (!q) {
        return {
          ok: false as const,
          error: getUnifiedUpstoxStatus().lastError || "Upstox quote unavailable",
        };
      }
      return { ok: true as const, quote: q, isSimulated: false };
    } catch (e) {
      return { ok: false as const, error: safeErrorMessage(e, "Upstox quote fetch failed") };
    }
  });

/** Safe non-secret status for Upstox Market Data API (never exposes credentials). */
export const getUpstoxStatus = createServerFn({ method: "GET" }).handler(async () => {
  await ensureUpstoxCredentialsLoaded();
  const s = getUnifiedUpstoxStatus();
  return {
    ok: true as const,
    ...s,
  };
});
