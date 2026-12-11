import { defineApiRoute } from "../../../lib/api-route.ts";
import { constantTimeEqual } from "../../../lib/cron-auth.server.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUpstoxCredentialsInternal,
  verifyAndSaveUpstoxCredentials,
} from "../../../lib/upstox-token-store.server.ts";

/**
 * Webhook receiver for Upstox v3 Access Token Request notifications (`notifier_url`).
 * Validates the incoming `client_id` against backend credentials and probes the
 * received `access_token` against permitted market-data endpoints before persisting.
 */
export const Route = defineApiRoute("/api/upstox/notifier")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let body: {
          client_id?: string;
          access_token?: string;
          token_type?: string;
          expires_at?: string;
        } = {};
        try {
          body = await request.json();
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON payload" }, { status: 400 });
        }

        await ensureUpstoxCredentialsLoaded();
        const existing = getUpstoxCredentialsInternal();
        const incomingClient = String(body.client_id || "").trim();
        const incomingToken = String(body.access_token || "").trim();

        if (!incomingClient || !incomingToken) {
          return Response.json(
            { ok: false, error: "client_id and access_token are required" },
            { status: 400 },
          );
        }

        if (!existing?.apiKey || !constantTimeEqual(existing.apiKey, incomingClient)) {
          return Response.json(
            { ok: false, error: "Unrecognized Upstox client_id" },
            { status: 403 },
          );
        }

        const res = await verifyAndSaveUpstoxCredentials({
          apiKey: existing.apiKey,
          apiSecret: existing.apiSecret,
          accessToken: incomingToken,
          persistToStore: true,
        });

        return Response.json(
          {
            ok: res.ok,
            message: res.message,
            authStatus: res.status.authStatus,
            expiresAt: res.status.validUntil,
          },
          { status: res.ok ? 200 : 401, headers: { "cache-control": "no-store" } },
        );
      },
    },
  },
});
