import { defineApiRoute } from "../../../../lib/api-route.ts";
import { hookFailure, hookResponse, readJsonBody, requireCronAuth } from "@/lib/cron-auth.server";
import { sendPreMarketBriefTelegramAlert } from "@/lib/premarket-brief.server";

/**
 * Dedicated 09:00 AM & 09:10 AM IST Pre-Market Brief & Telegram Alert Hook.
 * Runs on its own cron schedule (`30,40 3 * * 1-5` = 09:00 & 09:10 IST Mon-Fri),
 * strictly separate from the 09:15 AM - 03:30 PM intraday signal schedule.
 */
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

    const res = await sendPreMarketBriefTelegramAlert({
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
      delivered: res.delivered,
      recipients: res.recipients,
      slot: res.slot,
      briefStatus: res.briefStatus,
      classification: res.bias,
      premarketScore: res.compositeScore,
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
