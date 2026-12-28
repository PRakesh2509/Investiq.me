/**
 * InvestIQ ETF Domain & Calculation Engine (`etfs.ts`)
 *
 * Pure, deterministic helpers for:
 * 1. Filtering NSE & BSE ETF instruments from Upstox's official instrument master (`NSE.json.gz`, `BSE.json.gz`)
 * 2. Merging dual-listed NSE + BSE ETFs into a single row keyed by ISIN
 * 3. Chunking daily historical OHLCV requests (`2000-01-01` -> today) cleanly within Upstox caps
 * 4. Merging OHLCV chunks, computing exact `dataAvailableFrom`, and slicing `1M`, `6M`, `1Y`, `5Y`, `Max`
 * 5. Sorting & validating constituent holdings disclosures without ever fabricating/estimating weights
 */

export type EtfExchange = "NSE" | "BSE";

export interface UpstoxInstrumentRow {
  instrument_key?: string;
  exchange?: string;
  segment?: string;
  instrument_type?: string;
  trading_symbol?: string;
  name?: string;
  short_name?: string;
  isin?: string;
  lot_size?: number;
  security_type?: string;
}

export interface EtfListing {
  isin: string;
  name: string;
  symbol: string;
  altSymbol: string | null;
  exchanges: EtfExchange[];
  exchangeDisplay: string;
  nseInstrumentKey: string | null;
  bseInstrumentKey: string | null;
  primaryInstrumentKey: string;
  lastPrice: number | null;
  prevClose: number | null;
  dayChange: number | null;
  dayChangePct: number | null;
  dataAvailableFrom: string | null;
}

