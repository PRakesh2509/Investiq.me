import { defineApiRoute } from "../../../lib/api-route.ts";
import { getInstitutionalIntelligenceOverview } from "@/lib/intelligence-engine.server";

export const Route = defineApiRoute("/api/quant/intelligence")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const underlying = url.searchParams.get("underlying") ?? "NIFTY";
        const crisisReplayId = url.searchParams.get("crisisId") || undefined;
        const companySymbol = url.searchParams.get("company") || undefined;
        const payload = await getInstitutionalIntelligenceOverview({
          underlying,
          crisisReplayId,
          companySymbol,
        });
        return Response.json(payload, { headers: { "cache-control": "no-store" } });
      },
      POST: async ({ request }) => {
        let body: { underlying?: string; crisisId?: string; companySymbol?: string } = {};
        try {
          body = (await request.json()) as typeof body;
        } catch {
          body = {};
        }
        const payload = await getInstitutionalIntelligenceOverview({
          underlying: body.underlying ?? "NIFTY",
          crisisReplayId: body.crisisId || undefined,
          companySymbol: body.companySymbol || undefined,
        });
        return Response.json(payload, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
