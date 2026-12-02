import {
  calculateGreeks,
  calculateImpliedVolatility,
  calculateTimeToExpiryYears,
  fitQuadraticIvSmile,
  type DteConvention,
  type GreeksPricingModel,
  type IvSmoothingMode,
  type OptionPriceSource,
} from "./greeks-service.ts";
import {
  ensureDhanCredentialsLoaded,
  getDhanChartCandles,
  getDhanCredentials,
} from "./dhan.server.ts";
import { getDhanTokenStatus, INDEX_SPECS } from "./dhan-instrument-master.server.ts";
import {
  getDhanProviderStatus,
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
import type {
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

function resolveLegMark(leg: NormalizedOptionLeg, priceSource: OptionPriceSource): number {
  if (priceSource === "LTP_ONLY") return leg.ltp;
  return leg.bid && leg.ask && leg.bid > 0 && leg.ask >= leg.bid
    ? (leg.bid + leg.ask) / 2
    : leg.ltp;
}

function solveLegRawIv(
  leg: NormalizedOptionLeg,
  p: LegEvalParams,
): { mark: number; iv: number | null } {
  const mark = resolveLegMark(leg, p.priceSource);
  if (p.spot <= 0 || mark <= 0 || p.timeToExpiryYears <= 0) {
    return { mark, iv: null };
  }
  const solved = calculateImpliedVolatility(
    mark,
    p.spot,
    leg.strikePrice,
    p.timeToExpiryYears,
    leg.type,
    p.riskFreeRate,
    p.dividendYield,
    { pricingModel: p.pricingModel, futuresPrice: p.futuresPrice, dteBasis: p.dteBasis },
  );
  return { mark, iv: solved > 0 ? solved : null };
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
    vanna: g.vanna,
    charm: g.charm,
    volga: g.volga,
  };
}

export function getWorkerQuantHealth() {
  const session = tradingSessionService.getSessionInfo(new Date(), "NIFTY 50");
  const dhan = getDhanProviderStatus();
  const token = getDhanTokenStatus();
  const creds = getDhanCredentials();
  return {
    status: "ok",
    service: "InvestIQ Proprietary Quantitative Engine",
    model_version: "INVESTIQ_PROPRIETARY_GBS_v2.0",
    data_source: "dhan",
    dhan_credentials_configured: Boolean(creds?.clientId && creds?.accessToken),
    session: { phase: session.phase, description: session.sessionText },
    health: {
      authenticated: dhan.isAuthorized && !token.isExpired,
      ws_connected: false,
      ws_reconnect_count: 0,
      is_stale: false,
      last_error: token.isExpired ? "Dhan access token expired — renew in Admin Panel" : null,
      redis_connected: false,
      db_connected: false,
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
  await ensureDhanCredentialsLoaded();
  const code = normalizeUnderlyingCode(params.underlying);
  const wsName = WORKSTATION_LABEL_MAP[code] ?? code;
  const optionType = params.optionType ?? "ALL";
  const strikeWindow = params.strikeWindow ?? 10;
  const session = tradingSessionService.getSessionInfo(new Date(), wsName);
  const health = getWorkerQuantHealth().health;

  if (!health.authenticated && getDhanTokenStatus().statusCode === "NOT_CONNECTED") {
    return {
      available: false,
      status: "DHAN_NOT_CONNECTED",
      underlying: code,
      reason:
        "DhanHQ API key is not connected. Add Client ID and Access Token in Admin Panel -> API Keys or Connect Dhan.",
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
      status: "DHAN_UNAVAILABLE",
      underlying: code,
      reason: err instanceof Error ? err.message : "Failed to load option chain from Dhan.",
      session: { phase: session.phase, description: session.sessionText },
      health,
    };
  }

  if (chain.unavailable || chain.isSimulated || !chain.rows.length || chain.underlyingPrice <= 0) {
    return {
      available: false,
      status: "DHAN_UNAVAILABLE",
      underlying: code,
      reason:
        chain.dataQualityNotes?.join(" · ") || "DhanHQ option chain unavailable or token expired.",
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
  const forwardPrice = +(spot * Math.exp((r - q) * tYears)).toFixed(2);
  const lotSize = INDEX_SPECS[code]?.lotSize ?? WORKSTATION_INSTRUMENTS[wsName]?.lotSize ?? 25;

  const evalParams: LegEvalParams = {
    spot,
    timeToExpiryYears: tYears,
    riskFreeRate: r,
    dividendYield: q,
    pricingModel: model,
    dteBasis,
    priceSource,
  };

  // Daily historical candles for real HV-20 (best effort, null when unavailable)
  let hv20: number | null = null;
  try {
    const dailyCandles = await getDhanChartCandles(code, "1mo");
    hv20 = dailyCandles?.length ? computeHistoricalVol20(dailyCandles.map((c) => c.price)) : null;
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

  // First pass: independently solve raw IV per strike using InvestIQ's own solver
  const prelim = visibleRows.map((row) => {
    const ceSolved = solveLegRawIv(row.ce, evalParams);
    const peSolved = solveLegRawIv(row.pe, evalParams);
    const rawCeIv = ceSolved.iv ?? (row.ce.impliedVolatility > 0 ? row.ce.impliedVolatility : null);
    const rawPeIv = peSolved.iv ?? (row.pe.impliedVolatility > 0 ? row.pe.impliedVolatility : null);
    return {
      row,
      ceMark: ceSolved.mark,
      peMark: peSolved.mark,
      rawCeIv,
      rawPeIv,
    };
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

  for (const { row, ceMark, peMark, rawCeIv, rawPeIv } of prelim) {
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
    const netGex = callGex + putGex;
    netGexTotal += netGex;
    if (Math.abs(netGex) > peakGex.absVal)
      peakGex = { strike: row.strike, absVal: Math.abs(netGex) };

    if (row.ce.greeksSource === "PROVIDER_SUPPLIED") {
      const ivDiff = ceIv !== null ? +Math.abs(ceIv - row.ce.impliedVolatility).toFixed(3) : null;
      const dDiff = +Math.abs(ceDelta - row.ce.delta).toFixed(4);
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
        dhan_iv: row.ce.impliedVolatility,
        iv_abs_diff: ivDiff,
        calculated_delta: ceDelta,
        dhan_delta: row.ce.delta,
        delta_abs_diff: dDiff,
        market_price: ceMark > 0 ? +ceMark.toFixed(2) : null,
        theoretical_price: ceCalc?.price ?? null,
        price_abs_diff: pDiff,
      });
    }

    if (row.pe.greeksSource === "PROVIDER_SUPPLIED") {
      const ivDiff = peIv !== null ? +Math.abs(peIv - row.pe.impliedVolatility).toFixed(3) : null;
      const dDiff = +Math.abs(peDelta - row.pe.delta).toFixed(4);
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
        dhan_iv: row.pe.impliedVolatility,
        iv_abs_diff: ivDiff,
        calculated_delta: peDelta,
        dhan_delta: row.pe.delta,
        delta_abs_diff: dDiff,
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
    source: `InvestIQ ${model === "BLACK_76_FUTURES" ? "Black-76" : "BSM-Div"} over DhanHQ · updated ${formatIstClock(now)} IST`,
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
          "OI-based GEX proxy uses Signed_OI * LotSize * ModelGamma * Spot^2 * 0.01 (+CE OI, -PE OI). Proprietary model only.",
        net_gex_proxy: +netGexTotal.toFixed(2),
        peak_gamma_concentration_strike: peakGex.absVal > 0 ? peakGex.strike : null,
        estimated_gamma_flip: gammaFlip,
        strikes: gexStrikes,
      },
      oi_heatmap: oiHeatmap,
      pcr_history: pcrHistory,
      iv_term_structure:
        atmIv !== null ? [{ expiry: expiryDate, atm_iv: atmIv, dte_days: dteDays }] : [],
      futures_vs_spot: {
        available: false,
        reason:
          "Dhan futures scrip feed requires backend python worker or direct futures quote subscription.",
      },
    },
    greeks_validation: {
      timestamp: tsIso,
      calculation_source: "INVESTIQ_PROPRIETARY_GBS_ENGINE",
      model_version: modelVersionStr,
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
  };
}

export async function getWorkerQuantTerminal(params: {
  underlying?: string;
  expiry?: string;
}): Promise<QuantTerminalPayload> {
  await ensureDhanCredentialsLoaded();
  const code = normalizeUnderlyingCode(params.underlying);
  const wsName = WORKSTATION_LABEL_MAP[code] ?? code;
  const session = tradingSessionService.getSessionInfo(new Date(), wsName);
  const health = getWorkerQuantHealth().health;

  try {
    const [marketSnapshot, greeksSnapshot] = await Promise.all([
      fnoMarketDataService.getMarketSnapshot(wsName, params.expiry),
      optionsGreeksDataService.getGreeksSnapshot(wsName, params.expiry),
    ]);

    if (marketSnapshot.isSimulated || marketSnapshot.rows.length === 0) {
      return {
        available: false,
        status: "DHAN_UNAVAILABLE",
        underlying: code,
        reason: "Live non-simulated DhanHQ option chain is unavailable for candidate generation.",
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
    return {
      available: true,
      status: marketSnapshot.validation.freshnessStatus,
      underlying: code,
      expiry_date: marketSnapshot.expiryDate,
      spot_price: marketSnapshot.underlyingPrice,
      lot_size: INDEX_SPECS[code]?.lotSize ?? WORKSTATION_INSTRUMENTS[wsName]?.lotSize ?? 25,
      updated_at: now.toISOString(),
      source: `Source: Dhan · updated ${formatIstClock(now)} IST`,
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
      candidates,
      top_candidate: candidates[0] ?? null,
      execution_separated: true,
    };
  } catch (err) {
    return {
      available: false,
      status: "DHAN_UNAVAILABLE",
      underlying: code,
      reason: err instanceof Error ? err.message : "Quant terminal engine unavailable.",
      session: { phase: session.phase, description: session.sessionText },
      health,
    };
  }
}
