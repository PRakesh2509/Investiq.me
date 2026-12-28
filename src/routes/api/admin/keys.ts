import { defineApiRoute } from "../../../lib/api-route.ts";
import {
  KEY_PREFIX,
  MIN_MANAGED_KEY_LENGTH,
  deleteStoredKey,
  getEnvKeys,
  isPersistentKeyStoreConfigured,
  readStoredKeys,
  sha256Hex,
  writeStoredKey,
  type KeyScope,
} from "@/lib/api-auth.server";
import { adminJson, requireAdmin, requireAdminMutation } from "@/lib/admin-session.server";

const SCOPES: KeyScope[] = ["nse", "global", "premarket"];
const STORAGE_UNAVAILABLE =
  "API key storage is not configured on the server (set BLOB_READ_WRITE_TOKEN or SUPABASE_SERVICE_ROLE_KEY).";

function parseScope(value: unknown): KeyScope | null {
  return value === "nse" || value === "global" || value === "premarket" ? value : null;
}

export const Route = defineApiRoute("/api/admin/keys")({
  server: {
    handlers: {
      /** GET: metadata only. Plaintext keys are never stored or returned. */
      GET: async ({ request }) => {
        const denied = await requireAdmin(request);
        if (denied) return denied;

        const rows = await readStoredKeys(SCOPES);
        const view = (scope: KeyScope) => {
          const row = rows.find((r) => r.scope === scope);
          const envConfigured = getEnvKeys(scope).length > 0;
          const backend = row?.storageBackend === "cloud_vault" ? "cloud_vault" : "database";
          return {
            configured: Boolean(row) || envConfigured,
            createdAt: row?.createdAt ?? null,
            lastUsedAt: row?.lastUsedAt ?? null,
            source: row
              ? envConfigured
                ? `${backend}+env`
                : backend
              : envConfigured
                ? "env"
                : null,
          };
        };
        return adminJson({
          nse: view("nse"),
          global: view("global"),
          premarket: view("premarket"),
          storageConfigured: isPersistentKeyStoreConfigured(),
        });
      },

      /** POST { scope, key }: store sha256(key), replacing the previous key (rotation). */
      POST: async ({ request }) => {
        const denied = await requireAdminMutation(request);
        if (denied) return denied;

        let body: { scope?: unknown; key?: unknown } = {};
        try {
          body = await request.json();
        } catch {
          return adminJson({ ok: false, error: "Invalid JSON body." }, 400);
        }
        const scope = parseScope(body?.scope);
        if (!scope) {
          return adminJson(
            { ok: false, error: "scope must be 'nse', 'global', or 'premarket'." },
            400,
          );
        }

        const key = typeof body?.key === "string" ? body.key.trim() : "";
        if (!key.startsWith(KEY_PREFIX[scope])) {
          return adminJson(
            { ok: false, error: `Key must start with '${KEY_PREFIX[scope]}'.` },
            400,
          );
        }
        if (key.length < MIN_MANAGED_KEY_LENGTH || key.length > 256 || /\s/.test(key)) {
          return adminJson(
            {
              ok: false,
              error: `Key must be at least ${MIN_MANAGED_KEY_LENGTH} characters with no whitespace.`,
            },
            400,
          );
        }

        if (!isPersistentKeyStoreConfigured()) {
          return adminJson({ ok: false, error: STORAGE_UNAVAILABLE }, 503);
        }

        const createdAt = new Date().toISOString();
        const saved = await writeStoredKey(scope, await sha256Hex(key), createdAt);
        if (!saved) {
          console.warn("[admin/keys] persistent key write failed for scope:", scope);
          return adminJson({ ok: false, error: STORAGE_UNAVAILABLE }, 503);
        }
        return adminJson({ ok: true, createdAt });
      },

      /** DELETE ?scope=nse|global|premarket: revoke the stored key. */
      DELETE: async ({ request }) => {
        const denied = await requireAdminMutation(request);
        if (denied) return denied;

        const scope = parseScope(new URL(request.url).searchParams.get("scope"));
        if (!scope) {
          return adminJson(
            { ok: false, error: "scope must be 'nse', 'global', or 'premarket'." },
            400,
          );
        }

        if (!isPersistentKeyStoreConfigured()) {
          return adminJson({ ok: false, error: STORAGE_UNAVAILABLE }, 503);
        }

        const deleted = await deleteStoredKey(scope);
        if (!deleted) {
          console.warn("[admin/keys] persistent key delete failed for scope:", scope);
          return adminJson({ ok: false, error: STORAGE_UNAVAILABLE }, 503);
        }
        return adminJson({
          ok: true,
          note:
            getEnvKeys(scope).length > 0
              ? "Stored key revoked. A key from the environment variable remains active until removed from server config."
              : undefined,
        });
      },
    },
  },
});
