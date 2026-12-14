import { defineApiRoute } from "../../../lib/api-route.ts";
import {
  MASTER_STRESS_SCENARIOS,
  simulateStrategyScenarios,
  type OptionLeg,
  type ScenarioDefinition,
} from "@/lib/scenario-simulator";
import type { DteConvention, GreeksPricingModel } from "@/lib/greeks-service";

interface StressSimBody {
  strategyName?: string;
  underlyingSpot?: number;
  futuresPrice?: number;
  daysToExpiry?: number;
  lotSize?: number;
  riskFreeRate?: number;
  dividendYield?: number;
  pricingModel?: GreeksPricingModel;
  dteBasis?: DteConvention;
  legs?: OptionLeg[];
  customScenario?: {
    spotChangePct?: number;
    ivChangePctPoints?: number;
    daysElapsed?: number;
    slippagePct?: number;
  };
}

export const Route = defineApiRoute("/api/quant/stress-simulator")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let body: StressSimBody = {};
        try {
          body = (await request.json()) as StressSimBody;
        } catch {
          return Response.json({ ok: false, error: "Invalid JSON payload" }, { status: 400 });
        }

        const spot = Number(body.underlyingSpot ?? 0);
        const dte = Number(body.daysToExpiry ?? 0);
        const lotSize = Number(body.lotSize ?? 75);
        const legs = Array.isArray(body.legs) ? body.legs : [];

        if (
          !Number.isFinite(spot) ||
          spot <= 0 ||
          !Number.isFinite(dte) ||
          dte <= 0 ||
          legs.length === 0
        ) {
          return Response.json(
            {
              ok: false,
              error:
                "Positive underlyingSpot, daysToExpiry, and at least one option leg required for Black-76 stress repricing.",
            },
            { status: 400 },
          );
        }

        const scenarios: ScenarioDefinition[] = [...MASTER_STRESS_SCENARIOS];
        if (body.customScenario) {
          const sc = Number(body.customScenario.spotChangePct ?? 0);
          const ivc = Number(body.customScenario.ivChangePctPoints ?? 0);
          const days = Math.max(0, Number(body.customScenario.daysElapsed ?? 0));
          const slip = Math.max(0, Number(body.customScenario.slippagePct ?? 0.25));
          scenarios.unshift({
            id: "custom_shock",
            name: `Custom Shock (${sc >= 0 ? "+" : ""}${sc}% Spot, ${ivc >= 0 ? "+" : ""}${ivc}pp IV, T+${days}d)`,
            description: "User-defined full Black-76 / BSM non-linear scenario repricing",
            spotChangePct: sc,
            ivChangePctPoints: ivc,
            daysElapsed: days,
            slippagePct: slip,
          });
        }

        const report = simulateStrategyScenarios(
          body.strategyName || "Black-76 Portfolio Stress Test",
          legs,
          spot,
          dte,
          lotSize > 0 ? lotSize : 75,
          scenarios,
          Number.isFinite(body.riskFreeRate) ? body.riskFreeRate : 0.068,
          Number.isFinite(body.dividendYield) ? body.dividendYield : 0.012,
          {
            pricingModel:
              body.pricingModel === "BSM_DIVIDEND" ? "BSM_DIVIDEND" : "BLACK_76_FUTURES",
            futuresPrice:
              body.futuresPrice && body.futuresPrice > 0 ? body.futuresPrice : undefined,
            dteBasis: body.dteBasis === 252 ? 252 : 365,
          },
        );

        return Response.json({ ok: true, report }, { headers: { "cache-control": "no-store" } });
      },
    },
  },
});
