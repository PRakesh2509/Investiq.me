import { defineApiRoute } from "../../../../lib/api-route.ts";
import { hookFailure, hookResponse, readJsonBody, requireCronAuth } from "@/lib/cron-auth.server";
import { dispatchIndianMarketTradesToTelegram } from "@/lib/indian-market-trades-telegram.server";

/**
 * Automated Indian Market Trades & Situation-Aware Telegram Notifier.
 *
 * Runs Mon–Fri during NSE/BSE market hours (every 15 min, 09:15–15:30 IST):
 * - Evaluates live Indian Index F&O + Geeks View setups (`NIFTY`, `BANKNIFTY`, `SENSEX`, `FINNIFTY`, `MIDCPNIFTY`),
 *   India VIX volatility regime, session timing (holding during 09:15–09:44 opening volatility and 15:15+ close),
 *   and top Grade A/A+ NSE stock setups using live Upstox Market Data only.
 * - Sends high-conviction BUY CALL / BUY PUT / Stock F&O setups, or a capital-protecting NO TRADE
 *   Market Situation Update when markets are sideways/choppy, deduplicated via `ai_trade_sent`.
 */
export const Route = defineApiRoute("/api/public/hooks/ai-trade-alert")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await requireCronAuth(request);
        if (denied) return denied;

        const body = await readJsonBody<{ force?: boolean; symbol?: string; chatIds?: string[] }>(
          request,
        );
        try {
          const result = await dispatchIndianMarketTradesToTelegram({
            force: Boolean(body?.force),
            symbol:
              typeof body?.symbol === "string" && body.symbol.trim() ? body.symbol : undefined,
            chatIds: body?.chatIds,
          });

          if (result.authStatus && !result.ok) {
            return Response.json(
              {
                ok: false,
                error: result.authStatus,
                reason: result.reason,
                sent: 0,
                skipped: result.skipped,
              },
              { status: 200, headers: { "cache-control": "no-store" } },
            );
          }

          if (!result.ok && result.errors.includes("TELEGRAM_BOT_TOKEN not configured")) {
            return hookFailure("TELEGRAM_BOT_TOKEN not configured", 503);
          }

          return hookResponse({
            sent: result.sent,
            skipped: result.skipped,
            delivered: result.delivered,
            errors: result.errors,
            recipients: result.recipients,
            dedupe: result.dedupe,
            reason: result.reason,
            situation: result.plan?.situation ?? null,
            situationLabel: result.plan?.situationLabel ?? null,
            phase: result.plan?.phase ?? null,
            vixRegime: result.plan?.vixRegime ?? null,
            indiaVix: result.plan?.indiaVix ?? null,
            results:
              result.plan?.cards.map((c) => ({
                kind: c.kind,
                symbol: c.symbol,
                label: c.label,
                direction: c.direction,
                score: c.score,
              })) ?? [],
          });
        } catch (e) {
          const err = e as Error;
          console.error("[ai-trade-alert]", err.message);
          return hookFailure(err.message);
        }
      },
    },
  },
});
