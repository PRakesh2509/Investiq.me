import { defineApiRoute } from "../../../lib/api-route.ts";
import { getPreMarketFiveIndexBrief } from "@/lib/premarket-brief.server";

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

export const Route = defineApiRoute("/api/premarket/brief")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const force = new URL(request.url).searchParams.get("refresh") === "1";
          const brief = await getPreMarketFiveIndexBrief(force);
          return Response.json({ ok: true, data: brief }, { status: 200, headers: NO_STORE });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("[api/premarket/brief]", msg);
          return Response.json(
            { ok: false, error: "Failed to build 5-index pre-market brief" },
            { status: 500, headers: NO_STORE },
          );
        }
      },
    },
  },
});
