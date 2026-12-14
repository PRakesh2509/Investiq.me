/**
 * Defensive parsers (zod) for upstream market-data payloads.
 *
 * Every parser takes `unknown` and returns either a normalised structure or null. None of them
 * throw. Like provider-utils.ts this file is pure so it can run under `node --test`.
 */
import { z } from "zod";

/** number | numeric string | null | undefined -> number | undefined (never NaN). */
const optNum = z
  .preprocess((v) => {
    if (v === null || v === undefined || v === "") return undefined;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : undefined;
  }, z.number().optional())
  .catch(undefined);

const optStr = z.string().optional().catch(undefined);
const nullableNumArray = z.array(z.number().nullable().catch(null)).optional().catch(undefined);

/** `{ raw: 1.2, fmt: "1.2" }` | number | string -> number (0 when absent). */
export function rawNum(o: unknown): number {
  if (typeof o === "number") return Number.isFinite(o) ? o : 0;
  if (typeof o === "string") {
    const n = Number(o);
    return Number.isFinite(n) ? n : 0;
  }
  if (typeof o === "object" && o !== null && "raw" in o) return rawNum((o as { raw: unknown }).raw);
  return 0;
}

export function rawFmt(o: unknown): string {
  if (typeof o === "object" && o !== null && "fmt" in o) {
    const f = (o as { fmt: unknown }).fmt;
    return typeof f === "string" ? f : "";
  }
  return typeof o === "string" || typeof o === "number" ? String(o) : "";
}

/* ----------------------------------------------------------------------------------------- */
/* Market OHLC & Candlestick Aggregation                                                     */
/* ----------------------------------------------------------------------------------------- */

