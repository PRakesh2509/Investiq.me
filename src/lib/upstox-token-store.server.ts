/**
 * Backend-only Upstox Market Data API credential & token store.
 *
 * Credentials (`UPSTOX_ACCESS_TOKEN` / `UPSTOX_ANALYTICS_TOKEN`, `UPSTOX_API_KEY` /
 * `UPSTOX_CLIENT_ID`, `UPSTOX_API_SECRET` / `UPSTOX_CLIENT_SECRET`) are stored
 * exclusively on the backend (encrypted AES-256-GCM in Supabase `broker_credentials`
 * under `provider='upstox'` or backend env / Node JSON store) and NEVER exposed to
 * React UI, localStorage, logs, or API responses.
 *
 * Verification strictly queries Upstox Market Data endpoints (`/v2/market-quote/ltp`,
 * `/v2/option/contract`) and NEVER calls `/v2/user/profile` or personal endpoints.
 */

import { tryGetServiceClient } from "../integrations/supabase/client.server.ts";
import { readEnv } from "./api-auth.server.ts";
import { readVaultJson, writeVaultJson } from "./cloud-vault.server.ts";
import { getRpcRequest } from "./rpc-context.server.ts";
import { assertAllowedUpstoxEndpoint } from "./upstox-allowlist.ts";
import type { BrokerAuthStatusCode } from "./workstation-config.ts";

const UPSTOX_VAULT_KEY = "vault/upstox-credentials.json";
export const UPSTOX_VAULT_COOKIE_NAME = "iq_upstox_vault";
const DEFAULT_UPSTOX_COOKIE_SEED =
  "2dfbadd662ef8d856b7a2ba3ca2cd8500c130bb118cd624893cbfb33c0eb3f1a";
const CONNECTED_CACHE_TTL_MS = 300_000;
const DISCONNECTED_CACHE_TTL_MS = 60_000;

export type UpstoxAuthStatus =
  | "DISCONNECTED"
  | "OAUTH_REQUIRED"
  | "CONNECTED"
  | "EXPIRED"
  | "AUTH_ERROR";

export type UpstoxAuthMode =
  | "ANALYTICS_TOKEN_1Y"
  | "DAILY_ACCESS_TOKEN"
  | "OAUTH_APP_KEY_SECRET"
  | "UNCONFIGURED";

export type UpstoxPersistedSource =
  | "database"
  | "cloud_vault"
  | "encrypted_session_vault"
  | "local_store"
  | "env"
  | "runtime"
  | "none";

export interface UpstoxCredentialRecord {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  tokenKind: "ANALYTICS_1Y" | "DAILY_OAUTH" | "UNKNOWN";
  updatedAt: string;
  validatedAt: string | null;
  tokenExpiry: string | null;
  lastMarketDataAt: string | null;
  lastTickSymbol?: string | null;
  lastError: string | null;
  lastErrorAt?: string | null;
  persistedSource?: UpstoxPersistedSource;
  authStatus: UpstoxAuthStatus;
  subscriptionStatus: "UNKNOWN" | "ACTIVE" | "AUTH_REQUIRED";
}

export interface UnifiedUpstoxStatus {
  provider: "upstox";
  configured: boolean;
  connected: boolean;
  isExpired: boolean;
  authMode: UpstoxAuthMode;
  authStatus: UpstoxAuthStatus;
  statusCode: BrokerAuthStatusCode;
  marketDataSubscriptionStatus: "UNKNOWN" | "ACTIVE" | "AUTH_REQUIRED";
  marketDataSubscriptionActive: boolean;
  tokenPresent: boolean;
  tokenValidated: boolean;
  tokenKind: UpstoxCredentialRecord["tokenKind"];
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
  persistedSource: UpstoxPersistedSource;
  feedSource: string;
  personalDataAccess: "BLOCKED_BY_ALLOWLIST";
}

interface InternalUpstoxStore {
  loadedAt: number;
  lastVerifyAttemptAt?: number;
  verifyPromise?: Promise<void> | null;
  disconnected: boolean;
  record: UpstoxCredentialRecord;
}

const gStore = globalThis as unknown as {
  __UPSTOX_CRED_STORE__?: InternalUpstoxStore;
  __UPSTOX_REQ_CACHE__?: WeakMap<Request, LoadedUpstoxSnapshot>;
};

function getReqCache(): WeakMap<Request, LoadedUpstoxSnapshot> {
  if (!gStore.__UPSTOX_REQ_CACHE__) {
    gStore.__UPSTOX_REQ_CACHE__ = new WeakMap();
  }
  return gStore.__UPSTOX_REQ_CACHE__;
}

function getActiveRequestSnapshot(): LoadedUpstoxSnapshot | null {
  try {
    const req = getRpcRequest();
    if (!req) return null;
    return getReqCache().get(req) ?? null;
  } catch {
    return null;
  }
}

function setActiveRequestSnapshot(snap: LoadedUpstoxSnapshot): void {
  try {
    const req = getRpcRequest();
    if (!req) return;
    getReqCache().set(req, snap);
  } catch {
    /* ignore */
  }
}

function emptyRecord(): UpstoxCredentialRecord {
  return {
    apiKey: "",
    apiSecret: "",
    accessToken: "",
    tokenKind: "UNKNOWN",
    updatedAt: new Date(0).toISOString(),
    validatedAt: null,
    tokenExpiry: null,
    lastMarketDataAt: null,
    lastError: null,
    authStatus: "DISCONNECTED",
    subscriptionStatus: "UNKNOWN",
  };
}

function getMemStore(): InternalUpstoxStore {
  if (!gStore.__UPSTOX_CRED_STORE__) {
    gStore.__UPSTOX_CRED_STORE__ = {
      loadedAt: 0,
      disconnected: false,
      record: emptyRecord(),
    };
  }
  return gStore.__UPSTOX_CRED_STORE__;
}

