import { useQuery } from "@tanstack/react-query";
import {
  createChart,
  CandlestickSeries,
  HistogramSeries,
  ColorType,
  CrosshairMode,
  type IChartApi,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Calendar,
  ChevronLeft,
  Info,
  Layers,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { useTheme } from "@/context/ThemeContext";
import {
  sliceCandlesForRange,
  type EtfDailyCandle,
  type EtfDetailSnapshot,
  type EtfOrderBook,
  type EtfRangeKey,
} from "@/lib/etfs";

const LIVE_RANGES: readonly EtfRangeKey[] = ["LIVE_1M", "LIVE_5M", "LIVE_15M"];
const HIST_RANGES: readonly EtfRangeKey[] = ["1M", "6M", "1Y", "5Y", "Max"];

const RANGE_LABELS: Record<EtfRangeKey, string> = {
  LIVE_1M: "Live 1m",
  LIVE_5M: "Live 5m",
  LIVE_15M: "Live 15m",
  "1M": "1M",
  "6M": "6M",
  "1Y": "1Y",
  "5Y": "5Y",
  Max: "Max",
};

function timeframeQueryFor(range: EtfRangeKey): string | undefined {
  if (range === "LIVE_1M") return "live_1m";
  if (range === "LIVE_5M") return "live_5m";
  if (range === "LIVE_15M") return "live_15m";
  return undefined;
}

async function fetchEtfDetail(
  isin: string,
  range: EtfRangeKey,
  forceRefresh = false,
): Promise<EtfDetailSnapshot> {
  const qs = new URLSearchParams({ isin });
  const tf = timeframeQueryFor(range);
  if (tf) qs.set("timeframe", tf);
  if (forceRefresh) qs.set("refresh", "1");
  const res = await fetch(`/api/etfs/detail?${qs.toString()}`, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const json = (await res.json().catch(() => null)) as EtfDetailSnapshot | null;
  if (!json) {
    throw new Error(`ETF detail service returned HTTP ${res.status}`);
  }
  return json;
}

function fmtInr(v: number | null | undefined, dp = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `₹${v.toLocaleString("en-IN", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
}

function fmtIstClock(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return (
      new Date(iso).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }) + " IST"
    );
  } catch {
    return iso;
  }
}

function EtfOhlcvChart({
  bars,
  isIntraday,
  theme,
  onHover,
}: {
  bars: EtfDailyCandle[];
  isIntraday: boolean;
  theme: "light" | "dark";
  onHover: (bar: EtfDailyCandle | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);

  const isLight = theme === "light";
  const initialLightRef = useRef(isLight);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const initLight = initialLightRef.current;

    const chart = createChart(el, {
      width: el.clientWidth || 720,
      height: 360,
      layout: {
        background: { type: ColorType.Solid, color: initLight ? "#ffffff" : "#11171d" },
        textColor: initLight ? "#475468" : "#a8b3c2",
      },
      grid: {
        vertLines: { color: initLight ? "rgba(16, 24, 38, 0.08)" : "rgba(255, 255, 255, 0.06)" },
        horzLines: { color: initLight ? "rgba(16, 24, 38, 0.08)" : "rgba(255, 255, 255, 0.06)" },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: {
        borderColor: initLight ? "rgba(16, 24, 38, 0.14)" : "#202830",
      },
      timeScale: {
        borderColor: initLight ? "rgba(16, 24, 38, 0.14)" : "#202830",
        timeVisible: false,
      },
    });

    const candle = chart.addSeries(CandlestickSeries, {
      upColor: initLight ? "#0b8a63" : "#2dd49e",
      downColor: initLight ? "#c43636" : "#ff6b6b",
      borderUpColor: initLight ? "#0b8a63" : "#2dd49e",
      borderDownColor: initLight ? "#c43636" : "#ff6b6b",
      wickUpColor: initLight ? "#0b8a63" : "#2dd49e",
      wickDownColor: initLight ? "#c43636" : "#ff6b6b",
    });

    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume_overlay",
    });
    volume.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    chartRef.current = chart;
    candleSeriesRef.current = candle;
    volumeSeriesRef.current = volume;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          chart.applyOptions({ width: entry.contentRect.width });
        }
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    const candle = candleSeriesRef.current;
    if (!chart || !candle) return;
    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: isLight ? "#ffffff" : "#11171d" },
        textColor: isLight ? "#475468" : "#a8b3c2",
      },
      grid: {
        vertLines: { color: isLight ? "rgba(16, 24, 38, 0.08)" : "rgba(255, 255, 255, 0.06)" },
        horzLines: { color: isLight ? "rgba(16, 24, 38, 0.08)" : "rgba(255, 255, 255, 0.06)" },
      },
      rightPriceScale: {
        borderColor: isLight ? "rgba(16, 24, 38, 0.14)" : "#202830",
      },
      timeScale: {
        borderColor: isLight ? "rgba(16, 24, 38, 0.14)" : "#202830",
        timeVisible: isIntraday,
        secondsVisible: false,
      },
    });
    candle.applyOptions({
      upColor: isLight ? "#0b8a63" : "#2dd49e",
      downColor: isLight ? "#c43636" : "#ff6b6b",
      borderUpColor: isLight ? "#0b8a63" : "#2dd49e",
      borderDownColor: isLight ? "#c43636" : "#ff6b6b",
      wickUpColor: isLight ? "#0b8a63" : "#2dd49e",
      wickDownColor: isLight ? "#c43636" : "#ff6b6b",
    });
  }, [isLight, isIntraday]);

  useEffect(() => {
    const chart = chartRef.current;
    const candle = candleSeriesRef.current;
    const volume = volumeSeriesRef.current;
    if (!chart || !candle || !volume) return;

    const IST_SHIFT_SEC = 19_800;
    const keyMap = new Map<string | number, EtfDailyCandle>();

    const candleData = bars.map((b) => {
      const t: Time = isIntraday ? ((b.time + IST_SHIFT_SEC) as UTCTimestamp) : (b.date as Time);
      keyMap.set(typeof t === "number" ? t : String(t), b);
      return {
        time: t,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      };
    });

    const volumeData = bars.map((b) => {
      const t: Time = isIntraday ? ((b.time + IST_SHIFT_SEC) as UTCTimestamp) : (b.date as Time);
      return {
        time: t,
        value: b.volume,
        color:
          b.close >= b.open
            ? isLight
              ? "rgba(11, 138, 99, 0.28)"
              : "rgba(45, 212, 158, 0.28)"
            : isLight
              ? "rgba(196, 54, 54, 0.28)"
              : "rgba(255, 107, 107, 0.28)",
      };
    });

    candle.setData(candleData);
    volume.setData(volumeData);
    chart.timeScale().fitContent();

    const handler = (param: { time?: Time }) => {
      if (param.time === undefined) {
        onHover(null);
        return;
      }
      const lookupKey = typeof param.time === "number" ? param.time : String(param.time);
      onHover(keyMap.get(lookupKey) ?? null);
    };
    chart.subscribeCrosshairMove(handler);
    return () => {
      chart.unsubscribeCrosshairMove(handler);
    };
  }, [bars, isIntraday, isLight, onHover]);

  return <div ref={containerRef} className="w-full h-[360px]" />;
}

function LiveOrderBlockCard({ orderBook }: { orderBook: EtfOrderBook | null }) {
  if (!orderBook) {
    return (
      <div className="rounded-2xl border border-border bg-surface/60 p-5 shadow-elegant">
        <div className="flex items-center justify-between border-b border-border/70 pb-3">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-primary" />
            <h2 className="font-display text-base font-semibold">
              Live Order Block &amp; Market Depth (Groww Top-5)
            </h2>
          </div>
          <span className="text-xs text-muted-foreground">Depth awaiting market ticks</span>
        </div>
        <p className="mt-4 text-xs text-muted-foreground">
          Order book bids/asks appear when Groww returns live market depth for this ETF.
        </p>
      </div>
    );
  }

  const maxLevelQty = Math.max(
    1,
    ...orderBook.buy.map((b) => b.quantity),
    ...orderBook.sell.map((s) => s.quantity),
  );
  const totalCombined = orderBook.totalBuyQty + orderBook.totalSellQty;
  const buyPct = totalCombined > 0 ? (orderBook.totalBuyQty / totalCombined) * 100 : 50;
  const sellPct = 100 - buyPct;
  const rowsCount = Math.max(5, orderBook.buy.length, orderBook.sell.length);

  return (
    <div className="rounded-2xl border border-border bg-surface/60 p-5 space-y-4 shadow-elegant">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-primary" />
          <h2 className="font-display text-base font-semibold">
            Live Order Block &amp; Market Depth (Groww Top-5)
          </h2>
          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-emerald-400">
            LIVE · {orderBook.exchange}
          </span>
        </div>
        <div className="text-[11px] font-mono text-muted-foreground">
          Updated {fmtIstClock(orderBook.timestampIso)}
        </div>
      </div>

      {/* Execution & Circuit Telemetry */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-xs">
        <div className="rounded-xl border border-border/60 bg-background/50 p-2.5">
          <div className="text-[10px] uppercase text-muted-foreground">Best Bid / Ask</div>
          <div className="mt-1 font-mono font-semibold tabular-nums">
            {fmtInr(orderBook.bestBid)} / {fmtInr(orderBook.bestAsk)}
          </div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-2.5">
          <div className="text-[10px] uppercase text-muted-foreground">Bid-Ask Spread</div>
          <div className="mt-1 font-mono font-semibold tabular-nums">
            {orderBook.spread !== null
              ? `₹${orderBook.spread.toFixed(2)} (${orderBook.spreadPct?.toFixed(2) ?? "—"}%)`
              : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-2.5">
          <div className="text-[10px] uppercase text-muted-foreground">VWAP / Avg Price</div>
          <div className="mt-1 font-mono font-semibold tabular-nums">
            {fmtInr(orderBook.avgPrice)}
          </div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-2.5">
          <div className="text-[10px] uppercase text-muted-foreground">Last Trade Qty</div>
          <div className="mt-1 font-mono font-semibold tabular-nums">
            {orderBook.lastTradeQty !== null ? orderBook.lastTradeQty.toLocaleString("en-IN") : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-2.5">
          <div className="text-[10px] uppercase text-muted-foreground">Circuit Band</div>
          <div className="mt-1 font-mono text-[11px] tabular-nums">
            {fmtInr(orderBook.lowerCircuit)} – {fmtInr(orderBook.upperCircuit)}
          </div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-2.5">
          <div className="text-[10px] uppercase text-muted-foreground">Volume</div>
          <div className="mt-1 font-mono font-semibold tabular-nums">
            {orderBook.volume !== null ? orderBook.volume.toLocaleString("en-IN") : "—"}
          </div>
        </div>
      </div>

      {/* Buy / Sell Imbalance Bar */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-mono tabular-nums">
          <span className="text-success font-semibold">
            Buy Qty: {orderBook.totalBuyQty.toLocaleString("en-IN")} ({buyPct.toFixed(1)}%)
          </span>
          {orderBook.imbalancePct !== null && (
            <span className="text-[11px] text-muted-foreground">
              Imbalance: {orderBook.imbalancePct >= 0 ? "+" : ""}
              {orderBook.imbalancePct.toFixed(1)}%
            </span>
          )}
          <span className="text-destructive font-semibold">
            Sell Qty: {orderBook.totalSellQty.toLocaleString("en-IN")} ({sellPct.toFixed(1)}%)
          </span>
        </div>
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
          <div className="bg-emerald-500 transition-all" style={{ width: `${buyPct}%` }} />
          <div className="bg-rose-500 transition-all" style={{ width: `${sellPct}%` }} />
        </div>
      </div>

      {/* Top 5 Order Book Table */}
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-xs font-mono tabular-nums">
          <thead className="border-b border-border bg-surface/90 text-[10px] uppercase text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left">Bid Qty</th>
              <th className="px-3 py-2 text-right text-success">Bid Price</th>
              <th className="px-3 py-2 text-left text-destructive border-l border-border">
                Ask Price
              </th>
              <th className="px-3 py-2 text-right">Ask Qty</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {Array.from({ length: rowsCount }).map((_, idx) => {
              const bid = orderBook.buy[idx];
              const ask = orderBook.sell[idx];
              const bidBarW = bid ? Math.max(4, Math.round((bid.quantity / maxLevelQty) * 100)) : 0;
              const askBarW = ask ? Math.max(4, Math.round((ask.quantity / maxLevelQty) * 100)) : 0;
              return (
                <tr key={idx}>
                  <td className="relative px-3 py-2 text-left">
                    {bid && (
                      <div
                        className="pointer-events-none absolute inset-y-0 left-0 bg-emerald-500/12"
                        style={{ width: `${bidBarW}%` }}
                      />
                    )}
                    <span className="relative">
                      {bid ? bid.quantity.toLocaleString("en-IN") : "—"}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right font-semibold text-success">
                    {bid ? fmtInr(bid.price) : "—"}
                  </td>
                  <td className="border-l border-border px-3 py-2 text-left font-semibold text-destructive">
                    {ask ? fmtInr(ask.price) : "—"}
                  </td>
                  <td className="relative px-3 py-2 text-right">
                    {ask && (
                      <div
                        className="pointer-events-none absolute inset-y-0 right-0 bg-rose-500/12"
                        style={{ width: `${askBarW}%` }}
                      />
                    )}
                    <span className="relative">
                      {ask ? ask.quantity.toLocaleString("en-IN") : "—"}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function RedirectToEtfDetailFromRoot() {
  const { isin = "" } = useParams<{ isin: string }>();
  return <Navigate to={`/desktop/etfs/${encodeURIComponent(isin)}`} replace />;
}

export default function EtfDetailPage() {
  const { isin = "" } = useParams<{ isin: string }>();
  const { theme } = useTheme();
  const [range, setRange] = useState<EtfRangeKey>("LIVE_5M");
  const [forceNonce, setForceNonce] = useState(0);
  const [hoveredBar, setHoveredBar] = useState<EtfDailyCandle | null>(null);

  const isIntraday = LIVE_RANGES.includes(range);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["etf-detail", isin.toUpperCase(), timeframeQueryFor(range) ?? "daily", forceNonce],
    queryFn: () => fetchEtfDetail(isin, range, forceNonce > 0),
    enabled: Boolean(isin.trim()),
    refetchInterval: 10_000, // Keep live quote, live graph, and live Order Block fresh
    staleTime: 5_000,
  });

  useEffect(() => {
    if (data?.etf) {
      document.title = `${data.etf.symbol} (${data.etf.isin}) — Groww ETF Live · InvestIQ`;
    } else {
      document.title = "ETF Detail — InvestIQ";
    }
  }, [data?.etf]);

  const chartSeries = useMemo(() => {
    if (!data) {
      return {
        bars: [] as EtfDailyCandle[],
        dataAvailableFrom: null,
        rangeClippedByHistory: false,
      };
    }
    if (isIntraday) {
      return {
        bars: data.intradayHistory ?? [],
        dataAvailableFrom: data.dataAvailableFrom,
        rangeClippedByHistory: false,
      };
    }
    const histRange = range as "1M" | "6M" | "1Y" | "5Y" | "Max";
    return sliceCandlesForRange(data.history ?? [], histRange);
  }, [data, isIntraday, range]);

  const latestBar = chartSeries.bars[chartSeries.bars.length - 1] ?? null;
  const activeBar = hoveredBar ?? latestBar;
  const rangeChangePct = useMemo(() => {
    if (chartSeries.bars.length < 2) return null;
    const first = chartSeries.bars[0]!;
    const last = chartSeries.bars[chartSeries.bars.length - 1]!;
    if (!(first.close > 0)) return null;
    return ((last.close - first.close) / first.close) * 100;
  }, [chartSeries.bars]);

  const etf = data?.etf ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/desktop/etfs"
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface/60 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <ChevronLeft className="h-4 w-4" />
          Back to All ETFs
        </Link>

        <button
          type="button"
          onClick={() => {
            setForceNonce((n) => n + 1);
            void refetch();
          }}
          disabled={isFetching}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface/60 px-3 py-1.5 text-xs font-medium hover:bg-accent cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
          Sync Groww Live
        </button>
      </div>

      {isLoading && (
        <div className="space-y-4">
          <div className="h-28 animate-pulse rounded-2xl border border-border bg-surface/60" />
          <div className="h-[420px] animate-pulse rounded-2xl border border-border bg-surface/60" />
        </div>
      )}

      {/* Fail-Closed Groww Token Missing / Rejected State */}
      {!isLoading && (error || data?.status === "GROWW_UNAVAILABLE") && (
        <div className="rounded-2xl border border-destructive/40 bg-destructive/10 p-6 space-y-3">
          <div className="flex items-start gap-3">
            <ShieldAlert className="h-5 w-5 shrink-0 text-destructive mt-0.5" />
            <div className="space-y-1.5">
              <h1 className="font-display text-lg font-semibold text-destructive">
                Groww ETF Market Data Unavailable
              </h1>
              <p className="text-sm text-foreground/90">
                {data?.error ??
                  (error as Error)?.message ??
                  "Groww Access Token is missing or rejected."}
              </p>
              <p className="text-xs text-muted-foreground">
                Live graph, historical candles, and Live Order Block depth require an active Groww
                Access Token with Market Data API permissions in Admin Panel -&gt; API Keys (Groww
                Free Tier ₹0/mo returns HTTP 403 on market-data endpoints).
              </p>
            </div>
          </div>
          <Link
            to="/desktop/admin"
            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/20"
          >
            Open Admin Panel (Connect Groww ETFs)
          </Link>
        </div>
      )}

      {!isLoading && data?.status === "NOT_FOUND" && (
        <div className="rounded-2xl border border-border bg-surface/60 p-6 space-y-2">
          <div className="flex items-center gap-2 text-warning">
            <AlertTriangle className="h-5 w-5" />
            <h1 className="font-display text-lg font-semibold text-foreground">ETF Not Found</h1>
          </div>
          <p className="text-sm text-muted-foreground">{data.error}</p>
        </div>
      )}

      {!isLoading && data?.status === "OK" && etf && (
        <>
          {/* Header Card */}
          <div className="rounded-2xl border border-border bg-surface/60 p-6 shadow-elegant">
            <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md border border-primary/40 bg-primary/10 px-2 py-0.5 font-mono text-xs font-bold text-primary">
                    {etf.symbol}
                  </span>
                  {etf.altSymbol && (
                    <span className="rounded-md border border-border bg-background/70 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                      BSE: {etf.altSymbol}
                    </span>
                  )}
                  <span className="rounded-md border border-border bg-background/70 px-2 py-0.5 font-mono text-xs text-muted-foreground">
                    ISIN: {etf.isin}
                  </span>
                  {etf.exchanges.map((ex) => (
                    <span
                      key={ex}
                      className="rounded-md border border-border bg-background/70 px-2 py-0.5 text-[11px] font-semibold"
                    >
                      {ex}
                    </span>
                  ))}
                  <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                    Groww ETF Feed
                  </span>
                </div>
                <h1 className="font-display text-2xl sm:text-3xl font-semibold text-foreground">
                  {etf.name}
                </h1>
              </div>

              <div className="text-left md:text-right">
                <p className="font-display text-3xl font-bold tabular-nums text-foreground">
                  {fmtInr(etf.lastPrice ?? latestBar?.close ?? null)}
                </p>
                {etf.dayChangePct !== null && etf.dayChange !== null ? (
                  <p
                    className={`mt-1 inline-flex items-center gap-1 text-sm font-semibold tabular-nums ${
                      etf.dayChangePct >= 0 ? "text-success" : "text-destructive"
                    }`}
                  >
                    {etf.dayChangePct >= 0 ? (
                      <ArrowUpRight className="h-4 w-4" />
                    ) : (
                      <ArrowDownRight className="h-4 w-4" />
                    )}
                    {etf.dayChange >= 0 ? "+" : ""}
                    {fmtInr(etf.dayChange).replace("₹", "")} ({etf.dayChangePct >= 0 ? "+" : ""}
                    {etf.dayChangePct.toFixed(2)}%)
                    <span className="ml-1 text-xs font-normal text-muted-foreground">Today</span>
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted-foreground">Day change unavailable</p>
                )}
              </div>
            </div>
          </div>

          {/* Live Intraday & Daily Historical OHLCV Chart Card */}
          <div className="rounded-2xl border border-border bg-surface/60 p-5 space-y-4 shadow-elegant">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-border/70 pb-3">
              <div className="space-y-1">
                <h2 className="font-display text-base font-semibold text-foreground">
                  {isIntraday
                    ? "Live Intraday OHLCV Graph (Groww)"
                    : "Daily Historical OHLCV Graph (Groww)"}
                </h2>
                <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1 text-foreground">
                    <Calendar className="h-3.5 w-3.5 text-primary" />
                    Data available from:{" "}
                    <strong className="font-mono">{data.dataAvailableFrom ?? "Unavailable"}</strong>
                  </span>
                  {data.latestDate && (
                    <span>
                      Latest bar:{" "}
                      <strong className="font-mono text-foreground">{data.latestDate}</strong>
                    </span>
                  )}
                  <span>
                    {data.cachedForDay ? "Daily history cached today" : "Synced fresh today"}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-background/70 p-1">
                {LIVE_RANGES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRange(r)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                      range === r
                        ? "bg-emerald-500 text-white"
                        : "text-emerald-400 hover:bg-emerald-500/15"
                    }`}
                  >
                    {RANGE_LABELS[r]}
                  </button>
                ))}
                <span className="mx-0.5 h-4 w-px bg-border" />
                {HIST_RANGES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRange(r)}
                    className={`rounded-lg px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                      range === r
                        ? "bg-primary text-primary-foreground shadow-glow"
                        : "text-muted-foreground hover:text-foreground hover:bg-accent"
                    }`}
                  >
                    {RANGE_LABELS[r]}
                  </button>
                ))}
              </div>
            </div>

            {chartSeries.rangeClippedByHistory && data.dataAvailableFrom && (
              <div className="flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3.5 py-2 text-xs text-muted-foreground">
                <Info className="h-4 w-4 shrink-0 text-primary" />
                <span>
                  Groww history for this ETF starts on{" "}
                  <strong className="font-mono text-foreground">{data.dataAvailableFrom}</strong>.
                  Showing all available history from that date (not extrapolated prior).
                </span>
              </div>
            )}

            {activeBar && (
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
                <span className="text-muted-foreground">
                  {isIntraday ? "Time:" : "Date:"}{" "}
                  <strong className="text-foreground">
                    {isIntraday
                      ? fmtIstClock(new Date(activeBar.time * 1000).toISOString())
                      : activeBar.date}
                  </strong>
                </span>
                <span>
                  O: <strong className="text-foreground">{fmtInr(activeBar.open)}</strong>
                </span>
                <span>
                  H: <strong className="text-foreground">{fmtInr(activeBar.high)}</strong>
                </span>
                <span>
                  L: <strong className="text-foreground">{fmtInr(activeBar.low)}</strong>
                </span>
                <span>
                  C: <strong className="text-foreground">{fmtInr(activeBar.close)}</strong>
                </span>
                <span>
                  Vol:{" "}
                  <strong className="text-foreground">
                    {activeBar.volume.toLocaleString("en-IN")}
                  </strong>
                </span>
                {rangeChangePct !== null && (
                  <span className={rangeChangePct >= 0 ? "text-success" : "text-destructive"}>
                    {RANGE_LABELS[range]} Return: {rangeChangePct >= 0 ? "+" : ""}
                    {rangeChangePct.toFixed(2)}%
                  </span>
                )}
              </div>
            )}

            {chartSeries.bars.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
                {isIntraday
                  ? "No intraday candles returned yet for this ETF (switching to 1M/1Y shows daily history)."
                  : "Groww returned zero daily OHLCV candles for this ETF instrument."}
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-border">
                <EtfOhlcvChart
                  bars={chartSeries.bars}
                  isIntraday={isIntraday}
                  theme={theme}
                  onHover={setHoveredBar}
                />
              </div>
            )}
          </div>

          {/* Live Order Block / Market Depth Panel */}
          <LiveOrderBlockCard orderBook={data.orderBook} />

          {/* Constituent Holdings Section */}
          <div className="rounded-2xl border border-border bg-surface/60 p-5 space-y-4 shadow-elegant">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-primary" />
                <h2 className="font-display text-base font-semibold text-foreground">
                  ETF Constituent Holdings
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>Source: {data.holdings.source}</span>
                {data.holdings.asOf && (
                  <span className="rounded-full border border-border bg-background/70 px-2.5 py-0.5 font-mono text-[11px] text-foreground">
                    As of {data.holdings.asOf}
                  </span>
                )}
              </div>
            </div>

            {data.holdings.status === "UNAVAILABLE" || data.holdings.holdings.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border bg-background/40 px-4 py-6 text-center space-y-1">
                <p className="text-sm font-medium text-foreground">
                  Holdings not available from Groww Trading API
                </p>
                <p className="text-xs text-muted-foreground max-w-2xl mx-auto">
                  {data.holdings.note}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {data.holdings.farFrom100 && (
                  <div className="flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2 text-xs text-foreground">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
                    <span>{data.holdings.note}</span>
                  </div>
                )}
                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-border bg-surface/90 text-[11px] uppercase tracking-wider text-muted-foreground">
                      <tr>
                        <th className="px-4 py-2.5">Company Name</th>
                        <th className="px-4 py-2.5 text-right">Allocation %</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {data.holdings.holdings.map((h) => (
                        <tr
                          key={`${h.companyName}-${h.symbol ?? ""}`}
                          className="hover:bg-accent/40"
                        >
                          <td className="px-4 py-2.5 font-medium text-foreground">
                            {h.companyName}
                            {h.symbol && (
                              <span className="ml-2 font-mono text-xs text-muted-foreground">
                                ({h.symbol})
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">
                            {h.allocationPct.toFixed(2)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="border-t-2 border-border bg-surface/90 font-semibold">
                      <tr>
                        <td className="px-4 py-2.5 text-foreground">Total Disclosed Allocation</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-primary">
                          {data.holdings.totalPct?.toFixed(2) ?? "—"}%
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
