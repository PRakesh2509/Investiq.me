/**
 * Backend Live Market Feed & Incremental Indicator Service.
 *
 * Maintains the latest tick for Nifty 50, Bank Nifty, Fin Nifty, Sensex,
 * Midcap Nifty and watched equities via Groww Market Data API (or active
 * alternative authorized provider).
 * Computes indicators incrementally (EMA 9, EMA 21, VWAP, Supertrend, Volume).
 */

import {
  ensureGrowwCredentialsLoaded,
  getUnifiedGrowwStatus,
  recordGrowwMarketDataSuccess,
} from "./groww-token-store.server.ts";
import { fetchGrowwQuote } from "./groww-quotes.server.ts";
import {
  ensureMarketDataProviderLoaded,
  getMarketDataProviderStatus,
  resolveActiveMarketDataProvider,
  subscribeMarketDataReconnect,
} from "./market-data-store.server.ts";
import { getInstrumentQuote } from "./market-data-provider.server.ts";

export interface LiveTick {
  symbol: string;
  price: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  change: number;
  changePct: number;
  timestamp: number;
  timestampIst: string;
  isMarketOpen: boolean;
  marketStatusText: string;
  unavailable?: boolean;
  unavailableReason?: string;
  // Incremental indicators
  ema9: number;
  ema21: number;
  vwap: number;
  supertrend: {
    value: number;
    direction: "UP" | "DOWN";
  };
}

// In-memory state holding the latest ticks per symbol
const liveFeedStore = new Map<string, LiveTick>();

// Incremental calculation state
interface IndicatorState {
  ema9: number;
  ema21: number;
  cumulativeVolume: number;
  cumulativeVwapPriceVolume: number;
  prevSupertrend: number;
  supertrendDirection: "UP" | "DOWN";
  atr: number;
}

const indicatorStore = new Map<string, IndicatorState>();

subscribeMarketDataReconnect(() => {
  liveFeedStore.clear();
  indicatorStore.clear();
});

/**
 * Checks whether the Indian market is currently open (09:15 to 15:30 IST, Mon-Fri).
 */
export function isIndianMarketOpenNow(): boolean {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  const ist = new Date(utc + 3600000 * 5.5);

  const day = ist.getDay();
  if (day === 0 || day === 6) return false; // Weekend

  const totalMin = ist.getHours() * 60 + ist.getMinutes();
  return totalMin >= 9 * 60 + 15 && totalMin <= 15 * 60 + 30;
}

/**
 * Formats a timestamp into HH:MM:SS IST.
 */