export function maskUpstoxSecret(raw: string): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (s.length <= 8) return `${s.slice(0, 2)}***${s.slice(-2)}`;
  return `${s.slice(0, 6)}...${s.slice(-4)}`;
}

/**
 * Standard Upstox OAuth access tokens expire daily at 03:30 AM IST.
 */
export function nextUpstoxDailyExpiryIso(nowMs: number = Date.now()): string {
  const istOffsetMs = 5.5 * 3600 * 1000;
  const istDate = new Date(nowMs + istOffsetMs);
  const y = istDate.getUTCFullYear();
  const m = istDate.getUTCMonth();
  const d = istDate.getUTCDate();
  const totalMinutes = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
  // Before 03:30 IST expires today 03:30 IST; otherwise next day 03:30 IST.
  const targetDay = totalMinutes < 3 * 60 + 30 ? d : d + 1;
  // 03:30 IST == UTC previous day 22:00 (Date.UTC handles day/month rollover cleanly).
  const utcMs = Date.UTC(y, m, targetDay, 3, 30, 0, 0) - istOffsetMs;
  return new Date(utcMs).toISOString();
}

export function extractUpstoxJwtClaims(token: string): {
  expiryIso: string | null;
  tokenKind: UpstoxCredentialRecord["tokenKind"];
} {
  const parts = (token || "").trim().split(".");
  if (parts.length !== 3) return { expiryIso: null, tokenKind: "UNKNOWN" };
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json = JSON.parse(atob(padded)) as {
      exp?: unknown;
      iat?: unknown;
      is_extended?: unknown;
    };
    const rawExp =
      typeof json.exp === "number" && Number.isFinite(json.exp) && json.exp > 0 ? json.exp : null;
    const rawIat =
      typeof json.iat === "number" && Number.isFinite(json.iat) && json.iat > 0 ? json.iat : null;
    const expMs = rawExp ? (rawExp > 1e12 ? rawExp : rawExp * 1000) : null;
    const iatMs = rawIat ? (rawIat > 1e12 ? rawIat : rawIat * 1000) : null;
    const expiryIso = expMs ? new Date(expMs).toISOString() : null;
    const lifetimeHours = expMs && iatMs ? (expMs - iatMs) / 3_600_000 : 0;
    const remainingHours = expMs ? (expMs - Date.now()) / 3_600_000 : 0;
    const isLongLived = Boolean(json.is_extended) || lifetimeHours > 48 || remainingHours > 48;
    return {
      expiryIso,
      tokenKind: isLongLived ? "ANALYTICS_1Y" : expMs ? "DAILY_OAUTH" : "UNKNOWN",
    };
  } catch {
    return { expiryIso: null, tokenKind: "UNKNOWN" };
  }
}

/**
 * Resolves the effective expiry timestamp after a live market-data probe succeeds.
 * Ensures a validated token remains valid across market hours (09:00 AM - 04:00 PM IST)
 * and through at least the official 03:30 AM IST reset (or 1-year Analytics expiry).
 */
export function resolveVerifiedTokenExpiryIso(
  jwt: { expiryIso: string | null; tokenKind: UpstoxCredentialRecord["tokenKind"] },
  nowMs: number = Date.now(),
): string {
  const dailyFloorMs = Date.parse(nextUpstoxDailyExpiryIso(nowMs));
  const jwtExpMs = jwt.expiryIso ? Date.parse(jwt.expiryIso) : NaN;
  const hasFutureJwt = Number.isFinite(jwtExpMs) && jwtExpMs > nowMs + 60_000;
  if (jwt.tokenKind === "ANALYTICS_1Y" && hasFutureJwt) {
    return new Date(jwtExpMs).toISOString();
  }
  const effectiveMs = hasFutureJwt ? Math.max(jwtExpMs, dailyFloorMs) : dailyFloorMs;
  return new Date(effectiveMs).toISOString();
}

function isNodeRuntime(): boolean {
  return typeof process !== "undefined" && Boolean(process.versions?.node);
}

function shouldSkipLocalSideEffects(): boolean {
  return (
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.env.NODE_ENV === "test" ||
    process.execArgv.some((a) => a.includes("--test"))
  );
}

async function readLocalNodeStore(): Promise<Partial<UpstoxCredentialRecord> | null> {
  if (!isNodeRuntime() || shouldSkipLocalSideEffects()) return null;
  try {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const file = path.join(process.cwd(), ".data", "upstox-credentials.json");
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8")) as Partial<UpstoxCredentialRecord>;
  } catch {
    return null;
  }
}

