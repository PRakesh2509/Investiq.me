import { defineApiRoute } from "../../../../lib/api-route.ts";
import {
  extractApiKey,
  validateNseFnoKey,
  jsonResponse,
  optionsResponse,
} from "@/lib/api-auth.server";
import { getTerminalSnapshot } from "@/lib/rpc/terminal-workstation.server";
import { WORKSTATION_INSTRUMENTS } from "@/lib/workstation-config";
import { analyzeInstrument, buildSignalsPayload } from "@/lib/trade-analysis.server";

const NSE_INSTRUMENTS = ["NIFTY 50", "BANK NIFTY", "FIN NIFTY", "SENSEX", "MIDCAP NIFTY"];

export const Route = defineApiRoute("/api/v1/fno/signals")({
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
                "Missing API Key. Provide your NSE F&O API key in the 'x-api-key' header or as 'Authorization: Bearer'.",
              authFormat: "x-api-key: iq_nse_fno_...",
            },
            401,
            request,
          );
        }

        if (!(await validateNseFnoKey(key))) {
          return jsonResponse(
            {
              ok: false,
              error: "Invalid NSE F&O API key or unauthorized for Indian F&O markets.",
              hint: "Use your dedicated NSE F&O API key from the Admin Panel.",
            },
            403,
            request,
          );
        }

        const url = new URL(request.url);
        const rawInst = url.searchParams.get("instrument") || "NIFTY 50";
        const normalized = rawInst.trim().toUpperCase().replace(/[-_]/g, " ");

        // Match supported instrument
        const instrument =
          NSE_INSTRUMENTS.find(
            (i) =>
              i.toUpperCase() === normalized ||
              i.replace(/\s+/g, "") === normalized.replace(/\s+/g, ""),
          ) || "NIFTY 50";

        const cfg = WORKSTATION_INSTRUMENTS[instrument] ?? WORKSTATION_INSTRUMENTS["NIFTY 50"];
        const [quote, analysis] = await Promise.all([
          getTerminalSnapshot(instrument),
          analyzeInstrument(instrument, "NSE_FNO"),
        ]);

        // Whole data layer down (no real quote and no engine data): 503. Everything else,
        // including "no trade right now", is a valid 200 response with an empty setups list.
        if (
          !quote.ok &&
          analysis.result.status === "DATA_UNAVAILABLE" &&
          !analysis.state?.fnoSnapshot
        ) {
          return jsonResponse(
            {
              ok: false,
              error: "Market data is currently unavailable.",
              instrument,
              status: analysis.result.status,
              reason: analysis.result.reason,
              setups: [],
              dataQuality: analysis.result.dataQuality,
              timestamp: new Date().toISOString(),
            },
            503,
            request,
          );
        }

        return jsonResponse(
          buildSignalsPayload({
            market: "NSE_FNO",
            instrument,
            quote,
            config: cfg,
            result: analysis.result,
            state: analysis.state,
            macro: analysis.macro,
          }),
          200,
          request,
        );
      },
    },
  },
});
