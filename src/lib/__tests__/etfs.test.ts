import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildDateRangeChunks,
  buildHoldingsSummary,
  buildMergedEtfCatalog,
  isEligibleEtfInstrument,
  mergeDailyOhlcvCandles,
  sliceCandlesForRange,
  unavailableHoldingsResult,
  type UpstoxInstrumentRow,
} from "../etfs.ts";

describe("Upstox ETF Catalog & ISIN Merging", () => {
  it("filters NSE EQ ETFs and BSE ETFs while excluding BSE interval/close-ended MFs", () => {
    const nseNifty: UpstoxInstrumentRow = {
      segment: "NSE_EQ",
      instrument_type: "EQ",
      isin: "INF204KB14I2",
      trading_symbol: "NIFTYBEES",
      name: "NIP IND ETF NIFTY BEES",
      short_name: "Nippon Nifty 50 ETF",
      instrument_key: "NSE_EQ|INF204KB14I2",
    };
    const nseReit: UpstoxInstrumentRow = {
      segment: "NSE_EQ",
      instrument_type: "EQ",
      isin: "INF999A01011",
      trading_symbol: "SOMEREIT",
      name: "Sample REIT Trust",
      instrument_key: "NSE_EQ|INF999A01011",
    };
    const regularStock: UpstoxInstrumentRow = {
      segment: "NSE_EQ",
      instrument_type: "EQ",
      isin: "INE002A01018",
      trading_symbol: "RELIANCE",
      name: "Reliance Industries",
      instrument_key: "NSE_EQ|INE002A01018",
    };
    const bseInterval: UpstoxInstrumentRow = {
      segment: "BSE_EQ",
      instrument_type: "F",
      isin: "INF204K01V53",
      trading_symbol: "RMFINAFDR8",
      name: "RELIANCE YEARLY INTERVAL FUND",
      instrument_key: "BSE_EQ|INF204K01V53",
    };

    assert.equal(isEligibleEtfInstrument(nseNifty), true);
    assert.equal(isEligibleEtfInstrument(nseReit), false);
    assert.equal(isEligibleEtfInstrument(regularStock), false);
    assert.equal(isEligibleEtfInstrument(bseInterval), false);
  });

  it("merges NSE and BSE listings of the same ETF by ISIN and keeps BSE-only ETFs", () => {
    const nseRows: UpstoxInstrumentRow[] = [
      {
        segment: "NSE_EQ",
        instrument_type: "EQ",
        isin: "INF204KB14I2",
        trading_symbol: "NIFTYBEES",
        name: "NIP IND ETF NIFTY BEES",
        short_name: "Nippon Nifty 50 ETF",
        instrument_key: "NSE_EQ|INF204KB14I2",
      },
      {
        segment: "NSE_EQ",
        instrument_type: "EQ",
        isin: "INF204KB17I5",
        trading_symbol: "GOLDBEES",
        name: "NIP IND ETF GOLD BEES",
        instrument_key: "NSE_EQ|INF204KB17I5",
      },
    ];
    const bseRows: UpstoxInstrumentRow[] = [
      {
        segment: "BSE_EQ",
        instrument_type: "B",
        isin: "INF204KB14I2",
        trading_symbol: "NIFTYBEES",
        name: "NIPPON INDIA ETF NIFTY BEES",
        instrument_key: "BSE_EQ|INF204KB14I2",
      },
      {
        segment: "BSE_EQ",
        instrument_type: "B",
        isin: "INF204KA1UN7",
        trading_symbol: "SENSEXBEES",
        name: "NIPPON INDIA ETF SENSEX",
        short_name: "Nippon BSE Sensex ETF",
        instrument_key: "BSE_EQ|INF204KA1UN7",
      },
      {
        segment: "BSE_EQ",
        instrument_type: "F",
        isin: "INF204K01V53",
        trading_symbol: "RMFINAFDR8",
        name: "RELIANCE YEARLY INTERVAL FUND",
        instrument_key: "BSE_EQ|INF204K01V53",
      },
    ];

    const catalog = buildMergedEtfCatalog(nseRows, bseRows);
    assert.equal(catalog.length, 3);

    const nifty = catalog.find((e) => e.isin === "INF204KB14I2")!;
    assert.deepEqual(nifty.exchanges, ["NSE", "BSE"]);
    assert.equal(nifty.nseInstrumentKey, "NSE_EQ|INF204KB14I2");
    assert.equal(nifty.bseInstrumentKey, "BSE_EQ|INF204KB14I2");

    const gold = catalog.find((e) => e.isin === "INF204KB17I5")!;
    assert.deepEqual(gold.exchanges, ["NSE"]);

    const sensex = catalog.find((e) => e.isin === "INF204KA1UN7")!;
    assert.deepEqual(sensex.exchanges, ["BSE"]);
    assert.equal(sensex.primaryInstrumentKey, "BSE_EQ|INF204KA1UN7");
  });
});

