/**
 * Groww Option Chain & Expiries Adapter for InvestIQ UI & Quant Services.
 *
 * Uses ONLY allowlisted Groww endpoints:
 *   - GET /v1/historical/expiries
 *   - GET /v1/option-chain/exchange/{exchange}/underlying/{underlying}
 */

import {
  ensureGrowwCredentialsLoaded,
  getUnifiedGrowwStatus,
} from "./groww-token-store.server.ts";
import { growwApiGetJson, resolveGrowwSymbolMeta } from "./groww-quotes.server.ts";
import { isValidExpiry, nextThursdayISO } from "./provider-utils.ts";

export interface UiOptionSide {
  instrumentKey: string;
  ltp: number;
  close: number;
  volume: number;
  oi: number;
  prevOi: number;
  oiChange: number;
  bid: number | null;
  bidQty: number | null;
  ask: number | null;
  askQty: number | null;
  iv: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  rho?: number;
}

export interface UiOptionRow {
  strike: number;
  call: UiOptionSide;
  put: UiOptionSide;
  pcr: number;
}

export interface UiOptionChain {
  underlyingKey: string;
  expiry: string;
  spot: number;
  atmStrike: number;
  maxPain: number;
  totalCallOi: number;
  totalPutOi: number;
  pcr: number;
  generatedAt: number;
  dataSource: "groww" | "upstox" | "cboe" | "mock";
  isSimulated: boolean;
  stale: boolean;
  rows: UiOptionRow[];
}

export const GROWW_UNDERLYINGS: Array<{
  label: string;
  key: string;
  name: string;
  exchange: "NSE" | "BSE";
  step: number;
  lotSize: number;
}> = [
  { label: "NIFTY", key: "NSE_INDEX|Nifty 50", name: "Nifty 50", exchange: "NSE", step: 50, lotSize: 75 },
  { label: "BANKNIFTY", key: "NSE_INDEX|Nifty Bank", name: "Bank Nifty", exchange: "NSE", step: 100, lotSize: 30 },
  { label: "FINNIFTY", key: "NSE_INDEX|Nifty Fin Service", name: "Fin Nifty", exchange: "NSE", step: 50, lotSize: 65 },
  { label: "MIDCPNIFTY", key: "NSE_INDEX|NIFTY MID SELECT", name: "Midcap Nifty", exchange: "NSE", step: 25, lotSize: 120 },
  { label: "SENSEX", key: "BSE_INDEX|SENSEX", name: "Sensex", exchange: "BSE", step: 100, lotSize: 20 },
  { label: "RELIANCE", key: "NSE_EQ|RELIANCE", name: "Reliance Industries", exchange: "NSE", step: 20, lotSize: 250 },
  { label: "TCS", key: "NSE_EQ|TCS", name: "Tata Consultancy Services", exchange: "NSE", step: 50, lotSize: 175 },
  { label: "HDFCBANK", key: "NSE_EQ|HDFCBANK", name: "HDFC Bank", exchange: "NSE", step: 20, lotSize: 550 },
  { label: "INFY", key: "NSE_EQ|INFY", name: "Infosys", exchange: "NSE", step: 20, lotSize: 400 },
  { label: "ICICIBANK", key: "NSE_EQ|ICICIBANK", name: "ICICI Bank", exchange: "NSE", step: 20, lotSize: 700 },
  { label: "SBIN", key: "NSE_EQ|SBIN", name: "State Bank of India", exchange: "NSE", step: 10, lotSize: 750 },
];

export class GrowwChainUnavailableError extends Error {
  status: number;
  statusCode: string;
  tokenExpired: boolean;
  planRestricted: boolean;
  missing: string[];

  constructor(
    message: string,
    opts?: {
      status?: number;
      statusCode?: string;
      tokenExpired?: boolean;
      planRestricted?: boolean;
      missing?: string[];
    },
  ) {
    super(message);
    this.name = "GrowwChainUnavailableError";
    this.status = opts?.status ?? 503;
    this.statusCode = opts?.statusCode ?? "GROWW_UNAVAILABLE";
    this.tokenExpired = Boolean(opts?.tokenExpired);
    this.planRestricted = Boolean(opts?.planRestricted);
    this.missing = opts?.missing ?? [];
  }
}

