import { defineApiRoute } from "../../lib/api-route.ts";
import {
  UpstoxChainUnavailableError,
  fetchUpstoxUiOptionChain,
} from "../../lib/upstox-chain-adapter.server.ts";
import {
  classifyFreshness,
  isMarketOpenAt,
  isValidExpiry,
  safeErrorMessage,
} from "../../lib/provider-utils.ts";

export const Route = defineApiRoute("/api/option-chain")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const instrumentKey = (url.searchParams.get("instrument_key") ?? "").trim();
          const expiry = (url.searchParams.get("expiry") ?? "").trim();
          if (!instrumentKey || !expiry) {
            return Response.json(
              { ok: false, error: "instrument_key and expiry are required" },
              { status: 400 },
            );
          }
          if (instrumentKey.length > 64 || !/^[A-Za-z0-9_| &-]+$/.test(instrumentKey)) {
            return Response.json({ ok: false, error: "invalid instrument_key" }, { status: 400 });
          }
          if (!isValidExpiry(expiry)) {
            return Response.json(
              { ok: false, error: "invalid expiry (expected YYYY-MM-DD)" },
              { status: 400 },
            );
          }

          const chain = await fetchUpstoxUiOptionChain(instrumentKey, expiry);
          const now = Date.now();
          const marketOpen = isMarketOpenAt(new Date(now), false);
          const freshnessStatus = chain.stale
            ? marketOpen
              ? "STALE"
              : "MARKET_CLOSED"
            : classifyFreshness({
                asOfMs: chain.generatedAt,
                nowMs: now,
                marketOpen,
                feed: "realtime",
              });

          return Response.json(
            { ok: true, chain, dataSource: "upstox", isSimulated: false, freshnessStatus },
            { headers: { "cache-control": "no-store" } },
          );
        } catch (e) {
          if (e instanceof UpstoxChainUnavailableError) {
            return Response.json(
              {
                ok: false,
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
          const message = safeErrorMessage(err, "option chain unavailable");
          console.error("[option-chain]", message);
          return Response.json(
            { ok: false, error: message, tokenExpired: false },
            { status: 500 },
          );
        }
      },
    },
  },
});