export interface EtfDailyCandle {
  date: string; // YYYY-MM-DD (IST)
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type EtfRangeKey = "1M" | "6M" | "1Y" | "5Y" | "Max";

export interface EtfHoldingRow {
  companyName: string;
  allocationPct: number;
  symbol?: string | null;
  sector?: string | null;
}

export interface EtfHoldingsResult {
  status: "AVAILABLE" | "UNAVAILABLE";
  asOf: string | null;
  source: string;
  holdings: EtfHoldingRow[];
  totalPct: number | null;
  farFrom100: boolean;
  note: string;
}

export interface EtfListSnapshot {
  ok: boolean;
  status: "OK" | "UPSTOX_UNAVAILABLE";
  error?: string;
  source: string;
  istDateStr: string;
  fetchedAtIso: string;
  totalCount: number;
  etfs: EtfListing[];
}

export interface EtfDetailSnapshot {
  ok: boolean;
  status: "OK" | "UPSTOX_UNAVAILABLE" | "NOT_FOUND";
  error?: string;
  source: string;
  istDateStr: string;
  cachedForDay: boolean;
  etf: EtfListing | null;
  dataAvailableFrom: string | null;
  latestDate: string | null;
  history: EtfDailyCandle[];
  holdings: EtfHoldingsResult;
}

const EXCLUDE_NON_ETF_NAME_RE = /\b(REIT|INVIT|INTERVAL|FIXED\s+MATURITY|FMP|CLOSE[\s-]*END)\b/i;
const BSE_ETF_NAME_RE = /\bETF\b|BEES|IETF|SENSEX|BSE\s*100/i;

function cleanDisplayName(row: UpstoxInstrumentRow): string {
  const shortName = String(row.short_name ?? "").trim();
  const fullName = String(row.name ?? "").trim();
  const sym = String(row.trading_symbol ?? "").trim();
  if (shortName) return shortName;
  if (fullName) return fullName;
  return sym;
}

/**
 * Identifies listed Indian ETFs from Upstox instrument master records.
 * On NSE, every listed ETF has `segment === "NSE_EQ"`, `instrument_type === "EQ"`, and an `INF*` ISIN.
 * On BSE, includes every BSE cross-listing sharing an NSE ETF ISIN plus BSE-exclusive ETFs (`B`/`E`/`A`),
 * while excluding close-ended / interval mutual fund units (`instrument_type === "F"` / interval schemes).
 */
export function isEligibleEtfInstrument(
  row: UpstoxInstrumentRow,
  knownNseEtfIsins?: ReadonlySet<string>,
): boolean {
  const isin = String(row.isin ?? "")
    .trim()
    .toUpperCase();
  if (!isin.startsWith("INF") || isin.length < 10) return false;

  const seg = String(row.segment ?? "")
    .trim()
    .toUpperCase();
  const instType = String(row.instrument_type ?? "")
    .trim()
    .toUpperCase();
  const instKey = String(row.instrument_key ?? "").trim();
  const sym = String(row.trading_symbol ?? "").trim();
  const text = `${sym} ${row.name ?? ""} ${row.short_name ?? ""}`;

  if (!instKey || !sym) return false;
  if (EXCLUDE_NON_ETF_NAME_RE.test(text)) return false;

  if (seg === "NSE_EQ") {
    return instType === "EQ";
  }

  if (seg === "BSE_EQ") {
    if (knownNseEtfIsins?.has(isin)) return true;
    if (instType === "F") return false;
    return instType === "E" || BSE_ETF_NAME_RE.test(text);
  }

  return false;
}

/**
 * Merges eligible NSE and BSE ETF instruments by ISIN into one row per unique ETF.
 * Preserves deterministic ordering and attaches both NSE and BSE instrument keys when dual-listed.
 */
export function buildMergedEtfCatalog(
  nseRows: UpstoxInstrumentRow[],
  bseRows: UpstoxInstrumentRow[],
): EtfListing[] {
  const merged = new Map<string, EtfListing>();

  // Pass 1: NSE primary listings
  for (const row of nseRows) {
    if (!isEligibleEtfInstrument(row)) continue;
    const isin = String(row.isin).trim().toUpperCase();
    const sym = String(row.trading_symbol).trim().toUpperCase();
    const key = String(row.instrument_key).trim();
    const name = cleanDisplayName(row);

    const existing = merged.get(isin);
    if (!existing) {
      merged.set(isin, {
        isin,
        name,
        symbol: sym,
        altSymbol: null,
        exchanges: ["NSE"],
        exchangeDisplay: "NSE",
        nseInstrumentKey: key,
        bseInstrumentKey: null,
        primaryInstrumentKey: key,
        lastPrice: null,
        prevClose: null,
        dayChange: null,
        dayChangePct: null,
        dataAvailableFrom: null,
      });
    }
  }

  const nseIsins = new Set(merged.keys());

  // Pass 2: BSE listings (merge into matching ISIN or add BSE-exclusive ETFs)
  for (const row of bseRows) {
    if (!isEligibleEtfInstrument(row, nseIsins)) continue;
    const isin = String(row.isin).trim().toUpperCase();
    const sym = String(row.trading_symbol).trim().toUpperCase();
    const key = String(row.instrument_key).trim();
    const name = cleanDisplayName(row);

    const existing = merged.get(isin);
    if (existing) {
      if (!existing.exchanges.includes("BSE")) {
        existing.exchanges = [...existing.exchanges, "BSE"];
        existing.exchangeDisplay = existing.exchanges.join(" / ");
      }
      if (!existing.bseInstrumentKey) {
        existing.bseInstrumentKey = key;
      }
      if (sym !== existing.symbol && !existing.altSymbol) {
        existing.altSymbol = sym;
      }
      // Prefer richer display name if NSE only had an abbreviated uppercase name
      const shortBse = String(row.short_name ?? "").trim();
      if (
        shortBse &&
        existing.name === existing.name.toUpperCase() &&
        shortBse !== shortBse.toUpperCase()
      ) {
        existing.name = shortBse;
      }
    } else {
      merged.set(isin, {
        isin,
        name,
        symbol: sym,
        altSymbol: null,
        exchanges: ["BSE"],
        exchangeDisplay: "BSE",
        nseInstrumentKey: null,
        bseInstrumentKey: key,
        primaryInstrumentKey: key,
        lastPrice: null,
        prevClose: null,
        dayChange: null,
        dayChangePct: null,
        dataAvailableFrom: null,
      });
    }
  }

  return [...merged.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export interface DateRangeChunk {
  fromDate: string; // YYYY-MM-DD inclusive
  toDate: string; // YYYY-MM-DD inclusive
}

function addDaysIso(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Splits `[earliestDate, todayIst]` into inclusive non-overlapping date chunks capped at `maxYears` per request
 * (Upstox V3 daily historical candles accept up to 10 years per request; V2 daily caps at 1 year).
 */
export function buildDateRangeChunks(
  earliestDate: string,
  todayIst: string,
  maxYears = 10,
): DateRangeChunk[] {
  if (!earliestDate || !todayIst || earliestDate > todayIst) return [];
  const stepYears = Math.max(1, Math.min(10, Math.floor(maxYears)));
  const chunks: DateRangeChunk[] = [];
  let cursor = earliestDate;

  while (cursor <= todayIst) {
    const startYear = Number(cursor.slice(0, 4));
    const endYear = startYear + stepYears;
    const tentativeEnd = `${endYear}${cursor.slice(4)}`;
    // Inclusive range bounded by day before next period or todayIst
    const capped = addDaysIso(tentativeEnd, -1);
    const chunkTo = capped < todayIst ? capped : todayIst;
    chunks.push({
      fromDate: cursor,
      toDate: chunkTo < cursor ? cursor : chunkTo,
    });
    if (chunkTo >= todayIst) break;
    cursor = addDaysIso(chunkTo, 1);
  }
  return chunks;
}

/**
 * Parses Upstox V3/V2 historical daily candle arrays (`[isoTimestamp, open, high, low, close, volume]`),
 * merges chunks, deduplicates by IST date (`YYYY-MM-DD`), and sorts oldest -> newest.
 */
export function mergeDailyOhlcvCandles(candleArrays: Array<readonly unknown[][]>): {
  candles: EtfDailyCandle[];
  dataAvailableFrom: string | null;
  latestDate: string | null;
} {
  const byDate = new Map<string, EtfDailyCandle>();

  for (const rawList of candleArrays) {
    if (!Array.isArray(rawList)) continue;
    for (const row of rawList) {
      if (!Array.isArray(row) || row.length < 5) continue;
      const rawDate = String(row[0] ?? "");
      const dateStr = rawDate.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;

      const ms = Date.parse(rawDate);
      const open = Number(row[1]);
      const high = Number(row[2]);
      const low = Number(row[3]);
      const close = Number(row[4]);
      const volume = Number(row[5] ?? 0);

      if (!Number.isFinite(ms) || !Number.isFinite(close) || close <= 0) continue;

      byDate.set(dateStr, {
        date: dateStr,
        time: Math.floor(ms / 1000),
        open: Number.isFinite(open) && open > 0 ? open : close,
        high: Number.isFinite(high) && high > 0 ? high : close,
        low: Number.isFinite(low) && low > 0 ? low : close,
        close,
        volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
      });
    }
  }

  const candles = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  return {
    candles,
    dataAvailableFrom: candles[0]?.date ?? null,
    latestDate: candles[candles.length - 1]?.date ?? null,
  };
}

const RANGE_DAYS: Record<Exclude<EtfRangeKey, "Max">, number> = {
  "1M": 31,
  "6M": 183,
  "1Y": 366,
  "5Y": 5 * 365 + 2,
};

/**
 * Slices daily candles for a range button (`1M`, `6M`, `1Y`, `5Y`, `Max`).
 * Never invents or extrapolates data prior to `dataAvailableFrom`.
 */
export function sliceCandlesForRange(
  candles: EtfDailyCandle[],
  range: EtfRangeKey,
): {
  bars: EtfDailyCandle[];
  dataAvailableFrom: string | null;
  rangeClippedByHistory: boolean;
} {
  if (candles.length === 0) {
    return { bars: [], dataAvailableFrom: null, rangeClippedByHistory: false };
  }
  const dataAvailableFrom = candles[0]!.date;
  const latestDate = candles[candles.length - 1]!.date;
  if (range === "Max") {
    return { bars: candles, dataAvailableFrom, rangeClippedByHistory: false };
  }
  const cutoffDate = addDaysIso(latestDate, -RANGE_DAYS[range]);
  const bars = candles.filter((c) => c.date >= cutoffDate);
  const rangeClippedByHistory = dataAvailableFrom > cutoffDate;
  return { bars, dataAvailableFrom, rangeClippedByHistory };
}

/**
 * Validates and summarizes real constituent holdings (never fabricates/estimates).
 */
export function buildHoldingsSummary(
  rows: EtfHoldingRow[],
  asOf: string | null,
  source: string,
): EtfHoldingsResult {
  const clean = rows
    .filter(
      (r) =>
        typeof r.companyName === "string" &&
        r.companyName.trim().length > 0 &&
        typeof r.allocationPct === "number" &&
        Number.isFinite(r.allocationPct) &&
        r.allocationPct > 0,
    )
    .map((r) => ({ ...r, companyName: r.companyName.trim() }))
    .sort((a, b) => b.allocationPct - a.allocationPct);

  if (clean.length === 0) {
    return unavailableHoldingsResult(source);
  }

  const totalPct = Math.round(clean.reduce((s, r) => s + r.allocationPct, 0) * 100) / 100;
  const farFrom100 = Math.abs(totalPct - 100) > 2;
  const note = farFrom100
    ? `Reported holdings total ${totalPct.toFixed(2)}% (differs from 100% — remaining balance may reflect cash, debt, or undisclosed tail constituents).`
    : `Disclosed holdings sum to ${totalPct.toFixed(2)}%.`;

  return {
    status: "AVAILABLE",
    asOf,
    source,
    holdings: clean,
    totalPct,
    farFrom100,
    note,
  };
}

export function unavailableHoldingsResult(
  source = "Upstox API / Official NSE & AMC Disclosures",
): EtfHoldingsResult {
  return {
    status: "UNAVAILABLE",
    asOf: null,
    source,
    holdings: [],
    totalPct: null,
    farFrom100: false,
    note: "Holdings not available from Upstox or machine-readable NSE/AMC disclosures. Zero placeholder or estimated holdings are shown.",
  };
}
