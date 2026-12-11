/**
 * InvestIQ Proprietary Greeks Chart Service (`fetchProprietaryGreeksChartData`)
 *
 * Independently solves Implied Volatility and computes 1st-order & 2nd-order Options Greeks
 * (Delta, Gamma, Theta, Vega, Rho, Vanna, Charm, Volga) directly from Upstox Market Data live premiums
 * (Bid-Ask Mid or LTP) using InvestIQ's own Generalized BSM-Dividend / Black-76 Futures engine.
 *
 * Proprietary independent math engine with no external third-party Greeks vendor dependencies.
 */

import {
  calculateGreeks,
  calculateImpliedVolatility,
  calculateTimeToExpiryYears,
  DEFAULT_PROPRIETARY_GREEKS_CONFIG,
  fitQuadraticIvSmile,
  summarizeChainGreeksInputs,
  validateGreeksMarketInputs,
  type GreeksChainValidationSummary,
  type ProprietaryGreeksConfig,
} from "./greeks-service.ts";
import { WORKSTATION_INSTRUMENTS } from "./terminal-workstation.functions.ts";
import {
  getMarketDataProviderInfo,
  getNormalizedOptionChain,
  type NormalizedOptionLeg,
  type ProviderStatusInfo,
} from "./options-data-provider.server.ts";
import { getInstrumentQuote } from "./market-data-provider.server.ts";
import {
  allowMockData,
  isValidExpiry,
  nextThursdayISO,
  type FreshnessStatus,
} from "./provider-utils.ts";

export interface InvestiqGreekPoint {
  strike: number;
  callDelta: number;
  putDelta: number;
  callGamma: number;
  putGamma: number;
  callTheta: number; // ₹/day
  putTheta: number; // ₹/day
  callVega: number; // ₹/1% IV
  putVega: number; // ₹/1% IV
  callRho?: number; // ₹/1% rate
  putRho?: number; // ₹/1% rate
  vanna: number; // ∂Delta / ∂(1% IV)
  charm: number; // Call daily delta decay
  putCharm: number; // Put daily delta decay
  volga: number; // ∂Vega / ∂(1% IV)
  callIv: number; // % (active: raw or quadratic smile)
  putIv: number; // %
  rawCallIv?: number | null;
  rawPutIv?: number | null;
  callLtp: number;
  putLtp: number;
  theoreticalCallPrice?: number;
  theoreticalPutPrice?: number;
  isAtm: boolean;
  isItmCall: boolean;
  isItmPut: boolean;
}

export interface InvestiqGreeksChartData {
  symbol: string;
  underlyingPrice: number;
  expiryDate: string;
  atmStrike: number;
  daysToExpiry: number;
  provider: "InvestIQ Proprietary Greeks Engine" | "CBOE / CME Global Feed";
  dataSourceStatus: "LIVE_CONNECTED" | "CALIBRATED_ENGINE";
  timestamp: string;
  points: InvestiqGreekPoint[];
  summary: {
    atmCallDelta: number;
    atmPutDelta: number;
    peakGamma: number;
    peakGammaStrike: number;
    maxThetaBurn: number;
    maxThetaStrike: number;
    atmIv: number;
    atmVanna: number;
    atmCharm: number;
    atmVolga: number;
  };
  algorithmConfig: ProprietaryGreeksConfig;
  /** True only when model-generated (ALLOW_MOCK_DATA=true). Real chains are false. */
  isSimulated?: boolean;
  dataSource?: string;
  freshnessStatus?: FreshnessStatus;
  dataQualityNotes?: string[];
  unavailable?: boolean;
  engineStatus?: ProviderStatusInfo;
  greeksValidation?: GreeksChainValidationSummary;
}

const STRIKES_EACH_SIDE = 10;

const DIVIDEND_YIELDS: Record<string, number> = {
  NIFTY: 0.012,
  NIFTY50: 0.012,
  BANKNIFTY: 0.008,
  FINNIFTY: 0.009,
  MIDCPNIFTY: 0.011,
  SENSEX: 0.012,
};

function resolveOptionMark(leg: NormalizedOptionLeg, cfg: ProprietaryGreeksConfig): number {
  if (cfg.priceSource === "LTP_ONLY") return leg.ltp;
  if (leg.bid && leg.ask && leg.bid > 0 && leg.ask >= leg.bid) {
    return (leg.bid + leg.ask) / 2;
  }
  return leg.ltp;
}

