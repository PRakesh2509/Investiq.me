/**
 * Backend-only Groww Market Data API credential & daily session store (Dedicated for ETFs).
 *
 * Runs concurrently alongside Upstox so both API keys stay active at the same time every day.
 * Supports pasting a direct daily Groww Access Token (primary flow) or API Key + API Secret,
 * persists encrypted across Supabase `broker_credentials` (`provider='groww'`), Cloud Vault,
 * encrypted HttpOnly session cookie (`iq_groww_vault`), local `.data`, and environment vars.
 *
 * Strictly enforces `assertAllowedGrowwEndpoint` on every call; personal account,
 * Demat holdings, orders, funds, profile, and portfolio endpoints are blocked.
 */

import { tryGetServiceClient } from "../integrations/supabase/client.server.ts";
import { readEnv } from "./api-auth.server.ts";
import { readVaultJson, writeVaultJson } from "./cloud-vault.server.ts";
import { assertAllowedGrowwEndpoint } from "./groww-allowlist.ts";
import { getRpcRequest } from "./rpc-context.server.ts";
import type { BrokerAuthStatusCode } from "./workstation-config.ts";

const GROWW_VAULT_KEY = "vault/groww-credentials.json";
export const GROWW_VAULT_COOKIE_NAME = "iq_groww_vault";
const DEFAULT_GROWW_COOKIE_SEED =
  "94cf80e2c3b1a7426f419e607b1548a20d52ec7607b9a24c7a951c482d2f0e3a";
const CONNECTED_CACHE_TTL_MS = 300_000;
const DISCONNECTED_CACHE_TTL_MS = 60_000;

export type GrowwAuthStatus =
  | "DISCONNECTED"
  | "CONFIGURED_PENDING_TOKEN"
  | "APPROVAL_REQUIRED"
  | "CONNECTED"
  | "EXPIRED"
  | "SUBSCRIPTION_REQUIRED"
  | "AUTH_ERROR";

export type GrowwPersistedSource =
  | "database"
  | "cloud_vault"
  | "encrypted_session_vault"
  | "local_store"
  | "env"
  | "runtime"
  | "none";

export interface GrowwJwtClaims {
  isJwt: boolean;
  expIso: string | null;
  role: string | null;
  roles: string[];
  isAuthTotpApiKey: boolean;
}

export interface GrowwCredentialRecord {
  apiKey: string;
  apiSecret: string;
  totpSecret: string;
  accessToken: string;
  updatedAt: string;
  validatedAt: string | null;
  tokenExpiry: string | null;
  lastMarketDataAt: string | null;
  lastTickSymbol?: string | null;
  lastError: string | null;
  lastErrorAt?: string | null;
  persistedSource?: GrowwPersistedSource;
  authStatus: GrowwAuthStatus;
  subscriptionStatus: "UNKNOWN" | "ACTIVE" | "SUBSCRIPTION_REQUIRED";
}

export interface UnifiedGrowwStatus {
  provider: "groww";
  configured: boolean;
  connected: boolean;
  isExpired: boolean;
  authMode:
    | "DAILY_ACCESS_TOKEN"
    | "API_KEY_SECRET_DAILY_APPROVAL"
    | "API_KEY_TOTP"
    | "UNCONFIGURED";
  authStatus: GrowwAuthStatus;
  statusCode: BrokerAuthStatusCode;
  marketDataSubscriptionStatus: "UNKNOWN" | "ACTIVE" | "SUBSCRIPTION_REQUIRED";
  marketDataSubscriptionActive: boolean;
  tokenPresent: boolean;
  tokenValidated: boolean;
  tokenRoles: string[];
  isAuthTotpApiKey: boolean;
  maskedApiKey: string | null;
  maskedToken: string | null;
  validatedAt: string | null;
  savedAt: string | null;
  lastRefreshed: string | null;
  lastSuccessfulConnection: string | null;
  lastSuccessfulMarketDataTimestamp: string | null;
  lastMarketDataAt: string | null;
  lastTickSymbol: string | null;
  tokenExpiry: string | null;
  validUntil: string | null;
  hoursRemaining: number;
  minutesRemaining: number;
  expiringSoon: boolean;
  lastError: string | null;
  lastErrorAt: string | null;
  authError: string | null;
  persistedSource: GrowwPersistedSource;
  feedSource: string;
  personalDataAccess: "BLOCKED_BY_ALLOWLIST";
}

interface InternalGrowwStore {
  loadedAt: number;
  hasPersistedState: boolean;
  lastAutoMintAttemptAt?: number;
  autoMintPromise?: Promise<void> | null;
  disconnected: boolean;
  record: GrowwCredentialRecord;
}

interface LoadedGrowwSnapshot {
  disconnected: boolean;
  record: GrowwCredentialRecord;
  updatedAtMs: number;
}

const gStore = globalThis as unknown as {
  __GROWW_CRED_STORE__?: InternalGrowwStore;
  __GROWW_REQ_CACHE__?: WeakMap<Request, LoadedGrowwSnapshot>;
};

function getReqCache(): WeakMap<Request, LoadedGrowwSnapshot> {
  if (!gStore.__GROWW_REQ_CACHE__) {
    gStore.__GROWW_REQ_CACHE__ = new WeakMap();
  }
  return gStore.__GROWW_REQ_CACHE__;
}

function getActiveRequestSnapshot(): LoadedGrowwSnapshot | null {
  try {
    const req = getRpcRequest();
    if (!req) return null;
    return getReqCache().get(req) ?? null;
  } catch {
    return null;
  }
}

function setActiveRequestSnapshot(snap: LoadedGrowwSnapshot): void {
  try {
    const req = getRpcRequest();
    if (!req) return;
    getReqCache().set(req, snap);
  } catch {
    /* outside request scope */
  }
}