export interface OhlcBar {
  /** unix seconds */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Collapse every `factor` consecutive bars into one (OHLCV aggregation). */
export function aggregateBars(bars: OhlcBar[], factor: number): OhlcBar[] {
  if (factor <= 1) return bars;
  const out: OhlcBar[] = [];
  for (let i = 0; i < bars.length; i += factor) {
    const chunk = bars.slice(i, i + factor);
    if (chunk.length === 0) continue;
    out.push({
      time: chunk[0].time,
      open: chunk[0].open,
      high: Math.max(...chunk.map((b) => b.high)),
      low: Math.min(...chunk.map((b) => b.low)),
      close: chunk[chunk.length - 1].close,
      volume: chunk.reduce((s, b) => s + b.volume, 0),
    });
  }
  return out;
}

export interface ChartData {
  bars: OhlcBar[];
  points: Array<{ time: number; close: number; volume: number }>;
}

/* ----------------------------------------------------------------------------------------- */
/* Normalized Chain Interfaces & Upstox Candles Parsers                                      */
/* ----------------------------------------------------------------------------------------- */

export interface UpstoxCandlePoint {
  /** epoch ms */
  t: number;
  price: number;
  volume: number;
  open: number;
  high: number;
  low: number;
}

const UpstoxCandleEnvelope = z.object({
  data: z
    .object({
      candles: z.array(z.array(z.unknown())).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  candles: z.array(z.array(z.unknown())).optional().catch(undefined),
});

export function parseUpstoxCandles(json: unknown): UpstoxCandlePoint[] {
  const env = UpstoxCandleEnvelope.safeParse(json);
  const rawCandles = env.success ? (env.data.data?.candles ?? env.data.candles) : undefined;
  if (!rawCandles) return [];
  const out: UpstoxCandlePoint[] = [];
  for (const row of rawCandles) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const rawTs = row[0];
    const tMs =
      typeof rawTs === "number" ? (rawTs > 1e11 ? rawTs : rawTs * 1000) : Date.parse(String(rawTs));
    const o = Number(row[1]);
    const h = Number(row[2]);
    const l = Number(row[3]);
    const c = Number(row[4]);
    const v = Number(row[5] ?? 0);
    if (!Number.isFinite(tMs) || !Number.isFinite(c) || c <= 0) continue;
    out.push({
      t: tMs,
      open: Number.isFinite(o) && o > 0 ? o : c,
      high: Number.isFinite(h) && h > 0 ? h : c,
      low: Number.isFinite(l) && l > 0 ? l : c,
      price: c,
      volume: Number.isFinite(v) && v >= 0 ? v : 0,
    });
  }
  return out;
}

export interface ParsedChainLeg {
  ltp?: number;
  oi?: number;
  prevOi?: number;
  volume?: number;
  iv?: number;
  bid?: number;
  bidQty?: number;
  ask?: number;
  askQty?: number;
  delta?: number;
  gamma?: number;
  theta?: number;
  vega?: number;
  rho?: number;
}

export interface ParsedChainRow {
  strike: number;
  ce: ParsedChainLeg;
  pe: ParsedChainLeg;
}

/* ----------------------------------------------------------------------------------------- */
/* CBOE delayed quotes (global index option chains)                                          */
/* ----------------------------------------------------------------------------------------- */

export interface ParsedGlobalOption {
  expiry: string; // YYYY-MM-DD
  type: "CE" | "PE";
  strike: number;
  leg: ParsedChainLeg;
}

export interface ParsedGlobalChain {
  spot?: number;
  /** ms epoch of the feed timestamp when provided */
  timestampMs?: number;
  options: ParsedGlobalOption[];
}

const CboeOptionSchema = z
  .object({
    option: z.string(),
    bid: optNum,
    bid_size: optNum,
    ask: optNum,
    ask_size: optNum,
    iv: optNum,
    open_interest: optNum,
    volume: optNum,
    delta: optNum,
    gamma: optNum,
    theta: optNum,
    vega: optNum,
    last_trade_price: optNum,
    prev_day_close: optNum,
  })
  .passthrough();

const CboeEnvelope = z.object({
  timestamp: optStr,
  data: z.object({
    current_price: optNum,
    close: optNum,
    options: z.array(z.unknown()),
  }),
});

const OCC_RE = /^(.+?)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

export function parseOccSymbol(
  sym: string,
): { expiry: string; type: "CE" | "PE"; strike: number } | null {
  const m = OCC_RE.exec(sym.trim());
  if (!m) return null;
  const [, , yy, mm, dd, cp, strikeRaw] = m;
  const expiry = `20${yy}-${mm}-${dd}`;
  const strike = Number(strikeRaw) / 1000;
  if (!Number.isFinite(strike) || strike <= 0) return null;
  return { expiry, type: cp === "C" ? "CE" : "PE", strike };
}

export function parseCboeChain(json: unknown): ParsedGlobalChain | null {
  const env = CboeEnvelope.safeParse(json);
  if (!env.success) return null;
  const options: ParsedGlobalOption[] = [];
  for (const raw of env.data.data.options) {
    const p = CboeOptionSchema.safeParse(raw);
    if (!p.success) continue;
    const occ = parseOccSymbol(p.data.option);
    if (!occ) continue;
    const o = p.data;
    options.push({
      expiry: occ.expiry,
      type: occ.type,
      strike: occ.strike,
      leg: {
        ltp: o.last_trade_price,
        oi: o.open_interest,
        volume: o.volume,
        iv: o.iv !== undefined ? o.iv * 100 : undefined, // CBOE reports IV as a fraction
        bid: o.bid,
        bidQty: o.bid_size,
        ask: o.ask,
        askQty: o.ask_size,
        delta: o.delta,
        gamma: o.gamma,
        theta: o.theta,
        vega: o.vega,
      },
    });
  }
  if (options.length === 0) return null;
  const ts = env.data.timestamp ? Date.parse(env.data.timestamp.replace(" ", "T") + "Z") : NaN;
  return {
    spot: env.data.data.current_price ?? env.data.data.close,
    timestampMs: Number.isFinite(ts) ? ts : undefined,
    options,
  };
}

export interface ParsedGlobalChainText extends ParsedGlobalChain {
  /** Every expiry present in the payload (YYYY-MM-DD, ascending). */
  expiries: string[];
  /** The expiry the `options` array was extracted for. */
  expiry?: string;
}

/**
 * Memory-friendly CBOE parser. The delayed-quote file for SPX is >10 MB / ~30k contracts, so it is
 * scanned as text and only the contracts of ONE expiry (within +/- `windowPct` of spot) are
 * JSON-parsed.
 *
 * `pickExpiry` receives the sorted expiry list and returns the one to extract.
 */
export function parseCboeChainText(
  text: string,
  pickExpiry: (expiries: string[]) => string | undefined,
  windowPct = 0.12,
): ParsedGlobalChainText | null {
  const expirySet = new Set<string>();
  const nameRe = /"option"\s*:\s*"[A-Z]+(\d{2})(\d{2})(\d{2})[CP]/g;
  for (let m = nameRe.exec(text); m !== null; m = nameRe.exec(text)) {
    expirySet.add(`20${m[1]}-${m[2]}-${m[3]}`);
  }
  if (expirySet.size === 0) return null;
  const expiries = [...expirySet].sort();
  const expiry = pickExpiry(expiries);
  if (!expiry) return null;

  const spotMatch = /"current_price"\s*:\s*([0-9.]+)/.exec(text);
  const spot = spotMatch ? Number(spotMatch[1]) : undefined;
  const tsMatch = /"timestamp"\s*:\s*"([^"]+)"/.exec(text);
  const ts = tsMatch ? Date.parse(tsMatch[1].replace(" ", "T") + "Z") : NaN;

