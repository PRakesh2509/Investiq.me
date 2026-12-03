import { z } from "zod";
import { defineApiRoute } from "../../../lib/api-route.ts";
import { runHistoricalCsvBacktest } from "../../../lib/csv-backtest.ts";

const RequestSchema = z.object({
  csvText: z.string().min(20, "Provide a non-empty OHLCV CSV.").max(2_000_000, "CSV payload exceeds 2MB limit."),
  instrument: z.string().trim().max(32).optional(),
  strategy: z.string().trim().max(64).optional(),
  initialCapital: z.number().positive().optional(),
  lotSize: z.number().int().positive().max(10000).optional(),
});

export const Route = defineApiRoute("/api/fno/backtest-csv")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let raw: unknown;
        try {
          raw = await request.json();
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
        }
        const parsed = RequestSchema.safeParse(raw);
        if (!parsed.success) {
          return Response.json(
            { ok: false, error: parsed.error.issues.map((i) => i.message).join("; ") },
            { status: 400 },
          );
        }
        const report = runHistoricalCsvBacktest(parsed.data);
        return Response.json(report, { status: report.ok ? 200 : 400 });
      },
    },
  },
});
