import { defineApiRoute } from "../../lib/api-route.ts";
import { readJsonBody, requireCronAuth } from "@/lib/cron-auth.server";
import {
  UpstoxChainUnavailableError,
  fetchUpstoxUiOptionChain,
} from "../../lib/upstox-chain-adapter.server.ts";
import { generatePremiumTrades, sendPremiumTrades } from "../../lib/ai-trades.server.ts";

/**
 * AI premium trades from the live Upstox option chain, optionally pushed to Telegram.
 * Requires CRON_SECRET (x-cron-secret or Authorization: Bearer) or an admin session.
 */
export const Route = defineApiRoute("/api/ai-trades")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await requireCronAuth(request);
        if (denied) return denied;

        try {
          const body = await readJsonBody<{
            instrument_key: string;
            symbol: string;
            expiry: string;
            notify: boolean;
          }>(request);
          if (
            typeof body.instrument_key !== "string" ||
            typeof body.expiry !== "string" ||
            !body.instrument_key ||
            !body.expiry ||
            body.instrument_key.length > 100 ||
            body.expiry.length > 30
          ) {
            return Response.json(
              {
                ok: false,
                sent: 0,
                skipped: 0,
                errors: ["instrument_key and expiry are required"],
                error: "instrument_key and expiry are required",
              },
              { status: 400 },
            );
          }
          const symbol =
            typeof body.symbol === "string" && body.symbol
              ? body.symbol.slice(0, 40)
              : body.instrument_key;
          const chain = await fetchUpstoxUiOptionChain(body.instrument_key, body.expiry);
          const plan = await generatePremiumTrades(symbol, chain);
          let notified: { sent: number; total: number } | null = null;
          const aplus = plan.trades.filter((t) => t.grade === "A+");
          if (body.notify) notified = await sendPremiumTrades(plan);
          else if (aplus.length) notified = await sendPremiumTrades({ ...plan, trades: aplus });
          console.log(
            `[ai-trades] ${plan.symbol} ${plan.expiry} trades=${plan.trades.length} notified=${notified?.sent ?? 0}`,
          );
          return Response.json(
            { ok: true, sent: notified?.sent ?? 0, skipped: 0, errors: [], plan, notified },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (e) {
          if (e instanceof UpstoxChainUnavailableError) {
            return Response.json(
              {
                ok: false,
                sent: 0,
                skipped: 0,
                errors: [e.message],
                error: e.message,
                tokenExpired: e.tokenExpired,
                planRestricted: e.planRestricted,
                statusCode: e.statusCode,
                missing: e.missing,
              },
              { status: e.status, headers: { "cache-control": "no-store" } },
            );
          }
          const err = e as Error;
          console.error("[ai-trades]", err.message);
          return Response.json(
            {
              ok: false,
              sent: 0,
              skipped: 0,
              errors: [err.message],
              error: err.message,
              tokenExpired: false,
            },
            { status: 500, headers: { "cache-control": "no-store" } },
          );
        }
      },
    },
  },
});