async function writeLocalNodeStore(
  rec: UpstoxCredentialRecord,
  disconnected: boolean,
): Promise<boolean> {
  if (!isNodeRuntime() || shouldSkipLocalSideEffects()) return false;
  try {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const file = path.join(process.cwd(), ".data", "upstox-credentials.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...rec, disconnected }, null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    /* ignore write failures on read-only serverless FS */
    return false;
  }
}

async function deriveAesKey(secretSeed: string): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(secretSeed.padEnd(32, "0").slice(0, 32));
  return await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function encryptionSecretSeed(): string {
  return (
    readEnv("ADMIN_SESSION_SECRET") ||
    readEnv("SUPABASE_SERVICE_ROLE_KEY") ||
    readEnv("BLOB_READ_WRITE_TOKEN") ||
    DEFAULT_UPSTOX_COOKIE_SEED
  );
}

function alternateSecretSeeds(): string[] {
  return Array.from(
    new Set(
      [
        encryptionSecretSeed(),
        DEFAULT_UPSTOX_COOKIE_SEED,
        readEnv("ADMIN_SESSION_SECRET"),
        readEnv("SUPABASE_SERVICE_ROLE_KEY"),
        readEnv("BLOB_READ_WRITE_TOKEN"),
        "investiq-upstox-store-fallback-seed",
      ].filter((s): s is string => Boolean(s && s.length > 0)),
    ),
  );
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
  if (!/^[A-Za-z0-9_-]+$/.test(str)) return null;
  try {
    const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function encryptUpstoxPayload(plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(encryptionSecretSeed());
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return `v1:${toBase64Url(iv)}:${toBase64Url(new Uint8Array(ct))}`;
}

export async function decryptUpstoxPayload(ciphertext: string): Promise<string | null> {
  const parts = String(ciphertext || "").split(":");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  for (const seed of alternateSecretSeeds()) {
    try {
      const ivBytes = fromBase64Url(parts[1]);
      const ctBytes = fromBase64Url(parts[2]);
      const iv = ivBytes ?? Uint8Array.from(atob(parts[1]), (c) => c.charCodeAt(0));
      const ct = ctBytes ?? Uint8Array.from(atob(parts[2]), (c) => c.charCodeAt(0));
      const key = await deriveAesKey(seed);
      const pt = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: iv as unknown as Uint8Array<ArrayBuffer> },
        key,
        ct as unknown as Uint8Array<ArrayBuffer>,
      );
      return new TextDecoder().decode(pt);
    } catch {
      /* try next seed */
    }
  }
  return null;
}

function readCookieValue(header: string | null | undefined, name: string): string {
  if (!header) return "";
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return "";
}

interface CompactUpstoxCookieDoc {
  k?: string;
  s?: string;
  t?: string;
  tk?: UpstoxCredentialRecord["tokenKind"];
  te?: string | null;
  va?: string | null;
  ua?: string;
  lm?: string | null;
  as?: UpstoxAuthStatus;
  ss?: UpstoxCredentialRecord["subscriptionStatus"];
  d?: boolean;
}

export async function buildUpstoxVaultCookieHeader(options?: {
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

  if (disconnected || (!rec.accessToken && !(rec.apiKey && rec.apiSecret))) {
    return [
      `${UPSTOX_VAULT_COOKIE_NAME}=`,
      "Path=/",
      "Max-Age=0",
      "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
      "HttpOnly",
      "SameSite=Lax",
      ...(isHttps ? ["Secure"] : []),
    ].join("; ");
  }

  const doc: CompactUpstoxCookieDoc = {
    k: rec.apiKey,
    s: rec.apiSecret,
    t: rec.accessToken,
    tk: rec.tokenKind,
    te: rec.tokenExpiry,
    va: rec.validatedAt,
    ua: rec.updatedAt || new Date().toISOString(),
    lm: rec.lastMarketDataAt,
    as: rec.authStatus,
    ss: rec.subscriptionStatus,
    d: false,
  };
  const encoded = await encryptUpstoxPayload(JSON.stringify(doc));
  const nowMs = Date.now();
  const expMs = rec.tokenExpiry ? Date.parse(rec.tokenExpiry) : NaN;
  const remainingSec = Number.isFinite(expMs) ? Math.max(0, Math.floor((expMs - nowMs) / 1000)) : 0;
  // Minimum 12h for an active session cookie so market hours (09:00-16:00 IST) never drop early;
  // 30 days if storing API key+secret awaiting OAuth; exact lifetime up to 365d for 1Y token.
  const maxAgeSec = rec.accessToken ? Math.max(remainingSec, 12 * 3600) : 30 * 86400;

  return [
    `${UPSTOX_VAULT_COOKIE_NAME}=${encoded}`,
    "Path=/",
    `Max-Age=${Math.min(maxAgeSec, 365 * 86400)}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(isHttps ? ["Secure"] : []),
  ].join("; ");
}

async function readUpstoxCookieSnapshot(request?: Request): Promise<LoadedUpstoxSnapshot | null> {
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
  const raw = readCookieValue(req.headers.get("cookie"), UPSTOX_VAULT_COOKIE_NAME);
  if (!raw) return null;
  const decrypted = await decryptUpstoxPayload(raw);
  if (!decrypted) return null;
  try {
    const parsed = JSON.parse(decrypted) as CompactUpstoxCookieDoc;
    const updatedAt = parsed.ua || new Date().toISOString();
    const updatedAtMs = Date.parse(updatedAt) || 0;
    if (parsed.d) {
      return {
        source: "encrypted_session_vault",
        disconnected: true,
        updatedAtMs,
        record: emptyRecord(),
      };
    }
    const rec: UpstoxCredentialRecord = {
      ...emptyRecord(),
      apiKey: parsed.k || "",
      apiSecret: parsed.s || "",
      accessToken: parsed.t || "",
      tokenKind: parsed.tk || "UNKNOWN",
      tokenExpiry: parsed.te ?? null,
      validatedAt: parsed.va ?? null,
      updatedAt,
      lastMarketDataAt: parsed.lm ?? null,
      authStatus: parsed.as || (parsed.t ? "CONNECTED" : "OAUTH_REQUIRED"),
      subscriptionStatus: parsed.ss || (parsed.t ? "ACTIVE" : "UNKNOWN"),
      persistedSource: "encrypted_session_vault",
    };
    return {
      source: "encrypted_session_vault",
      disconnected: false,
      updatedAtMs,
      record: rec,
    };
  } catch {
    return null;
  }
}

function sanitizeUpstoxMessage(msg: string, rec: UpstoxCredentialRecord): string {
  let out = String(msg || "Upstox API error").slice(0, 300);
  for (const s of [rec.apiKey, rec.apiSecret, rec.accessToken]) {
    if (s && s.length > 6) out = out.split(s).join("[REDACTED]");
  }
  return out;
}

function hydrateFromEnv(store: InternalUpstoxStore): void {
  const apiKey = readEnv("UPSTOX_API_KEY")?.trim() || readEnv("UPSTOX_CLIENT_ID")?.trim() || "";
  const apiSecret =
    readEnv("UPSTOX_API_SECRET")?.trim() || readEnv("UPSTOX_CLIENT_SECRET")?.trim() || "";
  const accessToken =
    readEnv("UPSTOX_ANALYTICS_TOKEN")?.trim() || readEnv("UPSTOX_ACCESS_TOKEN")?.trim() || "";

  if (!apiKey && !accessToken) return;
  const rec = store.record;
  if (!rec.apiKey && apiKey) rec.apiKey = apiKey;
  if (!rec.apiSecret && apiSecret) rec.apiSecret = apiSecret;
  if (!rec.accessToken && accessToken) {
    const jwt = extractUpstoxJwtClaims(accessToken);
    rec.accessToken = accessToken;
    rec.tokenKind = jwt.tokenKind;
    rec.tokenExpiry = jwt.expiryIso ?? nextUpstoxDailyExpiryIso();
  }
  rec.persistedSource = rec.persistedSource === "database" ? "database" : "env";
  if (rec.authStatus === "DISCONNECTED") {
    rec.authStatus = rec.accessToken ? "CONNECTED" : "OAUTH_REQUIRED";
    if (!rec.accessToken) {
      rec.lastError =
        "Upstox API Key & Secret linked; complete 1-click Upstox OAuth or paste your Analytics / Access Token in Admin -> API Keys.";
    }
  }
}

async function persistRecord(
  rec: UpstoxCredentialRecord,
  disconnected: boolean,
): Promise<UpstoxPersistedSource | null> {
  const updatedAt = rec.updatedAt || new Date().toISOString();
  const vaultPayload = {
    ...rec,
    updatedAt,
    disconnected,
  };
  const [localSaved, vaultSaved] = await Promise.all([
    writeLocalNodeStore(rec, disconnected),
    writeVaultJson(UPSTOX_VAULT_KEY, vaultPayload),
  ]);

  let dbSaved = false;
  try {
    const sb = tryGetServiceClient();
    if (sb) {
      const encrypted = disconnected ? "" : await encryptUpstoxPayload(JSON.stringify(rec));
      const { error } = await (sb as unknown as { from: (t: string) => any })
        .from("broker_credentials")
        .upsert(
          {
            provider: "upstox",
            client_id: maskUpstoxSecret(rec.apiKey) || "upstox-market-data",
            access_token_enc: encrypted,
            // Keep status strictly inside ('active', 'disconnected') for baseline CHECK compatibility;
            // granular authStatus lives inside the encrypted JSON payload.
            status: disconnected ? "disconnected" : "active",
            updated_at: updatedAt,
          },
          { onConflict: "provider" },
        );
      if (error) {
        console.warn(
          "[upstox-token-store] supabase broker_credentials upsert failed:",
          error.message,
        );
      } else {
        dbSaved = true;
      }
    }
  } catch (err) {
    console.warn(
      "[upstox-token-store] supabase persistence skipped:",
      err instanceof Error ? err.message : String(err),
    );
  }

  if (dbSaved) return "database";
  if (vaultSaved) return "cloud_vault";
  if (localSaved) return "local_store";
  return null;
}

interface LoadedUpstoxSnapshot {
  source: UpstoxPersistedSource;
  disconnected: boolean;
  updatedAtMs: number;
  record: UpstoxCredentialRecord;
}

async function readSupabaseUpstoxSnapshot(): Promise<LoadedUpstoxSnapshot | null> {
  try {
    const sb = tryGetServiceClient();
    if (!sb) return null;
    const { data } = await sb
      .from("broker_credentials")
      .select("client_id,access_token_enc,status,updated_at")
      .eq("provider", "upstox")
      .maybeSingle();
    if (!data) return null;
    const updatedAt = data.updated_at || new Date().toISOString();
    const updatedAtMs = Date.parse(updatedAt) || 0;
    if (data.status === "disconnected") {
      return {
        source: "database",
        disconnected: true,
        updatedAtMs,
        record: emptyRecord(),
      };
    }
    const rawJson = data.access_token_enc
      ? await decryptUpstoxPayload(data.access_token_enc)
      : null;
    if (!rawJson) return null;
    const parsed = JSON.parse(rawJson) as Partial<UpstoxCredentialRecord>;
    return {
      source: "database",
      disconnected: false,
      updatedAtMs: Date.parse(parsed.updatedAt || updatedAt) || updatedAtMs,
      record: {
        ...emptyRecord(),
        ...parsed,
        persistedSource: "database",
        updatedAt: data.updated_at || parsed.updatedAt || updatedAt,
      },
    };
  } catch {
    return null;
  }
}

async function readCloudVaultUpstoxSnapshot(): Promise<LoadedUpstoxSnapshot | null> {
  const vault = await readVaultJson<Partial<UpstoxCredentialRecord> & { disconnected?: boolean }>(
    UPSTOX_VAULT_KEY,
  );
  if (!vault.found || !vault.data) return null;
  const data = vault.data;
  const updatedAt = data.updatedAt || new Date().toISOString();
  const updatedAtMs = Date.parse(updatedAt) || 0;
  if (data.disconnected) {
    return {
      source: "cloud_vault",
      disconnected: true,
      updatedAtMs,
      record: emptyRecord(),
    };
  }
  return {
    source: "cloud_vault",
    disconnected: false,
    updatedAtMs,
    record: {
      ...emptyRecord(),
      ...data,
      persistedSource: "cloud_vault",
      updatedAt,
    },
  };
}

export async function ensureUpstoxCredentialsLoaded(force = false): Promise<UnifiedUpstoxStatus> {
  const store = getMemStore();
  const cookieSnap = await readUpstoxCookieSnapshot();
  const age = Date.now() - store.loadedAt;
  const currentlyConnected =
    !store.disconnected &&
    Boolean(store.record.accessToken) &&
    store.record.authStatus === "CONNECTED";
  const cacheTtlMs = currentlyConnected ? CONNECTED_CACHE_TTL_MS : DISCONNECTED_CACHE_TTL_MS;

  // Fast path: active request cookie already holds valid verified credentials and remote check wasn't forced
  if (
    !force &&
    cookieSnap &&
    !cookieSnap.disconnected &&
    cookieSnap.record.accessToken &&
    cookieSnap.record.authStatus === "CONNECTED"
  ) {
    setActiveRequestSnapshot(cookieSnap);
    if (!currentlyConnected || (Date.parse(store.record.updatedAt) || 0) < cookieSnap.updatedAtMs) {
      store.disconnected = false;
      store.record = cookieSnap.record;
      store.loadedAt = Date.now();
    }
    return getUnifiedUpstoxStatus();
  }

  if (!force && store.loadedAt > 0 && age < cacheTtlMs) {
    if (
      cookieSnap &&
      !cookieSnap.disconnected &&
      (!store.record.accessToken || store.disconnected)
    ) {
      setActiveRequestSnapshot(cookieSnap);
    }
    return getUnifiedUpstoxStatus();
  }

  const [dbSnap, vaultSnap] = await Promise.all([
    readSupabaseUpstoxSnapshot(),
    readCloudVaultUpstoxSnapshot(),
  ]);
  store.loadedAt = Date.now();

  const candidates = [dbSnap, vaultSnap, cookieSnap].filter(
    (s): s is LoadedUpstoxSnapshot => s !== null,
  );
  candidates.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const bestRemote = candidates[0] ?? null;

  if (bestRemote) {
    setActiveRequestSnapshot(bestRemote);
    store.disconnected = bestRemote.disconnected;
    store.record = bestRemote.record;
    return getUnifiedUpstoxStatus();
  }

  const localRec = await readLocalNodeStore();
  if (localRec) {
    if ((localRec as { disconnected?: boolean }).disconnected) {
      store.disconnected = true;
      store.record = emptyRecord();
      return getUnifiedUpstoxStatus();
    }
    store.disconnected = false;
    store.record = {
      ...emptyRecord(),
      ...localRec,
      persistedSource: "local_store",
    };
    return getUnifiedUpstoxStatus();
  }

  if (!store.disconnected) {
    hydrateFromEnv(store);
  }
  await maybeVerifyEnvTokenOnColdStart(store);
  return getUnifiedUpstoxStatus();
}

async function maybeVerifyEnvTokenOnColdStart(store: InternalUpstoxStore): Promise<void> {
  if (store.disconnected || shouldSkipLocalSideEffects()) return;
  const r = store.record;
  if (!r.accessToken || r.validatedAt) return;
  const expMs = r.tokenExpiry ? Date.parse(r.tokenExpiry) : NaN;
  if (Number.isFinite(expMs) && Date.now() >= expMs) return;

  const now = Date.now();
  if (store.lastVerifyAttemptAt && now - store.lastVerifyAttemptAt < 60_000) return;

  if (!store.verifyPromise) {
    store.lastVerifyAttemptAt = now;
    store.verifyPromise = verifyAndSaveUpstoxCredentials({
      apiKey: r.apiKey,
      apiSecret: r.apiSecret,
      accessToken: r.accessToken,
      persistToStore: false,
    })
      .then(() => {})
      .catch(() => {})
      .finally(() => {
        store.verifyPromise = null;
      });
  }
  await store.verifyPromise;
}

function resolveEffectiveState(): {
  disconnected: boolean;
  record: UpstoxCredentialRecord;
} {
  const activeSnap = getActiveRequestSnapshot();
  if (activeSnap) {
    return { disconnected: activeSnap.disconnected, record: activeSnap.record };
  }
  const store = getMemStore();
  if (!store.disconnected) hydrateFromEnv(store);
  return { disconnected: store.disconnected, record: store.record };
}

export function getUpstoxCredentialsInternal(): UpstoxCredentialRecord | null {
  const eff = resolveEffectiveState();
  if (eff.disconnected) return null;
  const r = eff.record;
  if (!r.accessToken && !(r.apiKey && r.apiSecret)) return null;
  return r;
}

export function getUnifiedUpstoxStatus(): UnifiedUpstoxStatus {
  const eff = resolveEffectiveState();
  const rec = eff.record;
  const isDisconnected = eff.disconnected;
  const now = Date.now();
  const expMs = rec.tokenExpiry ? Date.parse(rec.tokenExpiry) : NaN;
  const expired = Boolean(rec.accessToken && Number.isFinite(expMs) && now >= expMs);
  const minutesRemaining =
    rec.accessToken && Number.isFinite(expMs) ? Math.max(0, Math.floor((expMs - now) / 60_000)) : 0;

  let authMode: UpstoxAuthMode = "UNCONFIGURED";
  if (rec.accessToken) {
    authMode = rec.tokenKind === "ANALYTICS_1Y" ? "ANALYTICS_TOKEN_1Y" : "DAILY_ACCESS_TOKEN";
  } else if (rec.apiKey && rec.apiSecret) {
    authMode = "OAUTH_APP_KEY_SECRET";
  }

  const configured = !isDisconnected && authMode !== "UNCONFIGURED";
  const authStatus: UpstoxAuthStatus = isDisconnected
    ? "DISCONNECTED"
    : expired
      ? "EXPIRED"
      : rec.authStatus;
  const connected =
    !isDisconnected && Boolean(rec.accessToken) && !expired && authStatus === "CONNECTED";
  const isExpired = expired || authStatus === "EXPIRED";
  const statusCode: BrokerAuthStatusCode = !configured
    ? "NOT_CONNECTED"
    : isExpired
      ? "TOKEN_EXPIRED"
      : authStatus === "OAUTH_REQUIRED"
        ? "APPROVAL_REQUIRED"
        : authStatus === "AUTH_ERROR"
          ? "AUTH_REJECTED"
          : connected
            ? "CONNECTED"
            : "UNVALIDATED";

  const savedAt =
    rec.updatedAt && rec.updatedAt !== new Date(0).toISOString() ? rec.updatedAt : null;
  const hoursRemaining = +(minutesRemaining / 60).toFixed(1);
  const expiringSoon =
    connected && rec.tokenKind !== "ANALYTICS_1Y" && minutesRemaining > 0 && minutesRemaining <= 90;

  const feedSource = connected
    ? rec.tokenKind === "ANALYTICS_1Y"
      ? "Upstox Market Data API (1Y Analytics Token)"
      : "Upstox Market Data API"
    : isExpired
      ? "Upstox Token Expired (03:30 AM IST)"
      : authStatus === "OAUTH_REQUIRED"
        ? "Upstox OAuth / Token Required"
        : authStatus === "AUTH_ERROR"
          ? "Upstox Auth Error"
          : "Upstox API Not Connected";

  return {
    provider: "upstox",
    configured,
    connected,
    isExpired,
    authMode,
    authStatus,
    statusCode,
    marketDataSubscriptionStatus: connected
      ? "ACTIVE"
      : rec.subscriptionStatus === "AUTH_REQUIRED"
        ? "AUTH_REQUIRED"
        : "UNKNOWN",
    marketDataSubscriptionActive: connected,
    tokenPresent: Boolean(rec.accessToken),
    tokenValidated: connected && Boolean(rec.validatedAt),
    tokenKind: rec.tokenKind,
    maskedApiKey: maskUpstoxSecret(rec.apiKey),
    maskedToken: maskUpstoxSecret(rec.accessToken),
    validatedAt: rec.validatedAt,
    savedAt,
    lastRefreshed: savedAt,
    lastSuccessfulConnection: rec.validatedAt,
    lastSuccessfulMarketDataTimestamp: rec.lastMarketDataAt,
    lastMarketDataAt: rec.lastMarketDataAt,
    lastTickSymbol: rec.lastTickSymbol ?? null,
    tokenExpiry: rec.tokenExpiry,
    validUntil: rec.tokenExpiry,
    hoursRemaining,
    minutesRemaining,
    expiringSoon,
    lastError: rec.lastError,
    lastErrorAt: rec.lastErrorAt ?? null,
    authError: rec.lastError,
    persistedSource: rec.persistedSource ?? "none",
    feedSource,
    personalDataAccess: "BLOCKED_BY_ALLOWLIST",
  };
}

export function recordUpstoxMarketDataSuccess(symbol?: string, atIso?: string): void {
  const store = getMemStore();
  const stamp = atIso || new Date().toISOString();
  store.record.lastMarketDataAt = stamp;
  if (symbol) store.record.lastTickSymbol = symbol;
  store.record.authStatus = "CONNECTED";
  store.record.subscriptionStatus = "ACTIVE";
  store.record.lastError = null;
  store.record.lastErrorAt = null;
  const activeSnap = getActiveRequestSnapshot();
  if (activeSnap && !activeSnap.disconnected) {
    activeSnap.record.lastMarketDataAt = stamp;
    if (symbol) activeSnap.record.lastTickSymbol = symbol;
    activeSnap.record.authStatus = "CONNECTED";
    activeSnap.record.subscriptionStatus = "ACTIVE";
    activeSnap.record.lastError = null;
    activeSnap.record.lastErrorAt = null;
  }
}

export function recordUpstoxFailure(message: string, httpStatus?: number): void {
  const store = getMemStore();
  const rec = store.record;
  rec.lastError = sanitizeUpstoxMessage(message, rec);
  rec.lastErrorAt = new Date().toISOString();
  // Only confirmed 401 token expiry should demote authStatus immediately.
  // Single-endpoint 403s must not disconnect the entire F&O / Stocks session.
  if (httpStatus === 401) {
    rec.authStatus = "EXPIRED";
  }
  const activeSnap = getActiveRequestSnapshot();
  if (activeSnap) {
    activeSnap.record.lastError = rec.lastError;
    activeSnap.record.lastErrorAt = rec.lastErrorAt;
    if (httpStatus === 401) activeSnap.record.authStatus = "EXPIRED";
  }
}

/**
 * Verifies against core market-quote endpoints before demoting an active session on HTTP 401/403.
 * If the core token still probes 200 OK, the failure is isolated to that single request/symbol.
 */
export async function confirmAndHandleUpstoxAuthFailure(
  httpStatus: number,
  message: string,
  accessToken: string,
): Promise<boolean> {
  const store = getMemStore();
  const activeSnap = getActiveRequestSnapshot();
  const targetRec = activeSnap ? activeSnap.record : store.record;
  const sanitized = sanitizeUpstoxMessage(message, targetRec);
  const probe = await probeUpstoxMarketDataToken(accessToken);
  if (probe.ok) {
    // Token is healthy; do not drop global CONNECTED status across pages.
    targetRec.lastError = null;
    store.record.lastError = null;
    return false;
  }

  // Only confirmed 401/403 from the core probe should demote an active session;
  // network timeouts (502) or temporary upstream hiccups must not disconnect the token.
  if (probe.status !== 401 && probe.status !== 403) {
    return false;
  }

  const stamp = new Date().toISOString();
  const nextStatus: UpstoxAuthStatus = probe.status === 401 ? "EXPIRED" : "AUTH_ERROR";
  const nextSub: UpstoxCredentialRecord["subscriptionStatus"] = "AUTH_REQUIRED";

  for (const r of [store.record, activeSnap?.record].filter((x): x is UpstoxCredentialRecord =>
    Boolean(x),
  )) {
    r.lastError = sanitized;
    r.lastErrorAt = stamp;
    r.updatedAt = stamp;
    r.authStatus = nextStatus;
    r.subscriptionStatus = nextSub;
  }
  store.loadedAt = Date.now();
  await persistRecord(targetRec, false);
  return true;
}

/**
 * Verifies an Upstox Bearer Token strictly against permitted market-data endpoints
 * (`/v2/market-quote/ltp` with `/v2/option/contract` fallback).
 * NEVER calls `/v2/user/profile` or any personal account endpoint.
 */
export async function probeUpstoxMarketDataToken(accessToken: string): Promise<{
  ok: boolean;
  status: number;
  message: string;
}> {
  const tok = String(accessToken || "").trim();
  if (!tok) return { ok: false, status: 400, message: "Upstox Access Token is empty." };

  const probes = [
    "https://api.upstox.com/v2/market-quote/ltp?instrument_key=" +
      encodeURIComponent("NSE_INDEX|Nifty 50"),
    "https://api.upstox.com/v2/option/contract?instrument_key=" +
      encodeURIComponent("NSE_INDEX|Nifty 50"),
  ];

  let lastStatus = 502;
  let lastMsg = "Upstox market data probe failed";
  for (const url of probes) {
    assertAllowedUpstoxEndpoint(url);
    try {
      const res = await fetch(url, {
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${tok}`,
        },
        signal: AbortSignal.timeout(6500),
      });
      const json = (await res.json().catch(() => null)) as {
        status?: string;
        errors?: Array<{ message?: string; errorCode?: string }>;
        message?: string;
      } | null;

      if (res.ok && json?.status !== "error") {
        return { ok: true, status: res.status, message: "Upstox Market Data API verified Active." };
      }

      lastStatus = res.status;
      lastMsg =
        json?.errors?.[0]?.message ||
        json?.message ||
        `Upstox Market Data verification failed (HTTP ${res.status})`;
      if (res.status === 401 || res.status === 403) {
        return { ok: false, status: res.status, message: lastMsg };
      }
    } catch (e) {
      lastMsg = e instanceof Error ? e.message : "Network error reaching Upstox Market Data API";
    }
  }
  return { ok: false, status: lastStatus, message: lastMsg };
}

