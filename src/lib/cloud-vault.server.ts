/**
 * Shared AES-256-GCM encrypted server-side Cloud Vault backed by Vercel Blob Private Storage.
 *
 * Uses standard Web `fetch` + `crypto.subtle` with zero Node-only dependencies so it works
 * identically across Vercel Serverless Functions, Cloudflare Workers, and Node SSR runtimes.
 *
 * Reliability hardening:
 * - In-isolate read cache (3m hit TTL, 60s miss TTL) invalidated immediately on write/delete.
 * - Single-flight promise coalescing per key so concurrent callers share one HTTP fetch.
 * - 10-minute circuit breaker on HTTP 402/403 (`store_suspended` / quota exceeded) to prevent
 *   log flooding and quota exhaustion under high-frequency polling.
 */

const DEFAULT_BLOB_API_URL = "https://vercel.com/api/blob";
const BLOB_API_VERSION = "13";
const VAULT_REQUEST_TIMEOUT_MS = 5500;
const VAULT_HIT_CACHE_TTL_MS = 180_000;
const VAULT_MISS_CACHE_TTL_MS = 60_000;
const VAULT_SUSPENDED_COOLDOWN_MS = 600_000;
const MAX_MEM_CACHE_ENTRIES = 64;

interface VaultCacheEntry {
  found: boolean;
  data: unknown;
  expiresAt: number;
}

interface CloudVaultRuntimeState {
  suspendedUntil: number;
  lastSuspendedReason: string | null;
  warnedSuspension: boolean;
  cache: Map<string, VaultCacheEntry>;
  inFlight: Map<string, Promise<{ found: boolean; data: unknown }>>;
}

const gVault = globalThis as unknown as {
  __INVESTIQ_CLOUD_VAULT_STATE__?: CloudVaultRuntimeState;
};

function getVaultState(): CloudVaultRuntimeState {
  if (!gVault.__INVESTIQ_CLOUD_VAULT_STATE__) {
    gVault.__INVESTIQ_CLOUD_VAULT_STATE__ = {
      suspendedUntil: 0,
      lastSuspendedReason: null,
      warnedSuspension: false,
      cache: new Map(),
      inFlight: new Map(),
    };
  }
  return gVault.__INVESTIQ_CLOUD_VAULT_STATE__;
}

export function readRuntimeEnv(name: string): string {
  // 1. Cloudflare Workers env injected onto globalThis.__env__
  const cfEnv = (globalThis as unknown as { __env__?: Record<string, unknown> }).__env__;
  if (cfEnv && typeof cfEnv[name] === "string" && (cfEnv[name] as string).trim()) {
    return (cfEnv[name] as string).trim();
  }
  // 2. Direct globalThis binding
  const g = globalThis as unknown as Record<string, unknown>;
  if (typeof g[name] === "string" && (g[name] as string).trim()) {
    return (g[name] as string).trim();
  }
  // 3. Node / Vercel / Vite runtime process.env
  if (typeof process !== "undefined" && process?.env && typeof process.env[name] === "string") {
    return (process.env[name] ?? "").trim();
  }
  return "";
}

export function shouldSkipVaultSideEffects(): boolean {
  if (typeof process === "undefined") return false;
  return (
    Boolean(process.env?.NODE_TEST_CONTEXT) ||
    process.env?.NODE_ENV === "test" ||
    process.env?.VITEST === "true" ||
    (Array.isArray(process.execArgv) && process.execArgv.some((a) => a.includes("--test")))
  );
}

interface BlobVaultAuth {
  token: string;
  storeId: string;
}

function resolveBlobVaultAuth(): BlobVaultAuth | null {
  if (shouldSkipVaultSideEffects()) return null;
  const rwToken = readRuntimeEnv("BLOB_READ_WRITE_TOKEN");
  if (rwToken) {
    const [, , , parsedStoreId = ""] = rwToken.split("_");
    const explicitStoreId = readRuntimeEnv("BLOB_STORE_ID").replace(/^store_/, "");
    const storeId = parsedStoreId || explicitStoreId;
    if (storeId) return { token: rwToken, storeId };
  }
  return null;
}

