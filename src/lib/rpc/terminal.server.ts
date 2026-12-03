import { createServerFn } from "../server-fn.server.ts";
import { z } from "zod";
import { aggregateBars, getInstrumentBars } from "../market-data-provider.server.ts";
import { isValidSymbol, type FreshnessStatus } from "../provider-utils.ts";

export interface Bar {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface TfConfig {
  interval: string;
  range: string;
  factor?: number;
  growwRange?: string;
  growwMinutes?: number;
}

const TF_MAP: Record<string, TfConfig> = {
  "1M": { interval: "1m", range: "1d", growwRange: "1d", growwMinutes: 1 },
  "3M": { interval: "1m", range: "2d", factor: 3 },
  "5M": { interval: "5m", range: "5d", growwRange: "5d", growwMinutes: 5 },
  "15M": { interval: "15m", range: "1mo", growwRange: "5d", growwMinutes: 15 },
  "30M": { interval: "30m", range: "1mo", growwRange: "5d", growwMinutes: 30 },
  "1H": { interval: "60m", range: "3mo", growwRange: "1mo", growwMinutes: 60 },
  "4H": { interval: "60m", range: "1y", factor: 4 },
  "1D": { interval: "1d", range: "2y", growwRange: "1y", growwMinutes: 1440 },
};

/** Provenance returned alongside the bars so the UI can badge them. */
interface BarsProvenance {
  isSimulated: boolean;
  dataSource: string;
  freshnessStatus: FreshnessStatus;
  asOf?: number;
}

export const getBars = createServerFn({ method: "GET" })
  .validator((d) =>
    z
      .object({
        symbol: z.string().min(1).max(32).refine(isValidSymbol, { message: "Invalid symbol" }),
        timeframe: z.enum(["1M", "3M", "5M", "15M", "30M", "1H", "4H", "1D"]).default("5M"),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const isIndian =
      data.symbol.startsWith("^NSE") ||
      data.symbol.includes("NIFTY") ||
      data.symbol.includes("SENSEX") ||
      data.symbol.endsWith(".NS");
    const tf = TF_MAP[data.timeframe] ?? TF_MAP["5M"];
    const cleanSym = data.symbol.replace(/\^/g, "").replace(/\.NS$/i, "");

    const result = await getInstrumentBars({
      symbol: cleanSym,
      interval: tf.interval,
      range: tf.range,
      isGlobal: !isIndian,
      groww: { symbol: cleanSym, range: tf.growwRange || tf.range, minutes: tf.growwMinutes },
    });

    if (!result || result.bars.length === 0) {
      return { ok: false as const, error: "no market data available" };
    }

    const provenance: BarsProvenance = {
      isSimulated: false,
      dataSource: result.source,
      freshnessStatus: result.freshnessStatus,
      asOf: result.asOfMs,
    };
    const bars: Bar[] = tf.factor ? aggregateBars(result.bars, tf.factor) : result.bars;
    const last = bars[bars.length - 1];
    return {
      ok: true as const,
      bars,
      price: result.source === "groww" ? (last?.close ?? 0) : result.price,
      prevClose: result.prevClose,
      currency: result.currency,
      source: (result.source === "groww" ? "groww" : "feed") as "groww" | "feed",
      ...provenance,
    };
  });
