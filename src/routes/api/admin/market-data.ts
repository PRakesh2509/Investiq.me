import { defineApiRoute } from "../../../lib/api-route.ts";
import { adminJson, requireAdmin, requireAdminMutation } from "../../../lib/admin-session.server.ts";
import {
  clearMarketDataProviderConfig,
  ensureMarketDataProviderLoaded,
  getMarketDataProviderStatus,
  sanitizeProviderUrl,
  saveMarketDataProviderConfig,
  type MarketDataProviderKind,
} from "../../../lib/market-data-store.server.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
} from "../../../lib/upstox-token-store.server.ts";
import { fetchWithRetry, safeErrorMessage } from "../../../lib/provider-utils.ts";

export const Route = defineApiRoute("/api/admin/market-data")({
  server: {
    handlers: {
      /** GET non-secret status for active Authorized Market Data Provider. */
      GET: async ({ request }) => {
        const denied = await requireAdmin(request);
        if (denied) return denied;

        await Promise.all([ensureMarketDataProviderLoaded(), ensureUpstoxCredentialsLoaded()]);
        const md = getMarketDataProviderStatus();
        return adminJson({
          ok: true,
          ...md,
        });
      },

      /**
       * POST { action: "test" | "save" | "clear", provider, accessToken?, apiKey?, baseUrl?, providerLabel? }
       */
      POST: async ({ request }) => {
        const denied = await requireAdminMutation(request);
        if (denied) return denied;

        let body: {
          action?: "test" | "save" | "clear";
          provider?: MarketDataProviderKind;
          accessToken?: string;
          apiKey?: string;
          baseUrl?: string;
          providerLabel?: string;
        } = {};
        try {
          body = await request.json();
        } catch {
          return adminJson({ ok: false, error: "Invalid JSON body." }, 400);
        }

        if (body.action === "clear" || body.provider === "none") {
          const cleared = await clearMarketDataProviderConfig();
          return adminJson({
            ok: true,
            ...cleared,
            ...getMarketDataProviderStatus(),
            message: "External Market Data Relay disconnected cleanly (Primary Upstox active).",
          });
        }

        await ensureMarketDataProviderLoaded();
        const action = body.action === "save" ? "save" : "test";
        const provider: MarketDataProviderKind =
          body.provider === "custom_rest" ? "custom_rest" : "upstox";
        const verifiedAt = new Date().toISOString();

        if (provider === "custom_rest") {
          const baseUrl = sanitizeProviderUrl(body.baseUrl);
          if (!baseUrl) {
            return adminJson(
              {
                ok: false,
                error: "Authorized feed baseUrl must use HTTPS (or http://localhost for local feeds).",
              },
              400,
            );
          }
          const secret = String(body.apiKey || body.accessToken || "").trim();
          const headers: Record<string, string> = { Accept: "application/json" };
          if (secret) {
            headers.Authorization = `Bearer ${secret}`;
            headers["x-api-key"] = secret;
          }
          try {
            const res = await fetchWithRetry(`${baseUrl}/health`, { headers }, { timeoutMs: 6000, retries: 0 });
            if (!res.ok) {
              return adminJson(
                { ok: false, error: `Authorized Market Data health check returned HTTP ${res.status}.` },
                400,
              );
            }
          } catch (err) {
            return adminJson(
              { ok: false, error: safeErrorMessage(err, "Failed to reach Authorized Market Data URL", [secret]) },
              502,
            );
          }
          if (action === "test") {
            return adminJson({
              ok: true,
              provider: "custom_rest",
              baseUrl,
              verifiedAt,
              message: `Authorized Market Data Relay health check succeeded (${baseUrl}).`,
            });
          }
          const saveRes = await saveMarketDataProviderConfig({
            provider: "custom_rest",
            baseUrl,
            apiKey: secret,
            providerLabel: body.providerLabel?.trim() || "Authorized External Market Data Relay",
            validatedAt: verifiedAt,
          });
          return adminJson({
            ok: true,
            ...saveRes,
            ...getMarketDataProviderStatus(),
            message: "Authorized External Market Data Relay activated.",
          });
        }

        // upstox: verify active Upstox Market Data authorization & activate Upstox primary
        await ensureUpstoxCredentialsLoaded();
        const upstoxStatus = getUnifiedUpstoxStatus();
        if (!upstoxStatus.connected || upstoxStatus.isExpired) {
          return adminJson(
            {
              ok: false,
              error:
                upstoxStatus.lastError ||
                "Connect Upstox Market Data API credentials first under Upstox Connection.",
              upstoxStatus,
            },
            401,
          );
        }
        if (action === "test") {
          return adminJson({
            ok: true,
            provider: "upstox",
            verifiedAt,
            message: "Upstox Market Data API verified Active.",
          });
        }
        const saveRes = await saveMarketDataProviderConfig({
          provider: "upstox",
          providerLabel: "Upstox Market Data API",
          validatedAt: upstoxStatus.validatedAt || verifiedAt,
        });
        return adminJson({
          ok: true,
          ...saveRes,
          ...getMarketDataProviderStatus(),
          message: "Upstox Market Data API activated as primary provider.",
        });
      },
    },
  },
});
