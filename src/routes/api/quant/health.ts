import { defineApiRoute } from "../../../lib/api-route.ts";
import { ensureGrowwCredentialsLoaded } from "@/lib/groww-token-store.server";
import { getWorkerQuantHealth } from "@/lib/quant-worker.server";

export const Route = defineApiRoute("/api/quant/health")({
  server: {
    handlers: {
      GET: async () => {
        await ensureGrowwCredentialsLoaded();
        return Response.json(getWorkerQuantHealth(), {
          headers: { "cache-control": "no-store" },
        });
      },
    },
  },
});