  const code = expiry.slice(2).replace(/-/g, "");
  const objRe = new RegExp(String.raw`\{"option"\s*:\s*"[A-Z]+${code}[CP]\d{8}"[^{}]*\}`, "g");
  const options: ParsedGlobalOption[] = [];
  for (let m = objRe.exec(text); m !== null; m = objRe.exec(text)) {
    let raw: unknown;
    try {
      raw = JSON.parse(m[0]);
    } catch {
      continue;
    }
    const p = CboeOptionSchema.safeParse(raw);
    if (!p.success) continue;
    const occ = parseOccSymbol(p.data.option);
    if (!occ) continue;
    if (spot && Math.abs(occ.strike - spot) / spot > windowPct) continue;
    const o = p.data;
    options.push({
      expiry: occ.expiry,
      type: occ.type,
      strike: occ.strike,
      leg: {
        ltp: o.last_trade_price,
        oi: o.open_interest,
        volume: o.volume,
        iv: o.iv !== undefined ? o.iv * 100 : undefined,
        bid: o.bid,
        bidQty: o.bid_size,
        ask: o.ask,
        askQty: o.ask_size,
        delta: o.delta,
        gamma: o.gamma,
        theta: o.theta,
        vega: o.vega,
      },
    });
  }
  if (options.length === 0) return null;
  return { spot, timestampMs: Number.isFinite(ts) ? ts : undefined, options, expiries, expiry };
}

/* ----------------------------------------------------------------------------------------- */
/* Upstox v2                                                                                 */
/* ----------------------------------------------------------------------------------------- */

const UpstoxContractEnvelope = z.object({
  data: z
    .array(
      z
        .object({
          expiry: z.union([z.string(), z.number()]).optional().catch(undefined),
          lot_size: optNum,
          strike_price: optNum,
        })
        .passthrough(),
    )
    .optional()
    .catch(undefined),
});

export function parseUpstoxContractMeta(json: unknown): {
  expiries: string[];
  lotSize: number | null;
} {
  const env = UpstoxContractEnvelope.safeParse(json);
  if (!env.success) return { expiries: [], lotSize: null };
  const set = new Set<string>();
  let lotSize: number | null = null;
  for (const r of env.data.data ?? []) {
    if (r.expiry !== undefined && r.expiry !== "") set.add(String(r.expiry));
    if (lotSize === null && typeof r.lot_size === "number" && r.lot_size > 0) {
      lotSize = Math.round(r.lot_size);
    }
  }
  return { expiries: [...set].sort(), lotSize };
}

