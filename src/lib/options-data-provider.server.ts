/**
 * Provider-Independent Options Data Provider Service (`optionsDataProvider`)
 *
 * Implements a unified, normalized options data layer for Indian F&O over Groww Market Data API
 * (primary) or configured alternative authorized feeds (`upstox`, `custom_rest`).
 *
 * PROVIDER ORDER (explicit):
 *   Indian underlyings (NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, SENSEX, stocks):
 *     1. Groww Market Data API v1 (primary authorized broker feed)
 *     2. Alternative Authorized Market Data Provider (Upstox v2 / External Relay)
 *   US underlyings (SPX, NDX):
 *     3. Global delayed feed (CBOE delayed quotes; opt-in via ENABLE_GLOBAL_OPTIONS_FEED=true)
 *
 * All Implied Volatilities and Options Greeks charts are computed by InvestIQ's own proprietary
 * Generalized BSM-Dividend / Black-76 algorithm directly over validated market quotes.
 */

import {
  calculateGreeks,
  calculateImpliedVolatility,
  calculateTimeToExpiryYears,
} from "./greeks-service.ts";
import {
  fetchGrowwUiExpiries,
  fetchGrowwUiOptionChain,
  resolveGrowwUnderlyingKey,
} from "./groww-chain-adapter.server.ts";
import {
  ensureGrowwCredentialsLoaded,
  getUnifiedGrowwStatus,
  recordGrowwMarketDataSuccess,
} from "./groww-token-store.server.ts";
import {
  ensureMarketDataProviderLoaded,
  getMarketDataProviderStatus,
  getMarketDataStoreState,
  recordMarketDataError,
  recordMarketDataTick,
  resolveActiveMarketDataProvider,
  subscribeMarketDataReconnect,
} from "./market-data-store.server.ts";
import {
  fetchExpiries as fetchUpstoxExpiries,
  fetchOptionChain as fetchUpstoxOptionChain,
  resolveUpstoxInstrumentKey,
} from "./upstox.server.ts";
import {
  TtlCache,
  allowMockData,
  classifyFreshness,
  fetchWithRetry,
  isMarketOpenAt,
  isValidExpiry,
  pickNearestExpiry,
  safeErrorMessage,
  type FreshnessStatus,
} from "./provider-utils.ts";
import {
  parseCboeChainText,
  type ParsedChainLeg,
  type ParsedChainRow,
} from "./provider-parsers.ts";

export interface OptionGreeksBreakdown {
  delta: number;
  gamma: number;
  theta: number;
  thetaPerDay: number;
  vega: number;
  vegaPerPoint: number;
  rho: number;
  iv: number;
  impliedVolatility: number;
  intrinsicValue: number;
  timeValue: number;
}

export interface NormalizedOptionLeg {
  instrumentIdentifier: string;
  type: "CE" | "PE";
  strikePrice: number;
  ltp: number;
  bid: number | null;
  bidQty: number | null;
  ask: number | null;
  askQty: number | null;
  volume: number;
  openInterest: number;
  prevOpenInterest: number;
  oiChange: number;
  oiChangePct: number;
  impliedVolatility: number; // e.g. 14.5 (%)
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  rho: number;
  greeks: OptionGreeksBreakdown;
  greeksSource: "PROVIDER_SUPPLIED" | "CALCULATED_BLACK_SCHOLES" | "UNAVAILABLE";
  greeksModel?: string;
  isItm: boolean;
  isAtm: boolean;
}

export interface NormalizedOptionRow {
  strike: number;
  isAtm: boolean;
  call: NormalizedOptionLeg;
  put: NormalizedOptionLeg;
  ce: NormalizedOptionLeg;
  pe: NormalizedOptionLeg;
}

export interface NormalizedOptionChain {
  symbol: string;
  underlyingPrice: number;
  expiryDate: string;
  availableExpiries: string[];
  atmStrike: number;
  daysToExpiry: number;
  timestamp: string;
  pcr: number; // Total Put OI / Total Call OI
  pcrDefinition: string;
  maxPain: number;
  maxPainStrike: number;
  totalCallOi: number;
  totalPutOi: number;
  totalCallVolume: number;
  totalPutVolume: number;
  rows: NormalizedOptionRow[];
  strikes: NormalizedOptionRow[];
  provider: "Groww API" | "Upstox v2" | "Authorized Market Feed" | "Internal Baseline" | "CBOE / CME Global";
  providerTimestamp: number;
  retrievedAt: number;
  freshnessStatus: FreshnessStatus;
  dataQualityNotes: string[];
  /** True only for model-generated chains (ALLOW_MOCK_DATA). Real broker chains are false. */
  isSimulated?: boolean;
  /** Machine-readable source: "groww" | "upstox" | "custom_rest" | "cboe-delayed" | "baseline-model" | "unavailable" | "*-cache". */
  dataSource?: string;
  /** True when no provider answered and nothing was generated: rows is empty. */
  unavailable?: boolean;
}

export type ProprietaryEngineReport = ProviderStatusInfo;
export type NormalizedOptionStrike = NormalizedOptionRow;

