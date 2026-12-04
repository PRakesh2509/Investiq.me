/**
 * Authorized Groww Market Data REST client for Quotes, LTP, OHLC, Expiries, Option Chains,
 * and V2 Historical Candles (`/v1/historical/candles`).
 *
 * Strictly enforces `assertAllowedGrowwEndpoint(...)` on EVERY request so zero personal
 * account, portfolio, holdings, funds, profile, margin, or order endpoints can ever be called.
 */

import { assertAllowedGrowwEndpoint } from "./groww-allowlist.ts";
import {
  ensureGrowwCredentialsLoaded,
  generateAndValidateGrowwToken,
  getGrowwCredentialsInternal,
  recordGrowwFailure,
  recordGrowwMarketDataSuccess,
} from "./groww-token-store.server.ts";

export interface GrowwNormalizedQuote {
  symbol: string;
  price: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  volume: number;
  change: number;
  changePct: number;
  oi?: number;
  high52?: number;
  low52?: number;
  bid?: number;
  ask?: number;
  exchange: "NSE" | "BSE";
  timestampMs: number;
}

export interface GrowwCandlePoint {
  t: number; // epoch ms
  price: number; // close
  open: number;
  high: number;
  low: number;
  volume: number;
}

const INDEX_EXCHANGE: Record<string, { exchange: "NSE" | "BSE"; tradingSymbol: string; growwSymbol: string }> = {
  NIFTY: { exchange: "NSE", tradingSymbol: "NIFTY", growwSymbol: "NSE-NIFTY" },
  "NIFTY 50": { exchange: "NSE", tradingSymbol: "NIFTY", growwSymbol: "NSE-NIFTY" },
  NIFTY50: { exchange: "NSE", tradingSymbol: "NIFTY", growwSymbol: "NSE-NIFTY" },
  BANKNIFTY: { exchange: "NSE", tradingSymbol: "BANKNIFTY", growwSymbol: "NSE-BANKNIFTY" },
  "BANK NIFTY": { exchange: "NSE", tradingSymbol: "BANKNIFTY", growwSymbol: "NSE-BANKNIFTY" },
  "NIFTY BANK": { exchange: "NSE", tradingSymbol: "BANKNIFTY", growwSymbol: "NSE-BANKNIFTY" },
  FINNIFTY: { exchange: "NSE", tradingSymbol: "FINNIFTY", growwSymbol: "NSE-FINNIFTY" },
  "FIN NIFTY": { exchange: "NSE", tradingSymbol: "FINNIFTY", growwSymbol: "NSE-FINNIFTY" },
  MIDCPNIFTY: { exchange: "NSE", tradingSymbol: "MIDCPNIFTY", growwSymbol: "NSE-MIDCPNIFTY" },
  "MIDCAP NIFTY": { exchange: "NSE", tradingSymbol: "MIDCPNIFTY", growwSymbol: "NSE-MIDCPNIFTY" },
  SENSEX: { exchange: "BSE", tradingSymbol: "SENSEX", growwSymbol: "BSE-SENSEX" },
};

export function toCleanGrowwSymbol(raw: string): string {
  const s = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/^\^/, "")
    .replace(/\.NS$/i, "")
    .replace(/\.BO$/i, "");
  return INDEX_EXCHANGE[s]?.tradingSymbol ?? s;
}

export function resolveGrowwSymbolMeta(
  raw: string,
  exchangeOverride?: "NSE" | "BSE",
): { exchange: "NSE" | "BSE"; tradingSymbol: string; growwSymbol: string } {
  const up = String(raw || "").trim().toUpperCase().replace(/\.NS$/i, "").replace(/\.BO$/i, "");
  if (INDEX_EXCHANGE[up]) return INDEX_EXCHANGE[up];
  const ex = exchangeOverride ?? (String(raw).toUpperCase().endsWith(".BO") ? "BSE" : "NSE");
  const clean = up.replace(/-EQ$/, "");
  return {
    exchange: ex,
    tradingSymbol: clean,
    growwSymbol: `${ex}-${clean}`,
  };
}

async function resolveActiveAccessToken(): Promise<string | null> {
  await ensureGrowwCredentialsLoaded();
  const creds = getGrowwCredentialsInternal();
  if (!creds) return null;
  if (creds.accessToken) return creds.accessToken;
  const minted = await generateAndValidateGrowwToken({
    apiKey: creds.apiKey,
    apiSecret: creds.apiSecret,
    totpSecret: creds.totpSecret,
  });
  return minted.ok ? (getGrowwCredentialsInternal()?.accessToken ?? null) : null;
}