export function parseUpstoxExpiries(json: unknown): string[] {
  return parseUpstoxContractMeta(json).expiries;
}

const UpstoxSideSchema = z
  .object({
    instrument_key: optStr,
    market_data: z
      .object({
        ltp: optNum,
        close_price: optNum,
        volume: optNum,
        oi: optNum,
        prev_oi: optNum,
        bid_price: optNum,
        bid_qty: optNum,
        ask_price: optNum,
        ask_qty: optNum,
      })
      .optional()
      .catch(undefined),
    option_greeks: z
      .object({ iv: optNum, delta: optNum, gamma: optNum, theta: optNum, vega: optNum })
      .optional()
      .catch(undefined),
  })
  .optional()
  .catch(undefined);

export type UpstoxSideRaw = NonNullable<z.infer<typeof UpstoxSideSchema>>;

const UpstoxChainEnvelope = z.object({
  data: z
    .array(
      z.object({
        strike_price: optNum,
        underlying_spot_price: optNum,
        call_options: UpstoxSideSchema,
        put_options: UpstoxSideSchema,
      }),
    )
    .optional()
    .catch(undefined),
});

export type UpstoxChainRowRaw = NonNullable<z.infer<typeof UpstoxChainEnvelope>["data"]>[number];

export function parseUpstoxChain(json: unknown): UpstoxChainRowRaw[] {
  const env = UpstoxChainEnvelope.safeParse(json);
  return env.success ? (env.data.data ?? []) : [];
}

const UpstoxSearchEnvelope = z.object({
  data: z
    .array(
      z
        .object({
          instrument_key: optStr,
          trading_symbol: optStr,
          name: optStr,
          segment: optStr,
          instrument_type: optStr,
        })
        .passthrough(),
    )
    .optional()
    .catch(undefined),
});

export function parseUpstoxSearch(json: unknown) {
  const env = UpstoxSearchEnvelope.safeParse(json);
  return env.success ? (env.data.data ?? []) : [];
}

export function parseUpstoxFeedUri(json: unknown): string | null {
  const env = z
    .object({
      data: z
        .object({ authorized_redirect_uri: optStr, authorizedRedirectUri: optStr })
        .optional()
        .catch(undefined),
    })
    .safeParse(json);
  if (!env.success) return null;
  return env.data.data?.authorized_redirect_uri ?? env.data.data?.authorizedRedirectUri ?? null;
}

export function upstoxErrorDetail(json: unknown, fallbackText: string): string {
  const env = z
    .object({
      message: optStr,
      errors: z
        .array(z.object({ message: optStr }))
        .optional()
        .catch(undefined),
    })
    .safeParse(json);
  const detail = env.success ? (env.data.errors?.[0]?.message ?? env.data.message) : undefined;
  return (detail ?? fallbackText).slice(0, 200);
}

/* ----------------------------------------------------------------------------------------- */
/* mfapi.in                                                                                  */
/* ----------------------------------------------------------------------------------------- */

export interface MfApiPayload {
  meta: { scheme_name?: string; fund_house?: string };
  data: Array<{ date: string; nav: string }>;
}

export function parseMfApi(json: unknown): MfApiPayload | null {
  const env = z
    .object({
      meta: z
        .object({ scheme_name: optStr, fund_house: optStr })
        .passthrough()
        .optional()
        .catch(undefined),
      data: z.array(
        z.object({ date: z.string(), nav: z.union([z.string(), z.number()]).transform(String) }),
      ),
    })
    .safeParse(json);
  if (!env.success) return null;
  return { meta: env.data.meta ?? {}, data: env.data.data };
}