function isVaultCircuitOpen(): boolean {
  const st = getVaultState();
  return st.suspendedUntil > Date.now();
}

function tripVaultCircuit(reason: string): void {
  const st = getVaultState();
  st.suspendedUntil = Date.now() + VAULT_SUSPENDED_COOLDOWN_MS;
  st.lastSuspendedReason = reason;
  if (!st.warnedSuspension) {
    st.warnedSuspension = true;
    console.warn(`[cloud-vault] pausing Cloud Vault calls for 10m (${reason})`);
  }
}

export function invalidateVaultCache(pathname?: string): void {
  const st = getVaultState();
  if (!pathname) {
    st.cache.clear();
    return;
  }
  const clean = pathname.replace(/^\/+/, "");
  st.cache.delete(clean);
}

export function isCloudVaultConfigured(): boolean {
  return resolveBlobVaultAuth() !== null && !isVaultCircuitOpen();
}

function setCachedEntry(cleanPath: string, found: boolean, data: unknown): void {
  const st = getVaultState();
  if (st.cache.size >= MAX_MEM_CACHE_ENTRIES) {
    const firstKey = st.cache.keys().next().value;
    if (firstKey !== undefined) st.cache.delete(firstKey);
  }
  st.cache.set(cleanPath, {
    found,
    data,
    expiresAt: Date.now() + (found ? VAULT_HIT_CACHE_TTL_MS : VAULT_MISS_CACHE_TTL_MS),
  });
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function vaultSecretSeed(): string {
  return (
    readRuntimeEnv("ADMIN_SESSION_SECRET") ||
    readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY") ||
    readRuntimeEnv("BLOB_READ_WRITE_TOKEN") ||
    "2dfbadd662ef8d856b7a2ba3ca2cd8500c130bb118cd624893cbfb33c0eb3f1a"
  );
}

async function deriveVaultAesKey(): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(vaultSecretSeed()));
  return await crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

async function encryptVaultText(plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveVaultAesKey();
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return `v2:${uint8ToBase64(iv)}:${uint8ToBase64(new Uint8Array(ct))}`;
}

async function decryptVaultText(ciphertext: string): Promise<string | null> {
  const parts = String(ciphertext || "").split(":");
  if (parts.length !== 3 || parts[0] !== "v2") return null;
  try {
    const iv = base64ToUint8(parts[1]);
    const ct = base64ToUint8(parts[2]);
    const key = await deriveVaultAesKey();
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as unknown as Uint8Array<ArrayBuffer> },
      key,
      ct as unknown as Uint8Array<ArrayBuffer>,
    );
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

function privateBlobUrl(storeId: string, pathname: string, bypassCache = false): string {
  const cleanPath = pathname.replace(/^\/+/, "");
  const base = `https://${storeId}.private.blob.vercel-storage.com/${cleanPath}`;
  return bypassCache ? `${base}?cache=0` : base;
}

function blobApiBase(): string {
  return (readRuntimeEnv("VERCEL_BLOB_API_URL") || DEFAULT_BLOB_API_URL).replace(/\/+$/, "");
}

