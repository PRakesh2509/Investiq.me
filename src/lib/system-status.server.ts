/**
 * Unified Non-Secret Architecture Status Resolver for InvestIQ.
 *
 * Exposes strictly separated subsystem indicators (zero personal account data):
 *   - UPSTOX MARKET DATA API: CONNECTED / DISCONNECTED
 *   - MARKET DATA PROVIDER: CONNECTED / DISCONNECTED
 *   - QUANT ENGINE: RUNNING / STOPPED
 *   - GREEKS ENGINE: VALID / INVALID INPUTS
 *   - IPO PROVIDER: INDEPENDENT NSE/BSE FEED
 */

import { readEnv } from "./api-auth.server.ts";
import { fetchProprietaryGreeksChartData } from "./investiq-greeks.server.ts";
import {
  ensureMarketDataProviderLoaded,
  getMarketDataProviderStatus,
} from "./market-data-store.server.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
} from "./upstox-token-store.server.ts";
import { ensureGrowwCredentialsLoaded, getUnifiedGrowwStatus } from "./groww-token-store.server.ts";

export interface UnifiedSystemStatus {
  ok: true;
  upstoxMarketDataApi: "CONNECTED" | "DISCONNECTED";
  growwEtfDataApi: "CONNECTED" | "DISCONNECTED";
  marketDataProvider: "CONNECTED" | "DISCONNECTED";
  quantEngine: "RUNNING" | "STOPPED";
  greeksEngine: "VALID" | "INVALID INPUTS";
  ipoProvider: "INDEPENDENT_NSE_BSE";
  upstox: {
    connected: boolean;
    configured: boolean;
    authStatus: string;
    authMode: string;
    tokenKind: string;
    marketDataSubscriptionActive: boolean;
    maskedApiKey: string | null;
    maskedToken: string | null;
    validatedAt: string | null;
    expiresAtIst: string | null;
    statusCode: string;
    lastMarketDataAt: string | null;
    lastError: string | null;
  };
  groww: {
    connected: boolean;
    configured: boolean;
    authStatus: string;
    expiresAtIst: string | null;
    maskedToken: string | null;
    lastError: string | null;
  };
  marketData: ReturnType<typeof getMarketDataProviderStatus>;
  quant: {
    status: "RUNNING" | "STOPPED";
    independentOfBrokerAuth: true;
    backendMode: "typescript_worker" | "python_hybrid";
    pythonReachable: boolean;
    orderExecutionEnabled: false;
  };
  greeks: {
    status: "VALID" | "INVALID INPUTS";
    validContracts: number;
    invalidContracts: number;
    crossedMarkets: number;
    errors: string[];
  };
  timestamp: string;
}

export async function resolveUnifiedSystemStatus(opts?: {
  probeGreeks?: boolean;
  instrument?: string;
}): Promise<UnifiedSystemStatus> {
  await Promise.all([
    ensureUpstoxCredentialsLoaded(),
    ensureGrowwCredentialsLoaded(),
    ensureMarketDataProviderLoaded(),
  ]);
  const upstox = getUnifiedUpstoxStatus();
  const groww = getUnifiedGrowwStatus();
  const marketData = getMarketDataProviderStatus();

  const upstoxMarketDataApi: "CONNECTED" | "DISCONNECTED" =
    upstox.connected && !upstox.isExpired ? "CONNECTED" : "DISCONNECTED";
  const growwEtfDataApi: "CONNECTED" | "DISCONNECTED" =
    groww.connected && !groww.isExpired ? "CONNECTED" : "DISCONNECTED";
  const marketDataProvider: "CONNECTED" | "DISCONNECTED" =
    marketData.connected || upstoxMarketDataApi === "CONNECTED" ? "CONNECTED" : "DISCONNECTED";

  let pythonReachable = false;
  const quantUrl = (readEnv("QUANT_ENGINE_URL") || readEnv("QUANT_BACKEND_URL"))
    ?.trim()
    .replace(/\/+$/, "");
  if (quantUrl) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 1200) : null;
    try {
      const res = await fetch(`${quantUrl}/api/quant/health`, {
        headers: { Accept: "application/json" },
        signal: controller?.signal,
      });
      if (res.ok) {
        const body = (await res.json()) as {
          quant_engine?: string;
          indicators?: { quant_engine?: string };
        };
        pythonReachable =
          (body.indicators?.quant_engine ?? body.quant_engine ?? "RUNNING") === "RUNNING";
      }
    } catch {
      pythonReachable = false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const quantEngine: "RUNNING" | "STOPPED" = "RUNNING";

  let greeks = {
    status: (marketDataProvider === "CONNECTED" ? "VALID" : "INVALID INPUTS") as
      | "VALID"
      | "INVALID INPUTS",
    validContracts: 0,
    invalidContracts: 0,
    crossedMarkets: 0,
    errors:
      marketDataProvider === "CONNECTED"
        ? []
        : [
            "Upstox / Market Data Provider is DISCONNECTED; valid spot and option premiums are required for BSM IV/Greeks.",
          ],
  };

  if (opts?.probeGreeks && marketDataProvider === "CONNECTED") {
    try {
      const g = await fetchProprietaryGreeksChartData(opts.instrument || "NIFTY 50");
      if (g.greeksValidation) {
        greeks = {
          status: g.greeksValidation.status,
          validContracts: g.greeksValidation.validContracts,
          invalidContracts: g.greeksValidation.invalidContracts,
          crossedMarkets: g.greeksValidation.crossedMarkets,
          errors: g.greeksValidation.errors,
        };
      } else {
        greeks.status = g.unavailable || g.points.length === 0 ? "INVALID INPUTS" : "VALID";
      }
    } catch (e) {
      greeks = {
        status: "INVALID INPUTS",
        validContracts: 0,
        invalidContracts: 0,
        crossedMarkets: 0,
        errors: [e instanceof Error ? e.message : "Failed to validate Greeks market inputs."],
      };
    }
  }

  return {
    ok: true,
    upstoxMarketDataApi,
    growwEtfDataApi,
    marketDataProvider,
    quantEngine,
    greeksEngine: greeks.status,
    ipoProvider: "INDEPENDENT_NSE_BSE",
    upstox: {
      connected: upstox.connected,
      configured: upstox.configured,
      authStatus: upstox.authStatus,
      authMode: upstox.authMode,
      tokenKind: upstox.tokenKind,
      marketDataSubscriptionActive: upstox.marketDataSubscriptionActive,
      maskedApiKey: upstox.maskedApiKey,
      maskedToken: upstox.maskedToken,
      validatedAt: upstox.validatedAt,
      expiresAtIst: upstox.validUntil,
      statusCode: upstox.statusCode,
      lastMarketDataAt: upstox.lastMarketDataAt,
      lastError: upstox.lastError,
    },
    groww: {
      connected: groww.connected,
      configured: groww.configured,
      authStatus: groww.authStatus,
      expiresAtIst: groww.validUntil,
      maskedToken: groww.maskedToken,
      lastError: groww.lastError,
    },
    marketData,
    quant: {
      status: quantEngine,
      independentOfBrokerAuth: true,
      backendMode: quantUrl ? "python_hybrid" : "typescript_worker",
      pythonReachable,
      orderExecutionEnabled: false,
    },
    greeks,
    timestamp: new Date().toISOString(),
  };
}