export async function growwApiGetJson<T = Record<string, unknown>>(
  fullUrl: string,
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const safeUrl = assertAllowedGrowwEndpoint(fullUrl);
  const token = await resolveActiveAccessToken();
  if (!token) {
    return { ok: false, status: 401, data: null, error: "Groww Market Data credentials not connected" };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(safeUrl, {
        headers: {
          "x-request-id": crypto.randomUUID(),
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "x-api-version": "1.0",
          "x-client-id": "growwapi",
          "x-client-platform": "growwapi-python-client",
          "x-client-platform-version": "1.5.0",
        },
      });
      const json = (await res.json().catch(() => null)) as
        | (T & { status?: string; payload?: T; error?: { displayMessage?: string; message?: string } })
        | null;

      if (!res.ok || json?.status === "FAILURE") {
        const msg =
          json?.error?.displayMessage ||
          json?.error?.message ||
          `Groww API HTTP ${res.status}`;
        if (res.status === 401 || res.status === 403) {
          recordGrowwFailure(msg, res.status);
          return { ok: false, status: res.status, data: null, error: msg };
        }
        if (res.status >= 500 && attempt === 0) continue;
        return { ok: false, status: res.status, data: null, error: msg };
      }

      recordGrowwMarketDataSuccess();
      const unwrapped = (json && "payload" in json && json.payload ? json.payload : json) as T;
      return { ok: true, status: res.status, data: unwrapped };
    } catch (e) {
      if (attempt === 1) {
        return {
          ok: false,
          status: 502,
          data: null,
          error: e instanceof Error ? e.message : "Groww network error",
        };
      }
    }
  }
  return { ok: false, status: 502, data: null, error: "Groww request failed" };
}

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

export async function fetchGrowwQuote(
  symbol: string,
  exchangeOverride?: "NSE" | "BSE",
  segment: "CASH" | "FNO" = "CASH",
): Promise<GrowwNormalizedQuote | null> {
  const meta = resolveGrowwSymbolMeta(symbol, exchangeOverride);
  const qs = new URLSearchParams({
    exchange: meta.exchange,
    segment,
    trading_symbol: meta.tradingSymbol,
  });
  const res = await growwApiGetJson<Record<string, unknown>>(
    `https://api.groww.in/v1/live-data/quote?${qs.toString()}`,
  );
  if (!res.ok || !res.data) return null;

  const r = res.data;
  const ohlc = (typeof r.ohlc === "object" && r.ohlc !== null ? r.ohlc : {}) as Record<string, unknown>;
  const depth = (typeof r.depth === "object" && r.depth !== null ? r.depth : {}) as {
    buy?: Array<{ price?: unknown }>;
    sell?: Array<{ price?: unknown }>;
  };
  const price = num(r.last_price ?? r.ltp ?? ohlc.close);
  if (!(price > 0)) return null;

  const open = num(ohlc.open || price);
  const high = num(ohlc.high || price);
  const low = num(ohlc.low || price);
  if (high > 0 && low > 0 && high < low) return null;

  const prevClose = num(ohlc.close || r.close || price);
  const change = prevClose > 0 ? +(price - prevClose).toFixed(2) : num(r.day_change);
  const changePct =
    prevClose > 0
      ? +(((price - prevClose) / prevClose) * 100).toFixed(2)
      : num(r.day_change_perc);
  const bid = num(depth.buy?.[0]?.price) || undefined;
  const ask = num(depth.sell?.[0]?.price) || undefined;
  if (bid && ask && bid > ask) return null;

  return {
    symbol: meta.tradingSymbol,
    price,
    open,
    high,
    low,
    prevClose,
    volume: num(r.volume),
    change,
    changePct,
    oi: num(r.open_interest ?? r.oi) || undefined,
    high52: num(r.week_52_high) || undefined,
    low52: num(r.week_52_low) || undefined,
    bid,
    ask,
    exchange: meta.exchange,
    timestampMs: Date.now(),
  };
}

