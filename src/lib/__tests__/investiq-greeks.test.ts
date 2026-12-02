import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  calculateGreeks,
  calculateTimeToExpiryYears,
  fitQuadraticIvSmile,
} from "../greeks-service.ts";
import { fetchProprietaryGreeksChartData } from "../investiq-greeks.server.ts";

process.env.ALLOW_MOCK_DATA = "true";

describe("InvestIQ Proprietary Greeks Chart Service (Zero Sensibull)", () => {
  test("Fetches structured Greeks Chart points across 21 strikes using proprietary engine", async () => {
    const data = await fetchProprietaryGreeksChartData("NIFTY 50");

    assert.ok(data, "Must return chart data object");
    assert.equal(data.symbol, "NIFTY50");
    assert.equal(data.provider, "InvestIQ Proprietary Greeks Engine");
    assert.ok(data.underlyingPrice > 10000, "Underlying price must be valid");
    assert.ok(data.points.length >= 21, "Must generate at least 21 strike points across curve");

    const atm = data.points.find((p) => p.isAtm);
    assert.ok(atm, "Must identify ATM strike");
    assert.ok(atm.callDelta >= 0.4 && atm.callDelta <= 0.65);
    assert.ok(atm.putDelta >= -0.6 && atm.putDelta <= -0.35);
    assert.equal(typeof atm.vanna, "number");
    assert.equal(typeof atm.charm, "number");
    assert.equal(typeof atm.volga, "number");
    assert.ok(data.summary.peakGamma > 0);
    assert.ok(data.summary.maxThetaBurn > 0);

    const firstCallDelta = data.points[0].callDelta;
    const lastCallDelta = data.points[data.points.length - 1].callDelta;
    assert.ok(firstCallDelta > lastCallDelta, "ITM Call Delta must exceed OTM Call Delta");
  });

  test("Correctly supports Bank Nifty strike step (100 pts) & custom Black-76 Futures mode", async () => {
    const data = await fetchProprietaryGreeksChartData("BANK NIFTY", undefined, {
      model: "BLACK_76_FUTURES",
      riskFreeRate: 0.072,
      dividendYield: 0.01,
      dteBasis: 252,
      ivMode: "QUADRATIC_SMILE",
    });
    assert.equal(data.symbol, "BANKNIFTY");
    assert.equal(data.algorithmConfig.model, "BLACK_76_FUTURES");
    assert.equal(data.algorithmConfig.dteBasis, 252);
    assert.ok(data.points.length >= 21);
    const stepDiff = Math.abs(data.points[1].strike - data.points[0].strike);
    assert.equal(stepDiff, 100);
  });

  test("Computes exact 1st & 2nd-order Greeks and Quadratic Smile smoothing", () => {
    const gBsm = calculateGreeks({
      spot: 25000,
      strike: 25000,
      timeToExpiryYears: 7 / 365,
      volatility: 0.14,
      riskFreeRate: 0.068,
      dividendYield: 0.012,
      pricingModel: "BSM_DIVIDEND",
      dteBasis: 365,
      type: "CE",
    });
    const gB76 = calculateGreeks({
      spot: 25000,
      strike: 25000,
      timeToExpiryYears: 7 / 365,
      volatility: 0.14,
      riskFreeRate: 0.068,
      dividendYield: 0.012,
      pricingModel: "BLACK_76_FUTURES",
      dteBasis: 252,
      type: "CE",
    });
    assert.ok(
      Number.isFinite(gBsm.vanna) && Number.isFinite(gBsm.charm) && Number.isFinite(gBsm.volga),
    );
    assert.ok(Math.abs(gBsm.price - gB76.price) < 5);

    const smile = fitQuadraticIvSmile(
      [
        { strike: 24600, rawIv: 17.5, weight: 10 },
        { strike: 24800, rawIv: 15.6, weight: 20 },
        { strike: 25000, rawIv: 14.2, weight: 40 },
        { strike: 25200, rawIv: 13.8, weight: 20 },
        { strike: 25400, rawIv: 14.5, weight: 10 },
      ],
      25020,
    );
    assert.ok((smile.get(25000) ?? 0) > 12 && (smile.get(25000) ?? 0) < 16);

    const t365 = calculateTimeToExpiryYears("2026-12-31", new Date("2026-12-02T05:00:00Z"), 365);
    const t252 = calculateTimeToExpiryYears("2026-12-31", new Date("2026-12-02T05:00:00Z"), 252);
    assert.ok(t365 > 0 && t252 > 0);
  });

  test("Zero Sensibull references remain in runtime codebase", () => {
    const srcRoot = path.resolve(process.cwd(), "src");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "__tests__") walk(full);
        } else if (/\.(ts|tsx|js|jsx|mjs)$/i.test(entry.name)) {
          const txt = fs.readFileSync(full, "utf8");
          if (/sensibull/i.test(txt)) hits.push(path.relative(srcRoot, full));
        }
      }
    };
    walk(srcRoot);
    assert.deepEqual(hits, [], `Unexpected Sensibull references found: ${hits.join(", ")}`);
  });
});
