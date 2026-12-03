import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  TtlCache,
  allowMockData,
  classifyFreshness,
  clampInt,
  computeBackoffMs,
  fetchWithRetry,
  isMarketOpenAt,
  isValidExpiry,
  isValidInstrumentKey,
  isValidSymbol,
  parseSymbolList,
  pickNearestExpiry,
  redactSecrets,
  safeErrorMessage,
} from "../provider-utils.ts";
import {
  aggregateBars,
  parseCboeChainText,
  parseGrowwCandles,
  parseGrowwExpiryList,
  parseGrowwOptionChain,
  parseOccSymbol,
} from "../provider-parsers.ts";

describe("TtlCache", () => {
  test("honours TTL and exposes stale values", () => {
    const c = new TtlCache<number>(5);
    c.set("a", 1, 1000);
    assert.equal(c.get("a", 500, 1400), 1);
    assert.equal(c.get("a", 500, 1600), undefined);
    assert.deepEqual(c.getStale("a", Infinity, 1600), { value: 1, ageMs: 600 });
    assert.equal(c.getStale("a", 100, 1600), undefined);
  });

  test("evicts the oldest entry when full", () => {
    const c = new TtlCache<number>(2);
    c.set("a", 1, 1);
    c.set("b", 2, 2);
    c.set("c", 3, 3);
    assert.equal(c.size, 2);
    assert.equal(c.getStale("a"), undefined);
    assert.equal(c.getStale("c")?.value, 3);
  });
});

describe("input validators", () => {
  test("symbols", () => {
    for (const ok of ["RELIANCE.NS", "NIFTY", "NIFTY 50", "M&M", "ES=F", "BAJAJ-AUTO"]) {
      assert.ok(isValidSymbol(ok), ok);
    }
    for (const bad of ["", "a/b", "x?y=1", "../etc", "<script>", "A".repeat(33), 5]) {
      assert.ok(!isValidSymbol(bad), String(bad));
    }
  });

  test("expiry must be a real YYYY-MM-DD date", () => {
    assert.ok(isValidExpiry("2026-10-29"));
    assert.ok(!isValidExpiry("2026-02-30"));
    assert.ok(!isValidExpiry("29-10-2026"));
    assert.ok(!isValidExpiry("2026-10-29T00:00"));
  });

  test("instrument keys", () => {
    assert.ok(isValidInstrumentKey("NSE_INDEX|Nifty 50"));
    assert.ok(isValidInstrumentKey("BSE_INDEX|SENSEX"));
    assert.ok(!isValidInstrumentKey("nse|x"));
    assert.ok(!isValidInstrumentKey("NSE_INDEX|a&b=c/../"));
  });

  test("clampInt, parseSymbolList and pickNearestExpiry", () => {
    assert.equal(clampInt("500", 1, 100, 5), 100);
    assert.equal(clampInt("abc", 1, 100, 5), 5);
    assert.deepEqual(parseSymbolList("A, B,A,bad/sym,C", 3), ["A", "B", "C"]);
    assert.equal(
      pickNearestExpiry(["2026-11-05", "2026-10-29", "2026-10-01"], "2026-10-27"),
      "2026-10-29",
    );
    assert.equal(pickNearestExpiry(["2026-10-01"], "2026-10-27"), "2026-10-01");
  });
});

describe("secrets never leak", () => {
  test("redactSecrets strips bearer tokens, explicit secrets and JWTs", () => {
    const out = redactSecrets(
      "failed Authorization: Bearer abc.def.ghi token=supersecret123 SECRETVALUE",
      ["SECRETVALUE"],
    );
    assert.ok(!out.includes("abc.def.ghi"));
    assert.ok(!out.includes("supersecret123"));
    assert.ok(!out.includes("SECRETVALUE"));
  });

  test("safeErrorMessage falls back and truncates", () => {
    assert.equal(safeErrorMessage(undefined, "nope"), "nope");
    assert.ok(safeErrorMessage(new Error("x".repeat(1000))).length <= 300);
  });
});