export interface ProviderStatusInfo {
  providerName:
    | "InvestIQ Proprietary Engine"
    | "Groww Market Data API"
    | "Upstox v2"
    | "Authorized Market Data Feed"
    | "CBOE / CME";
  isAuthorized: boolean;
  status:
    | "ACTIVE"
    | "UNAUTHORIZED_OR_UNAVAILABLE"
    | "CONFIG_MISSING"
    | "TOKEN_EXPIRED"
    | "GLOBAL_FEED";
  reason: string;
  documentationUrl: string;
  canStreamLiveData: boolean;
}

/** Human-readable provider order, exported for diagnostics/UI. */
export const OPTION_CHAIN_PROVIDER_ORDER = {
  india: [
    "Groww Market Data API v1 (primary authorized market-data provider)",
    "Alternative Authorized Market Data Provider (Upstox v2 / Authorized Feed Relay)",
  ],
  us: ["CBOE delayed quotes (opt-in: ENABLE_GLOBAL_OPTIONS_FEED=true)"],
} as const;

/**
 * Status of InvestIQ's own Proprietary Greeks Engine (Generalized BSM-Dividend + Black-76).
 * Computes independently from whichever authorized Market Data Provider supplies option premiums.
 */
export function getInvestiqGreeksEngineStatus(): ProviderStatusInfo {
  const md = getMarketDataProviderStatus();
  const st = getUnifiedGrowwStatus();
  if (md.connected || (st.connected && !st.isExpired)) {
    return {
      providerName: "InvestIQ Proprietary Engine",
      isAuthorized: true,
      status: "ACTIVE",
      reason: `InvestIQ Proprietary BSM-Dividend + Black-76 Greeks Engine active over ${md.connected ? md.providerLabel : "Groww Market Data API"}.`,
      documentationUrl: "https://www.investiqq.me/",
      canStreamLiveData: true,
    };
  }
  return {
    providerName: "InvestIQ Proprietary Engine",
    isAuthorized: false,
    status: st.isExpired ? "TOKEN_EXPIRED" : st.configured || md.configured ? "UNAUTHORIZED_OR_UNAVAILABLE" : "CONFIG_MISSING",
    reason:
      md.lastError ||
      st.lastError ||
      "InvestIQ Proprietary Greeks Engine is waiting for Groww Market Data API or an authorized Market Data Provider in Admin Panel -> API Keys.",
    documentationUrl: "https://groww.in/trade-api/docs/curl",
    canStreamLiveData: false,
  };
}

/**
 * Check Market Data Provider status from canonical stores.
 */
export function getMarketDataProviderInfo(): ProviderStatusInfo {
  const md = getMarketDataProviderStatus();
  const groww = getUnifiedGrowwStatus();
  const providerName: ProviderStatusInfo["providerName"] =
    md.provider === "upstox"
      ? "Upstox v2"
      : md.provider === "custom_rest"
        ? "Authorized Market Data Feed"
        : "Groww Market Data API";

  if (md.connected || (groww.connected && !groww.isExpired)) {
    return {
      providerName,
      isAuthorized: true,
      status: "ACTIVE",
      reason: `${md.connected ? md.providerLabel : "Groww Market Data API"} connected for quotes, option chains, and historical candles.`,
      documentationUrl:
        md.provider === "upstox"
          ? "https://upstox.com/developer/api-documentation/"
          : "https://groww.in/trade-api/docs/curl",
      canStreamLiveData: true,
    };
  }
  return {
    providerName,
    isAuthorized: false,
    status: groww.isExpired
      ? "TOKEN_EXPIRED"
      : md.configured || groww.configured
        ? "UNAUTHORIZED_OR_UNAVAILABLE"
        : "CONFIG_MISSING",
    reason: md.lastError || groww.lastError || "Market Data Provider disconnected.",
    documentationUrl: "https://groww.in/trade-api/docs/curl",
    canStreamLiveData: false,
  };
}

/**
 * Check Groww Market Data Provider Status from the canonical token store.
 */
export function getGrowwProviderStatus(): ProviderStatusInfo {
  const st = getUnifiedGrowwStatus();
  if (st.connected && !st.isExpired) {
    return {
      providerName: "Groww Market Data API",
      isAuthorized: true,
      status: "ACTIVE",
      reason: st.expiringSoon
        ? `Groww Market Data API active (expires in ${st.minutesRemaining}m at 06:00 AM IST).`
        : "Groww Market Data API active (read-only market data endpoints only).",
      documentationUrl: "https://groww.in/trade-api/docs/curl",
      canStreamLiveData: true,
    };
  }
  if (st.isExpired || st.statusCode === "TOKEN_EXPIRED") {
    return {
      providerName: "Groww Market Data API",
      isAuthorized: false,
      status: "TOKEN_EXPIRED",
      reason: st.lastError || `Groww Access Token expired (${st.validUntil ?? "06:00 AM IST daily"}).`,
      documentationUrl: "https://groww.in/trade-api/docs/curl",
      canStreamLiveData: false,
    };
  }
  if (st.configured) {
    return {
      providerName: "Groww Market Data API",
      isAuthorized: false,
      status: "UNAUTHORIZED_OR_UNAVAILABLE",
      reason: st.lastError || st.feedSource,
      documentationUrl: "https://groww.in/trade-api/docs/curl",
      canStreamLiveData: false,
    };
  }
  return {
    providerName: "Groww Market Data API",
    isAuthorized: false,
    status: "CONFIG_MISSING",
    reason: "Groww API credentials are not connected in Admin Panel.",
    documentationUrl: "https://groww.in/trade-api/docs/curl",
    canStreamLiveData: false,
  };
}

