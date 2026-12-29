import { defineApiRoute } from "../../../lib/api-route.ts";
import {
  adminJson,
  requireAdmin,
  requireAdminMutation,
} from "../../../lib/admin-session.server.ts";
import {
  buildGrowwVaultCookieHeader,
  disconnectGrowwAccount,
  ensureGrowwCredentialsLoaded,
  generateAndValidateGrowwToken,
  getGrowwCredentialsInternal,
  getUnifiedGrowwStatus,
} from "../../../lib/groww-token-store.server.ts";

export const Route = defineApiRoute("/api/admin/groww")({
  server: {
    handlers: {
      /** GET: non-secret Groww ETF Market Data status (never exposes raw keys or tokens). */
      GET: async ({ request }) => {
        const denied = await requireAdmin(request);
        if (denied) return denied;

        await ensureGrowwCredentialsLoaded(false, request);
        const status = getUnifiedGrowwStatus();
        return adminJson({ ok: true, ...status });
      },

      /**
       * POST: save, test, or disconnect the daily Groww ETF Access Token (or API Key + Secret).
       * Runs concurrently with Upstox without affecting Stocks/F&O credentials.
       */
      POST: async ({ request }) => {
        const denied = await requireAdminMutation(request);
        if (denied) return denied;

        let body: {
          apiKey?: string;
          apiSecret?: string;
          totpSecret?: string;
          accessToken?: string;
          action?: "test" | "save" | "connect" | "disconnect";
        } = {};
        try {
          body = await request.json();
        } catch {
          return adminJson({ ok: false, error: "Invalid JSON body." }, 400);
        }

        if (body.action === "disconnect") {
          const status = await disconnectGrowwAccount();
          const setCookie = await buildGrowwVaultCookieHeader({ request });
          return adminJson(
            {
              ok: true,
              message: "Groww ETF API credentials disconnected cleanly.",
              ...status,
            },
            200,
            setCookie ? { "Set-Cookie": setCookie } : undefined,
          );
        }

        await ensureGrowwCredentialsLoaded(false, request);
        const existing = getGrowwCredentialsInternal();

        const hasInputToken =
          typeof body.accessToken === "string" && body.accessToken.trim().length > 0;
        const hasInputKeyPair =
          typeof body.apiKey === "string" &&
          body.apiKey.trim().length > 0 &&
          ((typeof body.apiSecret === "string" && body.apiSecret.trim().length > 0) ||
            (typeof body.totpSecret === "string" && body.totpSecret.trim().length > 0));

        // Ensure replacing credentials switches mode cleanly instead of merging stale `env` keys/tokens
        const apiKey =
          hasInputToken && !body.apiKey
            ? ""
            : typeof body.apiKey === "string"
              ? body.apiKey.trim()
              : existing?.apiKey;
        const apiSecret =
          hasInputToken && !body.apiSecret
            ? ""
            : typeof body.apiSecret === "string"
              ? body.apiSecret.trim()
              : existing?.apiSecret;
        const totpSecret =
          hasInputToken && !body.totpSecret
            ? ""
            : typeof body.totpSecret === "string"
              ? body.totpSecret.trim()
              : existing?.totpSecret;
        const accessToken =
          hasInputKeyPair && !hasInputToken
            ? ""
            : typeof body.accessToken === "string"
              ? body.accessToken.trim()
              : existing?.accessToken;

        const persistToStore = body.action !== "test";
        const res = await generateAndValidateGrowwToken({
          apiKey,
          apiSecret,
          totpSecret,
          accessToken,
          persistToStore,
        });

        const setCookie = persistToStore ? await buildGrowwVaultCookieHeader({ request }) : null;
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

      /** DELETE: clears stored Groww credentials on server and session cookie vault. */
      DELETE: async ({ request }) => {
        const denied = await requireAdminMutation(request);
        if (denied) return denied;

        const status = await disconnectGrowwAccount();
        const setCookie = await buildGrowwVaultCookieHeader({ request });
        return adminJson(
          {
            ok: true,
            message: "Groww ETF API credentials removed cleanly.",
            ...status,
          },
          200,
          setCookie ? { "Set-Cookie": setCookie } : undefined,
        );
      },
    },
  },
});
