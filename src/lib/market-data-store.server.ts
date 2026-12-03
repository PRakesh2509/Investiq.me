/**
 * Canonical Server Store & Status State Machine for Authorized Market Data Providers.
 *
 * Primary provider is Groww Market Data API (`groww`, backed by `groww-token-store.server.ts`).
 * Optional alternative authorized market-data relays:
 *   - "groww"       : Official Groww Trade & Market Data API (primary)
 *   - "upstox"      : Upstox v2 API (optional alternative)
 *   - "custom_rest" : Any authorized external HTTPS / loopback market-data relay server
 *   - "none"        : No Market Data Provider configured / connected
 *
 * Security: Tokens/API keys stay strictly server-side, never logged in full, never returned plaintext.
 */

import { readEnv } from "./api-auth.server.ts";
import { getUnifiedGrowwStatus } from "./groww-token-store.server.ts";
import { tryGetServiceClient } from "../integrations/supabase/client.server.ts";

export type MarketDataProviderKind = "none" | "groww" | "upstox" | "custom_rest";

export interface MarketDataProviderStoreState {
  provider: MarketDataProviderKind;
  accessToken: string;
  apiKey: string;
  baseUrl: string;
  providerLabel: string;
  validatedAt: string | null;
  savedAt: string | null;
  lastTickAt: string | null;
  lastTickSymbol: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  disconnected: boolean;
  generation: number;
  persistedSource: "database" | "local_store" | "env" | "runtime" | "none";
  updatedAt: string | null;
  lastDbLoadedAt: number;
}

export interface MarketDataProviderStatus {
  provider: MarketDataProviderKind;
  providerLabel: string;
  connected: boolean;
  configured: boolean;
  status: "CONNECTED" | "DISCONNECTED";
  statusCode: "CONNECTED" | "DISCONNECTED" | "AUTH_REJECTED" | "NOT_CONFIGURED";
  maskedCredential: string | null;
  baseUrl: string | null;
  validatedAt: string | null;
  savedAt: string | null;
  lastTickAt: string | null;
  lastTickSymbol: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  persistedSource: "database" | "local_store" | "env" | "runtime" | "none";
  generation: number;
  capabilities: {
    liveQuotes: boolean;
    optionChain: boolean;
    historicalCandles: boolean;
  };
}

export type MarketDataReconnectListener = (info: {
  provider: MarketDataProviderKind;
  generation: number;
  reason: string;
}) => void | Promise<void>;

const DB_CACHE_TTL_MS = 10_000;
const BROKER_CREDENTIALS_TABLE = "broker_credentials";
const g = globalThis as unknown as {
  __MARKET_DATA_PROVIDER_STORE__?: MarketDataProviderStoreState;
  __MARKET_DATA_RECONNECT_LISTENERS__?: Set<MarketDataReconnectListener>;
  __MARKET_DATA_STORE_PATH__?: string;
};

function createEmptyMdStore(): MarketDataProviderStoreState {
  return {
    provider: "none",
    accessToken: "",
    apiKey: "",
    baseUrl: "",
    providerLabel: "Not Configured",
    validatedAt: null,
    savedAt: null,
    lastTickAt: null,
    lastTickSymbol: null,
    lastError: null,
    lastErrorAt: null,
    disconnected: false,
    generation: 1,
    persistedSource: "none",
    updatedAt: null,
    lastDbLoadedAt: 0,
  };
}

export function getMarketDataStoreState(): MarketDataProviderStoreState {
  if (!g.__MARKET_DATA_PROVIDER_STORE__) {
    g.__MARKET_DATA_PROVIDER_STORE__ = createEmptyMdStore();
  }
  return g.__MARKET_DATA_PROVIDER_STORE__;
}

function getListeners(): Set<MarketDataReconnectListener> {
  if (!g.__MARKET_DATA_RECONNECT_LISTENERS__) {
    g.__MARKET_DATA_RECONNECT_LISTENERS__ = new Set();
  }
  return g.__MARKET_DATA_RECONNECT_LISTENERS__;
}

