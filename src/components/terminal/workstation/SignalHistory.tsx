import { BarChart3 } from "lucide-react";
import type { WorkstationData } from "./types";
import type { UnifiedFnoSignalState } from "./unifiedSignal";

export function SignalHistory({
  data,
  unified,
  onOpenBacktest,
  backtestReady,
}: {
  data: WorkstationData;
  unified: UnifiedFnoSignalState;
  onOpenBacktest?: () => void;
  backtestReady?: boolean;
}) {
  const closedSignals = (data.recentSignals ?? []).filter((s) => s.status !== "ACTIVE");
  const sampleCount = closedSignals.length;
  const statsReady = unified.statsReady;

  return (
    <section className="nb-card p-4 text-[13px] space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-border pb-3">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-primary shrink-0" />
          <h3 className="font-mono text-sm font-bold uppercase tracking-wide text-foreground">
            Closed Signals Log ({unified.instrument})
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
          {statsReady && unified.winRatePct !== null && unified.profitFactor !== null ? (
            <>
              <span className="nb-pill border-emerald-600/50 bg-emerald-500/10 text-emerald-500 font-bold">
                Win Rate: {unified.winRatePct.toFixed(1)}% (n={sampleCount})
              </span>
              <span className="nb-pill border-border bg-surface text-foreground font-bold">
                Profit Factor: {unified.profitFactor.toFixed(2)} (n={sampleCount})
              </span>
            </>
          ) : (
            <span
              className="nb-pill border-amber-500/50 bg-amber-500/10 text-amber-400 font-semibold"
              data-testid="stats-hidden-notice"
            >
              Win Rate &amp; Profit Factor hidden until 30 closed signals (n={sampleCount}/30)
            </span>
          )}
          {backtestReady && onOpenBacktest && (
            <button
              type="button"
              onClick={onOpenBacktest}
              className="nb-btn px-2.5 py-1 text-xs font-semibold"
            >
              Walk-Forward Details
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {(data.recentSignals ?? []).length === 0 ? (
          <p className="col-span-full border-2 border-border bg-background/50 p-6 text-center font-mono text-muted-foreground">
            No closed signals recorded yet for {data.instrument} (n=0).
          </p>
        ) : (
          (data.recentSignals ?? []).map((sig) => {
            const isPe = sig.type.includes("PE");
            const isTargetHit = sig.status === "TARGET HIT";
            return (
              <div
                key={sig.id}
                className="border-2 border-border bg-background/60 p-3 font-mono space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`border px-2 py-0.5 text-xs font-bold ${
                      isPe
                        ? "border-rose-500/60 bg-rose-500/15 text-rose-400"
                        : "border-emerald-500/60 bg-emerald-500/15 text-emerald-400"
                    }`}
                  >
                    {sig.type}
                  </span>
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-1.5 py-0.5 text-[11px] font-bold border ${
                        isTargetHit
                          ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-400"
                          : "border-rose-500/50 bg-rose-500/15 text-rose-400"
                      }`}
                    >
                      {sig.status} ({sig.pnlPoints >= 0 ? "+" : ""}
                      {sig.pnlPoints.toFixed(1)} pts)
                    </span>
                  </div>
                </div>

                <div>
                  <p className="font-bold text-foreground text-sm">{sig.contract}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{sig.rationale}</p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-xs">
                  <span className="text-muted-foreground">Entry: ₹{sig.entryPrice.toFixed(2)}</span>
                  <span className="text-emerald-400 font-semibold">
                    Target: ₹{sig.target.toFixed(2)}
                  </span>
                  <span className="text-rose-400 font-semibold">SL: ₹{sig.stop.toFixed(2)}</span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Closed: {sig.timeStr.includes("IST") ? sig.timeStr : `${sig.timeStr} IST`}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
