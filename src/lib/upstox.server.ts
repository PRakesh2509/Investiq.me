/**
 * Authorized Upstox Market Data API v2/v3 Client — Strict Market-Data-Only Scope.
 *
 * Enforces `assertAllowedUpstoxEndpoint(...)` on EVERY HTTP call so zero personal profile,
 * holdings, positions, funds, margin, or order endpoints can ever be called.
 *
 * Supports:
 *   - Quotes / Depth (`GET /v2/market-quote/quotes` — single & batch up to 500 keys)
 *   - LTP (`GET /v2/market-quote/ltp`)
 *   - Historical & Intraday Candles V3 (`1m`, `5m`, `15m`, `30m`, `1h`, `1d`) with V2 fallback
 *   - Option Contracts & Expiries (`GET /v2/option/contract`)
 *   - Option Chain (`GET /v2/option/chain`)
 *   - Instrument Search (`GET /v2/search/instruments`)
 *   - WebSocket Market Feed Authorization (`GET /v3/feed/market-data-feed/authorize`)
 */
import {
  TtlCache,
  fetchWithRetry,
  isMarketOpenAt,
  isValidExpiry,
  isValidInstrumentKey,
  safeErrorMessage,
} from "./provider-utils.ts";
import {
  aggregateBars,
  parseUpstoxChain,
  parseUpstoxContractMeta,
  parseUpstoxFeedUri,
  parseUpstoxSearch,
  upstoxErrorDetail,
  type OhlcBar,
  type UpstoxSideRaw,
} from "./provider-parsers.ts";
import { assertAllowedUpstoxEndpoint } from "./upstox-allowlist.ts";
import {
  confirmAndHandleUpstoxAuthFailure,
  ensureUpstoxCredentialsLoaded,
  getUpstoxCredentialsInternal,
  probeUpstoxMarketDataToken,
  recordUpstoxMarketDataSuccess,
} from "./upstox-token-store.server.ts";

const BASE = "https://api.upstox.com";

export type UpstoxCredentials = {
  clientId: string;
  clientSecret: string;
};

export class MissingEnvError extends Error {
  missing: string[];
  constructor(missing: string[]) {
    super(
      `Missing Upstox credentials (${missing.join(", ")}). Configure them in Admin Panel -> Upstox Connection or deployment secrets.`,
    );
    this.missing = missing;
  }
}

/** Thrown when Upstox rejects the configured access token. */
export class UpstoxAuthError extends Error {
  tokenExpired = true as const;
  statusCode: number;
  constructor(message = TOKEN_EXPIRED_MESSAGE, statusCode = 401) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** Reads OAuth app credentials from backend environment or token store. */
export function readUpstoxCredentials(requireSecret = true): UpstoxCredentials {
  const rec = getUpstoxCredentialsInternal();
  const clientId =
    rec?.apiKey || process.env["UPSTOX_API_KEY"] || process.env["UPSTOX_CLIENT_ID"] || "";
  const clientSecret =
    rec?.apiSecret || process.env["UPSTOX_API_SECRET"] || process.env["UPSTOX_CLIENT_SECRET"] || "";

  const missing: string[] = [];
  if (!clientId) missing.push("UPSTOX_API_KEY");
  if (requireSecret && !clientSecret) missing.push("UPSTOX_API_SECRET");
  if (missing.length) throw new MissingEnvError(missing);

  return { clientId, clientSecret };
}

export const TOKEN_EXPIRED_MESSAGE =
  "Upstox Access Token has expired (daily tokens reset at 03:30 AM IST). Renew or paste a 1-year Analytics Token in Admin Panel.";

/** Resolves the active Upstox Bearer token from the canonical store or environment. */
export async function resolveUpstoxAccessToken(explicitToken?: string): Promise<string> {
  if (explicitToken && explicitToken.trim()) return explicitToken.trim();
  await ensureUpstoxCredentialsLoaded();
  const rec = getUpstoxCredentialsInternal();
  const tok =
    rec?.accessToken ||
    process.env["UPSTOX_ANALYTICS_TOKEN"] ||
    process.env["UPSTOX_ACCESS_TOKEN"] ||
    "";
  if (!tok.trim()) throw new MissingEnvError(["UPSTOX_ACCESS_TOKEN"]);
  return tok.trim();
}

export function getAccessToken(): string {
  const rec = getUpstoxCredentialsInternal();
  const token =
    rec?.accessToken ||
    process.env["UPSTOX_ANALYTICS_TOKEN"] ||
    process.env["UPSTOX_ACCESS_TOKEN"] ||
    "";
  if (!token.trim()) throw new MissingEnvError(["UPSTOX_ACCESS_TOKEN"]);
  return token.trim();
}

export async function upstoxGet(path: string, accessToken: string): Promise<unknown> {
  const fullUrl = `${BASE}${path}`;
  assertAllowedUpstoxEndpoint(fullUrl);
  const res = await fetchWithRetry(
    fullUrl,
    {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
    },
    { timeoutMs: 8000, retries: 2 },
  );
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    const detail = safeErrorMessage(upstoxErrorDetail(json, text.slice(0, 200)), "unknown error", [
      accessToken,
    ]);
    if (res.status === 401 || res.status === 403) {
      const msg =
        res.status === 401 ? `${TOKEN_EXPIRED_MESSAGE} (${detail})` : `Upstox API 403: ${detail}`;
      const confirmedInvalid = await confirmAndHandleUpstoxAuthFailure(
        res.status,
        msg,
        accessToken,
      );
      if (confirmedInvalid) {
        throw new UpstoxAuthError(msg, res.status);
      }
      throw new Error(msg);
    }
    throw new Error(`Upstox API ${res.status}: ${detail}`);
  }
  recordUpstoxMarketDataSuccess();
  return json;
}