export function resolveGrowwUnderlyingKey(keyOrLabel: string): {
  underlying: string;
  exchange: "NSE" | "BSE";
  instrumentKey: string;
} {
  const raw = String(keyOrLabel || "NIFTY").trim();
  const up = raw.toUpperCase();
  const match = GROWW_UNDERLYINGS.find(
    (u) =>
      u.label === up ||
      u.key.toUpperCase() === up ||
      u.name.toUpperCase() === up,
  );
  if (match) {
    return { underlying: match.label, exchange: match.exchange, instrumentKey: match.key };
  }
  const pipeIdx = raw.indexOf("|");
  const cleanSym = (pipeIdx >= 0 ? raw.slice(pipeIdx + 1) : raw).trim().toUpperCase();
  const meta = resolveGrowwSymbolMeta(cleanSym);
  return {
    underlying: meta.tradingSymbol,
    exchange: meta.exchange,
    instrumentKey: `${meta.exchange}_EQ|${meta.tradingSymbol}`,
  };
}

export function searchGrowwUnderlyings(query: string) {
  const q = String(query || "").trim().toUpperCase();
  if (!q) return GROWW_UNDERLYINGS;
  return GROWW_UNDERLYINGS.filter(
    (u) => u.label.includes(q) || u.name.toUpperCase().includes(q),
  );
}

export async function fetchGrowwUiExpiries(instrumentKey: string): Promise<string[]> {
  await ensureGrowwCredentialsLoaded();
  const st = getUnifiedGrowwStatus();
  if (!st.configured) {
    throw new GrowwChainUnavailableError("Groww Market Data API is not connected.", {
      status: 503,
      statusCode: st.authStatus,
      missing: ["GROWW_API_KEY"],
    });
  }

  const target = resolveGrowwUnderlyingKey(instrumentKey);
  const year = new Date().getUTCFullYear();
  const qs = new URLSearchParams({
    exchange: target.exchange,
    underlying_symbol: target.underlying,
    year: String(year),
  });
  const res = await growwApiGetJson<{ expiries?: string[] }>(
    `https://api.groww.in/v1/historical/expiries?${qs.toString()}`,
  );
  if (!res.ok) {
    throw new GrowwChainUnavailableError(res.error || "Groww expiries request failed", {
      status: res.status === 401 || res.status === 403 ? 503 : res.status,
      tokenExpired: res.status === 401,
      planRestricted: res.status === 403,
    });
  }

  const today = new Date().toISOString().slice(0, 10);
  const expiries = Array.isArray(res.data?.expiries)
    ? res.data.expiries
        .map((e) => String(e).trim().slice(0, 10))
        .filter((e) => isValidExpiry(e) && e >= today)
        .sort()
    : [];

  return expiries.length > 0 ? expiries : [nextThursdayISO()];
}

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

const optNumOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

function normalizeUiLeg(raw: Record<string, unknown> | undefined, instrumentKey: string): UiOptionSide {
  const r = raw ?? {};
  const greeks = (typeof r.greeks === "object" && r.greeks !== null ? r.greeks : {}) as Record<
    string,
    unknown
  >;
  const ltp = num(r.ltp ?? r.last_price);
  const oi = num(r.open_interest ?? r.oi);
  const prevOi = num(r.prev_oi ?? r.previous_oi ?? oi);
  const bid = optNumOrNull(r.bid_price ?? r.bid);
  const ask = optNumOrNull(r.ask_price ?? r.offer_price ?? r.ask);

  return {
    instrumentKey: String(r.trading_symbol || instrumentKey),
    ltp,
    close: num(r.close ?? r.prev_close ?? ltp),
    volume: num(r.volume),
    oi,
    prevOi,
    oiChange: oi - prevOi,
    bid,
    bidQty: optNumOrNull(r.bid_qty),
    ask,
    askQty: optNumOrNull(r.ask_qty ?? r.offer_qty),
    iv: num(greeks.iv ?? r.iv ?? r.implied_volatility),
    delta: num(greeks.delta ?? r.delta),
    gamma: num(greeks.gamma ?? r.gamma),
    theta: num(greeks.theta ?? r.theta),
    vega: num(greeks.vega ?? r.vega),
    rho: optNumOrNull(greeks.rho ?? r.rho) ?? undefined,
  };
}