/* ----------------------------------------------------------------------------------------- */
/* Instrument routing                                                                        */
/* ----------------------------------------------------------------------------------------- */

const PCR_DEFINITION =
  "Ratio of Aggregate Put Open Interest to Aggregate Call Open Interest for the selected expiry";
const BS_MODEL = "Black-Scholes European (r=6.8%, q=1.2%)";
const MAX_ROWS = 120;

/** US index underlyings -> CBOE delayed-quote file. DJI has no equivalent file (unsupported). */
const GLOBAL_UNDERLYINGS: Record<string, { feed: string | null; label: string }> = {
  SP500: { feed: "_SPX", label: "SPX" },
  SPX: { feed: "_SPX", label: "SPX" },
  NASDAQ100: { feed: "_NDX", label: "NDX" },
  NDX: { feed: "_NDX", label: "NDX" },
  DOWJONES: { feed: null, label: "DJI" },
  DJI: { feed: null, label: "DJI" },
};

/** Static levels used ONLY by the ALLOW_MOCK_DATA model chain. */
const BASELINE_REFERENCE: Record<string, { spot: number; step: number }> = {
  NIFTY: { spot: 22862.9, step: 50 },
  NIFTY50: { spot: 22862.9, step: 50 },
  BANKNIFTY: { spot: 51240, step: 100 },
  FINNIFTY: { spot: 23680, step: 50 },
  MIDCPNIFTY: { spot: 12450, step: 25 },
  MIDCAPNIFTY: { spot: 12450, step: 25 },
  SENSEX: { spot: 75210, step: 100 },
  SP500: { spot: 5865, step: 10 },
  SPX: { spot: 5865, step: 10 },
  NASDAQ100: { spot: 20450, step: 25 },
  NDX: { spot: 20450, step: 25 },
  DOWJONES: { spot: 42800, step: 50 },
  DJI: { spot: 42800, step: 50 },
};

function canonicalSymbol(symbol: string): string {
  return String(symbol ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 24);
}

/* ----------------------------------------------------------------------------------------- */
/* Normalisation                                                                             */
/* ----------------------------------------------------------------------------------------- */

const pos = (n: number | undefined): number | undefined =>
  typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined;

interface BuildLegArgs {
  symbol: string;
  expiry: string;
  strike: number;
  type: "CE" | "PE";
  spot: number;
  tYears: number;
  isAtm: boolean;
  raw: ParsedChainLeg;
}

function buildLeg(a: BuildLegArgs): NormalizedOptionLeg {
  const { raw, spot, strike, type, tYears } = a;
  const ltp = pos(raw.ltp) ?? 0;
  const oi = Math.max(0, raw.oi ?? 0);
  const prevOi = Math.max(0, raw.prevOi ?? oi);
  const oiChange = oi - prevOi;

  // IV: provider value, else solved from the traded price. Never invented.
  const providerIv = pos(raw.iv);
  const iv =
    providerIv ??
    (ltp > 0 ? pos(calculateImpliedVolatility(ltp, spot, strike, tYears, type)) : undefined);
  const bs = iv
    ? calculateGreeks({ spot, strike, timeToExpiryYears: tYears, volatility: iv / 100, type })
    : null;

  const providerGreeks = raw.delta !== undefined && raw.delta !== 0;
  const delta = providerGreeks ? (raw.delta ?? 0) : (bs?.delta ?? 0);
  const gamma = providerGreeks ? (raw.gamma ?? bs?.gamma ?? 0) : (bs?.gamma ?? 0);
  const theta = providerGreeks ? (raw.theta ?? bs?.theta ?? 0) : (bs?.theta ?? 0);
  const vega = providerGreeks ? (raw.vega ?? bs?.vega ?? 0) : (bs?.vega ?? 0);
  const rho = bs?.rho ?? 0;
  const intrinsic = type === "CE" ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
  const greeksSource: NormalizedOptionLeg["greeksSource"] = providerGreeks
    ? "PROVIDER_SUPPLIED"
    : bs
      ? "CALCULATED_BLACK_SCHOLES"
      : "UNAVAILABLE";

  return {
    instrumentIdentifier: `${a.symbol}-${a.expiry}-${strike}-${type}`,
    type,
    strikePrice: strike,
    ltp,
    bid: pos(raw.bid) ?? null,
    bidQty: pos(raw.bidQty) ?? null,
    ask: pos(raw.ask) ?? null,
    askQty: pos(raw.askQty) ?? null,
    volume: Math.max(0, raw.volume ?? 0),
    openInterest: oi,
    prevOpenInterest: prevOi,
    oiChange,
    oiChangePct: prevOi > 0 ? +((oiChange / prevOi) * 100).toFixed(2) : 0,
    impliedVolatility: iv ? +iv.toFixed(2) : 0,
    delta,
    gamma,
    theta,
    vega,
    rho,
    greeks: {
      delta,
      gamma,
      theta,
      thetaPerDay: theta,
      vega,
      vegaPerPoint: vega,
      rho,
      iv: iv ? iv / 100 : 0,
      impliedVolatility: iv ?? 0,
      intrinsicValue: intrinsic,
      timeValue: Math.max(0, ltp - intrinsic),
    },
    greeksSource,
    greeksModel:
      greeksSource === "PROVIDER_SUPPLIED"
        ? "Provider-supplied Greeks"
        : greeksSource === "CALCULATED_BLACK_SCHOLES"
          ? BS_MODEL
          : undefined,
    isItm: type === "CE" ? strike < spot : strike > spot,
    isAtm: a.isAtm,
  };
}