/* ------------------------------- Underlyings ------------------------------ */

export type Underlying = {
  key: string;
  label: string;
  segment: "INDEX" | "EQ";
  name?: string;
};

export const INDEX_UNDERLYINGS: Underlying[] = [
  { key: "NSE_INDEX|Nifty 50", label: "NIFTY", segment: "INDEX", name: "Nifty 50" },
  { key: "NSE_INDEX|Nifty Bank", label: "BANKNIFTY", segment: "INDEX", name: "Bank Nifty" },
  { key: "NSE_INDEX|Nifty Fin Service", label: "FINNIFTY", segment: "INDEX", name: "Fin Nifty" },
  {
    key: "NSE_INDEX|NIFTY MID SELECT",
    label: "MIDCPNIFTY",
    segment: "INDEX",
    name: "Midcap Nifty",
  },
  { key: "BSE_INDEX|SENSEX", label: "SENSEX", segment: "INDEX", name: "Sensex" },
  { key: "BSE_INDEX|BANKEX", label: "BANKEX", segment: "INDEX", name: "Bankex" },
];

export const UPSTOX_INDEX_KEY_MAP: Record<string, string> = {
  NIFTY: "NSE_INDEX|Nifty 50",
  NIFTY50: "NSE_INDEX|Nifty 50",
  "NIFTY 50": "NSE_INDEX|Nifty 50",
  BANKNIFTY: "NSE_INDEX|Nifty Bank",
  "BANK NIFTY": "NSE_INDEX|Nifty Bank",
  "NIFTY BANK": "NSE_INDEX|Nifty Bank",
  FINNIFTY: "NSE_INDEX|Nifty Fin Service",
  "FIN NIFTY": "NSE_INDEX|Nifty Fin Service",
  "NIFTY FIN SERVICE": "NSE_INDEX|Nifty Fin Service",
  MIDCPNIFTY: "NSE_INDEX|NIFTY MID SELECT",
  "MIDCAP NIFTY": "NSE_INDEX|NIFTY MID SELECT",
  "NIFTY MID SELECT": "NSE_INDEX|NIFTY MID SELECT",
  SENSEX: "BSE_INDEX|SENSEX",
  BANKEX: "BSE_INDEX|BANKEX",
  INDIAVIX: "NSE_INDEX|India VIX",
  "INDIA VIX": "NSE_INDEX|India VIX",
};

/** Verified NSE ISIN keys embedded for instant zero-lookup quote batching. */
const KNOWN_NSE_EQUITY_KEYS: Record<string, string> = {
  RELIANCE: "NSE_EQ|INE002A01018",
  TCS: "NSE_EQ|INE467B01029",
  INFY: "NSE_EQ|INE009A01021",
  HDFCBANK: "NSE_EQ|INE040A01034",
  TATAMOTORS: "NSE_EQ|INE155A01022",
  ICICIBANK: "NSE_EQ|INE090A01021",
  SBIN: "NSE_EQ|INE062A01020",
  BHARTIARTL: "NSE_EQ|INE397D01024",
  ITC: "NSE_EQ|INE154A01025",
  ADANIENT: "NSE_EQ|INE423A01024",
};

export function toCleanUpstoxSymbol(raw: string): string {
  const s = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/^\^/, "")
    .replace(/\.NS$/i, "")
    .replace(/\.BO$/i, "");
  if (s === "NIFTY 50" || s === "NIFTY50") return "NIFTY";
  if (s === "BANK NIFTY" || s === "NIFTY BANK") return "BANKNIFTY";
  if (s === "FIN NIFTY" || s === "NIFTY FIN SERVICE") return "FINNIFTY";
  if (s === "MIDCAP NIFTY" || s === "NIFTY MID SELECT") return "MIDCPNIFTY";
  return s;
}

/** Input guard for HTTP handlers: throws a RangeError (map to 400) on malformed keys. */
export function assertInstrumentKey(value: string): string {
  if (!isValidInstrumentKey(value)) throw new RangeError("invalid instrument_key");
  return value;
}

