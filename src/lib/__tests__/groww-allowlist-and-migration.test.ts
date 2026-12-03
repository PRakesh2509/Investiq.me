import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  ALLOWED_GROWW_REST_PATHS,
  DEPRECATED_GROWW_PATHS,
  PROHIBITED_GROWW_KEYWORDS,
  ProhibitedGrowwEndpointError,
  assertAllowedGrowwEndpoint,
} from "../groww-allowlist.ts";
import { maskGrowwSecret, nextGrowwDailyExpiryIso } from "../groww-token-store.server.ts";
import { resolveUnifiedSystemStatus } from "../system-status.server.ts";

describe("Groww Personal Data Exclusion & Allowlist Guardrails", () => {
  it("allows only documented non-personal market-data and token endpoints", () => {
    assert.equal(ALLOWED_GROWW_REST_PATHS.length >= 9, true);
    assert.equal(
      assertAllowedGrowwEndpoint("https://api.groww.in/v1/live-data/quote?exchange=NSE"),
      "https://api.groww.in/v1/live-data/quote?exchange=NSE",
    );
    assert.equal(
      assertAllowedGrowwEndpoint("/v1/option-chain/exchange/NSE/underlying/NIFTY"),
      "/v1/option-chain/exchange/NSE/underlying/NIFTY",
    );
    assert.equal(
      assertAllowedGrowwEndpoint("/v1/historical/candles"),
      "/v1/historical/candles",
    );
    assert.equal(
      assertAllowedGrowwEndpoint("https://api.groww.in/v1/token/api/access"),
      "https://api.groww.in/v1/token/api/access",
    );
  });

  it("blocks deprecated endpoints such as /v1/historical/candle/range", () => {
    for (const dep of DEPRECATED_GROWW_PATHS) {
      assert.throws(
        () => assertAllowedGrowwEndpoint(dep),
        ProhibitedGrowwEndpointError,
      );
    }
  });

  it("blocks every personal Groww account, portfolio, holdings, funds, profile & order path", () => {
    for (const kw of PROHIBITED_GROWW_KEYWORDS) {
      assert.throws(
        () => assertAllowedGrowwEndpoint(`https://api.groww.in/v1/${kw}/list`),
        ProhibitedGrowwEndpointError,
        `Expected prohibited keyword ${kw} to throw`,
      );
    }
    assert.throws(
      () => assertAllowedGrowwEndpoint("https://api.groww.in/v1/holdings/user"),
      ProhibitedGrowwEndpointError,
    );
    assert.throws(
      () => assertAllowedGrowwEndpoint("https://api.groww.in/v1/user/profile"),
      ProhibitedGrowwEndpointError,
    );
    assert.throws(
      () => assertAllowedGrowwEndpoint("https://api.groww.in/v1/order/create"),
      ProhibitedGrowwEndpointError,
    );
    assert.throws(
      () => assertAllowedGrowwEndpoint("https://api.groww.in/v1/margins/detail"),
      ProhibitedGrowwEndpointError,
    );
  });

  it("computes Groww 06:00 AM IST daily token expiry deterministically and masks secrets", () => {
    const expiryIso = nextGrowwDailyExpiryIso(Date.UTC(2026, 11, 3, 2, 0, 0)); // 07:30 AM IST -> next day 06:00 IST (00:30 UTC)
    assert.equal(expiryIso, "2026-12-04T00:30:00.000Z");
    assert.equal(maskGrowwSecret("supersecretgrowwkey999"), "supers...y999");
    assert.equal(maskGrowwSecret("abcd12"), "ab***12");
  });

  it("resolves unified non-secret system status with zero Dhan keys and independent IPO provider", async () => {
    const st = await resolveUnifiedSystemStatus();
    assert.equal(st.ok, true);
    assert.equal(st.ipoProvider, "INDEPENDENT_NSE_BSE");
    assert.equal(st.quant.orderExecutionEnabled, false);
    assert.equal("dhanTradingApi" in st, false);
    assert.equal("dhan" in st, false);
  });

  it("verifies zero Dhan files or RPC keys remain in src/", () => {
    const srcRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../..");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        if (entry.name.includes("groww-allowlist-and-migration.test")) continue;
        const txt = fs.readFileSync(full, "utf8");
        if (/\bdhan(?:hq)?\b/i.test(txt)) {
          hits.push(path.relative(srcRoot, full));
        }
      }
    };
    walk(srcRoot);
    assert.deepEqual(hits, [], `Unexpected Dhan references found in: ${hits.join(", ")}`);
  });
});