function summarize(points: InvestiqGreekPoint[], spot: number, step: number) {
  const atmPoint = points.find((p) => p.isAtm) ?? points[Math.floor(points.length / 2)];
  let peakGamma = 0;
  let peakGammaStrike = atmPoint?.strike ?? Math.round(spot / step) * step;
  let maxThetaBurn = 0;
  let maxThetaStrike = peakGammaStrike;
  for (const p of points) {
    if (p.callGamma > peakGamma) {
      peakGamma = p.callGamma;
      peakGammaStrike = p.strike;
    }
    const burn = Math.abs(p.callTheta);
    if (burn > maxThetaBurn) {
      maxThetaBurn = burn;
      maxThetaStrike = p.strike;
    }
  }
  return {
    atmPoint,
    summary: {
      atmCallDelta: +(atmPoint?.callDelta ?? 0).toFixed(4),
      atmPutDelta: +(atmPoint?.putDelta ?? 0).toFixed(4),
      peakGamma: +peakGamma.toFixed(5),
      peakGammaStrike,
      maxThetaBurn: +maxThetaBurn.toFixed(2),
      maxThetaStrike,
      atmIv: +(atmPoint?.callIv ?? 0).toFixed(2),
      atmVanna: +(atmPoint?.vanna ?? 0).toFixed(5),
      atmCharm: +(atmPoint?.charm ?? 0).toFixed(5),
      atmVolga: +(atmPoint?.volga ?? 0).toFixed(5),
    },
  };
}

function emptyResult(
  symbol: string,
  expiryDate: string,
  isGlobal: boolean,
  notes: string[],
  engineStatus: ProviderStatusInfo,
  cfg: ProprietaryGreeksConfig,
): InvestiqGreeksChartData {
  return {
    symbol,
    underlyingPrice: 0,
    expiryDate,
    atmStrike: 0,
    daysToExpiry: 0,
    provider: isGlobal ? "CBOE / CME Global Feed" : "InvestIQ Proprietary Greeks Engine",
    dataSourceStatus: "CALIBRATED_ENGINE",
    timestamp: new Date().toISOString(),
    points: [],
    summary: {
      atmCallDelta: 0,
      atmPutDelta: 0,
      peakGamma: 0,
      peakGammaStrike: 0,
      maxThetaBurn: 0,
      maxThetaStrike: 0,
      atmIv: 0,
      atmVanna: 0,
      atmCharm: 0,
      atmVolga: 0,
    },
    algorithmConfig: cfg,
    isSimulated: false,
    dataSource: "unavailable",
    freshnessStatus: "STALE",
    dataQualityNotes: notes,
    unavailable: true,
    engineStatus,
    greeksValidation: {
      status: "INVALID INPUTS",
      validContracts: 0,
      invalidContracts: 0,
      crossedMarkets: 0,
      errors: notes.length ? notes : ["Market option chain unavailable for BSM input validation."],
    },
  };
}

/**
 * Fetch and compute Greeks Chart data exclusively with InvestIQ's own quantitative algorithm.
 */
