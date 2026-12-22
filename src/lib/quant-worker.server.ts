import {
  calculateGreeks,
  calculateTimeToExpiryYears,
  evaluateLegIvWithReliability,
  fitQuadraticIvSmile,
  summarizeChainGreeksInputs,
  validateGreeksMarketInputs,
  type DteConvention,
  type GreeksPricingModel,
  type IvSmoothingMode,
  type OptionPriceSource,
} from "./greeks-service.ts";
import { buildDeterministicQuantBrief } from "./quant-ai-analyzer.ts";
import { fetchUpstoxNearestFuturesQuote, getCachedUpstoxLotSize } from "./upstox.server.ts";
import { UPSTOX_UNDERLYINGS } from "./upstox-chain-adapter.server.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
} from "./upstox-token-store.server.ts";
import {
  ensureMarketDataProviderLoaded,
  getMarketDataProviderStatus,
} from "./market-data-store.server.ts";
import { getInstrumentBars } from "./market-data-provider.server.ts";
import {
  getMarketDataProviderInfo,
  getNormalizedOptionChain,
  type NormalizedOptionChain,
  type NormalizedOptionLeg,
} from "./options-data-provider.server.ts";
import { fnoMarketDataService } from "./services/fnoMarketDataService.ts";
import { optionsGreeksDataService } from "./services/optionsGreeksDataService.ts";
import { greeksAnalysisService } from "./services/greeksAnalysisService.ts";
import { fnoSignalAnalysisService } from "./services/fnoSignalAnalysisService.ts";
import { tradeCandidateService } from "./services/tradeCandidateService.ts";
import { tradingSessionService } from "./services/tradingSessionService.ts";
import { WORKSTATION_INSTRUMENTS } from "./workstation-config.ts";
import { appUrl } from "./app-url.ts";
import { analyzeCombinedFnoAndGreeks, type FusionStrikeInput } from "./fno-greeks-fusion.ts";
import { computeGeekScoreAnalysis } from "./geek-score-engine.ts";
import { computeTechnicalSnapshot } from "./services/fnoSignalAnalysisService.ts";
import type {
  GeekScoreHistoryPoint,
  GeekViewPayload,
  QuantFactorDetail,
  QuantTerminalPayload,
  QuantTradeCandidate,
} from "./quant-client.ts";

const DIVIDEND_YIELDS: Record<string, number> = {
  NIFTY: 0.012,
  BANKNIFTY: 0.008,
  FINNIFTY: 0.009,
  MIDCPNIFTY: 0.011,
  SENSEX: 0.012,
};

const WORKSTATION_LABEL_MAP: Record<string, string> = {
  NIFTY: "NIFTY 50",
  BANKNIFTY: "BANK NIFTY",
  FINNIFTY: "FIN NIFTY",
  MIDCPNIFTY: "MIDCAP NIFTY",
  SENSEX: "SENSEX",
};

type GreeksTimePoint = NonNullable<GeekViewPayload["geek_view"]>["greeks_vs_time"][number];
type PcrTimePoint = NonNullable<GeekViewPayload["geek_view"]>["pcr_history"][number];

const greeksHistoryCache = new Map<string, GreeksTimePoint[]>();
const pcrHistoryCache = new Map<string, PcrTimePoint[]>();
const geekScoreHistoryCache = new Map<string, GeekScoreHistoryPoint[]>();
const MAX_HISTORY_POINTS = 60;

export function normalizeUnderlyingCode(raw: string | null | undefined): string {
  const clean = (raw || "NIFTY").trim().toUpperCase();
  if (clean.includes("BANKNIFTY") || clean.includes("BANK NIFTY") || clean.includes("NIFTY BANK")) {
    return "BANKNIFTY";
  }
  if (clean.includes("FINNIFTY") || clean.includes("FIN NIFTY")) return "FINNIFTY";
  if (clean.includes("MIDCPNIFTY") || clean.includes("MIDCAP")) return "MIDCPNIFTY";
  if (clean.includes("SENSEX")) return "SENSEX";
  if (clean.includes("NIFTY")) return "NIFTY";
  return clean.replace(/\.NS$/i, "").replace(/[^A-Z0-9_-]/g, "") || "NIFTY";
}

function classifyOiBuildup(priceChange: number, oiChange: number): string {
  if (oiChange === 0 || Math.abs(priceChange) < 1e-6) return "NEUTRAL";
  if (priceChange > 0 && oiChange > 0) return "LONG_BUILDUP";
  if (priceChange < 0 && oiChange > 0) return "SHORT_BUILDUP";
  if (priceChange > 0 && oiChange < 0) return "SHORT_COVERING";
  return "LONG_UNWINDING";
}