export function assertExpiry(value: string): string {
  if (!isValidExpiry(value)) throw new RangeError("invalid expiry (expected YYYY-MM-DD)");
  return value;
}

const expiryCache = new TtlCache<string[]>(40);
const lotSizeCache = new TtlCache<number>(60);
const futuresKeyCache = new TtlCache<{ key: string; symbol: string; expiry: string }>(60);
const futuresQuoteCache = new TtlCache<Record<string, unknown>>(60);
const chainCache = new TtlCache<OptionChain>(40);
const searchCache = new TtlCache<Underlying[]>(200);
const resolvedKeyCache = new TtlCache<string>(400);
const EXPIRY_TTL_MS = 5 * 60_000;
const CHAIN_TTL_MS = 10_000;
const SEARCH_TTL_MS = 10 * 60_000;
const KEY_CACHE_TTL_MS = 12 * 3600_000;
const CHAIN_STALE_MS = 2 * 60_000;

export function getCachedUpstoxLotSize(instrumentKeyOrSymbol: string): number | null {
  const key = instrumentKeyOrSymbol.trim();
  const byKey = lotSizeCache.get(key, KEY_CACHE_TTL_MS);
  if (byKey && byKey > 0) return byKey;
  const clean = toCleanUpstoxSymbol(key.includes("|") ? key.split("|")[1] || key : key);
  const bySym = lotSizeCache.get(clean, KEY_CACHE_TTL_MS);
  return bySym && bySym > 0 ? bySym : null;
}

/* --------------------------------- Expiries -------------------------------- */

export async function fetchExpiries(instrumentKey: string, accessToken?: string) {
  assertInstrumentKey(instrumentKey);
  const tok = await resolveUpstoxAccessToken(accessToken);
  const hit = expiryCache.get(instrumentKey, EXPIRY_TTL_MS);
  if (hit) return hit;
  try {
    const json = await upstoxGet(
      `/v2/option/contract?instrument_key=${encodeURIComponent(instrumentKey)}`,
      tok,
    );
    const meta = parseUpstoxContractMeta(json);
    if (meta.lotSize && meta.lotSize > 0) {
      lotSizeCache.set(instrumentKey, meta.lotSize);
      const clean = toCleanUpstoxSymbol(
        instrumentKey.includes("|") ? instrumentKey.split("|")[1] || instrumentKey : instrumentKey,
      );
      if (clean) lotSizeCache.set(clean, meta.lotSize);
    }
    expiryCache.set(instrumentKey, meta.expiries);
    return meta.expiries;
  } catch (e) {
    const stale = expiryCache.getStale(instrumentKey);
    if (stale && !(e instanceof UpstoxAuthError)) return stale.value;
    throw e;
  }
}

export interface UpstoxFuturesQuoteResult {
  available: boolean;
  reason?: string;
  futuresKey?: string;
  contractSymbol?: string;
  expiry?: string;
  futuresLtp?: number;
  prevClose?: number;
  oi?: number;
  volume?: number;
  basis?: number;
  basisPct?: number;
  buildup?: string;
  source?: string;
}

/**
 * Discovers the active near-month NSE/BSE Futures contract via Upstox instrument search
 * (`/v2/search/instruments`) and retrieves its real quote (`/v2/market-quote/quotes`).
 * Returns `available: false` cleanly if unavailable or unsupported by plan.
 */