describe("Upstox Historical OHLCV Chunking, Merging & Range Slicing", () => {
  it("splits multi-decade date ranges into capped non-overlapping chunks", () => {
    const chunks10Y = buildDateRangeChunks("2000-01-01", "2026-12-28", 10);
    assert.equal(chunks10Y.length, 3);
    assert.deepEqual(chunks10Y[0], { fromDate: "2000-01-01", toDate: "2009-12-31" });
    assert.deepEqual(chunks10Y[1], { fromDate: "2010-01-01", toDate: "2019-12-31" });
    assert.deepEqual(chunks10Y[2], { fromDate: "2020-01-01", toDate: "2026-12-28" });
  });

  it("merges OHLCV chunks, deduplicates by date, and tracks true dataAvailableFrom", () => {
    const chunkA = [
      ["2018-06-05T00:00:00+05:30", 100, 102, 99, 101.5, 50000],
      ["2018-06-04T00:00:00+05:30", 98, 101, 97, 100, 42000],
    ];
    const chunkB = [
      ["2026-12-28T00:00:00+05:30", 260, 263, 259, 262.2, 120000],
      ["2018-06-05T00:00:00+05:30", 100, 102, 99, 101.5, 50000], // duplicate across chunk boundary
    ];

    const merged = mergeDailyOhlcvCandles([chunkA, chunkB]);
    assert.equal(merged.candles.length, 3);
    assert.equal(merged.dataAvailableFrom, "2018-06-04");
    assert.equal(merged.latestDate, "2026-12-28");

    const sliced5y = sliceCandlesForRange(merged.candles, "5Y");
    assert.equal(sliced5y.rangeClippedByHistory, false);
    assert.equal(sliced5y.bars.length, 1);

    // Recent listing (e.g. 2024) trying 5Y range marks rangeClippedByHistory
    const recentMerged = mergeDailyOhlcvCandles([
      [["2024-03-01T00:00:00+05:30", 50, 52, 49, 51, 1000]],
      [["2026-12-28T00:00:00+05:30", 60, 62, 59, 61, 2000]],
    ]);
    const recent5y = sliceCandlesForRange(recentMerged.candles, "5Y");
    assert.equal(recent5y.rangeClippedByHistory, true);
    assert.equal(recent5y.dataAvailableFrom, "2024-03-01");
  });
});

describe("ETF Constituent Holdings Summary & Disclosure Rules", () => {
  it("sorts holdings descending, totals allocation %, and flags totals far from 100%", () => {
    const partial = buildHoldingsSummary(
      [
        { companyName: "Infosys", allocationPct: 5.5 },
        { companyName: "HDFC Bank", allocationPct: 12.1 },
      ],
      "2026-11-30",
      "Official AMC Disclosure",
    );
    assert.equal(partial.status, "AVAILABLE");
    assert.equal(partial.holdings[0]?.companyName, "HDFC Bank");
    assert.equal(partial.totalPct, 17.6);
    assert.equal(partial.farFrom100, true);
    assert.match(partial.note, /17\.60%/);

    const unavail = unavailableHoldingsResult();
    assert.equal(unavail.status, "UNAVAILABLE");
    assert.deepEqual(unavail.holdings, []);
    assert.match(unavail.note, /Holdings not available/);
  });
});
