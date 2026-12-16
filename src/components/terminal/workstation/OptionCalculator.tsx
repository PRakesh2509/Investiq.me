import { AlertTriangle, Calculator, RotateCcw } from "lucide-react";
import type { WorkstationData } from "./types";
import type { OptionCalculatorState } from "./useOptionCalculator";
import type { UnifiedFnoSignalState } from "./unifiedSignal";

/**
 * Risk & Position Size Calculator bound directly to UnifiedFnoSignalState.
 * Recommended lot size never exceeds the user's capital/risk budget, and
 * Max Loss & Target Profit are displayed prominently in Indian Rupees (₹).
 */
export function OptionCalculator({
  data,
  unified,
  instrument,
  calc,
}: {
  data: WorkstationData;
  unified?: UnifiedFnoSignalState | null;
  instrument: string;
  calc: OptionCalculatorState;
}) {
  const {
    tradingCapital,
    setTradingCapital,
    riskPct,
    setRiskPct,
    manualLots,
    setManualLots,
    resetToRecommended,
    recommendedLots,
    budgetInsufficientForOneLot,
    costPerLot,
    riskPerLot,
    customPremium,
    setCustomPremium,
    selectedContract,
    premium,
    stopLoss,
    target,
    lotSize,
    totalQty,
    capitalInvested,
    maxLoss,
    targetProfit,
    lossPct,
    maxBudget,
  } = calc;

  const sym = unified?.currency || data.currency || "₹";
  const fmtLocale = sym === "$" ? "en-US" : "en-IN";
  const isNoTrade = unified ? unified.verdict === "NO TRADE" : data.direction === "NO TRADE";

  return (
    <section
      aria-label="Risk Calculator"
      className="nb-card rounded-xl border-2 border-border bg-card p-4 sm:p-5 space-y-4 text-[13px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-border pb-3">
        <div className="flex items-center gap-2">
          <Calculator className="h-5 w-5 text-primary" />
          <div>
            <h2 className="font-display text-base font-extrabold text-foreground">
              Position Size &amp; Risk Calculator
            </h2>
            <p className="text-[13px] text-muted-foreground">
              Synced with current {instrument} verdict · Max loss sized strictly to budget
            </p>
          </div>
        </div>
        <span className="rounded border-2 border-border bg-muted/60 px-2.5 py-0.5 font-mono text-xs font-bold text-foreground">
          1 Lot = {lotSize} Qty
        </span>
      </div>

      {isNoTrade && (
        <div className="rounded-lg border-2 border-amber-500/60 bg-amber-500/10 p-3 text-[13px] text-amber-200 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
          <div>
            <strong className="font-bold">Signal Verdict is NO TRADE:</strong>{" "}
            {unified?.failedGates.length
              ? unified.failedGates.join(" ")
              : "Setup filters did not pass."}{" "}
            To test sizing manually, click any Call/Put LTP in Option Chain or enter a hypothetical
            option premium below.
          </div>
        </div>
      )}

      {/* Trading Capital & Risk Tolerance */}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-1.5">
          <span className="font-mono text-xs font-bold uppercase text-muted-foreground">
            Trading Capital ({sym})
          </span>
          <input
            type="number"
            min={1000}
            step={1000}
            value={tradingCapital}
            onChange={(e) => setTradingCapital(Math.max(1000, Number(e.target.value) || 0))}
            className="w-full rounded-lg border-2 border-border bg-background px-3 py-2 font-mono text-sm font-bold text-foreground focus:border-primary focus:outline-none"
          />
        </label>

        <div className="space-y-1.5">
          <span className="font-mono text-xs font-bold uppercase text-muted-foreground block">
            Max Risk Per Trade (%)
          </span>
          <div className="flex gap-2">
            {[1, 1.5, 2].map((r) => {
              const active = riskPct === r;
              return (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRiskPct(r)}
                  className={`nb-btn flex-1 rounded-lg border-2 py-2 font-mono text-xs font-bold transition ${
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:border-primary"
                  }`}
                >
                  {r}%
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Budget vs Recommended Lot Match Box */}
      <div className="grid gap-3 sm:grid-cols-3 rounded-lg border-2 border-border bg-background/70 p-3.5 font-mono">
        <div>
          <div className="text-xs text-muted-foreground">Max Risk Budget ({riskPct}%)</div>
          <div className="mt-0.5 text-base font-extrabold text-foreground">
            {sym}
            {maxBudget.toLocaleString(fmtLocale)}
          </div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Cost / Risk Per Lot</div>
          <div className="mt-0.5 text-sm font-bold text-foreground">
            {costPerLot > 0
              ? `${sym}${Math.round(costPerLot).toLocaleString(fmtLocale)} / ${sym}${Math.round(riskPerLot).toLocaleString(fmtLocale)}`
              : "—"}
          </div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Budget-Safe Recommendation</div>
          <div className="mt-0.5 text-base font-extrabold text-primary">
            {recommendedLots} {recommendedLots === 1 ? "Lot" : "Lots"} ({recommendedLots * lotSize}{" "}
            Qty)
          </div>
        </div>
      </div>

      {budgetInsufficientForOneLot && premium > 0 && (
        <div
          role="alert"
          className="rounded-lg border-2 border-destructive/60 bg-destructive/15 px-3.5 py-2.5 text-[13px] font-semibold text-destructive"
        >
          Your capital ({sym}
          {tradingCapital.toLocaleString(fmtLocale)}) or risk budget ({sym}
          {maxBudget.toLocaleString(fmtLocale)}) cannot accommodate even 1 lot safely (Cost: {sym}
          {Math.round(costPerLot).toLocaleString(fmtLocale)}, Stop-Loss Risk: {sym}
          {Math.round(riskPerLot).toLocaleString(fmtLocale)}). Recommended size is 0 lots.
        </div>
      )}

      {/* Manual Lot Selector & Contract Override */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs font-bold uppercase text-muted-foreground">
              Select Lots ({totalQty} Qty)
            </span>
            {manualLots !== recommendedLots && (
              <button
                type="button"
                onClick={resetToRecommended}
                className="inline-flex items-center gap-1 font-mono text-xs font-bold text-primary hover:underline"
              >
                <RotateCcw className="h-3 w-3" />
                Reset to {recommendedLots}
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {[0, 1, 2, 4, 10].map((lots) => {
              const active = manualLots === lots;
              return (
                <button
                  key={lots}
                  type="button"
                  onClick={() => setManualLots(lots)}
                  className={`nb-btn rounded-lg border-2 px-3 py-1.5 font-mono text-xs font-bold ${
                    active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-foreground hover:border-primary"
                  }`}
                >
                  {lots} {lots === 1 ? "Lot" : "Lots"}
                </button>
              );
            })}
          </div>
        </div>

        <label className="block space-y-1.5">
          <span className="font-mono text-xs font-bold uppercase text-muted-foreground">
            Option Premium Entry ({sym}) — {selectedContract}
          </span>
          <input
            type="number"
            min={0}
            step={0.5}
            placeholder={premium > 0 ? String(premium) : "Enter option premium"}
            value={customPremium}
            onChange={(e) => setCustomPremium(e.target.value)}
            className="w-full rounded-lg border-2 border-border bg-background px-3 py-2 font-mono text-sm font-bold text-foreground focus:border-primary focus:outline-none"
          />
        </label>
      </div>

      {/* Single Consistent Level & Rupee P/L Output */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 font-mono">
        <div className="rounded-lg border-2 border-border bg-background/70 p-3">
          <div className="text-xs text-muted-foreground">Capital Required</div>
          <div className="mt-1 text-base font-extrabold text-foreground">
            {sym}
            {Math.round(capitalInvested).toLocaleString(fmtLocale)}
          </div>
          <div className="text-xs text-muted-foreground">
            Entry: {premium > 0 ? `${sym}${premium.toFixed(2)}` : "—"}
          </div>
        </div>

        <div className="rounded-lg border-2 border-destructive/50 bg-destructive/10 p-3">
          <div className="text-xs font-bold text-destructive">MAX LOSS AT STOP LOSS</div>
          <div className="mt-1 text-lg font-extrabold text-destructive" data-testid="calc-max-loss">
            -{sym}
            {Math.round(maxLoss).toLocaleString(fmtLocale)}
          </div>
          <div className="text-xs text-muted-foreground">
            Single SL: {stopLoss > 0 ? `${sym}${stopLoss.toFixed(2)}` : "—"} (-{lossPct}%)
          </div>
        </div>

        <div className="rounded-lg border-2 border-success/50 bg-success/10 p-3">
          <div className="text-xs font-bold text-success">TARGET PROFIT</div>
          <div className="mt-1 text-lg font-extrabold text-success">
            +{sym}
            {Math.round(targetProfit).toLocaleString(fmtLocale)}
          </div>
          <div className="text-xs text-muted-foreground">
            Single Target: {target > 0 ? `${sym}${target.toFixed(2)}` : "—"}
          </div>
        </div>

        <div className="rounded-lg border-2 border-border bg-background/70 p-3">
          <div className="text-xs text-muted-foreground">Risk-to-Reward</div>
          <div className="mt-1 text-base font-extrabold text-foreground">
            {maxLoss > 0 && targetProfit > 0
              ? `1 : ${(targetProfit / maxLoss).toFixed(2)}`
              : (unified?.riskRewardLabel ?? "—")}
          </div>
          <div className="text-xs text-muted-foreground">Research only · Pre-brokerage</div>
        </div>
      </div>
    </section>
  );
}
