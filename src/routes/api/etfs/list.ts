import { defineApiRoute } from "../../../lib/api-route.ts";
import { getEtfListSnapshot } from "@/lib/etfs.server";

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

export const Route = defineApiRoute("/api/etfs/list")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const force = new URL(request.url).searchParams.get("refresh") === "1";
          const data = await getEtfListSnapshot(force, request);
          return Response.json(data, {
            status: data.status === "GROWW_UNAVAILABLE" ? 503 : 200,
            headers: NO_STORE,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("[api/etfs/list]", msg);
          return Response.json(
            { ok: false, status: "GROWW_UNAVAILABLE", error: msg, totalCount: 0, etfs: [] },
            { status: 500, headers: NO_STORE },
          );
        }
      },
    },
  },
});