function computeHistoricalVol20(closes: number[]): number | null {
  if (closes.length < 21) return null;
  const tail = closes.slice(-21);
  const rets: number[] = [];
  for (let i = 1; i < tail.length; i++) {
    if (tail[i - 1] <= 0 || tail[i] <= 0) return null;
    rets.push(Math.log(tail[i] / tail[i - 1]));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (rets.length - 1);
  return +(Math.sqrt(variance) * Math.sqrt(252) * 100).toFixed(2);
}

function formatIstClock(d: Date): string {
  return d.toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function appendRolling<T>(map: Map<string, T[]>, key: string, item: T): T[] {
  const arr = [...(map.get(key) ?? []), item];
  if (arr.length > MAX_HISTORY_POINTS) arr.splice(0, arr.length - MAX_HISTORY_POINTS);
  map.set(key, arr);
  return arr;
}

interface LegEvalParams {
  spot: number;
  timeToExpiryYears: number;
  riskFreeRate: number;
  dividendYield: number;
  pricingModel: GreeksPricingModel;
  dteBasis: DteConvention;
  priceSource: OptionPriceSource;
  futuresPrice?: number;
}

function solveLegRawIv(
  leg: NormalizedOptionLeg,
  p: LegEvalParams,
): {
  mark: number;
  iv: number | null;
  ivReliable: boolean;
  spreadPct: number | null;
  qualityFlags: string[];
} {
  const evalIv = evaluateLegIvWithReliability({
    spot: p.spot,
    futuresPrice: p.futuresPrice,
    strike: leg.strikePrice,
    timeToExpiryYears: p.timeToExpiryYears,
    type: leg.type,
    ltp: leg.ltp,
    bid: leg.bid,
    ask: leg.ask,
    volume: leg.volume,
    oi: leg.openInterest,
    pricingModel: p.pricingModel,
    riskFreeRate: p.riskFreeRate,
    dividendYield: p.dividendYield,
    dteBasis: p.dteBasis,
    priceSource: p.priceSource,
  });
  return {
    mark: evalIv.markPrice ?? leg.ltp,
    iv: evalIv.ivPct,
    ivReliable: evalIv.ivReliable,
    spreadPct: evalIv.spreadPct,
    qualityFlags: evalIv.qualityFlags,
  };
}

function resolveLotSize(code: string, wsName: string): number {
  const dynamicLot = getCachedUpstoxLotSize(code);
  if (dynamicLot && dynamicLot > 0) return dynamicLot;
  const fromUpstox = UPSTOX_UNDERLYINGS.find(
    (u) => u.label === code || u.name.toUpperCase() === wsName,
  );
  return fromUpstox?.lotSize ?? WORKSTATION_INSTRUMENTS[wsName]?.lotSize ?? 25;
}

function evalProprietaryLeg(leg: NormalizedOptionLeg, ivPct: number | null, p: LegEvalParams) {
  if (!ivPct || ivPct <= 0 || p.spot <= 0 || p.timeToExpiryYears <= 0) return null;
  const g = calculateGreeks({
    spot: p.spot,
    strike: leg.strikePrice,
    timeToExpiryYears: p.timeToExpiryYears,
    volatility: ivPct / 100,
    riskFreeRate: p.riskFreeRate,
    dividendYield: p.dividendYield,
    pricingModel: p.pricingModel,
    futuresPrice: p.futuresPrice,
    dteBasis: p.dteBasis,
    type: leg.type,
  });
  return {
    iv: +ivPct.toFixed(2),
    price: g.price,
    delta: +g.delta.toFixed(5),
    gamma: +g.gamma.toFixed(6),
    theta: +g.theta.toFixed(4),
    vega: +g.vega.toFixed(4),
    rho: +g.rho.toFixed(4),
    vanna: g.vanna,
    charm: g.charm,
    volga: g.volga,
  };
}

export function getWorkerQuantHealth() {
  const session = tradingSessionService.getSessionInfo(new Date(), "NIFTY 50");
  const token = getUnifiedUpstoxStatus();
  const md = getMarketDataProviderStatus();
  const marketConnected = md.connected || (token.connected && !token.isExpired);
  return {
    status: "ok",
    service: "InvestIQ Proprietary Quantitative Engine",
    model_version: "INVESTIQ_PROPRIETARY_GBS_v2.0",
    data_source: md.provider !== "none" ? md.providerLabel : "upstox",
    upstox_credentials_configured: token.configured,
    upstox_market_data_api: token.connected && !token.isExpired ? "CONNECTED" : "DISCONNECTED",
    market_data_provider: md.status,
    quant_engine: "RUNNING",
    session: { phase: session.phase, description: session.sessionText },
    health: {
      authenticated: marketConnected,
      token_validated: token.tokenValidated,
      validated_at: token.validatedAt,
      feed_connected: marketConnected,
      last_tick_at: md.lastTickAt ?? token.lastMarketDataAt,
      expiring_soon: token.expiringSoon,
      minutes_remaining: token.minutesRemaining,
      ws_connected: marketConnected,
      ws_reconnect_count: 0,
      is_stale: !marketConnected,
      last_error: marketConnected ? null : (md.lastError ?? token.lastError),
      redis_connected: false,
      db_connected: token.persistedSource === "database" || token.persistedSource === "cloud_vault",
    },
    timestamp: new Date().toISOString(),
  };
}

export async function getWorkerGeekView(params: {
  underlying?: string;
  expiry?: string;
  optionType?: "ALL" | "CE" | "PE";
  strikeWindow?: number;
  model?: GreeksPricingModel;
  riskFreeRate?: number;
  dividendYield?: number;
  dteBasis?: DteConvention;
  priceSource?: OptionPriceSource;
  ivMode?: IvSmoothingMode;
}): Promise<GeekViewPayload> {
  await Promise.all([ensureUpstoxCredentialsLoaded(), ensureMarketDataProviderLoaded()]);
  const code = normalizeUnderlyingCode(params.underlying);
  const wsName = WORKSTATION_LABEL_MAP[code] ?? code;
  const optionType = params.optionType ?? "ALL";
  const strikeWindow = params.strikeWindow ?? 10;
  const session = tradingSessionService.getSessionInfo(new Date(), wsName);
  const mdStatus = getMarketDataProviderStatus();
  const upstoxStatus = getUnifiedUpstoxStatus();
  const health = getWorkerQuantHealth().health;

  if (!mdStatus.connected && (!upstoxStatus.connected || upstoxStatus.isExpired)) {
    return {
      available: false,
      status: "MARKET_DATA_DISCONNECTED",
      underlying: code,
      reason:
        mdStatus.lastError ||
        upstoxStatus.lastError ||
        "Upstox Market Data API is DISCONNECTED. Configure Upstox API credentials in Admin Panel -> API Keys.",
      session: { phase: session.phase, description: session.sessionText },
      health,
    };
  }

  let chain: NormalizedOptionChain;
  try {
    chain = await getNormalizedOptionChain(code, params.expiry);
  } catch (err) {
    return {
      available: false,
      status: "UPSTOX_UNAVAILABLE",
      underlying: code,
      reason: err instanceof Error ? err.message : "Failed to load option chain from Upstox.",
      session: { phase: session.phase, description: session.sessionText },
      health,
    };
  }

  if (chain.unavailable || chain.isSimulated || !chain.rows.length || chain.underlyingPrice <= 0) {
    return {
      available: false,
      status: "UPSTOX_UNAVAILABLE",
      underlying: code,
      reason:
        chain.dataQualityNotes?.join(" · ") || "Upstox option chain unavailable or token expired.",
      session: { phase: session.phase, description: session.sessionText },
      health,
    };
  }

  const now = new Date();
  const spot = chain.underlyingPrice;
  const expiryDate = chain.expiryDate;
  const model: GreeksPricingModel = params.model ?? "BSM_DIVIDEND";
  const dteBasis: DteConvention = params.dteBasis === 252 ? 252 : 365;
  const priceSource: OptionPriceSource = params.priceSource ?? "MID_OR_LTP";
  const ivMode: IvSmoothingMode = params.ivMode ?? "RAW_SOLVED";
  const r =
    params.riskFreeRate !== undefined && Number.isFinite(params.riskFreeRate)
      ? params.riskFreeRate
      : 0.068;
  const q =
    params.dividendYield !== undefined && Number.isFinite(params.dividendYield)
      ? params.dividendYield
      : (DIVIDEND_YIELDS[code] ?? 0.01);
  const tYears = calculateTimeToExpiryYears(expiryDate, now, dteBasis);
  const carryForward = +(spot * Math.exp((r - q) * tYears)).toFixed(2);
  const lotSize = resolveLotSize(code, wsName);

  // Discover live nearest futures quote (only when supported by Upstox search & market-quote plan)
  const futQuote = await fetchUpstoxNearestFuturesQuote(code, spot).catch(() => ({
    available: false as const,
    reason: "Upstox futures discovery unavailable.",
  }));
  const liveFuturesPrice =
    futQuote.available && futQuote.futuresLtp && futQuote.futuresLtp > 0
      ? futQuote.futuresLtp
      : undefined;
  const forwardPrice =
    model === "BLACK_76_FUTURES" && liveFuturesPrice ? liveFuturesPrice : carryForward;

  const evalParams: LegEvalParams = {
    spot,
    timeToExpiryYears: tYears,
    riskFreeRate: r,
    dividendYield: q,
    pricingModel: model,
    dteBasis,
    priceSource,
    futuresPrice: liveFuturesPrice,
  };

  // Multi-expiry lookahead (next 2 expiries, bounded parallel fetch with graceful error tolerance)
  const secondaryExpiries = (chain.availableExpiries ?? [])
    .filter((e) => e !== expiryDate)
    .slice(0, 2);
  const secondaryChainsPromise = secondaryExpiries.length
    ? Promise.allSettled(secondaryExpiries.map((exp) => getNormalizedOptionChain(code, exp)))
    : Promise.resolve([]);

  // Daily historical (for HV-20) and 5m intraday candles (for F&O + Geeks combined trade setup)
  let hv20: number | null = null;
  let intradayBars: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }> = [];
  try {
    const [dailyRes, intraRes] = await Promise.all([
      getInstrumentBars({
        symbol: code,
        range: "1mo",
        minutes: 1440,
        isGlobal: false,
      }),
      getInstrumentBars({
        symbol: code,
        range: "5d",
        minutes: 5,
        isGlobal: false,
      }),
    ]);
    hv20 = dailyRes?.bars?.length
      ? computeHistoricalVol20(dailyRes.bars.map((b) => b.close))
      : null;
    intradayBars = intraRes?.bars ?? [];
  } catch {
    hv20 = null;
  }

  const atmIdx = chain.rows.reduce(
    (best, rRow, idx, arr) =>
      Math.abs(rRow.strike - spot) < Math.abs(arr[best].strike - spot) ? idx : best,
    0,
  );
  const lo = Math.max(0, atmIdx - strikeWindow);
  const hi = Math.min(chain.rows.length, atmIdx + strikeWindow + 1);
  const visibleRows = chain.rows.slice(lo, hi);

  const gexScale = spot * spot * 0.01;
  const greeksByStrike: NonNullable<GeekViewPayload["geek_view"]>["greeks_by_strike"] = [];
  const smile: NonNullable<GeekViewPayload["geek_view"]>["iv_smile_and_skew"]["smile"] = [];
  const oiHeatmap: NonNullable<GeekViewPayload["geek_view"]>["oi_heatmap"] = [];
  const gexStrikes: NonNullable<GeekViewPayload["geek_view"]>["gamma_exposure"]["strikes"] = [];
  const validationEntries: NonNullable<GeekViewPayload["greeks_validation"]>["entries"] = [];
  const buildupSummary: Record<string, number> = {};

  const inputValidationChecks: Array<{
    valid: boolean;
    crossed?: boolean;
    errors?: string[];
    solvedIv?: number | null;
  }> = [];
  const prelim = visibleRows.map((row) => {
    const ceCheck = validateGreeksMarketInputs({
      spot,
      strike: row.strike,
      timeToExpiryYears: tYears,
      type: "CE",
      ltp: row.ce.ltp,
      bid: row.ce.bid,
      ask: row.ce.ask,
      riskFreeRate: r,
      dividendYield: q,
    });
    const peCheck = validateGreeksMarketInputs({
      spot,
      strike: row.strike,
      timeToExpiryYears: tYears,
      type: "PE",
      ltp: row.pe.ltp,
      bid: row.pe.bid,
      ask: row.pe.ask,
      riskFreeRate: r,
      dividendYield: q,
    });
    const ceSolved = solveLegRawIv(row.ce, evalParams);
    const peSolved = solveLegRawIv(row.pe, evalParams);
    const rawCeIv = ceSolved.iv ?? (row.ce.impliedVolatility > 0 ? row.ce.impliedVolatility : null);
    const rawPeIv = peSolved.iv ?? (row.pe.impliedVolatility > 0 ? row.pe.impliedVolatility : null);
    inputValidationChecks.push(
      {
        valid: ceCheck.valid,
        crossed: ceCheck.errors.some((e) => e.includes("Crossed market")),
        errors: ceCheck.errors,
        solvedIv: rawCeIv,
      },
      {
        valid: peCheck.valid,
        crossed: peCheck.errors.some((e) => e.includes("Crossed market")),
        errors: peCheck.errors,
        solvedIv: rawPeIv,
      },
    );
    return {
      row,
      ceMark: ceSolved.mark,
      peMark: peSolved.mark,
      rawCeIv,
      rawPeIv,
      ceIvReliable: ceSolved.ivReliable,
      peIvReliable: peSolved.ivReliable,
      ceSpreadPct: ceSolved.spreadPct,
      peSpreadPct: peSolved.spreadPct,
      ceQualityFlags: ceSolved.qualityFlags,
      peQualityFlags: peSolved.qualityFlags,
    };
  });
  const inputValidationSummary = summarizeChainGreeksInputs({
    spot,
    results: inputValidationChecks,
  });

  const smoothCeMap =
    ivMode === "QUADRATIC_SMILE"
      ? fitQuadraticIvSmile(
          prelim.map((p) => ({
            strike: p.row.strike,
            rawIv: p.rawCeIv,
            weight: Math.max(1, p.row.ce.openInterest + p.row.ce.volume * 2),
          })),
          forwardPrice,
        )
      : null;
  const smoothPeMap =
    ivMode === "QUADRATIC_SMILE"
      ? fitQuadraticIvSmile(
          prelim.map((p) => ({
            strike: p.row.strike,
            rawIv: p.rawPeIv,
            weight: Math.max(1, p.row.pe.openInterest + p.row.pe.volume * 2),
          })),
          forwardPrice,
        )
      : null;

  const ivDiffs: number[] = [];
  const deltaDiffs: number[] = [];
  const priceErrors: number[] = [];
  const ceIvs: number[] = [];
  const peIvs: number[] = [];
  let totalCeVol = 0;
  let totalPeVol = 0;
  let totalCeOiChg = 0;
  let totalPeOiChg = 0;
  let peakCeOi = { strike: 0, oi: -1 };
  let peakPeOi = { strike: 0, oi: -1 };
  let peakGex = { strike: 0, absVal: -1 };
  let netGexTotal = 0;
  let grossGexTotal = 0;
  let totalNetDex = 0;
  let totalGrossDex = 0;
  let totalOiDailyThetaBurn = 0;
  const dexStrikes: NonNullable<
    NonNullable<GeekViewPayload["geek_view"]>["delta_exposure"]
  >["strikes"] = [];
  const strikeWisePcr: NonNullable<
    NonNullable<GeekViewPayload["geek_view"]>["pcr_breakdown"]
  >["strike_wise_pcr"] = [];
  const thetaBurnCandidates: Array<{
    strike: number;
    daily_theta_burn: number;
    dominant_side: "CE" | "PE";
  }> = [];
  const ivSurface: NonNullable<NonNullable<GeekViewPayload["geek_view"]>["iv_surface"]> = [];

  for (const {
    row,
    ceMark,
    peMark,
    rawCeIv,
    rawPeIv,
    ceIvReliable,
    peIvReliable,
    ceSpreadPct,
    peSpreadPct,
    ceQualityFlags,
    peQualityFlags,
  } of prelim) {
    const activeCeIv =
      (ivMode === "QUADRATIC_SMILE" ? smoothCeMap?.get(row.strike) : undefined) ?? rawCeIv;
    const activePeIv =
      (ivMode === "QUADRATIC_SMILE" ? smoothPeMap?.get(row.strike) : undefined) ?? rawPeIv;

    const ceCalc = evalProprietaryLeg(row.ce, activeCeIv, evalParams);
    const peCalc = evalProprietaryLeg(row.pe, activePeIv, evalParams);

    const ceIv = ceCalc?.iv ?? activeCeIv ?? null;
    const peIv = peCalc?.iv ?? activePeIv ?? null;
    if (ceIv) ceIvs.push(ceIv);
    if (peIv) peIvs.push(peIv);

    const ceDelta = ceCalc?.delta ?? row.ce.delta;
    const peDelta = peCalc?.delta ?? row.pe.delta;
    const ceGamma = ceCalc?.gamma ?? row.ce.gamma;
    const peGamma = peCalc?.gamma ?? row.pe.gamma;
    const ceTheta = ceCalc?.theta ?? row.ce.theta;
    const peTheta = peCalc?.theta ?? row.pe.theta;
    const ceVega = ceCalc?.vega ?? row.ce.vega;
    const peVega = peCalc?.vega ?? row.pe.vega;
    const ceRho = ceCalc?.rho ?? row.ce.rho ?? null;
    const peRho = peCalc?.rho ?? row.pe.rho ?? null;
    const vanna =
      ceCalc && peCalc
        ? +((ceCalc.vanna + peCalc.vanna) / 2).toFixed(5)
        : (ceCalc?.vanna ?? peCalc?.vanna ?? null);
    const volga =
      ceCalc && peCalc
        ? +((ceCalc.volga + peCalc.volga) / 2).toFixed(5)
        : (ceCalc?.volga ?? peCalc?.volga ?? null);
    const ceCharm = ceCalc?.charm ?? null;
    const peCharm = peCalc?.charm ?? null;

    const ceOiChg = row.ce.oiChange ?? 0;
    const peOiChg = row.pe.oiChange ?? 0;
    totalCeOiChg += ceOiChg;
    totalPeOiChg += peOiChg;
    totalCeVol += row.ce.volume ?? 0;
    totalPeVol += row.pe.volume ?? 0;

    if (row.ce.openInterest > peakCeOi.oi)
      peakCeOi = { strike: row.strike, oi: row.ce.openInterest };
    if (row.pe.openInterest > peakPeOi.oi)
      peakPeOi = { strike: row.strike, oi: row.pe.openInterest };

    const ceBuildup = classifyOiBuildup(row.ce.ltp > 0 ? 1 : 0, ceOiChg);
    const peBuildup = classifyOiBuildup(row.pe.ltp > 0 ? 1 : 0, peOiChg);
    buildupSummary[`CE_${ceBuildup}`] = (buildupSummary[`CE_${ceBuildup}`] ?? 0) + 1;
    buildupSummary[`PE_${peBuildup}`] = (buildupSummary[`PE_${peBuildup}`] ?? 0) + 1;

    const callGex = row.ce.openInterest * lotSize * (ceGamma ?? 0) * gexScale;
    const putGex = -(row.pe.openInterest * lotSize * (peGamma ?? 0) * gexScale);
    const grossGexOi =
      (row.ce.openInterest * Math.abs(ceGamma ?? 0) +
        row.pe.openInterest * Math.abs(peGamma ?? 0)) *
      lotSize *
      gexScale;
    const netGex = callGex + putGex;
    netGexTotal += netGex;
    grossGexTotal += grossGexOi;
    if (Math.abs(netGex) > peakGex.absVal)
      peakGex = { strike: row.strike, absVal: Math.abs(netGex) };

    // Delta Exposure (DEX) = OI * LotSize * Delta * Spot
    const ceDex = row.ce.openInterest * lotSize * (ceDelta ?? 0) * spot;
    const peDex = row.pe.openInterest * lotSize * (peDelta ?? 0) * spot;
    const netDex = ceDex + peDex;
    const grossDex = Math.abs(ceDex) + Math.abs(peDex);
    totalNetDex += netDex;
    totalGrossDex += grossDex;

    // Daily OI Theta burn across active strike contracts
    const ceThetaBurn = Math.abs(ceTheta ?? 0) * row.ce.openInterest * lotSize;
    const peThetaBurn = Math.abs(peTheta ?? 0) * row.pe.openInterest * lotSize;
    const strikeThetaBurn = ceThetaBurn + peThetaBurn;
    totalOiDailyThetaBurn += strikeThetaBurn;
    if (strikeThetaBurn > 0) {
      thetaBurnCandidates.push({
        strike: row.strike,
        daily_theta_burn: +strikeThetaBurn.toFixed(0),
        dominant_side: ceThetaBurn >= peThetaBurn ? "CE" : "PE",
      });
    }

    const sOiPcr =
      row.ce.openInterest > 0 ? +(row.pe.openInterest / row.ce.openInterest).toFixed(2) : null;
    const sVolPcr =
      (row.ce.volume ?? 0) > 0 ? +((row.pe.volume ?? 0) / (row.ce.volume ?? 0)).toFixed(2) : null;
    strikeWisePcr.push({ strike: row.strike, oi_pcr: sOiPcr, volume_pcr: sVolPcr });

    if (row.ce.greeksSource === "PROVIDER_SUPPLIED") {
      const ivDiff = ceIv !== null ? +Math.abs(ceIv - row.ce.impliedVolatility).toFixed(3) : null;
      const dDiff = +Math.abs(ceDelta - row.ce.delta).toFixed(4);
      const rDiff =
        ceRho !== null && Number.isFinite(row.ce.rho)
          ? +Math.abs(ceRho - row.ce.rho).toFixed(4)
          : null;
      const pDiff =
        ceCalc?.price !== undefined && ceMark > 0
          ? +Math.abs(ceCalc.price - ceMark).toFixed(2)
          : null;
      if (ivDiff !== null) ivDiffs.push(ivDiff);
      deltaDiffs.push(dDiff);
      if (pDiff !== null) priceErrors.push(pDiff);
      validationEntries.push({
        strike_price: row.strike,
        option_type: "CE",
        calculated_iv: ceIv,
        provider_iv: row.ce.impliedVolatility,
        iv_abs_diff: ivDiff,
        calculated_delta: ceDelta,
        provider_delta: row.ce.delta,
        delta_abs_diff: dDiff,
        calculated_rho: ceRho,
        provider_rho: row.ce.rho ?? null,
        rho_abs_diff: rDiff,
        market_price: ceMark > 0 ? +ceMark.toFixed(2) : null,
        theoretical_price: ceCalc?.price ?? null,
        price_abs_diff: pDiff,
      });
    }

    if (row.pe.greeksSource === "PROVIDER_SUPPLIED") {
      const ivDiff = peIv !== null ? +Math.abs(peIv - row.pe.impliedVolatility).toFixed(3) : null;
      const dDiff = +Math.abs(peDelta - row.pe.delta).toFixed(4);
      const rDiff =
        peRho !== null && Number.isFinite(row.pe.rho)
          ? +Math.abs(peRho - row.pe.rho).toFixed(4)
          : null;
      const pDiff =
        peCalc?.price !== undefined && peMark > 0
          ? +Math.abs(peCalc.price - peMark).toFixed(2)
          : null;
      if (ivDiff !== null) ivDiffs.push(ivDiff);
      deltaDiffs.push(dDiff);
      if (pDiff !== null) priceErrors.push(pDiff);
      validationEntries.push({
        strike_price: row.strike,
        option_type: "PE",
        calculated_iv: peIv,
        provider_iv: row.pe.impliedVolatility,
        iv_abs_diff: ivDiff,
        calculated_delta: peDelta,
        provider_delta: row.pe.delta,
        delta_abs_diff: dDiff,
        calculated_rho: peRho,
        provider_rho: row.pe.rho ?? null,
        rho_abs_diff: rDiff,
        market_price: peMark > 0 ? +peMark.toFixed(2) : null,
        theoretical_price: peCalc?.price ?? null,
        price_abs_diff: pDiff,
      });
    }

    const maskCe = optionType === "PE";
    const maskPe = optionType === "CE";

    greeksByStrike.push({
      strike: row.strike,
      is_atm: row.isAtm || row.strike === chain.atmStrike,
      ce_ltp: maskCe ? null : row.ce.ltp,
      pe_ltp: maskPe ? null : row.pe.ltp,
      ce_iv: maskCe ? null : ceIv,
      pe_iv: maskPe ? null : peIv,
      raw_ce_iv: maskCe ? null : rawCeIv,
      raw_pe_iv: maskPe ? null : rawPeIv,
      ce_delta: maskCe ? null : ceDelta,
      pe_delta: maskPe ? null : peDelta,
      ce_gamma: maskCe ? null : ceGamma,
      pe_gamma: maskPe ? null : peGamma,
      ce_theta: maskCe ? null : ceTheta,
      pe_theta: maskPe ? null : peTheta,
      ce_vega: maskCe ? null : ceVega,
      pe_vega: maskPe ? null : peVega,
      ce_rho: maskCe ? null : ceRho,
      pe_rho: maskPe ? null : peRho,
      vanna,
      ce_charm: maskCe ? null : ceCharm,
      pe_charm: maskPe ? null : peCharm,
      volga,
      theoretical_ce_price: maskCe ? null : (ceCalc?.price ?? null),
      theoretical_pe_price: maskPe ? null : (peCalc?.price ?? null),
      ce_oi: maskCe ? 0 : row.ce.openInterest,
      pe_oi: maskPe ? 0 : row.pe.openInterest,
      ce_oi_change: maskCe ? 0 : ceOiChg,
      pe_oi_change: maskPe ? 0 : peOiChg,
      ce_buildup: ceBuildup,
      pe_buildup: peBuildup,
      net_gex_proxy: +netGex.toFixed(2),
      gross_gex_oi: +grossGexOi.toFixed(2),
      ce_dex: +ceDex.toFixed(2),
      pe_dex: +peDex.toFixed(2),
      net_dex: +netDex.toFixed(2),
      ce_iv_reliable: ceIvReliable,
      pe_iv_reliable: peIvReliable,
      ce_spread_pct: ceSpreadPct,
      pe_spread_pct: peSpreadPct,
      ce_quality_flags: ceQualityFlags,
      pe_quality_flags: peQualityFlags,
    });

    dexStrikes.push({
      strike: row.strike,
      ce_dex: +ceDex.toFixed(2),
      pe_dex: +peDex.toFixed(2),
      net_dex: +netDex.toFixed(2),
      gross_dex: +grossDex.toFixed(2),
    });

    ivSurface.push({
      strike: row.strike,
      expiry: expiryDate,
      dte_days: +(tYears * dteBasis).toFixed(2),
      call_iv: maskCe ? null : ceIv,
      put_iv: maskPe ? null : peIv,
      atm_iv:
        ceIv !== null && peIv !== null ? +((ceIv + peIv) / 2).toFixed(2) : (ceIv ?? peIv ?? null),
      call_iv_reliable: ceIvReliable,
      put_iv_reliable: peIvReliable,
      is_estimated: false,
    });

    smile.push({
      strike: row.strike,
      ce_iv: maskCe ? null : ceIv,
      pe_iv: maskPe ? null : peIv,
      raw_ce_iv: maskCe ? null : rawCeIv,
      raw_pe_iv: maskPe ? null : rawPeIv,
    });
    gexStrikes.push({
      strike: row.strike,
      call_gex_proxy: +callGex.toFixed(2),
      put_gex_proxy: +putGex.toFixed(2),
      gross_gex_oi: +grossGexOi.toFixed(2),
      net_gex_proxy: +netGex.toFixed(2),
      net_gex_change: null,
    });
    oiHeatmap.push({
      strike: row.strike,
      ce_oi: row.ce.openInterest,
      pe_oi: row.pe.openInterest,
      ce_oi_change: ceOiChg,
      pe_oi_change: peOiChg,
      ce_oi_change_pct: row.ce.oiChangePct ?? null,
      pe_oi_change_pct: row.pe.oiChangePct ?? null,
      ce_buildup: ceBuildup,
      pe_buildup: peBuildup,
    });
  }

  let gammaFlip: number | null = null;
  for (let i = 0; i < gexStrikes.length - 1; i++) {
    const a = gexStrikes[i];
    const b = gexStrikes[i + 1];
    if (a.net_gex_proxy * b.net_gex_proxy < 0) {
      const frac =
        Math.abs(a.net_gex_proxy) / (Math.abs(a.net_gex_proxy) + Math.abs(b.net_gex_proxy));
      gammaFlip = +(a.strike + frac * (b.strike - a.strike)).toFixed(2);
      break;
    }
  }

  const atmRow =
    greeksByStrike.find((rRow) => rRow.is_atm) ??
    greeksByStrike[Math.floor(greeksByStrike.length / 2)];
  const atmIv =
    atmRow?.ce_iv && atmRow?.pe_iv
      ? +((atmRow.ce_iv + atmRow.pe_iv) / 2).toFixed(2)
      : (atmRow?.ce_iv ?? atmRow?.pe_iv ?? null);
  const otmPe = smile.find((s) => s.strike <= spot * 0.985 && s.pe_iv != null);
  const otmCe = [...smile].reverse().find((s) => s.strike >= spot * 1.015 && s.ce_iv != null);
  const ivSkew = otmPe?.pe_iv && otmCe?.ce_iv ? +(otmPe.pe_iv - otmCe.ce_iv).toFixed(2) : null;
  const ivRegime =
    atmIv !== null
      ? atmIv < 12
        ? "LOW_VOLATILITY"
        : atmIv > 20
          ? "HIGH_VOLATILITY"
          : "NORMAL_VOLATILITY"
      : "NORMAL_VOLATILITY";

  const tsIso = now.toISOString();
  const greeksVsTime = appendRolling(greeksHistoryCache, code, {
    ts: tsIso,
    spot,
    atm_strike: chain.atmStrike,
    ce_delta: atmRow?.ce_delta ?? null,
    ce_gamma: atmRow?.ce_gamma ?? null,
    ce_theta: atmRow?.ce_theta ?? null,
    ce_vega: atmRow?.ce_vega ?? null,
    pe_delta: atmRow?.pe_delta ?? null,
    atm_iv: atmIv,
  });
  const pcrHistory = appendRolling(pcrHistoryCache, code, {
    ts: tsIso,
    pcr: chain.pcr,
    spot,
  });

  const dteDays = Math.max(0.05, +(tYears * dteBasis).toFixed(2));
  const modelVersionStr =
    model === "BLACK_76_FUTURES" ? "INVESTIQ_BLACK76_v2.0" : "INVESTIQ_BSM_DIV_v2.0";

  const volumePcr = totalCeVol > 0 ? +(totalPeVol / totalCeVol).toFixed(2) : null;
  const expiryWiseGreeks: NonNullable<
    NonNullable<GeekViewPayload["geek_view"]>["expiry_wise_greeks"]
  > = [
    {
      expiry: expiryDate,
      dte_days: dteDays,
      atm_strike: chain.atmStrike,
      atm_iv: atmIv,
      ce_delta: atmRow?.ce_delta ?? null,
      pe_delta: atmRow?.pe_delta ?? null,
      ce_gamma: atmRow?.ce_gamma ?? null,
      ce_theta: atmRow?.ce_theta ?? null,
      pe_theta: atmRow?.pe_theta ?? null,
      ce_vega: atmRow?.ce_vega ?? null,
      ce_rho: atmRow?.ce_rho ?? null,
      pe_rho: atmRow?.pe_rho ?? null,
    },
  ];
  const ivTermStructure: NonNullable<GeekViewPayload["geek_view"]>["iv_term_structure"] =
    atmIv !== null ? [{ expiry: expiryDate, atm_iv: atmIv, dte_days: dteDays }] : [];
  const expiryWisePcr: NonNullable<
    NonNullable<GeekViewPayload["geek_view"]>["pcr_breakdown"]
  >["expiry_wise_pcr"] = [
    {
      expiry: expiryDate,
      dte_days: dteDays,
      oi_pcr: chain.pcr,
      volume_pcr: volumePcr,
    },
  ];

  // Aggregate multi-expiry IV surface, term structure, Greeks, and PCR cleanly
  const secSettled = await secondaryChainsPromise;
  for (const res of secSettled) {
    if (res.status !== "fulfilled" || res.value.unavailable || !res.value.rows.length) continue;
    const secChain = res.value;
    const secT = calculateTimeToExpiryYears(secChain.expiryDate, now, dteBasis);
    const secDte = Math.max(0.05, +(secT * dteBasis).toFixed(2));
    const secParams: LegEvalParams = {
      ...evalParams,
      timeToExpiryYears: secT,
    };
    const secAtmIdx = secChain.rows.reduce(
      (b, rRow, idx, arr) =>
        Math.abs(rRow.strike - spot) < Math.abs(arr[b].strike - spot) ? idx : b,
      0,
    );
    const secWindow = secChain.rows.slice(
      Math.max(0, secAtmIdx - Math.min(strikeWindow, 6)),
      Math.min(secChain.rows.length, secAtmIdx + Math.min(strikeWindow, 6) + 1),
    );
    let secAtmCeG: ReturnType<typeof evalProprietaryLeg> = null;
    let secAtmPeG: ReturnType<typeof evalProprietaryLeg> = null;
    let secAtmCeIv: number | null = null;
    let secAtmPeIv: number | null = null;

    for (const sRow of secWindow) {
      const sCe = solveLegRawIv(sRow.ce, secParams);
      const sPe = solveLegRawIv(sRow.pe, secParams);
      const cIv = sCe.iv ?? (sRow.ce.impliedVolatility > 0 ? sRow.ce.impliedVolatility : null);
      const pIv = sPe.iv ?? (sRow.pe.impliedVolatility > 0 ? sRow.pe.impliedVolatility : null);
      const cAtm = sRow.strike === secChain.rows[secAtmIdx]?.strike;
      if (cAtm) {
        secAtmCeIv = cIv;
        secAtmPeIv = pIv;
        secAtmCeG = evalProprietaryLeg(sRow.ce, cIv, secParams);
        secAtmPeG = evalProprietaryLeg(sRow.pe, pIv, secParams);
      }
      ivSurface.push({
        strike: sRow.strike,
        expiry: secChain.expiryDate,
        dte_days: secDte,
        call_iv: cIv,
        put_iv: pIv,
        atm_iv: cIv !== null && pIv !== null ? +((cIv + pIv) / 2).toFixed(2) : (cIv ?? pIv ?? null),
        call_iv_reliable: sCe.ivReliable,
        put_iv_reliable: sPe.ivReliable,
        is_estimated: false,
      });
    }

    const secAtmIv =
      secAtmCeIv !== null && secAtmPeIv !== null
        ? +((secAtmCeIv + secAtmPeIv) / 2).toFixed(2)
        : (secAtmCeIv ?? secAtmPeIv ?? null);
    if (secAtmIv !== null) {
      ivTermStructure.push({ expiry: secChain.expiryDate, atm_iv: secAtmIv, dte_days: secDte });
    }
    expiryWiseGreeks.push({
      expiry: secChain.expiryDate,
      dte_days: secDte,
      atm_strike: secChain.atmStrike,
      atm_iv: secAtmIv,
      ce_delta: secAtmCeG?.delta ?? null,
      pe_delta: secAtmPeG?.delta ?? null,
      ce_gamma: secAtmCeG?.gamma ?? null,
      ce_theta: secAtmCeG?.theta ?? null,
      pe_theta: secAtmPeG?.theta ?? null,
      ce_vega: secAtmCeG?.vega ?? null,
      ce_rho: secAtmCeG?.rho ?? null,
      pe_rho: secAtmPeG?.rho ?? null,
    });
    const secCeVol = secChain.rows.reduce((acc, rRow) => acc + (rRow.ce.volume ?? 0), 0);
    const secPeVol = secChain.rows.reduce((acc, rRow) => acc + (rRow.pe.volume ?? 0), 0);
    expiryWisePcr.push({
      expiry: secChain.expiryDate,
      dte_days: secDte,
      oi_pcr: secChain.pcr,
      volume_pcr: secCeVol > 0 ? +(secPeVol / secCeVol).toFixed(2) : null,
    });
  }

  const atmStraddleDailyDecay =
    atmRow?.ce_theta != null && atmRow?.pe_theta != null
      ? +(Math.abs(atmRow.ce_theta) + Math.abs(atmRow.pe_theta)).toFixed(2)
      : null;
  const peakDecayStrikes = [...thetaBurnCandidates]
    .sort((a, b) => b.daily_theta_burn - a.daily_theta_burn)
    .slice(0, 3);

  const aiQuantBrief = buildDeterministicQuantBrief({
    spotPrice: spot,
    atmIv,
    hv20,
    ivSkew,
    pcrOi: chain.pcr,
    pcrVolume: volumePcr,
    netGexProxy: +netGexTotal.toFixed(2),
    grossOiGex: +grossGexTotal.toFixed(2),
    gammaFlip,
    totalNetDex: +totalNetDex.toFixed(2),
    atmDailyTheta: atmRow?.ce_theta ?? null,
    futuresBasisPct: futQuote.available ? (futQuote.basisPct ?? null) : null,
  });

  // F&O Live + Geeks View unified best trade synthesis
  const techSnap = computeTechnicalSnapshot(intradayBars, spot);
  const wsMeta = WORKSTATION_INSTRUMENTS[wsName] ?? WORKSTATION_INSTRUMENTS["NIFTY 50"];
  const stepSize = wsMeta?.step ?? 50;
  let maxPain = chain.atmStrike;
  if (visibleRows.length > 0) {
    let minLoss = Number.POSITIVE_INFINITY;
    for (const exp of visibleRows) {
      let loss = 0;
      for (const rRow of visibleRows) {
        if (exp.strike > rRow.strike)
          loss += (exp.strike - rRow.strike) * (rRow.ce.openInterest || 0);
        if (exp.strike < rRow.strike)
          loss += (rRow.strike - exp.strike) * (rRow.pe.openInterest || 0);
      }
      if (loss < minLoss) {
        minLoss = loss;
        maxPain = exp.strike;
      }
    }
  }
  const fusionStrikes: FusionStrikeInput[] = visibleRows.map((vRow, idx) => {
    const gRow = greeksByStrike[idx];
    return {
      strike: vRow.strike,
      isAtm: gRow?.is_atm ?? vRow.strike === chain.atmStrike,
      call: {
        ltp: vRow.ce.ltp,
        bid: vRow.ce.bid,
        ask: vRow.ce.ask,
        oi: vRow.ce.openInterest,
        oiChg: gRow?.ce_oi_change ?? 0,
        vol: vRow.ce.volume,
        iv: gRow?.ce_iv ?? vRow.ce.impliedVolatility,
        delta: gRow?.ce_delta ?? vRow.ce.delta,
        gamma: gRow?.ce_gamma ?? vRow.ce.gamma,
        theta: gRow?.ce_theta ?? vRow.ce.theta,
        vega: gRow?.ce_vega ?? vRow.ce.vega,
      },
      put: {
        ltp: vRow.pe.ltp,
        bid: vRow.pe.bid,
        ask: vRow.pe.ask,
        oi: vRow.pe.openInterest,
        oiChg: gRow?.pe_oi_change ?? 0,
        vol: vRow.pe.volume,
        iv: gRow?.pe_iv ?? vRow.pe.impliedVolatility,
        delta: gRow?.pe_delta ?? vRow.pe.delta,
        gamma: gRow?.pe_gamma ?? vRow.pe.gamma,
        theta: gRow?.pe_theta ?? vRow.pe.theta,
        vega: gRow?.pe_vega ?? vRow.pe.vega,
      },
    };
  });
  const combinedTrade = analyzeCombinedFnoAndGreeks({
    instrument: wsName,
    symbolTag: code,
    expiry: expiryDate,
    spot,
    lotSize,
    step: stepSize,
    strikes: fusionStrikes,
    ema9: techSnap.ema9 ?? 0,
    ema21: techSnap.ema21 ?? 0,
    vwap: techSnap.vwap ?? 0,
    supertrendDir:
      techSnap.supertrendBullish === true
        ? "UP"
        : techSnap.supertrendBullish === false
          ? "DOWN"
          : "FLAT",
    rsi14: techSnap.rsi14,
    volume: intradayBars.length > 0 ? intradayBars[intradayBars.length - 1].volume : 0,
    pcr: chain.pcr,
    maxPain,
    timeToExpiryYears: tYears,
    riskFreeRate: r,
    dividendYield: q,
    netGexProxy: +netGexTotal.toFixed(2),
    gammaFlip,
    isMarketOpen: session.isMarketOpen,
    currencySymbol: wsMeta?.currency ?? "₹",
    terminalUrl: appUrl("/desktop/terminal"),
    timestampIst: `${formatIstClock(now)} IST`,
    technicalsAvailable: techSnap.available,
  });

  const futPct =
    futQuote.available && futQuote.futuresLtp && futQuote.futuresLtp > 0 && spot > 0
      ? +(((futQuote.futuresLtp - spot) / spot) * 100).toFixed(2)
      : null;
  const geekScore = computeGeekScoreAnalysis({
    instrument: code,
    expiry: expiryDate,
    spotPrice: spot,
    futuresPrice: futQuote.available ? (futQuote.futuresLtp ?? null) : null,
    futuresChangePct: futPct,
    lotSize,
    daysToExpiry: dteDays,
    bars: intradayBars,
    latestBarCompleted: !session.isMarketOpen || intradayBars.length > 25,
    strikes: visibleRows.map((vRow, idx) => {
      const gRow = greeksByStrike[idx];
      return {
        strike: vRow.strike,
        isAtm: gRow?.is_atm ?? vRow.strike === chain.atmStrike,
        ceLtp: vRow.ce.ltp,
        peLtp: vRow.pe.ltp,
        ceBid: vRow.ce.bid,
        ceAsk: vRow.ce.ask,
        peBid: vRow.pe.bid,
        peAsk: vRow.pe.ask,
        ceOi: vRow.ce.openInterest,
        peOi: vRow.pe.openInterest,
        ceOiChange: gRow?.ce_oi_change ?? 0,
        peOiChange: gRow?.pe_oi_change ?? 0,
        ceVolume: vRow.ce.volume,
        peVolume: vRow.pe.volume,
        ceBuildup: gRow?.ce_buildup,
        peBuildup: gRow?.pe_buildup,
        ceIv: gRow?.ce_iv ?? null,
        peIv: gRow?.pe_iv ?? null,
        ceIvReliable: gRow?.ce_iv_reliable,
        peIvReliable: gRow?.pe_iv_reliable,
        ceDelta: gRow?.ce_delta ?? null,
        peDelta: gRow?.pe_delta ?? null,
        ceGamma: gRow?.ce_gamma ?? null,
        peGamma: gRow?.pe_gamma ?? null,
        ceTheta: gRow?.ce_theta ?? null,
        peTheta: gRow?.pe_theta ?? null,
        ceVega: gRow?.ce_vega ?? null,
        peVega: gRow?.pe_vega ?? null,
        netGexProxy: gRow?.net_gex_proxy ?? null,
        netDex: gRow?.net_dex ?? null,
        ceSpreadPct: gRow?.ce_spread_pct ?? null,
        peSpreadPct: gRow?.pe_spread_pct ?? null,
      };
    }),
    pcrOi: chain.pcr,
    pcrVolume: volumePcr,
    maxPainStrike: maxPain,
    supportWallStrike: peakPeOi.oi > 0 ? peakPeOi.strike : null,
    resistanceWallStrike: peakCeOi.oi > 0 ? peakCeOi.strike : null,
    atmIv,
    hv20,
    ivSkew,
    netGexProxy: +netGexTotal.toFixed(2),
    grossOiGex: +grossGexTotal.toFixed(2),
    totalNetDex: +totalNetDex.toFixed(2),
    isStale: chain.freshnessStatus === "STALE",
    dataTimestamp: tsIso,
    calculationTimestamp: tsIso,
  });

  const geekScoreHistory =
    geekScore.data_quality.status !== "STALE" &&
    geekScore.eligibility_status !== "NOT_ASSESSED_INSUFFICIENT_DATA"
      ? appendRolling(geekScoreHistoryCache, `${code}:GEEK_VIEW`, {
          ts: tsIso,
          spot,
          ce_score: geekScore.CE_score,
          pe_score: geekScore.PE_score,
          market_regime: geekScore.market_regime,
          eligibility_status: geekScore.eligibility_status,
        })
      : (geekScoreHistoryCache.get(`${code}:GEEK_VIEW`) ?? []);

  return {
    available: true,
    status: chain.freshnessStatus,
    underlying: code,
    expiry_date: expiryDate,
    available_expiries: chain.availableExpiries,
    spot_price: spot,
    forward_price: forwardPrice,
    lot_size: lotSize,
    updated_at: tsIso,
    source: `InvestIQ ${model === "BLACK_76_FUTURES" ? "Black-76" : "BSM-Div"} over ${chain.provider} · updated ${formatIstClock(now)} IST`,
    algorithm_config: {
      engine: "InvestIQ Proprietary Quantitative Greeks Engine",
      model,
      risk_free_rate_pct: +(r * 100).toFixed(2),
      dividend_yield_pct: +(q * 100).toFixed(2),
      dte_basis: dteBasis,
      price_source: priceSource,
      iv_mode: ivMode,
      days_to_expiry: dteDays,
      forward_price: forwardPrice,
    },
    session: { phase: session.phase, description: session.sessionText },
    health,
    geek_view: {
      greeks_by_strike: greeksByStrike,
      iv_smile_and_skew: {
        atm_strike: chain.atmStrike,
        atm_iv: atmIv,
        iv_rank: null,
        iv_percentile: null,
        iv_skew: ivSkew,
        hv_20: hv20,
        rv_intraday: null,
        iv_rv_spread: atmIv !== null && hv20 !== null ? +(atmIv - hv20).toFixed(2) : null,
        iv_regime: ivRegime,
        smile,
      },
      greeks_vs_time: greeksVsTime,
      ce_pe_comparison: {
        total_ce_oi: chain.totalCallOi,
        total_pe_oi: chain.totalPutOi,
        ce_oi_change: totalCeOiChg,
        pe_oi_change: totalPeOiChg,
        total_ce_volume: chain.totalCallVolume || totalCeVol,
        total_pe_volume: chain.totalPutVolume || totalPeVol,
        pcr: chain.pcr,
        ce_iv_avg: ceIvs.length
          ? +(ceIvs.reduce((a, b) => a + b, 0) / ceIvs.length).toFixed(2)
          : null,
        pe_iv_avg: peIvs.length
          ? +(peIvs.reduce((a, b) => a + b, 0) / peIvs.length).toFixed(2)
          : null,
        support_strike_hypothesis: peakPeOi.oi > 0 ? peakPeOi.strike : null,
        resistance_strike_hypothesis: peakCeOi.oi > 0 ? peakCeOi.strike : null,
        hypotheses: [
          peakCeOi.oi > 0
            ? `Call OI concentration hypothesis at ${peakCeOi.strike} — requires price confirmation`
            : "Call OI distribution balanced",
          peakPeOi.oi > 0
            ? `Put OI concentration hypothesis at ${peakPeOi.strike} — support valid above ${peakPeOi.strike}`
            : "Put OI distribution balanced",
        ],
        buildup_summary: buildupSummary,
      },
      gamma_exposure: {
        available: true,
        is_proxy: true,
        proxy_label:
          ivMode === "QUADRATIC_SMILE" ? "SKEW_ADJUSTED_OI_GEX_PROXY" : "OI_BASED_GEX_PROXY",
        assumptions:
          "Distinguishes Gross OI GEX = (CE_OI*Gamma + PE_OI*Gamma)*Lot*Spot^2*0.01 from Assumed Signed Proxy (+CE OI, -PE OI). Public OI cannot verify actual dealer side.",
        gross_oi_gex: +grossGexTotal.toFixed(2),
        net_gex_proxy: +netGexTotal.toFixed(2),
        peak_gamma_concentration_strike: peakGex.absVal > 0 ? peakGex.strike : null,
        estimated_gamma_flip: gammaFlip,
        strikes: gexStrikes,
      },
      delta_exposure: {
        total_net_dex: +totalNetDex.toFixed(2),
        total_gross_dex: +totalGrossDex.toFixed(2),
        methodology:
          "Aggregate strike Delta Exposure = OI * LotSize * ModelDelta * Spot (distinguishes contract-level Delta from notional aggregate exposure).",
        strikes: dexStrikes,
      },
      iv_surface: ivSurface,
      theta_decay_monitor: {
        atm_ce_theta: atmRow?.ce_theta ?? null,
        atm_pe_theta: atmRow?.pe_theta ?? null,
        atm_straddle_daily_decay: atmStraddleDailyDecay,
        total_oi_daily_theta_burn: +totalOiDailyThetaBurn.toFixed(0),
        peak_decay_strikes: peakDecayStrikes,
      },
      pcr_breakdown: {
        oi_pcr: chain.pcr,
        volume_pcr: volumePcr,
        strike_wise_pcr: strikeWisePcr,
        expiry_wise_pcr: expiryWisePcr,
      },
      max_pain_analysis: {
        max_pain_strike: maxPain,
        distance_from_spot_pct: spot > 0 ? +(((maxPain - spot) / spot) * 100).toFixed(2) : null,
        methodology:
          "Strike minimizing aggregate option-writer intrinsic payout sum(max(S-K,0)*CE_OI + max(K-S,0)*PE_OI) across visible chain.",
        disclaimer:
          "Max Pain is a static OI payout metric and NOT a guaranteed future expiry settlement price.",
      },
      ai_quant_brief: aiQuantBrief,
      oi_heatmap: oiHeatmap,
      pcr_history: pcrHistory,
      iv_term_structure: ivTermStructure,
      skew_curve: smile.map((pt) => ({
        strike: pt.strike,
        moneyness_pct: spot > 0 ? +(((pt.strike - spot) / spot) * 100).toFixed(2) : 0,
        ce_iv: pt.ce_iv,
        pe_iv: pt.pe_iv,
        call_put_skew:
          pt.pe_iv != null && pt.ce_iv != null ? +(pt.pe_iv - pt.ce_iv).toFixed(2) : null,
      })),
      expiry_wise_greeks: expiryWiseGreeks,
      futures_vs_spot: futQuote.available
        ? {
            available: true,
            futures_ltp: futQuote.futuresLtp,
            spot_ltp: spot,
            basis: futQuote.basis,
            basis_pct: futQuote.basisPct,
            cost_of_carry_state:
              (futQuote.basis ?? 0) > 0
                ? "PREMIUM"
                : (futQuote.basis ?? 0) < 0
                  ? "DISCOUNT"
                  : "PARITY",
            oi: futQuote.oi,
            volume: futQuote.volume,
            buildup_type: futQuote.buildup,
          }
        : {
            available: false,
            reason:
              futQuote.reason ||
              `Upstox futures contract quote unavailable for ${code}; using theoretical carry forward ₹${carryForward} for Black-76 proxy when selected.`,
          },
    },
    greeks_validation: {
      timestamp: tsIso,
      calculation_source: "INVESTIQ_PROPRIETARY_GBS_ENGINE",
      model_version: modelVersionStr,
      engine_status: inputValidationSummary.status,
      input_validation: inputValidationSummary,
      compared_contracts: validationEntries.length,
      mean_abs_iv_diff: ivDiffs.length
        ? +(ivDiffs.reduce((a, b) => a + b, 0) / ivDiffs.length).toFixed(3)
        : null,
      mean_abs_delta_diff: deltaDiffs.length
        ? +(deltaDiffs.reduce((a, b) => a + b, 0) / deltaDiffs.length).toFixed(4)
        : null,
      mean_abs_price_error: priceErrors.length
        ? +(priceErrors.reduce((a, b) => a + b, 0) / priceErrors.length).toFixed(2)
        : null,
      entries: validationEntries,
    },
    geek_score: geekScore,
    geek_score_history: geekScoreHistory,
    best_combined_trade: combinedTrade.summary,
  };
}

export async function getWorkerGeekScore(params: { underlying?: string; expiry?: string }) {
  const gv = await getWorkerGeekView({
    underlying: params.underlying,
    expiry: params.expiry,
    strikeWindow: 15,
  });
  if (!gv.available) {
    return {
      available: false,
      status: gv.status,
      underlying: gv.underlying,
      reason: gv.reason,
    };
  }
  return {
    available: true,
    status: gv.status,
    underlying: gv.underlying,
    expiry_date: gv.expiry_date,
    spot_price: gv.spot_price,
    updated_at: gv.updated_at,
    source: gv.source,
    geek_score: gv.geek_score,
    geek_score_history: gv.geek_score_history ?? [],
  };
}

export async function getWorkerQuantTerminal(params: {
  underlying?: string;
  expiry?: string;
}): Promise<QuantTerminalPayload> {
  await Promise.all([ensureUpstoxCredentialsLoaded(), ensureMarketDataProviderLoaded()]);
  const code = normalizeUnderlyingCode(params.underlying);
  const wsName = WORKSTATION_LABEL_MAP[code] ?? code;
  const session = tradingSessionService.getSessionInfo(new Date(), wsName);
  const mdStatus = getMarketDataProviderStatus();
  const upstoxStatus = getUnifiedUpstoxStatus();
  const health = getWorkerQuantHealth().health;

  if (!mdStatus.connected && (!upstoxStatus.connected || upstoxStatus.isExpired)) {
    return {
      available: false,
      status: "UPSTOX_UNAVAILABLE",
      underlying: code,
      reason:
        mdStatus.lastError ||
        upstoxStatus.lastError ||
        "Upstox Market Data API is not connected. Configure Upstox API credentials in Admin Panel -> API Keys.",
      session: { phase: session.phase, description: session.sessionText },
      health,
    };
  }

  try {
    const [marketSnapshot, greeksSnapshot] = await Promise.all([
      fnoMarketDataService.getMarketSnapshot(wsName, params.expiry),
      optionsGreeksDataService.getGreeksSnapshot(wsName, params.expiry),
    ]);

    if (
      marketSnapshot.isSimulated ||
      marketSnapshot.rows.length === 0 ||
      marketSnapshot.validation.freshnessStatus === "STALE" ||
      !marketSnapshot.validation.isValid
    ) {
      return {
        available: false,
        status: marketSnapshot.isSimulated
          ? "SIMULATED_DATA_BLOCKED"
          : marketSnapshot.validation.freshnessStatus === "STALE"
            ? "STALE_DATA"
            : "MARKET_DATA_UNAVAILABLE",
        underlying: code,
        reason:
          "Live trading signals blocked: market data is stale, missing, simulated, or failed validation.",
        session: { phase: session.phase, description: session.sessionText },
        health,
      };
    }

    const greeksReport = greeksAnalysisService.analyzeGreeks(greeksSnapshot);
    const combined = fnoSignalAnalysisService.analyzeCombinedSignal(marketSnapshot, greeksReport);
    const evalRes = tradeCandidateService.evaluateCandidates(
      marketSnapshot,
      greeksReport,
      combined,
    );

    const biasSign =
      combined.marketBias === "STRONG_BULLISH"
        ? 75
        : combined.marketBias === "MILD_BULLISH"
          ? 40
          : combined.marketBias === "STRONG_BEARISH"
            ? -75
            : combined.marketBias === "MILD_BEARISH"
              ? -40
              : 0;

    const factorList: QuantFactorDetail[] = [
      {
        factor_name: "options_positioning",
        weight: 0.15,
        normalized_score: +((marketSnapshot.pcr - 1) * 60).toFixed(1),
        weighted_contribution: +((marketSnapshot.pcr - 1) * 9).toFixed(2),
        available: true,
        evidence: `PCR=${marketSnapshot.pcr.toFixed(2)}, Max Pain=${marketSnapshot.maxPainStrike}`,
      },
      {
        factor_name: "greeks_and_gamma",
        weight: 0.15,
        normalized_score: greeksReport.gammaAnalysis.atmPinningRisk ? -15 : 20,
        weighted_contribution: greeksReport.gammaAnalysis.atmPinningRisk ? -2.25 : 3.0,
        available: !greeksReport.isSimulated,
        evidence: `ATM Δ=${greeksReport.summary.atmCallDelta.toFixed(2)}, γ=${greeksReport.summary.peakGamma.toFixed(4)}`,
      },
      {
        factor_name: "iv_and_volatility",
        weight: 0.15,
        normalized_score: greeksReport.vegaAnalysis.ivRegime === "VOLATILITY_ELEVATED" ? -15 : 15,
        weighted_contribution: 2.25,
        available: true,
        evidence: `ATM IV=${greeksReport.summary.atmIv.toFixed(1)}% (${greeksReport.vegaAnalysis.ivRegime})`,
      },
      {
        factor_name: "technical_analysis",
        weight: 0.15,
        normalized_score: combined.technical.available ? biasSign : null,
        weighted_contribution: combined.technical.available ? +(biasSign * 0.15).toFixed(2) : 0,
        available: combined.technical.available,
        evidence: combined.technical.available
          ? `${combined.technical.trend} · RSI ${combined.technical.rsi14 ?? "—"}`
          : (combined.technical.unavailableReason ?? "Real candles unavailable"),
      },
      {
        factor_name: "liquidity_and_execution",
        weight: 0.05,
        normalized_score: marketSnapshot.validation.isValid ? 55 : -30,
        weighted_contribution: marketSnapshot.validation.isValid ? 2.75 : -1.5,
        available: true,
        evidence: `Status=${marketSnapshot.validation.freshnessStatus}`,
      },
    ];

    const availableWeight = factorList.filter((f) => f.available).reduce((s, f) => s + f.weight, 0);
    const qualityPct = +Math.min(100, (availableWeight / 0.65) * 100).toFixed(1);
    const finalScore = +Math.max(
      -100,
      Math.min(100, biasSign * 0.8 + (marketSnapshot.pcr - 1) * 15),
    ).toFixed(2);

    const candidates: QuantTradeCandidate[] = evalRes.activeCandidates.map((c) => ({
      candidate_id: c.id,
      instrument: code,
      tier:
        finalScore >= 50
          ? "STRONG_BULLISH"
          : finalScore >= 20
            ? "BULLISH"
            : finalScore <= -50
              ? "STRONG_BEARISH"
              : finalScore <= -20
                ? "BEARISH"
                : "NEUTRAL_NO_TRADE",
      strategy: c.strategyType.replace(/_/g, " "),
      option_type: c.callPut === "CE" || c.callPut === "PE" ? c.callPut : null,
      expiry: c.expiry,
      strike: c.strike,
      ltp: c.currentReferencePrice,
      iv: c.greeksAndIvContext.atmIv,
      delta: c.greeksAndIvContext.netDelta,
      gamma: c.greeksAndIvContext.netGamma,
      theta: c.greeksAndIvContext.netThetaPerDay,
      vega: c.greeksAndIvContext.netVegaPerPoint,
      oi: null,
      volume: null,
      bid_ask_spread_pct: null,
      factor_score: finalScore,
      confidence: null,
      is_calibrated: false,
      entry_conditions: c.entryTrigger,
      stop_loss: c.stopLoss,
      target: c.targetLevels.t1,
      reward_risk: c.riskRewardRatio,
      transaction_costs: 40,
      estimated_slippage: 0,
      max_loss: c.maxEstimatedLoss,
      risk_approved: c.lifecycleStatus === "WATCHING" || c.lifecycleStatus === "CONFIRMED",
      risk_rejection_reasons: c.reasonsAgainst,
      trade_invalidation: c.invalidationCondition,
      reasons_for: c.reasonsSupporting,
      reasons_against: c.reasonsAgainst,
      execution_authorized: false,
    }));

    if (evalRes.noTradeDecision || candidates.length === 0) {
      candidates.unshift({
        candidate_id: `CAND_${code}_NOTRADE`,
        instrument: code,
        tier: "NEUTRAL_NO_TRADE",
        strategy: "NO TRADE",
        option_type: null,
        expiry: marketSnapshot.expiryDate,
        strike: null,
        ltp: null,
        iv: greeksReport.summary.atmIv,
        delta: null,
        gamma: null,
        theta: null,
        vega: null,
        oi: null,
        volume: null,
        bid_ask_spread_pct: null,
        factor_score: finalScore,
        confidence: null,
        is_calibrated: false,
        entry_conditions:
          evalRes.noTradeDecision?.capitalPreservationMessage ??
          "Preserve capital — wait for confirmed institutional confluence.",
        stop_loss: null,
        target: null,
        reward_risk: null,
        transaction_costs: 0,
        estimated_slippage: 0,
        max_loss: null,
        risk_approved: false,
        risk_rejection_reasons: evalRes.noTradeDecision?.evidence ?? ["Low directional edge"],
        trade_invalidation: "Re-evaluate on fresh 5m candle + option chain sync.",
        reasons_for: evalRes.noTradeDecision?.reevaluationTriggers ?? [],
        reasons_against: evalRes.noTradeDecision?.evidence ?? ["No qualifying risk-approved trade"],
        execution_authorized: false,
      });
    }

    const now = new Date();
    const dteTerm = Math.max(0.05, +greeksSnapshot.daysToExpiry.toFixed(2));
    const lotTerm = resolveLotSize(code, wsName);
    const propPointMap = new Map(greeksSnapshot.points.map((pt) => [pt.strike, pt]));
    const termPcrVolume =
      marketSnapshot.totalCallVolume > 0
        ? +(marketSnapshot.totalPutVolume / marketSnapshot.totalCallVolume).toFixed(2)
        : null;
    const termGeekScore = computeGeekScoreAnalysis({
      instrument: code,
      expiry: marketSnapshot.expiryDate,
      spotPrice: marketSnapshot.underlyingPrice,
      lotSize: lotTerm,
      daysToExpiry: dteTerm,
      bars: marketSnapshot.bars,
      latestBarCompleted: !session.isMarketOpen || marketSnapshot.bars.length > 25,
      strikes: marketSnapshot.rows.map((rRow) => {
        const pt = propPointMap.get(rRow.strike);
        const ceSpread =
          rRow.call.bid != null &&
          rRow.call.ask != null &&
          rRow.call.bid > 0 &&
          rRow.call.ask >= rRow.call.bid
            ? +(((rRow.call.ask - rRow.call.bid) / ((rRow.call.ask + rRow.call.bid) / 2)) * 100).toFixed(2)
            : null;
        const peSpread =
          rRow.put.bid != null &&
          rRow.put.ask != null &&
          rRow.put.bid > 0 &&
          rRow.put.ask >= rRow.put.bid
            ? +(((rRow.put.ask - rRow.put.bid) / ((rRow.put.ask + rRow.put.bid) / 2)) * 100).toFixed(2)
            : null;
        return {
          strike: rRow.strike,
          isAtm: rRow.isAtm,
          ceLtp: rRow.call.ltp,
          peLtp: rRow.put.ltp,
          ceBid: rRow.call.bid,
          ceAsk: rRow.call.ask,
          peBid: rRow.put.bid,
          peAsk: rRow.put.ask,
          ceOi: rRow.call.openInterest,
          peOi: rRow.put.openInterest,
          ceOiChange: rRow.call.oiChange,
          peOiChange: rRow.put.oiChange,
          ceVolume: rRow.call.volume,
          peVolume: rRow.put.volume,
          ceIv: pt && pt.callIv > 0 ? pt.callIv : rRow.call.impliedVolatility > 0 ? rRow.call.impliedVolatility : null,
          peIv: pt && pt.putIv > 0 ? pt.putIv : rRow.put.impliedVolatility > 0 ? rRow.put.impliedVolatility : null,
          ceDelta: pt ? pt.callDelta : rRow.call.delta,
          peDelta: pt ? pt.putDelta : rRow.put.delta,
          ceGamma: pt ? pt.callGamma : rRow.call.gamma,
          peGamma: pt ? pt.putGamma : rRow.put.gamma,
          ceTheta: pt ? pt.callTheta : rRow.call.theta,
          peTheta: pt ? pt.putTheta : rRow.put.theta,
          ceVega: pt ? pt.callVega : rRow.call.vega,
          peVega: pt ? pt.putVega : rRow.put.vega,
          ceSpreadPct: ceSpread,
          peSpreadPct: peSpread,
        };
      }),
      pcrOi: marketSnapshot.pcr,
      pcrVolume: termPcrVolume,
      maxPainStrike: marketSnapshot.maxPainStrike,
      supportWallStrike: combined.positioning.highestPutOiStrike,
      resistanceWallStrike: combined.positioning.highestCallOiStrike,
      atmIv: greeksReport.summary.atmIv > 0 ? greeksReport.summary.atmIv : null,
      isStale: greeksSnapshot.freshnessStatus === "STALE",
      dataTimestamp: now.toISOString(),
      calculationTimestamp: now.toISOString(),
    });
    const termGeekHist =
      termGeekScore.data_quality.status !== "STALE" &&
      termGeekScore.eligibility_status !== "NOT_ASSESSED_INSUFFICIENT_DATA"
        ? appendRolling(geekScoreHistoryCache, `${code}:TERMINAL`, {
            ts: now.toISOString(),
            spot: marketSnapshot.underlyingPrice,
            ce_score: termGeekScore.CE_score,
            pe_score: termGeekScore.PE_score,
            market_regime: termGeekScore.market_regime,
            eligibility_status: termGeekScore.eligibility_status,
          })
        : (geekScoreHistoryCache.get(`${code}:TERMINAL`) ?? []);

    return {
      available: true,
      status: marketSnapshot.validation.freshnessStatus,
      underlying: code,
      expiry_date: marketSnapshot.expiryDate,
      spot_price: marketSnapshot.underlyingPrice,
      lot_size: lotTerm,
      updated_at: now.toISOString(),
      source: `Source: ${getMarketDataProviderInfo().providerName} · updated ${formatIstClock(now)} IST`,
      session: { phase: session.phase, description: session.sessionText },
      health,
      score: {
        underlying: code,
        timestamp: now.toISOString(),
        final_score: finalScore,
        bullish_score: finalScore >= 0 ? +(50 + finalScore / 2).toFixed(1) : 15,
        bearish_score: finalScore < 0 ? +(50 - finalScore / 2).toFixed(1) : 15,
        signal_agreement: combined.technical.available ? 72 : 45,
        conflicting_indicators: combined.technical.available ? [] : ["Real candle bars pending"],
        data_quality_score: qualityPct,
        market_regime: greeksReport.vegaAnalysis.ivRegime,
        factors: factorList,
        note: "Factor score measures observable indicator confluence; NOT a probability of profit.",
      },
      geek_score: termGeekScore,
      geek_score_history: termGeekHist,
      candidates,
      top_candidate: candidates[0] ?? null,
      execution_separated: true,
    };
  } catch (err) {
    const fallbackReason =
      getMarketDataProviderStatus().lastError || getUnifiedUpstoxStatus().lastError;
    const msg = err instanceof Error ? err.message : "Quant terminal engine unavailable.";
    return {
      available: false,
      status: "UPSTOX_UNAVAILABLE",
      underlying: code,
      reason: fallbackReason && msg.startsWith("Greeks unavailable") ? fallbackReason : msg,
      session: { phase: session.phase, description: session.sessionText },
      health,
    };
  }
}
