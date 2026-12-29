/**
 * InvestIQ ETF Domain & Calculation Engine (`etfs.ts`)
 *
 * Pure, deterministic helpers powered by Groww's instrument master & market data schemas:
 * 1. Parses Groww `instrument.csv` (`CASH` segment across NSE & BSE) and filters strictly to ETFs
 * 2. Merges NSE & BSE listings of the same ETF into one row keyed by ISIN
 * 3. Chunks daily historical requests cleanly within Groww's 1,080-day (~3y) cap per call
 * 4. Normalizes daily & intraday OHLCV candles, calculates exact `dataAvailableFrom`, and slices
 *    `1M`, `6M`, `1Y`, `5Y`, `Max` ranges
 * 5. Parses Groww `/v1/live-data/quote` into Top-5 Bid/Ask Live Order Block & imbalance metrics
 * 6. Validates constituent holdings disclosures without ever fabricating/estimating weights
 */

export type EtfExchange = "NSE" | "BSE";

export interface GrowwInstrumentCsvRow {
  exchange?: string;
  exchange_token?: string;
  trading_symbol?: string;
  groww_symbol?: string;
  name?: string;
  instrument_type?: string;
  segment?: string;
  series?: string;
  isin?: string;
}

export interface EtfListing {
  isin: string;
  name: string;
  symbol: string;
  altSymbol: string | null;
  exchanges: EtfExchange[];
  exchangeDisplay: string;
  nseTradingSymbol: string | null;
  nseGrowwSymbol: string | null;
  bseTradingSymbol: string | null;
  bseGrowwSymbol: string | null;
  primaryExchange: EtfExchange;
  primaryTradingSymbol: string;
  primaryGrowwSymbol: string;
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

export type EtfRangeKey = "LIVE_1M" | "LIVE_5M" | "LIVE_15M" | "1M" | "6M" | "1Y" | "5Y" | "Max";

export interface EtfOrderBookLevel {
  price: number;
  quantity: number;
  orders: number | null;
}

export interface EtfOrderBook {
  exchange: EtfExchange;
  tradingSymbol: string;
  lastPrice: number | null;
  lastTradeQty: number | null;
  lastTradeTimeIso: string | null;
  avgPrice: number | null;
  volume: number | null;
  totalBuyQty: number;
  totalSellQty: number;
  imbalancePct: number | null;
  bestBid: number | null;
  bestAsk: number | null;
  spread: number | null;
  spreadPct: number | null;
  upperCircuit: number | null;
  lowerCircuit: number | null;
  week52High: number | null;
  week52Low: number | null;
  buy: EtfOrderBookLevel[];
  sell: EtfOrderBookLevel[];
  timestampIso: string;
}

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
  status: "OK" | "GROWW_UNAVAILABLE";
  error?: string;
  source: string;
  istDateStr: string;
  fetchedAtIso: string;
  totalCount: number;
  etfs: EtfListing[];
}

export interface EtfDetailSnapshot {
  ok: boolean;
  status: "OK" | "GROWW_UNAVAILABLE" | "NOT_FOUND";
  error?: string;
  source: string;
  istDateStr: string;
  cachedForDay: boolean;
  etf: EtfListing | null;
  dataAvailableFrom: string | null;
  latestDate: string | null;
  history: EtfDailyCandle[];
  intradayTimeframe: "live_1m" | "live_5m" | "live_15m" | null;
  intradayHistory: EtfDailyCandle[];
  orderBook: EtfOrderBook | null;
  holdings: EtfHoldingsResult;
}

const EXCLUDE_NON_ETF_NAME_RE = /\b(REIT|INVIT|INTERVAL|FIXED\s+MATURITY|FMP|CLOSE[\s-]*END)\b/i;
const BSE_ETF_NAME_RE = /\bETF\b|BEES|IETF|SENSEX|BSE\s*100/i;

function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

/**
 * Parses Groww's `instrument.csv` and extracts strictly CASH-segment `INF*` candidates
 * cleanly while ignoring FNO/non-ETF rows early for minimal memory usage.
 */
