import { useEffect, useState, type ChangeEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Shield,
  Upload,
  X,
  Zap,
  Award,
} from "lucide-react";
import { runHistoricalCsvBacktest, type CsvBacktestReport } from "@/lib/csv-backtest";
import type { BacktestValidationReport } from "@/lib/strategy-backtest";

interface BacktestValidationModalProps {
  report: BacktestValidationReport | null;
  isOpen: boolean;
  onClose: () => void;
}

export default function BacktestValidationModal({
  report,
  isOpen,
  onClose,
}: BacktestValidationModalProps) {
  const [csvReport, setCsvReport] = useState<CsvBacktestReport | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !report) return null;

  const { models, comparativeInsight, instrument, testPeriod } = report;
  const isGlobal =
    ["S&P 500", "NASDAQ 100", "DOW JONES", "SP500", "NASDAQ100", "DOWJONES"].includes(
      (instrument || "").toUpperCase().replace(/[^A-Z0-9]/g, ""),
    ) ||
    (instrument || "").includes("$") ||
    (instrument || "").includes("S&P") ||
    (instrument || "").includes("NASDAQ") ||
    (instrument || "").includes("DOW");
  const curSymbol = isGlobal ? "$" : "₹";
  const numLocale = isGlobal ? "en-US" : "en-IN";

  const handleCsvUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvError(null);
    const text = await file.text();
    const res = runHistoricalCsvBacktest({
      csvText: text,
      instrument,
      lotSize: isGlobal ? 1 : 75,
    });
    if (!res.ok) {
      setCsvError(res.error || "Failed to parse historical OHLCV CSV.");
      setCsvReport(null);
      return;
    }
    setCsvReport(res);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="backtest-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-in fade-in duration-200"
    >
      <div className="relative w-full max-w-5xl rounded-2xl border border-border bg-surface p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto font-mono text-xs">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Award className="h-5 w-5 text-primary" aria-hidden="true" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="backtest-modal-title" className="text-base font-bold text-foreground">
                  ILLUSTRATIVE STATIC BENCHMARK &amp; CSV BACKTEST
                </h2>
                <span className="rounded border border-fuchsia-500/50 bg-fuchsia-500/10 px-2 py-0.5 text-[10px] font-bold uppercase text-fuchsia-300">
                  ILLUSTRATIVE · NOT EMPIRICAL
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Static reference comparison ({instrument} • {testPeriod}) + offline CSV simulator
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close benchmark report"
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground transition"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Explicit Illustrative / Non-Empirical Warning Banner */}
        <div
          role="note"
          aria-label="Static benchmark disclaimer"
          className="rounded-xl border border-amber-500/40 bg-amber-950/20 p-3.5 space-y-2 text-amber-200"
        >
          <div className="flex items-center gap-2 font-bold text-sm text-amber-300">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>ILLUSTRATIVE STATIC REFERENCE MODEL — NOT LIVE BACKTEST EVIDENCE</span>
          </div>
          <p className="text-xs text-foreground/90 leading-relaxed">
            {report.disclaimer} {comparativeInsight.honestEvidenceSummary}
          </p>
          <div className="flex flex-wrap gap-4 pt-1 text-[11px] text-amber-300/90">
            <span>• {comparativeInsight.greeksAlphaImprovement}</span>
            <span>• {comparativeInsight.newsAlphaImprovement}</span>
          </div>
        </div>

        {/* 4 Models Comparative Matrix */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border border-border rounded-xl overflow-hidden">
            <thead className="bg-background/80 border-b border-border text-[10px] uppercase text-muted-foreground">
              <tr>
                <th className="p-3">Model Architecture</th>
                <th className="p-3 text-right">Trades Executed</th>
                <th className="p-3 text-right">Filtered Out</th>
                <th className="p-3 text-right">Win Rate</th>
                <th className="p-3 text-right">Profit Factor</th>
                <th className="p-3 text-right">Max Drawdown</th>
                <th className="p-3 text-right">Sharpe Ratio</th>
                <th className="p-3 text-right">Brier Score</th>
                <th className="p-3 text-right">Net P&amp;L ({curSymbol})</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {models.map((m) => {
                const isUnified = m.modelId === "UNIFIED_MODEL";
                return (
                  <tr
                    key={m.modelId}
                    className={`transition ${isUnified ? "bg-primary/10 font-bold" : "hover:bg-accent/20"
                      }`}
                  >
                    <td className="p-3">
                      <div className="font-bold text-foreground flex items-center gap-1.5">
                        {isUnified && <CheckCircle2 className="h-4 w-4 text-primary" />}
                        {m.modelName}
                      </div>
                      <div className="text-[10px] text-muted-foreground font-normal line-clamp-1">
                        {m.description}
                      </div>
                    </td>
                    <td className="p-3 text-right font-mono text-muted-foreground">
                      {m.tradesExecuted}
                    </td>
                    <td className="p-3 text-right font-mono text-muted-foreground">
                      {m.tradesFilteredOut}
                    </td>
                    <td className="p-3 text-right font-mono">
                      <span
                        className={
                          m.winRatePct >= 65 ? "text-emerald-400 font-bold" : "text-foreground"
                        }
                      >
                        {m.winRatePct}%
                      </span>
                    </td>
                    <td className="p-3 text-right font-mono">
                      <span
                        className={
                          m.profitFactor >= 2.0 ? "text-emerald-400 font-bold" : "text-foreground"
                        }
                      >
                        {m.profitFactor}
                      </span>
                    </td>
                    <td className="p-3 text-right font-mono">
                      <span
                        className={
                          m.maxDrawdownPct <= 10 ? "text-emerald-400 font-bold" : "text-rose-400"
                        }
                      >
                        {m.maxDrawdownPct}%
                      </span>
                    </td>
                    <td className="p-3 text-right font-mono text-foreground">{m.sharpeRatio}</td>
                    <td className="p-3 text-right font-mono text-muted-foreground">
                      {m.brierCalibrationScore}
                    </td>
                    <td className="p-3 text-right font-mono font-bold text-emerald-400">
                      {curSymbol}
                      {m.totalNetPnl.toLocaleString(numLocale)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Historical CSV Import for Offline Walk-Forward Backtest */}
        <div className="rounded-xl border border-border/80 bg-background/40 p-3.5 space-y-2.5 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-foreground flex items-center gap-1.5">
                <Upload className="h-3.5 w-3.5 text-primary" />
                <span>Historical CSV Backtest Import (Offline / Free-Plan Research Mode)</span>
              </div>
              <p className="text-[10px] text-muted-foreground">
                Upload OHLCV CSV (<code>date/timestamp, open, high, low, close, volume</code>, min 30 rows) for zero-lookahead walk-forward simulation.
              </p>
            </div>
            <label className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 font-semibold text-primary hover:bg-primary/20 transition">
              <Upload className="h-3.5 w-3.5" />
              <span>Import OHLCV CSV</span>
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleCsvUpload}
                className="sr-only"
              />
            </label>
          </div>
          {csvError && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2 text-rose-300">
              {csvError}
            </div>
          )}
          {csvReport && csvReport.ok && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-emerald-300 font-semibold">
                <span>
                  CSV Backtest Complete ({csvReport.barsImported} bars · {csvReport.periodStart} → {csvReport.periodEnd})
                </span>
                <span className="text-[10px] uppercase">{csvReport.source}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
                <div>Trades: <strong className="text-foreground">{csvReport.summary.totalTrades}</strong></div>
                <div>Win Rate: <strong className="text-foreground">{csvReport.summary.winRatePct}%</strong></div>
                <div>Profit Factor: <strong className="text-foreground">{csvReport.summary.profitFactor}</strong></div>
                <div>Max DD: <strong className="text-foreground">{csvReport.summary.maxDrawdownPct}%</strong></div>
                <div>
                  Net P&amp;L:{" "}
                  <strong className={csvReport.summary.totalNetPnlInr >= 0 ? "text-emerald-400" : "text-rose-400"}>
                    {curSymbol}{csvReport.summary.totalNetPnlInr.toLocaleString(numLocale)}
                  </strong>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Cost & Slippage Reality Disclosure */}
        <div className="rounded-xl border border-border/80 bg-background/40 p-3 space-y-1 text-[11px] text-muted-foreground">
          <div className="font-bold text-foreground flex items-center gap-1">
            <Shield className="h-3.5 w-3.5 text-primary" />
            <span>Realistic Friction &amp; Regulatory Charges Applied:</span>
          </div>
          <p>
            All backtest runs simulate round-trip execution with{" "}
            {isGlobal
              ? "$1.50 execution fee per order leg, OCC/SEC fees"
              : "flat ₹40 brokerage, 0.125% STT on sell premium, NSE turnover charges, 18% GST, stamp duty"}
            , and dynamic stop-loss gap slippage (0.25% - 0.50%). Survivorship and look-ahead biases
            are strictly eliminated by anchoring on historical timestamps.
          </p>
        </div>

        {/* Footer */}
        <div className="flex justify-end pt-2">
          <button
            onClick={onClose}
            className="rounded-lg bg-primary px-4 py-2 font-bold text-primary-foreground hover:bg-primary/90 transition text-xs"
          >
            Close Report
          </button>
        </div>
      </div>
    </div>
  );
}