export async function fetchUpstoxNearestFuturesQuote(
  underlyingSymbol: string,
  spotPrice: number,
  accessToken?: string,
): Promise<UpstoxFuturesQuoteResult> {
  const clean = toCleanUpstoxSymbol(underlyingSymbol);
  const cacheKey = `FUT:${clean}`;
  const cachedQuote = futuresQuoteCache.get(cacheKey, CHAIN_TTL_MS) as
    | UpstoxFuturesQuoteResult
    | undefined;
  if (cachedQuote) return cachedQuote;

  let tok = "";
  try {
    tok = await resolveUpstoxAccessToken(accessToken);
  } catch {
    return { available: false, reason: "Upstox token unavailable for futures discovery." };
  }

  try {
    let meta = futuresKeyCache.get(clean, 6 * 3600_000);
    if (!meta) {
      const exchange = clean === "SENSEX" || clean === "BANKEX" ? "BSE" : "NSE";
      const searchJson = await upstoxGet(
        `/v2/search/instruments?query=${encodeURIComponent(clean)}&exchanges=${exchange}&segments=FO`,
        tok,
      );
      const rows = parseUpstoxSearch(searchJson).filter((r) => {
        const instType = String(r.instrument_type ?? "").toUpperCase();
        const tsym = String(r.trading_symbol ?? r.name ?? "").toUpperCase();
        return (
          (instType === "FUT" ||
            instType === "FUTIDX" ||
            instType === "FUTSTK" ||
            tsym.includes(" FUT")) &&
          tsym.startsWith(clean) &&
          r.instrument_key
        );
      });
      const todayIso = new Date().toISOString().slice(0, 10);
      const sorted = rows
        .map((r) => {
          const expRaw = String((r as Record<string, unknown>).expiry ?? "").slice(0, 10);
          return {
            key: String(r.instrument_key),
            symbol: String(r.trading_symbol ?? clean),
            expiry: expRaw && expRaw.length >= 10 ? expRaw : "9999-12-31",
          };
        })
        .filter((r) => r.expiry >= todayIso)
        .sort((a, b) => a.expiry.localeCompare(b.expiry));

      if (!sorted.length) {
        return {
          available: false,
          reason: `No active near-month futures contract returned by Upstox /v2/search/instruments for ${clean}.`,
        };
      }
      meta = sorted[0];
      futuresKeyCache.set(clean, meta);
    }

    const q = await fetchUpstoxQuote(meta.key, tok);
    if (!q || !(q.price > 0)) {
      return {
        available: false,
        reason: `Upstox returned empty quote for ${meta.symbol} (${meta.key}).`,
      };
    }
    const basis = spotPrice > 0 ? +(q.price - spotPrice).toFixed(2) : undefined;
    const basisPct =
      spotPrice > 0 && basis !== undefined ? +((basis / spotPrice) * 100).toFixed(3) : undefined;
    const pxChg = q.change;
    const buildup = pxChg > 0 ? "POSITIVE_DRIFT" : pxChg < 0 ? "NEGATIVE_DRIFT" : "FLAT";

    const out: UpstoxFuturesQuoteResult = {
      available: true,
      futuresKey: meta.key,
      contractSymbol: meta.symbol,
      expiry: meta.expiry === "9999-12-31" ? undefined : meta.expiry,
      futuresLtp: +q.price.toFixed(2),
      prevClose: q.prevClose,
      oi: q.oi,
      volume: q.volume,
      basis,
      basisPct,
      buildup,
      source: "upstox_futures_v2",
    };
    futuresQuoteCache.set(cacheKey, out as unknown as Record<string, unknown>);
    return out;
  } catch (e) {
    return {
      available: false,
      reason:
        e instanceof Error ? e.message : "Upstox futures lookup unavailable on current API plan.",
    };
  }
}

/* ------------------------------- Option chain ------------------------------ */

export type OptionSide = {
  instrumentKey: string;
  ltp: number;
  close: number;
  volume: number;
  oi: number;
  prevOi: number;
  oiChange: number;
  bid: number;
  bidQty: number;
  ask: number;
  askQty: number;
  iv: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
};

export type OptionRow = {
  strike: number;
  call: OptionSide;
  put: OptionSide;
};

export type OptionChain = {
  underlyingKey: string;
  expiry: string;
  spot: number;
  atmStrike: number;
  pcr: number;
  maxPain: number;
  totalCallOi: number;
  totalPutOi: number;
  rows: OptionRow[];
  generatedAt: number;
  dataSource?: string;
  isSimulated?: boolean;
  stale?: boolean;
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);

function side(raw: UpstoxSideRaw | undefined): OptionSide {
  const md = raw?.market_data;
  const gk = raw?.option_greeks;
  const oi = num(md?.oi);
  const prevOi = num(md?.prev_oi);
  return {
    instrumentKey: raw?.instrument_key ?? "",
    ltp: num(md?.ltp),
    close: num(md?.close_price),
    volume: num(md?.volume),
    oi,
    prevOi,
    oiChange: oi - prevOi,
    bid: num(md?.bid_price),
    bidQty: num(md?.bid_qty),
    ask: num(md?.ask_price),
    askQty: num(md?.ask_qty),
    iv: num(gk?.iv),
    delta: num(gk?.delta),
    gamma: num(gk?.gamma),
    theta: num(gk?.theta),
    vega: num(gk?.vega),
  };
}

/** Total intrinsic loss to option writers if expiry settles at `strike`. */
function painAt(rows: OptionRow[], strike: number) {
  let pain = 0;
  for (const r of rows) {
    if (strike > r.strike) pain += (strike - r.strike) * r.call.oi;
    if (strike < r.strike) pain += (r.strike - strike) * r.put.oi;
  }
  return pain;
}