describe("fetchWithRetry", () => {
  const noSleep = async () => {};

  test("retries 5xx for GET then succeeds", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return calls < 3 ? new Response("err", { status: 503 }) : new Response("ok", { status: 200 });
    }) as typeof fetch;
    const res = await fetchWithRetry(
      "https://example.com/x?token=abc",
      {},
      { fetchImpl, sleep: noSleep, retries: 2 },
    );
    assert.equal(res.status, 200);
    assert.equal(calls, 3);
  });

  test("does not retry non-idempotent POST", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response("err", { status: 500 });
    }) as typeof fetch;
    const res = await fetchWithRetry(
      "https://example.com",
      { method: "POST" },
      { fetchImpl, sleep: noSleep },
    );
    assert.equal(res.status, 500);
    assert.equal(calls, 1);
  });

  test("final network failure throws a sanitized error without the URL", async () => {
    const fetchImpl = (async () => {
      throw new Error("connect ECONNREFUSED https://example.com/secret?token=abc");
    }) as typeof fetch;
    await assert.rejects(
      fetchWithRetry(
        "https://example.com/secret?token=abc",
        {},
        { fetchImpl, sleep: noSleep, retries: 1 },
      ),
      (e: Error) =>
        !e.message.includes("token=abc") &&
        !e.message.includes("secret") &&
        e.message.includes("example.com"),
    );
  });

  test("backoff grows and honours Retry-After (capped)", () => {
    assert.equal(computeBackoffMs(0, 250), 250);
    assert.equal(computeBackoffMs(2, 250), 1000);
    assert.equal(computeBackoffMs(0, 250, "2"), 2000);
    assert.equal(computeBackoffMs(0, 250, "999"), 3000);
  });
});

describe("market hours and freshness", () => {
  test("NSE session in IST", () => {
    // Tue 2026-10-27 04:00Z = 09:30 IST (open); 11:00Z = 16:30 IST (closed); Sat closed.
    assert.ok(isMarketOpenAt(new Date("2026-10-27T04:00:00Z"), false));
    assert.ok(!isMarketOpenAt(new Date("2026-10-27T11:00:00Z"), false));
    assert.ok(!isMarketOpenAt(new Date("2026-10-31T06:00:00Z"), false));
    // Mon 00:00Z is 05:30 IST Monday -> closed; Sun 20:00Z is Mon 01:30 IST -> closed.
    assert.ok(!isMarketOpenAt(new Date("2026-10-26T00:00:00Z"), false));
  });

  test("global futures weekend gap", () => {
    assert.ok(!isMarketOpenAt(new Date("2026-10-31T12:00:00Z"), true));
    assert.ok(!isMarketOpenAt(new Date("2026-10-30T22:00:00Z"), true));
    assert.ok(isMarketOpenAt(new Date("2026-10-28T12:00:00Z"), true));
    assert.ok(isMarketOpenAt(new Date("2026-11-01T23:00:00Z"), true));
  });

  test("classifyFreshness", () => {
    const now = 1_000_000_000_000;
    assert.equal(classifyFreshness({ asOfMs: now - 10_000, nowMs: now, marketOpen: true }), "LIVE");
    assert.equal(
      classifyFreshness({ asOfMs: now - 10_000, nowMs: now, marketOpen: true, feed: "delayed" }),
      "DELAYED",
    );
    assert.equal(
      classifyFreshness({ asOfMs: now - 5 * 60_000, nowMs: now, marketOpen: true }),
      "DELAYED",
    );
    assert.equal(
      classifyFreshness({ asOfMs: now - 60 * 60_000, nowMs: now, marketOpen: true }),
      "STALE",
    );
    assert.equal(classifyFreshness({ asOfMs: undefined, nowMs: now, marketOpen: true }), "STALE");
    assert.equal(
      classifyFreshness({ asOfMs: now - 60 * 60_000, nowMs: now, marketOpen: false }),
      "MARKET_CLOSED",
    );
  });

  test("mock data is only allowed for the exact string 'true'", () => {
    assert.equal(allowMockData({ ALLOW_MOCK_DATA: "true" }), true);
    assert.equal(allowMockData({ ALLOW_MOCK_DATA: "1" }), false);
    assert.equal(allowMockData({ ALLOW_MOCK_DATA: "TRUE" }), false);
    assert.equal(allowMockData({}), false);
  });
});

describe("OHLCV aggregation", () => {
  const bars = [
    { time: 1, open: 1, high: 2, low: 0, close: 1.5, volume: 10 },
    { time: 2, open: 3, high: 4, low: 2, close: 3.5, volume: 0 },
    { time: 3, open: 4, high: 5, low: 3, close: 4.5, volume: 40 },
  ];

  test("aggregateBars folds OHLCV correctly", () => {
    const [agg] = aggregateBars(bars, 3);
    assert.deepEqual(agg, { time: 1, open: 1, high: 5, low: 0, close: 4.5, volume: 50 });
  });
});

