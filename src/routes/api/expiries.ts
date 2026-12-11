import { defineApiRoute } from "../../lib/api-route.ts";
import {
  UpstoxChainUnavailableError,
  fetchUpstoxUiExpiries,
} from "../../lib/upstox-chain-adapter.server.ts";
import { safeErrorMessage } from "../../lib/provider-utils.ts";

export const Route = defineApiRoute("/api/expiries")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const instrumentKey = (url.searchParams.get("instrument_key") ?? "").trim();
          if (!instrumentKey) {
            return Response.json(
              { ok: false, error: "instrument_key is required" },
              { status: 400 },
            );
          }
          if (instrumentKey.length > 64 || !/^[A-Za-z0-9_| &-]+$/.test(instrumentKey)) {
            return Response.json({ ok: false, error: "invalid instrument_key" }, { status: 400 });
          }

          const expiries = await fetchUpstoxUiExpiries(instrumentKey);
          return Response.json(
            { ok: true, expiries, dataSource: "upstox", isSimulated: false },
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
          const message = safeErrorMessage(err, "expiries unavailable");
          console.error("[expiries]", message);
          return Response.json(
            { ok: false, error: message, tokenExpired: false },
            { status: 500 },
          );
        }
      },
    },
  },
});