export async function fetchGrowwUiOptionChain(
  instrumentKey: string,
  expiry: string,
): Promise<UiOptionChain> {
  await ensureGrowwCredentialsLoaded();
  const st = getUnifiedGrowwStatus();
  if (!st.configured) {
    throw new GrowwChainUnavailableError("Groww Market Data API credentials not connected.", {
      status: 503,
      statusCode: st.authStatus,
    });
  }
  if (!isValidExpiry(expiry)) {
    throw new GrowwChainUnavailableError("Invalid expiry format (expected YYYY-MM-DD).", {
      status: 400,
    });
  }

  const target = resolveGrowwUnderlyingKey(instrumentKey);
  const qs = new URLSearchParams({ expiry_date: expiry });
  const res = await growwApiGetJson<{
    underlying_ltp?: number;
    spot_price?: number;
    strikes?: Record<string, { CE?: Record<string, unknown>; PE?: Record<string, unknown> }>;
  }>(
    `https://api.groww.in/v1/option-chain/exchange/${target.exchange}/underlying/${encodeURIComponent(target.underlying)}?${qs.toString()}`,
  );

  if (!res.ok || !res.data) {
    throw new GrowwChainUnavailableError(res.error || "Groww option chain unavailable", {
      status: res.status === 401 || res.status === 403 ? 503 : res.status,
      tokenExpired: res.status === 401,
      planRestricted: res.status === 403,
    });
  }

  const spot = num(res.data.underlying_ltp ?? res.data.spot_price);
  const strikesObj = res.data.strikes ?? {};
  if (!(spot > 0) || Object.keys(strikesObj).length === 0) {
    throw new GrowwChainUnavailableError(
      `Groww returned empty option chain for ${target.underlying} (${expiry}).`,
      { status: 503 },
    );
  }

  const rows: UiOptionRow[] = [];
  let totalCallOi = 0;
  let totalPutOi = 0;

  for (const [kStr, pair] of Object.entries(strikesObj)) {
    const strike = Number(kStr);
    if (!Number.isFinite(strike) || strike <= 0 || !pair) continue;
    const call = normalizeUiLeg(pair.CE, `${target.underlying}_${strike}_CE`);
    const put = normalizeUiLeg(pair.PE, `${target.underlying}_${strike}_PE`);
    // Reject crossed quotes explicitly
    if (call.bid !== null && call.ask !== null && call.bid > call.ask) continue;
    if (put.bid !== null && put.ask !== null && put.bid > put.ask) continue;

    totalCallOi += call.oi;
    totalPutOi += put.oi;
    rows.push({
      strike,
      call,
      put,
      pcr: call.oi > 0 ? +(put.oi / call.oi).toFixed(2) : 0,
    });
  }

  rows.sort((a, b) => a.strike - b.strike);
  const atmStrike =
    rows.reduce((best, r) => (Math.abs(r.strike - spot) < Math.abs(best - spot) ? r.strike : best), rows[0]?.strike ?? spot);

  // Max Pain computation over validated strikes
  let maxPain = atmStrike;
  let minPayout = Infinity;
  for (const cand of rows) {
    let payout = 0;
    for (const r of rows) {
      if (cand.strike > r.strike) payout += (cand.strike - r.strike) * r.call.oi;
      if (cand.strike < r.strike) payout += (r.strike - cand.strike) * r.put.oi;
    }
    if (payout < minPayout) {
      minPayout = payout;
      maxPain = cand.strike;
    }
  }

  return {
    underlyingKey: target.instrumentKey,
    expiry,
    spot,
    atmStrike,
    maxPain,
    totalCallOi,
    totalPutOi,
    pcr: totalCallOi > 0 ? +(totalPutOi / totalCallOi).toFixed(2) : 0,
    generatedAt: Date.now(),
    dataSource: "groww",
    isSimulated: false,
    stale: false,
    rows,
  };
}
