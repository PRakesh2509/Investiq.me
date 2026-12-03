/**
 * Candle Data Service (`candleDataService`)
 *
 * Fetches REAL intraday OHLCV candles for the underlying via Groww Market Data API v1
 * (or configured alternative provider) and never fabricates bars.
 *
 * Workers-safe: no module-load side effects; the cache is bounded, per-key single-flight.
 */

import { WORKSTATION_INSTRUMENTS, type WorkstationBar } from "../terminal-workstation.functions.ts";
import { getInstrumentBars } from "../market-data-provider.server.ts";
import { subscribeMarketDataReconnect } from "../market-data-store.server.ts";
import { TtlSingleFlightCache } from "./ttlSingleFlightCache.ts";

export interface CandleResult {
  instrument: string;
  bars: WorkstationBar[];
  source: "GROWW_5M" | "UPSTOX_5M" | "CUSTOM_5M" | "UNAVAILABLE";
  /** Epoch ms of the last candle's open time (null when unavailable). */
  lastBarAtMs: number | null;
  fetchedAtMs: number;
  error?: string;
}

export interface CandleDataServiceOptions {
  ttlMs?: number;
  failureTtlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

const MIN_BARS = 30; // enough for RSI(14) + EMA(21) warm-up

export class CandleDataService {
  private readonly cache: TtlSingleFlightCache<CandleResult>;
  private readonly failureTtlMs: number;
  private readonly now: () => number;

  constructor(opts: CandleDataServiceOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.failureTtlMs = opts.failureTtlMs ?? 10_000;
    this.cache = new TtlSingleFlightCache<CandleResult>({
      ttlMs: opts.ttlMs ?? 30_000,
      maxEntries: opts.maxEntries ?? 16,
      now: this.now,
    });
  }

  public async getIntradayCandles(instrument: string): Promise<CandleResult> {
    const cfg = WORKSTATION_INSTRUMENTS[instrument];
    if (!cfg) {
      return this.unavailable(instrument, "Unknown instrument");
    }
    const cached = this.cache.peek(instrument);
    const ttl = cached && cached.value.source === "UNAVAILABLE" ? this.failureTtlMs : undefined;
    return this.cache.getOrCompute(
      instrument,
      () => this.fetchCandles(instrument),
      {
        ttlMs: ttl,
      },
    );
  }

  public clear(): void {
    this.cache.clear();
  }

  private unavailable(instrument: string, error: string): CandleResult {
    return {
      instrument,
      bars: [],
      source: "UNAVAILABLE",
      lastBarAtMs: null,
      fetchedAtMs: this.now(),
      error,
    };
  }

  private async fetchCandles(instrument: string): Promise<CandleResult> {
    try {
      const cfg = WORKSTATION_INSTRUMENTS[instrument];
      const barRes = await getInstrumentBars({
        symbol: instrument,
        range: "5d",
        isGlobal: Boolean(cfg?.isGlobal),
        groww: { symbol: instrument, range: "5d", minutes: 5 },
      });
      const candles = barRes?.bars;
      if (!candles || candles.length < MIN_BARS) {
        return this.unavailable(
          instrument,
          `Only ${candles?.length ?? 0} real candles available from active Market Data Provider (need ${MIN_BARS})`,
        );
      }
      const trimmedCandles = candles.slice(-300);
      const bars: WorkstationBar[] = trimmedCandles.map((c) => ({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      }));
      const source: CandleResult["source"] =
        barRes.source === "upstox"
          ? "UPSTOX_5M"
          : barRes.source === "custom_rest"
            ? "CUSTOM_5M"
            : "GROWW_5M";

      return {
        instrument,
        bars,
        source,
        lastBarAtMs: bars[bars.length - 1].time * 1000,
        fetchedAtMs: this.now(),
      };
    } catch (e) {
      return this.unavailable(instrument, e instanceof Error ? e.message : "Candle fetch failed");
    }
  }
}

export const candleDataService = new CandleDataService();
subscribeMarketDataReconnect(() => {
  candleDataService.clear();
});
