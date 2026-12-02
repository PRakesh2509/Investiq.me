import { defineApiRoute } from "../../../../lib/api-route.ts";
import {
  extractApiKey,
  validateGlobalKey,
  jsonResponse,
  optionsResponse,
} from "@/lib/api-auth.server";
import { getTerminalSnapshot } from "@/lib/rpc/terminal-workstation.server";
import { WORKSTATION_INSTRUMENTS } from "@/lib/workstation-config";
import { analyzeInstrument, buildSignalsPayload } from "@/lib/trade-analysis.server";
import {
  buildGlobalTradeSetupResult,
  fetchSingleGlobalTradingViewQuote,
  getUsMarketSessionInfo,
} from "@/lib/tradingview-global.server";

const GLOBAL_INSTRUMENTS = ["S&P 500", "NASDAQ 100", "DOW JONES"];

export const Route = defineApiRoute("/api/v1/global/signals")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => optionsResponse(request),
      GET: async ({ request }) => {
        const key = extractApiKey(request);
        if (!key) {
          return jsonResponse(
            {
              ok: false,
              error:
                "Missing API Key. Provide your GLOBAL API key in the 'x-api-key' header or as 'Authorization: Bearer'.",
              authFormat: "x-api-key: iq_global_...",
            },
            401,
            request,
          );
        }

        if (!(await validateGlobalKey(key))) {
          return jsonResponse(
            {
              ok: false,
              error: "Invalid GLOBAL API key or unauthorized for Global Index markets.",
              hint: "Use your dedicated GLOBAL API key from the Admin Panel.",
            },
            403,
            request,
          );
        }

        const url = new URL(request.url);
        const rawInst = url.searchParams.get("instrument") || "S&P 500";
        const normalized = rawInst.trim().toUpperCase().replace(/[-_]/g, " ");

        const instrument =
          GLOBAL_INSTRUMENTS.find(
            (i) =>
              i.toUpperCase() === normalized ||
              i.replace(/\s+/g, "") === normalized.replace(/\s+/g, ""),
          ) || "S&P 500";

        const cfg = WORKSTATION_INSTRUMENTS[instrument] ?? WORKSTATION_INSTRUMENTS["S&P 500"];
        const [quote, tvQuote, analysis] = await Promise.all([
          getTerminalSnapshot(instrument),
          fetchSingleGlobalTradingViewQuote(instrument).catch(() => null),
          analyzeInstrument(instrument, "GLOBAL_US"),
        ]);

        const tvResult = tvQuote
          ? buildGlobalTradeSetupResult(tvQuote, instrument, getUsMarketSessionInfo())
          : analysis.result;

        // Whole data layer down (no TradingView quote and no fallback engine data): 503.
        if (!quote.ok && !tvQuote && analysis.result.status === "DATA_UNAVAILABLE") {
          return jsonResponse(
            {
              ok: false,
              error: "TradingView global market data is currently unavailable.",
              instrument,
              status: tvResult.status,
              reason: tvResult.reason,
              setups: [],
              dataQuality: tvResult.dataQuality,
              timestamp: new Date().toISOString(),
            },
            503,
            request,
          );
        }

        return jsonResponse(
          buildSignalsPayload({
            market: "GLOBAL_US",
            instrument,
            quote,
            config: cfg,
            result: tvResult,
            state: tvQuote ? null : analysis.state,
            macro: analysis.macro,
          }),
          200,
          request,
        );
      },
    },
  },
});