describe("Groww Market Data parsing", () => {
  test("candles accept seconds or milliseconds arrays", () => {
    const out = parseGrowwCandles({
      status: "SUCCESS",
      payload: {
        candles: [
          [1_700_000_000, 100, 105, 99, 104, 1500],
          [1_700_000_060_000, 104, 108, 103, 107.5, 2200],
        ],
      },
    });
    assert.equal(out.length, 2);
    assert.equal(out[0].t, 1_700_000_000_000);
    assert.equal(out[1].t, 1_700_000_060_000);
    assert.equal(out[1].price, 107.5);
    assert.equal(parseGrowwCandles({ candles: "nope" }).length, 0);
  });

  test("option chain parses strikes keyed object and rejects empty input", () => {
    const parsed = parseGrowwOptionChain({
      status: "SUCCESS",
      payload: {
        underlying_ltp: 24642.8,
        expiry_date: "2026-12-10",
        strikes: {
          "24700": {
            CE: {
              ltp: 100,
              open_interest: 1000,
              prev_oi: 800,
              greeks: { delta: 0.4, gamma: 0.001, theta: -10, vega: 12, rho: 1.8, iv: 11.2 },
            },
            PE: { ltp: 120, open_interest: 2000, prev_oi: 2500 },
          },
          "24650": { CE: { ltp: 130 }, PE: { ltp: 90 } },
        },
      },
    });
    assert.ok(parsed);
    assert.equal(parsed.spot, 24642.8);
    assert.deepEqual(
      parsed.rows.map((r) => r.strike),
      [24650, 24700],
    );
    assert.equal(parsed.rows[1].ce.delta, 0.4);
    assert.equal(parsed.rows[1].ce.rho, 1.8);
    assert.equal(parsed.rows[1].ce.prevOi, 800);
    assert.equal(parseGrowwOptionChain({ payload: { strikes: {} } }), null);
    assert.equal(parseGrowwOptionChain(null), null);
  });

  test("expiry list keeps valid dates only, sorted", () => {
    assert.deepEqual(
      parseGrowwExpiryList({ payload: { expiries: ["2026-12-10", "bad", "2026-12-03", 5] } }),
      ["2026-12-03", "2026-12-10"],
    );
  });
});

describe("global (CBOE) chain parsing", () => {
  test("OCC symbols", () => {
    assert.deepEqual(parseOccSymbol("SPXW261028C07125000"), {
      expiry: "2026-10-28",
      type: "CE",
      strike: 7125,
    });
    assert.deepEqual(parseOccSymbol("SPX261120P00400000"), {
      expiry: "2026-11-20",
      type: "PE",
      strike: 400,
    });
    assert.equal(parseOccSymbol("garbage"), null);
  });

  test("text parser extracts one expiry inside the strike window", () => {
    const text = JSON.stringify({
      timestamp: "2026-10-27 10:24:13",
      data: {
        current_price: 7000,
        options: [
          {
            option: "SPXW261028C07000000",
            bid: 10,
            ask: 11,
            iv: 0.2,
            open_interest: 5,
            volume: 1,
            delta: 0.5,
            gamma: 0.01,
            theta: -1,
            vega: 2,
            last_trade_price: 10.5,
          },
          {
            option: "SPXW261028P07000000",
            bid: 9,
            ask: 10,
            iv: 0.21,
            open_interest: 7,
            volume: 2,
            delta: -0.5,
          },
          { option: "SPXW261028C09000000", bid: 1, ask: 2 },
          { option: "SPXW261030C07000000", bid: 12, ask: 13 },
        ],
      },
    });
    const out = parseCboeChainText(text, (all) => all[0]);
    assert.ok(out);
    assert.deepEqual(out.expiries, ["2026-10-28", "2026-10-30"]);
    assert.equal(out.expiry, "2026-10-28");
    assert.equal(out.spot, 7000);
    assert.equal(out.options.length, 2); // far-OTM strike and other expiry are excluded
    assert.equal(out.options.find((o) => o.type === "CE")?.leg.iv, 20); // fraction -> percent
    assert.equal(
      parseCboeChainText("{}", (a) => a[0]),
      null,
    );
  });
});