export function parseGrowwCashInfCsv(csvText: string): GrowwInstrumentCsvRow[] {
  const lines = csvText.split(/\r?\n/);
  if (lines.length < 2) return [];
  const header = splitCsvLine(lines[0] ?? "").map((h) => h.trim());
  const idx = {
    exchange: header.indexOf("exchange"),
    exchange_token: header.indexOf("exchange_token"),
    trading_symbol: header.indexOf("trading_symbol"),
    groww_symbol: header.indexOf("groww_symbol"),
    name: header.indexOf("name"),
    instrument_type: header.indexOf("instrument_type"),
    segment: header.indexOf("segment"),
    series: header.indexOf("series"),
    isin: header.indexOf("isin"),
  };

  if (idx.exchange < 0 || idx.trading_symbol < 0 || idx.segment < 0 || idx.isin < 0) {
    return [];
  }

  const out: GrowwInstrumentCsvRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || !line.includes(",CASH,") || !line.includes(",INF")) continue;
    const cols = splitCsvLine(line);
    const segment = (cols[idx.segment] ?? "").trim().toUpperCase();
    const isin = (cols[idx.isin] ?? "").trim().toUpperCase();
    if (segment !== "CASH" || !isin.startsWith("INF")) continue;

    out.push({
      exchange: cols[idx.exchange]?.trim().toUpperCase(),
      exchange_token: idx.exchange_token >= 0 ? cols[idx.exchange_token]?.trim() : undefined,
      trading_symbol: cols[idx.trading_symbol]?.trim().toUpperCase(),
      groww_symbol: idx.groww_symbol >= 0 ? cols[idx.groww_symbol]?.trim() : undefined,
      name: idx.name >= 0 ? cols[idx.name]?.trim() : undefined,
      instrument_type:
        idx.instrument_type >= 0 ? cols[idx.instrument_type]?.trim().toUpperCase() : undefined,
      segment,
      series: idx.series >= 0 ? cols[idx.series]?.trim().toUpperCase() : undefined,
      isin,
    });
  }
  return out;
}

/**
 * Identifies listed Indian ETFs from Groww's instrument CSV rows (`segment === "CASH"`).
 * - NSE: `series === "EQ"` and `instrument_type === "EQ"` with `INF*` ISIN (excludes `series === "MF"` close-ended schemes & REITs).
 * - BSE: any BSE `INF*` cross-listing sharing an NSE ETF ISIN, plus BSE-only ETFs (`E` or ETF-named `B`), excluding `F` interval funds.
 */
export function isEligibleEtfInstrument(
  row: GrowwInstrumentCsvRow,
  knownNseEtfIsins?: ReadonlySet<string>,
): boolean {
  const isin = String(row.isin ?? "")
    .trim()
    .toUpperCase();
  if (!isin.startsWith("INF") || isin.length < 10) return false;

  const ex = String(row.exchange ?? "")
    .trim()
    .toUpperCase();
  const seg = String(row.segment ?? "")
    .trim()
    .toUpperCase();
  const series = String(row.series ?? "")
    .trim()
    .toUpperCase();
  const instType = String(row.instrument_type ?? "")
    .trim()
    .toUpperCase();
  const sym = String(row.trading_symbol ?? "").trim();
  const text = `${sym} ${row.name ?? ""}`;

  if (seg !== "CASH" || !sym) return false;
  if (EXCLUDE_NON_ETF_NAME_RE.test(text)) return false;

  if (ex === "NSE") {
    return instType === "EQ" && series === "EQ";
  }

  if (ex === "BSE") {
    if (knownNseEtfIsins?.has(isin)) return true;
    if (series === "F") return false;
    return series === "E" || BSE_ETF_NAME_RE.test(text);
  }

  return false;
}

/**
 * Merges NSE and BSE ETF rows from Groww `instrument.csv` by ISIN into one row per unique ETF.
 */
