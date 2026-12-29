import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildDateRangeChunks,
  buildEtfOrderBookFromQuotePayload,
  buildHoldingsSummary,
  buildMergedEtfCatalog,
  isEligibleEtfInstrument,
  mergeGrowwCandles,
  parseGrowwCashInfCsv,
  sliceCandlesForRange,
  unavailableHoldingsResult,
  type GrowwInstrumentCsvRow,
} from "../etfs.ts";
import {
  PROHIBITED_GROWW_KEYWORDS,
  ProhibitedGrowwEndpointError,
  assertAllowedGrowwEndpoint,
} from "../groww-allowlist.ts";
import {
  GROWW_VAULT_COOKIE_NAME,
  buildGrowwRestHeaders,
  buildGrowwVaultCookieHeader,
  disconnectGrowwAccount,
  ensureGrowwCredentialsLoaded,
  generateAndValidateGrowwToken,
  inspectGrowwJwtClaims,
} from "../groww-token-store.server.ts";

describe("Groww ETF Allowlist & Personal Data Exclusion", () => {
  it("allows market-data quote, historical candle, token exchange & instrument CSV endpoints", () => {
    assert.equal(
      assertAllowedGrowwEndpoint(
        "https://api.groww.in/v1/live-data/quote?exchange=NSE&segment=CASH&trading_symbol=NIFTYBEES",
      ).includes("NIFTYBEES"),
      true,
    );
    assert.equal(
      assertAllowedGrowwEndpoint(
        "https://api.groww.in/v1/historical/candles?exchange=NSE&segment=CASH",
      ).includes("historical/candles"),
      true,
    );
    assert.equal(
      assertAllowedGrowwEndpoint(
        "https://growwapi-assets.groww.in/instruments/instrument.csv",
      ).endsWith("instrument.csv"),
      true,
    );
  });

  it("blocks every personal Groww account, Demat holdings, portfolio & order endpoint", () => {
    for (const kw of PROHIBITED_GROWW_KEYWORDS) {
      const clean = kw.replace(/^\//, "");
      assert.throws(
        () => assertAllowedGrowwEndpoint(`https://api.groww.in/v1/${clean}/list`),
        ProhibitedGrowwEndpointError,
      );
    }
    const growwBase = "https://api.groww.in/v1";
    assert.throws(
      () => assertAllowedGrowwEndpoint(`${growwBase}/${"holdings"}/user`),
      ProhibitedGrowwEndpointError,
    );
  });
});

describe("Groww Instrument CSV Filtering & ISIN Merging", () => {
  it("parses CSV, filters NSE EQ ETFs + BSE ETFs, and excludes MF/interval schemes", () => {
    const csv = [
      "exchange,exchange_token,trading_symbol,groww_symbol,name,instrument_type,segment,series,isin",
      "NSE,10576,NIFTYBEES,NSE-NIFTYBEES,Nippon Nifty 50 ETF,EQ,CASH,EQ,INF204KB14I2",
      "BSE,590103,NIFTYBEES,BSE-NIFTYBEES,Nippon Nifty 50 ETF,EQ,CASH,B,INF204KB14I2",
      "BSE,590104,SENSEXBEES,BSE-SENSEXBEES,Nippon BSE Sensex ETF,EQ,CASH,B,INF204KA1UN7",
      "NSE,11111,BPF01D1R-MF,NSE-BPF01D1R-MF,Close Ended MF,EQ,CASH,MF,INF955L01IX8",
      "BSE,22222,RMFINAFDR8,BSE-RMFINAFDR8,RELIANCE YEARLY INTERVAL FUND,EQ,CASH,F,INF204K01V53",
      "NSE,2885,RELIANCE,NSE-RELIANCE,Reliance Industries,EQ,CASH,EQ,INE002A01018",
    ].join("\n");

    const parsed = parseGrowwCashInfCsv(csv);
    assert.equal(parsed.length, 5); // skips INE regular stock

    const catalog = buildMergedEtfCatalog(parsed);
    assert.equal(catalog.length, 2); // merged INF204KB14I2 (NSE/BSE) + SENSEXBEES (BSE)

    const nifty = catalog.find((e) => e.isin === "INF204KB14I2")!;
    assert.deepEqual(nifty.exchanges, ["NSE", "BSE"]);
    assert.equal(nifty.primaryExchange, "NSE");
    assert.equal(nifty.bseTradingSymbol, "NIFTYBEES");

    const sensex = catalog.find((e) => e.isin === "INF204KA1UN7")!;
    assert.deepEqual(sensex.exchanges, ["BSE"]);
    assert.equal(sensex.primaryExchange, "BSE");

    const mfRow: GrowwInstrumentCsvRow = {
      exchange: "NSE",
      segment: "CASH",
      instrument_type: "EQ",
      series: "MF",
      isin: "INF955L01IX8",
      trading_symbol: "BPF01D1R-MF",
    };
    assert.equal(isEligibleEtfInstrument(mfRow), false);
  });
});

describe("Groww Historical/Intraday Candle Chunking & Order Block Depth", () => {
  it("splits multi-decade ranges into 2-year chunks safely under Groww 1,080-day limit", () => {
    const chunks = buildDateRangeChunks("2020-01-01", "2026-12-28", 2);
    assert.equal(chunks.length, 4);
    assert.deepEqual(chunks[0], { fromDate: "2020-01-01", toDate: "2021-12-31" });
    assert.deepEqual(chunks[1], { fromDate: "2022-01-01", toDate: "2023-12-31" });
    assert.deepEqual(chunks[2], { fromDate: "2024-01-01", toDate: "2025-12-31" });
    assert.deepEqual(chunks[3], { fromDate: "2026-01-01", toDate: "2026-12-28" });
  });

  it("merges daily & intraday Groww candles cleanly and slices ranges", () => {
    const merged = mergeGrowwCandles([
      [
        [1704080000, 220, 225, 219, 224, 50000],
        ["2026-12-28 00:00:00", 288, 291, 287, 290, 90000],
      ],
    ]);
    assert.equal(merged.candles.length, 2);
    assert.equal(merged.dataAvailableFrom, "2024-01-01");
    assert.equal(merged.latestDate, "2026-12-28");

    const sliced1M = sliceCandlesForRange(merged.candles, "1M");
    assert.equal(sliced1M.bars.length, 1);

    const intraday = mergeGrowwCandles(
      [
        [
          [1735357500, 289, 289.5, 288.8, 289.2, 1200],
          [1735357800, 289.2, 290, 289.1, 289.9, 1800],
        ],
      ],
      true,
    );
    assert.equal(intraday.candles.length, 2);
  });

  it("builds Top-5 Bid/Ask Live Order Block with spread and imbalance % from Groww quote", () => {
    const ob = buildEtfOrderBookFromQuotePayload(
      {
        last_price: 289.3,
        average_price: 289.1,
        volume: 120000,
        last_trade_quantity: 250,
        total_buy_quantity: 45000,
        total_sell_quantity: 15000,
        upper_circuit_limit: 346.2,
        lower_circuit_limit: 230.8,
        depth: {
          buy: [
            { price: 289.15, quantity: 400 },
            { price: 289.25, quantity: 800 },
          ],
          sell: [
            { price: 289.45, quantity: 600 },
            { price: 289.35, quantity: 300 },
          ],
        },
      },
      { exchange: "NSE", tradingSymbol: "NIFTYBEES" },
    )!;

    assert.equal(ob.bestBid, 289.25);
    assert.equal(ob.bestAsk, 289.35);
    assert.equal(ob.spread, 0.1);
    assert.equal(ob.totalBuyQty, 45000);
    assert.equal(ob.totalSellQty, 15000);
    assert.equal(ob.imbalancePct, 50);
    assert.equal(ob.buy[0]?.price, 289.25);
    assert.equal(ob.sell[0]?.price, 289.35);

    const partial = buildHoldingsSummary(
      [
        { companyName: "Infosys", allocationPct: 5.5 },
        { companyName: "HDFC Bank", allocationPct: 12.1 },
      ],
      "2026-11-30",
      "Official Disclosure",
    );
    assert.equal(partial.holdings[0]?.companyName, "HDFC Bank");
    assert.equal(partial.farFrom100, true);
    assert.equal(unavailableHoldingsResult().status, "UNAVAILABLE");
  });
});

function makeSyntheticJwt(payload: Record<string, unknown>): string {
  const b64u = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj))
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  return `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(payload)}.sig`;
}