/** Total payoff owed to option buyers if expiry settles at each strike; the minimum is max pain. */
export function computeMaxPain(rows: ReadonlyArray<ParsedChainRow>): number {
  let best = rows[0]?.strike ?? 0;
  let minLoss = Infinity;
  for (const k of rows) {
    let loss = 0;
    for (const r of rows) {
      if (k.strike > r.strike) loss += (k.strike - r.strike) * (r.ce.oi ?? 0);
      if (k.strike < r.strike) loss += (r.strike - k.strike) * (r.pe.oi ?? 0);
    }
    if (loss < minLoss) {
      minLoss = loss;
      best = k.strike;
    }
  }
  return best;
}

interface AssembleArgs {
  symbol: string;
  spot: number;
  expiry: string;
  availableExpiries: string[];
  rows: ParsedChainRow[];
  provider: NormalizedOptionChain["provider"];
  dataSource: string;
  freshnessStatus: FreshnessStatus;
  providerTimestamp: number;
  now: number;
  notes: string[];
  isSimulated: boolean;
}

function assembleChain(a: AssembleArgs): NormalizedOptionChain | null {
  const valid = a.rows.filter((r) => Number.isFinite(r.strike) && r.strike > 0);
  if (valid.length === 0 || !(a.spot > 0)) return null;
  valid.sort((x, y) => x.strike - y.strike);

  // Aggregates use the FULL chain; only the returned rows are trimmed around the money.
  const totalCallOi = valid.reduce((s, r) => s + (r.ce.oi ?? 0), 0);
  const totalPutOi = valid.reduce((s, r) => s + (r.pe.oi ?? 0), 0);
  const totalCallVol = valid.reduce((s, r) => s + (r.ce.volume ?? 0), 0);
  const totalPutVol = valid.reduce((s, r) => s + (r.pe.volume ?? 0), 0);
  const maxPain = computeMaxPain(valid);

  let atmStrike = valid[0].strike;
  let minDiff = Infinity;
  for (const r of valid) {
    const d = Math.abs(r.strike - a.spot);
    if (d < minDiff) {
      minDiff = d;
      atmStrike = r.strike;
    }
  }

  const shown =
    valid.length > MAX_ROWS
      ? [...valid]
          .sort((x, y) => Math.abs(x.strike - a.spot) - Math.abs(y.strike - a.spot))
          .slice(0, MAX_ROWS)
          .sort((x, y) => x.strike - y.strike)
      : valid;

  const tYears = calculateTimeToExpiryYears(a.expiry, new Date(a.now));
  const rows: NormalizedOptionRow[] = shown.map((r) => {
    const isAtm = r.strike === atmStrike;
    const common = {
      symbol: a.symbol,
      expiry: a.expiry,
      strike: r.strike,
      spot: a.spot,
      tYears,
      isAtm,
    };
    const call = buildLeg({ ...common, type: "CE", raw: r.ce });
    const put = buildLeg({ ...common, type: "PE", raw: r.pe });
    return { strike: r.strike, isAtm, call, put, ce: call, pe: put };
  });

  return {
    symbol: a.symbol,
    underlyingPrice: a.spot,
    expiryDate: a.expiry,
    availableExpiries: a.availableExpiries.length > 0 ? a.availableExpiries : [a.expiry],
    atmStrike,
    daysToExpiry: tYears * 365,
    timestamp: new Date(a.now).toISOString(),
    pcr: totalCallOi > 0 ? +(totalPutOi / totalCallOi).toFixed(2) : 0,
    pcrDefinition: PCR_DEFINITION,
    maxPain,
    maxPainStrike: maxPain,
    totalCallOi,
    totalPutOi,
    totalCallVolume: totalCallVol,
    totalPutVolume: totalPutVol,
    rows,
    strikes: rows,
    provider: a.provider,
    providerTimestamp: a.providerTimestamp,
    retrievedAt: a.now,
    freshnessStatus: a.freshnessStatus,
    dataQualityNotes: a.notes,
    isSimulated: a.isSimulated,
    dataSource: a.dataSource,
  };
}

/* ----------------------------------------------------------------------------------------- */
/* Providers                                                                                 */
/* ----------------------------------------------------------------------------------------- */

