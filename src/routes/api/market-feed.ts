import { defineApiRoute } from "../../lib/api-route.ts";

/**
 * Server feed endpoint for Upstox market data ticks.
 */
export const Route = defineApiRoute("/api/market-feed")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { getLiveTick, isIndianMarketOpenNow } = await import("@/lib/live-feed.server");
        const { ensureUpstoxCredentialsLoaded, getUnifiedUpstoxStatus } = await import(
          "@/lib/upstox-token-store.server"
        );
        const url = new URL(request.url);
        const symbol = url.searchParams.get("symbol") || "NIFTY 50";
        try {
          await ensureUpstoxCredentialsLoaded();
          const isOpen = isIndianMarketOpenNow();
          const tick = await getLiveTick(symbol);
          const status = getUnifiedUpstoxStatus();
          return Response.json(
            {
              ok: !tick.unavailable,
              symbol,
              isMarketOpen: isOpen,
              tick,
              feedSource: status.feedSource,
              upstoxStatus: status,
              timestamp: Date.now(),
            },
            {
              status: tick.unavailable ? 503 : 200,
              headers: {
                "Content-Type": "application/json",
                "Cache-Control": "no-store",
              },
            },
          );
        } catch (e) {
          return Response.json(
            {
              ok: false,
              symbol,
              error: (e as Error).message,
            },
            {
              status: 500,
              headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
            },
          );
        }
      },
    },
  },
});
