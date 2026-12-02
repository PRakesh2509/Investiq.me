import { defineApiRoute } from "../../../lib/api-route.ts";
import { getWorkerGeekView } from "@/lib/quant-worker.server";

function clampNum(raw: string | null, min: number, max: number): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return Math.max(min, Math.min(max, n));
}

export const Route = defineApiRoute("/api/quant/geek-view")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const underlying = url.searchParams.get("underlying") ?? "NIFTY";
        const expiry = url.searchParams.get("expiry") || undefined;
        const opt = url.searchParams.get("option_type");
        const optionType = opt === "CE" || opt === "PE" ? opt : "ALL";
        const winRaw = Number(url.searchParams.get("strike_window") ?? "10");
        const strikeWindow = Number.isFinite(winRaw) && winRaw > 0 ? Math.min(50, winRaw) : 10;

        const modelParam = url.searchParams.get("model");
        const model = modelParam === "BLACK_76_FUTURES" ? "BLACK_76_FUTURES" : "BSM_DIVIDEND";
        const rPct = clampNum(url.searchParams.get("r"), 0, 25);
        const qPct = clampNum(url.searchParams.get("q"), 0, 15);
        const dteBasisParam = url.searchParams.get("dte_basis");
        const dteBasis = dteBasisParam === "252" ? 252 : 365;
        const priceSourceParam = url.searchParams.get("price_source");
        const priceSource = priceSourceParam === "LTP_ONLY" ? "LTP_ONLY" : "MID_OR_LTP";
        const ivModeParam = url.searchParams.get("iv_mode");
        const ivMode = ivModeParam === "QUADRATIC_SMILE" ? "QUADRATIC_SMILE" : "RAW_SOLVED";

        const payload = await getWorkerGeekView({
          underlying,
          expiry,
          optionType,
          strikeWindow,
          model,
          riskFreeRate: rPct !== undefined ? rPct / 100 : undefined,
          dividendYield: qPct !== undefined ? qPct / 100 : undefined,
          dteBasis,
          priceSource,
          ivMode,
        });
        return Response.json(payload, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
