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
} from "lightweight-charts";
import {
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
import { Link, useParams } from "react-router";
import { useTheme } from "@/context/ThemeContext";
import {
  sliceCandlesForRange,
  type EtfDailyCandle,
  type EtfDetailSnapshot,
  type EtfRangeKey,
} from "@/lib/etfs";

const RANGES: readonly EtfRangeKey[] = ["1M", "6M", "1Y", "5Y", "Max"];

async function fetchEtfDetail(isin: string, forceRefresh = false): Promise<EtfDetailSnapshot> {
  const qs = new URLSearchParams({ isin });
  if (forceRefresh) qs.set("refresh", "1");
  const res = await fetch(`/api/etfs/detail?${qs.toString()}`, {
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

function EtfOhlcvChart({
  bars,
  theme,
  onHover,
}: {
  bars: EtfDailyCandle[];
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
  }, [isLight]);

  useEffect(() => {
    const chart = chartRef.current;
    const candle = candleSeriesRef.current;
    const volume = volumeSeriesRef.current;
    if (!chart || !candle || !volume) return;

    const candleData = bars.map((b) => ({
      time: b.date as Time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
    }));
    const volumeData = bars.map((b) => ({
      time: b.date as Time,
      value: b.volume,
      color:
        b.close >= b.open
          ? isLight
            ? "rgba(11, 138, 99, 0.28)"
            : "rgba(45, 212, 158, 0.28)"
          : isLight
            ? "rgba(196, 54, 54, 0.28)"
            : "rgba(255, 107, 107, 0.28)",
    }));

    candle.setData(candleData);
    volume.setData(volumeData);
    chart.timeScale().fitContent();

    const byDate = new Map(bars.map((b) => [b.date, b]));
    const handler = (param: { time?: Time }) => {
      if (!param.time || typeof param.time !== "string") {
        onHover(null);
        return;
      }
      onHover(byDate.get(param.time) ?? null);
    };
    chart.subscribeCrosshairMove(handler);
    return () => {
      chart.unsubscribeCrosshairMove(handler);
    };
  }, [bars, isLight, onHover]);

  return <div ref={containerRef} className="w-full h-[360px]" />;
}

export default function EtfDetailPage() {
  const { isin = "" } = useParams<{ isin: string }>();
  const { theme } = useTheme();
  const [range, setRange] = useState<EtfRangeKey>("1Y");
  const [forceNonce, setForceNonce] = useState(0);
  const [hoveredBar, setHoveredBar] = useState<EtfDailyCandle | null>(null);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["etf-detail", isin.toUpperCase(), forceNonce],
    queryFn: () => fetchEtfDetail(isin, forceNonce > 0),
    enabled: Boolean(isin.trim()),
    staleTime: 10 * 60_000,
  });

  useEffect(() => {
    if (data?.etf) {
      document.title = `${data.etf.symbol} (${data.etf.isin}) — ETFs · InvestIQ`;
    } else {
      document.title = "ETF Detail — InvestIQ";
    }
  }, [data?.etf]);

  const sliced = useMemo(() => {
    if (!data?.history?.length) {
      return { bars: [], dataAvailableFrom: null, rangeClippedByHistory: false };
    }
    return sliceCandlesForRange(data.history, range);
  }, [data?.history, range]);

  const latestBar = sliced.bars[sliced.bars.length - 1] ?? null;
  const activeBar = hoveredBar ?? latestBar;
  const rangeChangePct = useMemo(() => {
    if (sliced.bars.length < 2) return null;
    const first = sliced.bars[0]!;
    const last = sliced.bars[sliced.bars.length - 1]!;
    if (!(first.close > 0)) return null;
    return ((last.close - first.close) / first.close) * 100;
  }, [sliced.bars]);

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
          Refresh Data
        </button>
      </div>

      {/* Loading */}
      {isLoading && (
        <div className="space-y-4">
          <div className="h-28 animate-pulse rounded-2xl border border-border bg-surface/60" />
          <div className="h-[420px] animate-pulse rounded-2xl border border-border bg-surface/60" />
        </div>
      )}

      {/* Upstox Unavailable State (Fail-Closed) */}
      {!isLoading && (error || data?.status === "UPSTOX_UNAVAILABLE") && (
        <div className="rounded-2xl border border-destructive/40 bg-destructive/10 p-6 space-y-3">
          <div className="flex items-start gap-3">
            <ShieldAlert className="h-5 w-5 shrink-0 text-destructive mt-0.5" />
            <div className="space-y-1.5">
              <h1 className="font-display text-lg font-semibold text-destructive">
                Upstox Market Data Unavailable
              </h1>
              <p className="text-sm text-foreground/90">
                {data?.error ??
                  (error as Error)?.message ??
                  "Upstox access token is missing or rejected."}
              </p>
              <p className="text-xs text-muted-foreground">
                Historical charts and quotes cannot be displayed without a valid Upstox Access
                Token.
              </p>
            </div>
          </div>
          <Link
            to="/desktop/admin"
            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/20"
          >
            Open Admin Panel
          </Link>
        </div>
      )}

      {/* Unknown ISIN */}
      {!isLoading && data?.status === "NOT_FOUND" && (
        <div className="rounded-2xl border border-border bg-surface/60 p-6 space-y-2">
          <div className="flex items-center gap-2 text-warning">
            <AlertTriangle className="h-5 w-5" />
            <h1 className="font-display text-lg font-semibold text-foreground">ETF Not Found</h1>
          </div>
          <p className="text-sm text-muted-foreground">{data.error}</p>
        </div>
      )}

      {/* Active ETF Header, OHLCV Chart & Holdings */}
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

          {/* Historical Daily OHLCV Chart Card */}
          <div className="rounded-2xl border border-border bg-surface/60 p-5 space-y-4 shadow-elegant">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-border/70 pb-3">
              <div className="space-y-1">
                <h2 className="font-display text-base font-semibold text-foreground">
                  Daily OHLCV Price History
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
                  <span>{data.cachedForDay ? "Cached for today IST" : "Synced fresh today"}</span>
                </div>
              </div>

              {/* Range Buttons: 1M, 6M, 1Y, 5Y, Max */}
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-background/70 p-1">
                {RANGES.map((r) => (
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
                    {r}
                  </button>
                ))}
              </div>
            </div>

            {sliced.rangeClippedByHistory && data.dataAvailableFrom && (
              <div className="flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3.5 py-2 text-xs text-muted-foreground">
                <Info className="h-4 w-4 shrink-0 text-primary" />
                <span>
                  Upstox history for this ETF starts on{" "}
                  <strong className="font-mono text-foreground">{data.dataAvailableFrom}</strong>.
                  Showing all available history from that date (not extrapolated prior).
                </span>
              </div>
            )}

            {/* OHLCV Readout Strip */}
            {activeBar && (
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
                <span className="text-muted-foreground">
                  Date: <strong className="text-foreground">{activeBar.date}</strong>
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
                    {range} Return: {rangeChangePct >= 0 ? "+" : ""}
                    {rangeChangePct.toFixed(2)}%
                  </span>
                )}
              </div>
            )}

            {sliced.bars.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
                Upstox returned zero daily OHLCV candles for this ETF instrument.
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-border">
                <EtfOhlcvChart bars={sliced.bars} theme={theme} onHover={setHoveredBar} />
              </div>
            )}
          </div>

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
                  Holdings not available from Upstox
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
