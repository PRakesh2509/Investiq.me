import "./lib/error-capture";

import { defineHandler } from "nitro/h3";
import type { ApiRouteDefinition, HttpMethod } from "./lib/api-route";
import { RPC_REGISTRY } from "./lib/rpc-registry.server";
import { runWithRpcRequest } from "./lib/rpc-context.server";
import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

import { Route as AdminUpstoxRoute } from "./routes/api/admin/upstox";
import { Route as AdminGrowwRoute } from "./routes/api/admin/groww";
import { Route as AdminKeysRoute } from "./routes/api/admin/keys";
import { Route as AdminMarketDataRoute } from "./routes/api/admin/market-data";
import { Route as AdminSessionRoute } from "./routes/api/admin/session";
import { Route as AiTradesRoute } from "./routes/api/ai-trades";
import { Route as UpstoxStatusRoute } from "./routes/api/upstox/status";
import { Route as GrowwStatusRoute } from "./routes/api/groww/status";
import { Route as UpstoxLoginRoute } from "./routes/api/upstox/login";
import { Route as UpstoxCallbackRoute } from "./routes/api/upstox/callback";
import { Route as UpstoxNotifierRoute } from "./routes/api/upstox/notifier";
import { Route as SystemStatusRoute } from "./routes/api/system/status";
import { Route as ExpiriesRoute } from "./routes/api/expiries";
import { Route as FnoAlertRoute } from "./routes/api/fno-alert";
import { Route as FnoAnalysisRoute } from "./routes/api/fno/analysis";
import { Route as FnoCandidateHistoryRoute } from "./routes/api/fno/candidate-history";
import { Route as FnoContinuousBackendRoute } from "./routes/api/fno/continuous-backend";
import { Route as FnoDataStatusRoute } from "./routes/api/fno/data-status";
import { Route as FnoGreeksRoute } from "./routes/api/fno/greeks";
import { Route as FnoMarketSnapshotRoute } from "./routes/api/fno/market-snapshot";
import { Route as FnoTradeCandidatesRoute } from "./routes/api/fno/trade-candidates";
import { Route as HealthRoute } from "./routes/api/health";
import { Route as MarketFeedRoute } from "./routes/api/market-feed";
import { Route as OptionAlertRoute } from "./routes/api/option-alert";
import { Route as OptionChainRoute } from "./routes/api/option-chain";
import { Route as PremarketOverviewRoute } from "./routes/api/premarket/overview";
import { Route as PremarketHistoryRoute } from "./routes/api/premarket/history";
import { Route as PremarketBriefRoute } from "./routes/api/premarket/brief";
import { Route as EtfListRoute } from "./routes/api/etfs/list";
import { Route as EtfDetailRoute } from "./routes/api/etfs/detail";
import { Route as HookAiTradeAlertRoute } from "./routes/api/public/hooks/ai-trade-alert";
import { Route as HookIpoAlertRoute } from "./routes/api/public/hooks/ipo-alert";
import { Route as HookNewsAlertRoute } from "./routes/api/public/hooks/news-alert";
import { Route as HookPostmarketAlertRoute } from "./routes/api/public/hooks/postmarket-alert";
import { Route as HookPremarketAlertRoute } from "./routes/api/public/hooks/premarket-alert";
import { Route as HookPremarketIntelligenceRoute } from "./routes/api/public/hooks/premarket-intelligence";
import { Route as HookRsiAlertRoute } from "./routes/api/public/hooks/rsi-alert";
import { Route as HookTelegramBotRoute } from "./routes/api/public/hooks/telegram-bot";
import { Route as HookUsMarketAlertRoute } from "./routes/api/public/hooks/us-market-alert";
import { Route as PublicOptionChainRoute } from "./routes/api/public/option-chain";
import { Route as QuantGeekScoreRoute } from "./routes/api/quant/geek-score";
import { Route as QuantGeekViewRoute } from "./routes/api/quant/geek-view";
import { Route as QuantHealthRoute } from "./routes/api/quant/health";
import { Route as QuantIntelligenceRoute } from "./routes/api/quant/intelligence";
import { Route as QuantStressSimulatorRoute } from "./routes/api/quant/stress-simulator";
import { Route as QuantTerminalRoute } from "./routes/api/quant/terminal";
import { Route as SearchRoute } from "./routes/api/search";
import { Route as SignalsRoute } from "./routes/api/signals";
import { Route as TestTradeRoute } from "./routes/api/test-trade";
import { Route as V1AuthVerifyRoute } from "./routes/api/v1/auth/verify";
import { Route as V1FnoSignalsRoute } from "./routes/api/v1/fno/signals";
import { Route as V1GlobalSignalsRoute } from "./routes/api/v1/global/signals";
import { Route as V1PremarketBriefRoute } from "./routes/api/v1/premarket/brief";
import { Route as V1TradesAutoRoute } from "./routes/api/v1/trades/auto";
import { Route as V1TradesDispatchExternalRoute } from "./routes/api/v1/trades/dispatch-external";
import { Route as V1TradesOrderRoute } from "./routes/api/v1/trades/order";