function emptyRecord(): GrowwCredentialRecord {
  return {
    apiKey: "",
    apiSecret: "",
    totpSecret: "",
    accessToken: "",
    updatedAt: new Date(0).toISOString(),
    validatedAt: null,
    tokenExpiry: null,
    lastMarketDataAt: null,
    lastError: null,
    authStatus: "DISCONNECTED",
    subscriptionStatus: "UNKNOWN",
  };
}

function getMemStore(): InternalGrowwStore {
  if (!gStore.__GROWW_CRED_STORE__) {
    gStore.__GROWW_CRED_STORE__ = {
      loadedAt: 0,
      hasPersistedState: false,
      disconnected: false,
      record: emptyRecord(),
    };
  }
  return gStore.__GROWW_CRED_STORE__;
}

export function maskGrowwSecret(raw: string): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (s.length <= 8) return `${s.slice(0, 2)}***${s.slice(-2)}`;
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

/** Groww daily access tokens expire every morning at 06:00 AM IST (00:30 UTC). */
export function nextGrowwDailyExpiryIso(nowMs: number = Date.now()): string {
  const istOffsetMs = 5.5 * 3600 * 1000;
  const istDate = new Date(nowMs + istOffsetMs);
  const y = istDate.getUTCFullYear();
  const m = istDate.getUTCMonth();
  const d = istDate.getUTCDate();
  const h = istDate.getUTCHours();
  const targetDay = h < 6 ? d : d + 1;
  return new Date(Date.UTC(y, m, targetDay, 0, 30, 0, 0)).toISOString();
}

/**
 * Safely decodes non-secret metadata claims (`exp`, `role`, `roles`) from a Groww JWT
 * so the Admin UI can detect pasted API keys (`role: auth-totp`) vs Access Tokens cleanly.
 */
export function inspectGrowwJwtClaims(token: string): GrowwJwtClaims {
  const empty: GrowwJwtClaims = {
    isJwt: false,
    expIso: null,
    role: null,
    roles: [],
    isAuthTotpApiKey: false,
  };
  const parts = (token || "").trim().split(".");
  if (parts.length !== 3) return empty;
  try {
    const b64 = parts[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json = JSON.parse(atob(padded)) as {
      exp?: unknown;
      sub?: unknown;
      role?: unknown;
      roles?: unknown;
    };
    let expIso: string | null = null;
    if (typeof json.exp === "number" && Number.isFinite(json.exp) && json.exp > 0) {
      const expMs = json.exp > 1e12 ? json.exp : json.exp * 1000;
      expIso = new Date(expMs).toISOString();
    }

    let subObj: Record<string, unknown> = {};
    if (typeof json.sub === "string" && json.sub.trim().startsWith("{")) {
      try {
        subObj = JSON.parse(json.sub) as Record<string, unknown>;
      } catch {
        subObj = {};
      }
    } else if (json.sub && typeof json.sub === "object") {
      subObj = json.sub as Record<string, unknown>;
    }

    const roleRaw =
      typeof subObj.role === "string"
        ? subObj.role
        : typeof json.role === "string"
          ? json.role
          : null;
    const rawRoles = Array.isArray(subObj.roles)
      ? subObj.roles
      : Array.isArray(json.roles)
        ? json.roles
        : [];
    const roles = rawRoles.filter((r): r is string => typeof r === "string" && r.length > 0);
    if (roleRaw && roleRaw !== "auth-totp" && !roles.includes(roleRaw)) {
      roles.push(roleRaw);
    }

    return {
      isJwt: true,
      expIso,
      role: roleRaw,
      roles,
      isAuthTotpApiKey: roleRaw === "auth-totp",
    };
  } catch {
    return empty;
  }
}

export function extractGrowwJwtExpiryIso(token: string): string | null {
  return inspectGrowwJwtClaims(token).expIso;
}

function isNodeRuntime(): boolean {
  return typeof process !== "undefined" && Boolean(process.versions?.node);
}

function shouldSkipLocalSideEffects(): boolean {
  return typeof process !== "undefined" && Boolean(process.env["NODE_TEST_CONTEXT"]);
}

async function readLocalNodeStore(): Promise<
  (Partial<GrowwCredentialRecord> & { disconnected?: boolean }) | null
> {
  if (!isNodeRuntime() || shouldSkipLocalSideEffects()) return null;
  try {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const file = path.join(process.cwd(), ".data", "groww-credentials.json");
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8")) as Partial<GrowwCredentialRecord> & {
      disconnected?: boolean;
    };
  } catch {
    return null;
  }
}

