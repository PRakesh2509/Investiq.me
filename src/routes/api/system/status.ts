import { defineApiRoute } from "../../../lib/api-route.ts";
import { resolveUnifiedSystemStatus } from "../../../lib/system-status.server.ts";

export const Route = defineApiRoute("/api/system/status")({
  server: {
    handlers: {
      /** Unified non-secret status for UPSTOX MARKET DATA API, MARKET DATA PROVIDER, QUANT ENGINE, GREEKS ENGINE & IPO PROVIDER. */
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const probeGreeks = url.searchParams.get("probeGreeks") === "1";
        const instrument = url.searchParams.get("instrument") || undefined;
        const status = await resolveUnifiedSystemStatus({ probeGreeks, instrument });
        return Response.json(status, {
          headers: {
            "cache-control": "no-store",
            "content-type": "application/json",
          },
        });
      },
    },
  },
});
