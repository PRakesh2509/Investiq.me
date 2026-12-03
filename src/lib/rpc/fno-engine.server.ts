import { createServerFn } from "../server-fn.server.ts";
import { z } from "zod";
import { generateSignal, INDIA_FNO_UNIVERSE, type Signal, type OHLC } from "../fno-engine";
import { getInstrumentBars } from "../market-data-provider.server.ts";
import {
  ensureMarketDataProviderLoaded,
  getMarketDataProviderStatus,
} from "../market-data-store.server.ts";
import {
  analyzeGlobalTradingViewTrade,
  fetchAllGlobalTradingViewQuotes,
  getUsMarketSessionInfo,
  GLOBAL_INDEX_SPECS,
} from "../tradingview-global.server.ts";

async function fetchDaily(symbol: string): Promise<{
  prev: OHLC;
  ltp: number;
  volume: number;
  avgVolume: number;
  htfTrend: "up" | "down" | "flat";
} | null> {
  const barRes = await getInstrumentBars({
    symbol,
    range: "3mo",
    isGlobal: false,
    groww: { symbol, range: "3mo", minutes: 1440 },
  });
  if (!barRes || barRes.freshnessStatus === "STALE" || barRes.bars.length < 2) {
    return null;
  }
  const bars: OHLC[] = barRes.bars.map((c) => ({
    t: c.time * 1000,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
  }));
  const prev = bars[bars.length - 2];
  const cur = bars[bars.length - 1];
  const ltp = cur.close;
  const volume = cur.volume;
  const avgVolume =
    bars.slice(-20).reduce((s, b) => s + b.volume, 0) / Math.max(1, Math.min(20, bars.length));
  // HTF trend: 20 vs 50 SMA
  const sma = (n: number) =>
    bars.slice(-n).reduce((s, b) => s + b.close, 0) / Math.max(1, Math.min(n, bars.length));
  const sma20 = sma(20);
  const sma50 = sma(Math.min(50, bars.length));
  const htfTrend: "up" | "down" | "flat" =
    ltp > sma20 && sma20 > sma50 ? "up" : ltp < sma20 && sma20 < sma50 ? "down" : "flat";
  return { prev, ltp, volume, avgVolume, htfTrend };
}

export const getFnoSignals = createServerFn({ method: "GET" })
  .validator((d) => z.object({ market: z.enum(["india", "usa"]).default("india") }).parse(d))
  .handler(async ({ data }) => {
    const signals: Signal[] = [];

    if (data.market === "usa") {
      try {
        const session = getUsMarketSessionInfo();
        const quotes = await fetchAllGlobalTradingViewQuotes();
        for (const inst of ["S&P 500", "NASDAQ 100", "DOW JONES"] as const) {
          const q = quotes[inst];
          if (!q) continue;
          const a = analyzeGlobalTradingViewTrade(q, session);
          if (a.direction === "NO TRADE") continue;
          const spec = GLOBAL_INDEX_SPECS[inst];
          const risk = Math.abs(a.spotEntry - a.stopLoss);
          const reward = Math.abs(a.tp2 - a.spotEntry);
          const rr = risk > 0 ? Number((reward / risk).toFixed(2)) : 2.5;
          const confluences: string[] = [
            `TradingView ${a.tvRatingLabel}`,
            ...(q.intraday5m.rsi !== null ? [`RSI(5m) ${q.intraday5m.rsi}`] : []),
            ...(q.intraday5m.vwap !== null
              ? [q.price >= q.intraday5m.vwap ? "Above VWAP" : "Below VWAP"]
              : []),
            ...(a.confluences.trend ? ["EMA 10/20 Aligned"] : []),
            ...(q.futuresChangePct !== null
              ? [`Fut ${q.futuresChangePct >= 0 ? "+" : ""}${q.futuresChangePct.toFixed(2)}%`]
              : []),
            `${a.confluences.passedCount}/7 Gates`,
          ];
          signals.push({
            symbol: q.tag,
            name: `${q.name} (${spec.tvFuturesTicker.split(":")[1]})`,
            grade: a.grade === "A+ CONFLUENCE" ? "A+" : a.grade === "A CONFLUENCE" ? "A" : "Scalp",
            direction: a.direction === "BUY PUT" ? "SHORT" : "LONG",
            ltp: q.price,
            entry: a.spotEntry,
            target: a.tp2,
            stop: a.stopLoss,
            rr,
            confidence: a.confidenceScore || 62,
            confluences,
            timeframe: session.isRegularOpen
              ? "5m / 15m TradingView Live"
              : "TradingView Futures / Plan",
            note: `${a.actionText} · ${a.contractName} · ${a.keyLevelsNote}`,
          });
        }
      } catch (e) {
        console.warn("[fno-engine/usa] TradingView signals error:", (e as Error).message);
      }
    } else {
      await ensureMarketDataProviderLoaded();
      const mdStatus = getMarketDataProviderStatus();
      if (!mdStatus.connected) {
        return {
          ok: true as const,
          signals: [],
          generatedAt: Date.now(),
          unavailableReason:
            mdStatus.lastError ||
            "Market Data Provider is DISCONNECTED — live Indian F&O signals suppressed cleanly.",
        };
      }
      const universe = INDIA_FNO_UNIVERSE;
      const CHUNK = 6;
      for (let i = 0; i < universe.length; i += CHUNK) {
        const batch = universe.slice(i, i + CHUNK);
        const daily = await Promise.all(batch.map((u) => fetchDaily(u.ticker)));
        batch.forEach((u, idx) => {
          const d = daily[idx];
          if (!d) return;
          const s = generateSignal({
            symbol: u.symbol,
            name: u.name,
            prev: d.prev,
            ltp: d.ltp,
            volume: d.volume,
            avgVolume: d.avgVolume,
            htfTrend: d.htfTrend,
          });
          if (s) signals.push(s);
        });
      }
    }
    // Sort by grade then confidence
    const gradeOrder: Record<string, number> = { "A+": 3, A: 2, Scalp: 1 };
    signals.sort(
      (a, b) => gradeOrder[b.grade] - gradeOrder[a.grade] || b.confidence - a.confidence,
    );
    return { ok: true as const, signals, generatedAt: Date.now() };
  });
