import { defineApiRoute } from "../../../lib/api-route.ts";
import { getPremarketIntelligenceOverview } from "@/lib/premarket-service.server";

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

export const Route = defineApiRoute("/api/premarket/overview")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const force = url.searchParams.get("refresh") === "1";
          const snapshot = await getPremarketIntelligenceOverview(force);
          return Response.json({ ok: true, data: snapshot }, { status: 200, headers: NO_STORE });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("[api/premarket/overview]", msg);
          return Response.json(
            { ok: false, error: "Failed to build pre-market intelligence snapshot" },
            { status: 500, headers: NO_STORE },
          );
        }
      },
    },
  },
});