describe("Groww Token Store, JWT Claims, Headers & State Updates", () => {
  it("builds clean GET vs POST headers without leaking Python SDK spoofing on GET", () => {
    const getH = buildGrowwRestHeaders("tok123", false);
    assert.equal(getH.Authorization, "Bearer tok123");
    assert.equal(getH["X-API-VERSION"], "1.0");
    assert.equal(getH["Content-Type"], undefined);
    assert.equal("x-client-platform" in getH, false);

    const postH = buildGrowwRestHeaders("tok123", true);
    assert.equal(postH["Content-Type"], "application/json");
  });

  it("detects pasted auth-totp API Keys and extracts JWT role metadata safely", () => {
    const apiKeyJwt = makeSyntheticJwt({
      exp: 1800000000,
      sub: JSON.stringify({ role: "auth-totp", vendorName: "growwApi" }),
    });
    const keyClaims = inspectGrowwJwtClaims(apiKeyJwt);
    assert.equal(keyClaims.isJwt, true);
    assert.equal(keyClaims.isAuthTotpApiKey, true);
    assert.equal(keyClaims.role, "auth-totp");

    const freeTokenJwt = makeSyntheticJwt({
      exp: 1800000000,
      sub: JSON.stringify({ roles: ["order-basic", "non_trading-basic"] }),
    });
    const freeClaims = inspectGrowwJwtClaims(freeTokenJwt);
    assert.equal(freeClaims.isAuthTotpApiKey, false);
    assert.deepEqual(freeClaims.roles, ["order-basic", "non_trading-basic"]);
  });

  it("rejects auth-totp API key pasted into Access Token and avoids falling back to env after update or disconnect", async () => {
    const apiKeyJwt = makeSyntheticJwt({
      exp: 1900000000,
      sub: JSON.stringify({ role: "auth-totp" }),
    });
    const mismatchRes = await generateAndValidateGrowwToken({
      accessToken: apiKeyJwt,
      persistToStore: true,
    });
    assert.equal(mismatchRes.ok, false);
    assert.equal(mismatchRes.status.authStatus, "AUTH_ERROR");
    assert.equal(mismatchRes.message.includes("auth-totp"), true);

    const freeTokenJwt = makeSyntheticJwt({
      exp: 1900000000,
      sub: JSON.stringify({ roles: ["order-basic", "non_trading-basic"] }),
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          status: "FAILURE",
          error: { message: "Access forbidden for this request." },
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );

    try {
      const freeRes = await generateAndValidateGrowwToken({
        accessToken: freeTokenJwt,
        persistToStore: true,
      });
      assert.equal(freeRes.ok, false);
      assert.equal(freeRes.status.authStatus, "SUBSCRIPTION_REQUIRED");
      assert.equal(freeRes.status.tokenPresent, true);
      assert.deepEqual(freeRes.status.tokenRoles, ["order-basic", "non_trading-basic"]);

      const cookieHdr = await buildGrowwVaultCookieHeader({ secure: false });
      assert.equal(
        Boolean(cookieHdr && cookieHdr.startsWith(`${GROWW_VAULT_COOKIE_NAME}=v1`)),
        true,
      );

      const cookiePair = cookieHdr!.split(";")[0]!;
      const loadedFromCookie = await ensureGrowwCredentialsLoaded(
        true,
        new Request("http://localhost/api/groww/status", { headers: { Cookie: cookiePair } }),
      );
      assert.equal(loadedFromCookie.persistedSource, "encrypted_session_vault");
      assert.equal(loadedFromCookie.authStatus, "SUBSCRIPTION_REQUIRED");
      assert.equal(loadedFromCookie.tokenPresent, true);

      const disconnected = await disconnectGrowwAccount();
      assert.equal(disconnected.authStatus, "DISCONNECTED");
      assert.equal(disconnected.configured, false);

      const disconnCookie = await buildGrowwVaultCookieHeader({ secure: false });
      const disconnPair = disconnCookie!.split(";")[0]!;
      const reloadedAfterDisconnect = await ensureGrowwCredentialsLoaded(
        true,
        new Request("http://localhost/api/groww/status", { headers: { Cookie: disconnPair } }),
      );
      assert.equal(reloadedAfterDisconnect.authStatus, "DISCONNECTED");
      assert.equal(reloadedAfterDisconnect.configured, false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
