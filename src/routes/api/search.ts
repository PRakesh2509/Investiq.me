import { defineApiRoute } from "../../lib/api-route.ts";
import { searchGrowwUnderlyings } from "../../lib/groww-chain-adapter.server.ts";
import { safeErrorMessage } from "../../lib/provider-utils.ts";

export const Route = defineApiRoute("/api/search")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const q = (url.searchParams.get("q") ?? "").trim().slice(0, 40);
          if (!/^[A-Za-z0-9 &._-]*$/.test(q)) {
            return Response.json(
              { ok: false, error: "q may only contain letters, digits, space, & . _ -" },
              { status: 400 },
            );
          }
          const results = searchGrowwUnderlyings(q);
          return Response.json({ ok: true, results }, { headers: { "cache-control": "no-store" } });
        } catch (e) {
          const message = safeErrorMessage(e as Error, "search unavailable");
          console.error("[search]", message);
          return Response.json(
            { ok: false, error: message, tokenExpired: false },
            { status: 500 },
          );
        }
      },
    },
  },
});
