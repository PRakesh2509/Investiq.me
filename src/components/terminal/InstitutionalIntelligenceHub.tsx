import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Building2,
  Cpu,
  Globe2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";

interface IntelligenceHubProps {
  instrument: string;
  refreshSignal?: number;
}

type HubTab = "OVERVIEW" | "ENGINES" | "CRISIS" | "COMPANY" | "PREDICTIONS";

interface IntelligenceResponse {
  backend_mode?: string;
  underlying: string;
  data_mode: string;
  upstox_connected?: boolean;
  spot_price: number | null;
  execution_authorized: boolean;
  retrieved_at?: string;
  multi_source_intelligence?: {
    market_data?: { provider: string; available: boolean; daily_bars_count: number; intraday_bars_count: number };
    geopolitical_and_macro_wire?: { available: boolean; event_count: number; sources: string[] };
    registered_macro_adapters?: string[];
  };
  regime?: {
    available: boolean;
    reason?: string;
    primary_regime: string | null;
    volatility_regime?: string;
    regime_probabilities?: Record<string, number>;
    bocpd?: { changepoint_prob: number; structural_shift_alert: boolean };
    structural_break?: { break_detected: boolean; cusum_stat: number };
    diagnostics?: Record<string, number>;
  };
  geopolitics_crisis?: {
    risk_tier: string;
    aggregate_severity: number;
    formula: string;
    events: Array<{
      headline: string;
      source: string;
      event_type: string;
      severity_breakdown: {
        impact: number;
        source_confidence: number;
        market_relevance: number;
        transmission_risk: number;
        event_severity: number;
      };
    }>;
    india_sector_transmission: Array<{
      sector: string;
      net_transmission_score: number;
      direction: string;
    }>;
    historical_analogues: Array<{
      crisis_id: string;
      title: string;
      historical_nifty_drawdown_pct: number;
      historical_vix_peak: number;
      recovery_trading_days: number;
    }>;
    scenario_probabilities: Array<{
      scenario: string;
      label: string;
      probability: number;
      expected_30d_nifty_band_pct: [number, number];
    }>;
  };
  predictions?: {
    available: boolean;
    reason?: string;
    directional_models?: Record<string, number>;
    ensemble?: {
      prob_up: number;
      prob_down: number;
      model_disagreement_std: number;
      confidence_calibrated: number;
      oos_brier_score: number;
    };
    volatility_forecasts?: Record<string, number | boolean | string>;
    expected_return_distribution?: Record<string, number>;
    oos_benchmarks?: {
      validation_samples: number;
      brier_scores: Record<string, number>;
      accuracies: Record<string, number>;
      sharpe?: Record<string, number>;
    };
  };
  engines?: {
    intraday: EngineCard;
    swing: EngineCard;
    long_term: EngineCard;
  };
  company_intelligence?: {
    symbol: string;
    spot_price: number | null;
    data_status: string;
    reported_facts: {
      verification_status: string;
      financials: Record<string, number | null>;
      business: { order_recognition_rule: string };
      recent_disclosures: Array<{ headline: string; source: string; publication_ts: string; url: string }>;
    };
    analytical_estimates: Record<string, unknown>;
  };
  adaptive_risk?: {
    decision: string;
    no_trade_enforced: boolean;
    execution_authorized: boolean;
    risk_metrics: Record<string, number | null>;
    position_sizing: Record<string, number>;
    diagnostics: { crisis_protocol_active: boolean; warnings_and_triggers: string[] };
  };
  continuous_learning?: {
    min_observations_gate: number;
    drift_monitoring: { psi: number; status: string };
    champion_challenger_gate: { champion_version?: string; challenger_promoted: boolean; reason: string };
  };
  crisis_library?: Array<{
    crisis_id: string;
    title: string;
    category: string;
    nifty_drawdown_pct: number;
    india_vix_peak: number;
  }>;
}

interface EngineCard {
  engine: string;
  symbol: string;
  available: boolean;
  verdict: string;
  score_0_100: number | null;
  horizon?: string;
  invalidation_condition?: string;
  reasons_for?: string[];
  reasons_against?: string[];
}

