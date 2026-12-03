import { defineApiRoute } from "../../../lib/api-route.ts";
import {
  ensureGrowwCredentialsLoaded,
  getUnifiedGrowwStatus,
} from "../../../lib/groww-token-store.server.ts";

export const Route = defineApiRoute("/api/groww/status")({
  server: {
    handlers: {
      /** Non-secret Groww Market Data API status endpoint for UI indicators & health monitors. */
      GET: async () => {
        await ensureGrowwCredentialsLoaded();
        const status = getUnifiedGrowwStatus();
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
