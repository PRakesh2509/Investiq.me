/**
 * Upstox Option Chain & Expiries Adapter for InvestIQ UI & Quant Services.
 *
 * Uses ONLY allowlisted Upstox endpoints:
 *   - GET /v2/option/contract
 *   - GET /v2/option/chain
 *   - GET /v2/search/instruments
 */

import { isValidExpiry, nextThursdayISO } from "./provider-utils.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
  getUpstoxCredentialsInternal,
  recordUpstoxMarketDataSuccess,
} from "./upstox-token-store.server.ts";
import {
  UpstoxAuthError,
  fetchExpiries,
  fetchOptionChain,
  resolveUpstoxInstrumentKey,
  toCleanUpstoxSymbol,
} from "./upstox.server.ts";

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
  dataSource: "upstox" | "cboe" | "mock";
  isSimulated: boolean;
  stale: boolean;
  rows: UiOptionRow[];
}

export const UPSTOX_UNDERLYINGS: Array<{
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
  { label: "BANKEX", key: "BSE_INDEX|BANKEX", name: "Bankex", exchange: "BSE", step: 100, lotSize: 30 },
  { label: "RELIANCE", key: "NSE_EQ|INE002A01018", name: "Reliance Industries", exchange: "NSE", step: 20, lotSize: 250 },
  { label: "TCS", key: "NSE_EQ|INE467B01029", name: "Tata Consultancy Services", exchange: "NSE", step: 50, lotSize: 175 },
  { label: "HDFCBANK", key: "NSE_EQ|INE040A01034", name: "HDFC Bank", exchange: "NSE", step: 20, lotSize: 550 },
  { label: "INFY", key: "NSE_EQ|INE009A01021", name: "Infosys", exchange: "NSE", step: 20, lotSize: 400 },
  { label: "ICICIBANK", key: "NSE_EQ|INE090A01021", name: "ICICI Bank", exchange: "NSE", step: 20, lotSize: 700 },
  { label: "SBIN", key: "NSE_EQ|INE062A01020", name: "State Bank of India", exchange: "NSE", step: 10, lotSize: 750 },
];

export class UpstoxChainUnavailableError extends Error {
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
    this.name = "UpstoxChainUnavailableError";
    this.status = opts?.status ?? 503;
    this.statusCode = opts?.statusCode ?? "UPSTOX_UNAVAILABLE";
    this.tokenExpired = Boolean(opts?.tokenExpired);
    this.planRestricted = Boolean(opts?.planRestricted);
    this.missing = opts?.missing ?? [];
  }
}

export function resolveUpstoxUnderlyingKey(keyOrLabel: string): {
  underlying: string;
  exchange: "NSE" | "BSE";
  instrumentKey: string;
} {
  const raw = String(keyOrLabel || "NIFTY").trim();
  const up = raw.toUpperCase();
  const match = UPSTOX_UNDERLYINGS.find(
    (u) => u.label === up || u.key.toUpperCase() === up || u.name.toUpperCase() === up,
  );
  if (match) {
    return { underlying: match.label, exchange: match.exchange, instrumentKey: match.key };
  }
  const clean = toCleanUpstoxSymbol(raw.includes("|") ? raw.split("|")[1] || raw : raw);
  const byClean = UPSTOX_UNDERLYINGS.find((u) => u.label === clean);
  if (byClean) {
    return { underlying: byClean.label, exchange: byClean.exchange, instrumentKey: byClean.key };
  }
  return {
    underlying: clean,
    exchange: raw.startsWith("BSE_") ? "BSE" : "NSE",
    instrumentKey: raw.includes("|") ? raw : `NSE_INDEX|${clean}`,
  };
}

export function searchUpstoxUnderlyingsList(query: string) {
  const q = String(query || "").trim().toUpperCase();
  if (!q) return UPSTOX_UNDERLYINGS;
  return UPSTOX_UNDERLYINGS.filter(
    (u) => u.label.includes(q) || u.name.toUpperCase().includes(q) || u.key.toUpperCase().includes(q),
  );
}

export async function fetchUpstoxUiExpiries(instrumentKey: string): Promise<string[]> {
  await ensureUpstoxCredentialsLoaded();
  const st = getUnifiedUpstoxStatus();
  const creds = getUpstoxCredentialsInternal();
  if (!st.configured || !creds?.accessToken) {
    throw new UpstoxChainUnavailableError(
      st.lastError || "Upstox Market Data API is not connected.",
      {
        status: 503,
        statusCode: st.statusCode,
        tokenExpired: st.isExpired,
        missing: ["UPSTOX_ACCESS_TOKEN"],
      },
    );
  }

  try {
    const resolvedKey =
      (await resolveUpstoxInstrumentKey(instrumentKey, creds.accessToken)) ??
      resolveUpstoxUnderlyingKey(instrumentKey).instrumentKey;
    const expiries = await fetchExpiries(resolvedKey, creds.accessToken);
    const today = new Date().toISOString().slice(0, 10);
    const future = expiries.filter((e) => isValidExpiry(e) && e >= today).sort();
    return future.length > 0 ? future : expiries.length > 0 ? expiries : [nextThursdayISO()];
  } catch (e) {
    if (e instanceof UpstoxAuthError) {
      throw new UpstoxChainUnavailableError(e.message, {
        status: 503,
        tokenExpired: true,
        statusCode: "TOKEN_EXPIRED",
      });
    }
    throw new UpstoxChainUnavailableError(
      e instanceof Error ? e.message : "Upstox expiries unavailable",
      { status: 503 },
    );
  }
}

