import { defineApiRoute } from "../../../lib/api-route.ts";
import { ensureDhanCredentialsLoaded } from "@/lib/dhan.server";
import { getWorkerQuantHealth } from "@/lib/quant-worker.server";

export const Route = defineApiRoute("/api/quant/health")({
  server: {
    handlers: {
      GET: async () => {
        await ensureDhanCredentialsLoaded();
        return Response.json(getWorkerQuantHealth(), {
          headers: { "cache-control": "no-store" },
        });
      },
    },
  },
});