export async function fetchOptionChain(
  instrumentKey: string,
  expiry: string,
  accessToken?: string,
): Promise<OptionChain> {
  assertInstrumentKey(instrumentKey);
  assertExpiry(expiry);
  const tok = await resolveUpstoxAccessToken(accessToken);
  const cacheKey = `${instrumentKey}|${expiry}`;
  const hit = chainCache.get(cacheKey, CHAIN_TTL_MS);
  if (hit) return hit;

  try {
    const json = await upstoxGet(
      `/v2/option/chain?instrument_key=${encodeURIComponent(instrumentKey)}&expiry_date=${encodeURIComponent(expiry)}`,
      tok,
    );
    const raw = parseUpstoxChain(json);
    const rows: OptionRow[] = raw
      .map((r) => ({
        strike: num(r.strike_price),
        call: side(r.call_options),
        put: side(r.put_options),
      }))
      .filter((r) => r.strike > 0)
      .filter((r) => !(r.call.bid > 0 && r.call.ask > 0 && r.call.bid > r.call.ask))
      .filter((r) => !(r.put.bid > 0 && r.put.ask > 0 && r.put.bid > r.put.ask))
      .sort((a, b) => a.strike - b.strike);

    const spot = num(raw[0]?.underlying_spot_price);
    const totalCallOi = rows.reduce((s, r) => s + r.call.oi, 0);
    const totalPutOi = rows.reduce((s, r) => s + r.put.oi, 0);

    let atmStrike = 0;
    let bestDist = Infinity;
    for (const r of rows) {
      const d = Math.abs(r.strike - spot);
      if (d < bestDist) {
        bestDist = d;
        atmStrike = r.strike;
      }
    }

    let maxPain = 0;
    let minPain = Infinity;
    for (const r of rows) {
      const p = painAt(rows, r.strike);
      if (p < minPain) {
        minPain = p;
        maxPain = r.strike;
      }
    }

    const chain: OptionChain = {
      underlyingKey: instrumentKey,
      expiry,
      spot,
      atmStrike,
      pcr: totalCallOi > 0 ? Number((totalPutOi / totalCallOi).toFixed(2)) : 0,
      maxPain,
      totalCallOi,
      totalPutOi,
      rows,
      generatedAt: Date.now(),
      dataSource: "upstox",
      isSimulated: false,
    };
    chainCache.set(cacheKey, chain);
    return chain;
  } catch (e) {
    const stale = chainCache.getStale(cacheKey, CHAIN_STALE_MS);
    if (stale && !(e instanceof UpstoxAuthError)) return { ...stale.value, stale: true };
    throw e;
  }
}

/* ---------------------------- Market feed (WS) ---------------------------- */

/** Returns a short-lived, pre-authorized websocket URI for the Upstox Market Data Feed v3. */
export async function fetchMarketFeedUri(accessToken?: string): Promise<string> {
  const tok = await resolveUpstoxAccessToken(accessToken);
  const json = await upstoxGet("/v3/feed/market-data-feed/authorize", tok);
  const uri = parseUpstoxFeedUri(json);
  if (!uri) throw new Error("Upstox did not return an authorized feed URI");
  return uri;
}

/* --------------------------------- Search --------------------------------- */

export async function searchUnderlyings(
  query: string,
  accessToken?: string,
): Promise<Underlying[]> {
  const q = query
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9 &._-]/g, "")
    .slice(0, 40);
  const indices = INDEX_UNDERLYINGS.filter(
    (u) =>
      !q ||
      u.label.includes(q) ||
      u.key.toUpperCase().includes(q) ||
      (u.name?.toUpperCase().includes(q) ?? false),
  );
  if (!q) return indices;

  const hit = searchCache.get(q, SEARCH_TTL_MS);
  if (hit) return [...indices, ...hit];

  let tok = "";
  try {
    tok = await resolveUpstoxAccessToken(accessToken);
  } catch {
    return indices;
  }

  let stocks: Underlying[] = [];
  try {
    const json = await upstoxGet(
      `/v2/search/instruments?query=${encodeURIComponent(q)}&exchanges=NSE&segments=EQ`,
      tok,
    );
    stocks = parseUpstoxSearch(json)
      .filter((r) => (r.segment ?? "").includes("NSE_EQ") || r.instrument_type === "EQ")
      .slice(0, 15)
      .map((r) => ({
        key: r.instrument_key ?? "",
        label: r.trading_symbol ?? r.name ?? "",
        name: r.name ?? r.trading_symbol ?? "",
        segment: "EQ" as const,
      }))
      .filter((r) => r.key && r.label);
    for (const s of stocks) {
      resolvedKeyCache.set(s.label.toUpperCase(), s.key);
    }
    searchCache.set(q, stocks);
  } catch (e) {
    if (e instanceof UpstoxAuthError) throw e;
    stocks = [];
  }
  return [...indices, ...stocks];
}

