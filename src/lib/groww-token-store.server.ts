/**
 * Backend-only Groww Market Data API credential & daily session store.
 *
 * Credentials (`GROWW_API_KEY`, `GROWW_API_SECRET`, optional `GROWW_TOTP_SECRET`
 * and daily `GROWW_ACCESS_TOKEN`) are stored exclusively on the backend (encrypted AES-256-GCM
 * in Supabase `broker_credentials` under `provider='groww'` or backend `.env` / Node JSON store)
 * and are NEVER exposed to React UI, localStorage, logs, or API responses.
 */

import { tryGetServiceClient } from "../integrations/supabase/client.server.ts";
import { readEnv } from "./api-auth.server.ts";
import { assertAllowedGrowwEndpoint } from "./groww-allowlist.ts";

import type { BrokerAuthStatusCode } from "./workstation-config.ts";

export type GrowwAuthStatus =
  | "DISCONNECTED"
  | "CONFIGURED_PENDING_TOKEN"
  | "APPROVAL_REQUIRED"
  | "CONNECTED"
  | "EXPIRED"
  | "SUBSCRIPTION_REQUIRED"
  | "AUTH_ERROR";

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
  persistedSource?: "database" | "env" | "runtime" | "none";
  authStatus: GrowwAuthStatus;
  subscriptionStatus: "UNKNOWN" | "ACTIVE" | "SUBSCRIPTION_REQUIRED";
}

export interface UnifiedGrowwStatus {
  provider: "groww";
  configured: boolean;
  connected: boolean;
  isExpired: boolean;
  authMode: "API_KEY_TOTP" | "API_KEY_SECRET_DAILY_APPROVAL" | "DAILY_ACCESS_TOKEN" | "UNCONFIGURED";
  authStatus: GrowwAuthStatus;
  statusCode: BrokerAuthStatusCode;
  marketDataSubscriptionStatus: "UNKNOWN" | "ACTIVE" | "SUBSCRIPTION_REQUIRED";
  marketDataSubscriptionActive: boolean;
  tokenPresent: boolean;
  tokenValidated: boolean;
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
  persistedSource: "database" | "env" | "runtime" | "none";
  feedSource: string;
  personalDataAccess: "BLOCKED_BY_ALLOWLIST";
}

interface InternalGrowwStore {
  loadedAt: number;
  lastAutoMintAttemptAt?: number;
  autoMintPromise?: Promise<void> | null;
  disconnected: boolean;
  record: GrowwCredentialRecord;
}

const gStore = globalThis as unknown as {
  __GROWW_CRED_STORE__?: InternalGrowwStore;
};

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

/**
 * Groww daily access tokens expire every morning around 06:00 AM IST.
 */
export function nextGrowwDailyExpiryIso(nowMs: number = Date.now()): string {
  const istOffsetMs = 5.5 * 3600 * 1000;
  const istDate = new Date(nowMs + istOffsetMs);
  const y = istDate.getUTCFullYear();
  const m = istDate.getUTCMonth();
  const d = istDate.getUTCDate();
  const h = istDate.getUTCHours();
  const targetDay = h < 6 ? d : d + 1;
  // 06:00 IST == 00:30 UTC of targetDay
  const utcExpiry = Date.UTC(y, m, targetDay, 0, 30, 0, 0);
  return new Date(utcExpiry).toISOString();
}

export function extractGrowwJwtExpiryIso(token: string): string | null {
  const parts = (token || "").trim().split(".");
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json = JSON.parse(atob(padded)) as { exp?: unknown };
    if (typeof json.exp === "number" && Number.isFinite(json.exp) && json.exp > 0) {
      return new Date(json.exp * 1000).toISOString();
    }
  } catch {
    return null;
  }
  return null;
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
    "investiq-groww-store-fallback-seed"
  );
}

export async function encryptGrowwPayload(plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(encryptionSecretSeed());
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  const b64Iv = btoa(String.fromCharCode(...iv));
  const b64Ct = btoa(String.fromCharCode(...new Uint8Array(ct)));
  return `v1:${b64Iv}:${b64Ct}`;
}

