import { z } from "zod";
import { createServerFn } from "../server-fn.server.ts";
import {
  getPremarketHistoricalReport,
  getPremarketIntelligenceOverview,
  type PremarketIntelligenceSnapshot,
} from "../premarket-service.server.ts";

export type { PremarketIntelligenceSnapshot };

export const getPremarketOverview = createServerFn({ method: "GET" })
  .validator((d: unknown) => z.object({ forceRefresh: z.boolean().optional() }).parse(d ?? {}))
  .handler(async ({ data }): Promise<PremarketIntelligenceSnapshot> => {
    return getPremarketIntelligenceOverview(Boolean(data?.forceRefresh));
  });

export const getPremarketHistory = createServerFn({ method: "GET" })
  .validator((d: unknown) => z.object({}).parse(d ?? {}))
  .handler(async () => {
    return getPremarketHistoricalReport();
  });
