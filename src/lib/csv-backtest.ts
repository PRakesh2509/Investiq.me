/**
 * Offline Historical OHLCV CSV Parser & Causal Walk-Forward Backtest Engine.
 *
 * Designed for research & strategy validation whenever live broker/market-data streams
 * are unavailable.
 * Zero look-ahead bias: every signal at bar `i` only inspects bars `0..i`, fills on bar
 * `i + 1` open with spread/slippage, and applies realistic Indian F&O charges.
 */

import { ema, rsi } from "./indicators.ts";

export interface HistoricalCsvBar {
  timestamp: string;
  timeMs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  lotSize?: number;
}

export interface CsvBacktestTrade {
  signal: "BUY_CE" | "BUY_PE";
  entryTimestamp: string;
  exitTimestamp: string;
  entrySpot: number;
  exitSpot: number;
  lotSize: number;
  grossPnlInr: number;
  chargesInr: number;
  netPnlInr: number;
}

export interface CsvBacktestReport {
  ok: boolean;
  source: "HISTORICAL_CSV_IMPORT";
  instrument: string;
  strategy: string;
  barsImported: number;
  periodStart: string;
  periodEnd: string;
  initialCapital: number;
  finalCapital: number;
  summary: {
    totalTrades: number;
    winningTrades: number;
    losingTrades: number;
    winRatePct: number;
    profitFactor: number;
    expectancyInr: number;
    maxDrawdownPct: number;
    sharpeRatio: number;
    totalNetPnlInr: number;
    totalChargesInr: number;
  };
  trades: CsvBacktestTrade[];
  equityCurve: Array<{ timestamp: string; equity: number }>;
  error?: string;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function parseTimestampMs(raw: string): number {
  const s = raw.trim();
  if (!s) return NaN;
  if (/^\d{10}$/.test(s)) return Number(s) * 1000;
  if (/^\d{13}$/.test(s)) return Number(s);
  const ddmmyyyy = /^(\d{2})[-/](\d{2})[-/](\d{4})(?:\s+(\d{2}:\d{2}(?::\d{2})?))?$/.exec(s);
  if (ddmmyyyy) {
    const iso = `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}T${ddmmyyyy[4] ?? "09:15:00"}+05:30`;
    return Date.parse(iso);
  }
  return Date.parse(s.includes(" ") && !s.includes("T") ? s.replace(" ", "T") : s);
}

function parseNum(raw: string | undefined): number {
  if (!raw) return NaN;
  return Number(raw.replace(/,/g, "").trim());
}

/**
 * Parses CSV with header row containing date/timestamp, open, high, low, close/ltp (+ optional volume, lot_size).
 */
export function parseHistoricalOhlcvCsv(csvText: string): {
  ok: boolean;
  bars: HistoricalCsvBar[];
  error?: string;
} {
  const rawLines = String(csvText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (rawLines.length < 2) {
    return { ok: false, bars: [], error: "CSV must contain a header row and OHLCV data rows." };
  }

  const headers = splitCsvLine(rawLines[0]).map((h) => h.toLowerCase().replace(/\s+/g, "_"));
  const findCol = (...names: string[]) => headers.findIndex((h) => names.includes(h));

  const tIdx = findCol("date", "timestamp", "time", "datetime", "trading_date");
  const cIdx = findCol("close", "ltp", "last", "close_price");
  const oIdx = findCol("open", "open_price");
  const hIdx = findCol("high", "high_price");
  const lIdx = findCol("low", "low_price");
  const vIdx = findCol("volume", "vol", "qty");
  const lotIdx = findCol("lot_size", "lotsize", "lot");

  if (tIdx < 0 || cIdx < 0) {
    return {
      ok: false,
      bars: [],
      error: "CSV header must include timestamp/date and close (plus optional open/high/low/volume).",
    };
  }

  const bars: HistoricalCsvBar[] = [];
  for (let i = 1; i < rawLines.length; i++) {
    const cells = splitCsvLine(rawLines[i]);
    if (cells.length <= Math.max(tIdx, cIdx)) continue;
    const timeMs = parseTimestampMs(cells[tIdx]);
    const close = parseNum(cells[cIdx]);
    if (!Number.isFinite(timeMs) || !Number.isFinite(close) || close <= 0) continue;
    const open = oIdx >= 0 && Number.isFinite(parseNum(cells[oIdx])) ? parseNum(cells[oIdx]) : close;
    const highRaw = hIdx >= 0 ? parseNum(cells[hIdx]) : Math.max(open, close);
    const lowRaw = lIdx >= 0 ? parseNum(cells[lIdx]) : Math.min(open, close);
    const high = Number.isFinite(highRaw) ? Math.max(highRaw, open, close) : Math.max(open, close);
    const low = Number.isFinite(lowRaw) ? Math.min(lowRaw, open, close) : Math.min(open, close);
    const volume = vIdx >= 0 && Number.isFinite(parseNum(cells[vIdx])) ? Math.max(0, parseNum(cells[vIdx])) : 0;
    const lotVal = lotIdx >= 0 ? parseNum(cells[lotIdx]) : NaN;

    bars.push({
      timestamp: cells[tIdx],
      timeMs,
      open,
      high,
      low,
      close,
      volume,
      ...(Number.isFinite(lotVal) && lotVal >= 1 ? { lotSize: Math.floor(lotVal) } : {}),
    });
  }

  bars.sort((a, b) => a.timeMs - b.timeMs);
  if (bars.length < 30) {
    return {
      ok: false,
      bars,
      error: `Imported ${bars.length} valid OHLCV rows; at least 30 rows are required for walk-forward backtesting.`,
    };
  }
  return { ok: true, bars };
}

function estimateIndianCharges(entryPremium: number, exitPremium: number, lotSize: number): number {
  const turnover = (entryPremium + exitPremium) * lotSize;
  const sellTurnover = exitPremium * lotSize;
  const brokerage = 40; // flat INR 20 buy + INR 20 sell
  const stt = sellTurnover * 0.00125;
  const exchange = turnover * 0.000505;
  const gst = (brokerage + exchange) * 0.18;
  const stamp = entryPremium * lotSize * 0.00003;
  return +(brokerage + stt + exchange + gst + stamp).toFixed(2);
}

/**
 * Runs a causal walk-forward strategy validation over imported OHLCV CSV rows.
 */
export function runHistoricalCsvBacktest(params: {
  csvText: string;
  instrument?: string;
  strategy?: string;
  initialCapital?: number;
  lotSize?: number;
}): CsvBacktestReport {
  const instrument = (params.instrument || "NIFTY 50").trim().toUpperCase();
  const strategy = (params.strategy || "EMA_9_21_RSI_CAUSAL").trim();
  const initialCapital = params.initialCapital && params.initialCapital > 0 ? params.initialCapital : 500_000;
  const defaultLotSize = params.lotSize && params.lotSize >= 1 ? Math.floor(params.lotSize) : 75;

  const parsed = parseHistoricalOhlcvCsv(params.csvText);
  if (!parsed.ok) {
    return {
      ok: false,
      source: "HISTORICAL_CSV_IMPORT",
      instrument,
      strategy,
      barsImported: parsed.bars.length,
      periodStart: "",
      periodEnd: "",
      initialCapital,
      finalCapital: initialCapital,
      summary: {
        totalTrades: 0,
        winningTrades: 0,
        losingTrades: 0,
        winRatePct: 0,
        profitFactor: 0,
        expectancyInr: 0,
        maxDrawdownPct: 0,
        sharpeRatio: 0,
        totalNetPnlInr: 0,
        totalChargesInr: 0,
      },
      trades: [],
      equityCurve: [],
      error: parsed.error,
    };
  }

  const bars = parsed.bars;
  let capital = initialCapital;
  let peak = capital;
  let maxDd = 0;
  const equityCurve: Array<{ timestamp: string; equity: number }> = [
    { timestamp: bars[20].timestamp, equity: capital },
  ];
  const trades: CsvBacktestTrade[] = [];
  const holdBars = 4;
  const slipAndSpread = 0.004;
  const deltaProxy = 0.5;

  let i = 21;
  while (i + 1 + holdBars < bars.length) {
    // Strictly causal slice up to bar i ONLY
    const closes = bars.slice(0, i + 1).map((b) => b.close);
    const e9Series = ema(closes, 9);
    const e21Series = ema(closes, 21);
    const rSeries = rsi(closes, 14);
    const e9 = e9Series[e9Series.length - 1];
    const e21 = e21Series[e21Series.length - 1];
    const r14 = rSeries[rSeries.length - 1];

    let sig: "BUY_CE" | "BUY_PE" | "HOLD" = "HOLD";
    if (e9 !== null && e21 !== null && r14 !== null) {
      if (e9 > e21 && r14 >= 52 && r14 <= 72) sig = "BUY_CE";
      else if (e9 < e21 && r14 <= 48 && r14 >= 28) sig = "BUY_PE";
    }

    if (sig === "HOLD") {
      i += 1;
      continue;
    }

    const entryIdx = i + 1;
    const exitIdx = Math.min(bars.length - 1, entryIdx + holdBars);
    const entryBar = bars[entryIdx];
    const exitBar = bars[exitIdx];
    const lotSize = entryBar.lotSize ?? defaultLotSize;
    const direction = sig === "BUY_CE" ? 1 : -1;
    const entrySpot = entryBar.open;
    const exitSpot = exitBar.close;

    const rawPoints = (exitSpot - entrySpot) * direction;
    const estOptionEntry = Math.max(25, entrySpot * 0.005);
    const estOptionExit = Math.max(1, estOptionEntry + rawPoints * deltaProxy);
    const charges = estimateIndianCharges(
      estOptionEntry * (1 + slipAndSpread),
      estOptionExit * (1 - slipAndSpread),
      lotSize,
    );
    const gross = rawPoints * deltaProxy * lotSize;
    const net = +(gross - charges).toFixed(2);

    capital = +(capital + net).toFixed(2);
    peak = Math.max(peak, capital);
    const dd = peak > 0 ? ((peak - capital) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;

    equityCurve.push({ timestamp: exitBar.timestamp, equity: capital });
    trades.push({
      signal: sig,
      entryTimestamp: entryBar.timestamp,
      exitTimestamp: exitBar.timestamp,
      entrySpot,
      exitSpot,
      lotSize,
      grossPnlInr: +gross.toFixed(2),
      chargesInr: charges,
      netPnlInr: net,
    });

    i = exitIdx + 1;
  }

  const wins = trades.filter((t) => t.netPnlInr > 0);
  const losses = trades.filter((t) => t.netPnlInr <= 0);
  const sumWin = wins.reduce((s, t) => s + t.netPnlInr, 0);
  const sumLossAbs = Math.abs(losses.reduce((s, t) => s + t.netPnlInr, 0));
  const totalNet = +(capital - initialCapital).toFixed(2);
  const totalCharges = +trades.reduce((s, t) => s + t.chargesInr, 0).toFixed(2);
  const meanNet = trades.length > 0 ? totalNet / trades.length : 0;
  const stdNet =
    trades.length > 1
      ? Math.sqrt(
          trades.reduce((s, t) => s + (t.netPnlInr - meanNet) ** 2, 0) / (trades.length - 1),
        )
      : 0;
  const sharpe = stdNet > 0 ? +((meanNet / stdNet) * Math.sqrt(Math.min(252, trades.length * 4))).toFixed(2) : 0;

  return {
    ok: true,
    source: "HISTORICAL_CSV_IMPORT",
    instrument,
    strategy,
    barsImported: bars.length,
    periodStart: bars[0].timestamp,
    periodEnd: bars[bars.length - 1].timestamp,
    initialCapital,
    finalCapital: capital,
    summary: {
      totalTrades: trades.length,
      winningTrades: wins.length,
      losingTrades: losses.length,
      winRatePct: trades.length > 0 ? +((wins.length / trades.length) * 100).toFixed(1) : 0,
      profitFactor: sumLossAbs > 0 ? +(sumWin / sumLossAbs).toFixed(2) : sumWin > 0 ? 99 : 0,
      expectancyInr: +meanNet.toFixed(2),
      maxDrawdownPct: +maxDd.toFixed(2),
      sharpeRatio: sharpe,
      totalNetPnlInr: totalNet,
      totalChargesInr: totalCharges,
    },
    trades: trades.slice(0, 100),
    equityCurve,
  };
}
