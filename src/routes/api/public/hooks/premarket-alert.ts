import { defineApiRoute } from "../../../../lib/api-route.ts";
import { hookFailure, hookResponse, readJsonBody, requireCronAuth } from "@/lib/cron-auth.server";
import { sendPremarketTelegramAlert } from "@/lib/premarket-service.server";

async function handle(request: Request): Promise<Response> {
  const denied = await requireCronAuth(request);
  if (denied) return denied;

  try {
    const body =
      request.method === "POST"
        ? await readJsonBody<{ chatIds?: string[]; force?: boolean }>(request)
        : {};
    const url = new URL(request.url);
    const force = Boolean(body?.force) || url.searchParams.get("force") === "1";

    const res = await sendPremarketTelegramAlert({
      force,
      chatIds: body?.chatIds,
    });

    if (!res.ok && res.errors.includes("TELEGRAM_BOT_TOKEN not configured")) {
      return hookFailure("TELEGRAM_BOT_TOKEN not configured", 503);
    }

    return hookResponse({
      sent: res.sent,
      skipped: res.skipped,
      errors: res.errors,
      gainers: res.gainers,
      delivered: res.delivered,
      recipients: res.recipients,
      premarketScore: res.premarketScore,
      classification: res.classification,
      expectedDirection: res.expectedDirection,
      confidence: res.confidence,
      istDateStr: res.istDateStr,
      istTimeStr: res.istTimeStr,
      reason: res.reason,
    });
  } catch (e) {
    console.error("[premarket-alert]", (e as Error).message);
    return hookFailure((e as Error).message);
  }
}

export const Route = defineApiRoute("/api/public/hooks/premarket-alert")({
  server: {
    handlers: {
      POST: ({ request }) => handle(request),
      GET: ({ request }) => handle(request),
    },
  },
});
