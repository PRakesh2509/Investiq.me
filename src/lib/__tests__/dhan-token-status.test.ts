import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { decryptCredential, encryptCredential } from "../dhan-credentials-db.server.ts";
import {
  clearDhanAuthFailure,
  extractDhanJwtClaims,
  getDhanCredentials,
  markDhanAuthFailure,
  resolveDhanClientId,
  setDhanRuntimeCredentials,
  testDhanConnection,
} from "../dhan.server.ts";
import { getDhanTokenStatus } from "../dhan-instrument-master.server.ts";

function makeJwt(payload: Record<string, unknown>): string {
  const b64u = (obj: unknown) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
  return `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(payload)}.sig`;
}

describe("Dhan Credentials Persistence & Status State Machine", () => {
  afterEach(() => {
    clearDhanAuthFailure();
    setDhanRuntimeCredentials(null);
    // Reset disconnect flag cleanly for subsequent test suites
    delete (globalThis as unknown as { __DHAN_DISCONNECTED__?: boolean }).__DHAN_DISCONNECTED__;
    delete (globalThis as unknown as { __DHAN_CREDENTIALS__?: unknown }).__DHAN_CREDENTIALS__;
  });

  it("encrypts and decrypts Dhan tokens with AES-GCM and rejects tampered ciphertext", async () => {
    const secret = "test-admin-secret-32-chars-minimum-ok";
    const token = "eyJ.secret.dhan.jwt.value";
    const enc = await encryptCredential(token, secret);
    assert.ok(enc.startsWith("v1:"));
    assert.equal(enc.includes(token), false);

    const dec = await decryptCredential(enc, secret);
    assert.equal(dec, token);

    const wrongSecret = await decryptCredential(enc, "wrong-secret");
    assert.equal(wrongSecret, null);

    const tampered = `${enc.slice(0, -4)}AAAA`;
    assert.equal(await decryptCredential(tampered, secret), null);
  });

  it("distinguishes NOT_CONNECTED, CONNECTED, AUTH_REJECTED, and TOKEN_EXPIRED", () => {
    // 1. Explicitly disconnected / not connected must NEVER report isExpired: true
    setDhanRuntimeCredentials(null);
    assert.equal(getDhanCredentials(), null);
    const notConn = getDhanTokenStatus();
    assert.equal(notConn.configured, false);
    assert.equal(notConn.isExpired, false);
    assert.equal(notConn.statusCode, "NOT_CONNECTED");

    // 2. Valid future JWT -> CONNECTED
    const futureExp = Math.floor(Date.now() / 1000) + 12 * 3600;
    const validJwt = makeJwt({
      dhanClientId: "1234567890",
      exp: futureExp,
      iat: futureExp - 86400,
    });
    assert.equal(extractDhanJwtClaims(validJwt)?.dhanClientId, "1234567890");

    setDhanRuntimeCredentials({ clientId: "1234567890", accessToken: validJwt });
    const okStatus = getDhanTokenStatus();
    assert.equal(okStatus.configured, true);
    assert.equal(okStatus.isExpired, false);
    assert.equal(okStatus.statusCode, "CONNECTED");
    assert.ok(okStatus.hoursRemaining > 10);

    // 3a. Valid future JWT rejected due to Free Plan -> DATA_PLAN_REQUIRED (isExpired must stay false)
    markDhanAuthFailure("This API requires a Data APIs Plan. Current plan: Free Plan");
    const planStatus = getDhanTokenStatus();
    assert.equal(planStatus.configured, true);
    assert.equal(planStatus.isExpired, false);
    assert.equal(planStatus.statusCode, "DATA_PLAN_REQUIRED");
    assert.match(planStatus.authError ?? "", /Free Plan/i);

    // 3b. Valid future JWT rejected by other Data API auth error -> AUTH_REJECTED
    markDhanAuthFailure("Client ID mismatch on market feed");
    const rejStatus = getDhanTokenStatus();
    assert.equal(rejStatus.configured, true);
    assert.equal(rejStatus.isExpired, false);
    assert.equal(rejStatus.statusCode, "AUTH_REJECTED");
    assert.equal(rejStatus.authError, "Client ID mismatch on market feed");

    // 4. Expired JWT -> TOKEN_EXPIRED
    clearDhanAuthFailure();
    const pastExp = Math.floor(Date.now() / 1000) - 3600;
    const expiredJwt = makeJwt({ dhanClientId: "1234567890", exp: pastExp });
    setDhanRuntimeCredentials({ clientId: "1234567890", accessToken: expiredJwt });
    const expStatus = getDhanTokenStatus();
    assert.equal(expStatus.configured, true);
    assert.equal(expStatus.isExpired, true);
    assert.equal(expStatus.statusCode, "TOKEN_EXPIRED");
    assert.equal(expStatus.hoursRemaining, 0);
  });

  it("ignores masked Client IDs (111****693) and extracts real client ID from JWT", () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const jwt = makeJwt({ dhanClientId: "9988776655", exp });
    assert.equal(resolveDhanClientId("111****693", jwt), "9988776655");
    assert.equal(resolveDhanClientId("1114340693", jwt), "9988776655");
    assert.equal(resolveDhanClientId("2233445566", jwt), "2233445566");
  });

  it("allows saving a valid Free Plan token when /v2/fundlimit succeeds and marketfeed requires Data APIs Plan", async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const jwt = makeJwt({ dhanClientId: "9988776655", exp });
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/v2/fundlimit")) {
        return new Response(JSON.stringify({ availabelBalance: 10000 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          errorCode: "DH-901",
          errorMessage: "This API requires a Data APIs Plan. Current plan: Free Plan",
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      const res = await testDhanConnection({ clientId: "111****693", accessToken: jwt });
      assert.equal(res.ok, true);
      assert.equal(res.tradingOk, true);
      assert.equal(res.dataApiOk, false);
      assert.equal(res.planRestricted, true);
      assert.equal(res.statusCode, "DATA_PLAN_REQUIRED");
      assert.equal(res.effectiveClientId, "9988776655");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("treats live marketfeed success as CONNECTED even if /v2/fundlimit returns 401/403 (data-scoped token)", async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const jwt = makeJwt({ clientId: "5544332211", exp });
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/v2/fundlimit")) {
        return new Response(JSON.stringify({ errorMessage: "Scope denied" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          status: "success",
          data: { NSE_EQ: { "2885": { last_price: 1325.5 } } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      const res = await testDhanConnection({ clientId: "", accessToken: jwt });
      assert.equal(res.ok, true);
      assert.equal(res.dataApiOk, true);
      assert.equal(res.statusCode, "CONNECTED");
      assert.equal(res.effectiveClientId, "5544332211");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