async function tryGrowwChain(
  cleanSym: string,
  expiry: string | undefined,
  spotHint: number | undefined,
  now: number,
  failures: string[],
): Promise<NormalizedOptionChain | null> {
  await ensureGrowwCredentialsLoaded();
  const st = getUnifiedGrowwStatus();
  if (!st.configured || !st.connected || st.isExpired) {
    failures.push(st.lastError || "Groww Market Data API: credentials not connected.");
    return null;
  }
  try {
    const target = resolveGrowwUnderlyingKey(cleanSym);
    const expiries = await fetchGrowwUiExpiries(target.instrumentKey);
    const today = new Date(now + 330 * 60_000).toISOString().slice(0, 10);
    const targetExpiry =
      (expiry && isValidExpiry(expiry) ? expiry : undefined) ||
      pickNearestExpiry(expiries, today) ||
      expiries[0];
    if (!targetExpiry) {
      failures.push(`Groww API: no expiries available for ${cleanSym}.`);
      return null;
    }
    const raw = await fetchGrowwUiOptionChain(target.instrumentKey, targetExpiry);
    if (!raw || raw.rows.length === 0) {
      failures.push(`Groww API: empty option chain for ${cleanSym} (${targetExpiry}).`);
      return null;
    }
    recordGrowwMarketDataSuccess(cleanSym);
    const parsedRows: ParsedChainRow[] = raw.rows.map((r) => ({
      strike: r.strike,
      ce: {
        ltp: r.call.ltp,
        bid: r.call.bid ?? undefined,
        bidQty: r.call.bidQty ?? undefined,
        ask: r.call.ask ?? undefined,
        askQty: r.call.askQty ?? undefined,
        oi: r.call.oi,
        prevOi: r.call.prevOi,
        volume: r.call.volume,
        iv: r.call.iv,
        delta: r.call.delta,
        gamma: r.call.gamma,
        theta: r.call.theta,
        vega: r.call.vega,
        rho: r.call.rho ?? 0,
      },
      pe: {
        ltp: r.put.ltp,
        bid: r.put.bid ?? undefined,
        bidQty: r.put.bidQty ?? undefined,
        ask: r.put.ask ?? undefined,
        askQty: r.put.askQty ?? undefined,
        oi: r.put.oi,
        prevOi: r.put.prevOi,
        volume: r.put.volume,
        iv: r.put.iv,
        delta: r.put.delta,
        gamma: r.put.gamma,
        theta: r.put.theta,
        vega: r.put.vega,
        rho: r.put.rho ?? 0,
      },
    }));
    const spot = pos(raw.spot) ?? pos(spotHint) ?? 0;
    const marketOpen = isMarketOpenAt(new Date(now), false);
    const chain = assembleChain({
      symbol: cleanSym,
      spot,
      expiry: targetExpiry,
      availableExpiries: expiries.length > 0 ? expiries : [targetExpiry],
      rows: parsedRows,
      provider: "Groww API",
      dataSource: raw.stale ? "groww-cache" : "groww",
      freshnessStatus: raw.stale
        ? marketOpen
          ? "STALE"
          : "MARKET_CLOSED"
        : classifyFreshness({ asOfMs: raw.generatedAt || now, nowMs: now, marketOpen, feed: "realtime" }),
      providerTimestamp: raw.generatedAt || now,
      now,
      notes: [
        "Streamed via authorized Groww Market Data API v1 option chain",
        "InvestIQ calculates independent BSM-Dividend / Black-76 Greeks & IV validation over market inputs",
      ],
      isSimulated: false,
    });
    if (!chain) failures.push("Groww API: option chain had no usable rows or spot.");
    return chain;
  } catch (e) {
    const msg = safeErrorMessage(e, "Groww option chain failed");
    failures.push(`Groww API: ${msg}`);
    return null;
  }
}

async function tryUpstoxChain(
  cleanSym: string,
  expiry: string | undefined,
  spotHint: number | undefined,
  now: number,
  failures: string[],
): Promise<NormalizedOptionChain | null> {
  const store = getMarketDataStoreState();
  if (!store.accessToken) {
    failures.push("Upstox v2: access token not configured.");
    return null;
  }
  try {
    const key = await resolveUpstoxInstrumentKey(cleanSym, store.accessToken);
    if (!key) {
      failures.push(`Upstox v2: no instrument key mapping for ${cleanSym}.`);
      return null;
    }
    const expiries = await fetchUpstoxExpiries(key, store.accessToken);
    const today = new Date(now + 330 * 60_000).toISOString().slice(0, 10);
    const targetExpiry =
      expiry && expiries.includes(expiry) ? expiry : (pickNearestExpiry(expiries, today) ?? expiries[0]);
    if (!targetExpiry) {
      failures.push(`Upstox v2: no active expiries for ${cleanSym}.`);
      return null;
    }
    const raw = await fetchUpstoxOptionChain(key, targetExpiry, store.accessToken);
    if (!raw || raw.rows.length === 0) {
      failures.push("Upstox v2: option chain returned empty rows.");
      return null;
    }
    recordMarketDataTick(cleanSym);
    const parsedRows: ParsedChainRow[] = raw.rows.map((r) => ({
      strike: r.strike,
      ce: {
        ltp: r.call.ltp,
        bid: r.call.bid,
        bidQty: r.call.bidQty,
        ask: r.call.ask,
        askQty: r.call.askQty,
        oi: r.call.oi,
        prevOi: r.call.prevOi,
        volume: r.call.volume,
        iv: r.call.iv,
        delta: r.call.delta,
        gamma: r.call.gamma,
        theta: r.call.theta,
        vega: r.call.vega,
      },
      pe: {
        ltp: r.put.ltp,
        bid: r.put.bid,
        bidQty: r.put.bidQty,
        ask: r.put.ask,
        askQty: r.put.askQty,
        oi: r.put.oi,
        prevOi: r.put.prevOi,
        volume: r.put.volume,
        iv: r.put.iv,
        delta: r.put.delta,
        gamma: r.put.gamma,
        theta: r.put.theta,
        vega: r.put.vega,
      },
    }));
    const marketOpen = isMarketOpenAt(new Date(now), false);
    const chain = assembleChain({
      symbol: cleanSym,
      spot: pos(raw.spot) ?? pos(spotHint) ?? 0,
      expiry: targetExpiry,
      availableExpiries: expiries,
      rows: parsedRows,
      provider: "Upstox v2",
      dataSource: raw.stale ? "upstox-cache" : "upstox",
      freshnessStatus: raw.stale
        ? marketOpen
          ? "STALE"
          : "MARKET_CLOSED"
        : classifyFreshness({ asOfMs: raw.generatedAt || now, nowMs: now, marketOpen, feed: "realtime" }),
      providerTimestamp: raw.generatedAt || now,
      now,
      notes: [
        "Streamed via authorized Upstox v2 Option Chain API",
        "InvestIQ calculates independent BSM Greeks & IV validation over market inputs",
      ],
      isSimulated: false,
    });
    if (!chain) failures.push("Upstox v2: option chain had no usable rows or spot.");
    return chain;
  } catch (e) {
    const msg = safeErrorMessage(e, "Upstox option chain failed", [store.accessToken]);
    recordMarketDataError(msg);
    failures.push(`Upstox v2: ${msg}`);
    return null;
  }
}

