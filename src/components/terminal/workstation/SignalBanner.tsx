import { useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import type { WorkstationData } from "./types";
import type { UnifiedFnoSignalState } from "./unifiedSignal";
import { TermTooltip } from "./TermTooltip";

/**
 * Single authoritative Trade Card for the Signal tab.
 * Reads all values (verdict, contract, single Stop Loss, single Target, gate failures,
 * "Why this trade", step-by-step rules) from UnifiedFnoSignalState so nothing can ever conflict.
 */
export function SignalBanner({
  data,
  unified,
  curSymbol,
  onLoadStrike,
}: {
  data: WorkstationData;
  unified: UnifiedFnoSignalState;
  curSymbol: string;
  onLoadStrike?: (strike: number, type: "CE" | "PE", ltp: number) => void;
}) {
  const [copied, setCopied] = useState(false);

  const isNoTrade = unified.verdict === "NO TRADE";
  const isCall = unified.verdict === "BUY CALL";

  const borderTone = isNoTrade
    ? "border-amber-500/60"
    : isCall
      ? "border-success/60"
      : "border-destructive/60";

  const pillTone = isNoTrade
    ? "border-amber-500/60 bg-amber-500/15 text-amber-300"
    : isCall
      ? "border-success/60 bg-success/15 text-success"
      : "border-destructive/60 bg-destructive/15 text-destructive";

  const copySummary = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    const text = isNoTrade
      ? `NO TRADE · ${unified.instrument} (${unified.lastUpdatedIst})\nReason: ${
          unified.failedGates.length ? unified.failedGates.join(" ") : unified.topReasons.join(" ")
        }\nResearch only. Not a recommendation to trade.`
      : `${unified.verdict} · ${unified.contractName} (${unified.lastUpdatedIst})\nEntry: ${curSymbol}${unified.entryPrice.toFixed(2)} | Target: ${curSymbol}${unified.target.toFixed(2)} | Stop Loss: ${curSymbol}${unified.stopLoss.toFixed(2)}\nScore: ${unified.score}/100 | R:R ${unified.riskRewardLabel}\nWhy: ${unified.whyThisTrade.join(" ")}\nResearch only. Not a recommendation to trade.`;

    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  };

  const fusionSummary = data.combinedGreeksTrade;

  return (
    <section
      aria-label="Active Trade Signal"
      className={`nb-card rounded-xl border-2 bg-card p-4 sm:p-5 space-y-4 text-[13px] ${borderTone}`}
    >
      {/* Card Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-border pb-3">
        <div className="flex items-start gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border-2 ${pillTone}`}
          >
            {isNoTrade ? (
              <AlertCircle className="h-5 w-5" />
            ) : isCall ? (
              <ArrowUp className="h-5 w-5" />
            ) : (
              <ArrowDown className="h-5 w-5" />
            )}
          </div>

          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                className={`font-mono text-base sm:text-lg font-extrabold uppercase tracking-wide ${
                  isNoTrade ? "text-amber-300" : isCall ? "text-success" : "text-destructive"
                }`}
              >
                {unified.verdict}
              </h2>
              <span
                className={`rounded border-2 px-2 py-0.5 font-mono text-xs font-bold ${pillTone}`}
              >
                {unified.gradeLabel} · Score {unified.score}/100
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                Updated {unified.lastUpdatedIst}
              </span>
            </div>
            <p className="text-[13px] font-semibold text-foreground">
              Research only. Not a recommendation to trade.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isNoTrade && onLoadStrike && unified.selectedStrike && unified.optionType && (
            <button
              type="button"
              onClick={() =>
                onLoadStrike(
                  unified.selectedStrike as number,
                  unified.optionType as "CE" | "PE",
                  unified.entryPrice,
                )
              }
              className="nb-btn rounded-lg border-2 border-primary bg-primary px-3 py-1.5 font-mono text-xs font-bold text-primary-foreground"
            >
              Send to Calculator
            </button>
          )}
          <button
            type="button"
            onClick={copySummary}
            className="nb-btn inline-flex items-center gap-1.5 rounded-lg border-2 border-border bg-background px-3 py-1.5 font-mono text-xs font-semibold text-foreground"
          >
            {copied ? (
              <ClipboardCheck className="h-3.5 w-3.5 text-success" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            {copied ? "Copied" : "Copy Brief"}
          </button>
        </div>
      </div>

      {/* Explicit Gate Failure / Caution Banner */}
      {isNoTrade ? (
        <div
          role="status"
          className="rounded-lg border-2 border-amber-500/60 bg-amber-500/10 p-3.5 space-y-1.5"
        >
          <div className="flex items-center gap-1.5 font-mono text-xs font-bold uppercase text-amber-300">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            Capital Protection Active — Wait In Cash
          </div>
          {unified.failedGates.length > 0 && (
            <p className="text-[14px] font-bold text-foreground">{unified.failedGates.join(" ")}</p>
          )}
          <p className="text-[13px] text-muted-foreground">
            {unified.waitForTrigger ||
              "Wait for all 7 confluence checks and market filters to turn green before entering any trade."}
          </p>
        </div>
      ) : (
        /* Single Entry / Single Target / Single Stop Loss */
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 font-mono">
          <div className="rounded-lg border-2 border-border bg-background/70 p-3">
            <div className="text-xs text-muted-foreground flex items-center gap-1">
              <TermTooltip term="ATM" label="Contract Strike" />
            </div>
            <div className="mt-1 text-sm font-extrabold text-foreground">
              {unified.contractName}
            </div>
            <div className="text-xs text-muted-foreground">
              Expiry {unified.expiryDate || "Current"} · 1 Lot = {unified.lotSize} Qty
            </div>
          </div>

          <div className="rounded-lg border-2 border-border bg-background/70 p-3">
            <div className="text-xs text-muted-foreground">Option Entry Zone</div>
            <div className="mt-1 text-sm font-extrabold text-foreground">
              {unified.entryPrice > 0 ? `${curSymbol}${unified.entryPrice.toFixed(2)}` : "—"}
            </div>
            <div className="text-xs text-muted-foreground">
              {unified.buyZoneMin > 0 && unified.buyZoneMax > 0
                ? `Zone ${curSymbol}${unified.buyZoneMin.toFixed(2)} – ${curSymbol}${unified.buyZoneMax.toFixed(2)}`
                : `Spot ${curSymbol}${unified.spotPrice.toFixed(2)}`}
            </div>
          </div>

          <div className="rounded-lg border-2 border-destructive/60 bg-destructive/10 p-3">
            <div className="text-xs font-bold text-destructive">Single Stop Loss</div>
            <div className="mt-1 text-sm font-extrabold text-destructive">
              {unified.stopLoss > 0 ? `${curSymbol}${unified.stopLoss.toFixed(2)}` : "—"}
            </div>
            <div className="text-xs text-muted-foreground">Strict exit below stop loss</div>
          </div>

          <div className="rounded-lg border-2 border-success/60 bg-success/10 p-3">
            <div className="text-xs font-bold text-success">Single Target</div>
            <div className="mt-1 text-sm font-extrabold text-success">
              {unified.target > 0 ? `${curSymbol}${unified.target.toFixed(2)}` : "—"}
            </div>
            <div className="text-xs text-muted-foreground">
              Risk:Reward {unified.riskRewardLabel}
            </div>
          </div>
        </div>
      )}

      {/* Key Greek & Option Chain Context with Glossary Tooltips */}
      <div className="flex flex-wrap items-center gap-4 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5 font-mono text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <TermTooltip term="PCR" label="PCR:" />
          <strong className="text-foreground">
            {data.pcr != null ? data.pcr.toFixed(2) : "—"}
          </strong>
        </span>
        <span className="inline-flex items-center gap-1">
          <TermTooltip term="DELTA" label="Delta:" />
          <strong className="text-foreground">
            {fusionSummary?.delta != null ? fusionSummary.delta.toFixed(2) : "—"}
          </strong>
        </span>
        <span className="inline-flex items-center gap-1">
          <TermTooltip term="THETA" label="Daily Decay:" />
          <strong className="text-amber-300">
            {fusionSummary?.thetaPerDay != null
              ? `-${curSymbol}${Math.abs(fusionSummary.thetaPerDay).toFixed(1)}/day`
              : "—"}
          </strong>
        </span>
        <span className="inline-flex items-center gap-1">
          <TermTooltip term="IV" label="IV:" />
          <strong className="text-foreground">
            {fusionSummary?.ivPct != null ? `${fusionSummary.ivPct.toFixed(1)}%` : "—"}
          </strong>
        </span>
        <span className="inline-flex items-center gap-1">
          <TermTooltip term="OI" label="Max Pain:" />
          <strong className="text-primary">
            {data.maxPain ? `${curSymbol}${data.maxPain.toFixed(0)}` : "—"}
          </strong>
        </span>
      </div>

      {/* Why This Trade & Step-by-Step Rules — Expanded By Default */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border-2 border-border bg-background/70 p-4 space-y-2">
          <h3 className="font-mono text-xs font-bold uppercase text-foreground">Why This Trade</h3>
          <ul className="space-y-1.5 text-[13px] leading-relaxed text-foreground/95">
            {unified.whyThisTrade.map((reason, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="rounded-lg border-2 border-border bg-background/70 p-4 space-y-2">
          <h3 className="font-mono text-xs font-bold uppercase text-foreground">
            Step-by-Step Rules
          </h3>
          <ol className="space-y-1.5 text-[13px] leading-relaxed text-foreground/95">
            {unified.actionRules.map((rule, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <span className="font-mono text-xs font-bold text-primary shrink-0">
                  {idx + 1}.
                </span>
                <span>{rule}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>

      {/* Risk & Confluence Gates */}
      <div className="rounded-lg border-2 border-border bg-background/70 p-3.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-xs font-bold uppercase text-foreground flex items-center gap-1.5">
            <TermTooltip term="CONFLUENCE" label="Confluence & Risk Gates" />
          </span>
          <span className="font-mono text-xs font-bold text-primary">
            {unified.riskGates.filter((g) => g.passed).length}/{unified.riskGates.length} Passed
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          {unified.riskGates.map((gate) => (
            <span
              key={gate.id}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-xs font-bold ${
                gate.passed
                  ? "border-success/50 bg-success/10 text-success"
                  : "border-destructive/60 bg-destructive/15 text-destructive"
              }`}
            >
              {gate.passed ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : (
                <XCircle className="h-3.5 w-3.5" />
              )}
              {gate.label}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}
