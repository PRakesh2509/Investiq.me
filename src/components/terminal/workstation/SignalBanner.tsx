import { ArrowDown, ArrowUp, AlertCircle, Shield, Info } from "lucide-react";
import { DataQualityBadges } from "@/components/DataQualityBadges";
import type { CandidateRankingOutput } from "@/lib/trade-candidate-ranker";
import type { WorkstationData } from "./types";
import { CombinedTradeBriefBox } from "../CombinedTradeBriefBox";

export function SignalBanner({
  data,
  curSymbol,
  stale = false,
  candidateRankings,
  intelligenceError,
}: {
  data: WorkstationData;
  curSymbol: string;
  stale?: boolean;
  candidateRankings?: CandidateRankingOutput | null;
  intelligenceError?: string | null;
}) {
  const isNoTrade = data.direction === "NO TRADE";
  const isCall = data.direction === "BUY CALL" || data.direction === "SELL PUT";
  const rankerNoTrade = candidateRankings?.noTradeDecision ?? null;
  const topCandidate = candidateRankings?.topRecommendation ?? null;
  const provenance = candidateRankings?.dataProvenance;

  return (
    <section
      aria-label="Primary F&O Signal & Risk Gate Status"
      className={`relative overflow-hidden rounded-2xl border p-4 shadow-lg backdrop-blur ${
        isNoTrade
          ? "border-amber-500/30 bg-amber-950/20"
          : isCall
            ? "border-emerald-500/30 bg-emerald-950/20"
            : "border-rose-500/30 bg-rose-950/20"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className={`flex h-8 w-8 items-center justify-center rounded-lg ${
              isNoTrade
                ? "bg-amber-500/20 text-amber-400"
                : isCall
                  ? "bg-emerald-500/20 text-emerald-400"
                  : "bg-rose-500/20 text-rose-400"
            }`}
          >
            {isNoTrade ? (
              <AlertCircle className="h-5 w-5 stroke-[2.5]" />
            ) : isCall ? (
              <ArrowUp className="h-5 w-5 stroke-[3]" />
            ) : (
              <ArrowDown className="h-5 w-5 stroke-[3]" />
            )}
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3
                className={`font-mono text-sm sm:text-base font-extrabold uppercase tracking-wide ${
                  isNoTrade ? "text-amber-400" : isCall ? "text-emerald-400" : "text-rose-400"
                }`}
              >
                {data.actionText}
              </h3>
              {!isNoTrade && (
                <>
                  <span className="rounded bg-emerald-500/15 border border-emerald-500/40 px-2 py-0.5 text-[10px] font-bold text-emerald-400">
                    {data.grade}
                  </span>
                  <span className="rounded bg-primary/10 border border-primary/30 px-2 py-0.5 text-[10px] font-bold text-primary">
                    {data.confidenceScore}% CONFLUENCE SCORE
                  </span>
                </>
              )}
              {isNoTrade && (
                <span className="rounded bg-amber-500/15 border border-amber-500/40 px-2 py-0.5 text-[10px] font-bold text-amber-400">
                  DISCIPLINE FILTER ACTIVE
                </span>
              )}
            </div>
            <p className="text-[11px] font-mono text-muted-foreground mt-0.5">{data.rationale}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <DataQualityBadges
            flags={stale ? { ...data, freshnessStatus: "STALE" } : data}
            marketClosed={!data.isMarketOpen}
          />
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface/80 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
            <Shield className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            <span>Source: {data.dataSource ?? "Upstox"}</span>
          </div>
        </div>
      </div>

      {/* Fail-Closed NO TRADE Market Condition & Provenance Callout */}
      {(isNoTrade || rankerNoTrade || intelligenceError) && (
        <div
          role="status"
          aria-live="polite"
          className="mt-3 rounded-xl border border-amber-500/35 bg-background/60 p-3 text-xs space-y-2"
        >
          {isNoTrade && (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 font-mono font-bold text-amber-300">
                <span>NO TRADE REASON:</span>
                <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px]">
                  {data.grade || "NO_TRADE"}
                </span>
              </div>
              <p className="text-foreground/90">
                {data.combinedGreeksTrade?.noTradeReason ?? data.rationale}
              </p>
              {data.combinedGreeksTrade?.waitForTrigger && (
                <p className="text-[11px] font-mono text-muted-foreground">
                  Re-evaluation Trigger: {data.combinedGreeksTrade.waitForTrigger}
                </p>
              )}
            </div>
          )}

          {rankerNoTrade && (
            <div className="border-t border-border/50 pt-2 space-y-1 text-[11px]">
              <div className="flex flex-wrap items-center gap-2 font-mono font-semibold text-amber-200">
                <span>Strategy Ranker Gate:</span>
                <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px]">
                  {rankerNoTrade.reasonCode}
                </span>
                {provenance && (
                  <span className="text-muted-foreground font-normal">
                    ({provenance.provider} · {provenance.freshnessStatus} · Quote age{" "}
                    {provenance.quoteAgeSec ?? "N/A"}s · {provenance.technicalSource})
                  </span>
                )}
              </div>
              <p className="text-muted-foreground">{rankerNoTrade.summary}</p>
            </div>
          )}

          {intelligenceError && (
            <p className="text-[11px] font-mono text-rose-300">
              Candidate Ranker &amp; Backtest Intelligence unavailable: {intelligenceError}
            </p>
          )}
        </div>
      )}

      {!isNoTrade && topCandidate && (
        <div
          role="status"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-background/50 px-3 py-2 text-[11px] font-mono"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Info className="h-3.5 w-3.5 text-primary shrink-0" aria-hidden="true" />
            <span className="font-semibold text-foreground">Top Strategy: {topCandidate.title}</span>
            <span className="text-muted-foreground">
              Spread {topCandidate.spreadPct != null ? `${topCandidate.spreadPct}%` : "N/A"} · Stress Mean{" "}
              {curSymbol}
              {topCandidate.scenarioMeanNetPnl}
            </span>
          </div>
          <span
            className="text-[10px] text-amber-300"
            title={topCandidate.empiricalSuppressionReason}
          >
            Calibrated PoP &amp; Expected EV suppressed (no verified live ledger)
          </span>
        </div>
      )}

      {/* 6 Key Execution Metrics */}
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 text-xs">
        <div className="rounded-xl bg-background/50 p-2.5 border border-border shadow-sm">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
            CONTRACT
          </p>
          <p className="mt-0.5 font-mono text-xs font-bold text-foreground truncate">
            {!isNoTrade && data.contractName ? data.contractName : "—"}
          </p>
        </div>
        <div className="rounded-xl bg-background/50 p-2.5 border border-border shadow-sm">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
            INDEX SPOT
          </p>
          <p className="mt-0.5 font-mono text-xs font-bold text-foreground">
            {data.spotEntry > 0 ? data.spotEntry.toFixed(2) : "—"}
          </p>
        </div>
        <div className="rounded-xl bg-background/50 p-2.5 border border-border shadow-sm">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
            REC. OPTION PREMIUM
          </p>
          <p className="mt-0.5 font-mono text-xs font-bold text-emerald-400">
            {!isNoTrade && data.recommendedPremium > 0
              ? `${curSymbol}${data.recommendedPremium.toFixed(2)}`
              : "—"}
          </p>
        </div>
        <div className="rounded-xl bg-background/50 p-2.5 border border-border shadow-sm">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
            OPTION TP1 (1.5R)
          </p>
          <p className="mt-0.5 font-mono text-xs font-bold text-emerald-400">
            {!isNoTrade && data.tp1 > 0 ? `${curSymbol}${data.tp1.toFixed(2)}` : "—"}
          </p>
        </div>
        <div className="rounded-xl bg-background/50 p-2.5 border border-border shadow-sm">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
            OPTION TP2 (2.5R)
          </p>
          <p className="mt-0.5 font-mono text-xs font-bold text-emerald-400">
            {!isNoTrade && data.tp2 > 0 ? `${curSymbol}${data.tp2.toFixed(2)}` : "—"}
          </p>
        </div>
        <div className="rounded-xl bg-background/50 p-2.5 border border-border shadow-sm">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground font-medium">
            STOP LOSS (-20%)
          </p>
          <p className="mt-0.5 font-mono text-xs font-bold text-rose-400">
            {!isNoTrade && data.stopLoss > 0 ? `${curSymbol}${data.stopLoss.toFixed(2)}` : "—"}
          </p>
        </div>
      </div>

      {/* Combined F&O Live + Geeks View Plain-English Trade Card */}
      {data.combinedGreeksTrade && (
        <div className="mt-3">
          <CombinedTradeBriefBox trade={data.combinedGreeksTrade} currency={curSymbol} />
        </div>
      )}

      {/* Confluences Gates Strip & News Influence */}
      {data.confluences && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/40 px-3 py-2 text-[10px] font-mono">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-muted-foreground">CONFLUENCE GATES:</span>
            <span
              className={`inline-flex items-center gap-0.5 ${
                data.confluences.structure ? "text-emerald-400" : "text-rose-400"
              }`}
            >
              STR:{data.confluences.structure ? "✓" : "✗"}
            </span>
            <span
              className={`inline-flex items-center gap-0.5 ${
                data.confluences.momentum ? "text-emerald-400" : "text-rose-400"
              }`}
            >
              MOM:{data.confluences.momentum ? "✓" : "✗"}
            </span>
            <span
              className={`inline-flex items-center gap-0.5 ${
                data.confluences.volume ? "text-emerald-400" : "text-rose-400"
              }`}
            >
              VOL:{data.confluences.volume ? "✓" : "✗"}
            </span>
            <span
              className={`inline-flex items-center gap-0.5 ${
                data.confluences.trend ? "text-emerald-400" : "text-rose-400"
              }`}
            >
              TRD:{data.confluences.trend ? "✓" : "✗"}
            </span>
            <span
              className={`inline-flex items-center gap-0.5 ${
                data.confluences.vix ? "text-emerald-400" : "text-rose-400"
              }`}
            >
              VIX:{data.confluences.vix ? "✓" : "✗"}
            </span>
            <span
              className={`inline-flex items-center gap-0.5 ${
                data.confluences.timing ? "text-emerald-400" : "text-rose-400"
              }`}
            >
              TIM:{data.confluences.timing ? "✓" : "✗"}
            </span>
            <span className="rounded bg-primary/10 px-1.5 py-0.5 font-bold text-primary">
              ({data.confluences.passedCount}/{data.confluences.totalCount} Gates)
            </span>
          </div>

          <div className="text-muted-foreground text-[10px]">
            {data.influencingNews && data.influencingNews.length > 0 && (
              <span>Macro Backdrop: {data.influencingNews[0]}</span>
            )}
          </div>
        </div>
      )}

      {/* Educational Disclaimer (Section 13.10) */}
      <p className="mt-2 text-[10px] text-muted-foreground text-center">
        {data.disclaimer}
      </p>
    </section>
  );
}