export function InstitutionalIntelligenceHub({ instrument, refreshSignal = 0 }: IntelligenceHubProps) {
  const [tab, setTab] = useState<HubTab>("OVERVIEW");
  const [crisisId, setCrisisId] = useState<string>("");
  const [companySymbol, setCompanySymbol] = useState<string>("RELIANCE");
  const [data, setData] = useState<IntelligenceResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const params = new URLSearchParams({ underlying: instrument });
      if (crisisId) params.set("crisisId", crisisId);
      if (companySymbol.trim()) params.set("company", companySymbol.trim().toUpperCase());
      const res = await fetch(`/api/quant/intelligence?${params.toString()}`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as IntelligenceResponse;
      setData(json);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load Institutional Intelligence");
    } finally {
      setLoading(false);
    }
  }, [instrument, crisisId, companySymbol]);

  useEffect(() => {
    void load();
  }, [load, refreshSignal]);

  const regime = data?.regime;
  const crisis = data?.geopolitics_crisis;
  const risk = data?.adaptive_risk;
  const preds = data?.predictions;

  return (
    <section className="rounded-2xl border border-border bg-surface/70 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-3">
        <div className="flex items-center gap-2.5">
          <Cpu className="h-4 w-4 text-primary" />
          <div>
            <h2 className="text-sm font-bold tracking-tight">
              Institutional AI Quantitative Intelligence Engine (Modules 1–12)
            </h2>
            <p className="text-[11px] text-muted-foreground">
              9-State HMM/BOCPD Regimes · GARCH Volatility · Event Severity &amp; India Sector Transmission ·
              3 Horizon Engines · Walk-Forward Validation
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data?.data_mode && (
            <span className="rounded-md border border-border bg-background/70 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
              {data.data_mode}
            </span>
          )}
          <span className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-400">
            RESEARCH ONLY · AUTO-EXECUTION LOCKED
          </span>
          <button
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/70 px-2.5 py-1 text-[11px] font-semibold hover:bg-muted/60"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            Refresh Models
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: "OVERVIEW", label: "Regime & Adaptive Risk", icon: Activity },
              { id: "ENGINES", label: "3 Horizon Engines", icon: BarChart3 },
              { id: "CRISIS", label: "Crisis & Geopolitics", icon: Globe2 },
              { id: "COMPANY", label: "Company Research", icon: Building2 },
              { id: "PREDICTIONS", label: "Predictions & Benchmarks", icon: ShieldCheck },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                tab === id
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "border border-border bg-background/50 text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        {/* Crisis Replay Stress-Test Switcher */}
        <div className="flex items-center gap-2 text-[11px]">
          <span className="text-muted-foreground font-medium">Mode / Replay:</span>
          <select
            value={crisisId}
            onChange={(e) => setCrisisId(e.target.value)}
            className="rounded-lg border border-border bg-background px-2 py-1 text-[11px] font-mono"
            aria-label="Crisis Replay Dataset Selector"
          >
            <option value="">Live Upstox Research Feed</option>
            {(data?.crisis_library ?? []).map((c) => (
              <option key={c.crisis_id} value={c.crisis_id}>
                Replay: {c.title} ({c.nifty_drawdown_pct}%)
              </option>
            ))}
          </select>
        </div>
      </div>

      {err && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          {err}
        </div>
      )}

      {/* TAB 1: OVERVIEW & ADAPTIVE RISK */}
      {tab === "OVERVIEW" && data && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-border/70 bg-background/50 p-3.5 space-y-3 lg:col-span-7">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Module 3 · 9-State HMM &amp; BOCPD Regime Posteriors
              </span>
              <span className="rounded-md border border-primary/40 bg-primary/10 px-2 py-0.5 font-mono text-[11px] font-bold text-primary">
                {regime?.primary_regime ?? "INSUFFICIENT_BARS"}
              </span>
            </div>

            {regime?.available && regime.regime_probabilities ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {Object.entries(regime.regime_probabilities).map(([name, prob]) => (
                    <div key={name} className="rounded-lg border border-border/60 bg-surface/50 p-2">
                      <div className="flex justify-between text-[10px] font-mono">
                        <span className="truncate font-semibold">{name}</span>
                        <span>{(prob * 100).toFixed(1)}%</span>
                      </div>
                      <div className="mt-1 h-1.5 w-full rounded-full bg-muted overflow-hidden">
                        <div className="h-full bg-primary" style={{ width: `${Math.min(100, prob * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap gap-3 text-[11px] font-mono text-muted-foreground pt-1">
                  <span>Vol Regime: <strong className="text-foreground">{regime.volatility_regime}</strong></span>
                  <span>BOCPD Shift Prob: <strong className="text-foreground">{((regime.bocpd?.changepoint_prob ?? 0) * 100).toFixed(1)}%</strong></span>
                  <span>CUSUM Stat: <strong className="text-foreground">{regime.structural_break?.cusum_stat ?? 0}</strong></span>
                  <span>Detection Delay: <strong className="text-foreground">{regime.diagnostics?.detection_delay_bars ?? 1} bars</strong></span>
                </div>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                {regime?.reason ?? "Connect Upstox in Admin Panel or pick a Historical Crisis Replay dataset above to run HMM/BOCPD posteriors."}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-border/70 bg-background/50 p-3.5 space-y-3 lg:col-span-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Module 9 · Adaptive Risk &amp; VaR Governor
              </span>
              <span
                className={`rounded-md px-2 py-0.5 font-mono text-[10px] font-bold ${
                  risk?.no_trade_enforced
                    ? "border border-destructive/40 bg-destructive/15 text-destructive"
                    : "border border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                }`}
              >
                {risk?.decision ?? "MONITORING"}
              </span>
            </div>

            {risk && (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg border border-border/60 p-2">
                  <div className="text-[10px] text-muted-foreground">Daily VaR (95%)</div>
                  <div className="font-mono font-bold">
                    {risk.risk_metrics.var_95_daily_pct != null ? `${risk.risk_metrics.var_95_daily_pct}%` : "N/A"}
                  </div>
                </div>
                <div className="rounded-lg border border-border/60 p-2">
                  <div className="text-[10px] text-muted-foreground">Expected Shortfall (CVaR)</div>
                  <div className="font-mono font-bold">
                    {risk.risk_metrics.expected_shortfall_cvar_95_pct != null
                      ? `${risk.risk_metrics.expected_shortfall_cvar_95_pct}%`
                      : "N/A"}
                  </div>
                </div>
                <div className="rounded-lg border border-border/60 p-2">
                  <div className="text-[10px] text-muted-foreground">Adaptive Size Scalar</div>
                  <div className="font-mono font-bold">{risk.position_sizing.composite_throttle_scalar}x</div>
                </div>
                <div className="rounded-lg border border-border/60 p-2">
                  <div className="text-[10px] text-muted-foreground">Adjusted Risk Cap</div>
                  <div className="font-mono font-bold">
                    ₹{(risk.position_sizing.max_capital_at_risk_inr ?? 0).toLocaleString("en-IN")}
                  </div>
                </div>
              </div>
            )}

            {(risk?.diagnostics.warnings_and_triggers?.length ?? 0) > 0 && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-300 flex items-start gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>{risk?.diagnostics.warnings_and_triggers.join(" · ")}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: THREE INDEPENDENT ENGINES */}
      {tab === "ENGINES" && data?.engines && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          {[data.engines.intraday, data.engines.swing, data.engines.long_term].map((eng) => (
            <div key={eng.engine} className="rounded-xl border border-border/70 bg-background/50 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider">{eng.engine} ENGINE</span>
                <span className="rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-[10px] font-bold">
                  {eng.verdict}
                </span>
              </div>
              <div className="text-[11px] text-muted-foreground">{eng.horizon}</div>
              {eng.score_0_100 != null && (
                <div className="text-xs font-mono">
                  Conviction Score: <strong>{eng.score_0_100}/100</strong>
                </div>
              )}
              <div className="space-y-1 text-[11px]">
                <div className="font-semibold text-emerald-400">Evidence For:</div>
                {eng.reasons_for && eng.reasons_for.length > 0 ? (
                  eng.reasons_for.map((r, idx) => <p key={idx} className="text-muted-foreground">• {r}</p>)
                ) : (
                  <p className="text-muted-foreground">• None qualifying under current data.</p>
                )}
              </div>
              <div className="space-y-1 text-[11px]">
                <div className="font-semibold text-rose-400">Risks &amp; Reasons Against:</div>
                {(eng.reasons_against ?? []).map((r, idx) => (
                  <p key={idx} className="text-muted-foreground">• {r}</p>
                ))}
              </div>
              <div className="rounded-lg border border-border/60 bg-surface/50 p-2 text-[10px] text-muted-foreground">
                <strong>Invalidation:</strong> {eng.invalidation_condition}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB 3: CRISIS & GEOPOLITICS */}
      {tab === "CRISIS" && crisis && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-border/70 bg-background/50 p-3.5 space-y-3 lg:col-span-6">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Module 4 · Geopolitical Severity &amp; Scenario Probabilities
              </span>
              <span className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-300">
                {crisis.risk_tier} ({crisis.aggregate_severity})
              </span>
            </div>
            <p className="text-[10px] font-mono text-muted-foreground">{crisis.formula}</p>

            <div className="space-y-2">
              {crisis.scenario_probabilities.map((sc) => (
                <div key={sc.scenario} className="rounded-lg border border-border/60 p-2 text-xs">
                  <div className="flex justify-between font-mono">
                    <span className="font-semibold">{sc.label}</span>
                    <strong>{(sc.probability * 100).toFixed(1)}%</strong>
                  </div>
                  <div className="mt-1 h-1.5 w-full rounded-full bg-muted overflow-hidden">
                    <div className="h-full bg-amber-400" style={{ width: `${sc.probability * 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-border/70 bg-background/50 p-3.5 space-y-3 lg:col-span-6">
            <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              India 11-Sector Transmission &amp; Historical Analogues
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {crisis.india_sector_transmission.map((sec) => (
                <div key={sec.sector} className="rounded-lg border border-border/60 p-2 text-[11px]">
                  <div className="truncate font-semibold">{sec.sector}</div>
                  <div
                    className={`font-mono text-[10px] font-bold ${
                      sec.net_transmission_score >= 0.05
                        ? "text-emerald-400"
                        : sec.net_transmission_score <= -0.05
                          ? "text-rose-400"
                          : "text-muted-foreground"
                    }`}
                  >
                    {sec.net_transmission_score >= 0 ? "+" : ""}
                    {sec.net_transmission_score.toFixed(2)} ({sec.direction})
                  </div>
                </div>
              ))}
            </div>
            <div className="space-y-1 pt-1">
              <div className="text-[10px] font-bold uppercase text-muted-foreground">Closest Historical Crises</div>
              {crisis.historical_analogues.map((an) => (
                <div key={an.crisis_id} className="flex justify-between text-[11px] font-mono border-b border-border/40 py-1">
                  <span>{an.title}</span>
                  <span className="text-rose-400">
                    DD {an.historical_nifty_drawdown_pct}% · VIX {an.historical_vix_peak}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: COMPANY INTELLIGENCE */}
      {tab === "COMPANY" && data?.company_intelligence && (
        <div className="rounded-xl border border-border/70 bg-background/50 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold uppercase tracking-wider">
                Module 7 · Complete Company Intelligence ({data.company_intelligence.symbol})
              </div>
              <div className="text-[11px] text-muted-foreground">
                Status: {data.company_intelligence.data_status} · Strict separation between Reported Filings &amp; Estimates
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                value={companySymbol}
                onChange={(e) => setCompanySymbol(e.target.value.toUpperCase())}
                placeholder="RELIANCE / TCS / HDFCBANK"
                className="rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-mono uppercase w-36"
              />
              <button
                onClick={() => void load()}
                className="rounded-lg bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground"
              >
                Inspect
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-200">
            <strong>Filing Rule:</strong> {data.company_intelligence.reported_facts.business.order_recognition_rule}
          </div>

          {data.company_intelligence.reported_facts.recent_disclosures.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold">Verified Corporate &amp; Market Disclosures</div>
              {data.company_intelligence.reported_facts.recent_disclosures.map((d, idx) => (
                <a
                  key={idx}
                  href={d.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block rounded-lg border border-border/60 p-2 text-xs hover:bg-muted/40"
                >
                  <div className="font-medium">{d.headline}</div>
                  <div className="text-[10px] font-mono text-muted-foreground">
                    {d.source} · {d.publication_ts}
                  </div>
                </a>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {String(data.company_intelligence.analytical_estimates.note ?? "No local corporate XBRL filings ingested yet; all unreported financial ratios remain strictly null.")}
            </p>
          )}
        </div>
      )}

      {/* TAB 5: PREDICTIONS & BENCHMARKS */}
      {tab === "PREDICTIONS" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-border/70 bg-background/50 p-3.5 space-y-3 lg:col-span-6">
            <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Modules 5 &amp; 12 · Ensemble Probabilities &amp; GARCH Volatility
            </span>
            {preds?.available && preds.ensemble ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                  <div className="rounded-lg border border-border/60 p-2">
                    <div className="text-[10px] text-muted-foreground">P(Up) vs P(Down)</div>
                    <div className="font-mono font-bold">
                      {(preds.ensemble.prob_up * 100).toFixed(1)}% / {(preds.ensemble.prob_down * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div className="rounded-lg border border-border/60 p-2">
                    <div className="text-[10px] text-muted-foreground">Model Disagreement</div>
                    <div className="font-mono font-bold">{preds.ensemble.model_disagreement_std}</div>
                  </div>
                  <div className="rounded-lg border border-border/60 p-2">
                    <div className="text-[10px] text-muted-foreground">OOS Brier Score</div>
                    <div className="font-mono font-bold">{preds.ensemble.oos_brier_score}</div>
                  </div>
                </div>
                {preds.volatility_forecasts && (
                  <div className="text-[11px] font-mono text-muted-foreground space-y-1">
                    <div>
                      Volatility: GARCH(1,1)=<strong>{String(preds.volatility_forecasts.garch_11_1d_ann_pct)}%</strong> ·
                      GJR-GARCH=<strong>{String(preds.volatility_forecasts.gjr_garch_1d_ann_pct)}%</strong> ·
                      EGARCH=<strong>{String(preds.volatility_forecasts.egarch_1d_ann_pct)}%</strong>
                    </div>
                    {preds.expected_return_distribution && (
                      <div>
                        5D Return Band (P05 / Median / P95):{" "}
                        <strong>
                          {preds.expected_return_distribution.p05_pct}% / {preds.expected_return_distribution.median_pct}% /{" "}
                          {preds.expected_return_distribution.p95_pct}%
                        </strong>
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                {preds?.reason ?? "Select a Historical Crisis Replay or connect Upstox historical candles to run chronological OOS calibration."}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-border/70 bg-background/50 p-3.5 space-y-3 lg:col-span-6">
            <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Module 10 &amp; 12 · Simple Baseline Benchmarks &amp; Champion/Challenger Gate
            </span>
            {preds?.oos_benchmarks && (
              <div className="text-[11px] font-mono space-y-1">
                <div>Validation Samples (Chronological OOS): <strong>{preds.oos_benchmarks.validation_samples}</strong></div>
                <div>
                  Brier (Lower=Better): Ensemble=<strong>{preds.oos_benchmarks.brier_scores.ensemble}</strong> ·
                  LogReg=<strong>{preds.oos_benchmarks.brier_scores.logistic_regression}</strong> ·
                  Naive=<strong>{preds.oos_benchmarks.brier_scores.naive_prior}</strong>
                </div>
                {preds.oos_benchmarks.sharpe && (
                  <div>
                    Net Sharpe vs Buy&amp;Hold: <strong>{preds.oos_benchmarks.sharpe.ensemble_net_of_costs}</strong> vs{" "}
                    <strong>{preds.oos_benchmarks.sharpe.buy_and_hold}</strong>
                  </div>
                )}
              </div>
            )}
            {data?.continuous_learning && (
              <div className="rounded-lg border border-border/60 bg-surface/50 p-2.5 text-[11px] space-y-1">
                <div>
                  <strong>Drift Monitor:</strong> {data.continuous_learning.drift_monitoring.status} (PSI{" "}
                  {data.continuous_learning.drift_monitoring.psi})
                </div>
                <div className="text-muted-foreground">
                  <strong>Champion Gate:</strong> {data.continuous_learning.champion_challenger_gate.reason}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
