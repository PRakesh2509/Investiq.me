import { useState } from "react";
import { Columns, RefreshCw, Target } from "lucide-react";
import type { InstrumentConfig, WorkstationData } from "./types";
import { formatTimeIst, type UnifiedFnoSignalState } from "./unifiedSignal";
import { TermTooltip } from "./TermTooltip";

function fmtOi(val: number | undefined | null): string {
  if (val == null || !Number.isFinite(val)) return "—";
  if (val >= 1_00_00_000) return `${(val / 1_00_00_000).toFixed(2)}Cr`;
  if (val >= 1_00_000) return `${(val / 1_00_000).toFixed(2)}L`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return String(val);
}

/**
 * Compact, mobile-safe Option Chain view.
 * Shows PCR & Max Pain above the table, highlights ATM strike, and keeps
 * only Strike, LTP, OI, and Change in OI visible by default behind Extra Columns toggle.
 */
export function OptionChainPanel({
  data,
  unified,
  cfg,
  instrument,
  curSymbol,
  isRefreshing,
  onRefresh,
  onSelectStrike,
  onSelectExpiry,
}: {
  data: WorkstationData;
  unified?: UnifiedFnoSignalState | null;
  cfg: InstrumentConfig;
  instrument: string;
  curSymbol: string;
  isRefreshing: boolean;
  onRefresh: () => void;
  onSelectStrike: (strike: number, type: "CE" | "PE", ltp: number) => void;
  onSelectExpiry?: (exp: string) => void;
}) {
  const [showExtraCols, setShowExtraCols] = useState(false);

  const spot = unified?.spotPrice ?? data.spotPrice ?? 0;
  const rows = data.strikes ?? [];

  // Identify exact ATM strike closest to spot price.
  const atmStrike = rows.length
    ? (rows.find((r) => r.isAtm)?.strike ??
      rows.reduce(
        (best, r) => (Math.abs(r.strike - spot) < Math.abs(best.strike - spot) ? r : best),
        rows[0],
      ).strike)
    : null;

  const updatedIst = unified?.lastUpdatedIst ?? formatTimeIst(data.timestampIst);

  return (
    <section
      aria-label="Option Chain"
      className="nb-card rounded-xl border-2 border-border bg-card p-4 sm:p-5 space-y-4"
    >
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-border pb-3">
        <div>
          <h2 className="font-display text-base font-extrabold text-foreground">
            Option Chain ({instrument})
          </h2>
          <p className="text-[13px] font-mono text-muted-foreground">
            Updated {updatedIst} · Step: {cfg.step} pts · Lot Size: {cfg.lotSize} Qty
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(data.expiries ?? []).length > 0 && (
            <label className="inline-flex items-center gap-1.5 font-mono text-[13px]">
              <span className="text-muted-foreground">Expiry:</span>
              <select
                value={data.selectedExpiry}
                onChange={(e) => onSelectExpiry?.(e.target.value)}
                className="rounded-lg border-2 border-border bg-background px-2.5 py-1 text-[13px] font-bold text-foreground focus:border-primary focus:outline-none"
              >
                {data.expiries.map((exp) => (
                  <option key={exp} value={exp}>
                    {exp}
                  </option>
                ))}
              </select>
            </label>
          )}

          <button
            type="button"
            onClick={() => setShowExtraCols((v) => !v)}
            aria-pressed={showExtraCols}
            className={`nb-btn inline-flex items-center gap-1.5 rounded-lg border-2 px-3 py-1 font-mono text-xs font-bold ${
              showExtraCols
                ? "border-primary bg-primary/15 text-primary"
                : "border-border bg-background text-foreground hover:border-primary"
            }`}
          >
            <Columns className="h-3.5 w-3.5" />
            {showExtraCols ? "Hide Extra Columns" : "Extra Columns"}
          </button>

          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            className="nb-btn inline-flex items-center gap-1.5 rounded-lg border-2 border-border bg-background px-3 py-1 font-mono text-xs font-bold text-foreground hover:border-primary disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin text-primary" : ""}`}
            />
            Refresh
          </button>
        </div>
      </div>

      {/* PCR & Max Pain Directly Above Table */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 font-mono text-[13px]">
        <div className="rounded-lg border-2 border-border bg-background/70 p-3">
          <div className="text-xs uppercase text-muted-foreground flex items-center gap-1">
            <TermTooltip term="PCR" label="Put-Call Ratio (PCR)" />
          </div>
          <div className="mt-1 flex items-center gap-2 text-base font-extrabold text-foreground">
            <span>{data.pcr != null ? data.pcr.toFixed(2) : "—"}</span>
            {data.pcr != null && (
              <span
                className={`text-xs font-bold ${
                  data.pcr >= 1 ? "text-success" : "text-destructive"
                }`}
              >
                {data.pcr >= 1.2 ? "(Put Heavy)" : data.pcr <= 0.8 ? "(Call Heavy)" : "(Balanced)"}
              </span>
            )}
          </div>
        </div>

        <div className="rounded-lg border-2 border-border bg-background/70 p-3">
          <div className="text-xs uppercase text-muted-foreground">Max Pain Strike</div>
          <div className="mt-1 flex items-center gap-1.5 text-base font-extrabold text-primary">
            <Target className="h-4 w-4 shrink-0" />
            <span>{data.maxPain ? `${curSymbol}${data.maxPain.toFixed(0)}` : "—"}</span>
          </div>
        </div>

        <div className="rounded-lg border-2 border-border bg-background/70 p-3">
          <div className="text-xs uppercase text-muted-foreground flex items-center gap-1">
            <TermTooltip term="ATM" label="ATM Strike" />
          </div>
          <div className="mt-1 text-base font-extrabold text-foreground">
            {atmStrike ? `${curSymbol}${atmStrike}` : "—"}
          </div>
        </div>

        <div className="rounded-lg border-2 border-border bg-background/70 p-3">
          <div className="text-xs uppercase text-muted-foreground flex items-center gap-1">
            <TermTooltip term="OI" label="OI Summary" />
          </div>
          <div className="mt-1 text-xs font-bold text-foreground truncate">
            {data.putBuildup || data.callBuildup || "Live Open Interest"}
          </div>
        </div>
      </div>

      {/* Table (Internal horizontal scroll only, zero page overflow on 375px) */}
      {rows.length === 0 ? (
        <div className="rounded-lg border-2 border-dashed border-border bg-muted/20 p-6 text-center text-[14px] text-muted-foreground">
          No live option chain strikes are available right now. Check the feed status or try
          refreshing shortly.
        </div>
      ) : (
        <div className="w-full overflow-x-auto rounded-lg border-2 border-border">
          <table className="w-full min-w-[620px] border-collapse text-right font-mono text-[13px]">
            <thead className="border-b-2 border-border bg-muted text-xs uppercase text-foreground">
              <tr>
                <th className="px-3 py-2.5 text-left text-success">Call OI</th>
                <th className="px-3 py-2.5 text-success">Call Chg OI</th>
                {showExtraCols && (
                  <>
                    <th className="px-3 py-2.5 text-muted-foreground">Call IV</th>
                    <th className="px-3 py-2.5 text-muted-foreground">Call Δ</th>
                  </>
                )}
                <th className="px-3 py-2.5 text-success">Call LTP</th>
                <th className="border-x-2 border-border bg-card px-4 py-2.5 text-center font-extrabold text-foreground">
                  Strike
                </th>
                <th className="px-3 py-2.5 text-destructive">Put LTP</th>
                {showExtraCols && (
                  <>
                    <th className="px-3 py-2.5 text-muted-foreground">Put Δ</th>
                    <th className="px-3 py-2.5 text-muted-foreground">Put IV</th>
                  </>
                )}
                <th className="px-3 py-2.5 text-destructive">Put Chg OI</th>
                <th className="px-3 py-2.5 text-right text-destructive">Put OI</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border bg-background/60">
              {rows.map((row) => {
                const isAtm = atmStrike === row.strike;
                return (
                  <tr
                    key={row.strike}
                    className={`transition ${
                      isAtm ? "bg-primary/15 font-bold" : "hover:bg-muted/40"
                    }`}
                  >
                    <td className="px-3 py-2 text-left text-foreground">{fmtOi(row.callOi)}</td>
                    <td
                      className={`px-3 py-2 ${
                        (row.callOiChg ?? 0) >= 0 ? "text-success" : "text-destructive"
                      }`}
                    >
                      {(row.callOiChg ?? 0) >= 0 ? "+" : ""}
                      {fmtOi(row.callOiChg)}
                    </td>
                    {showExtraCols && (
                      <>
                        <td className="px-3 py-2 text-muted-foreground">
                          {row.callIv != null ? `${row.callIv.toFixed(1)}%` : "—"}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {row.callDelta != null ? row.callDelta.toFixed(2) : "—"}
                        </td>
                      </>
                    )}
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() => onSelectStrike(row.strike, "CE", row.callLtp)}
                        className="rounded border border-success/40 bg-success/10 px-2 py-0.5 font-bold text-success hover:bg-success/20"
                        title={`Load ${row.strike} CE into Risk Calculator`}
                      >
                        {curSymbol}
                        {row.callLtp.toFixed(2)}
                      </button>
                    </td>

                    <td
                      className={`border-x-2 border-border px-4 py-2 text-center font-extrabold ${
                        isAtm ? "bg-primary/25 text-primary" : "bg-card/80 text-foreground"
                      }`}
                    >
                      <span>{row.strike}</span>
                      {isAtm && (
                        <span className="ml-1.5 rounded bg-primary px-1.5 py-0.5 text-[10px] font-bold text-primary-foreground">
                          ATM
                        </span>
                      )}
                    </td>

                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() => onSelectStrike(row.strike, "PE", row.putLtp)}
                        className="rounded border border-destructive/40 bg-destructive/10 px-2 py-0.5 font-bold text-destructive hover:bg-destructive/20"
                        title={`Load ${row.strike} PE into Risk Calculator`}
                      >
                        {curSymbol}
                        {row.putLtp.toFixed(2)}
                      </button>
                    </td>
                    {showExtraCols && (
                      <>
                        <td className="px-3 py-2 text-muted-foreground">
                          {row.putDelta != null ? row.putDelta.toFixed(2) : "—"}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {row.putIv != null ? `${row.putIv.toFixed(1)}%` : "—"}
                        </td>
                      </>
                    )}
                    <td
                      className={`px-3 py-2 ${
                        (row.putOiChg ?? 0) >= 0 ? "text-success" : "text-destructive"
                      }`}
                    >
                      {(row.putOiChg ?? 0) >= 0 ? "+" : ""}
                      {fmtOi(row.putOiChg)}
                    </td>
                    <td className="px-3 py-2 text-right text-foreground">{fmtOi(row.putOi)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
