import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from "lucide-react";
import {
  fetchQuantTerminal,
  getQuantApiBase,
  normalizeQuantUnderlying,
  openQuantLiveSocket,
  type QuantTerminalPayload,
  type QuantTradeCandidate,
} from "@/lib/quant-client";
import { GeekScorePanel } from "@/components/terminal/GeekScorePanel";

interface QuantCandidatesPanelProps {
  instrument: string;
}

function tierBadgeStyle(tier: QuantTradeCandidate["tier"]): string {
  switch (tier) {
    case "STRONG_BULLISH":
    case "BULLISH":
      return "border-success/40 bg-success/10 text-success";
    case "STRONG_BEARISH":
    case "BEARISH":
      return "border-destructive/40 bg-destructive/10 text-destructive";
    default:
      return "border-border bg-muted/40 text-muted-foreground";
  }
}

export function QuantCandidatesPanel({ instrument }: QuantCandidatesPanelProps) {
  const [payload, setPayload] = useState<QuantTerminalPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [offlineError, setOfflineError] = useState<string | null>(null);
  const [showFactors, setShowFactors] = useState<boolean>(false);
  const consecutiveFailuresRef = useRef<number>(0);
  const hasPayloadRef = useRef<boolean>(false);

  const underlying = useMemo(() => normalizeQuantUnderlying(instrument), [instrument]);

  const load = useCallback(
    async (refresh = false) => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden" && !refresh) {
        return;
      }
      setLoading(true);
      try {
        const res = await fetchQuantTerminal({ underlying, refresh });
        setPayload(res);
        hasPayloadRef.current = true;
        consecutiveFailuresRef.current = 0;
        setOfflineError(null);
      } catch (err) {
        consecutiveFailuresRef.current += 1;
        // Preserve already-loaded candidates on single transient background hiccup; surface notice after 2+ failures or before initial load
        if (!hasPayloadRef.current || consecutiveFailuresRef.current >= 2 || refresh) {
          setOfflineError(err instanceof Error ? err.message : "Quant backend unreachable");
        }
      } finally {
        setLoading(false);
      }
    },
    [underlying],
  );

  useEffect(() => {
    hasPayloadRef.current = false;
    consecutiveFailuresRef.current = 0;
    void load(false);
  }, [load]);

  useEffect(() => {
    const onVisibleOrOnline = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void load(false);
      }
    };
    window.addEventListener("online", onVisibleOrOnline);
    document.addEventListener("visibilitychange", onVisibleOrOnline);

    const ws = openQuantLiveSocket(underlying, (liveSnap) => {
      if (liveSnap.score && liveSnap.candidates) {
        setPayload(liveSnap as unknown as QuantTerminalPayload);
        hasPayloadRef.current = true;
        consecutiveFailuresRef.current = 0;
        setOfflineError(null);
      }
    });
    if (ws) {
      return () => {
        ws.close();
        window.removeEventListener("online", onVisibleOrOnline);
        document.removeEventListener("visibilitychange", onVisibleOrOnline);
      };
    }
    const timer = window.setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void load(false);
      }
    }, 15_000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", onVisibleOrOnline);
      document.removeEventListener("visibilitychange", onVisibleOrOnline);
    };
  }, [underlying, load]);

  const score = payload?.score;
  const candidates = payload?.candidates ?? [];

  return (
    <section className="rounded-2xl border border-border bg-surface/60 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <TrendingUp className="h-4 w-4 text-primary" />
          <div>
            <h3 className="font-display text-sm font-semibold tracking-tight">
              Quantitative Multi-Factor Intelligence &amp; Ranked Candidates ({underlying})
            </h3>
            <p className="text-[11px] text-muted-foreground">
              {payload?.source ?? "Upstox Market Data API"} · Execution disabled (research-only
              engine)
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {score && (
            <button
              type="button"
              onClick={() => setShowFactors((v) => !v)}
              className="rounded-lg border border-border px-2.5 py-1 text-xs font-mono hover:bg-muted/40"
            >
              Score {score.final_score > 0 ? "+" : ""}
              {score.final_score.toFixed(1)} · Quality {score.data_quality_score.toFixed(0)}%
            </button>
          )}
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-muted/40 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Sync
          </button>
        </div>
      </div>

      {offlineError && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
          <span>
            {payload?.available
              ? `Live refresh interrupted (${offlineError}) — showing last synced signals.`
              : getQuantApiBase().includes("localhost")
                ? `Python Quant Engine offline (${offlineError}). Ensure \`quant-engine\` on port 8000 is running.`
                : `Quant Engine sync delayed (${offlineError}). Retrying automatically or click Retry.`}
          </span>
          <button
            type="button"
            onClick={() => void load(true)}
            className="rounded border border-amber-500/40 px-2 py-0.5 text-[11px] hover:bg-amber-500/10 shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {!payload?.available || !score ? (
        offlineError ? null : (
          <div className="flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{payload?.reason ?? payload?.status ?? "Live quant feed unavailable."}</span>
          </div>
        )
      ) : (
        <div className="space-y-4">
          {/* Score Overview + Note */}
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5 text-xs">
            <div className="rounded-xl border border-border bg-background/50 p-2.5">
              <div className="text-[10px] text-muted-foreground uppercase">9-Factor Composite</div>
              <div
                className={`mt-0.5 font-mono text-base font-bold ${
                  score.final_score >= 20
                    ? "text-success"
                    : score.final_score <= -20
                      ? "text-destructive"
                      : "text-foreground"
                }`}
              >
                {score.final_score > 0 ? "+" : ""}
                {score.final_score.toFixed(2)} / 100
              </div>
            </div>
            <div className="rounded-xl border border-border bg-background/50 p-2.5">
              <div className="text-[10px] text-muted-foreground uppercase">Bullish / Bearish</div>
              <div className="mt-0.5 font-mono text-sm font-semibold">
                <span className="text-success">{score.bullish_score.toFixed(1)}</span> /{" "}
                <span className="text-destructive">{score.bearish_score.toFixed(1)}</span>
              </div>
            </div>
            <div className="rounded-xl border border-border bg-background/50 p-2.5">
              <div className="text-[10px] text-muted-foreground uppercase">Signal Agreement</div>
              <div className="mt-0.5 font-mono text-sm font-semibold">
                {score.signal_agreement.toFixed(1)}%
              </div>
            </div>
            <div className="rounded-xl border border-border bg-background/50 p-2.5">
              <div className="text-[10px] text-muted-foreground uppercase">Data Quality</div>
              <div className="mt-0.5 font-mono text-sm font-semibold">
                {score.data_quality_score.toFixed(1)}%
              </div>
            </div>
            <div className="rounded-xl border border-border bg-background/50 p-2.5">
              <div className="text-[10px] text-muted-foreground uppercase">Volatility Regime</div>
              <div className="mt-0.5 font-mono text-xs font-semibold truncate">
                {score.market_regime}
              </div>
            </div>
          </div>

          {showFactors && (
            <div className="rounded-xl border border-border bg-background/40 p-3 space-y-2">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>Weighted Factor Breakdown (9 Institutional Inputs)</span>
                <span>{score.note}</span>
              </div>
              <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3 text-[11px] font-mono">
                {score.factors.map((f) => (
                  <div
                    key={f.factor_name}
                    className="rounded-lg border border-border/60 bg-surface/50 p-2"
                  >
                    <div className="flex justify-between">
                      <span className="font-semibold">{f.factor_name}</span>
                      <span>{(f.weight * 100).toFixed(0)}%</span>
                    </div>
                    <div className="text-muted-foreground text-[10px] truncate" title={f.evidence}>
                      {f.available ? `Score: ${f.normalized_score?.toFixed(1)}` : "Unavailable"} ·{" "}
                      {f.evidence}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {payload.geek_score && (
            <GeekScorePanel geekScore={payload.geek_score} history={payload.geek_score_history} />
          )}

          {/* Ranked Candidate Cards */}
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {candidates.map((c) => (
              <div
                key={c.candidate_id}
                className="rounded-xl border border-border bg-background/60 p-3 flex flex-col justify-between gap-2.5 text-xs"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-mono font-semibold ${tierBadgeStyle(c.tier)}`}
                    >
                      {c.tier}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono">
                      {c.risk_approved ? (
                        <CheckCircle2 className="h-3 w-3 text-success" />
                      ) : (
                        <ShieldAlert className="h-3 w-3 text-amber-400" />
                      )}
                      {c.risk_approved ? "RISK APPROVED" : "RISK FILTERED"}
                    </span>
                  </div>

                  <div className="font-display font-semibold text-sm">
                    {c.strategy}
                    {c.strike ? ` · ${c.strike} ${c.option_type ?? ""}` : ""}
                  </div>

                  {c.ltp !== null && (
                    <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-surface/70 p-2 font-mono text-[10px]">
                      <div>LTP ₹{c.ltp.toFixed(2)}</div>
                      <div>SL ₹{c.stop_loss?.toFixed(2) ?? "—"}</div>
                      <div>TGT ₹{c.target?.toFixed(2) ?? "—"}</div>
                      <div>IV {c.iv?.toFixed(1) ?? "—"}%</div>
                      <div>Δ {c.delta?.toFixed(2) ?? "—"}</div>
                      <div>Spread {c.bid_ask_spread_pct?.toFixed(2) ?? "—"}%</div>
                    </div>
                  )}

                  <p className="text-[11px] text-muted-foreground">{c.entry_conditions}</p>

                  {c.reasons_for.length > 0 && (
                    <div className="text-[10px] text-success/90">
                      <strong>+ For:</strong> {c.reasons_for.slice(0, 2).join(" · ")}
                    </div>
                  )}
                  {c.reasons_against.length > 0 && (
                    <div className="text-[10px] text-amber-300/90">
                      <strong>- Against / Gates:</strong>{" "}
                      {c.reasons_against.slice(0, 2).join(" · ")}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-border/60 pt-2 text-[10px] font-mono text-muted-foreground">
                  <span>
                    Max Loss: {c.max_loss !== null ? `₹${c.max_loss.toFixed(0)}` : "—"} · Charges ₹
                    {c.transaction_costs.toFixed(0)}
                  </span>
                  <span
                    className="inline-flex items-center gap-1 text-muted-foreground"
                    title="Execution kept strictly separate behind authorized handoff"
                  >
                    <Lock className="h-3 w-3" />{" "}
                    {c.is_calibrated ? `${c.confidence}% Cal` : "Research Only"}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
