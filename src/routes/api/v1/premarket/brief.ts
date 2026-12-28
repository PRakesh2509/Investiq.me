import { defineApiRoute } from "../../../../lib/api-route.ts";
import {
  extractApiKey,
  jsonResponse,
  optionsResponse,
  validatePremarketKey,
} from "@/lib/api-auth.server";
import { getPreMarketFiveIndexBrief } from "@/lib/premarket-brief.server";

/**
 * Dedicated External REST API for the 5-Index Pre-Market Directional Brief.
 * Enforces its own isolated `iq_premarket_...` / `PREMARKET_API_KEY` scope so
 * NSE F&O or Global API keys cannot access this endpoint.
 */
export const Route = defineApiRoute("/api/v1/premarket/brief")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => optionsResponse(request),
      GET: async ({ request }) => {
        const key = extractApiKey(request);
        if (!key) {
          return jsonResponse(
            {
              ok: false,
              error:
                "Missing Pre-Market API Key. Provide it in 'x-api-key' or 'Authorization: Bearer'.",
              authFormat: "x-api-key: iq_premarket_...",
            },
            401,
            request,
          );
        }

        if (!(await validatePremarketKey(key))) {
          return jsonResponse(
            {
              ok: false,
              error:
                "Invalid or wrong-scope API key. Use the dedicated Pre-Market Brief API Key from Admin Panel.",
            },
            403,
            request,
          );
        }

        try {
          const force = new URL(request.url).searchParams.get("refresh") === "1";
          const brief = await getPreMarketFiveIndexBrief(force);
          if (brief.status === "UPSTOX_UNAVAILABLE") {
            return jsonResponse(
              {
                ok: false,
                status: brief.status,
                error: brief.statusReason,
                brief,
              },
              503,
              request,
            );
          }
          return jsonResponse({ ok: true, brief }, 200, request);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return jsonResponse(
            { ok: false, error: `Pre-market brief generation failed: ${msg}` },
            500,
            request,
          );
        }
      },
    },
  },
});
