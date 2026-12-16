import type { Dispatch, SetStateAction } from "react";
import { RefreshCw } from "lucide-react";
import type { WorkstationBar } from "@/lib/terminal-workstation.functions";
import type { DataQualityFlags } from "@/components/DataQualityBadges";
import WorkstationTradingChart from "../WorkstationTradingChart";
import { TF_SECONDS, TIMEFRAMES, type TF } from "./constants";
import { useCandleCountdown } from "./hooks";
import type { ChartToggles, ChartType, InstrumentConfig, WorkstationData } from "./types";
import type { UnifiedFnoSignalState } from "./unifiedSignal";
import { TermTooltip } from "./TermTooltip";
import { TerminalSkeleton } from "./TerminalSkeleton";

export function ChartPanel({
  data,
  unified,
  cfg,
  instrument,
  curSymbol,
  tf,
  setTf,
  chartType,
  setChartType,
  toggles,
  setToggles,
  setupActive,
  setSetupActive,
  bars,
  barsLoading,
  barsError,
  isRefreshing,
  onRefresh,
}: {
  data: WorkstationData;
  unified?: UnifiedFnoSignalState | null;
  cfg: InstrumentConfig;
  instrument: string;
  curSymbol: string;
  tf: TF;
  setTf: (v: TF) => void;
  chartType: ChartType;
  setChartType: (v: ChartType) => void;
  toggles: ChartToggles;
  setToggles: Dispatch<SetStateAction<ChartToggles>>;
  setupActive: boolean;
  setSetupActive: (v: boolean) => void;
  bars: WorkstationBar[];
  barsFlags: DataQualityFlags | null;
  barsLoading: boolean;
  barsError: string | null;
  isRefreshing: boolean;
  onRefresh: () => void;
  updatedAt: number | null;
  stale: boolean;
  maxLoss: number;
  tp2Profit: number;
}) {
  const countdown = useCandleCountdown(TF_SECONDS[tf]);

  const spotPrice = unified?.spotPrice ?? data.spotPrice ?? 0;
  const change = unified?.change ?? data.change ?? 0;
  const changePct = unified?.changePct ?? data.changePct ?? 0;
  const isUp = change >= 0;

  const isBuySignal = unified ? unified.verdict !== "NO TRADE" : data.direction !== "NO TRADE";
  const singleEntry = unified ? unified.spotPrice : data.spotEntry;
  const singleTarget = unified ? unified.target : data.tp1;
  const singleStopLoss = unified ? unified.stopLoss : data.stopLoss;

  const toggleItems: Array<{
    key: keyof ChartToggles;
    label: string;
    colorDot?: string;
  }> = [
    { key: "ema9", label: "EMA 9", colorDot: "#38bdf8" },
    { key: "ema21", label: "EMA 21", colorDot: "#f59e0b" },
    { key: "vwap", label: "VWAP", colorDot: "#eab308" },
    { key: "supertrend", label: "Supertrend", colorDot: "#10b981" },
    { key: "volume", label: "Volume" },
  ];

  return (
    <section
      aria-label="Price Chart"
      className="nb-card rounded-xl border-2 border-border bg-card p-4 space-y-3"
    >
      {/* Top Instrument Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-border pb-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="font-display text-base font-extrabold text-foreground">{instrument}</h2>
          <span className="rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-xs font-semibold text-muted-foreground">
            {cfg.tag} · {tf} Candle ({countdown})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono text-sm">
          <span className="font-extrabold text-foreground">
            {spotPrice > 0 ? `${curSymbol}${spotPrice.toFixed(2)}` : "—"}
          </span>
          {spotPrice > 0 && (
            <span className={`text-xs font-bold ${isUp ? "text-success" : "text-destructive"}`}>
              {isUp ? "+" : ""}
              {change.toFixed(2)} ({isUp ? "+" : ""}
              {changePct.toFixed(2)}%)
            </span>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            aria-label="Refresh chart data"
            className="nb-btn inline-flex items-center gap-1 rounded-lg border-2 border-border bg-background/80 px-2.5 py-1 text-xs font-bold text-foreground hover:border-primary disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin text-primary" : ""}`}
            />
            Refresh
          </button>
        </div>
      </div>

      {/* Unified Toolbar: Timeframes + Chart Type + Indicator Toggles */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-border bg-background/70 p-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Timeframe">
          {TIMEFRAMES.map((t) => {
            const active = tf === t;
            return (
              <button
                key={t}
                type="button"
                aria-pressed={active}
                onClick={() => setTf(t)}
                className={`rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition ${
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-card text-muted-foreground hover:border-primary/60 hover:text-foreground"
                }`}
              >
                {t}
              </button>
            );
          })}

          <span className="mx-1 h-4 w-px bg-border" />

          {(["CANDLES", "LINE"] as const).map((ct) => {
            const active = chartType === ct;
            return (
              <button
                key={ct}
                type="button"
                aria-pressed={active}
                onClick={() => setChartType(ct)}
                className={`rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition ${
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-card text-muted-foreground hover:border-primary/60 hover:text-foreground"
                }`}
              >
                {ct}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Indicators">
          {toggleItems.map(({ key, label, colorDot }) => {
            const active = toggles[key];
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => setToggles((prev) => ({ ...prev, [key]: !prev[key] }))}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition ${
                  active
                    ? "border-primary bg-primary/15 text-foreground"
                    : "border-border bg-card text-muted-foreground hover:text-foreground"
                }`}
              >
                {colorDot && (
                  <span
                    className="h-2.5 w-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: colorDot }}
                  />
                )}
                {label}
              </button>
            );
          })}

          <button
            type="button"
            aria-pressed={setupActive}
            onClick={() => setSetupActive(!setupActive)}
            className={`rounded-md border px-2.5 py-1 font-mono text-xs font-bold transition ${
              setupActive
                ? "border-primary bg-primary/15 text-primary"
                : "border-border bg-card text-muted-foreground hover:text-foreground"
            }`}
          >
            {setupActive ? "Levels: On" : "Levels: Off"}
          </button>
        </div>
      </div>

      {/* Explicit Indicator Color Legend + Term Tooltips */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-[13px]">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-foreground">
            <span className="h-2.5 w-5 rounded-sm bg-[#38bdf8]" />
            EMA 9
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-foreground">
            <span className="h-2.5 w-5 rounded-sm bg-[#f59e0b]" />
            EMA 21
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-foreground">
            <span className="h-2.5 w-5 rounded-sm bg-[#eab308]" />
            <TermTooltip term="VWAP" label="VWAP" />
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-foreground">
            <span className="h-2.5 w-5 rounded-sm bg-[#10b981]" />
            <TermTooltip term="SUPERTREND" label="Supertrend" />
          </span>
        </div>

        <span className="font-mono text-xs font-semibold text-muted-foreground">
          Time Axis: IST (Asia/Kolkata)
        </span>
      </div>

      {/* Chart Container (internal horizontal scroll safe for 375px mobile) */}
      <div className="w-full overflow-x-auto rounded-lg border-2 border-border bg-background/80">
        <div className="relative min-w-[320px] h-[380px] sm:h-[420px]">
          {barsLoading && !bars.length ? (
            <div className="p-4">
              <TerminalSkeleton variant="chart" />
            </div>
          ) : (
            <>
              {!bars.length && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-6 text-center text-[13px] font-mono text-muted-foreground">
                  <span>{barsError ?? "No chart candles available right now."}</span>
                </div>
              )}
              <WorkstationTradingChart
                bars={bars}
                toggles={toggles}
                chartType={chartType}
                entry={isBuySignal ? singleEntry : undefined}
                tp1={isBuySignal && singleTarget > 0 ? singleTarget : undefined}
                tp2={undefined}
                stopLoss={isBuySignal && singleStopLoss > 0 ? singleStopLoss : undefined}
                setupActive={setupActive && isBuySignal}
              />
            </>
          )}
        </div>
      </div>

      {/* Single Consistent Trade Levels Summary Under Chart */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 font-mono text-xs text-muted-foreground">
        {isBuySignal ? (
          <span>
            Active {unified?.verdict ?? data.direction} levels: Entry{" "}
            <strong className="text-foreground">
              {curSymbol}
              {(unified?.entryPrice ?? data.recommendedPremium).toFixed(2)}
            </strong>{" "}
            · Target{" "}
            <strong className="text-success">
              {curSymbol}
              {singleTarget.toFixed(2)}
            </strong>{" "}
            · Stop Loss{" "}
            <strong className="text-destructive">
              {curSymbol}
              {singleStopLoss.toFixed(2)}
            </strong>
          </span>
        ) : (
          <span>
            Verdict is <strong className="text-amber-300">NO TRADE</strong> — price action chart is
            displayed for research only.
          </span>
        )}
        <span>X-Axis: IST · Y-Axis: Index / Option Price ({curSymbol})</span>
      </div>
    </section>
  );
}
