import { defineApiRoute } from "../../../lib/api-route.ts";
import { getWorkerGeekScore } from "@/lib/quant-worker.server";

export const Route = defineApiRoute("/api/quant/geek-score")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const underlying = url.searchParams.get("underlying") ?? "NIFTY";
        const expiry = url.searchParams.get("expiry") || undefined;
        const payload = await getWorkerGeekScore({ underlying, expiry });
        return Response.json(payload, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