export async function fetchGrowwQuotes(
  symbols: string[],
  segment: "CASH" | "FNO" = "CASH",
): Promise<Array<GrowwNormalizedQuote | null>> {
  if (!symbols.length) return [];
  const metas = symbols.map((s) => resolveGrowwSymbolMeta(s));
  const byKey = new Map<string, GrowwNormalizedQuote>();

  // Groww /v1/live-data/ohlc supports up to 50 exchange_symbols per request
  for (let i = 0; i < metas.length; i += 50) {
    const chunk = metas.slice(i, i + 50);
    const paramList = chunk.map((m) => `${m.exchange}_${m.tradingSymbol}`).join(",");
    const qs = new URLSearchParams({ segment, exchange_symbols: paramList });
    const [ltpRes, ohlcRes] = await Promise.all([
      growwApiGetJson<Record<string, unknown>>(`https://api.groww.in/v1/live-data/ltp?${qs.toString()}`),
      growwApiGetJson<Record<string, unknown>>(`https://api.groww.in/v1/live-data/ohlc?${qs.toString()}`),
    ]);

    for (const m of chunk) {
      const key = `${m.exchange}_${m.tradingSymbol}`;
      const ltpRaw = ltpRes.ok && ltpRes.data ? ltpRes.data[key] : undefined;
      const ohlcRaw = ohlcRes.ok && ohlcRes.data ? ohlcRes.data[key] : undefined;
      const ohlcObj =
        typeof ohlcRaw === "object" && ohlcRaw !== null
          ? ((ohlcRaw as { ohlc?: Record<string, unknown> }).ohlc ?? (ohlcRaw as Record<string, unknown>))
          : {};
      const ltp = num(
        typeof ltpRaw === "object" && ltpRaw !== null
          ? (ltpRaw as { ltp?: unknown }).ltp
          : ltpRaw,
      ) || num(ohlcObj.close);

      if (!(ltp > 0)) continue;
      const prevClose = num(ohlcObj.close || ltp);
      const open = num(ohlcObj.open || ltp);
      const high = num(ohlcObj.high || ltp);
      const low = num(ohlcObj.low || ltp);
      if (high > 0 && low > 0 && high < low) continue;

      byKey.set(key, {
        symbol: m.tradingSymbol,
        price: ltp,
        open,
        high,
        low,
        prevClose,
        volume: 0,
        change: +(ltp - prevClose).toFixed(2),
        changePct: prevClose > 0 ? +(((ltp - prevClose) / prevClose) * 100).toFixed(2) : 0,
        exchange: m.exchange,
        timestampMs: Date.now(),
      });
    }
  }

  return metas.map((m) => byKey.get(`${m.exchange}_${m.tradingSymbol}`) ?? null);
}

const INTERVAL_TO_V2: Record<string, string> = {
  "1": "1minute",
  "1m": "1minute",
  "5": "5minute",
  "5m": "5minute",
  "15": "15minute",
  "15m": "15minute",
  "30": "30minute",
  "30m": "30minute",
  "60": "1hour",
  "1h": "1hour",
  "1d": "1day",
  D: "1day",
};

function fmtGrowwDateTimeIst(ms: number): string {
  const ist = new Date(ms + 5.5 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())} ${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())}:${pad(ist.getUTCSeconds())}`;
}

export async function fetchGrowwChartCandles(
  symbol: string,
  range: string = "5d",
  intervalMinutes: number = 5,
): Promise<GrowwCandlePoint[] | null> {
  const meta = resolveGrowwSymbolMeta(symbol);
  const daysMap: Record<string, number> = { "1d": 1, "5d": 5, "1mo": 30, "3mo": 90, "6mo": 180, "1y": 365 };
  const days = daysMap[range] ?? 5;
  const endMs = Date.now();
  const startMs = endMs - days * 86_400_000;
  const candleInterval =
    intervalMinutes >= 1440
      ? "1day"
      : INTERVAL_TO_V2[String(intervalMinutes)] ?? "5minute";

  const qs = new URLSearchParams({
    exchange: meta.exchange,
    segment: "CASH",
    groww_symbol: meta.growwSymbol,
    start_time: fmtGrowwDateTimeIst(startMs),
    end_time: fmtGrowwDateTimeIst(endMs),
    candle_interval: candleInterval,
  });

  const res = await growwApiGetJson<{ candles?: unknown[] }>(
    `https://api.groww.in/v1/historical/candles?${qs.toString()}`,
  );
  if (!res.ok || !res.data || !Array.isArray(res.data.candles)) return null;

  const out: GrowwCandlePoint[] = [];
  for (const row of res.data.candles) {
    if (Array.isArray(row) && row.length >= 6) {
      const rawTs = Number(row[0]);
      const t = rawTs > 1e11 ? rawTs : rawTs * 1000;
      const o = num(row[1]);
      const h = num(row[2]);
      const l = num(row[3]);
      const c = num(row[4]);
      const v = num(row[5]);
      if (t > 0 && c > 0 && h >= l) {
        out.push({ t, open: o || c, high: h || c, low: l || c, price: c, volume: v });
      }
    }
  }
  out.sort((a, b) => a.t - b.t);
  return out.length > 0 ? out : null;
}

export async function fetchGrowwDailyCloses(symbol: string, days = 40): Promise<number[]> {
  const range = days > 90 ? "6mo" : days > 30 ? "3mo" : "1mo";
  const candles = await fetchGrowwChartCandles(symbol, range, 1440);
  if (!candles) return [];
  return candles.map((c) => c.price);
}
