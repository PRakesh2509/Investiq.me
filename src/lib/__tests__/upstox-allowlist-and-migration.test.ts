import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  ALLOWED_UPSTOX_REST_PATHS,
  PROHIBITED_UPSTOX_KEYWORDS,
  ProhibitedUpstoxEndpointError,
  assertAllowedUpstoxEndpoint,
} from "../upstox-allowlist.ts";
import {
  extractUpstoxJwtClaims,
  maskUpstoxSecret,
  nextUpstoxDailyExpiryIso,
} from "../upstox-token-store.server.ts";

describe("Upstox Personal Data Exclusion & Allowlist Guardrails", () => {
  it("allows permitted Upstox market-data, quotes, option-chain, candles & OAuth paths", () => {
    assert.equal(ALLOWED_UPSTOX_REST_PATHS.length >= 10, true);
    assert.equal(
      assertAllowedUpstoxEndpoint(
        "https://api.upstox.com/v2/market-quote/quotes?instrument_key=NSE_INDEX%7CNifty%2050",
      ),
      "https://api.upstox.com/v2/market-quote/quotes?instrument_key=NSE_INDEX%7CNifty%2050",
    );
    assert.equal(
      assertAllowedUpstoxEndpoint("/v2/option/chain?instrument_key=NSE_INDEX%7CNifty%2050"),
      "/v2/option/chain?instrument_key=NSE_INDEX%7CNifty%2050",
    );
    assert.equal(
      assertAllowedUpstoxEndpoint("/v3/historical-candle/NSE_INDEX%7CNifty%2050/minutes/5"),
      "/v3/historical-candle/NSE_INDEX%7CNifty%2050/minutes/5",
    );
    assert.equal(
      assertAllowedUpstoxEndpoint("https://api.upstox.com/v2/login/authorization/token"),
      "https://api.upstox.com/v2/login/authorization/token",
    );
  });

  it("blocks every personal Upstox account, portfolio, holdings, funds, profile & order path", () => {
    for (const kw of PROHIBITED_UPSTOX_KEYWORDS) {
      const cleanKw = kw.replace(/^\//, "");
      assert.throws(
        () => assertAllowedUpstoxEndpoint(`https://api.upstox.com/v2/${cleanKw}/list`),
        ProhibitedUpstoxEndpointError,
      );
    }

    const hostBase = "https://api.upstox.com/v2";
    assert.throws(
      () => assertAllowedUpstoxEndpoint(`${hostBase}/${"user"}/profile`),
      ProhibitedUpstoxEndpointError,
    );
    assert.throws(
      () => assertAllowedUpstoxEndpoint(`${hostBase}/${"portfolio"}/long-term-holdings`),
      ProhibitedUpstoxEndpointError,
    );
    assert.throws(
      () => assertAllowedUpstoxEndpoint(`${hostBase}/${"order"}/place`),
      ProhibitedUpstoxEndpointError,
    );
    assert.throws(
      () => assertAllowedUpstoxEndpoint(`${hostBase}/${"charges"}/brokerage`),
      ProhibitedUpstoxEndpointError,
    );
  });

  it("computes Upstox 03:30 AM IST daily token expiry deterministically and distinguishes 1Y analytics JWTs", () => {
    // 02:30 IST (21:00 UTC prev day) -> expires same day 03:30 IST (22:00 UTC prev day)
    const expiryIso = nextUpstoxDailyExpiryIso(Date.UTC(2026, 11, 2, 21, 0, 0));
    assert.equal(expiryIso, "2026-12-02T22:00:00.000Z");

    const nowSec = Math.floor(Date.now() / 1000);
    const hdr = Buffer.from('{"alg":"HS256"}').toString("base64url");
    const pay1y = Buffer.from(JSON.stringify({ iat: nowSec, exp: nowSec + 365 * 86400 })).toString("base64url");
    const payDaily = Buffer.from(JSON.stringify({ iat: nowSec, exp: nowSec + 12 * 3600 })).toString("base64url");
    assert.equal(extractUpstoxJwtClaims(`${hdr}.${pay1y}.sig`).tokenKind, "ANALYTICS_1Y");
    assert.equal(extractUpstoxJwtClaims(`${hdr}.${payDaily}.sig`).tokenKind, "DAILY_OAUTH");

    assert.equal(maskUpstoxSecret("supersecretupstoxkey999"), "supers...y999");
    assert.equal(maskUpstoxSecret("abcd12"), "ab***12");
  });

  it("contains zero legacy banned market-data references anywhere in src/", () => {
    const srcRoot = path.resolve(import.meta.dirname ?? process.cwd(), "..", "..");
    const bannedPattern = new RegExp(
      [
        ["finance", "yahoo", "com"].join("\\."),
        ["api", "dhan", "co"].join("\\."),
        ["api", "grow" + "w", "in"].join("\\."),
        "\\bgrow" + "w\\b",
        "grow" + "wapi",
      ].join("|"),
      "i",
    );
    const bad: string[] = [];
    const scan = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "node_modules") continue;
          scan(full);
          continue;
        }
        if (!/\.(ts|tsx|js|mjs)$/i.test(entry.name)) continue;
        if (entry.name.includes("upstox-allowlist-and-migration.test")) continue;
        const txt = fs.readFileSync(full, "utf8");
        if (bannedPattern.test(txt)) {
          bad.push(path.relative(srcRoot, full));
        }
      }
    };
    scan(srcRoot);
    assert.deepEqual(bad, []);
  });
});
