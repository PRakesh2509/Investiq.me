import { defineApiRoute } from "../../../lib/api-route.ts";
import { getEtfDetailSnapshot } from "@/lib/etfs.server";

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

export const Route = defineApiRoute("/api/etfs/detail")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const isin = (url.searchParams.get("isin") ?? "").trim();
        const timeframe = (url.searchParams.get("timeframe") ?? "").trim();
        const force = url.searchParams.get("refresh") === "1";
        if (!isin) {
          return Response.json(
            { ok: false, status: "NOT_FOUND", error: "Missing 'isin' query parameter." },
            { status: 400, headers: NO_STORE },
          );
        }
        try {
          const data = await getEtfDetailSnapshot(isin, {
            forceRefresh: force,
            timeframe,
            request,
          });
          const httpStatus =
            data.status === "GROWW_UNAVAILABLE" ? 503 : data.status === "NOT_FOUND" ? 404 : 200;
          return Response.json(data, { status: httpStatus, headers: NO_STORE });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error("[api/etfs/detail]", msg);
          return Response.json(
            { ok: false, status: "GROWW_UNAVAILABLE", error: msg },
            { status: 500, headers: NO_STORE },
          );
        }
      },
    },
  },
});
