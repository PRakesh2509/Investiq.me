import { BarChart3 } from "lucide-react";
import type { WorkstationData } from "./types";

export function SignalHistory({
  data,
  onOpenBacktest,
  backtestReady,
}: {
  data: WorkstationData;
  onOpenBacktest: () => void;
  backtestReady: boolean;
}) {
  const isDelayed = data.freshnessStatus === "DELAYED";

  return (
    <section
      aria-label="Recorded Signal Ledger & Backtest Benchmark"
      className="rounded-2xl border border-border bg-surface/60 p-4 shadow-lg backdrop-blur text-xs space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" />
          <h3 className="font-mono text-sm font-bold uppercase tracking-wide text-foreground">
            SIGNAL LEDGER &amp; BENCHMARK AUDIT ({data.instrument})
          </h3>
          <span className="rounded bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 text-[10px] font-mono font-bold text-amber-300">
            NO VERIFIED LIVE LEDGER
          </span>
          {isDelayed && (
            <span className="rounded bg-amber-500/15 border border-amber-500/40 px-2 py-0.5 text-[10px] font-mono font-bold text-amber-400">
              DELAYED FEED
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
          <span className="rounded bg-background/60 border border-border px-2 py-0.5 font-semibold text-muted-foreground">
            Win Rate: {data.winRateText}
          </span>
          <span className="rounded bg-background/60 border border-border px-2 py-0.5 font-semibold text-muted-foreground">
            Profit Factor: {data.profitFactorText}
          </span>
          <button
            type="button"
            onClick={onOpenBacktest}
            disabled={!backtestReady}
            className="rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 font-mono text-[10px] font-bold text-primary hover:bg-primary/20 transition disabled:opacity-50"
          >
            Illustrative Benchmark &amp; CSV Backtest
          </button>
        </div>
      </div>

      {/* Persisted Historical Signal Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {(data.recentSignals ?? []).length === 0 && (
          <p className="col-span-full rounded-xl border border-border bg-background/50 p-5 text-center font-mono text-muted-foreground">
            No verified closed live signals persisted yet for {data.instrument}. Realized win rate
            and expectancy remain suppressed until backed by recorded outcomes. Use the{" "}
            <strong className="text-foreground">Illustrative Benchmark &amp; CSV Backtest</strong>{" "}
            button above to test historical OHLCV CSVs.
          </p>
        )}
        {(data.recentSignals ?? []).map((sig) => {
          const isPe = sig.type.includes("PE");
          const isTargetHit = sig.status === "TARGET HIT";
          return (
            <div
              key={sig.id}
              className="rounded-xl border border-border bg-background/50 p-3 font-mono space-y-2 hover:border-primary/50 transition shadow-sm"
            >
              <div className="flex items-center justify-between">
                <span
                  className={`rounded px-2 py-0.5 text-[11px] font-extrabold ${
                    isPe
                      ? "bg-rose-500/20 text-rose-400 border border-rose-500/40"
                      : "bg-emerald-500/20 text-emerald-400 border border-emerald-500/40"
                  }`}
                >
                  {sig.type} {isPe ? "▼" : "▲"}
                </span>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                      isTargetHit
                        ? "bg-emerald-500/20 text-emerald-400"
                        : "bg-rose-500/20 text-rose-400"
                    }`}
                  >
                    {sig.status} ({sig.pnlPoints >= 0 ? "+" : ""}
                    {sig.pnlPoints.toFixed(1)} pts)
                  </span>
                  <span className="text-[10px] text-muted-foreground">{sig.timeStr}</span>
                </div>
              </div>

              <div>
                <p className="font-bold text-foreground text-xs">{sig.contract}</p>
                <p className="text-[10px] text-muted-foreground mt-0.5">{sig.rationale}</p>
              </div>

              <div className="flex items-center justify-between border-t border-border/60 pt-2 text-[10px]">
                <span className="text-muted-foreground">
                  Entry: ₹{sig.entryPrice.toFixed(2)}
                </span>
                <span className="text-emerald-400 font-semibold">
                  TP1: ₹{sig.target.toFixed(2)}
                </span>
                <span className="text-rose-400 font-semibold">
                  SL: ₹{sig.stop.toFixed(2)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
