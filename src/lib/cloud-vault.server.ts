/**
 * Shared AES-256-GCM encrypted server-side Cloud Vault backed by Vercel Blob Private Storage.
 *
 * Uses standard Web `fetch` + `crypto.subtle` with zero Node-only dependencies so it works
 * identically across Vercel Serverless Functions, Cloudflare Workers, and Node SSR runtimes.
 */

const DEFAULT_BLOB_API_URL = "https://vercel.com/api/blob";
const BLOB_API_VERSION = "13";
const VAULT_REQUEST_TIMEOUT_MS = 6500;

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

export function isCloudVaultConfigured(): boolean {
  return resolveBlobVaultAuth() !== null;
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
    "investiq-cloud-vault-fallback-seed"
  );
}

async function deriveVaultAesKey(): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(vaultSecretSeed()),
  );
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
  if (!auth) return false;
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
      console.warn(`[cloud-vault] write failed (${res.status}) for ${cleanPath}: ${errText.slice(0, 140)}`);
      return false;
    }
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
  if (!auth) return { found: false, data: null };
  const url = privateBlobUrl(auth.storeId, pathname, true);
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
      return { found: false, data: null };
    }
    if (!res.ok) {
      console.warn(`[cloud-vault] read failed (${res.status}) for ${pathname}`);
      return { found: false, data: null };
    }
    const raw = (await res.json()) as { enc?: string } | null;
    if (!raw?.enc) {
      return { found: false, data: null };
    }
    const decrypted = await decryptVaultText(raw.enc);
    if (!decrypted) {
      return { found: false, data: null };
    }
    return { found: true, data: JSON.parse(decrypted) as T };
  } catch (err) {
    console.warn(
      `[cloud-vault] read error for ${pathname}:`,
      err instanceof Error ? err.message : String(err),
    );
    return { found: false, data: null };
  }
}

export async function deleteVaultKey(pathname: string): Promise<boolean> {
  const auth = resolveBlobVaultAuth();
  if (!auth) return false;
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
        urls: [privateBlobUrl(auth.storeId, pathname, false)],
      }),
      signal: AbortSignal.timeout(VAULT_REQUEST_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}
