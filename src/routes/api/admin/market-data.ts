import { defineApiRoute } from "../../../lib/api-route.ts";
import { adminJson, requireAdmin, requireAdminMutation } from "../../../lib/admin-session.server.ts";
import {
  clearMarketDataProviderConfig,
  ensureMarketDataProviderLoaded,
  getMarketDataProviderStatus,
  maskSecret,
  sanitizeProviderUrl,
  saveMarketDataProviderConfig,
  type MarketDataProviderKind,
} from "../../../lib/market-data-store.server.ts";
import {
  ensureGrowwCredentialsLoaded,
  getUnifiedGrowwStatus,
} from "../../../lib/groww-token-store.server.ts";
import { verifyUpstoxToken } from "../../../lib/upstox.server.ts";
import { fetchWithRetry, safeErrorMessage } from "../../../lib/provider-utils.ts";

export const Route = defineApiRoute("/api/admin/market-data")({
  server: {
    handlers: {
      /** GET non-secret status for active Authorized Market Data Provider. */
      GET: async ({ request }) => {
        const denied = await requireAdmin(request);
        if (denied) return denied;

        await Promise.all([ensureMarketDataProviderLoaded(), ensureGrowwCredentialsLoaded()]);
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
            message: "Alternative Market Data Provider disconnected cleanly.",
          });
        }

        await ensureMarketDataProviderLoaded();
        const action = body.action === "save" ? "save" : "test";
        const provider: MarketDataProviderKind =
          body.provider === "upstox" || body.provider === "custom_rest" || body.provider === "groww"
            ? body.provider
            : "groww";
        const verifiedAt = new Date().toISOString();

        if (provider === "upstox") {
          const token = String(body.accessToken || "").trim();
          if (!token) {
            return adminJson({ ok: false, error: "Upstox Access Token is required." }, 400);
          }
          const check = await verifyUpstoxToken(token);
          if (!check.ok) {
            return adminJson(
              { ok: false, error: check.error || "Upstox token verification failed." },
              401,
            );
          }
          if (action === "test") {
            return adminJson({
              ok: true,
              provider: "upstox",
              maskedCredential: maskSecret(token),
              verifiedAt,
              message: `Verified Upstox v2 profile (${check.userName || check.userId || "active"}).`,
            });
          }
          const saveRes = await saveMarketDataProviderConfig({
            provider: "upstox",
            accessToken: token,
            providerLabel: body.providerLabel?.trim() || "Upstox v2 Authorized Feed",
            validatedAt: verifiedAt,
          });
          return adminJson({
            ok: true,
            ...saveRes,
            ...getMarketDataProviderStatus(),
            message: `Upstox v2 Market Data Provider activated (${check.userName || check.userId || "active"}).`,
          });
        }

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

        // groww: verify active Groww Market Data authorization & activate Groww primary
        await ensureGrowwCredentialsLoaded();
        const growwStatus = getUnifiedGrowwStatus();
        if (!growwStatus.connected || growwStatus.isExpired) {
          return adminJson(
            {
              ok: false,
              error:
                growwStatus.lastError ||
                "Connect Groww Market Data API credentials first under Groww Connection.",
              growwStatus,
            },
            401,
          );
        }
        if (action === "test") {
          return adminJson({
            ok: true,
            provider: "groww",
            verifiedAt,
            message: "Groww Market Data API verified Active.",
          });
        }
        const saveRes = await saveMarketDataProviderConfig({
          provider: "groww",
          providerLabel: "Groww Market Data API",
          validatedAt: growwStatus.validatedAt || verifiedAt,
        });
        return adminJson({
          ok: true,
          ...saveRes,
          ...getMarketDataProviderStatus(),
          message: "Groww Market Data API activated as primary provider.",
        });
      },
    },
  },
});
