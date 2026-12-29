import { defineApiRoute } from "../../../lib/api-route.ts";
import {
  ensureGrowwCredentialsLoaded,
  getUnifiedGrowwStatus,
} from "../../../lib/groww-token-store.server.ts";

/**
 * Public read-only Groww ETF API status endpoint (zero secrets exposed).
 */
export const Route = defineApiRoute("/api/groww/status")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureGrowwCredentialsLoaded(false, request);
        const status = getUnifiedGrowwStatus();
        return Response.json(
          { ok: true, ...status },
          { status: 200, headers: { "cache-control": "no-store, max-age=0" } },
        );
      },
    },
  },
});
