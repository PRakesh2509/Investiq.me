import { defineApiRoute } from "../../../lib/api-route.ts";
import {
  adminJson,
  requireAdmin,
  requireAdminMutation,
} from "../../../lib/admin-session.server.ts";
import {
  buildUpstoxVaultCookieHeader,
  disconnectUpstoxAccount,
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
  getUpstoxCredentialsInternal,
  requestUpstoxDailyTokenApproval,
  verifyAndSaveUpstoxCredentials,
} from "../../../lib/upstox-token-store.server.ts";

export const Route = defineApiRoute("/api/admin/upstox")({
  server: {
    handlers: {
      /** GET: non-secret Upstox Market Data authentication status (never raw keys or tokens). */
      GET: async ({ request }) => {
        const denied = await requireAdmin(request);
        if (denied) return denied;

        await ensureUpstoxCredentialsLoaded();
        const status = getUnifiedUpstoxStatus();
        return adminJson({
          ok: true,
          ...status,
        });
      },

      /**
       * POST: authenticate/verify Upstox Market Data credentials, trigger mobile approval,
       * or disconnect. Stores secrets strictly server-side; never exposes keys or tokens.
       */
      POST: async ({ request }) => {
        const denied = await requireAdminMutation(request);
        if (denied) return denied;

        let body: {
          apiKey?: string;
          apiSecret?: string;
          accessToken?: string;
          action?: "test" | "save" | "connect" | "request_approval" | "disconnect";
        } = {};
        try {
          body = await request.json();
        } catch {
          return adminJson({ ok: false, error: "Invalid JSON body." }, 400);
        }

        if (body.action === "disconnect") {
          const status = await disconnectUpstoxAccount();
          const setCookie = await buildUpstoxVaultCookieHeader({ request });
          return adminJson(
            {
              ok: true,
              message: "Upstox Market Data API disconnected and credentials cleared.",
              ...status,
            },
            200,
            setCookie ? { "Set-Cookie": setCookie } : undefined,
          );
        }

        if (body.action === "request_approval") {
          const reqRes = await requestUpstoxDailyTokenApproval();
          const st = getUnifiedUpstoxStatus();
          return adminJson(
            {
              ok: reqRes.ok,
              message: reqRes.message,
              error: reqRes.ok ? null : reqRes.message,
              expiryIso: reqRes.expiryIso ?? null,
              ...st,
            },
            reqRes.ok ? 200 : 400,
          );
        }

        await ensureUpstoxCredentialsLoaded();
        const existing = getUpstoxCredentialsInternal();

        const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : existing?.apiKey;
        const apiSecret =
          typeof body.apiSecret === "string" ? body.apiSecret.trim() : existing?.apiSecret;
        const apiKeyChanged = Boolean(
          existing?.apiKey &&
          typeof body.apiKey === "string" &&
          body.apiKey.trim() &&
          body.apiKey.trim() !== existing.apiKey,
        );
        const accessToken =
          typeof body.accessToken === "string"
            ? body.accessToken.trim()
            : apiKeyChanged
              ? ""
              : existing?.accessToken;

        const persistToStore = body.action !== "test";
        const res = await verifyAndSaveUpstoxCredentials({
          apiKey,
          apiSecret,
          accessToken,
          persistToStore,
        });

        const setCookie =
          persistToStore && res.ok ? await buildUpstoxVaultCookieHeader({ request }) : null;
        return adminJson(
          {
            ok: res.ok,
            message: res.message,
            error: res.ok ? null : res.message,
            ...res.status,
          },
          res.ok ? 200 : 400,
          setCookie ? { "Set-Cookie": setCookie } : undefined,
        );
      },

      /** DELETE: clears stored Upstox credentials on server. */
      DELETE: async ({ request }) => {
        const denied = await requireAdminMutation(request);
        if (denied) return denied;

        const status = await disconnectUpstoxAccount();
        const setCookie = await buildUpstoxVaultCookieHeader({ request });
        return adminJson(
          {
            ok: true,
            message: "Upstox Market Data API credentials removed cleanly.",
            ...status,
          },
          200,
          setCookie ? { "Set-Cookie": setCookie } : undefined,
        );
      },
    },
  },
});
