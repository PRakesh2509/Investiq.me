import { defineApiRoute } from "../../lib/api-route.ts";
import { hookFailure, readJsonBody, requireCronAuth } from "@/lib/cron-auth.server";
import { dispatchIndianMarketTradesToTelegram } from "@/lib/indian-market-trades-telegram.server";
import { parseChatIds } from "@/lib/telegram.server";

/**
 * Indian Market Trades & F&O alert dispatcher (manual & API trigger).
 *
 * Evaluates live Upstox NSE/BSE market situation (`AUTO` scans NIFTY, BANKNIFTY, SENSEX, FINNIFTY,
 * MIDCPNIFTY + top NSE F&O stocks + India VIX) via InvestIQ F&O Live + Geeks View and sends clear
 * BUY CALL / BUY PUT / Stock setups (or NO TRADE Market Situation updates) directly to Telegram.
 */

const ALLOWED = ["AUTO", "ALL", "NIFTY", "BANKNIFTY", "SENSEX", "FINNIFTY", "MIDCPNIFTY"];

export const Route = defineApiRoute("/api/fno-alert")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await requireCronAuth(request);
        if (denied) return denied;
        try {
          const body = await readJsonBody<{ symbol?: string; chatIds?: string[] }>(request);
          const raw = String(body?.symbol ?? "AUTO")
            .toUpperCase()
            .replace(/[\s_-]/g, "");
          const label = raw === "NIFTY50" ? "NIFTY" : raw === "BANK" ? "BANKNIFTY" : raw || "AUTO";

          if (!ALLOWED.includes(label)) {
            return hookFailure(`symbol must be one of: ${ALLOWED.join(", ")}`, 400);
          }

          const chatIds = parseChatIds(body?.chatIds);
          const result = await dispatchIndianMarketTradesToTelegram({
            symbol: label === "AUTO" || label === "ALL" ? undefined : label,
            force: true,
            chatIds: chatIds.length ? chatIds : undefined,
          });

          if (!result.ok) {
            return hookFailure(
              result.reason || result.errors[0] || `Unable to evaluate Indian market trades.`,
              result.authStatus ? 503 : 502,
            );
          }

          return Response.json(
            {
              ok: result.delivered > 0,
              sent: result.delivered,
              cards: result.sent,
              total: result.recipients,
              symbol: label,
              situation: result.plan?.situation ?? null,
              situationLabel: result.plan?.situationLabel ?? null,
              reason: result.reason,
              feedSource: "Upstox Market Data Live Feed (F&O Live + Geeks View)",
            },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (e) {
          const msg = (e as Error).message || "Unknown error";
          console.error("[fno-alert]", msg);
          return hookFailure(msg);
        }
      },
    },
  },
});
