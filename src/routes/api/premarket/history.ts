import { defineApiRoute } from "../../../lib/api-route.ts";
import { getPremarketHistoricalReport } from "@/lib/premarket-service.server";

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

export const Route = defineApiRoute("/api/premarket/history")({
  server: {
    handlers: {
      GET: async () => {
        try {
          const report = await getPremarketHistoricalReport();
          return Response.json({ ok: true, data: report }, { status: 200, headers: NO_STORE });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("[api/premarket/history]", msg);
          return Response.json(
            { ok: false, error: "Failed to load pre-market history" },
            { status: 500, headers: NO_STORE },
          );
        }
      },
    },
  },
});