/** Resolve a symbol or instrument key to a canonical Upstox instrument_key. */
export async function resolveUpstoxInstrumentKey(
  symbolOrKey: string,
  accessToken?: string,
): Promise<string | null> {
  const raw = String(symbolOrKey || "").trim();
  if (!raw) return null;
  if (raw.includes("|") && isValidInstrumentKey(raw)) return raw;
  const upper = raw
    .replace(/\.NS$|\.BO$/i, "")
    .replace(/^\^/, "")
    .toUpperCase();
  if (UPSTOX_INDEX_KEY_MAP[upper]) return UPSTOX_INDEX_KEY_MAP[upper];
  const compact = upper.replace(/[\s_-]/g, "");
  if (UPSTOX_INDEX_KEY_MAP[compact]) return UPSTOX_INDEX_KEY_MAP[compact];
  if (KNOWN_NSE_EQUITY_KEYS[upper]) return KNOWN_NSE_EQUITY_KEYS[upper];

  const cached = resolvedKeyCache.get(upper, KEY_CACHE_TTL_MS);
  if (cached) return cached;

  const found = await searchUnderlyings(upper, accessToken);
  const exactEq = found.find((f) => f.segment === "EQ" && f.label.toUpperCase() === upper);
  const best = exactEq?.key ?? found.find((f) => f.segment === "EQ")?.key ?? found[0]?.key ?? null;
  if (best) resolvedKeyCache.set(upper, best);
  return best;
}

/** Verify Upstox Access Token strictly via market-data probe (zero personal profile endpoints). */
export async function verifyUpstoxToken(accessToken: string): Promise<{
  ok: boolean;
  error?: string;
}> {
  const res = await probeUpstoxMarketDataToken(accessToken);
  return { ok: res.ok, error: res.ok ? undefined : res.message };
}

/* ------------------------------ Market Quotes ----------------------------- */

export interface UpstoxQuoteSnapshot {
  symbol: string;
  instrumentKey: string;
  price: number;
  prevClose: number;
  open: number;
  high: number;
  low: number;
  volume: number;
  oi?: number;
  bid?: number;
  ask?: number;
  change: number;
  changePct: number;
  timestampMs: number;
}

function normalizeUpstoxQuoteItem(
  symbol: string,
  instrumentKey: string,
  item: Record<string, any> | undefined,
): UpstoxQuoteSnapshot | null {
  if (!item || typeof item !== "object") return null;
  const ohlc = item.ohlc && typeof item.ohlc === "object" ? item.ohlc : {};
  const price = num(item.last_price) || num(ohlc.close);
  if (!(price > 0)) return null;

  const open = num(ohlc.open) || price;
  const high = num(ohlc.high) || price;
  const low = num(ohlc.low) || price;
  if (high > 0 && low > 0 && high < low) return null;

  const rawClose = num(ohlc.close);
  const netChange =
    typeof item.net_change === "number" && Number.isFinite(item.net_change)
      ? item.net_change
      : undefined;
  const prevClose =
    netChange !== undefined && netChange !== 0
      ? +(price - netChange).toFixed(2)
      : rawClose > 0
        ? rawClose
        : price;
  const change = netChange !== undefined ? +netChange.toFixed(2) : +(price - prevClose).toFixed(2);
  const changePct = prevClose > 0 ? +((change / prevClose) * 100).toFixed(2) : 0;

  const depth = item.depth && typeof item.depth === "object" ? item.depth : {};
  const bid = Array.isArray(depth.buy) && depth.buy[0]?.price ? num(depth.buy[0].price) : undefined;
  const ask =
    Array.isArray(depth.sell) && depth.sell[0]?.price ? num(depth.sell[0].price) : undefined;
  if (bid && ask && bid > ask) return null;

  const tsRaw = item.timestamp ? Date.parse(String(item.timestamp)) : NaN;
  return {
    symbol: toCleanUpstoxSymbol(symbol),
    instrumentKey,
    price,
    prevClose,
    open,
    high,
    low,
    volume: num(item.volume),
    oi: num(item.oi) || undefined,
    bid,
    ask,
    change,
    changePct,
    timestampMs: Number.isFinite(tsRaw) ? tsRaw : Date.now(),
  };
}

/** Fetch live market quote from Upstox v2 (`GET /v2/market-quote/quotes`). */
export async function fetchUpstoxQuote(
  symbolOrKey: string,
  accessToken?: string,
): Promise<UpstoxQuoteSnapshot | null> {
  const tok = await resolveUpstoxAccessToken(accessToken).catch(() => "");
  if (!tok) return null;
  const key = await resolveUpstoxInstrumentKey(symbolOrKey, tok);
  if (!key) return null;

  const json = (await upstoxGet(
    `/v2/market-quote/quotes?instrument_key=${encodeURIComponent(key)}`,
    tok,
  )) as { data?: Record<string, any> };
  const entries = json?.data ? Object.values(json.data) : [];
  const item =
    entries.find((e) => e?.instrument_token === key) ??
    json?.data?.[key] ??
    json?.data?.[key.replace("|", ":")] ??
    entries[0];
  return normalizeUpstoxQuoteItem(symbolOrKey, key, item);
}