export async function writeVaultJson(pathname: string, payload: unknown): Promise<boolean> {
  const auth = resolveBlobVaultAuth();
  if (!auth || isVaultCircuitOpen()) return false;
  const cleanPath = pathname.replace(/^\/+/, "");
  try {
    const envelope = {
      v: 2,
      enc: await encryptVaultText(JSON.stringify(payload)),
      updatedAt: new Date().toISOString(),
    };
    const res = await fetch(`${blobApiBase()}/?pathname=${encodeURIComponent(cleanPath)}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${auth.token}`,
        "x-api-version": BLOB_API_VERSION,
        "x-vercel-blob-store-id": auth.storeId,
        "x-vercel-blob-access": "private",
        "x-add-random-suffix": "0",
        "x-allow-overwrite": "1",
        "x-content-type": "application/json",
        "x-cache-control-max-age": "0",
        "content-type": "application/json",
      },
      body: JSON.stringify(envelope),
      signal: AbortSignal.timeout(VAULT_REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      if (res.status === 402 || (res.status === 403 && /suspend|quota|limit/i.test(errText))) {
        tripVaultCircuit(`HTTP ${res.status} (${cleanPath}): ${errText.slice(0, 90)}`);
        return false;
      }
      console.warn(
        `[cloud-vault] write failed (${res.status}) for ${cleanPath}: ${errText.slice(0, 140)}`,
      );
      return false;
    }
    const st = getVaultState();
    st.suspendedUntil = 0;
    st.warnedSuspension = false;
    setCachedEntry(cleanPath, true, payload);
    return true;
  } catch (err) {
    console.warn(
      `[cloud-vault] write error for ${cleanPath}:`,
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}

export async function readVaultJson<T>(
  pathname: string,
): Promise<{ found: boolean; data: T | null }> {
  const auth = resolveBlobVaultAuth();
  if (!auth || isVaultCircuitOpen()) return { found: false, data: null };

  const cleanPath = pathname.replace(/^\/+/, "");
  const st = getVaultState();
  const cached = st.cache.get(cleanPath);
  if (cached && cached.expiresAt > Date.now()) {
    return { found: cached.found, data: (cached.data as T | null) ?? null };
  }

  const existingFlight = st.inFlight.get(cleanPath);
  if (existingFlight) {
    const r = await existingFlight;
    return { found: r.found, data: (r.data as T | null) ?? null };
  }

  const task = (async (): Promise<{ found: boolean; data: unknown }> => {
    const url = privateBlobUrl(auth.storeId, cleanPath, true);
    try {
      const res = await fetch(url, {
        method: "GET",
        headers: {
          authorization: `Bearer ${auth.token}`,
          "cache-control": "no-store, no-cache",
        },
        signal: AbortSignal.timeout(VAULT_REQUEST_TIMEOUT_MS),
      });
      if (res.status === 404) {
        setCachedEntry(cleanPath, false, null);
        return { found: false, data: null };
      }
      if (!res.ok) {
        if (res.status === 402 || res.status === 403) {
          tripVaultCircuit(`read HTTP ${res.status} (${cleanPath})`);
          setCachedEntry(cleanPath, false, null);
          return { found: false, data: null };
        }
        console.warn(`[cloud-vault] read failed (${res.status}) for ${cleanPath}`);
        return { found: false, data: null };
      }
      const raw = (await res.json()) as { enc?: string } | null;
      if (!raw?.enc) {
        setCachedEntry(cleanPath, false, null);
        return { found: false, data: null };
      }
      const decrypted = await decryptVaultText(raw.enc);
      if (!decrypted) {
        return { found: false, data: null };
      }
      const parsed = JSON.parse(decrypted) as T;
      st.suspendedUntil = 0;
      st.warnedSuspension = false;
      setCachedEntry(cleanPath, true, parsed);
      return { found: true, data: parsed };
    } catch (err) {
      console.warn(
        `[cloud-vault] read error for ${cleanPath}:`,
        err instanceof Error ? err.message : String(err),
      );
      return { found: false, data: null };
    } finally {
      st.inFlight.delete(cleanPath);
    }
  })();

  st.inFlight.set(cleanPath, task);
  const res = await task;
  return { found: res.found, data: (res.data as T | null) ?? null };
}

export async function deleteVaultKey(pathname: string): Promise<boolean> {
  const cleanPath = pathname.replace(/^\/+/, "");
  invalidateVaultCache(cleanPath);
  const auth = resolveBlobVaultAuth();
  if (!auth || isVaultCircuitOpen()) return false;
  try {
    const res = await fetch(`${blobApiBase()}/delete`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${auth.token}`,
        "x-api-version": BLOB_API_VERSION,
        "x-vercel-blob-store-id": auth.storeId,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        urls: [privateBlobUrl(auth.storeId, cleanPath, false)],
      }),
      signal: AbortSignal.timeout(VAULT_REQUEST_TIMEOUT_MS),
    });
    if (res.status === 402 || res.status === 403) {
      tripVaultCircuit(`delete HTTP ${res.status} (${cleanPath})`);
    }
    return res.ok;
  } catch {
    return false;
  }
}
