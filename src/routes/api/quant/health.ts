import { defineApiRoute } from "../../../lib/api-route.ts";
import { ensureUpstoxCredentialsLoaded } from "@/lib/upstox-token-store.server";
import { getWorkerQuantHealth } from "@/lib/quant-worker.server";

export const Route = defineApiRoute("/api/quant/health")({
  server: {
    handlers: {
      GET: async () => {
        await ensureUpstoxCredentialsLoaded();
        return Response.json(getWorkerQuantHealth(), {
          headers: { "cache-control": "no-store" },
        });
      },
    },
  },
});
