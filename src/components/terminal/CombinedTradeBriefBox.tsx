import { useState } from "react";
import { Check, Copy, Eye, EyeOff, Layers, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import type { CombinedFnoGreekSummary } from "@/lib/fno-greeks-fusion";

interface CombinedTradeBriefBoxProps {
  trade: CombinedFnoGreekSummary;
  currency?: string;
  compact?: boolean;
  onApplyStrike?: (strike: number, type: "CE" | "PE", ltp: number) => void;
}

function fmtInr(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "—";
  return v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function CombinedTradeBriefBox({
  trade,
  currency = "₹",
  compact = false,
  onApplyStrike,
}: CombinedTradeBriefBoxProps) {
  const [copied, setCopied] = useState(false);
  const [showMessagePreview, setShowMessagePreview] = useState(false);

  const isNoTrade = trade.status === "NO TRADE";
  const isCall = trade.status === "BUY CALL";

  const copyPlainMessage = async () => {
    try {
      await navigator.clipboard.writeText(trade.plainTextMessage);
      setCopied(true);
      toast.success("Easy-to-read trade message copied!");
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Could not copy automatically — open preview to copy.");
      setShowMessagePreview(true);
    }
  };

  return (
    <div
      className={`rounded-xl border p-3.5 space-y-3 ${
        isNoTrade
          ? "border-amber-500/35 bg-amber-950/15"
          : isCall
            ? "border-emerald-500/35 bg-emerald-950/15"
            : "border-rose-500/35 bg-rose-950/15"
      }`}
    >
      {/* Top Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-mono text-xs font-bold ${
              isNoTrade
                ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                : isCall
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-rose-500/40 bg-rose-500/15 text-rose-300"
            }`}
          >
            {isNoTrade ? "⏸️ NO TRADE · STAY SAFE" : isCall ? "🟢 BUY CALL" : "🔴 BUY PUT"}
          </span>
          {!isNoTrade && (
            <span className="font-mono text-sm font-bold text-foreground">{trade.contract}</span>
          )}
          <span className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-mono font-semibold text-primary">
            F&amp;O + Geeks Score: {Math.round(trade.combinedScore)}/100
          </span>
          <span className="rounded-md border border-border bg-background/60 px-2 py-0.5 text-[10px] font-mono text-muted-foreground">
            {trade.grade}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!isNoTrade && onApplyStrike && trade.selectedStrike && trade.optionType && trade.cmp > 0 && (
            <button
              type="button"
              onClick={() => onApplyStrike(trade.selectedStrike!, trade.optionType!, trade.cmp)}
              className="inline-flex items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary/20 transition"
            >
              <Layers className="h-3 w-3" /> Use in Calculator
            </button>
          )}
          <button
            type="button"
            onClick={() => void copyPlainMessage()}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-background/70 px-2.5 py-1 text-[11px] font-medium hover:bg-accent transition"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? "Copied" : "Copy Trade Message"}
          </button>
          <button
            type="button"
            onClick={() => setShowMessagePreview((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-background/70 px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground transition"
          >
            {showMessagePreview ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
            {showMessagePreview ? "Hide Text" : "Readable Msg"}
          </button>
        </div>
      </div>

      {/* Levels Grid (for active trade) */}
      {!isNoTrade ? (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5 text-xs">
          <div className="rounded-lg border border-border/70 bg-background/60 p-2">
            <div className="text-[10px] uppercase text-muted-foreground">Buy Zone (Option)</div>
            <div className="mt-0.5 font-mono font-bold text-foreground">
              {currency}
              {fmtInr(trade.buyZone.min)} – {currency}
              {fmtInr(trade.buyZone.max)}
            </div>
            <div className="text-[10px] text-muted-foreground">CMP {currency}{fmtInr(trade.cmp)}</div>
          </div>
          <div className="rounded-lg border border-rose-500/30 bg-background/60 p-2">
            <div className="text-[10px] uppercase text-muted-foreground">Stop Loss</div>
            <div className="mt-0.5 font-mono font-bold text-rose-400">
              {currency}
              {fmtInr(trade.stopLoss)}
            </div>
            <div className="text-[10px] text-rose-300/80">
              Risk {currency}
              {trade.riskPerLot.toLocaleString("en-IN")} / lot
            </div>
          </div>
          <div className="rounded-lg border border-emerald-500/30 bg-background/60 p-2">
            <div className="text-[10px] uppercase text-muted-foreground">Target 1 (Book 50%)</div>
            <div className="mt-0.5 font-mono font-bold text-emerald-400">
              {currency}
              {fmtInr(trade.target1)}
            </div>
            <div className="text-[10px] text-emerald-300/80">
              +{currency}
              {trade.profitT1PerLot.toLocaleString("en-IN")}/lot · Move SL to cost
            </div>
          </div>
          <div className="rounded-lg border border-emerald-500/30 bg-background/60 p-2">
            <div className="text-[10px] uppercase text-muted-foreground">Target 2 ({trade.riskReward})</div>
            <div className="mt-0.5 font-mono font-bold text-emerald-400">
              {currency}
              {fmtInr(trade.target2)}
            </div>
            <div className="text-[10px] text-emerald-300/80">
              +{currency}
              {trade.profitT2PerLot.toLocaleString("en-IN")}/lot
            </div>
          </div>
          <div className="rounded-lg border border-border/70 bg-background/60 p-2">
            <div className="text-[10px] uppercase text-muted-foreground">1 Lot Capital &amp; Greeks</div>
            <div className="mt-0.5 font-mono font-bold text-foreground">
              {currency}
              {trade.lotCost.toLocaleString("en-IN")} ({trade.lotSize} qty)
            </div>
            <div className="text-[10px] text-primary">
              {trade.delta !== null ? `Δ ${Math.abs(trade.delta).toFixed(2)}` : ""}{" "}
              {trade.thetaPerDay !== null ? `· Θ -₹${Math.abs(trade.thetaPerDay).toFixed(1)}/d` : ""}{" "}
              {trade.ivPct !== null ? `· IV ${trade.ivPct.toFixed(1)}%` : ""}
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-amber-500/30 bg-background/50 p-2.5 text-xs space-y-1">
          <div className="font-semibold text-amber-200">
            Why Stay Safe in Cash: {trade.noTradeReason}
          </div>
          {trade.waitForTrigger && (
            <div className="text-muted-foreground">
              <strong>What to wait for:</strong> {trade.waitForTrigger}
            </div>
          )}
        </div>
      )}

      {/* Plain English 3-Part Explanation + Action Rules */}
      {!compact && (
        <div className="grid gap-3 md:grid-cols-2 text-xs">
          <div className="rounded-lg border border-border/60 bg-background/50 p-2.5 space-y-1">
            <div className="flex items-center gap-1.5 font-semibold text-foreground text-[11px] uppercase tracking-wide">
              <ShieldCheck className="h-3.5 w-3.5 text-primary" />
              Why This Trade (Plain English)
            </div>
            <p className="text-muted-foreground">
              <strong className="text-foreground">1. Chart (F&amp;O Live):</strong> {trade.chartReason}
            </p>
            <p className="text-muted-foreground">
              <strong className="text-foreground">2. Greeks (Geeks View):</strong> {trade.greeksReason}
            </p>
            <p className="text-muted-foreground">
              <strong className="text-foreground">3. Option Chain:</strong> {trade.oiReason}
            </p>
          </div>

          <div className="rounded-lg border border-border/60 bg-background/50 p-2.5 space-y-1">
            <div className="font-semibold text-foreground text-[11px] uppercase tracking-wide">
              Simple Step-by-Step Rules
            </div>
            <ul className="space-y-1 text-muted-foreground">
              {trade.actionRules.map((rule, idx) => (
                <li key={idx}>• {rule}</li>
              ))}
            </ul>
            {trade.runnerUpStrikes.length > 1 && !isNoTrade && (
              <div className="pt-1 text-[10px] font-mono text-muted-foreground border-t border-border/40">
                Alternate Greek-checked strikes:{" "}
                {trade.runnerUpStrikes
                  .slice(1, 3)
                  .map(
                    (s) =>
                      `${s.strike} ${s.optionType} (${currency}${s.ltp.toFixed(1)}, Δ${Math.abs(s.delta).toFixed(2)})`,
                  )
                  .join(" · ")}
              </div>
            )}
          </div>
        </div>
      )}

      {showMessagePreview && (
        <pre className="rounded-lg border border-border bg-background/90 p-3 text-[11px] font-mono text-foreground whitespace-pre-wrap overflow-x-auto">
          {trade.plainTextMessage}
        </pre>
      )}
    </div>
  );
}