export async function decryptGrowwPayload(ciphertext: string): Promise<string | null> {
  const parts = String(ciphertext || "").split(":");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  try {
    const iv = Uint8Array.from(atob(parts[1]), (c) => c.charCodeAt(0));
    const ct = Uint8Array.from(atob(parts[2]), (c) => c.charCodeAt(0));
    const key = await deriveAesKey(encryptionSecretSeed());
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

function sanitizeGrowwMessage(msg: string, rec: GrowwCredentialRecord): string {
  let out = String(msg || "Groww API error").slice(0, 300);
  for (const s of [rec.apiKey, rec.apiSecret, rec.totpSecret, rec.accessToken]) {
    if (s && s.length > 6) out = out.split(s).join("[REDACTED]");
  }
  return out;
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
  }
  rec.persistedSource = rec.persistedSource === "database" ? "database" : "env";
  if (rec.authStatus === "DISCONNECTED") {
    rec.authStatus = rec.accessToken ? "CONNECTED" : "CONFIGURED_PENDING_TOKEN";
  }
}

export async function ensureGrowwCredentialsLoaded(force = false): Promise<UnifiedGrowwStatus> {
  const store = getMemStore();
  const age = Date.now() - store.loadedAt;
  if (!force && store.loadedAt > 0 && age < 60_000) {
    return getUnifiedGrowwStatus();
  }

  store.loadedAt = Date.now();
  try {
    const sb = tryGetServiceClient();
    if (sb) {
      const { data } = await sb
        .from("broker_credentials")
        .select("client_id,access_token_enc,status,updated_at")
        .eq("provider", "groww")
        .maybeSingle();
      if (data) {
        if (data.status === "disconnected") {
          store.disconnected = true;
          store.record = emptyRecord();
          return getUnifiedGrowwStatus();
        }
        const rawJson = data.access_token_enc ? await decryptGrowwPayload(data.access_token_enc) : null;
        if (rawJson) {
          const parsed = JSON.parse(rawJson) as Partial<GrowwCredentialRecord>;
          store.disconnected = false;
          store.record = {
            ...emptyRecord(),
            ...parsed,
            persistedSource: "database",
            updatedAt: data.updated_at || parsed.updatedAt || new Date().toISOString(),
          };
          return getUnifiedGrowwStatus();
        }
      }
    }
  } catch {
    // Non-fatal in local/test without Supabase configured
  }

  if (!store.disconnected) {
    hydrateFromEnv(store);
  }
  await maybeAutoMintDailyToken(store);
  return getUnifiedGrowwStatus();
}

async function maybeAutoMintDailyToken(store: InternalGrowwStore): Promise<void> {
  if (store.disconnected) return;
  const r = store.record;
  if (!r.apiKey || (!r.apiSecret && !r.totpSecret)) return;
  const expMs = r.tokenExpiry ? Date.parse(r.tokenExpiry) : NaN;
  const expired = Boolean(r.accessToken && Number.isFinite(expMs) && Date.now() >= expMs);
  if (r.accessToken && !expired) return;

  const now = Date.now();
  if (store.lastAutoMintAttemptAt && now - store.lastAutoMintAttemptAt < 60_000) {
    return;
  }
  if (!store.autoMintPromise) {
    store.lastAutoMintAttemptAt = now;
    store.autoMintPromise = generateAndValidateGrowwToken({
      apiKey: r.apiKey,
      apiSecret: r.apiSecret,
      totpSecret: r.totpSecret,
    })
      .then(() => {})
      .catch(() => {})
      .finally(() => {
        store.autoMintPromise = null;
      });
  }
  await store.autoMintPromise;
}

export function getGrowwCredentialsInternal(): GrowwCredentialRecord | null {
  const store = getMemStore();
  if (store.disconnected) return null;
  hydrateFromEnv(store);
  const r = store.record;
  if (!r.accessToken && !(r.apiKey && (r.apiSecret || r.totpSecret))) return null;
  return r;
}

export function getUnifiedGrowwStatus(): UnifiedGrowwStatus {
  const store = getMemStore();
  if (!store.disconnected) hydrateFromEnv(store);
  const rec = store.record;
  const now = Date.now();
  const expMs = rec.tokenExpiry ? Date.parse(rec.tokenExpiry) : NaN;
  const expired = Boolean(rec.accessToken && Number.isFinite(expMs) && now >= expMs);
  const minutesRemaining =
    rec.accessToken && Number.isFinite(expMs) ? Math.max(0, Math.floor((expMs - now) / 60_000)) : 0;

  let authMode: UnifiedGrowwStatus["authMode"] = "UNCONFIGURED";
  if (rec.apiKey && rec.totpSecret) authMode = "API_KEY_TOTP";
  else if (rec.apiKey && rec.apiSecret) authMode = "API_KEY_SECRET_DAILY_APPROVAL";
  else if (rec.accessToken) authMode = "DAILY_ACCESS_TOKEN";

  const configured = !store.disconnected && authMode !== "UNCONFIGURED";
  const authStatus: GrowwAuthStatus = store.disconnected
    ? "DISCONNECTED"
    : expired
      ? "EXPIRED"
      : rec.authStatus;
  const connected = !store.disconnected && Boolean(rec.accessToken) && !expired && authStatus === "CONNECTED";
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
  const savedAt = rec.updatedAt && rec.updatedAt !== new Date(0).toISOString() ? rec.updatedAt : null;
  const hoursRemaining = +(minutesRemaining / 60).toFixed(1);
  const feedSource = connected
    ? "Groww Market Data API"
    : isExpired
      ? "Groww Token Expired"
      : authStatus === "APPROVAL_REQUIRED"
        ? "Groww Daily Approval Required"
        : authStatus === "SUBSCRIPTION_REQUIRED"
          ? "Groww Market Data Subscription Inactive"
          : configured
            ? "Groww Configured (Pending Token)"
            : "Groww Not Connected";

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
    tokenValidated: connected && Boolean(rec.validatedAt),
    maskedApiKey: maskGrowwSecret(rec.apiKey),
    maskedToken: maskGrowwSecret(rec.accessToken),
    validatedAt: rec.validatedAt,
    savedAt,
    lastRefreshed: rec.validatedAt || savedAt,
    lastSuccessfulConnection: rec.validatedAt,
    lastSuccessfulMarketDataTimestamp: rec.lastMarketDataAt,
    lastMarketDataAt: rec.lastMarketDataAt,
    lastTickSymbol: rec.lastTickSymbol ?? null,
    tokenExpiry: rec.tokenExpiry,
    validUntil: rec.tokenExpiry,
    hoursRemaining,
    minutesRemaining,
    expiringSoon: Boolean(rec.accessToken && !expired && minutesRemaining <= 30),
    lastError: rec.lastError,
    lastErrorAt: rec.lastErrorAt ?? null,
    authError: rec.lastError,
    persistedSource: rec.persistedSource ?? (configured ? "runtime" : "none"),
    feedSource,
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
  } else if (httpStatus === 401) {
    store.record.authStatus = "AUTH_ERROR";
  } else {
    store.record.authStatus = "AUTH_ERROR";
  }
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
  const offset = sig[sig.length - 1] & 0x0f;
  const bin =
    ((sig[offset] & 0x7f) << 24) |
    ((sig[offset + 1] & 0xff) << 16) |
    ((sig[offset + 2] & 0xff) << 8) |
    (sig[offset + 3] & 0xff);
  return String(bin % 1_000_000).padStart(6, "0");
}