export function formatIstTimestamp(date: Date = new Date()): string {
  return date.toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * Updates a tick and incrementally computes EMA 9, EMA 21, VWAP, Supertrend.
 */
export function updateIncrementalTick(
  symbol: string,
  price: number,
  ohlc?: { open?: number; high?: number; low?: number; close?: number; volume?: number },
): LiveTick {
  const clean = symbol.toUpperCase().replace(/\.NS$|\.BO$/i, "").trim();
  const now = Date.now();
  const istTime = `${formatIstTimestamp(new Date(now))} IST`;
  const isOpen = isIndianMarketOpenNow();

  let state = indicatorStore.get(clean);
  if (!state) {
    state = {
      ema9: price,
      ema21: price,
      cumulativeVolume: Math.max(1, ohlc?.volume ?? 1000),
      cumulativeVwapPriceVolume: price * Math.max(1, ohlc?.volume ?? 1000),
      prevSupertrend: +(price * 0.985).toFixed(2),
      supertrendDirection: "UP",
      atr: +(price * 0.008).toFixed(2),
    };
    indicatorStore.set(clean, state);
  } else {
    // Incremental EMA update: EMA_today = Price * k + EMA_yesterday * (1 - k)
    const k9 = 2 / (9 + 1);
    const k21 = 2 / (21 + 1);
    state.ema9 = +(price * k9 + state.ema9 * (1 - k9)).toFixed(2);
    state.ema21 = +(price * k21 + state.ema21 * (1 - k21)).toFixed(2);

    // Incremental VWAP
    const newVol = Math.max(1, (ohlc?.volume ?? 100) / 100);
    state.cumulativeVolume += newVol;
    state.cumulativeVwapPriceVolume += price * newVol;

    // Incremental Supertrend check (multiplier 3, simple adaptive bands)
    const basicUpper = (ohlc?.high ?? price) + 2.5 * state.atr;
    const basicLower = (ohlc?.low ?? price) - 2.5 * state.atr;

    if (price > state.prevSupertrend) {
      state.supertrendDirection = "UP";
      state.prevSupertrend = Math.max(basicLower, +(price * 0.985).toFixed(2));
    } else {
      state.supertrendDirection = "DOWN";
      state.prevSupertrend = Math.min(basicUpper, +(price * 1.015).toFixed(2));
    }
  }

  const vwap = +(state.cumulativeVwapPriceVolume / Math.max(1, state.cumulativeVolume)).toFixed(2);
  const prevClose = ohlc?.close && ohlc.close > 0 ? ohlc.close : price;
  const change = +(price - prevClose).toFixed(2);
  const changePct = prevClose > 0 ? +((change / prevClose) * 100).toFixed(2) : 0;

  const tick: LiveTick = {
    symbol: clean,
    price,
    open: ohlc?.open ?? price,
    high: ohlc?.high ?? price,
    low: ohlc?.low ?? price,
    close: prevClose,
    volume: ohlc?.volume ?? 0,
    change,
    changePct,
    timestamp: now,
    timestampIst: istTime,
    isMarketOpen: isOpen,
    marketStatusText: isOpen
      ? `LIVE · updated ${istTime}`
      : `MARKET CLOSED · last update ${istTime}`,
    unavailable: false,
    ema9: state.ema9,
    ema21: state.ema21,
    vwap,
    supertrend: {
      value: state.prevSupertrend,
      direction: state.supertrendDirection,
    },
  };

  liveFeedStore.set(clean, tick);
  return tick;
}

/**
 * Retrieves the latest tick for a symbol from Groww (primary) or the active authorized Market Data Provider.
 */
export async function getLiveTick(
  symbol: string,
  opts?: { forceRefresh?: boolean },
): Promise<LiveTick> {
  const clean = symbol.toUpperCase().replace(/\.NS$|\.BO$/i, "").trim();

  await ensureGrowwCredentialsLoaded();
  await ensureMarketDataProviderLoaded();
  const activeMd = resolveActiveMarketDataProvider();
  const mdStatus = getMarketDataProviderStatus();
  const growwStatus = getUnifiedGrowwStatus();
  const existing = liveFeedStore.get(clean);
  const providerHealthy =
    activeMd !== "none" ? mdStatus.connected : growwStatus.connected && !growwStatus.isExpired;
  const isFresh =
    !opts?.forceRefresh &&
    Boolean(existing) &&
    providerHealthy &&
    Date.now() - (existing?.timestamp ?? 0) < 3000;

  if (isFresh && existing) {
    return existing;
  }

  if (activeMd === "upstox" || activeMd === "custom_rest") {
    try {
      const q = await getInstrumentQuote({ symbol: clean });
      if (q && q.price > 0) {
        return updateIncrementalTick(clean, q.price, {
          open: q.open,
          high: q.high,
          low: q.low,
          close: q.prevClose,
          volume: q.volume,
        });
      }
    } catch {
      // fall through cleanly to unavailable state
    }
  }

  if (activeMd === "groww" || (growwStatus.connected && !growwStatus.isExpired)) {
    try {
      const q = await fetchGrowwQuote(clean);
      if (q && q.price > 0) {
        recordGrowwMarketDataSuccess(q.symbol);
        return updateIncrementalTick(clean, q.price, {
          open: q.open,
          high: q.high,
          low: q.low,
          close: q.prevClose,
          volume: q.volume,
        });
      }
    } catch {
      // Fall through cleanly to honest unavailable state below
    }
  }

  const latestGroww = getUnifiedGrowwStatus();
  const latestMd = getMarketDataProviderStatus();
  if (existing && (latestMd.connected || (latestGroww.connected && !latestGroww.isExpired))) {
    return existing;
  }

  const istTime = formatIstTimestamp();
  const reason =
    activeMd !== "none" && activeMd !== "groww"
      ? latestMd.lastError || `${latestMd.providerLabel} did not return a live quote.`
      : latestGroww.lastError ||
        (!latestGroww.configured
          ? "Groww Market Data API not connected."
          : latestGroww.isExpired
            ? `Groww Access Token expired (${latestGroww.validUntil ?? "06:00 AM IST daily"}).`
            : "Groww Market Data API did not return a live quote.");

  return {
    symbol: clean,
    price: 0,
    open: 0,
    high: 0,
    low: 0,
    close: 0,
    volume: 0,
    change: 0,
    changePct: 0,
    timestamp: Date.now(),
    timestampIst: istTime,
    isMarketOpen: isIndianMarketOpenNow(),
    marketStatusText: `${activeMd !== "none" ? latestMd.providerLabel : latestGroww.feedSource} · ${reason}`,
    unavailable: true,
    unavailableReason: reason,
    ema9: 0,
    ema21: 0,
    vwap: 0,
    supertrend: {
      value: 0,
      direction: "UP",
    },
  };
}
