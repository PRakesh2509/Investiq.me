import { defineApiRoute } from "../../../../lib/api-route.ts";
import { hookFailure, hookResponse, requireCronAuth } from "@/lib/cron-auth.server";
import { runAutomatedPremarketPhase } from "@/lib/premarket-service.server";

async function handle(request: Request): Promise<Response> {
  const denied = await requireCronAuth(request);
  if (denied) return denied;

  try {
    const result = await runAutomatedPremarketPhase();
    return hookResponse({
      sent: result.executed ? 1 : 0,
      skipped: result.executed ? 0 : 1,
      errors: [],
      ...result,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[hook/premarket-intelligence]", msg);
    return hookFailure("Pre-market intelligence automation failed");
  }
}

export const Route = defineApiRoute("/api/public/hooks/premarket-intelligence")({
  server: {
    handlers: {
      POST: ({ request }) => handle(request),
      GET: ({ request }) => handle(request),
    },
  },
});