export function buildMergedEtfCatalog(rows: GrowwInstrumentCsvRow[]): EtfListing[] {
  const nseRows = rows.filter((r) => String(r.exchange ?? "").toUpperCase() === "NSE");
  const bseRows = rows.filter((r) => String(r.exchange ?? "").toUpperCase() === "BSE");
  const merged = new Map<string, EtfListing>();

  // Pass 1: NSE primary listings
  for (const row of nseRows) {
    if (!isEligibleEtfInstrument(row)) continue;
    const isin = String(row.isin).trim().toUpperCase();
    const sym = String(row.trading_symbol).trim().toUpperCase();
    const gSym = String(row.groww_symbol || `NSE-${sym}`).trim();
    const name = String(row.name || sym).trim();

    if (!merged.has(isin)) {
      merged.set(isin, {
        isin,
        name,
        symbol: sym,
        altSymbol: null,
        exchanges: ["NSE"],
        exchangeDisplay: "NSE",
        nseTradingSymbol: sym,
        nseGrowwSymbol: gSym,
        bseTradingSymbol: null,
        bseGrowwSymbol: null,
        primaryExchange: "NSE",
        primaryTradingSymbol: sym,
        primaryGrowwSymbol: gSym,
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
    const gSym = String(row.groww_symbol || `BSE-${sym}`).trim();
    const name = String(row.name || sym).trim();

    const existing = merged.get(isin);
    if (existing) {
      if (!existing.exchanges.includes("BSE")) {
        existing.exchanges = [...existing.exchanges, "BSE"];
        existing.exchangeDisplay = existing.exchanges.join(" / ");
      }
      if (!existing.bseTradingSymbol) {
        existing.bseTradingSymbol = sym;
        existing.bseGrowwSymbol = gSym;
      }
      if (sym !== existing.symbol && !existing.altSymbol) {
        existing.altSymbol = sym;
      }
      if (name && existing.name === existing.symbol && name !== sym) {
        existing.name = name;
      }
    } else {
      merged.set(isin, {
        isin,
        name,
        symbol: sym,
        altSymbol: null,
        exchanges: ["BSE"],
        exchangeDisplay: "BSE",
        nseTradingSymbol: null,
        nseGrowwSymbol: null,
        bseTradingSymbol: sym,
        bseGrowwSymbol: gSym,
        primaryExchange: "BSE",
        primaryTradingSymbol: sym,
        primaryGrowwSymbol: gSym,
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
 * Splits `[earliestDate, todayIst]` into inclusive non-overlapping date chunks capped at `maxYears` per request.
 * Default `maxYears = 2` (~730 days) stays safely within Groww's 1,080-day limit per 1day request.
 */
export function buildDateRangeChunks(
  earliestDate: string,
  todayIst: string,
  maxYears = 2,
): DateRangeChunk[] {
  if (!earliestDate || !todayIst || earliestDate > todayIst) return [];
  const stepYears = Math.max(1, Math.min(10, Math.floor(maxYears)));
  const chunks: DateRangeChunk[] = [];
  let cursor = earliestDate;

  while (cursor <= todayIst) {
    const startYear = Number(cursor.slice(0, 4));
    const endYear = startYear + stepYears;
    const tentativeEnd = `${endYear}${cursor.slice(4)}`;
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

function parseTimestampMs(rawTs: unknown): number {
  if (typeof rawTs === "number" && Number.isFinite(rawTs) && rawTs > 0) {
    return rawTs > 1e11 ? rawTs : rawTs * 1000;
  }
  const s = String(rawTs ?? "").trim();
  if (!s) return NaN;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    return n > 1e11 ? n : n * 1000;
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) {
    return Date.parse(`${s.replace(" ", "T")}+05:30`);
  }
  return Date.parse(s);
}

function istDateFromEpochMs(ms: number): string {
  const ist = new Date(ms + 5.5 * 3600 * 1000);
  return ist.toISOString().slice(0, 10);
}

/**
 * Merges Groww historical/intraday candle arrays (`[epochOrIso, open, high, low, close, volume]`),
 * deduplicates cleanly by IST date (for daily bars) or Unix timestamp (for intraday bars),
 * and sorts oldest -> newest.
 */
export function mergeGrowwCandles(
  candleArrays: Array<readonly unknown[][]>,
  isIntraday = false,
): { candles: EtfDailyCandle[]; dataAvailableFrom: string | null; latestDate: string | null } {
  const dedup = new Map<string, EtfDailyCandle>();

  for (const rawList of candleArrays) {
    if (!Array.isArray(rawList)) continue;
    for (const row of rawList) {
      if (!Array.isArray(row) || row.length < 5) continue;
      const ms = parseTimestampMs(row[0]);
      const open = Number(row[1]);
      const high = Number(row[2]);
      const low = Number(row[3]);
      const close = Number(row[4]);
      const volume = Number(row[5] ?? 0);

      if (!Number.isFinite(ms) || !Number.isFinite(close) || close <= 0) continue;

      const dateStr = istDateFromEpochMs(ms);
      const unixSec = Math.floor(ms / 1000);
      const key = isIntraday ? String(unixSec) : dateStr;

      dedup.set(key, {
        date: dateStr,
        time: unixSec,
        open: Number.isFinite(open) && open > 0 ? open : close,
        high: Number.isFinite(high) && high > 0 ? high : close,
        low: Number.isFinite(low) && low > 0 ? low : close,
        close,
        volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
      });
    }
  }

  const candles = [...dedup.values()].sort((a, b) =>
    isIntraday ? a.time - b.time : a.date.localeCompare(b.date),
  );
  return {
    candles,
    dataAvailableFrom: candles[0]?.date ?? null,
    latestDate: candles[candles.length - 1]?.date ?? null,
  };
}

const RANGE_DAYS: Record<"1M" | "6M" | "1Y" | "5Y", number> = {
  "1M": 31,
  "6M": 183,
  "1Y": 366,
  "5Y": 5 * 365 + 2,
};

/**
 * Slices daily candles for a range button (`1M`, `6M`, `1Y`, `5Y`, `Max`).
 */
export function sliceCandlesForRange(
  candles: EtfDailyCandle[],
  range: "1M" | "6M" | "1Y" | "5Y" | "Max",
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

export function parseGrowwOhlcField(raw: unknown): Record<string, number> {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    return {
      open: Number(obj.open) || 0,
      high: Number(obj.high) || 0,
      low: Number(obj.low) || 0,
      close: Number(obj.close) || 0,
    };
  }
  if (typeof raw === "string" && raw.trim().startsWith("{")) {
    const normalized = raw.replace(/([a-zA-Z_]+)\s*:/g, '"$1":');
    try {
      const obj = JSON.parse(normalized) as Record<string, unknown>;
      return {
        open: Number(obj.open) || 0,
        high: Number(obj.high) || 0,
        low: Number(obj.low) || 0,
        close: Number(obj.close) || 0,
      };
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeDepthLevels(raw: unknown, sortDir: "desc" | "asc"): EtfOrderBookLevel[] {
  if (!Array.isArray(raw)) return [];
  const levels: EtfOrderBookLevel[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const price = Number(r.price);
    const quantity = Number(r.quantity);
    const orders = r.orders !== undefined && r.orders !== null ? Number(r.orders) : null;
    if (Number.isFinite(price) && price > 0 && Number.isFinite(quantity) && quantity >= 0) {
      levels.push({
        price: +price.toFixed(2),
        quantity,
        orders: orders !== null && Number.isFinite(orders) ? orders : null,
      });
    }
  }
  levels.sort((a, b) => (sortDir === "desc" ? b.price - a.price : a.price - b.price));
  return levels.slice(0, 5);
}

/**
 * Normalizes Groww `/v1/live-data/quote` payload into Top-5 Bid/Ask Live Order Block & imbalance stats.
 */
export function buildEtfOrderBookFromQuotePayload(
  payload: Record<string, unknown> | null | undefined,
  meta: { exchange: EtfExchange; tradingSymbol: string },
): EtfOrderBook | null {
  if (!payload || typeof payload !== "object") return null;

  const depthObj =
    payload.depth && typeof payload.depth === "object"
      ? (payload.depth as Record<string, unknown>)
      : {};
  const buy = normalizeDepthLevels(depthObj.buy, "desc");
  const sell = normalizeDepthLevels(depthObj.sell, "asc");

  const buySum = buy.reduce((s, l) => s + l.quantity, 0);
  const sellSum = sell.reduce((s, l) => s + l.quantity, 0);
  const rawBuyTotal = Number(payload.total_buy_quantity);
  const rawSellTotal = Number(payload.total_sell_quantity);
  const totalBuyQty = Number.isFinite(rawBuyTotal) && rawBuyTotal >= 0 ? rawBuyTotal : buySum;
  const totalSellQty = Number.isFinite(rawSellTotal) && rawSellTotal >= 0 ? rawSellTotal : sellSum;

  const combined = totalBuyQty + totalSellQty;
  const imbalancePct =
    combined > 0 ? +(((totalBuyQty - totalSellQty) / combined) * 100).toFixed(2) : null;

  const bestBid =
    buy[0]?.price ?? (Number(payload.bid_price) > 0 ? Number(payload.bid_price) : null);
  const bestAsk =
    sell[0]?.price ?? (Number(payload.offer_price) > 0 ? Number(payload.offer_price) : null);
  const spread =
    bestBid !== null && bestAsk !== null && bestAsk >= bestBid
      ? +(bestAsk - bestBid).toFixed(4)
      : null;
  const spreadPct =
    spread !== null && bestAsk && bestAsk > 0 ? +((spread / bestAsk) * 100).toFixed(3) : null;

  const optNum = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  const lttMs = parseTimestampMs(payload.last_trade_time);
  const lastTradeTimeIso = Number.isFinite(lttMs) ? new Date(lttMs).toISOString() : null;

  return {
    exchange: meta.exchange,
    tradingSymbol: meta.tradingSymbol,
    lastPrice: optNum(payload.last_price ?? payload.ltp),
    lastTradeQty: optNum(payload.last_trade_quantity),
    lastTradeTimeIso,
    avgPrice: optNum(payload.average_price),
    volume: optNum(payload.volume),
    totalBuyQty,
    totalSellQty,
    imbalancePct,
    bestBid,
    bestAsk,
    spread,
    spreadPct,
    upperCircuit: optNum(payload.upper_circuit_limit),
    lowerCircuit: optNum(payload.lower_circuit_limit),
    week52High: optNum(payload.week_52_high),
    week52Low: optNum(payload.week_52_low),
    buy,
    sell,
    timestampIso: new Date().toISOString(),
  };
}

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

export function unavailableHoldingsResult(source = "Groww Market Data API"): EtfHoldingsResult {
  return {
    status: "UNAVAILABLE",
    asOf: null,
    source,
    holdings: [],
    totalPct: null,
    farFrom100: false,
    note: "Underlying ETF constituent weights are not provided by the Groww Trade API (/v1/holdings/user is limited to personal Demat holdings and excluded by policy). Zero placeholder or estimated holdings are shown.",
  };
}
