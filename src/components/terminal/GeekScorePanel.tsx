import { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronRight,
  Gauge,
  Info,
  ShieldAlert,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type {
  GeekComponentDetail,
  GeekScoreComponentId,
  GeekScorePayload,
} from "@/lib/geek-score-engine";
import type { GeekScoreHistoryPoint } from "@/lib/quant-client";

interface GeekScorePanelProps {
  geekScore: GeekScorePayload;
  history?: GeekScoreHistoryPoint[];
}

const TOOLTIP_STYLE = {
  background: "#0b0f17",
  border: "1px solid #1f2937",
  fontSize: 11,
};

const COMPONENT_ORDER: Array<{ id: GeekScoreComponentId; short: string }> = [
  { id: "market_trend", short: "Trend (20%)" },
  { id: "options_chain", short: "OI/Chain (20%)" },
  { id: "greeks_exposure", short: "Greeks (20%)" },
  { id: "implied_volatility", short: "IV/Vol (15%)" },
  { id: "technical_confirmation", short: "Tech 4x (15%)" },
  { id: "liquidity_execution", short: "Liquidity (10%)" },
];

function scoreToneClass(score: number | null): string {
  if (score === null) return "text-muted-foreground";
  if (score >= 80) return "text-emerald-400";
  if (score >= 70) return "text-success";
  if (score >= 60) return "text-amber-300";
  if (score >= 45) return "text-muted-foreground";
  return "text-destructive";
}

function compatibilityPill(compat: "OPTIMAL" | "MODERATE" | "UNFAVORABLE"): string {
  if (compat === "OPTIMAL") return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
  if (compat === "MODERATE") return "border-amber-500/40 bg-amber-500/10 text-amber-300";
  return "border-destructive/40 bg-destructive/10 text-destructive";
}

function eligibilityPill(status: string): string {
  if (status === "ELIGIBLE") return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
  if (status === "CAUTION_WARNINGS_ACTIVE") {
    return "border-amber-500/40 bg-amber-500/10 text-amber-300";
  }
  return "border-destructive/40 bg-destructive/10 text-destructive";
}

export function GeekScorePanel({ geekScore, history = [] }: GeekScorePanelProps) {
  const [selectedCompId, setSelectedCompId] = useState<GeekScoreComponentId>("market_trend");
  const [drillSide, setDrillSide] = useState<"CE" | "PE">(
    geekScore.preferred_direction === "PE" ? "PE" : "CE",
  );

  const comparisonBarData = useMemo(
    () =>
      COMPONENT_ORDER.map(({ id, short }) => ({
        component: short,
        CE: geekScore.component_scores.CE[id] ?? 0,
        PE: geekScore.component_scores.PE[id] ?? 0,
      })),
    [geekScore.component_scores],
  );

  const historyChartData = useMemo(
    () =>
      history.slice(-25).map((pt) => ({
        time: new Date(pt.ts).toLocaleTimeString("en-IN", {
          hour12: false,
          hour: "2-digit",
          minute: "2-digit",
        }),
        CE: pt.ce_score ?? null,
        PE: pt.pe_score ?? null,
        regime: pt.market_regime,
      })),
    [history],
  );

  const activeDir = geekScore.directions[drillSide];
  const selectedComp: GeekComponentDetail | undefined = activeDir?.components[selectedCompId];

  return (
    <div className="rounded-xl border border-primary/25 bg-background/55 p-4 space-y-4">
      {/* Header Row: Dual CE / PE Geek Scores + Regime + Freshness */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between border-b border-border/70 pb-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Gauge className="h-4 w-4 text-primary" />
            <span className="font-display text-sm font-semibold">
              AI Geek Score Engine ({geekScore.score_version})
            </span>
            <span
              className={`rounded border px-2 py-0.5 text-[10px] font-mono font-semibold ${eligibilityPill(
                geekScore.eligibility_status,
              )}`}
            >
              {geekScore.eligibility_status.replace(/_/g, " ")}
            </span>
            <span className="rounded border border-border bg-surface/60 px-2 py-0.5 text-[10px] font-mono text-foreground">
              Regime: {geekScore.market_regime.replace(/_/g, " ")}
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground font-mono">
            {geekScore.comparison_outcome.replace(/_/g, " ")} · Data Quality:{" "}
            <strong className="text-foreground">{geekScore.data_quality.status}</strong> (CE{" "}
            {geekScore.data_quality.ce_coverage_pct}% / PE {geekScore.data_quality.pe_coverage_pct}
            %)
            {" · "}Calc:{" "}
            {new Date(geekScore.calculation_timestamp).toLocaleTimeString("en-IN", {
              hour12: false,
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            })}{" "}
            IST
          </p>
        </div>

        {/* Side-by-Side Independent CE & PE Scorecards */}
        <div className="flex flex-wrap items-center gap-2.5">
          {(["CE", "PE"] as const).map((side) => {
            const dir = geekScore.directions[side];
            const isSelected = drillSide === side;
            return (
              <button
                key={side}
                type="button"
                onClick={() => setDrillSide(side)}
                className={`rounded-xl border px-3.5 py-2 text-left transition ${
                  isSelected
                    ? "border-primary bg-primary/10"
                    : "border-border bg-surface/60 hover:bg-surface/90"
                }`}
              >
                <div className="flex items-center justify-between gap-3 text-[10px] font-mono text-muted-foreground">
                  <span>
                    {side} GEEK SCORE {dir.selected_strike ? `(@ ${dir.selected_strike})` : ""}
                  </span>
                  <span
                    className={`rounded border px-1.5 py-0.2 ${compatibilityPill(
                      dir.regime_compatibility,
                    )}`}
                  >
                    {dir.regime_compatibility}
                  </span>
                </div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span
                    className={`font-mono text-xl font-bold ${scoreToneClass(dir.final_score)}`}
                  >
                    {dir.final_score !== null ? dir.final_score.toFixed(1) : "N/A"}
                  </span>
                  <span className="text-[10px] font-mono text-muted-foreground">/ 100</span>
                  <span className="text-[11px] font-medium text-foreground">
                    {dir.classification}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 6 Independent Component Score Tiles (Click any tile for raw input drill-down) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] font-mono text-muted-foreground">
          <span>6-Factor Component Breakdown (Click any component to inspect inputs)</span>
          <span>Inspecting: {drillSide} Setup</span>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
          {COMPONENT_ORDER.map(({ id }) => {
            const ceComp = geekScore.directions.CE.components[id];
            const peComp = geekScore.directions.PE.components[id];
            const active = selectedCompId === id;
            const currentComp = drillSide === "CE" ? ceComp : peComp;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSelectedCompId(id)}
                className={`rounded-lg border p-2.5 text-left transition ${
                  active
                    ? "border-primary bg-primary/10 shadow-sm"
                    : "border-border/80 bg-surface/40 hover:bg-surface/70"
                }`}
              >
                <div className="flex items-center justify-between text-[10px] font-mono text-muted-foreground">
                  <span>{(currentComp.weight * 100).toFixed(0)}% Wt</span>
                  <ChevronRight className={`h-3 w-3 ${active ? "text-primary" : "opacity-40"}`} />
                </div>
                <div className="mt-0.5 text-[11px] font-semibold text-foreground truncate">
                  {currentComp.label}
                </div>
                <div className="mt-1.5 flex items-baseline justify-between font-mono text-xs">
                  <span className={scoreToneClass(ceComp.raw_score)}>
                    CE {ceComp.raw_score !== null ? ceComp.raw_score.toFixed(0) : "—"}
                  </span>
                  <span className={scoreToneClass(peComp.raw_score)}>
                    PE {peComp.raw_score !== null ? peComp.raw_score.toFixed(0) : "—"}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Component Drill-Down Drawer */}
      {selectedComp && (
        <div className="rounded-lg border border-border/80 bg-surface/50 p-3 text-xs space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-foreground flex items-center gap-1.5">
              <Info className="h-3.5 w-3.5 text-primary" />
              {selectedComp.label} ({drillSide}) — Raw:{" "}
              {selectedComp.raw_score !== null
                ? `${selectedComp.raw_score.toFixed(1)}/100`
                : "Unavailable"}{" "}
              · Weighted Contribution: +{selectedComp.weighted_contribution.toFixed(2)} pts (
              {(selectedComp.weight * 100).toFixed(0)}% weight)
            </div>
            <span className="text-[10px] font-mono text-muted-foreground">
              Data TS:{" "}
              {new Date(selectedComp.data_timestamp).toLocaleTimeString("en-IN", { hour12: false })}
            </span>
          </div>
          <p className="text-[11px] font-mono text-muted-foreground">{selectedComp.methodology}</p>

          {/* Actual Inputs Grid */}
          {Object.keys(selectedComp.inputs).length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-1.5 font-mono text-[10px]">
              {Object.entries(selectedComp.inputs).map(([k, v]) => (
                <div key={k} className="rounded border border-border/60 bg-background/60 px-2 py-1">
                  <div className="text-muted-foreground truncate">{k}</div>
                  <div className="font-semibold text-foreground truncate">
                    {v === null || v === undefined ? "—" : String(v)}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 4-Check Technical Checklist Detail */}
          {selectedCompId === "technical_confirmation" && activeDir && (
            <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-4 pt-1">
              {activeDir.technical_checklist.checks.map((chk) => (
                <div
                  key={chk.id}
                  className={`rounded border px-2 py-1.5 text-[10px] font-mono ${
                    chk.passed
                      ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-300"
                      : "border-border/60 bg-background/50 text-muted-foreground"
                  }`}
                >
                  <div className="font-semibold">
                    {chk.passed ? "PASS" : "FAIL"} · {chk.label}
                  </div>
                  <div className="opacity-85 truncate" title={chk.note}>
                    {chk.note}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="grid gap-2 md:grid-cols-2 text-[11px]">
            <div className="space-y-1">
              <div className="font-semibold text-success">Supporting Evidence ({drillSide})</div>
              {selectedComp.supporting_evidence.length > 0 ? (
                selectedComp.supporting_evidence.map((e, i) => (
                  <div key={i} className="flex items-start gap-1.5 text-muted-foreground">
                    <CheckCircle2 className="h-3 w-3 mt-0.5 text-success shrink-0" />
                    <span>{e}</span>
                  </div>
                ))
              ) : (
                <p className="text-muted-foreground italic">
                  No strong supporting signal in this factor.
                </p>
              )}
            </div>
            <div className="space-y-1">
              <div className="font-semibold text-amber-300">
                Opposing Evidence / Cautions ({drillSide})
              </div>
              {selectedComp.opposing_evidence.length > 0 ? (
                selectedComp.opposing_evidence.map((e, i) => (
                  <div key={i} className="flex items-start gap-1.5 text-muted-foreground">
                    <AlertTriangle className="h-3 w-3 mt-0.5 text-amber-400 shrink-0" />
                    <span>{e}</span>
                  </div>
                ))
              ) : (
                <p className="text-muted-foreground italic">
                  No opposing friction flagged in this factor.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Charts + AI Explanation Row */}
      <div className="grid gap-3 xl:grid-cols-12">
        {/* CE vs PE Comparison Bar Chart */}
        <div className="xl:col-span-4 rounded-lg border border-border/80 bg-surface/40 p-3 space-y-2">
          <div className="text-[11px] font-semibold flex items-center gap-1.5">
            <Activity className="h-3.5 w-3.5 text-primary" />
            CE vs PE Component Scores (0–100)
          </div>
          <div style={{ height: 170 }}>
            <ResponsiveContainer width="100%" height={170}>
              <BarChart
                data={comparisonBarData}
                margin={{ top: 4, right: 6, left: -24, bottom: 2 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#1f2937" />
                <XAxis dataKey="component" tick={{ fontSize: 9, fill: "#9ca3af" }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 9, fill: "#9ca3af" }} />
                <Tooltip contentStyle={TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: 10 }} />
                <Bar dataKey="CE" fill="#10b981" radius={[3, 3, 0, 0]} />
                <Bar dataKey="PE" fill="#f43f5e" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Historical Geek Score Trend */}
        <div className="xl:col-span-4 rounded-lg border border-border/80 bg-surface/40 p-3 space-y-2">
          <div className="text-[11px] font-semibold">Live Geek Score &amp; Regime History</div>
          {historyChartData.length >= 2 ? (
            <div style={{ height: 170 }}>
              <ResponsiveContainer width="100%" height={170}>
                <LineChart
                  data={historyChartData}
                  margin={{ top: 4, right: 6, left: -24, bottom: 2 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#1f2937" />
                  <XAxis dataKey="time" tick={{ fontSize: 9, fill: "#9ca3af" }} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 9, fill: "#9ca3af" }} />
                  <Tooltip contentStyle={TOOLTIP_STYLE} />
                  <Legend wrapperStyle={{ fontSize: 10 }} />
                  <Line type="monotone" dataKey="CE" stroke="#10b981" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="PE" stroke="#f43f5e" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-[170px] flex items-center justify-center rounded border border-dashed border-border/70 px-3 text-center text-[11px] text-muted-foreground font-mono">
              Collecting live timestamped Geek Score observations ({historyChartData.length}/2
              minimum for trend line). History never synthesized.
            </div>
          )}
        </div>

        {/* Deterministic AI Explanation + Risk Gates */}
        <div className="xl:col-span-4 rounded-lg border border-border/80 bg-surface/40 p-3 space-y-2 text-[11px]">
          <div className="font-semibold flex items-center gap-1.5 text-primary">
            <Brain className="h-3.5 w-3.5" />
            AI Quantitative Score Explanation
          </div>
          <p className="text-foreground leading-relaxed">{geekScore.ai_explanation.summary}</p>
          <div className="space-y-1 font-mono text-[10px] text-muted-foreground">
            <div>{geekScore.ai_explanation.why_ce}</div>
            <div>{geekScore.ai_explanation.why_pe}</div>
            <div className="text-foreground">
              <strong>Strategy Fit:</strong> {geekScore.ai_explanation.strategy_suitability}
            </div>
          </div>

          {geekScore.risk_warnings.length > 0 && (
            <div className="rounded border border-amber-500/30 bg-amber-500/5 px-2 py-1.5 text-[10px] text-amber-300 space-y-0.5">
              <div className="font-semibold flex items-center gap-1">
                <ShieldAlert className="h-3 w-3 shrink-0" />
                Independent Risk Gates ({geekScore.risk_warnings.length})
              </div>
              {geekScore.risk_warnings.slice(0, 3).map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}
        </div>
      </div>

      <p className="text-[10px] font-mono text-muted-foreground">{geekScore.disclaimer}</p>
    </div>
  );
}