async function writeLocalNodeStore(
  rec: GrowwCredentialRecord,
  disconnected: boolean,
): Promise<boolean> {
  if (!isNodeRuntime() || shouldSkipLocalSideEffects()) return false;
  try {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const file = path.join(process.cwd(), ".data", "groww-credentials.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...rec, disconnected }, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

function encryptionSecretSeed(): string {
  return (
    readEnv("ADMIN_SESSION_SECRET") ||
    readEnv("SUPABASE_SERVICE_ROLE_KEY") ||
    readEnv("BLOB_READ_WRITE_TOKEN") ||
    DEFAULT_GROWW_COOKIE_SEED
  );
}

function alternateSecretSeeds(): string[] {
  return Array.from(
    new Set(
      [
        encryptionSecretSeed(),
        DEFAULT_GROWW_COOKIE_SEED,
        readEnv("ADMIN_SESSION_SECRET"),
        readEnv("SUPABASE_SERVICE_ROLE_KEY"),
        readEnv("BLOB_READ_WRITE_TOKEN"),
        "investiq-groww-store-fallback-seed",
      ].filter((s): s is string => Boolean(s && s.length > 0)),
    ),
  );
}

async function deriveAesKey(secretSeed: string): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(secretSeed.padEnd(32, "0").slice(0, 32));
  return await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(str: string): Uint8Array | null {
  try {
    if (/^[A-Za-z0-9_-]+$/.test(str)) {
      const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
      const bin = atob(padded);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function encryptGrowwPayload(plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(encryptionSecretSeed());
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return `v1:${toBase64Url(iv)}:${toBase64Url(new Uint8Array(ct))}`;
}

export async function decryptGrowwPayload(ciphertext: string): Promise<string | null> {
  const parts = String(ciphertext || "").split(":");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  const iv = fromBase64Url(parts[1]!);
  const ct = fromBase64Url(parts[2]!);
  if (!iv || !ct) return null;
  for (const seed of alternateSecretSeeds()) {
    try {
      const key = await deriveAesKey(seed);
      const pt = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: iv as unknown as BufferSource },
        key,
        ct as unknown as BufferSource,
      );
      return new TextDecoder().decode(pt);
    } catch {
      /* try next key seed */
    }
  }
  return null;
}

function readCookieValue(cookieHeader: string, name: string): string {
  if (!cookieHeader) return "";
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return "";
}

interface CompactGrowwCookieDoc {
  k?: string;
  s?: string;
  t?: string;
  te?: string | null;
  va?: string | null;
  ua?: string;
  lm?: string | null;
  as?: GrowwAuthStatus;
  ss?: GrowwCredentialRecord["subscriptionStatus"];
  le?: string | null;
  d?: boolean;
}

export async function buildGrowwVaultCookieHeader(options?: {
  request?: Request;
  secure?: boolean;
}): Promise<string | null> {
  const activeSnap = getActiveRequestSnapshot();
  const store = getMemStore();
  const rec = activeSnap ? activeSnap.record : store.record;
  const disconnected = activeSnap ? activeSnap.disconnected : store.disconnected;

  const isHttps =
    options?.secure ??
    (() => {
      try {
        if (!options?.request) return true;
        const u = new URL(options.request.url);
        const xfProto = options.request.headers.get("x-forwarded-proto");
        return u.protocol === "https:" || xfProto === "https";
      } catch {
        return true;
      }
    })();

  // Always persist explicit disconnect or updated user credential state into the encrypted cookie
  // so stale Vercel `env` vars never resurrect or overwrite user actions on serverless cold starts.
  const hasUserData = disconnected || Boolean(rec.accessToken || rec.apiKey || rec.lastError);
  if (!hasUserData) {
    return [
      `${GROWW_VAULT_COOKIE_NAME}=`,
      "Path=/",
      "Max-Age=0",
      "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
      "HttpOnly",
      "SameSite=Lax",
      ...(isHttps ? ["Secure"] : []),
    ].join("; ");
  }

  const ua =
    rec.updatedAt && rec.updatedAt !== new Date(0).toISOString()
      ? rec.updatedAt
      : new Date().toISOString();

  let doc: CompactGrowwCookieDoc = disconnected
    ? { d: true, ua }
    : {
        k: rec.apiKey,
        s: rec.apiSecret,
        t: rec.accessToken,
        te: rec.tokenExpiry,
        va: rec.validatedAt,
        ua,
        lm: rec.lastMarketDataAt,
        as: rec.authStatus,
        ss: rec.subscriptionStatus,
        le: rec.lastError ? rec.lastError.slice(0, 180) : null,
        d: false,
      };

  let encoded = await encryptGrowwPayload(JSON.stringify(doc));
  // Keep cookie cleanly under the 4096-byte browser ceiling if both long JWTs were supplied
  if (encoded.length > 3600 && !disconnected) {
    doc = {
      ...doc,
      k: maskGrowwSecret(rec.apiKey) ?? "",
      s: "",
      le: doc.le?.slice(0, 100) ?? null,
    };
    encoded = await encryptGrowwPayload(JSON.stringify(doc));
  }

  const nowMs = Date.now();
  const expMs = rec.tokenExpiry ? Date.parse(rec.tokenExpiry) : NaN;
  const remainingSec = Number.isFinite(expMs) ? Math.max(0, Math.floor((expMs - nowMs) / 1000)) : 0;
  const maxAgeSec = rec.accessToken ? Math.max(remainingSec, 12 * 3600) : 30 * 86400;

  return [
    `${GROWW_VAULT_COOKIE_NAME}=${encoded}`,
    "Path=/",
    `Max-Age=${Math.min(maxAgeSec, 30 * 86400)}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(isHttps ? ["Secure"] : []),
  ].join("; ");
}

async function readGrowwCookieSnapshot(request?: Request): Promise<LoadedGrowwSnapshot | null> {
  const req =
    request ??
    (() => {
      try {
        return getRpcRequest();
      } catch {
        return undefined;
      }
    })();
  if (!req) return null;
  const raw = readCookieValue(req.headers.get("cookie") || "", GROWW_VAULT_COOKIE_NAME);
  if (!raw) return null;
  const plain = await decryptGrowwPayload(raw);
  if (!plain) return null;
  try {
    const doc = JSON.parse(plain) as CompactGrowwCookieDoc;
    if (doc.d) {
      return {
        disconnected: true,
        record: emptyRecord(),
        updatedAtMs: Date.parse(doc.ua || "") || Date.now(),
      };
    }
    const updatedAt = doc.ua || new Date().toISOString();
    const rec: GrowwCredentialRecord = {
      ...emptyRecord(),
      apiKey: doc.k || "",
      apiSecret: doc.s || "",
      accessToken: doc.t || "",
      tokenExpiry: doc.te ?? null,
      validatedAt: doc.va ?? null,
      updatedAt,
      lastMarketDataAt: doc.lm ?? null,
      lastError: doc.le ?? null,
      authStatus: doc.as ?? (doc.t ? "CONNECTED" : "CONFIGURED_PENDING_TOKEN"),
      subscriptionStatus: doc.ss ?? "UNKNOWN",
      persistedSource: "encrypted_session_vault",
    };
    return {
      disconnected: false,
      record: rec,
      updatedAtMs: Date.parse(updatedAt) || Date.now(),
    };
  } catch {
    return null;
  }
}

async function readSupabaseGrowwSnapshot(): Promise<LoadedGrowwSnapshot | null> {
  try {
    const sb = tryGetServiceClient();
    if (!sb) return null;
    const { data } = await sb
      .from("broker_credentials")
      .select("client_id,access_token_enc,status,updated_at")
      .eq("provider", "groww")
      .maybeSingle();
    if (!data) return null;
    const updatedAtMs = data.updated_at ? Date.parse(data.updated_at) : 0;
    if (data.status === "disconnected") {
      return { disconnected: true, record: emptyRecord(), updatedAtMs };
    }
    const rawJson = data.access_token_enc ? await decryptGrowwPayload(data.access_token_enc) : null;
    if (!rawJson) return null;
    const parsed = JSON.parse(rawJson) as Partial<GrowwCredentialRecord>;
    return {
      disconnected: false,
      record: {
        ...emptyRecord(),
        ...parsed,
        persistedSource: "database",
        updatedAt: data.updated_at || parsed.updatedAt || new Date().toISOString(),
      },
      updatedAtMs: Date.parse(data.updated_at || parsed.updatedAt || "") || updatedAtMs,
    };
  } catch {
    return null;
  }
}

async function readCloudVaultGrowwSnapshot(): Promise<LoadedGrowwSnapshot | null> {
  try {
    const vault = await readVaultJson<{
      disconnected?: boolean;
      enc?: string;
      updatedAt?: string;
    }>(GROWW_VAULT_KEY);
    if (!vault.found || !vault.data) return null;
    const updatedAtMs = vault.data.updatedAt ? Date.parse(vault.data.updatedAt) : 0;
    if (vault.data.disconnected) {
      return { disconnected: true, record: emptyRecord(), updatedAtMs };
    }
    const rawJson = vault.data.enc ? await decryptGrowwPayload(vault.data.enc) : null;
    if (!rawJson) return null;
    const parsed = JSON.parse(rawJson) as Partial<GrowwCredentialRecord>;
    return {
      disconnected: false,
      record: {
        ...emptyRecord(),
        ...parsed,
        persistedSource: "cloud_vault",
        updatedAt: parsed.updatedAt || vault.data.updatedAt || new Date().toISOString(),
      },
      updatedAtMs: Date.parse(parsed.updatedAt || vault.data.updatedAt || "") || updatedAtMs,
    };
  } catch {
    return null;
  }
}

function hydrateFromEnv(store: InternalGrowwStore): void {
  const apiKey = readEnv("GROWW_API_KEY")?.trim() || "";
  const apiSecret = readEnv("GROWW_API_SECRET")?.trim() || "";
  const totpSecret = readEnv("GROWW_TOTP_SECRET")?.trim() || "";
  const accessToken = readEnv("GROWW_ACCESS_TOKEN")?.trim() || "";
  if (!apiKey && !accessToken) return;

  const rec = store.record;
  if (!rec.apiKey && apiKey) rec.apiKey = apiKey;
  if (!rec.apiSecret && apiSecret) rec.apiSecret = apiSecret;
  if (!rec.totpSecret && totpSecret) rec.totpSecret = totpSecret;
  if (!rec.accessToken && accessToken) {
    rec.accessToken = accessToken;
    rec.tokenExpiry = extractGrowwJwtExpiryIso(accessToken) ?? nextGrowwDailyExpiryIso();
    rec.persistedSource = rec.persistedSource ?? "env";
    if (rec.authStatus === "DISCONNECTED") {
      rec.authStatus = "CONNECTED";
    }
  } else if (apiKey && !rec.accessToken && rec.authStatus === "DISCONNECTED") {
    rec.authStatus = "CONFIGURED_PENDING_TOKEN";
    rec.persistedSource = rec.persistedSource ?? "env";
  }
}

function sanitizeGrowwMessage(msg: string, rec: GrowwCredentialRecord): string {
  let out = String(msg || "Groww API error").slice(0, 300);
  for (const s of [rec.apiKey, rec.apiSecret, rec.totpSecret, rec.accessToken]) {
    if (s && s.length > 6) out = out.split(s).join("[REDACTED]");
  }
  return out;
}

export async function ensureGrowwCredentialsLoaded(
  force = false,
  request?: Request,
): Promise<UnifiedGrowwStatus> {
  const store = getMemStore();
  const activeValid = Boolean(store.record.accessToken && store.record.authStatus === "CONNECTED");
  const ttl = activeValid ? CONNECTED_CACHE_TTL_MS : DISCONNECTED_CACHE_TTL_MS;
  const age = Date.now() - store.loadedAt;
  const cookieSnap = await readGrowwCookieSnapshot(request);

  if (cookieSnap) {
    const storeUpdatedMs = Date.parse(store.record.updatedAt || "0") || 0;
    if (force || !store.hasPersistedState || cookieSnap.updatedAtMs >= storeUpdatedMs) {
      setActiveRequestSnapshot(cookieSnap);
      store.hasPersistedState = true;
      store.disconnected = cookieSnap.disconnected;
      store.record = cookieSnap.record;
      store.loadedAt = Date.now();
    }
    return getUnifiedGrowwStatus();
  }

  if (!force && store.loadedAt > 0 && age < ttl) {
    return getUnifiedGrowwStatus();
  }

  const [dbSnap, vaultSnap] = await Promise.all([
    readSupabaseGrowwSnapshot(),
    readCloudVaultGrowwSnapshot(),
  ]);
  store.loadedAt = Date.now();

  const candidates = [dbSnap, vaultSnap].filter((s): s is LoadedGrowwSnapshot => s !== null);
  candidates.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const best = candidates[0] ?? null;

  if (best) {
    setActiveRequestSnapshot(best);
    store.hasPersistedState = true;
    store.disconnected = best.disconnected;
    store.record = best.record;
    return getUnifiedGrowwStatus();
  }

  const localRec = await readLocalNodeStore();
  if (localRec) {
    store.hasPersistedState = true;
    if (localRec.disconnected) {
      store.disconnected = true;
      store.record = emptyRecord();
      return getUnifiedGrowwStatus();
    }
    store.disconnected = false;
    store.record = {
      ...emptyRecord(),
      ...localRec,
      persistedSource: "local_store",
    };
    return getUnifiedGrowwStatus();
  }

  if (!store.disconnected && !store.hasPersistedState) {
    hydrateFromEnv(store);
  }
  await maybeAutoMintDailyToken(store);
  return getUnifiedGrowwStatus();
}

async function computeSha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function base32ToBytes(base32: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = base32.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

async function generateTotpCode(totpSecret: string): Promise<string> {
  const secretBytes = base32ToBytes(totpSecret);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    msg[i] = c & 0xff;
    c = Math.floor(c / 256);
  }
  const key = await crypto.subtle.importKey(
    "raw",
    secretBytes as unknown as BufferSource,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const offset = sig[sig.length - 1]! & 0x0f;
  const bin =
    ((sig[offset]! & 0x7f) << 24) |
    ((sig[offset + 1]! & 0xff) << 16) |
    ((sig[offset + 2]! & 0xff) << 8) |
    (sig[offset + 3]! & 0xff);
  return String(bin % 1_000_000).padStart(6, "0");
}

/**
 * Builds clean official Groww REST v1 headers (omitting `Content-Type` on `GET` requests).
 */
export function buildGrowwRestHeaders(
  bearer: string,
  includeJsonContentType = false,
): Record<string, string> {
  const headers: Record<string, string> = {
    "x-request-id": crypto.randomUUID(),
    Authorization: `Bearer ${bearer}`,
    Accept: "application/json",
    "X-API-VERSION": "1.0",
  };
  if (includeJsonContentType) {
    headers["Content-Type"] = "application/json";
  }
  return headers;
}

async function maybeAutoMintDailyToken(store: InternalGrowwStore): Promise<void> {
  if (store.disconnected || shouldSkipLocalSideEffects()) return;
  const r = store.record;
  if (!r.apiKey || (!r.apiSecret && !r.totpSecret)) return;
  // Do not repeatedly auto-mint if we already hit a subscription/auth rejection this session
  if (r.authStatus === "SUBSCRIPTION_REQUIRED" || r.authStatus === "AUTH_ERROR") return;
  const expMs = r.tokenExpiry ? Date.parse(r.tokenExpiry) : NaN;
  const expired = Boolean(r.accessToken && Number.isFinite(expMs) && Date.now() >= expMs);
  if (r.accessToken && !expired) return;

  const now = Date.now();
  if (store.lastAutoMintAttemptAt && now - store.lastAutoMintAttemptAt < 60_000) return;

  if (!store.autoMintPromise) {
    store.lastAutoMintAttemptAt = now;
    store.autoMintPromise = generateAndValidateGrowwToken({
      apiKey: r.apiKey,
      apiSecret: r.apiSecret,
      totpSecret: r.totpSecret,
      persistToStore: false,
    })
      .then(() => {})
      .catch(() => {})
      .finally(() => {
        store.autoMintPromise = null;
      });
  }
  await store.autoMintPromise;
}

function resolveEffectiveState(): { disconnected: boolean; record: GrowwCredentialRecord } {
  const activeSnap = getActiveRequestSnapshot();
  if (activeSnap) return { disconnected: activeSnap.disconnected, record: activeSnap.record };
  const store = getMemStore();
  if (!store.disconnected && !store.hasPersistedState) hydrateFromEnv(store);
  return { disconnected: store.disconnected, record: store.record };
}

export function getGrowwCredentialsInternal(): GrowwCredentialRecord | null {
  const eff = resolveEffectiveState();
  if (eff.disconnected) return null;
  const r = eff.record;
  if (!r.accessToken && !(r.apiKey && (r.apiSecret || r.totpSecret))) return null;
  return r;
}

export function getUnifiedGrowwStatus(): UnifiedGrowwStatus {
  const eff = resolveEffectiveState();
  const rec = eff.record;
  const now = Date.now();
  const expMs = rec.tokenExpiry ? Date.parse(rec.tokenExpiry) : NaN;
  const expired = Boolean(rec.accessToken && Number.isFinite(expMs) && now >= expMs);
  const minutesRemaining =
    rec.accessToken && Number.isFinite(expMs) ? Math.max(0, Math.floor((expMs - now) / 60_000)) : 0;

  let authMode: UnifiedGrowwStatus["authMode"] = "UNCONFIGURED";
  if (rec.accessToken && !rec.apiKey) authMode = "DAILY_ACCESS_TOKEN";
  else if (rec.apiKey && rec.totpSecret) authMode = "API_KEY_TOTP";
  else if (rec.apiKey && rec.apiSecret) authMode = "API_KEY_SECRET_DAILY_APPROVAL";
  else if (rec.accessToken) authMode = "DAILY_ACCESS_TOKEN";

  const configured = !eff.disconnected && authMode !== "UNCONFIGURED";
  const authStatus: GrowwAuthStatus = eff.disconnected
    ? "DISCONNECTED"
    : expired
      ? "EXPIRED"
      : rec.authStatus;
  const connected =
    !eff.disconnected && Boolean(rec.accessToken) && !expired && authStatus === "CONNECTED";
  const isExpired = expired || authStatus === "EXPIRED";

  const statusCode: BrokerAuthStatusCode = !configured
    ? "NOT_CONNECTED"
    : isExpired
      ? "TOKEN_EXPIRED"
      : authStatus === "APPROVAL_REQUIRED"
        ? "APPROVAL_REQUIRED"
        : authStatus === "SUBSCRIPTION_REQUIRED"
          ? "SUBSCRIPTION_INACTIVE"
          : authStatus === "AUTH_ERROR"
            ? "AUTH_REJECTED"
            : connected
              ? "CONNECTED"
              : "UNVALIDATED";

  const savedAt =
    rec.updatedAt && rec.updatedAt !== new Date(0).toISOString() ? rec.updatedAt : null;
  const jwtClaims = rec.accessToken
    ? inspectGrowwJwtClaims(rec.accessToken)
    : inspectGrowwJwtClaims("");

  return {
    provider: "groww",
    configured,
    connected,
    isExpired,
    authMode,
    authStatus,
    statusCode,
    marketDataSubscriptionStatus: rec.subscriptionStatus,
    marketDataSubscriptionActive: rec.subscriptionStatus === "ACTIVE",
    tokenPresent: Boolean(rec.accessToken),
    tokenValidated: Boolean(rec.validatedAt && connected),
    tokenRoles: jwtClaims.roles,
    isAuthTotpApiKey: jwtClaims.isAuthTotpApiKey,
    maskedApiKey: maskGrowwSecret(rec.apiKey),
    maskedToken: maskGrowwSecret(rec.accessToken),
    validatedAt: rec.validatedAt,
    savedAt,
    lastRefreshed: rec.validatedAt ?? savedAt,
    lastSuccessfulConnection: rec.validatedAt,
    lastSuccessfulMarketDataTimestamp: rec.lastMarketDataAt,
    lastMarketDataAt: rec.lastMarketDataAt,
    lastTickSymbol: rec.lastTickSymbol ?? null,
    tokenExpiry: rec.tokenExpiry,
    validUntil: rec.tokenExpiry,
    hoursRemaining: +(minutesRemaining / 60).toFixed(1),
    minutesRemaining,
    expiringSoon: Boolean(rec.accessToken && !expired && minutesRemaining <= 30),
    lastError: rec.lastError,
    lastErrorAt: rec.lastErrorAt ?? null,
    authError: rec.lastError,
    persistedSource: rec.persistedSource ?? (configured ? "runtime" : "none"),
    feedSource: connected
      ? "Groww ETF Market Data API (Live)"
      : "Groww ETF Market Data API (Disconnected)",
    personalDataAccess: "BLOCKED_BY_ALLOWLIST",
  };
}

export function recordGrowwMarketDataSuccess(symbolOrIso?: string): void {
  const store = getMemStore();
  const isIso = Boolean(symbolOrIso && /^\d{4}-\d{2}-\d{2}T/.test(symbolOrIso));
  store.record.lastMarketDataAt = isIso && symbolOrIso ? symbolOrIso : new Date().toISOString();
  if (!isIso && symbolOrIso) store.record.lastTickSymbol = symbolOrIso;
  store.record.subscriptionStatus = "ACTIVE";
  if (
    store.record.authStatus === "CONFIGURED_PENDING_TOKEN" ||
    store.record.authStatus === "DISCONNECTED"
  ) {
    store.record.authStatus = "CONNECTED";
  }
}

export function recordGrowwFailure(message: string, httpStatus?: number): void {
  const store = getMemStore();
  const clean = sanitizeGrowwMessage(message, store.record);
  store.record.lastError = clean;
  store.record.lastErrorAt = new Date().toISOString();
  const hadActiveToken = Boolean(store.record.accessToken);
  if (/approval/i.test(clean)) {
    store.record.authStatus = "APPROVAL_REQUIRED";
  } else if (httpStatus === 403 || /subscription|plan|forbidden/i.test(clean)) {
    store.record.authStatus = "SUBSCRIPTION_REQUIRED";
    store.record.subscriptionStatus = "SUBSCRIPTION_REQUIRED";
  } else if (hadActiveToken && (httpStatus === 401 || /expired|invalid token/i.test(clean))) {
    store.record.authStatus = "EXPIRED";
  } else {
    store.record.authStatus = "AUTH_ERROR";
  }
}

/**
 * Probes read-only Groww Market Data quote endpoint (`NIFTYBEES`) to verify token health.
 * Never probes personal portfolio, orders, or user profile endpoints.
 */
export async function probeGrowwMarketDataToken(
  token: string,
): Promise<{ ok: boolean; status: number; message: string }> {
  const probeUrl = assertAllowedGrowwEndpoint(
    "https://api.groww.in/v1/live-data/quote?exchange=NSE&segment=CASH&trading_symbol=NIFTYBEES",
  );
  try {
    const probeRes = await fetch(probeUrl, {
      headers: buildGrowwRestHeaders(token, false),
      signal: AbortSignal.timeout(6000),
    });
    const probeBody = (await probeRes.json().catch(() => ({}))) as {
      status?: string;
      error?: { displayMessage?: string; message?: string };
    };
    if (probeRes.ok && probeBody.status !== "FAILURE") {
      return { ok: true, status: probeRes.status, message: "OK" };
    }
    const msg =
      probeBody.error?.displayMessage ||
      probeBody.error?.message ||
      `Groww Market Data verification failed (HTTP ${probeRes.status})`;
    return { ok: false, status: probeRes.status, message: msg };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      message: err instanceof Error ? `Groww network error: ${err.message}` : "Groww network error",
    };
  }
}

/**
 * Confirms an auth failure with a direct ETF quote probe so a single isolated endpoint glitch
 * does not wrongly drop a healthy concurrent Groww token.
 */
export async function confirmAndHandleGrowwAuthFailure(
  status: number,
  message: string,
  tokenUsed: string,
): Promise<boolean> {
  const probe = await probeGrowwMarketDataToken(tokenUsed);
  if (probe.ok) {
    recordGrowwMarketDataSuccess("NIFTYBEES");
    return false;
  }
  recordGrowwFailure(message || probe.message, probe.status || status);
  return true;
}

/**
 * Saves & validates a direct Groww Access Token (primary user flow) OR exchanges API Key + Secret.
 */
export async function generateAndValidateGrowwToken(input: {
  apiKey?: string;
  apiSecret?: string;
  totpSecret?: string;
  accessToken?: string;
  persistToStore?: boolean;
}): Promise<{ ok: boolean; message: string; status: UnifiedGrowwStatus }> {
  const store = getMemStore();
  const prev = store.record;
  const apiKey = (input.apiKey ?? prev.apiKey ?? "").trim();
  const apiSecret = (input.apiSecret ?? prev.apiSecret ?? "").trim();
  const totpSecret = (input.totpSecret ?? prev.totpSecret ?? "").trim();
  let accessToken = (input.accessToken ?? "").trim();

  if (!accessToken) {
    if (!apiKey || (!totpSecret && !apiSecret)) {
      const msg = "Paste your Groww Access Token (or provide both Groww API Key and API Secret).";
      recordGrowwFailure(msg);
      return { ok: false, message: msg, status: getUnifiedGrowwStatus() };
    }

    const tokenUrl = assertAllowedGrowwEndpoint("https://api.groww.in/v1/token/api/access");
    const tsSec = Math.floor(Date.now() / 1000);
    const bodyPayload = totpSecret
      ? { key_type: "totp", totp: await generateTotpCode(totpSecret) }
      : {
          key_type: "approval",
          checksum: await computeSha256Hex(`${apiSecret}${tsSec}`),
          timestamp: tsSec,
        };

    try {
      const res = await fetch(tokenUrl, {
        method: "POST",
        headers: buildGrowwRestHeaders(apiKey, true),
        body: JSON.stringify(bodyPayload),
        signal: AbortSignal.timeout(6000),
      });
      const json = (await res.json().catch(() => ({}))) as {
        token?: string;
        expiry?: string;
        payload?: { token?: string };
        error?: { displayMessage?: string; message?: string };
      };
      const mintedToken = String(json.token ?? json.payload?.token ?? "").trim();
      if (!res.ok || !mintedToken) {
        const rawErr =
          json.error?.displayMessage ||
          json.error?.message ||
          `Groww token exchange returned HTTP ${res.status}`;
        if (input.persistToStore !== false) {
          const nowIso = new Date().toISOString();
          store.hasPersistedState = true;
          store.disconnected = false;
          store.record = {
            apiKey,
            apiSecret,
            totpSecret,
            accessToken: "",
            updatedAt: nowIso,
            validatedAt: null,
            tokenExpiry: null,
            lastMarketDataAt: null,
            lastTickSymbol: null,
            lastError: sanitizeGrowwMessage(rawErr, { ...prev, apiKey, apiSecret, totpSecret }),
            lastErrorAt: nowIso,
            persistedSource: "runtime",
            authStatus: /approval/i.test(rawErr) ? "APPROVAL_REQUIRED" : "AUTH_ERROR",
            subscriptionStatus: "UNKNOWN",
          };
          setActiveRequestSnapshot({
            disconnected: false,
            record: store.record,
            updatedAtMs: Date.now(),
          });
          await persistGrowwRecord(store.record, "active");
        } else {
          recordGrowwFailure(rawErr, res.status);
        }
        return {
          ok: false,
          message: getUnifiedGrowwStatus().lastError || rawErr,
          status: getUnifiedGrowwStatus(),
        };
      }
      accessToken = mintedToken;
    } catch (netErr) {
      const msg =
        netErr instanceof Error
          ? `Groww auth request failed: ${netErr.message}`
          : "Groww auth network error";
      recordGrowwFailure(msg);
      return { ok: false, message: msg, status: getUnifiedGrowwStatus() };
    }
  }

  const jwtInfo = inspectGrowwJwtClaims(accessToken);
  if (jwtInfo.isAuthTotpApiKey) {
    const mismatchMsg =
      "You entered your Groww API Key (role: auth-totp) into the Access Token box. Open 'Or use API Key + Secret' below to exchange it, or paste a daily Groww Access Token instead.";
    const nowIso = new Date().toISOString();
    if (input.persistToStore !== false) {
      store.hasPersistedState = true;
      store.disconnected = false;
      store.record = {
        apiKey,
        apiSecret,
        totpSecret,
        accessToken: "",
        updatedAt: nowIso,
        validatedAt: null,
        tokenExpiry: null,
        lastMarketDataAt: null,
        lastTickSymbol: null,
        lastError: mismatchMsg,
        lastErrorAt: nowIso,
        persistedSource: "runtime",
        authStatus: "AUTH_ERROR",
        subscriptionStatus: "UNKNOWN",
      };
      setActiveRequestSnapshot({
        disconnected: false,
        record: store.record,
        updatedAtMs: Date.now(),
      });
      await persistGrowwRecord(store.record, "active");
    } else {
      recordGrowwFailure(mismatchMsg, 401);
    }
    return { ok: false, message: mismatchMsg, status: getUnifiedGrowwStatus() };
  }

  const probe = await probeGrowwMarketDataToken(accessToken);
  if (!probe.ok) {
    const rolesNote = jwtInfo.roles.length > 0 ? ` [token roles: ${jwtInfo.roles.join(", ")}]` : "";
    const detail =
      probe.status === 403
        ? `Groww Free Tier / Subscription limit (HTTP 403)${rolesNote}: ${probe.message}. Groww Free Tier (Rs 0/mo) excludes /v1/live-data/* and /v1/historical/* (Market Data API subscription required on Groww Web -> Trading APIs).`
        : probe.status === 401
          ? `Groww rejected Access Token (HTTP 401): ${probe.message}. Paste today's fresh daily Groww Access Token (expires 06:00 AM IST).`
          : probe.message;

    const nowIso = new Date().toISOString();
    const failAuthStatus: GrowwAuthStatus =
      probe.status === 403
        ? "SUBSCRIPTION_REQUIRED"
        : probe.status === 401
          ? "EXPIRED"
          : "AUTH_ERROR";
    const failSubStatus: GrowwCredentialRecord["subscriptionStatus"] =
      probe.status === 403 ? "SUBSCRIPTION_REQUIRED" : "UNKNOWN";

    if (input.persistToStore !== false) {
      store.hasPersistedState = true;
      store.disconnected = false;
      store.record = {
        apiKey,
        apiSecret,
        totpSecret,
        accessToken,
        updatedAt: nowIso,
        validatedAt: null,
        tokenExpiry: jwtInfo.expIso ?? nextGrowwDailyExpiryIso(),
        lastMarketDataAt: null,
        lastTickSymbol: null,
        lastError: sanitizeGrowwMessage(detail, {
          ...prev,
          apiKey,
          apiSecret,
          totpSecret,
          accessToken,
        }),
        lastErrorAt: nowIso,
        persistedSource: "runtime",
        authStatus: failAuthStatus,
        subscriptionStatus: failSubStatus,
      };
      setActiveRequestSnapshot({
        disconnected: false,
        record: store.record,
        updatedAtMs: Date.now(),
      });
      await persistGrowwRecord(store.record, "active");
    } else {
      recordGrowwFailure(detail, probe.status);
    }

    return {
      ok: false,
      message: getUnifiedGrowwStatus().lastError || detail,
      status: getUnifiedGrowwStatus(),
    };
  }

  const nowIso = new Date().toISOString();
  store.hasPersistedState = true;
  store.disconnected = false;
  store.record = {
    apiKey,
    apiSecret,
    totpSecret,
    accessToken,
    updatedAt: nowIso,
    validatedAt: nowIso,
    tokenExpiry: jwtInfo.expIso ?? nextGrowwDailyExpiryIso(),
    lastMarketDataAt: nowIso,
    lastTickSymbol: "NIFTYBEES",
    lastError: null,
    lastErrorAt: null,
    persistedSource: "runtime",
    authStatus: "CONNECTED",
    subscriptionStatus: "ACTIVE",
  };

  setActiveRequestSnapshot({
    disconnected: false,
    record: store.record,
    updatedAtMs: Date.now(),
  });

  if (input.persistToStore !== false) {
    const persisted = await persistGrowwRecord(store.record, "active");
    return {
      ok: true,
      message: persisted
        ? "Groww ETF Access Token verified & saved cleanly alongside Upstox."
        : "Groww ETF Access Token verified (active via encrypted session cookie vault).",
      status: getUnifiedGrowwStatus(),
    };
  }

  return {
    ok: true,
    message: "Groww ETF Access Token verified via live ETF market-data probe.",
    status: getUnifiedGrowwStatus(),
  };
}

export async function disconnectGrowwAccount(): Promise<UnifiedGrowwStatus> {
  const store = getMemStore();
  store.hasPersistedState = true;
  store.disconnected = true;
  store.record = {
    ...emptyRecord(),
    updatedAt: new Date().toISOString(),
  };
  setActiveRequestSnapshot({
    disconnected: true,
    record: store.record,
    updatedAtMs: Date.now(),
  });
  await persistGrowwRecord(store.record, "disconnected");
  return getUnifiedGrowwStatus();
}

async function persistGrowwRecord(
  rec: GrowwCredentialRecord,
  status: "active" | "disconnected",
): Promise<boolean> {
  const disconnected = status === "disconnected";
  await writeLocalNodeStore(rec, disconnected);
  let dbSaved = false;
  let vaultSaved = false;
  const enc = !disconnected ? await encryptGrowwPayload(JSON.stringify(rec)) : "";

  try {
    const sb = tryGetServiceClient();
    if (sb) {
      const { error } = await sb.from("broker_credentials").upsert(
        {
          provider: "groww",
          client_id: rec.apiKey ? `key:${maskGrowwSecret(rec.apiKey)}` : "groww-etf",
          access_token_enc: enc,
          status,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "provider" },
      );
      if (!error) {
        dbSaved = true;
        if (!disconnected) rec.persistedSource = "database";
      }
    }
  } catch {
    /* non-fatal */
  }

  try {
    const saved = await writeVaultJson(GROWW_VAULT_KEY, {
      disconnected,
      enc,
      updatedAt: rec.updatedAt || new Date().toISOString(),
    });
    if (saved) {
      vaultSaved = true;
      if (!disconnected && !dbSaved) rec.persistedSource = "cloud_vault";
    }
  } catch {
    /* non-fatal */
  }

  return dbSaved || vaultSaved;
}
