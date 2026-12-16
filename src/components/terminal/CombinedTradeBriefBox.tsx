import { useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  ShieldAlert,
} from "lucide-react";
import type { CombinedFnoGreekSummary } from "@/lib/fno-greeks-fusion";
import { formatTimeIst } from "./workstation/unifiedSignal";
import { TermTooltip } from "./workstation/TermTooltip";

interface CombinedTradeBriefBoxProps {
  trade: CombinedFnoGreekSummary;
  onApplyStrike?: (strike: number, type: "CE" | "PE", ltp: number) => void;
  timestampIst?: string | null;
}

function fmtRupee(val: number | undefined | null): string {
  if (val == null || !Number.isFinite(val) || val <= 0) return "—";
  return `₹${val.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function CombinedTradeBriefBox({
  trade,
  onApplyStrike,
  timestampIst,
}: CombinedTradeBriefBoxProps) {
  const [copied, setCopied] = useState(false);

  const isCall = trade.status === "BUY CALL";
  const isNoTrade = trade.status === "NO TRADE";

  const copyMessage = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(trade.plainTextMessage || `${trade.status} ${trade.contract}`)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  };

  const borderTone = isNoTrade
    ? "border-amber-500/60"
    : isCall
      ? "border-success/60"
      : "border-destructive/60";

  const badgeTone = isNoTrade
    ? "border-amber-500/60 bg-amber-500/15 text-amber-300"
    : isCall
      ? "border-success/60 bg-success/15 text-success"
      : "border-destructive/60 bg-destructive/15 text-destructive";

  const displayGrade = isNoTrade ? "WAIT / NO TRADE" : trade.grade;

  return (
    <div className={`nb-card rounded-xl border-2 bg-card p-4 space-y-4 text-[13px] ${borderTone}`}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-border pb-3">
        <div className="flex items-start gap-3">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-2 ${badgeTone}`}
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
              <span
                className={`font-mono text-base font-extrabold uppercase ${isNoTrade ? "text-amber-300" : isCall ? "text-success" : "text-destructive"}`}
              >
                {trade.status}
              </span>
              <span
                className={`rounded border-2 px-2 py-0.5 font-mono text-xs font-bold ${badgeTone}`}
              >
                {displayGrade} · Score {Math.round(trade.combinedScore)}/100
              </span>
              {timestampIst && (
                <span className="font-mono text-xs text-muted-foreground">
                  {formatTimeIst(timestampIst)}
                </span>
              )}
            </div>
            <p className="text-[13px] font-semibold text-foreground">
              Research only. Not a recommendation to trade.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isNoTrade && onApplyStrike && trade.selectedStrike && trade.optionType && (
            <button
              type="button"
              onClick={() =>
                onApplyStrike(
                  trade.selectedStrike as number,
                  trade.optionType as "CE" | "PE",
                  trade.cmp,
                )
              }
              className="nb-btn rounded-lg border-2 border-primary bg-primary px-3 py-1 font-mono text-xs font-bold text-primary-foreground"
            >
              Load {trade.selectedStrike} {trade.optionType}
            </button>
          )}
          <button
            type="button"
            onClick={copyMessage}
            className="nb-btn inline-flex items-center gap-1 rounded-lg border-2 border-border bg-background px-2.5 py-1 font-mono text-xs font-semibold text-foreground"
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

      {isNoTrade ? (
        <div className="rounded-lg border-2 border-amber-500/50 bg-amber-500/10 p-3 space-y-1.5">
          <div className="font-mono text-xs font-bold uppercase text-amber-300 flex items-center gap-1.5">
            <ShieldAlert className="h-4 w-4" />
            Why No Trade Right Now
          </div>
          <p className="text-[13px] text-foreground">{trade.noTradeReason || trade.chartReason}</p>
          {trade.waitForTrigger && (
            <p className="text-[13px] text-muted-foreground">
              <strong className="text-foreground">What to wait for:</strong> {trade.waitForTrigger}
            </p>
          )}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 font-mono">
          <div className="rounded-lg border-2 border-border bg-background/70 p-3">
            <div className="text-xs text-muted-foreground">Contract</div>
            <div className="mt-0.5 text-sm font-extrabold text-foreground">{trade.contract}</div>
            <div className="text-xs text-muted-foreground">
              Expiry {trade.expiry} · 1 Lot = {trade.lotSize}
            </div>
          </div>
          <div className="rounded-lg border-2 border-border bg-background/70 p-3">
            <div className="text-xs text-muted-foreground">Buy Zone (Option)</div>
            <div className="mt-0.5 text-sm font-extrabold text-foreground">
              {fmtRupee(trade.buyZone.min)} – {fmtRupee(trade.buyZone.max)}
            </div>
            <div className="text-xs text-muted-foreground">Current: {fmtRupee(trade.cmp)}</div>
          </div>
          <div className="rounded-lg border-2 border-destructive/50 bg-destructive/10 p-3">
            <div className="text-xs font-bold text-destructive">Single Stop Loss</div>
            <div className="mt-0.5 text-sm font-extrabold text-destructive">
              {fmtRupee(trade.stopLoss)}
            </div>
            <div className="text-xs text-muted-foreground">
              Risk: ₹{Math.round(trade.riskPerLot).toLocaleString("en-IN")} / lot
            </div>
          </div>
          <div className="rounded-lg border-2 border-success/50 bg-success/10 p-3">
            <div className="text-xs font-bold text-success">Single Target</div>
            <div className="mt-0.5 text-sm font-extrabold text-success">
              {fmtRupee(trade.target1)}
            </div>
            <div className="text-xs text-muted-foreground">
              R:R {trade.riskReward} · +₹{Math.round(trade.profitT1PerLot).toLocaleString("en-IN")}{" "}
              / lot
            </div>
          </div>
        </div>
      )}

      {/* Quick Greeks & OI Context with Plain-Language Tooltips */}
      <div className="flex flex-wrap items-center gap-4 rounded-lg border border-border bg-muted/30 px-3 py-2 font-mono text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <TermTooltip term="DELTA" label="Delta:" />
          <strong className="text-foreground">
            {trade.delta != null ? trade.delta.toFixed(2) : "—"}
          </strong>
        </span>
        <span className="inline-flex items-center gap-1">
          <TermTooltip term="THETA" label="Daily Decay:" />
          <strong className="text-amber-300">
            {trade.thetaPerDay != null ? `-₹${Math.abs(trade.thetaPerDay).toFixed(1)}/day` : "—"}
          </strong>
        </span>
        <span className="inline-flex items-center gap-1">
          <TermTooltip term="IV" label="IV:" />
          <strong className="text-foreground">
            {trade.ivPct != null ? `${trade.ivPct.toFixed(1)}%` : "—"}
          </strong>
        </span>
        <span className="inline-flex items-center gap-1">
          <TermTooltip term="PCR" label="PCR:" />
          <strong className="text-foreground">{trade.pcr.toFixed(2)}</strong>
        </span>
        <span>
          Max Pain:{" "}
          <strong className="text-primary">
            {trade.maxPain > 0 ? trade.maxPain.toFixed(0) : "—"}
          </strong>
        </span>
      </div>

      {/* Why This Trade & Simple Step-by-Step Rules — Visible by Default */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border-2 border-border bg-background/70 p-3.5 space-y-2">
          <h4 className="font-mono text-xs font-bold uppercase text-foreground">Why This Trade</h4>
          <ul className="space-y-1.5 text-[13px] text-foreground/95">
            <li>
              <strong className="text-primary">Chart:</strong> {trade.chartReason}
            </li>
            <li>
              <strong className="text-primary">Greeks View:</strong> {trade.greeksReason}
            </li>
            <li>
              <strong className="text-primary">Option Chain OI:</strong> {trade.oiReason}
            </li>
          </ul>
        </div>

        <div className="rounded-lg border-2 border-border bg-background/70 p-3.5 space-y-2">
          <h4 className="font-mono text-xs font-bold uppercase text-foreground flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-success" />
            Step-by-Step Rules
          </h4>
          <ul className="space-y-1 text-[13px] text-foreground/95">
            {trade.actionRules.map((rule, i) => (
              <li key={i}>
                {i + 1}. {rule}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