async function tryCustomRestChain(
  cleanSym: string,
  expiry: string | undefined,
  spotHint: number | undefined,
  now: number,
  failures: string[],
): Promise<NormalizedOptionChain | null> {
  const store = getMarketDataStoreState();
  if (!store.baseUrl) {
    failures.push("Custom Market Data feed URL not configured.");
    return null;
  }
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    const secret = store.accessToken || store.apiKey;
    if (secret) {
      headers.Authorization = `Bearer ${secret}`;
      headers["x-api-key"] = secret;
    }
    const qs = new URLSearchParams({ symbol: cleanSym, ...(expiry ? { expiry } : {}) });
    const res = await fetchWithRetry(
      `${store.baseUrl}/option-chain?${qs.toString()}`,
      { headers },
      { timeoutMs: 10_000, retries: 1 },
    );
    if (!res.ok) {
      const msg = `Authorized Market Feed returned HTTP ${res.status}`;
      recordMarketDataError(msg);
      failures.push(msg);
      return null;
    }
    const j = (await res.json()) as {
      spot?: number;
      expiry?: string;
      availableExpiries?: string[];
      rows?: ParsedChainRow[];
    };
    const rows = Array.isArray(j.rows) ? j.rows : [];
    const targetExpiry = j.expiry || expiry || "";
    const spot = pos(j.spot) ?? pos(spotHint) ?? 0;
    if (!targetExpiry || rows.length === 0 || spot <= 0) {
      failures.push("Authorized Market Feed returned incomplete option chain.");
      return null;
    }
    recordMarketDataTick(cleanSym);
    const marketOpen = isMarketOpenAt(new Date(now), false);
    return assembleChain({
      symbol: cleanSym,
      spot,
      expiry: targetExpiry,
      availableExpiries: Array.isArray(j.availableExpiries) ? j.availableExpiries : [targetExpiry],
      rows,
      provider: "Authorized Market Feed",
      dataSource: "custom_rest",
      freshnessStatus: classifyFreshness({ asOfMs: now, nowMs: now, marketOpen, feed: "realtime" }),
      providerTimestamp: now,
      now,
      notes: ["Streamed via Authorized External Market Data Feed"],
      isSimulated: false,
    });
  } catch (e) {
    const msg = safeErrorMessage(e, "Custom Market Feed request failed");
    recordMarketDataError(msg);
    failures.push(msg);
    return null;
  }
}

async function tryIndianMarketData(
  cleanSym: string,
  expiry: string | undefined,
  spotHint: number | undefined,
  now: number,
  failures: string[],
): Promise<NormalizedOptionChain | null> {
  await Promise.all([ensureGrowwCredentialsLoaded(), ensureMarketDataProviderLoaded()]);
  const provider = resolveActiveMarketDataProvider();

  if (provider === "upstox") {
    return tryUpstoxChain(cleanSym, expiry, spotHint, now, failures);
  }
  if (provider === "custom_rest") {
    return tryCustomRestChain(cleanSym, expiry, spotHint, now, failures);
  }
  if (provider === "groww") {
    return tryGrowwChain(cleanSym, expiry, spotHint, now, failures);
  }

  const growwSt = getUnifiedGrowwStatus();
  failures.push(
    growwSt.lastError ||
      "Groww Market Data API is DISCONNECTED. Connect Groww API credentials or an alternative Market Data Provider in Admin Panel -> API Keys.",
  );
  return null;
}

function globalFeedEnabled(): boolean {
  return process.env.ENABLE_GLOBAL_OPTIONS_FEED === "true";
}