export async function verifyAndSaveUpstoxCredentials(params: {
  apiKey?: string;
  apiSecret?: string;
  accessToken?: string;
  persistToStore?: boolean;
}): Promise<{ ok: boolean; status: UnifiedUpstoxStatus; message: string }> {
  const store = getMemStore();
  const prev = getActiveRequestSnapshot()?.record ?? store.record;
  const apiKey = (params.apiKey !== undefined ? params.apiKey : prev.apiKey).trim();
  const apiSecret = (params.apiSecret !== undefined ? params.apiSecret : prev.apiSecret).trim();
  const apiKeyChanged = Boolean(
    prev.apiKey &&
    params.apiKey !== undefined &&
    params.apiKey.trim().length > 0 &&
    params.apiKey.trim() !== prev.apiKey,
  );
  const rawAccessToken =
    params.accessToken !== undefined
      ? params.accessToken.trim()
      : apiKeyChanged
        ? ""
        : prev.accessToken.trim();
  const accessToken = rawAccessToken;
  const persist = params.persistToStore !== false;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!accessToken && !(apiKey && apiSecret)) {
    return {
      ok: false,
      status: getUnifiedUpstoxStatus(),
      message: "Provide an Upstox Analytics/Access Token, or both Upstox API Key and API Secret.",
    };
  }

  store.disconnected = false;
  const nextRec: UpstoxCredentialRecord = {
    ...prev,
    apiKey,
    apiSecret,
    accessToken,
    tokenKind: prev.tokenKind,
    updatedAt: nowIso,
    persistedSource: persist ? "runtime" : prev.persistedSource || "env",
  };

  if (!accessToken) {
    nextRec.authStatus = "OAUTH_REQUIRED";
    nextRec.subscriptionStatus = "UNKNOWN";
    nextRec.validatedAt = null;
    nextRec.lastError =
      "Upstox API Key & Secret saved. Click 'Login with Upstox OAuth' or 'Request App Approval' to mint a token, or paste a 1-year Analytics Token.";
    nextRec.lastErrorAt = nowIso;
    store.record = nextRec;
    store.loadedAt = nowMs;
    if (persist) {
      const savedInto = await persistRecord(nextRec, false);
      const effectiveSource =
        savedInto ?? (getRpcRequest() ? "encrypted_session_vault" : "runtime");
      nextRec.persistedSource = effectiveSource;
      store.record.persistedSource = effectiveSource;
    }
    setActiveRequestSnapshot({
      source: nextRec.persistedSource || "encrypted_session_vault",
      disconnected: false,
      updatedAtMs: nowMs,
      record: nextRec,
    });
    const st = getUnifiedUpstoxStatus();
    return { ok: true, status: st, message: nextRec.lastError };
  }

  const jwt = extractUpstoxJwtClaims(accessToken);
  nextRec.tokenKind = jwt.tokenKind;
  nextRec.tokenExpiry = jwt.expiryIso ?? nextUpstoxDailyExpiryIso(nowMs);

  const probe = await probeUpstoxMarketDataToken(accessToken);
  if (probe.ok) {
    nextRec.tokenExpiry = resolveVerifiedTokenExpiryIso(jwt, nowMs);
    nextRec.authStatus = "CONNECTED";
    nextRec.subscriptionStatus = "ACTIVE";
    nextRec.validatedAt = nowIso;
    nextRec.lastMarketDataAt = nowIso;
    nextRec.lastError = null;
    nextRec.lastErrorAt = null;
    store.record = nextRec;
    store.loadedAt = nowMs;
    if (persist) {
      const savedInto = await persistRecord(nextRec, false);
      const effectiveSource =
        savedInto ?? (getRpcRequest() ? "encrypted_session_vault" : "runtime");
      nextRec.persistedSource = effectiveSource;
      store.record.persistedSource = effectiveSource;
    }
    setActiveRequestSnapshot({
      source: nextRec.persistedSource || "encrypted_session_vault",
      disconnected: false,
      updatedAtMs: nowMs,
      record: nextRec,
    });
    const st = getUnifiedUpstoxStatus();
    return { ok: true, status: st, message: probe.message };
  }

  nextRec.authStatus = probe.status === 401 ? "EXPIRED" : "AUTH_ERROR";
  nextRec.subscriptionStatus =
    probe.status === 401 || probe.status === 403 ? "AUTH_REQUIRED" : "UNKNOWN";
  nextRec.validatedAt = null;
  nextRec.lastError = sanitizeUpstoxMessage(probe.message, nextRec);
  nextRec.lastErrorAt = nowIso;
  store.record = nextRec;
  store.loadedAt = nowMs;
  if (persist) {
    const savedInto = await persistRecord(nextRec, false);
    if (savedInto) store.record.persistedSource = savedInto;
  }
  const st = getUnifiedUpstoxStatus();
  return { ok: false, status: st, message: nextRec.lastError };
}

