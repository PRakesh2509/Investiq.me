import { createServerFn } from "../server-fn.server.ts";
import { z } from "zod";
import { generateSignal, INDIA_FNO_UNIVERSE, type Signal, type OHLC } from "../fno-engine";
import { getInstrumentBars } from "../market-data-provider.server.ts";
import {
  ensureMarketDataProviderLoaded,
  getMarketDataProviderStatus,
} from "../market-data-store.server.ts";
import { getWorkerGeekView } from "../quant-worker.server.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
} from "../upstox-token-store.server.ts";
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
    minutes: 1440,
    isGlobal: false,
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
      await ensureUpstoxCredentialsLoaded();
      const upstoxSt = getUnifiedUpstoxStatus();
      const mdStatus = getMarketDataProviderStatus();
      if (!mdStatus.connected && (!upstoxSt.connected || upstoxSt.isExpired)) {
        return {
          ok: true as const,
          signals: [],
          generatedAt: Date.now(),
          unavailableReason:
            mdStatus.lastError ||
            upstoxSt.lastError ||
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

      // Fuse major NSE/BSE index trades with Geeks View combined analysis
      if (upstoxSt.connected && !upstoxSt.isExpired) {
        const indexTargets = ["NIFTY", "BANKNIFTY", "SENSEX", "FINNIFTY"] as const;
        const geekResults = await Promise.allSettled(
          indexTargets.map((idxSym) => getWorkerGeekView({ underlying: idxSym, strikeWindow: 8 })),
        );
        for (const res of geekResults) {
          if (res.status !== "fulfilled") continue;
          const payload = res.value;
          const best = payload.best_combined_trade;
          if (!payload.available || !best || best.status === "NO TRADE") continue;
          const isLong = best.status === "BUY CALL";
          const entry = best.cmp > 0 ? best.cmp : payload.spot_price ?? 0;
          const stop = best.stopLoss > 0 ? best.stopLoss : +(entry * 0.81).toFixed(2);
          const target = best.target2 > 0 ? best.target2 : +(entry * 1.48).toFixed(2);
          const risk = Math.max(0.5, entry - stop);
          const rr = risk > 0 ? Number(((target - entry) / risk).toFixed(2)) : 2.5;
          const geekConfluences = [
            "F&O Live + Geeks View Aligned",
            `${best.contract}`,
            best.delta !== null ? `Delta ${Math.abs(best.delta).toFixed(2)}` : null,
            best.thetaPerDay !== null ? `Decay -₹${Math.abs(best.thetaPerDay).toFixed(1)}/d` : null,
            best.ivPct !== null ? `IV ${best.ivPct.toFixed(1)}%` : null,
            `PCR ${best.pcr.toFixed(2)}`,
          ].filter((x): x is string => Boolean(x));

          const existingIdx = signals.findIndex(
            (s) => s.symbol.replace(/\s+/g, "").toUpperCase() === payload.underlying,
          );
          const fusedSignal: Signal = {
            symbol: payload.underlying,
            name: `${payload.underlying} · ${best.contract}`,
            grade: best.grade.includes("A+") ? "A+" : "A",
            direction: isLong ? "LONG" : "SHORT",
            ltp: entry,
            entry,
            target,
            stop,
            rr,
            confidence: best.combinedScore,
            confluences: geekConfluences,
            timeframe: "5m Chart + Live Greeks",
            note: best.plainTextMessage,
          };
          if (existingIdx >= 0) signals[existingIdx] = fusedSignal;
          else signals.unshift(fusedSignal);
        }
      }
    }
    // Sort by grade then confidence
    const gradeOrder: Record<string, number> = { "A+": 3, A: 2, Scalp: 1 };
    signals.sort(
      (a, b) => gradeOrder[b.grade] - gradeOrder[a.grade] || b.confidence - a.confidence,
    );
    return { ok: true as const, signals, generatedAt: Date.now() };
  });
