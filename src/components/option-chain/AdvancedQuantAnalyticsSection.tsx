import { useMemo, useState } from "react";
import { Brain, Flame, Layers, Play, ShieldAlert, TrendingUp } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  runQuantStressSimulator,
  type GeekAlgorithmParams,
  type GeekStrikeRow,
  type GeekViewPayload,
} from "@/lib/quant-client";
import type { StrategyScenarioReport } from "@/lib/scenario-simulator";

const TOOLTIP_STYLE = {
  background: "#0b0f17",
  border: "1px solid #1f2937",
  fontSize: 11,
};

function fmtNum(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  return val.toFixed(digits);
}

function fmtCompact(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  return Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 2 }).format(val);
}

interface AdvancedQuantAnalyticsSectionProps {
  payload: GeekViewPayload;
  gv: NonNullable<GeekViewPayload["geek_view"]>;
  rows: GeekStrikeRow[];
  algo: GeekAlgorithmParams;
}

export function AdvancedQuantAnalyticsSection({
  payload,
  gv,
  rows,
  algo,
}: AdvancedQuantAnalyticsSectionProps) {
  const [simType, setSimType] = useState<"CE" | "PE">("CE");
  const [simAction, setSimAction] = useState<"BUY" | "SELL">("BUY");
  const [spotShockPct, setSpotShockPct] = useState<string>("-2");
  const [ivShockPp, setIvShockPp] = useState<string>("5");
  const [daysDecay, setDaysDecay] = useState<string>("1");
  const [simLoading, setSimLoading] = useState<boolean>(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simReport, setSimReport] = useState<StrategyScenarioReport | null>(null);

  const atmRow = useMemo(
    () => rows.find((r) => r.is_atm) ?? rows[Math.floor(rows.length / 2)],
    [rows],
  );

  const uniqueSurfaceExpiries = useMemo(() => {
    const surface = gv.iv_surface ?? [];
    return [...new Set(surface.map((s) => s.expiry))];
  }, [gv.iv_surface]);

  const handleRunStressSim = async () => {
    if (!atmRow || !payload.spot_price || !payload.algorithm_config) {
      setSimError("Live ATM strike, spot price, and IV required for Black-76 stress simulation.");
      return;
    }
    const legPrice = simType === "CE" ? atmRow.ce_ltp : atmRow.pe_ltp;
    const legIv =
      (simType === "CE" ? atmRow.ce_iv : atmRow.pe_iv) ?? gv.iv_smile_and_skew.atm_iv ?? 15;
    if (!legPrice || legPrice <= 0) {
      setSimError(`Selected ATM ${simType} contract lacks a valid positive LTP.`);
      return;
    }

    setSimLoading(true);
    setSimError(null);
    try {
      const lotSize = payload.lot_size ?? 75;
      const res = await runQuantStressSimulator({
        strategyName: `${payload.underlying} ATM ${atmRow.strike} ${simType} (${simAction})`,
        underlyingSpot: payload.spot_price,
        futuresPrice: payload.forward_price,
        daysToExpiry: payload.algorithm_config.days_to_expiry,
        lotSize,
        riskFreeRate: algo.riskFreeRatePct / 100,
        dividendYield: algo.dividendYieldPct / 100,
        pricingModel: algo.model,
        dteBasis: algo.dteBasis,
        legs: [
          {
            id: "atm_sim_leg",
            strike: atmRow.strike,
            type: simType,
            action: simAction,
            quantity: lotSize,
            entryPrice: legPrice,
            currentPrice: legPrice,
            iv: legIv,
          },
        ],
        customScenario: {
          spotChangePct: Number(spotShockPct) || 0,
          ivChangePctPoints: Number(ivShockPp) || 0,
          daysElapsed: Math.max(0, Number(daysDecay) || 0),
          slippagePct: 0.25,
        },
      });
      if (!res.ok || !res.report) {
        throw new Error(res.error || "Stress simulator returned empty report");
      }
      setSimReport(res.report);
    } catch (e) {
      setSimError(e instanceof Error ? e.message : "Failed to run Black-76 stress simulation");
    } finally {
      setSimLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Row 5: Advanced Exposures (DEX, Gross vs Signed GEX, IV Surface, Theta & PCR Breakdown) */}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {/* 19. Delta Exposure (DEX) & Gross vs Assumed GEX */}
        <div className="rounded-xl border border-border bg-background/50 p-3 flex flex-col gap-2">
          <div>
            <div className="text-xs font-semibold flex items-center gap-1.5">
              <TrendingUp className="h-3.5 w-3.5 text-primary" />
              19. Delta Exposure (DEX) &amp; Gross GEX
            </div>
            <div className="text-[10px] text-muted-foreground">
              Gross OI GEX: {fmtCompact(gv.gamma_exposure.gross_oi_gex)} vs Signed Proxy:{" "}
              {fmtCompact(gv.gamma_exposure.net_gex_proxy)}
            </div>
          </div>
          {gv.delta_exposure ? (
            <>
              <div className="w-full" style={{ height: 138 }}>
                <ResponsiveContainer width="100%" height={138}>
                  <BarChart data={gv.delta_exposure.strikes}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <ReferenceLine y={0} stroke="#64748b" />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Bar dataKey="net_dex" name="Net Delta Exposure" fill="#10b981" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="flex justify-between font-mono text-[10px] text-muted-foreground">
                <span>Net DEX: {fmtCompact(gv.delta_exposure.total_net_dex)}</span>
                <span>Gross DEX: {fmtCompact(gv.delta_exposure.total_gross_dex)}</span>
              </div>
            </>
          ) : (
            <p className="text-[11px] text-muted-foreground">Delta Exposure unavailable.</p>
          )}
        </div>

        {/* 20. Multi-Expiry IV Surface */}
        <div className="rounded-xl border border-border bg-background/50 p-3 flex flex-col gap-2">
          <div>
            <div className="text-xs font-semibold flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-primary" />
              20. Multi-Expiry IV Surface
            </div>
            <div className="text-[10px] text-muted-foreground">
              Expiries observed: {uniqueSurfaceExpiries.length} · Strict non-interpolated cells
            </div>
          </div>
          <div className="max-h-[162px] overflow-auto text-[10px] font-mono">
            <table className="w-full text-left">
              <thead className="text-muted-foreground border-b border-border">
                <tr>
                  <th className="py-1">Expiry</th>
                  <th>Strike</th>
                  <th>CE IV</th>
                  <th>PE IV</th>
                  <th>Rel</th>
                </tr>
              </thead>
              <tbody>
                {(gv.iv_surface ?? []).slice(0, 18).map((pt) => (
                  <tr key={`${pt.expiry}-${pt.strike}`} className="border-b border-border/40">
                    <td className="py-1">{pt.expiry.slice(5)}</td>
                    <td>{pt.strike}</td>
                    <td>{fmtNum(pt.call_iv, 1)}%</td>
                    <td>{fmtNum(pt.put_iv, 1)}%</td>
                    <td>
                      {pt.call_iv_reliable === false || pt.put_iv_reliable === false
                        ? "WIDE"
                        : pt.is_estimated
                          ? "EST"
                          : "OK"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* 21. Theta Decay Monitor & PCR Breakdown */}
        <div className="rounded-xl border border-border bg-background/50 p-3 flex flex-col gap-2">
          <div>
            <div className="text-xs font-semibold flex items-center gap-1.5">
              <Flame className="h-3.5 w-3.5 text-amber-400" />
              21. Theta Decay &amp; PCR Breakdown
            </div>
            <div className="text-[10px] text-muted-foreground">
              OI vs Intraday Volume &amp; Expiry-wise PCR
            </div>
          </div>
          <div className="grid grid-cols-2 gap-1.5 font-mono text-[10px]">
            <div className="rounded bg-surface/70 p-1.5">
              <div className="text-muted-foreground">OI / Vol PCR</div>
              <div className="font-semibold">
                {fmtNum(gv.pcr_breakdown?.oi_pcr ?? gv.ce_pe_comparison.pcr)} /{" "}
                {fmtNum(gv.pcr_breakdown?.volume_pcr)}
              </div>
            </div>
            <div className="rounded bg-surface/70 p-1.5">
              <div className="text-muted-foreground">ATM Daily Θ</div>
              <div className="font-semibold text-amber-300">
                ₹{fmtNum(gv.theta_decay_monitor?.atm_straddle_daily_decay)}
              </div>
            </div>
            <div className="rounded bg-surface/70 p-1.5 col-span-2 flex justify-between">
              <span className="text-muted-foreground">OI Daily Θ Burn</span>
              <span className="font-semibold">
                ₹{fmtCompact(gv.theta_decay_monitor?.total_oi_daily_theta_burn)}/day
              </span>
            </div>
          </div>
          {(gv.pcr_breakdown?.expiry_wise_pcr ?? []).length > 0 && (
            <div className="text-[10px] font-mono space-y-0.5 text-muted-foreground">
              {(gv.pcr_breakdown?.expiry_wise_pcr ?? []).map((ep) => (
                <div key={ep.expiry} className="flex justify-between">
                  <span>{ep.expiry}</span>
                  <span>
                    OI {fmtNum(ep.oi_pcr)} · Vol {fmtNum(ep.volume_pcr)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 22. Max Pain & Deterministic AI Quant Brief */}
        <div className="rounded-xl border border-border bg-background/50 p-3 flex flex-col justify-between gap-2">
          <div>
            <div className="text-xs font-semibold flex items-center gap-1.5">
              <Brain className="h-3.5 w-3.5 text-primary" />
              22. AI Quant Brief &amp; Max Pain
            </div>
            {gv.max_pain_analysis && (
              <div className="text-[10px] font-mono text-muted-foreground">
                Max Pain:{" "}
                <strong className="text-foreground">{gv.max_pain_analysis.max_pain_strike}</strong>{" "}
                (
                {gv.max_pain_analysis.distance_from_spot_pct != null
                  ? `${gv.max_pain_analysis.distance_from_spot_pct}%`
                  : "—"}
                )
              </div>
            )}
          </div>
          {gv.ai_quant_brief?.available ? (
            <div className="space-y-1.5 text-[10px]">
              <div className="inline-block rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 font-mono font-bold text-primary">
                {gv.ai_quant_brief.market_posture}
              </div>
              <div className="max-h-24 overflow-y-auto space-y-1 pr-1 text-muted-foreground">
                {gv.ai_quant_brief.observations.map((obs, idx) => (
                  <p key={idx}>• {obs}</p>
                ))}
              </div>
              <p className="text-[9px] text-amber-300/80">{gv.ai_quant_brief.theta_decay_note}</p>
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">Validated Greeks brief pending.</p>
          )}
        </div>
      </div>

      {/* Section 10: Interactive Black-76 Stress & Volatility Simulator */}
      <div className="rounded-xl border border-border bg-background/50 p-3.5 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="font-semibold flex items-center gap-1.5">
              <ShieldAlert className="h-4 w-4 text-primary" />
              Black-76 Market Stress &amp; Volatility Simulator (Full Non-Linear Repricing)
            </h4>
            <p className="text-[10px] text-muted-foreground">
              Tests Spot/Futures + IV + Time Decay scenarios using {algo.model} repricing (not
              linear Delta approximation).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <select
              aria-label="Stress Simulator Option Type"
              value={simType}
              onChange={(e) => setSimType(e.target.value as "CE" | "PE")}
              className="rounded border border-border bg-surface px-2 py-1"
            >
              <option value="CE">ATM {atmRow?.strike ?? ""} CE</option>
              <option value="PE">ATM {atmRow?.strike ?? ""} PE</option>
            </select>
            <select
              aria-label="Stress Simulator Position Side"
              value={simAction}
              onChange={(e) => setSimAction(e.target.value as "BUY" | "SELL")}
              className="rounded border border-border bg-surface px-2 py-1"
            >
              <option value="BUY">BUY 1 Lot</option>
              <option value="SELL">SELL 1 Lot</option>
            </select>
            <label className="flex items-center gap-1">
              <span>Spot%</span>
              <input
                type="number"
                step="0.5"
                value={spotShockPct}
                onChange={(e) => setSpotShockPct(e.target.value)}
                className="w-14 rounded border border-border bg-surface px-1.5 py-0.5"
              />
            </label>
            <label className="flex items-center gap-1">
              <span>IV(pp)</span>
              <input
                type="number"
                step="1"
                value={ivShockPp}
                onChange={(e) => setIvShockPp(e.target.value)}
                className="w-14 rounded border border-border bg-surface px-1.5 py-0.5"
              />
            </label>
            <label className="flex items-center gap-1">
              <span>Days</span>
              <input
                type="number"
                min="0"
                step="1"
                value={daysDecay}
                onChange={(e) => setDaysDecay(e.target.value)}
                className="w-12 rounded border border-border bg-surface px-1.5 py-0.5"
              />
            </label>
            <button
              type="button"
              onClick={() => void handleRunStressSim()}
              disabled={simLoading}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1 font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              <Play className="h-3 w-3" />
              {simLoading ? "Simulating..." : "Run Stress Test"}
            </button>
          </div>
        </div>

        {simError && (
          <div className="rounded border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
            {simError}
          </div>
        )}

        {simReport && (
          <div className="space-y-2">
            <div className="text-[10px] font-mono text-amber-300">
              {simReport.theoreticalSimulationDisclaimer}
            </div>
            <div className="grid gap-2 md:grid-cols-5 font-mono text-[11px]">
              {simReport.scenarios.map((sc) => (
                <div
                  key={sc.scenario.id}
                  className="rounded-lg border border-border/70 bg-surface/60 p-2 space-y-1"
                >
                  <div className="font-semibold text-[10px] leading-tight">{sc.scenario.name}</div>
                  <div className="text-[10px] text-muted-foreground">
                    Spot ₹{sc.simulatedSpot} · DTE {sc.simulatedDaysToExpiry}d
                  </div>
                  <div
                    className={`text-xs font-bold ${
                      sc.netPnl >= 0 ? "text-success" : "text-destructive"
                    }`}
                  >
                    Net {sc.netPnl >= 0 ? "+" : ""}₹{sc.netPnl.toFixed(0)}
                  </div>
                  <div className="text-[9px] text-muted-foreground">
                    Δ {sc.greeksAttribution.deltaPnl.toFixed(0)} · Γ{" "}
                    {sc.greeksAttribution.gammaPnl.toFixed(0)} · Θ{" "}
                    {sc.greeksAttribution.thetaPnl.toFixed(0)} · ν{" "}
                    {sc.greeksAttribution.vegaPnl.toFixed(0)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
