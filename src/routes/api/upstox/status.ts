import { defineApiRoute } from "../../../lib/api-route.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
} from "../../../lib/upstox-token-store.server.ts";

export const Route = defineApiRoute("/api/upstox/status")({
  server: {
    handlers: {
      /** Non-secret Upstox Market Data API status endpoint for UI indicators & health monitors. */
      GET: async () => {
        await ensureUpstoxCredentialsLoaded();
        const status = getUnifiedUpstoxStatus();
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