export function subscribeMarketDataReconnect(listener: MarketDataReconnectListener): () => void {
  const set = getListeners();
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

export function maskSecret(raw: string | null | undefined): string | null {
  const clean = String(raw || "").trim();
  if (!clean) return null;
  if (clean.length <= 10) return "****";
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

export function sanitizeProviderUrl(rawUrl: string | undefined | null): string {
  const s = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!s) return "";
  try {
    const u = new URL(s);
    const isLocal =
      u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "::1";
    if (u.protocol === "https:" || (u.protocol === "http:" && isLocal)) {
      return u.toString().replace(/\/+$/, "");
    }
    return "";
  } catch {
    return "";
  }
}

function isNodeRuntime(): boolean {
  return typeof process !== "undefined" && Boolean(process.versions?.node);
}

function shouldSkipLocalSideEffects(pathMod: typeof import("node:path")): boolean {
  const isTest =
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.env.NODE_ENV === "test" ||
    process.execArgv.some((a) => a.includes("--test"));
  if (isTest && !g.__MARKET_DATA_STORE_PATH__ && !process.env.MARKET_DATA_STORE_PATH) {
    return true;
  }
  void pathMod;
  return false;
}

function getLocalMdStorePath(pathMod: typeof import("node:path")): string {
  if (g.__MARKET_DATA_STORE_PATH__) return g.__MARKET_DATA_STORE_PATH__;
  if (process.env.MARKET_DATA_STORE_PATH) return process.env.MARKET_DATA_STORE_PATH;
  return pathMod.join(process.cwd(), ".data", "market-data-provider.json");
}

function normalizeProviderKind(raw: string | undefined | null): MarketDataProviderKind {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "groww") return "groww";
  if (s === "upstox") return "upstox";
  if (s === "custom_rest" || s === "custom" || s === "truedata") return "custom_rest";
  return "none";
}

function defaultLabel(kind: MarketDataProviderKind): string {
  switch (kind) {
    case "groww":
      return "Groww Market Data API";
    case "upstox":
      return "Upstox v2 Authorized Feed";
    case "custom_rest":
      return "Authorized External Market Data Relay";
    default:
      return "Not Configured";
  }
}

interface PersistedMdPayload {
  v: 1;
  provider: MarketDataProviderKind;
  accessToken: string;
  apiKey: string;
  baseUrl: string;
  providerLabel: string;
  validatedAt: string | null;
  savedAt: string | null;
  disconnected: boolean;
  generation: number;
  updatedAt: string;
}

function applyMdEnvelope(
  env: Partial<PersistedMdPayload>,
  source: MarketDataProviderStoreState["persistedSource"],
): boolean {
  const store = getMarketDataStoreState();
  const incomingMs = env.updatedAt ? Date.parse(env.updatedAt) : 0;
  const curMs = store.updatedAt ? Date.parse(store.updatedAt) : 0;
  if (store.updatedAt && incomingMs > 0 && curMs > incomingMs) return false;

  const provider = normalizeProviderKind(env.provider);
  store.provider = env.disconnected ? "none" : provider;
  store.disconnected = Boolean(env.disconnected);
  store.accessToken = env.disconnected ? "" : String(env.accessToken || "").trim();
  store.apiKey = env.disconnected ? "" : String(env.apiKey || "").trim();
  store.baseUrl = env.disconnected ? "" : sanitizeProviderUrl(env.baseUrl);
  store.providerLabel = env.providerLabel || defaultLabel(store.provider);
  store.validatedAt = env.validatedAt ?? null;
  store.savedAt = env.savedAt ?? null;
  store.lastError = null;
  store.lastErrorAt = null;
  if (typeof env.generation === "number" && env.generation > store.generation) {
    store.generation = env.generation;
  }
  store.updatedAt = env.updatedAt ?? store.updatedAt;
  store.persistedSource = source;
  return true;
}

async function readNodeMdStore(): Promise<void> {
  if (!isNodeRuntime()) return;
  try {
    const fs = await import("node:fs");
    const path = await import("node:path");
    if (shouldSkipLocalSideEffects(path)) return;
    const file = getLocalMdStorePath(path);
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<PersistedMdPayload>;
    applyMdEnvelope(raw, "local_store");
  } catch {
    /* ignore corrupt/missing file */
  }
}

