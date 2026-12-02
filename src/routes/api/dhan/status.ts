import { defineApiRoute } from "../../../lib/api-route.ts";
import { ensureDhanCredentialsLoaded, getDhanCredentials } from "@/lib/dhan.server";
import { getDhanTokenStatus } from "@/lib/dhan-instrument-master.server";
import { loadDhanCredentialsFromDb } from "@/lib/dhan-credentials-db.server";

export const Route = defineApiRoute("/api/dhan/status")({
  server: {
    handlers: {
      /** Public non-secret DhanHQ API connection status used by F&O LIVE & Geek View banners. */
      GET: async () => {
        await ensureDhanCredentialsLoaded();
        const creds = getDhanCredentials();
        const tokenStatus = getDhanTokenStatus();
        const dbCheck = await loadDhanCredentialsFromDb();
        const cid = creds?.clientId ?? "";
        const maskedClientId = cid.length > 4 ? `${cid.slice(0, 3)}****${cid.slice(-3)}` : cid;
        const connected =
          tokenStatus.configured &&
          !tokenStatus.isExpired &&
          tokenStatus.statusCode === "CONNECTED";

        return Response.json(
          {
            ok: true,
            connected,
            configured: tokenStatus.configured,
            statusCode: tokenStatus.statusCode,
            validUntil: tokenStatus.validUntil,
            lastRefreshed: tokenStatus.lastRefreshed,
            hoursRemaining: tokenStatus.hoursRemaining,
            isExpired: tokenStatus.isExpired,
            authError: tokenStatus.authError,
            maskedClientId: maskedClientId || null,
            persistedSource:
              dbCheck.state === "active"
                ? "supabase"
                : dbCheck.state === "disconnected"
                  ? "disconnected"
                  : "env_or_runtime",
            feedSource: connected
              ? "DhanHQ Live Direct Feed v2"
              : tokenStatus.statusCode === "DATA_PLAN_REQUIRED"
                ? "DhanHQ Free Plan (Data APIs Plan Required for NSE Feed)"
                : tokenStatus.configured
                  ? "DhanHQ Auth / Data API Issue"
                  : "DhanHQ Not Connected",
          },
          { headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