export function generateUpstoxOAuthUrl(
  redirectUri: string,
  state: string,
): {
  ok: boolean;
  url?: string;
  error?: string;
} {
  const creds = getUpstoxCredentialsInternal();
  const apiKey = creds?.apiKey || readEnv("UPSTOX_API_KEY") || readEnv("UPSTOX_CLIENT_ID") || "";
  if (!apiKey) {
    return {
      ok: false,
      error: "Save your Upstox API Key (Client ID) first before initiating Upstox OAuth login.",
    };
  }
  const url = assertAllowedUpstoxEndpoint(
    `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${encodeURIComponent(apiKey)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`,
  );
  return { ok: true, url };
}

export async function exchangeUpstoxAuthCode(
  code: string,
  redirectUri: string,
): Promise<{ ok: boolean; status: UnifiedUpstoxStatus; message: string }> {
  await ensureUpstoxCredentialsLoaded();
  const creds = getUpstoxCredentialsInternal();
  const apiKey = creds?.apiKey || readEnv("UPSTOX_API_KEY") || readEnv("UPSTOX_CLIENT_ID") || "";
  const apiSecret =
    creds?.apiSecret || readEnv("UPSTOX_API_SECRET") || readEnv("UPSTOX_CLIENT_SECRET") || "";
  if (!apiKey || !apiSecret) {
    return {
      ok: false,
      status: getUnifiedUpstoxStatus(),
      message: "Missing Upstox API Key or API Secret for OAuth code exchange.",
    };
  }

  const tokenUrl = assertAllowedUpstoxEndpoint(
    "https://api.upstox.com/v2/login/authorization/token",
  );
  const form = new URLSearchParams({
    code,
    client_id: apiKey,
    client_secret: apiSecret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  const res = await fetch(tokenUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
    signal: AbortSignal.timeout(8000),
  });
  const json = (await res.json().catch(() => null)) as {
    access_token?: string;
    message?: string;
    errors?: Array<{ message?: string }>;
  } | null;

  if (!res.ok || !json?.access_token) {
    const errMsg =
      json?.errors?.[0]?.message ||
      json?.message ||
      `Upstox OAuth token exchange failed (HTTP ${res.status})`;
    recordUpstoxFailure(errMsg, res.status);
    return { ok: false, status: getUnifiedUpstoxStatus(), message: errMsg };
  }

  return await verifyAndSaveUpstoxCredentials({
    apiKey,
    apiSecret,
    accessToken: json.access_token,
    persistToStore: true,
  });
}

export async function requestUpstoxDailyTokenApproval(): Promise<{
  ok: boolean;
  message: string;
  expiryIso?: string;
}> {
  await ensureUpstoxCredentialsLoaded();
  const creds = getUpstoxCredentialsInternal();
  const apiKey = creds?.apiKey || readEnv("UPSTOX_API_KEY") || readEnv("UPSTOX_CLIENT_ID") || "";
  const apiSecret =
    creds?.apiSecret || readEnv("UPSTOX_API_SECRET") || readEnv("UPSTOX_CLIENT_SECRET") || "";
  if (!apiKey || !apiSecret) {
    return {
      ok: false,
      message: "Save your Upstox API Key & API Secret before requesting approval.",
    };
  }

  const reqUrl = assertAllowedUpstoxEndpoint(
    `https://api.upstox.com/v3/login/auth/token/request/${encodeURIComponent(apiKey)}`,
  );
  const res = await fetch(reqUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ client_secret: apiSecret }),
    signal: AbortSignal.timeout(8000),
  });
  const json = (await res.json().catch(() => null)) as {
    status?: string;
    data?: { authorization_expiry?: string; notifier_url?: string };
    errors?: Array<{ message?: string }>;
    message?: string;
  } | null;

  if (!res.ok || json?.status === "error") {
    return {
      ok: false,
      message:
        json?.errors?.[0]?.message ||
        json?.message ||
        `Upstox approval request failed (HTTP ${res.status}). Use OAuth login or paste an Analytics Token.`,
    };
  }
  return {
    ok: true,
    message:
      "Upstox approval notification sent to your Upstox Mobile App / WhatsApp. Approve it to activate the notifier webhook.",
    expiryIso: json?.data?.authorization_expiry,
  };
}

export async function disconnectUpstoxAccount(): Promise<UnifiedUpstoxStatus> {
  const store = getMemStore();
  const nowMs = Date.now();
  store.disconnected = true;
  store.record = {
    ...emptyRecord(),
    updatedAt: new Date(nowMs).toISOString(),
  };
  store.loadedAt = nowMs;
  setActiveRequestSnapshot({
    source: "encrypted_session_vault",
    disconnected: true,
    updatedAtMs: nowMs,
    record: store.record,
  });
  await persistRecord(store.record, true);
  return getUnifiedUpstoxStatus();
}
