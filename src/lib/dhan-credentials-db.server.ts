import { getServiceClient, readEnv } from "./api-auth.server.ts";

export interface StoredDhanCreds {
  clientId: string;
  accessToken: string;
}

export type DbDhanLoadResult =
  | { state: "active"; creds: StoredDhanCreds }
  | { state: "disconnected" }
  | { state: "unavailable" };

const TABLE = "broker_credentials";
const PROVIDER = "dhan";
const ENC_PREFIX = "v1:";

function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function resolveEncryptionSecret(): string {
  return (
    readEnv("ADMIN_SESSION_SECRET") ||
    readEnv("SUPABASE_SERVICE_ROLE_KEY") ||
    readEnv("DHAN_ENCRYPTION_SECRET")
  );
}

export async function encryptCredential(
  plaintext: string,
  explicitSecret?: string,
): Promise<string> {
  const secret = (explicitSecret ?? resolveEncryptionSecret()).trim();
  if (!secret) {
    throw new Error(
      "Encryption secret missing (configure ADMIN_SESSION_SECRET or SUPABASE_SERVICE_ROLE_KEY).",
    );
  }
  const key = await deriveAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded));
  const combined = new Uint8Array(iv.length + cipher.length);
  combined.set(iv, 0);
  combined.set(cipher, iv.length);
  return `${ENC_PREFIX}${toB64(combined)}`;
}

export async function decryptCredential(
  encoded: string,
  explicitSecret?: string,
): Promise<string | null> {
  if (!encoded || !encoded.startsWith(ENC_PREFIX)) return null;
  const secret = (explicitSecret ?? resolveEncryptionSecret()).trim();
  if (!secret) return null;
  try {
    const combined = fromB64(encoded.slice(ENC_PREFIX.length));
    if (combined.length <= 12) return null;
    const iv = new Uint8Array(combined.subarray(0, 12));
    const cipher = new Uint8Array(combined.subarray(12));
    const key = await deriveAesKey(secret);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as unknown as BufferSource },
      key,
      cipher as unknown as BufferSource,
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

let cachedDbState: { result: DbDhanLoadResult; loadedAt: number } | null = null;
const DB_CACHE_TTL_MS = 10_000;

export function invalidateDbCredentialCache() {
  cachedDbState = null;
}

export async function saveDhanCredentialsToDb(
  creds: StoredDhanCreds,
): Promise<{ ok: boolean; reason?: string }> {
  invalidateDbCredentialCache();
  const client = await getServiceClient();
  if (!client) {
    return { ok: false, reason: "SUPABASE_SERVICE_ROLE_KEY not configured on server." };
  }
  try {
    const enc = await encryptCredential(creds.accessToken);
    const { error } = await client.from(TABLE).upsert(
      {
        provider: PROVIDER,
        client_id: creds.clientId,
        access_token_enc: enc,
        status: "active",
        updated_at: new Date().toISOString(),
      },
      { onConflict: "provider" },
    );
    if (error) {
      const msg = error.message || "DB write failed";
      const friendly =
        error.code === "PGRST205" || /broker_credentials/i.test(msg)
          ? "Supabase table public.broker_credentials does not exist yet — run supabase/migrations/20261202120000_broker_credentials.sql in Supabase SQL Editor."
          : msg;
      return { ok: false, reason: friendly };
    }
    cachedDbState = {
      result: { state: "active", creds: { ...creds } },
      loadedAt: Date.now(),
    };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "DB write failed" };
  }
}

export async function clearDhanCredentialsInDb(): Promise<{ ok: boolean; reason?: string }> {
  invalidateDbCredentialCache();
  const client = await getServiceClient();
  if (!client) {
    cachedDbState = { result: { state: "disconnected" }, loadedAt: Date.now() };
    return { ok: false, reason: "SUPABASE_SERVICE_ROLE_KEY not configured on server." };
  }
  try {
    const { error } = await client.from(TABLE).upsert(
      {
        provider: PROVIDER,
        client_id: "",
        access_token_enc: "",
        status: "disconnected",
        updated_at: new Date().toISOString(),
      },
      { onConflict: "provider" },
    );
    if (error) {
      const msg = error.message || "DB write failed";
      const friendly =
        error.code === "PGRST205" || /broker_credentials/i.test(msg)
          ? "Supabase table public.broker_credentials does not exist yet — run supabase/migrations/20261202120000_broker_credentials.sql in Supabase SQL Editor."
          : msg;
      return { ok: false, reason: friendly };
    }
    cachedDbState = { result: { state: "disconnected" }, loadedAt: Date.now() };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "DB clear failed" };
  }
}

export async function loadDhanCredentialsFromDb(force = false): Promise<DbDhanLoadResult> {
  if (!force && cachedDbState && Date.now() - cachedDbState.loadedAt < DB_CACHE_TTL_MS) {
    return cachedDbState.result;
  }
  const client = await getServiceClient();
  if (!client) {
    return { state: "unavailable" };
  }
  try {
    const { data, error } = await client
      .from(TABLE)
      .select("client_id,access_token_enc,status")
      .eq("provider", PROVIDER)
      .maybeSingle();

    if (error || !data) {
      return { state: "unavailable" };
    }
    const row = data as { client_id?: string; access_token_enc?: string; status?: string };
    if (row.status === "disconnected") {
      const res: DbDhanLoadResult = { state: "disconnected" };
      cachedDbState = { result: res, loadedAt: Date.now() };
      return res;
    }
    const decrypted = row.access_token_enc ? await decryptCredential(row.access_token_enc) : null;
    if (row.client_id && decrypted) {
      const res: DbDhanLoadResult = {
        state: "active",
        creds: { clientId: row.client_id.trim(), accessToken: decrypted.trim() },
      };
      cachedDbState = { result: res, loadedAt: Date.now() };
      return res;
    }
    return { state: "unavailable" };
  } catch {
    return { state: "unavailable" };
  }
}
