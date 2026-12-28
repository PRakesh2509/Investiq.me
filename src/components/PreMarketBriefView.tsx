import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Clock, Lock, RefreshCw, ShieldAlert } from "lucide-react";
import type {
  BriefBias,
  BriefConfidence,
  PreMarketFiveIndexBrief,
} from "@/lib/premarket-brief-engine";

async function fetchFiveIndexBrief(force = false): Promise<PreMarketFiveIndexBrief> {
  const res = await fetch(`/api/premarket/brief${force ? "?refresh=1" : ""}`, {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`5-Index brief service returned HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    ok: boolean;
    data?: PreMarketFiveIndexBrief;
    error?: string;
  };
  if (!json.ok || !json.data) {
    throw new Error(json.error ?? "Pre-market brief unavailable");
  }
  return json.data;
}

function fmtNum(v: number | null | undefined, dp = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "Unavailable";
  return v.toLocaleString("en-IN", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

function fmtSigned(v: number | null | undefined, dp = 2, suffix = ""): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "Unavailable";
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(dp)}${suffix}`;
}

function biasBadgeClass(bias: BriefBias): string {
  if (bias === "Bullish") return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
  if (bias === "Bearish") return "border-rose-500/40 bg-rose-500/15 text-rose-300";
  if (bias === "Neutral") return "border-amber-500/40 bg-amber-500/15 text-amber-300";
  return "border-slate-500/40 bg-slate-500/15 text-slate-300";
}

function confidenceBadgeClass(c: BriefConfidence): string {
  if (c === "High") return "text-emerald-400";
  if (c === "Medium") return "text-amber-400";
  return "text-rose-400";
}

function stageLabel(brief: PreMarketFiveIndexBrief): string {
  switch (brief.runStage) {
    case "FIRST_0900":
      return "09:00 AM IST · First Brief";
    case "REFRESH_0910":
      return "09:10 AM IST · Pre-Open Refresh";
    case "LOCKED_0914":
      return brief.lockedAtIst ? `Locked · ${brief.lockedAtIst}` : "Locked at 09:14 AM IST";
    case "AWAITING_900_IST":
      return "Pre-09:00 IST Preview";
    case "CLOSED_HOLIDAY_OR_WEEKEND":
      return brief.statusReason || "NSE Closed (Holiday / Weekend)";
  }
}

function statusPillClass(status: string): string {
  if (status === "AVAILABLE") return "border-emerald-500/35 bg-emerald-500/10 text-emerald-300";
  if (status === "COMPUTED" || status === "PROXY")
    return "border-cyan-500/35 bg-cyan-500/10 text-cyan-300";
  return "border-rose-500/35 bg-rose-500/10 text-rose-300";
}

export function PreMarketBriefView() {
  const [forceNonce, setForceNonce] = useState(0);

  const {
    data: brief,
    isLoading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: ["premarket-5index-brief", forceNonce],
    queryFn: () => fetchFiveIndexBrief(forceNonce > 0),
    refetchInterval: 45_000,
    staleTime: 20_000,
  });

  if (isLoading) {
    return (
      <div className="space-y-3 rounded-xl border border-border/70 bg-background/40 p-4">
        <div className="h-5 w-64 animate-pulse rounded bg-muted" />
        <div className="grid gap-3 md:grid-cols-3 lg:grid-cols-5">
          {[1, 2, 3, 4, 5].map((n) => (
            <div key={n} className="h-44 animate-pulse rounded-xl bg-muted/60" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !brief) {
    return (
      <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-200">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-rose-400" />
            <span>{(error as Error)?.message ?? "Unable to load 5-Index Pre-Market Brief."}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setForceNonce((n) => n + 1);
              void refetch();
            }}
            className="rounded-lg border border-border bg-background/70 px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Volatility Discipline Reminder */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
        <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 shrink-0 text-amber-400" />
          <span className="font-medium">{brief.reminder}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full border border-border bg-background/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground">
            {brief.locked && <Lock className="h-3 w-3 text-amber-400" />}
            {stageLabel(brief)}
          </span>
          <button
            type="button"
            onClick={() => {
              setForceNonce((n) => n + 1);
              void refetch();
            }}
            disabled={isFetching || brief.locked}
            title={
              brief.locked
                ? "Daily brief is locked after 09:14 AM IST"
                : "Refresh live pre-market inputs"
            }
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-background/70 px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-accent disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${isFetching ? "animate-spin" : ""}`} />
            {brief.locked ? "Locked" : "Sync Brief"}
          </button>
        </div>
      </div>

      {/* Fail-closed Upstox Unavailable Banner */}
      {brief.status === "UPSTOX_UNAVAILABLE" && (
        <div className="flex items-start gap-3 rounded-xl border border-rose-500/45 bg-rose-500/10 p-4 text-xs text-rose-200">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
          <div>
            <p className="font-semibold text-rose-300">
              Upstox Data Unavailable — Brief Halted (Fail-Closed)
            </p>
            <p className="mt-1 text-rose-200/90">{brief.statusReason}</p>
            <p className="mt-1 text-[11px] text-rose-300/80">
              No stale or estimated brief is shown. Connect or refresh your Upstox Access Token in
              the Admin Panel and click Sync Brief.
            </p>
          </div>
        </div>
      )}

      {brief.status === "MARKET_CLOSED" && (
        <div className="rounded-xl border border-slate-500/40 bg-slate-500/10 px-4 py-3 text-xs text-slate-300">
          <strong>NSE Closed:</strong> {brief.statusReason} ({brief.timestampIst})
        </div>
      )}

      {/* Composite Brief Summary Strip */}
      {brief.status !== "UPSTOX_UNAVAILABLE" && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <p className="text-[11px] text-muted-foreground">Composite Bias</p>
              <div className="mt-1.5 flex items-center gap-2">
                <span
                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${biasBadgeClass(brief.bias)}`}
                >
                  {brief.bias}
                  {brief.strength ? ` (${brief.strength})` : ""}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                Score:{" "}
                <span className="font-semibold text-foreground">
                  {fmtSigned(brief.compositeScore, 3)}
                </span>{" "}
                / ±1.00
              </p>
            </div>

            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <p className="text-[11px] text-muted-foreground">Confidence &amp; VIX Regime</p>
              <p
                className={`mt-1.5 font-display text-base font-bold ${confidenceBadgeClass(brief.confidence)}`}
              >
                {brief.confidence} Confidence
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                VIX:{" "}
                <span className="font-medium text-foreground tabular-nums">
                  {fmtNum(brief.indiaVixValue, 2)}
                </span>{" "}
                ({brief.vixRegime})
              </p>
            </div>

            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <p className="text-[11px] text-muted-foreground">Gift Gap &amp; US Avg (45% / 30%)</p>
              <p className="mt-1.5 font-display text-base font-bold tabular-nums">
                {fmtSigned(brief.giftGapPct, 2, "%")} · {fmtSigned(brief.usAvgPct, 2, "%")}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Gift Nifty gap vs Nifty prev close · SPX/Nasdaq avg
              </p>
            </div>

            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <p className="text-[11px] text-muted-foreground">NSE Breadth (25%)</p>
              <p className="mt-1.5 font-display text-base font-bold tabular-nums">
                {brief.breadthRatio !== null
                  ? `${brief.breadthRatio.toFixed(2)} A/D`
                  : "Unavailable"}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground capitalize">
                Mode: {brief.breadthLabel}
                {brief.unavailableInputs.length > 0 &&
                  ` · Missing: ${brief.unavailableInputs.join(", ")}`}
              </p>
            </div>

            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <p className="text-[11px] text-muted-foreground">Brief Timestamp (IST)</p>
              <p className="mt-1.5 font-mono text-xs font-semibold text-foreground">
                {brief.timestampIst}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Schedule: 09:00 &amp; 09:10 IST · Lock 09:14 IST
              </p>
            </div>
          </div>

          {/* 5 Index Cards */}
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
            {brief.indices.map((idx) => (
              <div
                key={idx.index}
                className="flex flex-col justify-between rounded-xl border border-border/70 bg-background/55 p-3.5 space-y-2.5"
              >
                <div>
                  <div className="flex items-center justify-between gap-1.5">
                    <h3 className="font-display text-sm font-bold text-foreground">{idx.index}</h3>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${biasBadgeClass(idx.bias)}`}
                    >
                      {idx.bias}
                      {idx.strength ? ` · ${idx.strength}` : ""}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
                    Prev Close:{" "}
                    <span className="font-semibold text-foreground">
                      {fmtNum(idx.previousClose, 2)}
                    </span>
                  </p>
                </div>

                <div className="space-y-1 rounded-lg border border-border/60 bg-surface/50 p-2.5 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Est. Open</span>
                    <span className="font-semibold text-foreground tabular-nums">
                      {fmtNum(idx.estimatedOpen, 2)}{" "}
                      <span className="ml-1 rounded bg-muted px-1 py-0.5 text-[9px] uppercase text-muted-foreground">
                        {idx.gapSourceLabel}
                      </span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Expected Range</span>
                    <span className="font-semibold text-primary tabular-nums">
                      {idx.expectedRange
                        ? `${fmtNum(idx.expectedRange.low, 0)} – ${fmtNum(idx.expectedRange.high, 0)}`
                        : "Unavailable"}
                    </span>
                  </div>
                  <p className="text-[10px] text-muted-foreground">
                    {idx.expectedRange
                      ? `±${idx.expectedRange.widenedMovePct.toFixed(2)}% (${
                          idx.expectedRange.volatilityBasis === "BANK_NIFTY_20D_RV"
                            ? "Bank Nifty 20d RV"
                            : "India VIX / √252"
                        })`
                      : (idx.rangeUnavailableReason ?? "Range unavailable")}
                  </p>
                </div>

                <div className="space-y-0.5 text-[10px] text-muted-foreground tabular-nums">
                  <div className="flex justify-between">
                    <span>20d Realized Vol</span>
                    <span className="text-foreground">
                      {idx.realizedVol20dAnnualizedPct !== null
                        ? `${idx.realizedVol20dAnnualizedPct.toFixed(2)}% ann (${idx.realizedVol20dDailyPct?.toFixed(2)}%/d)`
                        : "Unavailable"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Pre-Open Indicative</span>
                    <span className="text-foreground">
                      {idx.indicativePreOpen !== null ? fmtNum(idx.indicativePreOpen, 2) : "—"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Confidence / VIX</span>
                    <span className={confidenceBadgeClass(idx.confidence)}>
                      {idx.confidence} · {idx.vixRegime}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* Explicit Input Table (including Unavailable Inputs Marked) */}
      <div className="overflow-x-auto rounded-xl border border-border/70 bg-background/45">
        <div className="flex items-center justify-between border-b border-border/70 px-3.5 py-2">
          <span className="text-xs font-semibold text-foreground">
            Pre-Market Inputs &amp; Provenance Table
          </span>
          <span className="font-mono text-[11px] text-muted-foreground">{brief.timestampIst}</span>
        </div>
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border/60 text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="px-3 py-2">Input</th>
              <th className="px-3 py-2">Value</th>
              <th className="px-3 py-2">Signal</th>
              <th className="px-3 py-2">Weight</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Source / Note</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {brief.inputTable.map((row) => (
              <tr key={row.key}>
                <td className="px-3 py-2 font-medium text-foreground">{row.label}</td>
                <td className="px-3 py-2 font-mono text-[11px] tabular-nums">{row.valueDisplay}</td>
                <td className="px-3 py-2 font-mono tabular-nums">
                  {row.signal === null ? "—" : row.signal > 0 ? "+1" : row.signal < 0 ? "-1" : "0"}
                </td>
                <td className="px-3 py-2 tabular-nums">
                  {row.weight !== null ? `${Math.round(row.weight * 100)}%` : "—"}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusPillClass(row.status)}`}
                  >
                    {row.status}
                  </span>
                </td>
                <td className="px-3 py-2 text-[11px] text-muted-foreground">
                  {row.source}
                  {row.note ? ` · ${row.note}` : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mandatory Probationary Disclaimer */}
      <p className="text-right text-[11px] text-muted-foreground">{brief.disclaimer}</p>
    </div>
  );
}