function buildGrowwSdkHeaders(bearer: string): Record<string, string> {
  return {
    "x-request-id": crypto.randomUUID(),
    Authorization: `Bearer ${bearer}`,
    Accept: "application/json",
    "Content-Type": "application/json",
    "x-client-id": "growwapi",
    "x-client-platform": "growwapi-python-client",
    "x-client-platform-version": "1.5.0",
    "x-api-version": "1.0",
  };
}

/**
 * Mints a daily access token from Groww via POST https://api.groww.in/v1/token/api/access
 * and verifies Market Data API access exclusively via allowlisted market-data endpoints.
 */
export async function generateAndValidateGrowwToken(input: {
  apiKey?: string;
  apiSecret?: string;
  totpSecret?: string;
  accessToken?: string;
}): Promise<{ ok: boolean; message: string; status: UnifiedGrowwStatus }> {
  const store = getMemStore();
  const prev = store.record;
  const apiKey = (input.apiKey ?? prev.apiKey ?? "").trim();
  const apiSecret = (input.apiSecret ?? prev.apiSecret ?? "").trim();
  const totpSecret = (input.totpSecret ?? prev.totpSecret ?? "").trim();
  let accessToken = (input.accessToken ?? "").trim();

  if (!accessToken) {
    if (!apiKey || (!totpSecret && !apiSecret)) {
      const msg = "Both Groww API Key and Groww API Secret are required.";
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

    let res: Response;
    try {
      res = await fetch(tokenUrl, {
        method: "POST",
        headers: buildGrowwSdkHeaders(apiKey),
        body: JSON.stringify(bodyPayload),
        signal: AbortSignal.timeout(6000),
      });
    } catch (netErr) {
      const msg =
        netErr instanceof Error ? `Groww auth request failed: ${netErr.message}` : "Groww auth network error";
      recordGrowwFailure(msg);
      return { ok: false, message: msg, status: getUnifiedGrowwStatus() };
    }

    const json = (await res.json().catch(() => ({}))) as {
      token?: string;
      sessionName?: string;
      expiry?: string;
      payload?: { token?: string };
      error?: { displayMessage?: string; message?: string };
    };
    const mintedToken = String(json.token ?? json.payload?.token ?? "").trim();
    if (!res.ok || !mintedToken) {
      const rawErr =
        json.error?.displayMessage ||
        json.error?.message ||
        `Groww auth endpoint returned HTTP ${res.status}`;
      const suffix =
        !totpSecret && (res.status === 401 || res.status === 403)
          ? " — check API Key / API Secret and ensure daily API approval is enabled in Groww Cloud (Profile -> Settings -> Trading APIs)."
          : "";
      recordGrowwFailure(`${rawErr}${suffix}`, res.status);
      return {
        ok: false,
        message: getUnifiedGrowwStatus().lastError || rawErr,
        status: getUnifiedGrowwStatus(),
      };
    }
    accessToken = mintedToken;
    if (apiKey && (apiSecret || totpSecret)) {
      store.disconnected = false;
      store.record.apiKey = apiKey;
      store.record.apiSecret = apiSecret;
      store.record.totpSecret = totpSecret;
      store.record.tokenExpiry =
        extractGrowwJwtExpiryIso(accessToken) ?? (json.expiry ? String(json.expiry) : nextGrowwDailyExpiryIso());
      store.record.updatedAt = new Date().toISOString();
    }
  }

  // Decode strictly non-secret role/session info from JWT claims for actionable diagnostics
  let tokenRoles = "";
  try {
    const parts = accessToken.split(".");
    if (parts.length === 3) {
      const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      const pad = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
      const claims = JSON.parse(atob(pad)) as { sub?: unknown };
      const sub =
        typeof claims.sub === "string"
          ? (JSON.parse(claims.sub) as { role?: unknown })
          : (claims.sub as { role?: unknown } | undefined);
      if (typeof sub?.role === "string" && sub.role.trim()) {
        tokenRoles = sub.role.trim();
      }
    }
  } catch {
    // Non-fatal claim parse
  }

  // Verify token & market data eligibility using allowlisted read-only market-data endpoints
  // (Live Quote first, then year-qualified F&O Expiries; NEVER personal account/profile endpoints)
  const currentYear = new Date().getUTCFullYear();
  const probeUrls = [
    assertAllowedGrowwEndpoint(
      "https://api.groww.in/v1/live-data/quote?exchange=NSE&segment=CASH&trading_symbol=NIFTY",
    ),
    assertAllowedGrowwEndpoint(
      `https://api.groww.in/v1/historical/expiries?exchange=NSE&underlying_symbol=NIFTY&year=${currentYear}`,
    ),
  ];

  let anyProbeOk = false;
  let lastProbeStatus = 0;
  let lastProbeMsg = "";

  for (const probeUrl of probeUrls) {
    try {
      const probeRes = await fetch(probeUrl, {
        headers: buildGrowwSdkHeaders(accessToken),
        signal: AbortSignal.timeout(6000),
      });
      const probeBody = (await probeRes.json().catch(() => ({}))) as {
        status?: string;
        error?: { displayMessage?: string; message?: string };
      };
      if (probeRes.ok && probeBody.status !== "FAILURE") {
        anyProbeOk = true;
        break;
      }
      lastProbeStatus = probeRes.status;
      lastProbeMsg =
        probeBody.error?.displayMessage ||
        probeBody.error?.message ||
        `Groww Market Data verification failed (HTTP ${probeRes.status})`;
    } catch (probeErr) {
      lastProbeStatus = 502;
      lastProbeMsg =
        probeErr instanceof Error
          ? `Groww probe network error: ${probeErr.message}`
          : "Groww probe network error";
    }
  }

  if (!anyProbeOk) {
    const roleHint = tokenRoles ? ` [token roles: ${tokenRoles}]` : "";
    const detail =
      lastProbeStatus === 401 || lastProbeStatus === 403
        ? `Groww token authenticated${roleHint}, but Market Data returned HTTP ${lastProbeStatus} (${lastProbeMsg}). Enable Market Data API subscription/permissions on your Groww Cloud API key.`
        : lastProbeMsg;
    recordGrowwFailure(detail, lastProbeStatus);
    return {
      ok: false,
      message: getUnifiedGrowwStatus().lastError || detail,
      status: getUnifiedGrowwStatus(),
    };
  }

  const nowIso = new Date().toISOString();
  store.disconnected = false;
  store.record = {
    apiKey,
    apiSecret,
    totpSecret,
    accessToken,
    updatedAt: nowIso,
    validatedAt: nowIso,
    tokenExpiry: extractGrowwJwtExpiryIso(accessToken) ?? nextGrowwDailyExpiryIso(),
    lastMarketDataAt: nowIso,
    lastTickSymbol: "NIFTY",
    lastError: null,
    lastErrorAt: null,
    persistedSource: "runtime",
    authStatus: "CONNECTED",
    subscriptionStatus: "ACTIVE",
  };

  const persistedToDb = await persistGrowwRecord(store.record, "active");
  await notifyQuantEngineCredentials("groww_connect", store.record);

  return {
    ok: true,
    message: persistedToDb
      ? "Groww Market Data API authenticated & verified via allowlisted endpoint."
      : "Groww Market Data API authenticated (in-memory only; verify Supabase migration & service-role key for multi-instance persistence).",
    status: getUnifiedGrowwStatus(),
  };
}

export async function disconnectGrowwAccount(): Promise<UnifiedGrowwStatus> {
  const store = getMemStore();
  store.disconnected = true;
  store.record = emptyRecord();
  await persistGrowwRecord(store.record, "disconnected");
  await notifyQuantEngineDisconnect();
  return getUnifiedGrowwStatus();
}

async function persistGrowwRecord(
  rec: GrowwCredentialRecord,
  status: "active" | "disconnected",
): Promise<boolean> {
  try {
    const sb = tryGetServiceClient();
    if (!sb) return false;
    const enc = status === "active" ? await encryptGrowwPayload(JSON.stringify(rec)) : "";
    const { error } = await sb.from("broker_credentials").upsert(
      {
        provider: "groww",
        client_id: rec.apiKey ? `key:${maskGrowwSecret(rec.apiKey)}` : "groww",
        access_token_enc: enc,
        status,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "provider" },
    );
    if (error) {
      console.warn("[groww-token-store] Supabase persistence error:", error.message);
      return false;
    }
    if (status === "active") {
      rec.persistedSource = "database";
    }
    return true;
  } catch {
    return false;
  }
}

async function notifyQuantEngineCredentials(reason: string, rec: GrowwCredentialRecord) {
  const base = (readEnv("QUANT_ENGINE_URL") || readEnv("QUANT_BACKEND_URL") || "")
    .trim()
    .replace(/\/+$/, "");
  if (!base) return;
  try {
    await fetch(`${base}/api/groww/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: rec.apiKey || undefined,
        api_secret: rec.apiSecret || undefined,
        totp_secret: rec.totpSecret || undefined,
        access_token: rec.accessToken || undefined,
        reason,
      }),
    });
  } catch {
    // Best-effort sync to standalone FastAPI quant engine
  }
}

async function notifyQuantEngineDisconnect() {
  const base = (readEnv("QUANT_ENGINE_URL") || readEnv("QUANT_BACKEND_URL") || "")
    .trim()
    .replace(/\/+$/, "");
  if (!base) return;
  try {
    await fetch(`${base}/api/groww/disconnect`, { method: "POST" });
  } catch {
    // Best-effort sync
  }
}