/** Fetch batch market quotes for multiple symbols via Upstox (`GET /v2/market-quote/quotes`). */
export async function fetchUpstoxQuotes(
  symbols: string[],
  accessToken?: string,
): Promise<Array<UpstoxQuoteSnapshot | null>> {
  if (!symbols.length) return [];
  const tok = await resolveUpstoxAccessToken(accessToken).catch(() => "");
  if (!tok) return symbols.map(() => null);

  // Resolve instrument keys with bounded concurrency (cached after first lookup).
  const resolved = new Array<string | null>(symbols.length).fill(null);
  const CONCURRENCY = 8;
  for (let i = 0; i < symbols.length; i += CONCURRENCY) {
    const slice = symbols.slice(i, i + CONCURRENCY);
    const keys = await Promise.all(
      slice.map((sym) => resolveUpstoxInstrumentKey(sym, tok).catch(() => null)),
    );
    keys.forEach((k, offset) => {
      resolved[i + offset] = k;
    });
  }

  const byKey = new Map<string, UpstoxQuoteSnapshot>();
  const uniqueKeys = [...new Set(resolved.filter((k): k is string => Boolean(k)))];

  // Fetch 50 keys per request cleanly in parallel chunks
  const chunks: string[][] = [];
  for (let i = 0; i < uniqueKeys.length; i += 50) {
    chunks.push(uniqueKeys.slice(i, i + 50));
  }
  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const json = (await upstoxGet(
          `/v2/market-quote/quotes?instrument_key=${encodeURIComponent(chunk.join(","))}`,
          tok,
        )) as { data?: Record<string, any> };
        const dataObj = json?.data ?? {};
        const entries = Object.entries(dataObj);
        for (const reqKey of chunk) {
          const item =
            entries.find(([, val]) => val?.instrument_token === reqKey)?.[1] ??
            dataObj[reqKey] ??
            dataObj[reqKey.replace("|", ":")] ??
            entries.find(([, val]) => {
              const symPart = reqKey.split("|")[1]?.toUpperCase();
              return symPart && String(val?.symbol || "").toUpperCase() === symPart;
            })?.[1];
          const idx = resolved.indexOf(reqKey);
          const rawSym = idx >= 0 ? symbols[idx] : reqKey;
          const snap = normalizeUpstoxQuoteItem(rawSym, reqKey, item);
          if (snap) byKey.set(reqKey, snap);
        }
      } catch {
        /* partial chunk resilience */
      }
    }),
  );

  return symbols.map((sym, idx) => {
    const k = resolved[idx];
    if (!k) return null;
    const hit = byKey.get(k);
    if (!hit) return null;
    return { ...hit, symbol: toCleanUpstoxSymbol(sym) };
  });
}

/* ------------------------------- Candles V3/V2 ---------------------------- */

export interface UpstoxCandlePoint {
  t: number; // epoch ms
  price: number;
  open: number;
  high: number;
  low: number;
  volume: number;
}

function parseCandleArray(payload: unknown): OhlcBar[] {
  const raw = (payload as { data?: { candles?: unknown[][] } })?.data?.candles;
  if (!Array.isArray(raw)) return [];
  const bars: OhlcBar[] = [];
  for (const c of raw) {
    if (!Array.isArray(c) || c.length < 5) continue;
    const ms = Date.parse(String(c[0]));
    const open = Number(c[1]);
    const high = Number(c[2]);
    const low = Number(c[3]);
    const close = Number(c[4]);
    const volume = Number(c[5] ?? 0);
    if (!Number.isFinite(ms) || !Number.isFinite(close) || close <= 0) continue;
    bars.push({
      time: Math.floor(ms / 1000),
      open: Number.isFinite(open) && open > 0 ? open : close,
      high: Number.isFinite(high) && high > 0 ? high : close,
      low: Number.isFinite(low) && low > 0 ? low : close,
      close,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
    });
  }
  return bars.sort((a, b) => a.time - b.time);
}

/**
 * Fetch intraday / historical OHLCV bars from Upstox V3 (with V2 fallback + aggregation).
 * Supports 1m, 5m, 15m, 30m, 1h, and 1d intervals seamlessly.
 */
