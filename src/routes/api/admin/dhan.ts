import { defineApiRoute } from "../../../lib/api-route.ts";
import { adminJson, requireAdmin, requireAdminMutation } from "@/lib/admin-session.server";
import {
  getDhanCredentials,
  ensureDhanCredentialsLoaded,
  resolveDhanClientId,
  setDhanRuntimeCredentials,
  clearDhanAuthFailure,
  setDhanAuthFailureSilent,
  testDhanConnection,
  sanitizeDhanToken,
  writeDhanEnvFile,
  type DhanCredentials,
} from "@/lib/dhan.server";
import { getDhanTokenStatus } from "@/lib/dhan-instrument-master.server";
import {
  clearDhanCredentialsInDb,
  saveDhanCredentialsToDb,
} from "@/lib/dhan-credentials-db.server";
import { readEnv } from "@/lib/api-auth.server";

export const Route = defineApiRoute("/api/admin/dhan")({
  server: {
    handlers: {
      /** GET: returns current Dhan configuration and connection status (plaintext token never returned). */
      GET: async ({ request }) => {
        const denied = await requireAdmin(request);
        if (denied) return denied;

        await ensureDhanCredentialsLoaded();
        const creds = getDhanCredentials();
        const tokenStatus = getDhanTokenStatus();
        const configuredClientId = creds?.clientId || readEnv("DHAN_CLIENT_ID") || "";
        const hasToken = Boolean(creds?.accessToken && creds.accessToken.trim().length > 0);
        const mask = (id: string) => (id.length > 4 ? `${id.slice(0, 3)}****${id.slice(-3)}` : id);
        const isHealthy = hasToken && tokenStatus.statusCode === "CONNECTED";

        return adminJson({
          ok: true,
          configured: hasToken,
          verified: isHealthy,
          clientId: configuredClientId,
          maskedClientId: configuredClientId ? mask(configuredClientId) : "Not Set",
          hasToken,
          tokenStatus,
          feedSource: isHealthy
            ? "DhanHQ Live Direct Feed v2"
            : hasToken
              ? `DhanHQ Token Issue (${tokenStatus.statusCode})`
              : "DhanHQ Offline (API Key Not Set)",
        });
      },

      /** POST: updates runtime + persisted Supabase credentials and validates connection with DhanHQ. */
      POST: async ({ request }) => {
        const denied = await requireAdminMutation(request);
        if (denied) return denied;

        let body: { clientId?: string; accessToken?: string; action?: "test" | "save" } = {};
        try {
          body = await request.json();
        } catch {
          return adminJson({ ok: false, error: "Invalid JSON body." }, 400);
        }

        const accessToken = sanitizeDhanToken(
          typeof body.accessToken === "string" ? body.accessToken : "",
        );
        if (!accessToken) {
          return adminJson({ ok: false, error: "Dhan Access Token cannot be empty." }, 400);
        }

        const rawCid = typeof body.clientId === "string" ? body.clientId.trim() : "";
        const clientId = resolveDhanClientId(rawCid, accessToken);

        const creds: DhanCredentials = { clientId, accessToken };

        // Test BOTH Trading auth (/v2/fundlimit) AND Live Data API (/v2/marketfeed/ltp)
        const testStart = Date.now();
        const test = await testDhanConnection(creds);
        const latencyMs = Date.now() - testStart;
        const effectiveCreds: DhanCredentials = {
          clientId: test.effectiveClientId || creds.clientId,
          accessToken: creds.accessToken,
        };

        if (body.action === "test") {
          return adminJson({
            ok: test.ok,
            status: test.status || (test.ok ? 200 : 401),
            tradingOk: test.tradingOk ?? false,
            dataApiOk: test.dataApiOk ?? false,
            planRestricted: Boolean(test.planRestricted),
            statusCode: test.statusCode,
            effectiveClientId: effectiveCreds.clientId,
            message:
              test.message ||
              (test.ok ? "Connected to DhanHQ successfully" : "Authentication failed"),
            latencyMs: test.ok ? latencyMs : null,
          });
        }

        if (!test.ok) {
          return adminJson(
            {
              ok: false,
              verified: false,
              tradingOk: test.tradingOk ?? false,
              dataApiOk: test.dataApiOk ?? false,
              statusCode: test.statusCode || "AUTH_REJECTED",
              error: `DhanHQ Verification Failed (${test.status || 401}): ${test.message}`,
              message: test.message,
              feedSource: "DhanHQ Offline",
              latencyMs: null,
            },
            400,
          );
        }

        setDhanRuntimeCredentials(effectiveCreds);
        if (test.planRestricted) {
          setDhanAuthFailureSilent(
            test.message || "This API requires a Data APIs Plan. Current plan: Free Plan",
          );
        } else {
          clearDhanAuthFailure();
        }
        if (typeof process !== "undefined" && process.env) {
          process.env.DHAN_CLIENT_ID = effectiveCreds.clientId;
          process.env.DHAN_ACCESS_TOKEN = effectiveCreds.accessToken;
        }

        const [dbSave] = await Promise.all([
          saveDhanCredentialsToDb(effectiveCreds),
          writeDhanEnvFile(effectiveCreds),
        ]);
        const tokenStatus = getDhanTokenStatus();

        return adminJson({
          ok: true,
          verified: Boolean(test.dataApiOk),
          tradingOk: test.tradingOk ?? true,
          dataApiOk: Boolean(test.dataApiOk),
          planRestricted: Boolean(test.planRestricted),
          statusCode: tokenStatus.statusCode,
          clientId: effectiveCreds.clientId,
          savedToDb: dbSave.ok,
          dbNote: dbSave.ok ? undefined : dbSave.reason,
          tokenStatus,
          message: test.planRestricted
            ? `Trading token saved & active${dbSave.ok ? " (DB synced)" : ""}, but DhanHQ reports Free Plan — subscribe to Data APIs Plan on web.dhan.co for live NSE quotes & charts.`
            : `DhanHQ account & Live Data API connected (${latencyMs}ms)${dbSave.ok ? " and synced across all F&O feeds" : ""}!`,
          feedSource: test.dataApiOk
            ? "DhanHQ Live Direct Feed v2"
            : "DhanHQ Free Plan (Data APIs Required)",
          latencyMs,
        });
      },

      /** DELETE: clears active Dhan credentials from memory, DB & local .env. */
      DELETE: async ({ request }) => {
        const denied = await requireAdminMutation(request);
        if (denied) return denied;

        clearDhanAuthFailure();
        setDhanRuntimeCredentials(null);
        if (typeof process !== "undefined" && process.env) {
          process.env.DHAN_ACCESS_TOKEN = "";
        }
        await Promise.all([clearDhanCredentialsInDb(), writeDhanEnvFile(null)]);

        return adminJson({
          ok: true,
          tokenStatus: getDhanTokenStatus(),
          message: "DhanHQ Access Token cleared. F&O feeds marked Not Connected.",
          feedSource: "DhanHQ Offline (API Key Not Set)",
        });
      },
    },
  },
});