const ALL_API_ROUTES: ApiRouteDefinition[] = [
  AdminUpstoxRoute,
  AdminGrowwRoute,
  AdminKeysRoute,
  AdminMarketDataRoute,
  AdminSessionRoute,
  AiTradesRoute,
  UpstoxStatusRoute,
  GrowwStatusRoute,
  UpstoxLoginRoute,
  UpstoxCallbackRoute,
  UpstoxNotifierRoute,
  SystemStatusRoute,
  ExpiriesRoute,
  FnoAlertRoute,
  FnoAnalysisRoute,
  FnoCandidateHistoryRoute,
  FnoContinuousBackendRoute,
  FnoDataStatusRoute,
  FnoGreeksRoute,
  FnoMarketSnapshotRoute,
  FnoTradeCandidatesRoute,
  HealthRoute,
  MarketFeedRoute,
  OptionAlertRoute,
  OptionChainRoute,
  PremarketOverviewRoute,
  PremarketHistoryRoute,
  PremarketBriefRoute,
  EtfListRoute,
  EtfDetailRoute,
  HookAiTradeAlertRoute,
  HookIpoAlertRoute,
  HookNewsAlertRoute,
  HookPostmarketAlertRoute,
  HookPremarketAlertRoute,
  HookPremarketIntelligenceRoute,
  HookRsiAlertRoute,
  HookTelegramBotRoute,
  HookUsMarketAlertRoute,
  PublicOptionChainRoute,
  QuantGeekScoreRoute,
  QuantGeekViewRoute,
  QuantHealthRoute,
  QuantIntelligenceRoute,
  QuantStressSimulatorRoute,
  QuantTerminalRoute,
  SearchRoute,
  SignalsRoute,
  TestTradeRoute,
  V1AuthVerifyRoute,
  V1FnoSignalsRoute,
  V1GlobalSignalsRoute,
  V1PremarketBriefRoute,
  V1TradesAutoRoute,
  V1TradesDispatchExternalRoute,
  V1TradesOrderRoute,
];

const API_ROUTE_MAP = new Map<string, ApiRouteDefinition>();
for (const r of ALL_API_ROUTES) {
  API_ROUTE_MAP.set(r.path.replace(/\/+$/, ""), r);
}

async function handleApiRequest(request: Request, pathname: string): Promise<Response> {
  const normalized = pathname.replace(/\/+$/, "");
  const route = API_ROUTE_MAP.get(normalized);
  if (!route) {
    return Response.json(
      { ok: false, error: `API route not found: ${normalized}` },
      { status: 404 },
    );
  }

  const method = request.method.toUpperCase() as HttpMethod;
  const handlers = route.options.server.handlers;
  const handler = handlers[method] ?? (method === "HEAD" ? handlers.GET : undefined);
  if (!handler) {
    return Response.json({ ok: false, error: `Method ${method} not allowed` }, { status: 405 });
  }

  return handler({ request });
}

async function handleRpcRequest(request: Request, pathname: string): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }
  if (request.method !== "POST") {
    return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
  }

  const rpcId = pathname.slice("/_rpc/".length);
  const fn = RPC_REGISTRY[rpcId];
  if (!fn) {
    return Response.json({ ok: false, error: `RPC not found: ${rpcId}` }, { status: 404 });
  }

  let parsedBody: unknown = undefined;
  const text = await request.text();
  if (text && text.trim().length > 0) {
    try {
      const json = JSON.parse(text);
      parsedBody = json === null ? undefined : json;
    } catch {
      return Response.json({ ok: false, error: "Invalid JSON payload" }, { status: 400 });
    }
  }

  try {
    const result = await fn.execute(parsedBody, request);
    return Response.json(result);
  } catch (err) {
    const status =
      typeof err === "object" && err !== null && "statusCode" in err
        ? Number((err as { statusCode: unknown }).statusCode) || 500
        : 500;
    const message = err instanceof Error ? err.message : "RPC execution failed";
    if (status >= 500) console.error(`[RPC ${rpcId}]`, err);
    return Response.json({ ok: false, error: message }, { status });
  }
}

export async function handleServerRequest(request: Request): Promise<Response> {
  return runWithRpcRequest(request, async () => {
    const url = new URL(request.url);
    const pathname = url.pathname;

    try {
      if (pathname.startsWith("/_rpc/")) {
        return await handleRpcRequest(request, pathname);
      }
      if (pathname.startsWith("/api/")) {
        return await handleApiRequest(request, pathname);
      }
      return new Response(renderErrorPage(), {
        status: 404,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    } catch (error) {
      console.error(consumeLastCapturedError() ?? error);
      if (pathname.startsWith("/api/") || pathname.startsWith("/_rpc/")) {
        const message = error instanceof Error ? error.message : "Internal server error";
        return Response.json({ ok: false, error: message }, { status: 500 });
      }
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  });
}

export default defineHandler((event) => {
  const cfEnv = event as unknown as {
    runtime?: { cloudflare?: { env?: Record<string, unknown> } };
    context?: { cloudflare?: { env?: Record<string, unknown> } };
  };
  const envObj = cfEnv.runtime?.cloudflare?.env ?? cfEnv.context?.cloudflare?.env;
  if (envObj && typeof envObj === "object") {
    const g = globalThis as unknown as { __env__?: Record<string, unknown> };
    g.__env__ = { ...g.__env__, ...envObj };
  }
  return handleServerRequest(event.req);
});