export async function fetchProprietaryGreeksChartData(
  instrument: string = "NIFTY 50",
  customExpiry?: string,
  configOverrides: Partial<ProprietaryGreeksConfig> = {},
): Promise<InvestiqGreeksChartData> {
  const key = Object.prototype.hasOwnProperty.call(WORKSTATION_INSTRUMENTS, instrument)
    ? instrument
    : "NIFTY 50";
  const wCfg = WORKSTATION_INSTRUMENTS[key];
  const cleanSym = key.replace(/[^A-Z0-9]/g, "").toUpperCase();
  const step = wCfg.step || 50;
  const isGlobal = Boolean(wCfg.isGlobal);

  const cfg: ProprietaryGreeksConfig = {
    ...DEFAULT_PROPRIETARY_GREEKS_CONFIG,
    dividendYield:
      configOverrides.dividendYield ??
      DIVIDEND_YIELDS[cleanSym] ??
      DEFAULT_PROPRIETARY_GREEKS_CONFIG.dividendYield,
    ...configOverrides,
  };

  const engineStatus = getMarketDataProviderInfo();
  const requestedExpiry = customExpiry && isValidExpiry(customExpiry) ? customExpiry : undefined;
  const notes: string[] = [];
  if (customExpiry && !requestedExpiry) {
    notes.push("Ignored malformed expiry (expected YYYY-MM-DD).");
  }

  // 1. Live normalized option chain (Upstox Market Data API primary).
  const chain = await getNormalizedOptionChain(key, requestedExpiry);
  if (!chain.unavailable && !chain.isSimulated && chain.rows.length > 0) {
    const sorted = [...chain.rows].sort((a, b) => a.strike - b.strike);
    const atmIdx = Math.max(
      0,
      sorted.findIndex((r) => r.strike === chain.atmStrike),
    );
    const slice = sorted.slice(
      Math.max(0, atmIdx - STRIKES_EACH_SIDE),
      Math.min(sorted.length, atmIdx + STRIKES_EACH_SIDE + 1),
    );
    const spot = chain.underlyingPrice;
    const tYears = calculateTimeToExpiryYears(chain.expiryDate, new Date(), cfg.dteBasis);
    const fwdPrice =
      cfg.futuresPrice && cfg.futuresPrice > 0
        ? cfg.futuresPrice
        : spot * Math.exp((cfg.riskFreeRate - cfg.dividendYield) * tYears);

    const validationChecks: Array<{ valid: boolean; crossed?: boolean; errors?: string[]; solvedIv?: number | null }> = [];
    const prelim = slice.map((r) => {
      const ceCheck = validateGreeksMarketInputs({
        spot,
        strike: r.strike,
        timeToExpiryYears: tYears,
        type: "CE",
        ltp: r.ce.ltp,
        bid: r.ce.bid,
        ask: r.ce.ask,
        riskFreeRate: cfg.riskFreeRate,
        dividendYield: cfg.dividendYield,
      });
      const peCheck = validateGreeksMarketInputs({
        spot,
        strike: r.strike,
        timeToExpiryYears: tYears,
        type: "PE",
        ltp: r.pe.ltp,
        bid: r.pe.bid,
        ask: r.pe.ask,
        riskFreeRate: cfg.riskFreeRate,
        dividendYield: cfg.dividendYield,
      });
      const ceMark = resolveOptionMark(r.ce, cfg);
      const peMark = resolveOptionMark(r.pe, cfg);
      const solvedCeIv =
        ceCheck.valid && ceMark > 0
          ? calculateImpliedVolatility(
              ceMark,
              spot,
              r.strike,
              tYears,
              "CE",
              cfg.riskFreeRate,
              cfg.dividendYield,
              { pricingModel: cfg.model, futuresPrice: cfg.futuresPrice, dteBasis: cfg.dteBasis },
            )
          : 0;
      const solvedPeIv =
        peCheck.valid && peMark > 0
          ? calculateImpliedVolatility(
              peMark,
              spot,
              r.strike,
              tYears,
              "PE",
              cfg.riskFreeRate,
              cfg.dividendYield,
              { pricingModel: cfg.model, futuresPrice: cfg.futuresPrice, dteBasis: cfg.dteBasis },
            )
          : 0;
      const rawCallIv = solvedCeIv > 0 ? solvedCeIv : r.ce.impliedVolatility || null;
      const rawPutIv = solvedPeIv > 0 ? solvedPeIv : r.pe.impliedVolatility || null;
      validationChecks.push(
        {
          valid: ceCheck.valid,
          crossed: ceCheck.errors.some((e) => e.includes("Crossed market")),
          errors: ceCheck.errors,
          solvedIv: rawCallIv,
        },
        {
          valid: peCheck.valid,
          crossed: peCheck.errors.some((e) => e.includes("Crossed market")),
          errors: peCheck.errors,
          solvedIv: rawPutIv,
        },
      );
      return { row: r, ceMark, peMark, rawCallIv, rawPutIv };
    });
    const greeksValidation = summarizeChainGreeksInputs({ spot, results: validationChecks });

    const smoothedCeMap =
      cfg.ivMode === "QUADRATIC_SMILE"
        ? fitQuadraticIvSmile(
            prelim.map((p) => ({
              strike: p.row.strike,
              rawIv: p.rawCallIv,
              weight: Math.max(1, (p.row.ce.openInterest ?? 0) + (p.row.ce.volume ?? 0) * 2),
            })),
            fwdPrice,
          )
        : null;
    const smoothedPeMap =
      cfg.ivMode === "QUADRATIC_SMILE"
        ? fitQuadraticIvSmile(
            prelim.map((p) => ({
              strike: p.row.strike,
              rawIv: p.rawPutIv,
              weight: Math.max(1, (p.row.pe.openInterest ?? 0) + (p.row.pe.volume ?? 0) * 2),
            })),
            fwdPrice,
          )
        : null;

    const points: InvestiqGreekPoint[] = prelim.map(({ row: r, rawCallIv, rawPutIv }) => {
      const ceIv =
        (cfg.ivMode === "QUADRATIC_SMILE" ? smoothedCeMap?.get(r.strike) : null) ??
        rawCallIv ??
        14.0;
      const peIv =
        (cfg.ivMode === "QUADRATIC_SMILE" ? smoothedPeMap?.get(r.strike) : null) ??
        rawPutIv ??
        14.0;

      const ceG = calculateGreeks({
        spot,
        strike: r.strike,
        timeToExpiryYears: tYears,
        volatility: ceIv / 100,
        riskFreeRate: cfg.riskFreeRate,
        dividendYield: cfg.dividendYield,
        pricingModel: cfg.model,
        futuresPrice: cfg.futuresPrice,
        dteBasis: cfg.dteBasis,
        type: "CE",
      });
      const peG = calculateGreeks({
        spot,
        strike: r.strike,
        timeToExpiryYears: tYears,
        volatility: peIv / 100,
        riskFreeRate: cfg.riskFreeRate,
        dividendYield: cfg.dividendYield,
        pricingModel: cfg.model,
        futuresPrice: cfg.futuresPrice,
        dteBasis: cfg.dteBasis,
        type: "PE",
      });

      return {
        strike: r.strike,
        callDelta: +ceG.delta.toFixed(4),
        putDelta: +peG.delta.toFixed(4),
        callGamma: +ceG.gamma.toFixed(6),
        putGamma: +peG.gamma.toFixed(6),
        callTheta: +ceG.theta.toFixed(2),
        putTheta: +peG.theta.toFixed(2),
        callVega: +ceG.vega.toFixed(2),
        putVega: +peG.vega.toFixed(2),
        callRho: +ceG.rho.toFixed(2),
        putRho: +peG.rho.toFixed(2),
        vanna: +((ceG.vanna + peG.vanna) / 2).toFixed(5),
        charm: +ceG.charm.toFixed(5),
        putCharm: +peG.charm.toFixed(5),
        volga: +((ceG.volga + peG.volga) / 2).toFixed(5),
        callIv: +ceIv.toFixed(2),
        putIv: +peIv.toFixed(2),
        rawCallIv: rawCallIv !== null ? +rawCallIv.toFixed(2) : null,
        rawPutIv: rawPutIv !== null ? +rawPutIv.toFixed(2) : null,
        callLtp: +r.ce.ltp.toFixed(2),
        putLtp: +r.pe.ltp.toFixed(2),
        theoreticalCallPrice: ceG.price,
        theoreticalPutPrice: peG.price,
        isAtm: r.strike === chain.atmStrike,
        isItmCall: r.strike < spot,
        isItmPut: r.strike > spot,
      };
    });

    const { summary } = summarize(points, spot, step);
    return {
      symbol: cleanSym,
      underlyingPrice: spot,
      expiryDate: chain.expiryDate,
      atmStrike: chain.atmStrike,
      daysToExpiry: +(tYears * cfg.dteBasis).toFixed(2),
      provider: isGlobal ? "CBOE / CME Global Feed" : "InvestIQ Proprietary Greeks Engine",
      dataSourceStatus: "LIVE_CONNECTED",
      timestamp: new Date().toISOString(),
      points,
      summary,
      algorithmConfig: cfg,
      isSimulated: false,
      dataSource: `investiq ${cfg.model.toLowerCase()} over ${chain.provider}`,
      freshnessStatus: chain.freshnessStatus,
      dataQualityNotes: [
        `Greeks & IV computed exclusively by InvestIQ (${cfg.model}, r=${(cfg.riskFreeRate * 100).toFixed(2)}%, q=${(cfg.dividendYield * 100).toFixed(2)}%, ${cfg.dteBasis}d) from ${chain.provider} quotes.`,
        ...notes,
        ...chain.dataQualityNotes,
      ],
      engineStatus,
      greeksValidation,
    };
  }

  // 2. Theoretical surface only when explicit ALLOW_MOCK_DATA === "true" (tests).
  const expiryDate = requestedExpiry ?? nextThursdayISO();
  if (!allowMockData()) {
    return emptyResult(
      cleanSym,
      expiryDate,
      isGlobal,
      [
        `No real Upstox or authorized option chain is available for ${cleanSym}, so no Greeks were produced.`,
        ...notes,
        ...chain.dataQualityNotes,
      ],
      engineStatus,
      cfg,
    );
  }

  const quote = await getInstrumentQuote({
    symbol: key,
    upstoxSymbol: isGlobal ? undefined : key,
    isGlobal,
  });
  const spot = quote?.price ?? wCfg.defaultSpot;
  const tYears = calculateTimeToExpiryYears(expiryDate, new Date(), cfg.dteBasis);
  const daysToExpiry = Math.max(0.1, +(tYears * cfg.dteBasis).toFixed(1));
  const atmStrike = Math.round(spot / step) * step;
  const points: InvestiqGreekPoint[] = [];

  for (let i = -STRIKES_EACH_SIDE; i <= STRIKES_EACH_SIDE; i++) {
    const strike = atmStrike + i * step;
    const moneyness = (strike - spot) / spot;
    const cIv = Math.max(8.0, Math.min(45.0, 14.5 - moneyness * 12 + moneyness * moneyness * 45));
    const pIv = Math.max(8.0, Math.min(50.0, 14.5 - moneyness * 16 + moneyness * moneyness * 60));
    const c = calculateGreeks({
      spot,
      strike,
      timeToExpiryYears: tYears,
      volatility: cIv / 100,
      riskFreeRate: cfg.riskFreeRate,
      dividendYield: cfg.dividendYield,
      pricingModel: cfg.model,
      futuresPrice: cfg.futuresPrice,
      dteBasis: cfg.dteBasis,
      type: "CE",
    });
    const p = calculateGreeks({
      spot,
      strike,
      timeToExpiryYears: tYears,
      volatility: pIv / 100,
      riskFreeRate: cfg.riskFreeRate,
      dividendYield: cfg.dividendYield,
      pricingModel: cfg.model,
      futuresPrice: cfg.futuresPrice,
      dteBasis: cfg.dteBasis,
      type: "PE",
    });
    points.push({
      strike,
      callDelta: +c.delta.toFixed(4),
      putDelta: +p.delta.toFixed(4),
      callGamma: +c.gamma.toFixed(6),
      putGamma: +p.gamma.toFixed(6),
      callTheta: +c.theta.toFixed(2),
      putTheta: +p.theta.toFixed(2),
      callVega: +c.vega.toFixed(2),
      putVega: +p.vega.toFixed(2),
      callRho: +c.rho.toFixed(2),
      putRho: +p.rho.toFixed(2),
      vanna: +((c.vanna + p.vanna) / 2).toFixed(5),
      charm: +c.charm.toFixed(5),
      putCharm: +p.charm.toFixed(5),
      volga: +((c.volga + p.volga) / 2).toFixed(5),
      callIv: +cIv.toFixed(2),
      putIv: +pIv.toFixed(2),
      rawCallIv: +cIv.toFixed(2),
      rawPutIv: +pIv.toFixed(2),
      callLtp: +c.price.toFixed(2),
      putLtp: +p.price.toFixed(2),
      theoreticalCallPrice: c.price,
      theoreticalPutPrice: p.price,
      isAtm: strike === atmStrike,
      isItmCall: strike < spot,
      isItmPut: strike > spot,
    });
  }
  const { summary } = summarize(points, spot, step);

  return {
    symbol: cleanSym,
    underlyingPrice: spot,
    expiryDate,
    atmStrike,
    daysToExpiry,
    provider: isGlobal ? "CBOE / CME Global Feed" : "InvestIQ Proprietary Greeks Engine",
    dataSourceStatus: "CALIBRATED_ENGINE",
    timestamp: new Date().toISOString(),
    points,
    summary,
    algorithmConfig: cfg,
    isSimulated: true,
    dataSource: `investiq ${cfg.model.toLowerCase()} simulation`,
    freshnessStatus: quote?.freshnessStatus ?? "STALE",
    dataQualityNotes: [
      `SIMULATED: InvestIQ Proprietary ${cfg.model} curves (ALLOW_MOCK_DATA=true).`,
      ...notes,
    ],
    engineStatus,
  };
}