async function writeNodeMdStore(store: MarketDataProviderStoreState): Promise<boolean> {
  if (!isNodeRuntime()) return true;
  try {
    const fs = await import("node:fs");
    const path = await import("node:path");
    if (shouldSkipLocalSideEffects(path)) return true;
    const file = getLocalMdStorePath(path);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const body: PersistedMdPayload = {
      v: 1,
      provider: store.provider,
      accessToken: store.accessToken,
      apiKey: store.apiKey,
      baseUrl: store.baseUrl,
      providerLabel: store.providerLabel,
      validatedAt: store.validatedAt,
      savedAt: store.savedAt,
      disconnected: store.disconnected,
      generation: store.generation,
      updatedAt: store.updatedAt || new Date().toISOString(),
    };
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(body, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

async function readSupabaseMdStore(): Promise<void> {
  const sb = tryGetServiceClient();
  if (!sb) return;
  try {
    const { data, error } = await (sb as unknown as { from: (t: string) => any })
      .from(BROKER_CREDENTIALS_TABLE)
      .select("client_id, access_token_enc, status, updated_at")
      .eq("provider", "market_data")
      .maybeSingle();
    if (error || !data) return;
    const rawEnc = String(data.access_token_enc || "");
    if (!rawEnc) return;
    let parsed: Partial<PersistedMdPayload> | null = null;
    try {
      parsed = JSON.parse(rawEnc) as Partial<PersistedMdPayload>;
    } catch {
      return;
    }
    if (parsed) {
      applyMdEnvelope(
        {
          ...parsed,
          disconnected: data.status === "disconnected" || parsed.disconnected,
          updatedAt: data.updated_at || parsed.updatedAt,
        },
        "database",
      );
    }
  } catch {
    /* table optional */
  }
}

async function writeSupabaseMdStore(store: MarketDataProviderStoreState): Promise<boolean> {
  const sb = tryGetServiceClient();
  if (!sb) return false;
  try {
    const payload: PersistedMdPayload = {
      v: 1,
      provider: store.provider,
      accessToken: store.accessToken,
      apiKey: store.apiKey,
      baseUrl: store.baseUrl,
      providerLabel: store.providerLabel,
      validatedAt: store.validatedAt,
      savedAt: store.savedAt,
      disconnected: store.disconnected,
      generation: store.generation,
      updatedAt: store.updatedAt || new Date().toISOString(),
    };
    const { error } = await (sb as unknown as { from: (t: string) => any })
      .from(BROKER_CREDENTIALS_TABLE)
      .upsert(
        {
          provider: "market_data",
          client_id: store.provider,
          access_token_enc: JSON.stringify(payload),
          status: store.disconnected ? "disconnected" : "active",
          updated_at: payload.updatedAt,
        },
        { onConflict: "provider" },
      );
    return !error;
  } catch {
    return false;
  }
}

function seedMdFromEnv(): void {
  const store = getMarketDataStoreState();
  if (store.disconnected || store.provider !== "none") return;

  const envKind = normalizeProviderKind(readEnv("MARKET_DATA_PROVIDER"));
  if (envKind === "upstox") {
    const tok = (readEnv("UPSTOX_ACCESS_TOKEN") || "").trim();
    if (!tok) return;
    store.provider = "upstox";
    store.accessToken = tok;
    store.providerLabel = defaultLabel("upstox");
    store.persistedSource = "env";
    return;
  }
  if (envKind === "custom_rest") {
    const baseUrl = sanitizeProviderUrl(readEnv("MARKET_DATA_FEED_URL"));
    if (!baseUrl) return;
    store.provider = "custom_rest";
    store.baseUrl = baseUrl;
    store.apiKey = (readEnv("MARKET_DATA_API_KEY") || "").trim();
    store.providerLabel = readEnv("MARKET_DATA_PROVIDER_LABEL")?.trim() || defaultLabel("custom_rest");
    store.persistedSource = "env";
    return;
  }
  if (envKind === "groww") {
    store.provider = "groww";
    store.providerLabel = defaultLabel("groww");
    store.persistedSource = "env";
  }
}

export async function ensureMarketDataProviderLoaded(
  forceRefresh = false,
): Promise<MarketDataProviderStoreState> {
  const store = getMarketDataStoreState();
  const now = Date.now();
  if (forceRefresh || now - store.lastDbLoadedAt > DB_CACHE_TTL_MS) {
    store.lastDbLoadedAt = now;
    await readNodeMdStore();
    await readSupabaseMdStore();
  }
  seedMdFromEnv();
  return store;
}

export function setRuntimeMarketDataProvider(config: {
  provider: MarketDataProviderKind;
  accessToken?: string;
  apiKey?: string;
  baseUrl?: string;
  providerLabel?: string;
  validatedAt?: string | null;
} | null): void {
  const store = getMarketDataStoreState();
  const nowIso = new Date().toISOString();
  if (!config || config.provider === "none") {
    store.provider = "none";
    store.accessToken = "";
    store.apiKey = "";
    store.baseUrl = "";
    store.providerLabel = defaultLabel("none");
    store.validatedAt = null;
    store.lastError = null;
    store.lastErrorAt = null;
    store.disconnected = Boolean(config === null);
    store.persistedSource = "runtime";
    store.generation += 1;
    store.updatedAt = nowIso;
    return;
  }
  store.provider = config.provider;
  store.accessToken = (config.accessToken || "").trim();
  store.apiKey = (config.apiKey || "").trim();
  store.baseUrl = sanitizeProviderUrl(config.baseUrl);
  store.providerLabel = config.providerLabel?.trim() || defaultLabel(config.provider);
  store.validatedAt = config.validatedAt ?? store.validatedAt ?? nowIso;
  store.lastError = null;
  store.lastErrorAt = null;
  store.disconnected = false;
  store.persistedSource = "runtime";
  store.generation += 1;
  store.updatedAt = nowIso;
}

export async function saveMarketDataProviderConfig(params: {
  provider: MarketDataProviderKind;
  accessToken?: string;
  apiKey?: string;
  baseUrl?: string;
  providerLabel?: string;
  validatedAt?: string | null;
}): Promise<{ localSaved: boolean; dbSaved: boolean }> {
  const store = getMarketDataStoreState();
  const nowIso = new Date().toISOString();
  store.provider = params.provider;
  store.accessToken = (params.accessToken || "").trim();
  store.apiKey = (params.apiKey || "").trim();
  store.baseUrl = sanitizeProviderUrl(params.baseUrl);
  store.providerLabel = params.providerLabel?.trim() || defaultLabel(params.provider);
  store.validatedAt = params.validatedAt ?? nowIso;
  store.savedAt = nowIso;
  store.lastError = null;
  store.lastErrorAt = null;
  store.disconnected = params.provider === "none";
  store.generation += 1;
  store.updatedAt = nowIso;
  store.lastDbLoadedAt = Date.now();

  const localSaved = await writeNodeMdStore(store);
  const dbSaved = await writeSupabaseMdStore(store);
  store.persistedSource = dbSaved ? "database" : localSaved && isNodeRuntime() ? "local_store" : "runtime";

  for (const fn of getListeners()) {
    try {
      await fn({ provider: store.provider, generation: store.generation, reason: "provider_saved" });
    } catch {
      /* ignore listener errors */
    }
  }

  const quantUrl = readEnv("QUANT_BACKEND_URL")?.trim().replace(/\/+$/, "");
  if (quantUrl) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 1800) : null;
    try {
      await fetch(`${quantUrl}/api/quant/reload-credentials`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(readEnv("CRON_SECRET") ? { "x-cron-secret": readEnv("CRON_SECRET")! } : {}),
        },
        body: JSON.stringify({
          reason: "market_data_provider_updated",
          provider: store.provider,
          generation: store.generation,
        }),
        signal: controller?.signal,
      }).catch(() => {});
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return { localSaved, dbSaved };
}

export async function clearMarketDataProviderConfig(): Promise<{
  localSaved: boolean;
  dbSaved: boolean;
}> {
  return saveMarketDataProviderConfig({ provider: "none", validatedAt: null });
}

export function recordMarketDataTick(symbol?: string, atIso?: string): void {
  const store = getMarketDataStoreState();
  store.lastTickAt = atIso || new Date().toISOString();
  if (symbol) store.lastTickSymbol = symbol;
  store.lastError = null;
  store.lastErrorAt = null;
}

export function recordMarketDataError(reason: string): void {
  const store = getMarketDataStoreState();
  store.lastError = reason.trim().slice(0, 240);
  store.lastErrorAt = new Date().toISOString();
}

export function clearMarketDataError(): void {
  const store = getMarketDataStoreState();
  store.lastError = null;
  store.lastErrorAt = null;
}

/**
 * Resolve effective Market Data Provider.
 * Prefers configured alternative provider (`upstox` / `custom_rest`) when explicitly active,
 * otherwise routes through Groww Market Data API (`groww`) as primary provider.
 */
export function resolveActiveMarketDataProvider(): MarketDataProviderKind {
  const store = getMarketDataStoreState();
  if (store.provider === "upstox" && store.accessToken && !store.disconnected) return "upstox";
  if (store.provider === "custom_rest" && store.baseUrl && !store.disconnected) return "custom_rest";
  const groww = getUnifiedGrowwStatus();
  if (groww.connected && !groww.isExpired) return "groww";
  if (store.provider === "groww" && !store.disconnected) return "groww";
  if (groww.configured) return "groww";
  return "none";
}

export function getMarketDataProviderStatus(): MarketDataProviderStatus {
  const store = getMarketDataStoreState();
  const activeKind = resolveActiveMarketDataProvider();
  const groww = getUnifiedGrowwStatus();

  if (activeKind === "upstox") {
    const hasAuthErr = Boolean(store.lastError && /expired|401|403|unauthorized/i.test(store.lastError));
    const connected = !hasAuthErr && Boolean(store.accessToken);
    return {
      provider: "upstox",
      providerLabel: store.providerLabel || defaultLabel("upstox"),
      connected,
      configured: true,
      status: connected ? "CONNECTED" : "DISCONNECTED",
      statusCode: connected ? "CONNECTED" : "AUTH_REJECTED",
      maskedCredential: maskSecret(store.accessToken),
      baseUrl: "https://api.upstox.com",
      validatedAt: store.validatedAt,
      savedAt: store.savedAt,
      lastTickAt: store.lastTickAt,
      lastTickSymbol: store.lastTickSymbol,
      lastError: store.lastError,
      lastErrorAt: store.lastErrorAt,
      persistedSource: store.persistedSource,
      generation: store.generation,
      capabilities: { liveQuotes: connected, optionChain: connected, historicalCandles: connected },
    };
  }

  if (activeKind === "custom_rest") {
    const hasErr = Boolean(store.lastError && /401|403|unreachable|failed/i.test(store.lastError));
    const connected = !hasErr && Boolean(store.baseUrl);
    return {
      provider: "custom_rest",
      providerLabel: store.providerLabel || defaultLabel("custom_rest"),
      connected,
      configured: true,
      status: connected ? "CONNECTED" : "DISCONNECTED",
      statusCode: connected ? "CONNECTED" : "DISCONNECTED",
      maskedCredential: maskSecret(store.apiKey || store.accessToken),
      baseUrl: store.baseUrl || null,
      validatedAt: store.validatedAt,
      savedAt: store.savedAt,
      lastTickAt: store.lastTickAt,
      lastTickSymbol: store.lastTickSymbol,
      lastError: store.lastError,
      lastErrorAt: store.lastErrorAt,
      persistedSource: store.persistedSource,
      generation: store.generation,
      capabilities: { liveQuotes: connected, optionChain: connected, historicalCandles: connected },
    };
  }

  if (activeKind === "groww") {
    const connected = groww.connected && !groww.isExpired;
    return {
      provider: "groww",
      providerLabel: defaultLabel("groww"),
      connected,
      configured: groww.configured,
      status: connected ? "CONNECTED" : "DISCONNECTED",
      statusCode: connected
        ? "CONNECTED"
        : groww.isExpired || groww.statusCode === "AUTH_REJECTED" || groww.statusCode === "APPROVAL_REQUIRED"
          ? "AUTH_REJECTED"
          : groww.configured
            ? "DISCONNECTED"
            : "NOT_CONFIGURED",
      maskedCredential: groww.maskedApiKey || groww.maskedToken,
      baseUrl: "https://api.groww.in",
      validatedAt: groww.validatedAt,
      savedAt: groww.savedAt,
      lastTickAt: groww.lastMarketDataAt || store.lastTickAt,
      lastTickSymbol: groww.lastTickSymbol || store.lastTickSymbol,
      lastError: groww.lastError || store.lastError,
      lastErrorAt: groww.lastErrorAt || store.lastErrorAt,
      persistedSource: groww.persistedSource,
      generation: store.generation,
      capabilities: {
        liveQuotes: connected && groww.marketDataSubscriptionActive,
        optionChain: connected && groww.marketDataSubscriptionActive,
        historicalCandles: connected && groww.marketDataSubscriptionActive,
      },
    };
  }

  const notice =
    store.lastError ||
    groww.lastError ||
    "Groww Market Data API not connected. Configure credentials in Admin Panel -> Groww Connection.";

  return {
    provider: "none",
    providerLabel: store.providerLabel !== "Not Configured" ? store.providerLabel : "Not Configured",
    connected: false,
    configured: false,
    status: "DISCONNECTED",
    statusCode: "NOT_CONFIGURED",
    maskedCredential: null,
    baseUrl: null,
    validatedAt: store.validatedAt,
    savedAt: store.savedAt,
    lastTickAt: store.lastTickAt,
    lastTickSymbol: store.lastTickSymbol,
    lastError: notice,
    lastErrorAt: store.lastErrorAt,
    persistedSource: store.persistedSource,
    generation: store.generation,
    capabilities: { liveQuotes: false, optionChain: false, historicalCandles: false },
  };
}
