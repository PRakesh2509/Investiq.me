import { defineApiRoute } from "../../../lib/api-route.ts";
import { adminJson, requireAdmin, requireAdminMutation } from "../../../lib/admin-session.server.ts";
import {
  disconnectGrowwAccount,
  ensureGrowwCredentialsLoaded,
  generateAndValidateGrowwToken,
  getGrowwCredentialsInternal,
  getUnifiedGrowwStatus,
} from "../../../lib/groww-token-store.server.ts";

export const Route = defineApiRoute("/api/admin/groww")({
  server: {
    handlers: {
      /** GET: non-secret Groww Market Data authentication status (never raw keys or tokens). */
      GET: async ({ request }) => {
        const denied = await requireAdmin(request);
        if (denied) return denied;

        await ensureGrowwCredentialsLoaded();
        const status = getUnifiedGrowwStatus();
        return adminJson({
          ok: true,
          ...status,
        });
      },

      /**
       * POST: authenticate/verify Groww Market Data API credentials.
       * Stores secrets strictly server-side; never exposes API keys, secrets, or tokens in responses.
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
          return adminJson({
            ok: true,
            message: "Groww Market Data API disconnected and credentials cleared.",
            ...status,
          });
        }

        await ensureGrowwCredentialsLoaded();
        const existing = getGrowwCredentialsInternal();

        const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : existing?.apiKey;
        const apiSecret =
          typeof body.apiSecret === "string" ? body.apiSecret.trim() : existing?.apiSecret;
        const totpSecret =
          typeof body.totpSecret === "string" ? body.totpSecret.trim() : existing?.totpSecret;
        const accessToken =
          typeof body.accessToken === "string" ? body.accessToken.trim() : undefined;

        const res = await generateAndValidateGrowwToken({
          apiKey,
          apiSecret,
          totpSecret,
          accessToken,
        });

        return adminJson(
          {
            ok: res.ok,
            message: res.message,
            error: res.ok ? null : res.message,
            ...res.status,
          },
          res.ok ? 200 : 400,
        );
      },

      /** DELETE: clears stored Groww credentials on server. */
      DELETE: async ({ request }) => {
        const denied = await requireAdminMutation(request);
        if (denied) return denied;

        const status = await disconnectGrowwAccount();
        return adminJson({
          ok: true,
          message: "Groww Market Data API credentials removed cleanly.",
          ...status,
        });
      },
    },
  },
});