export async function fetchUpstoxUiOptionChain(
  instrumentKey: string,
  expiry: string,
): Promise<UiOptionChain> {
  await ensureUpstoxCredentialsLoaded();
  const st = getUnifiedUpstoxStatus();
  const creds = getUpstoxCredentialsInternal();
  if (!st.configured || !creds?.accessToken) {
    throw new UpstoxChainUnavailableError(
      st.lastError || "Upstox Market Data API credentials not connected.",
      {
        status: 503,
        statusCode: st.statusCode,
        tokenExpired: st.isExpired,
        missing: ["UPSTOX_ACCESS_TOKEN"],
      },
    );
  }
  if (!isValidExpiry(expiry)) {
    throw new UpstoxChainUnavailableError("Invalid expiry format (expected YYYY-MM-DD).", {
      status: 400,
    });
  }

  try {
    const resolvedKey =
      (await resolveUpstoxInstrumentKey(instrumentKey, creds.accessToken)) ??
      resolveUpstoxUnderlyingKey(instrumentKey).instrumentKey;
    const raw = await fetchOptionChain(resolvedKey, expiry, creds.accessToken);
    if (!raw || raw.rows.length === 0 || !(raw.spot > 0)) {
      throw new UpstoxChainUnavailableError(
        `Upstox returned empty option chain for ${resolvedKey} (${expiry}).`,
        { status: 503 },
      );
    }

    recordUpstoxMarketDataSuccess(resolvedKey);
    const rows: UiOptionRow[] = raw.rows.map((r) => ({
      strike: r.strike,
      call: {
        instrumentKey: r.call.instrumentKey,
        ltp: r.call.ltp,
        close: r.call.close,
        volume: r.call.volume,
        oi: r.call.oi,
        prevOi: r.call.prevOi,
        oiChange: r.call.oiChange,
        bid: r.call.bid > 0 ? r.call.bid : null,
        bidQty: r.call.bidQty > 0 ? r.call.bidQty : null,
        ask: r.call.ask > 0 ? r.call.ask : null,
        askQty: r.call.askQty > 0 ? r.call.askQty : null,
        iv: r.call.iv,
        delta: r.call.delta,
        gamma: r.call.gamma,
        theta: r.call.theta,
        vega: r.call.vega,
      },
      put: {
        instrumentKey: r.put.instrumentKey,
        ltp: r.put.ltp,
        close: r.put.close,
        volume: r.put.volume,
        oi: r.put.oi,
        prevOi: r.put.prevOi,
        oiChange: r.put.oiChange,
        bid: r.put.bid > 0 ? r.put.bid : null,
        bidQty: r.put.bidQty > 0 ? r.put.bidQty : null,
        ask: r.put.ask > 0 ? r.put.ask : null,
        askQty: r.put.askQty > 0 ? r.put.askQty : null,
        iv: r.put.iv,
        delta: r.put.delta,
        gamma: r.put.gamma,
        theta: r.put.theta,
        vega: r.put.vega,
      },
      pcr: r.call.oi > 0 ? +(r.put.oi / r.call.oi).toFixed(2) : 0,
    }));

    return {
      underlyingKey: raw.underlyingKey,
      expiry: raw.expiry,
      spot: raw.spot,
      atmStrike: raw.atmStrike,
      maxPain: raw.maxPain,
      totalCallOi: raw.totalCallOi,
      totalPutOi: raw.totalPutOi,
      pcr: raw.pcr,
      generatedAt: raw.generatedAt,
      dataSource: "upstox",
      isSimulated: false,
      stale: Boolean(raw.stale),
      rows,
    };
  } catch (e) {
    if (e instanceof UpstoxChainUnavailableError) throw e;
    if (e instanceof UpstoxAuthError) {
      throw new UpstoxChainUnavailableError(e.message, {
        status: 503,
        tokenExpired: true,
        statusCode: "TOKEN_EXPIRED",
      });
    }
    throw new UpstoxChainUnavailableError(
      e instanceof Error ? e.message : "Upstox option chain unavailable",
      { status: 503 },
    );
  }
}
