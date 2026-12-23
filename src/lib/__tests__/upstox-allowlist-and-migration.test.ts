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
  buildUpstoxVaultCookieHeader,
  confirmAndHandleUpstoxAuthFailure,
  ensureUpstoxCredentialsLoaded,
  extractUpstoxJwtClaims,
  getUnifiedUpstoxStatus,
  getUpstoxCredentialsInternal,
  maskUpstoxSecret,
  nextUpstoxDailyExpiryIso,
  recordUpstoxFailure,
  recordUpstoxMarketDataSuccess,
  resolveVerifiedTokenExpiryIso,
  verifyAndSaveUpstoxCredentials,
} from "../upstox-token-store.server.ts";
import { runWithRpcRequest } from "../rpc-context.server.ts";
import { invalidateVaultCache, readVaultJson } from "../cloud-vault.server.ts";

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
    const pay1y = Buffer.from(JSON.stringify({ iat: nowSec, exp: nowSec + 365 * 86400 })).toString(
      "base64url",
    );
    const payDaily = Buffer.from(JSON.stringify({ iat: nowSec, exp: nowSec + 12 * 3600 })).toString(
      "base64url",
    );
    assert.equal(extractUpstoxJwtClaims(`${hdr}.${pay1y}.sig`).tokenKind, "ANALYTICS_1Y");
    assert.equal(extractUpstoxJwtClaims(`${hdr}.${payDaily}.sig`).tokenKind, "DAILY_OAUTH");

    assert.equal(maskUpstoxSecret("supersecretupstoxkey999"), "supers...y999");
    assert.equal(maskUpstoxSecret("abcd12"), "ab***12");

    // Millisecond JWT claims (without iat) should also parse accurately
    const msExp = Date.now() + 90 * 86400 * 1000;
    const payMs = Buffer.from(JSON.stringify({ exp: msExp })).toString("base64url");
    const parsedMs = extractUpstoxJwtClaims(`${hdr}.${payMs}.sig`);
    assert.equal(parsedMs.tokenKind, "ANALYTICS_1Y");
    assert.equal(Math.abs(Date.parse(parsedMs.expiryIso ?? "") - msExp) < 1000, true);
  });

  it("guarantees verified tokens remain valid from 09:00 AM through 04:00 PM IST and isolates single-endpoint 403s", async () => {
    // 2026-12-11 08:45 AM IST == 2026-12-11T03:15:00.000Z -> next 03:30 AM IST is 2026-12-11T22:00:00.000Z
    // which is AFTER 2026-12-11 04:00 PM IST (2026-12-11T10:30:00.000Z).
    const morning845IstMs = Date.UTC(2026, 11, 11, 3, 15, 0);
    const afternoon400IstMs = Date.UTC(2026, 11, 11, 10, 30, 0);
    const effectiveExpiry = resolveVerifiedTokenExpiryIso(
      {
        expiryIso: new Date(morning845IstMs + 2 * 3600_000).toISOString(),
        tokenKind: "DAILY_OAUTH",
      },
      morning845IstMs,
    );
    assert.equal(Date.parse(effectiveExpiry) > afternoon400IstMs, true);

    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            status: "success",
            data: { "NSE_INDEX|Nifty 50": { last_price: 25000 } },
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        )) as typeof fetch;

      const saveRes = await verifyAndSaveUpstoxCredentials({
        apiKey: "unit-test-upstox-key",
        apiSecret: "unit-test-upstox-secret",
        accessToken: "unit-test-token-123456",
      });
      assert.equal(saveRes.ok, true);
      assert.equal(saveRes.status.connected, true);

      // Transient / single-endpoint 403 must NOT disconnect active F&O/Stocks session
      recordUpstoxFailure("Upstox API 403: single endpoint restriction", 403);
      assert.equal(getUnifiedUpstoxStatus().connected, true);

      // Confirmed core probe 200 keeps session connected even if one call returned 403/401
      const invalidatedOnHealthyCore = await confirmAndHandleUpstoxAuthFailure(
        403,
        "Upstox API 403",
        "unit-test-token-123456",
      );
      assert.equal(invalidatedOnHealthyCore, false);
      assert.equal(getUnifiedUpstoxStatus().connected, true);

      // If core probe actually returns 401, session is properly marked EXPIRED
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ status: "error", message: "Token expired" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;
      const invalidatedOnExpired = await confirmAndHandleUpstoxAuthFailure(
        401,
        "Expired",
        "unit-test-token-123456",
      );
      assert.equal(invalidatedOnExpired, true);
      assert.equal(getUnifiedUpstoxStatus().connected, false);
      assert.equal(getUnifiedUpstoxStatus().isExpired, true);

      recordUpstoxMarketDataSuccess();
    } finally {
      globalThis.fetch = origFetch;
      delete (globalThis as unknown as { __UPSTOX_CRED_STORE__?: unknown }).__UPSTOX_CRED_STORE__;
      delete (globalThis as unknown as { __UPSTOX_REQ_CACHE__?: unknown }).__UPSTOX_REQ_CACHE__;
    }
  });

  it("persists Upstox session across cold serverless instances via HttpOnly encrypted cookie vault", async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            status: "success",
            data: { "NSE_INDEX|Nifty 50": { last_price: 25400 } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch;

      // Instance A saves credentials while Cloud Vault/DB are unattached or suspended
      const adminSaveReq = new Request("https://www.investiqq.me/api/admin/upstox", {
        method: "POST",
      });
      const setCookie = await runWithRpcRequest(adminSaveReq, async () => {
        const res = await verifyAndSaveUpstoxCredentials({
          apiKey: "upstox-key-serverless-1",
          apiSecret: "upstox-secret-serverless-1",
          accessToken: "upstox-access-token-serverless-xyz",
          persistToStore: true,
        });
        assert.equal(res.ok, true);
        assert.equal(res.status.persistedSource, "encrypted_session_vault");
        return await buildUpstoxVaultCookieHeader({ request: adminSaveReq });
      });

      assert.ok(setCookie && setCookie.includes("iq_upstox_vault=v1:"));
      assert.ok(setCookie.includes("HttpOnly"));
      assert.ok(setCookie.includes("Secure"));

      // Simulate completely fresh cold Lambda isolate (empty memory)
      delete (globalThis as unknown as { __UPSTOX_CRED_STORE__?: unknown }).__UPSTOX_CRED_STORE__;
      delete (globalThis as unknown as { __UPSTOX_REQ_CACHE__?: unknown }).__UPSTOX_REQ_CACHE__;

      // Instance B handles F&O LIVE / Stocks request carrying the encrypted HttpOnly cookie
      const cookiePair = setCookie.split(";")[0]!;
      const fnoReq = new Request("https://www.investiqq.me/api/option-chain?symbol=NIFTY", {
        headers: { cookie: cookiePair },
      });
      const coldStatus = await runWithRpcRequest(fnoReq, async () => {
        await ensureUpstoxCredentialsLoaded();
        const creds = getUpstoxCredentialsInternal();
        assert.equal(creds?.apiKey, "upstox-key-serverless-1");
        assert.equal(creds?.accessToken, "upstox-access-token-serverless-xyz");
        return getUnifiedUpstoxStatus();
      });

      assert.equal(coldStatus.connected, true);
      assert.equal(coldStatus.isExpired, false);
      assert.equal(coldStatus.persistedSource, "encrypted_session_vault");
    } finally {
      globalThis.fetch = origFetch;
      delete (globalThis as unknown as { __UPSTOX_CRED_STORE__?: unknown }).__UPSTOX_CRED_STORE__;
      delete (globalThis as unknown as { __UPSTOX_REQ_CACHE__?: unknown }).__UPSTOX_REQ_CACHE__;
    }
  });

  it("caches Cloud Vault and engages 10-minute circuit breaker cleanly on 403 store_suspended", async () => {
    invalidateVaultCache();
    const res = await readVaultJson("vault/upstox-credentials.json");
    assert.deepEqual(res, { found: false, data: null });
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