export async function fetchUpstoxCandles(
  symbolOrKey: string,
  range: string,
  intervalMinutes: number,
  accessToken?: string,
): Promise<OhlcBar[]> {
  const tok = await resolveUpstoxAccessToken(accessToken).catch(() => "");
  if (!tok) return [];
  const key = await resolveUpstoxInstrumentKey(symbolOrKey, tok);
  if (!key) return [];

  const hasIntradayMinutes =
    Number.isFinite(intervalMinutes) && intervalMinutes > 0 && intervalMinutes < 1440;
  const isDaily =
    !hasIntradayMinutes &&
    (range === "1mo" ||
      range === "3mo" ||
      range === "6mo" ||
      range === "1y" ||
      intervalMinutes >= 1440);
  const now = new Date();
  const istShiftMs = 330 * 60_000;
  const istNow = new Date(now.getTime() + istShiftMs);
  const toDate = istNow.toISOString().slice(0, 10);
  const daysMap: Record<string, number> = {
    "1d": 2,
    "5d": 7,
    "1mo": hasIntradayMinutes ? 28 : 35,
    "3mo": 95,
    "6mo": 185,
    "1y": 365,
  };
  const lookbackDays = daysMap[range] ?? (isDaily ? 180 : 7);
  const fromDate = new Date(istNow.getTime() - lookbackDays * 86_400_000)
    .toISOString()
    .slice(0, 10);

  let unit: "days" | "hours" | "minutes" = "minutes";
  let intervalVal = Math.max(1, Math.min(30, Math.round(intervalMinutes) || 5));
  if (isDaily) {
    unit = "days";
    intervalVal = 1;
  } else if (intervalMinutes >= 60) {
    unit = "hours";
    intervalVal = 1;
  }

  const v3HistPath = `/v3/historical-candle/${encodeURIComponent(key)}/${unit}/${intervalVal}/${toDate}/${fromDate}`;
  const v3IntraPath = !isDaily
    ? `/v3/historical-candle/intraday/${encodeURIComponent(key)}/${unit}/${intervalVal}`
    : null;

  const [v3Hist, v3Intra] = await Promise.all([
    upstoxGet(v3HistPath, tok).catch(() => null),
    v3IntraPath ? upstoxGet(v3IntraPath, tok).catch(() => null) : Promise.resolve(null),
  ]);

  const v3Merged = new Map<number, OhlcBar>();
  for (const b of [...parseCandleArray(v3Hist), ...parseCandleArray(v3Intra)]) {
    v3Merged.set(b.time, b);
  }
  if (v3Merged.size > 0) {
    const out = [...v3Merged.values()].sort((a, b) => a.time - b.time);
    return out;
  }

  // Fallback to Upstox V2 (`day`, `30minute`, or `1minute` + aggregateBars)
  const v2Interval = isDaily ? "day" : intervalMinutes >= 30 ? "30minute" : "1minute";
  const v2HistPath = `/v2/historical-candle/${encodeURIComponent(key)}/${v2Interval}/${toDate}/${fromDate}`;
  const v2IntraPath = !isDaily
    ? `/v2/historical-candle/intraday/${encodeURIComponent(key)}/${v2Interval}`
    : null;

  const [v2Hist, v2Intra] = await Promise.all([
    upstoxGet(v2HistPath, tok).catch(() => null),
    v2IntraPath ? upstoxGet(v2IntraPath, tok).catch(() => null) : Promise.resolve(null),
  ]);

  const v2Merged = new Map<number, OhlcBar>();
  for (const b of [...parseCandleArray(v2Hist), ...parseCandleArray(v2Intra)]) {
    v2Merged.set(b.time, b);
  }
  let bars = [...v2Merged.values()].sort((a, b) => a.time - b.time);
  if (!isDaily && intervalMinutes > 1) {
    if (v2Interval === "1minute") {
      const factor = intervalMinutes >= 60 ? 60 : Math.max(1, Math.min(30, intervalMinutes));
      bars = aggregateBars(bars, factor);
    } else if (v2Interval === "30minute" && intervalMinutes >= 60) {
      bars = aggregateBars(bars, Math.max(2, Math.round(intervalMinutes / 30)));
    }
  }
  return bars;
}

export async function fetchUpstoxChartCandles(
  symbol: string,
  range: string = "5d",
  intervalMinutes: number = 5,
): Promise<UpstoxCandlePoint[] | null> {
  const bars = await fetchUpstoxCandles(symbol, range, intervalMinutes);
  if (!bars.length) return null;
  return bars.map((b) => ({
    t: b.time * 1000,
    price: b.close,
    open: b.open,
    high: b.high,
    low: b.low,
    volume: b.volume,
  }));
}

export async function fetchUpstoxDailyCloses(
  symbol: string,
  days = 40,
  accessToken?: string,
): Promise<number[]> {
  const range = days > 180 ? "1y" : days > 90 ? "6mo" : days > 30 ? "3mo" : "1mo";
  let bars = await fetchUpstoxCandles(symbol, range, 1440, accessToken);
  if (bars.length < 21 && (range === "1mo" || range === "3mo")) {
    const widerBars = await fetchUpstoxCandles(symbol, "6mo", 1440, accessToken);
    if (widerBars.length > bars.length) {
      bars = widerBars;
    }
  }
  if (!bars.length) return [];
  return bars.map((b) => b.close);
}

/** Convenience status helper checking live Upstox freshness/open state. */
export function buildUpstoxFeedSummary(timestampMs = Date.now()) {
  const marketOpen = isMarketOpenAt(new Date(timestampMs), false);
  return { marketOpen, timestampMs };
}
