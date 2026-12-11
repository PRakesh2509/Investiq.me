/**
 * Options Greeks Data Service (`optionsGreeksDataService`)
 *
 * Implements Strike-wise Options Greeks ingestion & synchronization using InvestIQ's
 * own proprietary Generalized BSM / Black-76 algorithm over Upstox Market Data live feeds.
 * Tracks Greeks velocity (consecutive snapshot differentials).
 */

import {
  fetchProprietaryGreeksChartData,
  type InvestiqGreekPoint,
} from "../investiq-greeks.server.ts";
import type { ProprietaryGreeksConfig } from "../greeks-service.ts";
import { getUpstoxProviderStatus, type ProviderStatusInfo } from "../options-data-provider.server.ts";
import { TtlSingleFlightCache } from "./ttlSingleFlightCache.ts";
import { DataUnavailableError } from "./dataUnavailableError.ts";

export interface GreeksVelocityPoint {
  strike: number;
  deltaChange: number;
  gammaChange: number;
  thetaChange: number;
  vegaChange: number;
  ivChange: number;
}

export interface SynchronizedGreeksSnapshot {
  instrument: string;
  underlyingPrice: number;
  expiryDate: string;
  atmStrike: number;
  daysToExpiry: number;
  provider: "InvestIQ Proprietary Greeks Engine" | "CBOE / CME Global Feed";
  authorizationStatus: ProviderStatusInfo;
  isProprietaryModel: boolean;
  /** True when the Greeks surface is simulated (ALLOW_MOCK_DATA=true). */
  isSimulated: boolean;
  dataSource: "INVESTIQ_PROPRIETARY_BSM" | "BROKER_CHAIN" | "SIMULATED_BLACK_SCHOLES";
  freshnessStatus?: string;
  points: InvestiqGreekPoint[];
  velocity: GreeksVelocityPoint[];
  velocityAvailable: boolean;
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
  timestamp: string;
}

type RawGreeks = Awaited<ReturnType<typeof fetchProprietaryGreeksChartData>>;

const VELOCITY_BASELINE_MAX_AGE_MS = 60_000;

export class OptionsGreeksDataService {
  private readonly lastSnapshots = new TtlSingleFlightCache<RawGreeks>({
    ttlMs: VELOCITY_BASELINE_MAX_AGE_MS,
    maxEntries: 32,
  });

  public async getGreeksSnapshot(
    instrument: string = "NIFTY 50",
    customExpiry?: string,
    configOverrides?: Partial<ProprietaryGreeksConfig>,
  ): Promise<SynchronizedGreeksSnapshot> {
    const isGlobal =
      ["S&P 500", "NASDAQ 100", "DOW JONES", "SP500", "NASDAQ100", "DOWJONES"].includes(
        instrument.toUpperCase().replace(/[^A-Z0-9]/g, ""),
      ) ||
      instrument.includes("$") ||
      instrument.includes("S&P") ||
      instrument.includes("NASDAQ") ||
      instrument.includes("DOW");

    const rawGreeks = await fetchProprietaryGreeksChartData(
      instrument,
      customExpiry,
      configOverrides,
    );
    if (rawGreeks.unavailable || rawGreeks.points.length === 0) {
      const detail = rawGreeks.dataQualityNotes?.[0];
      throw new DataUnavailableError(
        detail ? `${instrument}: ${detail}` : `Greeks unavailable for ${instrument}`,
        rawGreeks.dataQualityNotes ?? [],
      );
    }
    const simulated = Boolean(rawGreeks.isSimulated);
    const authStatus: ProviderStatusInfo = isGlobal
      ? {
          providerName: "CBOE / CME",
          isAuthorized: !simulated,
          status: simulated ? "CONFIG_MISSING" : "GLOBAL_FEED",
          reason: simulated
            ? "No live CBOE / CME Greeks feed available; Greeks are model-generated."
            : "Greeks derived from the delayed CBOE / CME option chain.",
          documentationUrl: "https://www.cboe.com",
          canStreamLiveData: false,
        }
      : (rawGreeks.engineStatus ?? getUpstoxProviderStatus());

    const key = `${instrument}_${customExpiry ?? "DEFAULT"}_${rawGreeks.algorithmConfig.model}_${rawGreeks.algorithmConfig.ivMode}`;
    const prevEntry = this.lastSnapshots.peek(key);
    const prev =
      prevEntry &&
      prevEntry.ageMs <= VELOCITY_BASELINE_MAX_AGE_MS &&
      prevEntry.value.expiryDate === rawGreeks.expiryDate
        ? prevEntry.value
        : undefined;

    const velocity: GreeksVelocityPoint[] = rawGreeks.points.map((curr) => {
      const p = prev?.points.find((x) => x.strike === curr.strike);
      if (!p) {
        return {
          strike: curr.strike,
          deltaChange: 0,
          gammaChange: 0,
          thetaChange: 0,
          vegaChange: 0,
          ivChange: 0,
        };
      }
      return {
        strike: curr.strike,
        deltaChange: +(curr.callDelta - p.callDelta).toFixed(4),
        gammaChange: +(curr.callGamma - p.callGamma).toFixed(4),
        thetaChange: +(curr.callTheta - p.callTheta).toFixed(2),
        vegaChange: +(curr.callVega - p.callVega).toFixed(2),
        ivChange: +(curr.callIv - p.callIv).toFixed(2),
      };
    });

    this.lastSnapshots.set(key, rawGreeks);

    return {
      instrument,
      underlyingPrice: rawGreeks.underlyingPrice,
      expiryDate: rawGreeks.expiryDate,
      atmStrike: rawGreeks.atmStrike,
      daysToExpiry: rawGreeks.daysToExpiry,
      provider: rawGreeks.provider,
      authorizationStatus: authStatus,
      isProprietaryModel: true,
      isSimulated: simulated,
      dataSource: simulated ? "SIMULATED_BLACK_SCHOLES" : "INVESTIQ_PROPRIETARY_BSM",
      freshnessStatus: rawGreeks.freshnessStatus,
      points: rawGreeks.points,
      velocity,
      velocityAvailable: prev !== undefined,
      summary: rawGreeks.summary,
      algorithmConfig: rawGreeks.algorithmConfig,
      timestamp: rawGreeks.timestamp,
    };
  }
}

export const optionsGreeksDataService = new OptionsGreeksDataService();