async function tryGlobal(
  cleanSym: string,
  expiry: string | undefined,
  now: number,
  failures: string[],
): Promise<NormalizedOptionChain | null> {
  const g = GLOBAL_UNDERLYINGS[cleanSym];
  if (!g) return null;
  if (!globalFeedEnabled()) {
    failures.push(
      "Global feed: disabled. Set ENABLE_GLOBAL_OPTIONS_FEED=true to use CBOE delayed quotes (review CBOE's terms of use first).",
    );
    return null;
  }
  if (!g.feed) {
    failures.push(`Global feed: no CBOE delayed-quote file for ${g.label}.`);
    return null;
  }
  try {
    const res = await fetchWithRetry(
      `https://cdn-api.cboe.com/api/global/delayed_quotes/options/${g.feed}.json`,
      { headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 InvestIQ" } },
      { timeoutMs: 12_000, retries: 1 },
    );
    if (!res.ok) {
      failures.push(`Global feed: HTTP ${res.status}.`);
      return null;
    }
    const text = await res.text();
    const today = new Date(now).toISOString().slice(0, 10);
    const parsed = parseCboeChainText(text, (all) =>
      expiry && all.includes(expiry) ? expiry : pickNearestExpiry(all, today),
    );
    if (!parsed || !parsed.expiry || !parsed.spot) {
      failures.push("Global feed: unrecognised payload.");
      return null;
    }
    const byStrike = new Map<number, ParsedChainRow>();
    for (const o of parsed.options) {
      const row = byStrike.get(o.strike) ?? { strike: o.strike, ce: {}, pe: {} };
      const side = o.type === "CE" ? "ce" : "pe";
      // SPX and SPXW can list the same strike: keep the more liquid contract.
      if ((o.leg.oi ?? 0) >= (row[side].oi ?? -1)) row[side] = o.leg;
      byStrike.set(o.strike, row);
    }
    const asOf = parsed.timestampMs ?? now;
    const marketOpen = isMarketOpenAt(new Date(now), true);
    return assembleChain({
      symbol: cleanSym,
      spot: parsed.spot,
      expiry: parsed.expiry,
      availableExpiries: parsed.expiries.slice(0, 24),
      rows: [...byStrike.values()],
      provider: "CBOE / CME Global",
      dataSource: "cboe-delayed",
      freshnessStatus: classifyFreshness({ asOfMs: asOf, nowMs: now, marketOpen, feed: "delayed" }),
      providerTimestamp: asOf,
      now,
      notes: [
        "CBOE delayed quotes (about 15 minutes behind); not a real-time feed",
        "Greeks and IV are CBOE-supplied",
      ],
      isSimulated: false,
    });
  } catch (e) {
    failures.push(`Global feed: ${safeErrorMessage(e, "request failed")}`);
    return null;
  }
}

/* ----------------------------------------------------------------------------------------- */
/* Fallbacks                                                                                 */
/* ----------------------------------------------------------------------------------------- */

function unavailableChain(
  symbol: string,
  expiry: string | undefined,
  now: number,
  failures: string[],
): NormalizedOptionChain {
  return {
    symbol,
    underlyingPrice: 0,
    expiryDate: expiry ?? "",
    availableExpiries: [],
    atmStrike: 0,
    daysToExpiry: 0,
    timestamp: new Date(now).toISOString(),
    pcr: 0,
    pcrDefinition: PCR_DEFINITION,
    maxPain: 0,
    maxPainStrike: 0,
    totalCallOi: 0,
    totalPutOi: 0,
    totalCallVolume: 0,
    totalPutVolume: 0,
    rows: [],
    strikes: [],
    provider: "Internal Baseline",
    providerTimestamp: now,
    retrievedAt: now,
    freshnessStatus: "STALE",
    dataQualityNotes: [
      `No live option-chain data is available for ${symbol}; nothing was substituted.`,
      ...failures,
    ],
    isSimulated: false,
    dataSource: "unavailable",
    unavailable: true,
  };
}

/**
 * Model chain for ALLOW_MOCK_DATA === "true" only. Every number comes from a Black-Scholes model
 * around a static or caller-supplied spot and is flagged isSimulated: true.
 */
function generateBaselineNormalizedOptionChain(
  symbol: string,
  expiry: string | undefined,
  now: number,
  spotPrice: number | undefined,
  failures: string[],
): NormalizedOptionChain {
  const cfg = BASELINE_REFERENCE[symbol] ?? BASELINE_REFERENCE.NIFTY;
  const spot = pos(spotPrice) ?? cfg.spot;
  const step = cfg.step;

  const d = new Date(now);
  const add = (4 - d.getUTCDay() + 7) % 7 || 7;
  const expiryDate =
    expiry && isValidExpiry(expiry)
      ? expiry
      : new Date(now + add * 86_400_000).toISOString().slice(0, 10);
  const tYears = calculateTimeToExpiryYears(expiryDate, d);

  const atm = Math.round(spot / step) * step;
  const rows: ParsedChainRow[] = [];
  for (let i = -10; i <= 10; i++) {
    const strike = atm + i * step;
    const decay = Math.exp(-Math.abs(strike - spot) / (step * 8));
    const cOi = Math.round(650000 * decay + 45000);
    const pOi = Math.round(720000 * decay + 52000);
    const baseIv = 14.8 + (strike < spot ? 1.5 : -0.8);
    const cPx = Math.max(
      1,
      calculateGreeks({
        spot,
        strike,
        timeToExpiryYears: tYears,
        volatility: baseIv / 100,
        type: "CE",
      }).price,
    );
    const pPx = Math.max(
      1,
      calculateGreeks({
        spot,
        strike,
        timeToExpiryYears: tYears,
        volatility: (baseIv + 0.6) / 100,
        type: "PE",
      }).price,
    );
    rows.push({
      strike,
      ce: {
        ltp: cPx,
        bid: cPx * 0.99,
        ask: cPx * 1.01,
        oi: cOi,
        prevOi: Math.round(cOi * 0.92),
        volume: Math.round(180000 * decay + 12000),
        iv: baseIv,
      },
      pe: {
        ltp: pPx,
        bid: pPx * 0.99,
        ask: pPx * 1.01,
        oi: pOi,
        prevOi: Math.round(pOi * 0.88),
        volume: Math.round(195000 * decay + 14000),
        iv: baseIv + 0.6,
      },
    });
  }

  const chain = assembleChain({
    symbol,
    spot,
    expiry: expiryDate,
    availableExpiries: [expiryDate],
    rows,
    provider: "Internal Baseline",
    dataSource: "baseline-model",
    freshnessStatus: "STALE",
    providerTimestamp: now,
    now,
    notes: [
      "SIMULATED: model-generated chain (ALLOW_MOCK_DATA=true). Prices, OI and volume are not market data.",
      "Connect Groww Market Data API credentials for live broker data",
      ...failures,
    ],
    isSimulated: true,
  });
  // assembleChain only returns null for empty/invalid input, which cannot happen here.
  return chain ?? unavailableChain(symbol, expiry, now, failures);
}

/* ----------------------------------------------------------------------------------------- */
/* Unified fetcher                                                                           */
/* ----------------------------------------------------------------------------------------- */

const CHAIN_TTL_MS = 8_000;
const CHAIN_STALE_MAX_MS = 10 * 60_000;
const chainCache = new TtlCache<NormalizedOptionChain>(40);
const inflight = new Map<string, Promise<NormalizedOptionChain>>();

subscribeMarketDataReconnect(() => {
  chainCache.clear();
  inflight.clear();
});

async function resolveChain(
  cleanSym: string,
  expiry: string | undefined,
  spotHint: number | undefined,
  cacheKey: string,
): Promise<NormalizedOptionChain> {
  const now = Date.now();
  const failures: string[] = [];
  const isGlobal = Boolean(GLOBAL_UNDERLYINGS[cleanSym]);

  let chain: NormalizedOptionChain | null = null;
  if (isGlobal) {
    chain = await tryGlobal(cleanSym, expiry, now, failures);
  } else {
    chain = await tryIndianMarketData(cleanSym, expiry, spotHint, now, failures);
  }

  if (chain) {
    chainCache.set(cacheKey, chain);
    return chain;
  }

  const stale = chainCache.getStale(cacheKey, CHAIN_STALE_MAX_MS);
  if (stale) {
    const marketOpen = isMarketOpenAt(new Date(now), isGlobal);
    return {
      ...stale.value,
      freshnessStatus: marketOpen ? "STALE" : "MARKET_CLOSED",
      dataSource: `${stale.value.dataSource ?? "provider"}-cache`,
      dataQualityNotes: [
        `Live providers unreachable: serving the last real chain (${Math.round(stale.ageMs / 1000)}s old).`,
        ...stale.value.dataQualityNotes,
        ...failures,
      ],
    };
  }

  if (allowMockData()) {
    return generateBaselineNormalizedOptionChain(cleanSym, expiry, now, spotHint, failures);
  }
  return unavailableChain(cleanSym, expiry, now, failures);
}

/**
 * Unified provider options data fetcher. See the file header for the provider order and the
 * behaviour when no provider answers. `spotPrice` is only a hint (clamped) used when a provider
 * response omits the underlying price or, with ALLOW_MOCK_DATA, to centre the model chain.
 */
export async function getNormalizedOptionChain(
  symbol: string,
  expiry?: string,
  spotPrice?: number,
): Promise<NormalizedOptionChain> {
  const now = Date.now();
  const cleanSym = canonicalSymbol(symbol);
  if (!cleanSym) {
    return unavailableChain(String(symbol ?? "").slice(0, 24), expiry, now, [
      "Invalid or empty symbol.",
    ]);
  }
  const safeExpiry = expiry && isValidExpiry(expiry) ? expiry : undefined;
  const spotHint =
    typeof spotPrice === "number" && Number.isFinite(spotPrice) && spotPrice > 0 && spotPrice < 1e7
      ? spotPrice
      : undefined;

  const cacheKey = `${cleanSym}|${safeExpiry ?? ""}`;
  const fresh = chainCache.get(cacheKey, CHAIN_TTL_MS);
  if (fresh) return fresh;

  const pending = inflight.get(cacheKey);
  if (pending) return pending;

  const p = resolveChain(cleanSym, safeExpiry, spotHint, cacheKey).finally(() => {
    inflight.delete(cacheKey);
  });
  inflight.set(cacheKey, p);
  const chain = await p;
  if (expiry && !safeExpiry) {
    return {
      ...chain,
      dataQualityNotes: [
        ...chain.dataQualityNotes,
        "Ignored malformed expiry (expected YYYY-MM-DD).",
      ],
    };
  }
  return chain;
}

export const optionsDataProvider = {
  getOptionChain: getNormalizedOptionChain,
  getGreeksEngineStatus: getInvestiqGreeksEngineStatus,
  getMarketDataStatus: getMarketDataProviderInfo,
  getGrowwStatus: getGrowwProviderStatus,
};
