import { defineApiRoute } from "../../../../lib/api-route.ts";
import { hookFailure, hookResponse, requireCronAuth } from "@/lib/cron-auth.server";
import {
  runAutomatedPremarketPhase,
  sendPremarketTelegramAlert,
} from "@/lib/premarket-service.server";

async function handle(request: Request): Promise<Response> {
  const denied = await requireCronAuth(request);
  if (denied) return denied;

  try {
    const result = await runAutomatedPremarketPhase();

    // Fail-safe morning Telegram dispatch during 09:00-09:14 IST (deduped with premarket-alert)
    let telegramRes: Awaited<ReturnType<typeof sendPremarketTelegramAlert>> | null = null;
    if (result.milestone === "PREMARKET_0900") {
      telegramRes = await sendPremarketTelegramAlert({ force: false }).catch(() => null);
    }

    return hookResponse({
      sent: telegramRes?.sent ?? (result.executed ? 1 : 0),
      skipped: result.executed ? 0 : 1,
      errors: telegramRes?.errors ?? [],
      telegramSent: telegramRes?.delivered ?? 0,
      telegramReason: telegramRes?.reason,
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
