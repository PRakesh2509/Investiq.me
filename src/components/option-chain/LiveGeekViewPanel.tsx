import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  ChevronDown,
  ChevronUp,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  fetchQuantGeekView,
  normalizeQuantUnderlying,
  openQuantLiveSocket,
  type GeekAlgorithmParams,
  type GeekViewPayload,
} from "@/lib/quant-client";
import { CombinedTradeBriefBox } from "@/components/terminal/CombinedTradeBriefBox";
import { AdvancedQuantAnalyticsSection } from "./AdvancedQuantAnalyticsSection";

interface LiveGeekViewPanelProps {
  underlyingLabel: string;
  expiry?: string;
  optionFilter: "ALL" | "CE" | "PE";
  strikeWindow?: number;
  highlightedStrike?: number | null;
  onSelectTradeStrike?: (strike: number, type: "CE" | "PE", ltp: number) => void;
  onOpenConnect?: () => void;
  refreshSignal?: number;
}

type FocusedGreekKey =
  | "delta"
  | "gamma"
  | "theta"
  | "vega"
  | "rho"
  | "vanna"
  | "charm"
  | "volga"
  | "iv"
  | "skew"
  | "gex";

const DEFAULT_ALGO: GeekAlgorithmParams = {
  model: "BSM_DIVIDEND",
  riskFreeRatePct: 6.8,
  dividendYieldPct: 1.2,
  dteBasis: 365,
  priceSource: "MID_OR_LTP",
  ivMode: "RAW_SOLVED",
};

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
  if (val === null || val === undefined) return "—";
  return Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 2 }).format(val);
}

export function LiveGeekViewPanel({
  underlyingLabel,
  expiry,
  optionFilter,
  strikeWindow = 10,
  highlightedStrike = null,
  onSelectTradeStrike,
  onOpenConnect,
  refreshSignal = 0,
}: LiveGeekViewPanelProps) {
  const [expanded, setExpanded] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(false);
  const [offlineError, setOfflineError] = useState<string | null>(null);
  const [payload, setPayload] = useState<GeekViewPayload | null>(null);
  const [showValidation, setShowValidation] = useState<boolean>(false);
  const [showAlgoControls, setShowAlgoControls] = useState<boolean>(false);
  const [focusedGreek, setFocusedGreek] = useState<FocusedGreekKey>("delta");
  const [algo, setAlgo] = useState<GeekAlgorithmParams>(DEFAULT_ALGO);
  const [overrideUnderlying, setOverrideUnderlying] = useState<string | null>(null);
  const [overrideExpiry, setOverrideExpiry] = useState<string | undefined>(undefined);
  const consecutiveFailuresRef = useRef<number>(0);
  const hasPayloadRef = useRef<boolean>(false);

  useEffect(() => {
    setOverrideUnderlying(null);
    setOverrideExpiry(undefined);
    hasPayloadRef.current = false;
    consecutiveFailuresRef.current = 0;
  }, [underlyingLabel, expiry]);

  const underlying = useMemo(
    () => normalizeQuantUnderlying(overrideUnderlying ?? underlyingLabel),
    [overrideUnderlying, underlyingLabel],
  );
  const activeExpiry = overrideExpiry ?? expiry;

  const load = useCallback(
    async (refresh = false) => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden" && !refresh) {
        return;
      }
      setLoading(true);
      try {
        const res = await fetchQuantGeekView({
          underlying,
          expiry: activeExpiry || undefined,
          optionType: optionFilter,
          strikeWindow,
          refresh,
          algorithm: algo,
        });
        setPayload(res);
        hasPayloadRef.current = Boolean(res?.available);
        consecutiveFailuresRef.current = 0;
        setOfflineError(null);
      } catch (err) {
        consecutiveFailuresRef.current += 1;
        if (!hasPayloadRef.current || consecutiveFailuresRef.current >= 2 || refresh) {
          setOfflineError(err instanceof Error ? err.message : "Quant backend unreachable");
        }
      } finally {
        setLoading(false);
      }
    },
    [underlying, activeExpiry, optionFilter, strikeWindow, algo],
  );

  useEffect(() => {
    void load(false);
  }, [load, refreshSignal]);

  useEffect(() => {
    if (!expanded) return;
    const onVisibleOrOnline = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void load(false);
      }
    };
    window.addEventListener("online", onVisibleOrOnline);
    document.addEventListener("visibilitychange", onVisibleOrOnline);

    const ws = openQuantLiveSocket(underlying, (liveSnap) => {
      if (liveSnap.geek_view) {
        setPayload(liveSnap as unknown as GeekViewPayload);
        hasPayloadRef.current = true;
        consecutiveFailuresRef.current = 0;
        setOfflineError(null);
      }
    });
    if (ws) {
      return () => {
        ws.close();
        window.removeEventListener("online", onVisibleOrOnline);
        document.removeEventListener("visibilitychange", onVisibleOrOnline);
      };
    }
    const timer = window.setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void load(false);
      }
    }, 15_000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", onVisibleOrOnline);
      document.removeEventListener("visibilitychange", onVisibleOrOnline);
    };
  }, [underlying, expanded, load]);

  const gv = payload?.geek_view;
  const rows = useMemo(() => gv?.greeks_by_strike ?? [], [gv]);

  const greeksSummary = useMemo(() => {
    if (!rows.length) return null;
    const atm = rows.find((r) => r.is_atm) ?? rows[Math.floor(rows.length / 2)];
    let peakGamma = 0;
    let peakGammaStrike = atm?.strike ?? 0;
    let maxTheta = 0;
    for (const r of rows) {
      const gMax = Math.max(r.ce_gamma ?? 0, r.pe_gamma ?? 0);
      if (gMax > peakGamma) {
        peakGamma = gMax;
        peakGammaStrike = r.strike;
      }
      const thAbs = Math.max(Math.abs(r.ce_theta ?? 0), Math.abs(r.pe_theta ?? 0));
      if (thAbs > maxTheta) maxTheta = thAbs;
    }
    return {
      atmStrike: atm?.strike ?? 0,
      ceDelta: atm?.ce_delta ?? null,
      peDelta: atm?.pe_delta ?? null,
      peakGamma,
      peakGammaStrike,
      maxTheta,
      atmVega: atm?.ce_vega ?? atm?.pe_vega ?? null,
      atmVanna: atm?.vanna ?? null,
      atmCharm: atm?.ce_charm ?? null,
      atmIv: gv?.iv_smile_and_skew.atm_iv ?? null,
    };
  }, [rows, gv]);

  const activeCfg = payload?.algorithm_config;

  return (
    <section className="rounded-2xl border border-border bg-surface/60 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <BarChart3 className="h-4 w-4 text-primary" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-sm font-semibold tracking-tight">
                InvestIQ Proprietary Greeks Engine · 15 Quantitative Panels ({underlying})
              </h3>
              <span className="rounded-md border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[10px] font-mono text-primary">
                {algo.model === "BLACK_76_FUTURES" ? "Black-76 Futures" : "BSM-Dividend"} ·{" "}
                {algo.dteBasis}d · {algo.ivMode === "QUADRATIC_SMILE" ? "Smile Fit" : "Raw IV"}
              </span>
              {payload?.greeks_validation?.mean_abs_price_error != null && (
                <span className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-mono text-emerald-400">
                  Avg Price Err ₹{payload.greeks_validation.mean_abs_price_error.toFixed(2)}
                </span>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {payload?.source ??
                "InvestIQ Custom Generalized BSM + 2nd-Order Greeks over Upstox Market Data API v2/v3"}{" "}
              · Proprietary Engine · {payload?.session?.description ?? "NSE Session Monitor"}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Select Quant Underlying"
            value={underlying}
            onChange={(e) => {
              setOverrideUnderlying(e.target.value);
              setOverrideExpiry(undefined);
            }}
            className="rounded-lg border border-border bg-background px-2 py-1 text-xs font-mono"
          >
            {[
              "NIFTY",
              "BANKNIFTY",
              "FINNIFTY",
              "MIDCPNIFTY",
              "SENSEX",
              "RELIANCE",
              "TCS",
              "HDFCBANK",
              "INFY",
              "ICICIBANK",
              "SBIN",
              "BHARTIARTL",
              "AXISBANK",
            ].map((sym) => (
              <option key={sym} value={sym}>
                {sym}
              </option>
            ))}
          </select>
          {(payload?.available_expiries ?? []).length > 0 && (
            <select
              aria-label="Select Quant Expiry"
              value={activeExpiry ?? payload?.expiry_date ?? ""}
              onChange={(e) => setOverrideExpiry(e.target.value || undefined)}
              className="rounded-lg border border-border bg-background px-2 py-1 text-xs font-mono"
            >
              {(payload?.available_expiries ?? []).map((exp) => (
                <option key={exp} value={exp}>
                  {exp}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setShowAlgoControls((s) => !s)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition ${
              showAlgoControls
                ? "border-primary bg-primary/15 text-primary"
                : "border-border hover:bg-muted/40"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Algorithm Tuning
          </button>
          <button
            type="button"
            onClick={() => setShowValidation((s) => !s)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition ${
              showValidation
                ? "border-primary bg-primary/15 text-primary"
                : "border-border hover:bg-muted/40"
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5 text-primary" />
            {showValidation ? "Hide Math & Audit" : "Math & Upstox Audit"}
          </button>
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs hover:bg-muted/40 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted/40"
          >
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {expanded && showAlgoControls && (
        <div className="rounded-xl border border-primary/30 bg-background/60 p-3 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-primary">
              Custom Quantitative Greeks Parameters (Live Recalculation)
            </span>
            <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
              <button
                type="button"
                onClick={() => setAlgo(DEFAULT_ALGO)}
                className="rounded border border-border px-2 py-0.5 hover:bg-muted/40"
              >
                RBI Standard (6.8% / 1.2%)
              </button>
              <button
                type="button"
                onClick={() =>
                  setAlgo({
                    model: "BLACK_76_FUTURES",
                    riskFreeRatePct: 6.8,
                    dividendYieldPct: 1.2,
                    dteBasis: 252,
                    priceSource: "MID_OR_LTP",
                    ivMode: "QUADRATIC_SMILE",
                  })
                }
                className="rounded border border-border px-2 py-0.5 hover:bg-muted/40"
              >
                Expiry Intraday (Black-76 · 252d · Smile)
              </button>
              <button
                type="button"
                onClick={() =>
                  setAlgo({
                    ...DEFAULT_ALGO,
                    ivMode: "QUADRATIC_SMILE",
                  })
                }
                className="rounded border border-border px-2 py-0.5 hover:bg-muted/40"
              >
                Skew-Smoothed GEX
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6 font-mono text-[11px]">
            <label className="space-y-1">
              <span className="text-[10px] text-muted-foreground block">Pricing Model</span>
              <select
                value={algo.model}
                onChange={(e) =>
                  setAlgo((a) => ({
                    ...a,
                    model: e.target.value as GeekAlgorithmParams["model"],
                  }))
                }
                className="w-full rounded-lg border border-border bg-background px-2 py-1"
              >
                <option value="BSM_DIVIDEND">BSM-Dividend (Spot)</option>
                <option value="BLACK_76_FUTURES">Black-76 (Futures/Fwd)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-muted-foreground block">Risk-Free Rate r (%)</span>
              <input
                type="number"
                step="0.1"
                min="0"
                max="25"
                value={algo.riskFreeRatePct}
                onChange={(e) =>
                  setAlgo((a) => ({
                    ...a,
                    riskFreeRatePct: Math.max(0, Math.min(25, Number(e.target.value) || 0)),
                  }))
                }
                className="w-full rounded-lg border border-border bg-background px-2 py-1"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-muted-foreground block">Dividend Yield q (%)</span>
              <input
                type="number"
                step="0.1"
                min="0"
                max="15"
                value={algo.dividendYieldPct}
                onChange={(e) =>
                  setAlgo((a) => ({
                    ...a,
                    dividendYieldPct: Math.max(0, Math.min(15, Number(e.target.value) || 0)),
                  }))
                }
                className="w-full rounded-lg border border-border bg-background px-2 py-1"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-muted-foreground block">DTE Convention</span>
              <select
                value={algo.dteBasis}
                onChange={(e) =>
                  setAlgo((a) => ({
                    ...a,
                    dteBasis: Number(e.target.value) === 252 ? 252 : 365,
                  }))
                }
                className="w-full rounded-lg border border-border bg-background px-2 py-1"
              >
                <option value={365}>365 Calendar Days</option>
                <option value={252}>252 Trading Sessions</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-muted-foreground block">Option Mark Price</span>
              <select
                value={algo.priceSource}
                onChange={(e) =>
                  setAlgo((a) => ({
                    ...a,
                    priceSource: e.target.value as GeekAlgorithmParams["priceSource"],
                  }))
                }
                className="w-full rounded-lg border border-border bg-background px-2 py-1"
              >
                <option value="MID_OR_LTP">Bid-Ask Mid (else LTP)</option>
                <option value="LTP_ONLY">Last Traded Price (LTP)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-muted-foreground block">IV Surface Mode</span>
              <select
                value={algo.ivMode}
                onChange={(e) =>
                  setAlgo((a) => ({
                    ...a,
                    ivMode: e.target.value as GeekAlgorithmParams["ivMode"],
                  }))
                }
                className="w-full rounded-lg border border-border bg-background px-2 py-1"
              >
                <option value="RAW_SOLVED">Raw Newton-Raphson IV</option>
                <option value="QUADRATIC_SMILE">Quadratic Smile Fit</option>
              </select>
            </label>
          </div>

          {activeCfg && (
            <div className="text-[10px] font-mono text-muted-foreground flex flex-wrap gap-4 pt-1 border-t border-border/50">
              <span>Active Forward F: ₹{activeCfg.forward_price.toFixed(2)}</span>
              <span>
                Effective T: {activeCfg.days_to_expiry} / {activeCfg.dte_basis} yr
              </span>
              <span>
                Rates: r={activeCfg.risk_free_rate_pct}% · q={activeCfg.dividend_yield_pct}%
              </span>
            </div>
          )}
        </div>
      )}

      {!expanded ? null : (
        <>
          {offlineError && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
              <span className="inline-flex items-center gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                {payload?.available
                  ? `Greeks View sync paused (${offlineError}) — showing last computed Greeks.`
                  : `Quant Engine sync delayed (${offlineError}). Retry to compute live InvestIQ BSM Greeks.`}
              </span>
              <button
                type="button"
                onClick={() => void load(true)}
                className="rounded border border-amber-500/40 px-2 py-0.5 text-[11px] hover:bg-amber-500/10 shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {!payload?.available || !gv ? (
            offlineError ? null : (
              <div className="rounded-xl border border-amber-500/40 bg-amber-950/20 p-4 text-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-amber-300">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      {payload?.status === "UPSTOX_NOT_CONNECTED"
                        ? "InvestIQ Greeks Engine Waiting for Upstox Market Data API Token (Not Connected)"
                        : `${payload?.status ?? "UPSTOX_UNAVAILABLE"} — Zero fabricated Greeks shown`}
                    </div>
                    <p className="text-muted-foreground">
                      {payload?.reason ??
                        "Connect valid Upstox Market Data API credentials in Admin Panel to compute live BSM/Black-76 1st & 2nd-order Greeks, IV Smile, Skew, Rho & Expiry Comparison."}
                    </p>
                  </div>
                  {onOpenConnect && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={onOpenConnect}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90"
                      >
                        <PlugZap className="h-3.5 w-3.5" /> Configure Upstox API
                      </button>
                      <Link
                        to="/desktop/admin"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/60 px-3 py-1.5 text-xs font-medium hover:bg-accent"
                      >
                        Admin Panel → API Keys
                      </Link>
                    </div>
                  )}
                </div>
              </div>
            )
          ) : (
            <div className="space-y-4">
              {/* Combined F&O Live + Geeks View Best Trade */}
              {payload.best_combined_trade && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-muted-foreground">
                    <span className="font-semibold text-primary uppercase">
                      Combined F&amp;O Live + Greeks View Best Trade
                    </span>
                    {(highlightedStrike ?? payload.best_combined_trade.selectedStrike) && (
                      <span>
                        Highlighted Contract Strike:{" "}
                        <strong className="text-foreground">
                          {highlightedStrike ?? payload.best_combined_trade.selectedStrike}{" "}
                          {payload.best_combined_trade.optionType ?? ""}
                        </strong>
                      </span>
                    )}
                  </div>
                  <CombinedTradeBriefBox
                    trade={payload.best_combined_trade}
                    onApplyStrike={onSelectTradeStrike}
                  />
                </div>
              )}

              {/* Greeks Summary Strip */}
              {greeksSummary && (
                <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6 text-[11px] font-mono">
                  <div className="rounded-lg border border-border bg-background/50 p-2">
                    <div className="text-[10px] text-muted-foreground">
                      ATM ({greeksSummary.atmStrike}) CE / PE Δ
                    </div>
                    <div className="mt-0.5 font-semibold text-foreground">
                      <span className="text-success">{fmtNum(greeksSummary.ceDelta)}</span> /{" "}
                      <span className="text-destructive">{fmtNum(greeksSummary.peDelta)}</span>
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-background/50 p-2">
                    <div className="text-[10px] text-muted-foreground">
                      Peak Γ (@ {greeksSummary.peakGammaStrike})
                    </div>
                    <div className="mt-0.5 font-semibold text-cyan-400">
                      {greeksSummary.peakGamma.toFixed(5)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-background/50 p-2">
                    <div className="text-[10px] text-muted-foreground">
                      Max Θ Burn ({algo.dteBasis}d)
                    </div>
                    <div className="mt-0.5 font-semibold text-amber-400">
                      -₹{greeksSummary.maxTheta.toFixed(2)}/day
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-background/50 p-2">
                    <div className="text-[10px] text-muted-foreground">ATM ν (1% IV)</div>
                    <div className="mt-0.5 font-semibold text-emerald-400">
                      ₹{fmtNum(greeksSummary.atmVega)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-background/50 p-2">
                    <div className="text-[10px] text-muted-foreground">ATM IV / Skew</div>
                    <div className="mt-0.5 font-semibold text-primary">
                      {fmtNum(greeksSummary.atmIv)}% / {fmtNum(gv.iv_smile_and_skew.iv_skew)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-background/50 p-2">
                    <div className="text-[10px] text-muted-foreground">ATM Vanna · GEX Flip</div>
                    <div className="mt-0.5 font-semibold text-foreground truncate">
                      {fmtNum(greeksSummary.atmVanna, 4)} ·{" "}
                      {gv.gamma_exposure.estimated_gamma_flip ?? "—"}
                    </div>
                  </div>
                </div>
              )}

              {/* Focused Large Interactive Greeks Curve Chart */}
              <div className="rounded-xl border border-border bg-background/50 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold">
                    Proprietary Options Greeks Curve · {underlying} ({payload.expiry_date})
                  </div>
                  <div className="flex flex-wrap gap-1 text-[11px] font-mono">
                    {(
                      [
                        ["delta", "Delta (Δ)"],
                        ["gamma", "Gamma (Γ)"],
                        ["theta", "Theta (Θ)"],
                        ["vega", "Vega (ν)"],
                        ["rho", "Rho (ρ)"],
                        ["vanna", "Vanna (∂Δ/∂σ)"],
                        ["charm", "Charm (∂Δ/∂t)"],
                        ["volga", "Volga (∂ν/∂σ)"],
                        ["iv", "IV Smile"],
                        ["skew", "IV Skew"],
                        ["gex", "Skew GEX"],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setFocusedGreek(key)}
                        className={`rounded-md px-2 py-0.5 border transition ${
                          focusedGreek === key
                            ? "border-primary bg-primary/15 text-primary font-semibold"
                            : "border-border text-muted-foreground hover:bg-muted/40"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="w-full" style={{ height: 220 }}>
                  <ResponsiveContainer width="100%" height={220}>
                    {renderFocusedChart(focusedGreek, rows, gv)}
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Transparent Math + Live Model vs Upstox Market Data Audit Drawer */}
              {showValidation && (
                <div className="rounded-xl border border-primary/30 bg-background/60 p-3 space-y-3">
                  <div className="grid gap-2 md:grid-cols-3 text-[11px] font-mono">
                    <div className="rounded-lg border border-border/70 bg-surface/60 p-2">
                      <div className="text-[10px] text-primary font-semibold uppercase">
                        Active Kernel ({algo.model})
                      </div>
                      <div className="mt-1 text-muted-foreground">
                        d1 = [ln(X/K) + (b + σ²/2)T] / (σ√T) · d2 = d1 - σ√T
                        {algo.model === "BLACK_76_FUTURES"
                          ? " · b=0, X=F=S·e^((r-q)T)"
                          : ` · b=r-q=${(algo.riskFreeRatePct - algo.dividendYieldPct).toFixed(2)}%`}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-surface/60 p-2">
                      <div className="text-[10px] text-primary font-semibold uppercase">
                        2nd-Order Sensitivities
                      </div>
                      <div className="mt-1 text-muted-foreground">
                        Vanna = -(D1·φ(d1)·d2)/100σ · Volga = ν·(d1·d2)/100σ · Charm = -∂Δ/∂T ÷{" "}
                        {algo.dteBasis}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border/70 bg-surface/60 p-2">
                      <div className="text-[10px] text-primary font-semibold uppercase">
                        IV Solver &amp; GEX Model
                      </div>
                      <div className="mt-1 text-muted-foreground">
                        Hybrid Newton-Raphson + Bisection (tol=0.005)
                        {algo.ivMode === "QUADRATIC_SMILE"
                          ? " + Weighted Quadratic Smile σ(ln(K/F))"
                          : " · Unsmoothed Strike IV"}
                      </div>
                    </div>
                  </div>

                  {payload.greeks_validation && (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-primary">
                          {payload.greeks_validation.model_version} vs Upstox Provider Greeks &amp;
                          Pricing Audit
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          Compared: {payload.greeks_validation.compared_contracts} · Mean |ΔIV|:{" "}
                          {fmtNum(payload.greeks_validation.mean_abs_iv_diff, 3)}% · Mean |ΔDelta|:{" "}
                          {fmtNum(payload.greeks_validation.mean_abs_delta_diff, 4)} · Avg Price
                          Err: ₹{fmtNum(payload.greeks_validation.mean_abs_price_error, 2)}
                        </span>
                      </div>
                      <div className="max-h-44 overflow-auto text-[11px] font-mono">
                        <table className="w-full text-left">
                          <thead className="text-muted-foreground border-b border-border">
                            <tr>
                              <th className="py-1">Strike</th>
                              <th>Type</th>
                              <th>Mkt ₹</th>
                              <th>Model ₹</th>
                              <th>|Err ₹|</th>
                              <th>Calc IV</th>
                              <th>Upstox IV</th>
                              <th>|ΔIV|</th>
                              <th>Calc Δ</th>
                              <th>Upstox Δ</th>
                              <th>Calc ρ</th>
                              <th>Upstox ρ</th>
                            </tr>
                          </thead>
                          <tbody>
                            {payload.greeks_validation.entries.slice(0, 14).map((e) => (
                              <tr
                                key={`${e.strike_price}-${e.option_type}`}
                                className="border-b border-border/40"
                              >
                                <td className="py-1">{e.strike_price}</td>
                                <td>{e.option_type}</td>
                                <td>{fmtNum(e.market_price)}</td>
                                <td>{fmtNum(e.theoretical_price)}</td>
                                <td>{fmtNum(e.price_abs_diff)}</td>
                                <td>{fmtNum(e.calculated_iv)}%</td>
                                <td>{fmtNum(e.provider_iv)}%</td>
                                <td>{fmtNum(e.iv_abs_diff)}</td>
                                <td>{fmtNum(e.calculated_delta, 4)}</td>
                                <td>{fmtNum(e.provider_delta, 4)}</td>
                                <td>{fmtNum(e.calculated_rho, 2)}</td>
                                <td>{fmtNum(e.provider_rho, 2)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* Row 1: Panels 1-4 (Delta, Gamma, Theta, Vega vs Strike) */}
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <ChartCard title="1. Delta vs Strike" subtitle="Proprietary GBS CE / PE">
                  <LineChart data={rows}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis domain={[-1, 1]} tick={{ fontSize: 10 }} />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Line
                      type="monotone"
                      dataKey="ce_delta"
                      name="CE Δ"
                      stroke="#22c55e"
                      dot={false}
                      strokeWidth={2}
                    />
                    <Line
                      type="monotone"
                      dataKey="pe_delta"
                      name="PE Δ"
                      stroke="#ef4444"
                      dot={false}
                      strokeWidth={2}
                    />
                  </LineChart>
                </ChartCard>

                <ChartCard title="2. Gamma vs Strike" subtitle="Convexity Peak near ATM">
                  <AreaChart data={rows}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Area
                      type="monotone"
                      dataKey="ce_gamma"
                      name="CE Γ"
                      stroke="#38bdf8"
                      fill="#38bdf822"
                    />
                    <Area
                      type="monotone"
                      dataKey="pe_gamma"
                      name="PE Γ"
                      stroke="#a855f7"
                      fill="#a855f722"
                    />
                  </AreaChart>
                </ChartCard>

                <ChartCard
                  title="3. Theta vs Strike"
                  subtitle={`Daily Time Decay (${algo.dteBasis}d)`}
                >
                  <BarChart data={rows}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Bar dataKey="ce_theta" name="CE Θ" fill="#f59e0b" />
                    <Bar dataKey="pe_theta" name="PE Θ" fill="#ec4899" />
                  </BarChart>
                </ChartCard>

                <ChartCard title="4. Vega vs Strike" subtitle="Sensitivity per 1% IV">
                  <LineChart data={rows}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Line
                      type="monotone"
                      dataKey="ce_vega"
                      name="CE ν"
                      stroke="#10b981"
                      dot={false}
                      strokeWidth={2}
                    />
                    <Line
                      type="monotone"
                      dataKey="pe_vega"
                      name="PE ν"
                      stroke="#6366f1"
                      dot={false}
                      strokeWidth={2}
                    />
                  </LineChart>
                </ChartCard>
              </div>

              {/* Row 2: Panels 5-8 (IV Smile, Greeks vs Time, CE/PE Comparison, GEX Proxy) */}
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <ChartCard
                  title="5. IV Smile & Skew"
                  subtitle={`ATM ${fmtNum(gv.iv_smile_and_skew.atm_iv)}% · Skew ${fmtNum(gv.iv_smile_and_skew.iv_skew)} · ${gv.iv_smile_and_skew.iv_regime}`}
                >
                  <LineChart data={gv.iv_smile_and_skew.smile}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Line
                      type="monotone"
                      dataKey="ce_iv"
                      name="CE IV%"
                      stroke="#22c55e"
                      dot={false}
                      strokeWidth={2}
                    />
                    <Line
                      type="monotone"
                      dataKey="pe_iv"
                      name="PE IV%"
                      stroke="#f43f5e"
                      dot={false}
                      strokeWidth={2}
                    />
                  </LineChart>
                </ChartCard>

                <ChartCard title="6. Greeks vs Time" subtitle="Intraday ATM Delta & IV Trajectory">
                  <LineChart data={gv.greeks_vs_time}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis
                      dataKey="ts"
                      tickFormatter={(t: string) => t.slice(11, 16)}
                      tick={{ fontSize: 10 }}
                    />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Line
                      type="monotone"
                      dataKey="ce_delta"
                      name="ATM CE Δ"
                      stroke="#38bdf8"
                      dot={false}
                    />
                    <Line
                      type="monotone"
                      dataKey="atm_iv"
                      name="ATM IV%"
                      stroke="#eab308"
                      dot={false}
                    />
                  </LineChart>
                </ChartCard>

                <div className="rounded-xl border border-border bg-background/50 p-3 space-y-2">
                  <div className="text-xs font-semibold">7. CE / PE Comparison</div>
                  <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
                    <div className="rounded-lg bg-surface/70 p-2">
                      <div className="text-muted-foreground">CE OI / Vol</div>
                      <div className="text-success font-semibold">
                        {fmtCompact(gv.ce_pe_comparison.total_ce_oi)} /{" "}
                        {fmtCompact(gv.ce_pe_comparison.total_ce_volume)}
                      </div>
                    </div>
                    <div className="rounded-lg bg-surface/70 p-2">
                      <div className="text-muted-foreground">PE OI / Vol</div>
                      <div className="text-destructive font-semibold">
                        {fmtCompact(gv.ce_pe_comparison.total_pe_oi)} /{" "}
                        {fmtCompact(gv.ce_pe_comparison.total_pe_volume)}
                      </div>
                    </div>
                    <div className="rounded-lg bg-surface/70 p-2">
                      <div className="text-muted-foreground">PCR (OI)</div>
                      <div className="font-semibold">{fmtNum(gv.ce_pe_comparison.pcr)}</div>
                    </div>
                    <div className="rounded-lg bg-surface/70 p-2">
                      <div className="text-muted-foreground">Avg IV (CE/PE)</div>
                      <div className="font-semibold">
                        {fmtNum(gv.ce_pe_comparison.ce_iv_avg, 1)}% /{" "}
                        {fmtNum(gv.ce_pe_comparison.pe_iv_avg, 1)}%
                      </div>
                    </div>
                  </div>
                  <p className="text-[10px] text-muted-foreground">
                    Support hypothesis: {gv.ce_pe_comparison.support_strike_hypothesis ?? "—"} ·
                    Resistance: {gv.ce_pe_comparison.resistance_strike_hypothesis ?? "—"}
                  </p>
                </div>

                <ChartCard
                  title="8. Gamma Exposure (Skew GEX)"
                  subtitle={`Flip: ${gv.gamma_exposure.estimated_gamma_flip ?? "—"} · ${gv.gamma_exposure.proxy_label ?? "OI_PROXY"}`}
                >
                  <BarChart data={gv.gamma_exposure.strikes}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <ReferenceLine y={0} stroke="#64748b" />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Bar dataKey="net_gex_proxy" name="Net GEX Proxy" fill="#38bdf8" />
                  </BarChart>
                </ChartCard>
              </div>

              {/* Row 3: Panels 9-12 (OI Heatmap, PCR History, IV Term Structure, Futures vs Spot) */}
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                <div className="rounded-xl border border-border bg-background/50 p-3 space-y-2">
                  <div className="text-xs font-semibold">9. OI Heatmap &amp; Buildup</div>
                  <div className="max-h-40 overflow-auto text-[10px] font-mono space-y-1">
                    {gv.oi_heatmap.map((r) => (
                      <div
                        key={r.strike}
                        className="grid grid-cols-4 items-center gap-1 rounded bg-surface/60 px-1.5 py-0.5"
                      >
                        <span className="text-success truncate" title={r.ce_buildup}>
                          CE {fmtCompact(r.ce_oi)}
                        </span>
                        <span className="text-center font-semibold">{r.strike}</span>
                        <span className="text-destructive truncate text-right" title={r.pe_buildup}>
                          PE {fmtCompact(r.pe_oi)}
                        </span>
                        <span className="text-[9px] text-right text-muted-foreground truncate">
                          {r.ce_buildup.replace("_", " ")}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <ChartCard title="10. PCR History" subtitle="Intraday Put-Call Ratio Regime">
                  <LineChart data={gv.pcr_history}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis
                      dataKey="ts"
                      tickFormatter={(t: string) => t.slice(11, 16)}
                      tick={{ fontSize: 10 }}
                    />
                    <YAxis tick={{ fontSize: 10 }} />
                    <ReferenceLine y={1.0} stroke="#64748b" strokeDasharray="2 2" />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Line
                      type="monotone"
                      dataKey="pcr"
                      name="PCR"
                      stroke="#a855f7"
                      dot={false}
                      strokeWidth={2}
                    />
                  </LineChart>
                </ChartCard>

                <ChartCard title="11. IV Term Structure" subtitle="ATM IV across Expiries">
                  <BarChart data={gv.iv_term_structure}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="expiry" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Bar dataKey="atm_iv" name="ATM IV%" fill="#10b981" />
                  </BarChart>
                </ChartCard>

                <div className="rounded-xl border border-border bg-background/50 p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span>12. Futures &amp; Volatility Spread</span>
                    <Activity className="h-3.5 w-3.5 text-primary" />
                  </div>
                  {gv.futures_vs_spot.available ? (
                    <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
                      <div className="rounded-lg bg-surface/70 p-2">
                        <div className="text-muted-foreground">Futures LTP</div>
                        <div className="font-semibold">
                          {fmtNum(gv.futures_vs_spot.futures_ltp)}
                        </div>
                      </div>
                      <div className="rounded-lg bg-surface/70 p-2">
                        <div className="text-muted-foreground">Spot LTP</div>
                        <div className="font-semibold">{fmtNum(gv.futures_vs_spot.spot_ltp)}</div>
                      </div>
                      <div className="rounded-lg bg-surface/70 p-2">
                        <div className="text-muted-foreground">Basis (%)</div>
                        <div className="font-semibold text-primary">
                          {fmtNum(gv.futures_vs_spot.basis)} (
                          {fmtNum(gv.futures_vs_spot.basis_pct, 2)}
                          %)
                        </div>
                      </div>
                      <div className="rounded-lg bg-surface/70 p-2">
                        <div className="text-muted-foreground">Buildup</div>
                        <div className="font-semibold truncate">
                          {gv.futures_vs_spot.buildup_type}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted-foreground pt-2">
                      Implied Fwd: ₹{fmtNum(payload.forward_price)} · Spot: ₹
                      {fmtNum(payload.spot_price)}
                    </p>
                  )}
                  <div className="text-[10px] font-mono text-muted-foreground">
                    HV-20: {fmtNum(gv.iv_smile_and_skew.hv_20)}% · RV:{" "}
                    {fmtNum(gv.iv_smile_and_skew.rv_intraday)}% · IV-HV:{" "}
                    {fmtNum(gv.iv_smile_and_skew.iv_rv_spread)}%
                  </div>
                </div>
              </div>

              {/* Row 4: Panels 13-15 (2nd-Order Greeks: Vanna, Charm, Volga) */}
              <div className="grid gap-3 md:grid-cols-3">
                <ChartCard
                  title="13. Vanna vs Strike"
                  subtitle="∂Delta / ∂(1% IV) Cross-Sensitivity"
                >
                  <BarChart data={rows}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <ReferenceLine y={0} stroke="#64748b" />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Bar dataKey="vanna" name="Vanna" fill="#06b6d4" />
                  </BarChart>
                </ChartCard>

                <ChartCard
                  title="14. Charm vs Strike"
                  subtitle={`Daily Delta Bleed (${algo.dteBasis}d)`}
                >
                  <LineChart data={rows}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <ReferenceLine y={0} stroke="#64748b" />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Line
                      type="monotone"
                      dataKey="ce_charm"
                      name="CE Charm"
                      stroke="#f59e0b"
                      dot={false}
                      strokeWidth={2}
                    />
                    <Line
                      type="monotone"
                      dataKey="pe_charm"
                      name="PE Charm"
                      stroke="#ec4899"
                      dot={false}
                      strokeWidth={2}
                    />
                  </LineChart>
                </ChartCard>

                <ChartCard title="15. Volga vs Strike" subtitle="Vega Convexity (∂ν / ∂σ)">
                  <AreaChart data={rows}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <ReferenceLine y={0} stroke="#64748b" />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Area
                      type="monotone"
                      dataKey="volga"
                      name="Volga"
                      stroke="#10b981"
                      fill="#10b98128"
                    />
                  </AreaChart>
                </ChartCard>
              </div>

              {/* Row 5: Panels 16-18 (Rho Curve, IV Skew Curve & Expiry-Wise Greeks Matrix) */}
              <div className="grid gap-3 md:grid-cols-3">
                <ChartCard title="16. Rho vs Strike" subtitle="Rate Sensitivity (₹ / 1% Rate)">
                  <LineChart data={rows}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <ReferenceLine y={0} stroke="#64748b" />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Line
                      type="monotone"
                      dataKey="ce_rho"
                      name="Call ρ"
                      stroke="#38bdf8"
                      dot={false}
                      strokeWidth={2}
                    />
                    <Line
                      type="monotone"
                      dataKey="pe_rho"
                      name="Put ρ"
                      stroke="#f43f5e"
                      dot={false}
                      strokeWidth={2}
                    />
                  </LineChart>
                </ChartCard>

                <ChartCard title="17. IV Skew Curve" subtitle="PE IV - CE IV Spread Across Strikes">
                  <AreaChart
                    data={
                      gv.skew_curve ??
                      gv.iv_smile_and_skew.smile.map((pt) => ({
                        strike: pt.strike,
                        call_put_skew:
                          pt.pe_iv != null && pt.ce_iv != null
                            ? +(pt.pe_iv - pt.ce_iv).toFixed(2)
                            : null,
                      }))
                    }
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                    <XAxis dataKey="strike" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <ReferenceLine y={0} stroke="#64748b" />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Area
                      type="monotone"
                      dataKey="call_put_skew"
                      name="PE - CE IV Skew %"
                      stroke="#a855f7"
                      fill="#a855f728"
                    />
                  </AreaChart>
                </ChartCard>

                <div className="rounded-xl border border-border bg-background/50 p-3 flex flex-col gap-2">
                  <div>
                    <div className="text-xs font-semibold leading-tight">
                      18. Expiry-Wise Greeks Comparison
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      ATM BSM Surface by Expiry
                    </div>
                  </div>
                  <div className="max-h-[152px] overflow-auto text-[10px] font-mono">
                    <table className="w-full text-left">
                      <thead className="text-muted-foreground border-b border-border">
                        <tr>
                          <th className="py-1">Expiry</th>
                          <th>DTE</th>
                          <th>IV%</th>
                          <th>Δ</th>
                          <th>Θ</th>
                          <th>ρ</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(gv.expiry_wise_greeks ?? []).map((ex) => (
                          <tr key={ex.expiry} className="border-b border-border/40">
                            <td className="py-1">{ex.expiry}</td>
                            <td>{fmtNum(ex.dte_days, 1)}d</td>
                            <td>{fmtNum(ex.atm_iv, 1)}%</td>
                            <td>{fmtNum(ex.ce_delta, 2)}</td>
                            <td>{fmtNum(ex.ce_theta, 1)}</td>
                            <td>{fmtNum(ex.ce_rho, 1)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              <AdvancedQuantAnalyticsSection payload={payload} gv={gv} rows={rows} algo={algo} />
            </div>
          )}
        </>
      )}
    </section>
  );
}

function renderFocusedChart(
  focusedGreek: FocusedGreekKey,
  rows: NonNullable<GeekViewPayload["geek_view"]>["greeks_by_strike"],
  gv: NonNullable<GeekViewPayload["geek_view"]>,
): React.ReactElement {
  switch (focusedGreek) {
    case "delta":
      return (
        <LineChart data={rows}>
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
          <XAxis dataKey="strike" tick={{ fontSize: 11 }} />
          <YAxis domain={[-1, 1]} tick={{ fontSize: 11 }} />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <ReferenceLine y={0} stroke="#64748b" strokeDasharray="2 2" />
          <Line
            type="monotone"
            dataKey="ce_delta"
            name="Call Δ"
            stroke="#22c55e"
            strokeWidth={2.5}
            dot={{ r: 2 }}
          />
          <Line
            type="monotone"
            dataKey="pe_delta"
            name="Put Δ"
            stroke="#ef4444"
            strokeWidth={2.5}
            dot={{ r: 2 }}
          />
        </LineChart>
      );
    case "gamma":
      return (
        <AreaChart data={rows}>
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
          <XAxis dataKey="strike" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Area
            type="monotone"
            dataKey="ce_gamma"
            name="Call Γ"
            stroke="#38bdf8"
            fill="#38bdf830"
            strokeWidth={2}
          />
          <Area
            type="monotone"
            dataKey="pe_gamma"
            name="Put Γ"
            stroke="#a855f7"
            fill="#a855f720"
            strokeWidth={2}
          />
        </AreaChart>
      );
    case "theta":
      return (
        <BarChart data={rows}>
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
          <XAxis dataKey="strike" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Bar dataKey="ce_theta" name="Call Θ (₹/day)" fill="#f59e0b" />
          <Bar dataKey="pe_theta" name="Put Θ (₹/day)" fill="#ec4899" />
        </BarChart>
      );
    case "vega":
      return (
        <LineChart data={rows}>
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
          <XAxis dataKey="strike" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Line
            type="monotone"
            dataKey="ce_vega"
            name="Call ν"
            stroke="#10b981"
            strokeWidth={2.5}
            dot={{ r: 2 }}
          />
          <Line
            type="monotone"
            dataKey="pe_vega"
            name="Put ν"
            stroke="#6366f1"
            strokeWidth={2.5}
            dot={{ r: 2 }}
          />
        </LineChart>
      );
    case "rho":
      return (
        <LineChart data={rows}>
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
          <XAxis dataKey="strike" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} />
          <ReferenceLine y={0} stroke="#64748b" />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Line
            type="monotone"
            dataKey="ce_rho"
            name="Call ρ"
            stroke="#38bdf8"
            strokeWidth={2.5}
            dot={{ r: 2 }}
          />
          <Line
            type="monotone"
            dataKey="pe_rho"
            name="Put ρ"
            stroke="#f43f5e"
            strokeWidth={2.5}
            dot={{ r: 2 }}
          />
        </LineChart>
      );
    case "skew":
      return (
        <AreaChart
          data={
            gv.skew_curve ??
            gv.iv_smile_and_skew.smile.map((pt) => ({
              strike: pt.strike,
              call_put_skew:
                pt.pe_iv != null && pt.ce_iv != null ? +(pt.pe_iv - pt.ce_iv).toFixed(2) : null,
            }))
          }
        >
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
          <XAxis dataKey="strike" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} />
          <ReferenceLine y={0} stroke="#64748b" />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Area
            type="monotone"
            dataKey="call_put_skew"
            name="PE - CE IV Skew %"
            stroke="#a855f7"
            fill="#a855f730"
            strokeWidth={2}
          />
        </AreaChart>
      );
    case "vanna":
      return (
        <BarChart data={rows}>
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
          <XAxis dataKey="strike" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} />
          <ReferenceLine y={0} stroke="#64748b" />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Bar dataKey="vanna" name="Vanna (∂Δ/∂σ)" fill="#06b6d4" />
        </BarChart>
      );
    case "charm":
      return (
        <LineChart data={rows}>
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
          <XAxis dataKey="strike" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} />
          <ReferenceLine y={0} stroke="#64748b" />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Line
            type="monotone"
            dataKey="ce_charm"
            name="Call Charm"
            stroke="#f59e0b"
            strokeWidth={2.5}
            dot={{ r: 2 }}
          />
          <Line
            type="monotone"
            dataKey="pe_charm"
            name="Put Charm"
            stroke="#ec4899"
            strokeWidth={2.5}
            dot={{ r: 2 }}
          />
        </LineChart>
      );
    case "volga":
      return (
        <AreaChart data={rows}>
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
          <XAxis dataKey="strike" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} />
          <ReferenceLine y={0} stroke="#64748b" />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Area
            type="monotone"
            dataKey="volga"
            name="Volga (∂ν/∂σ)"
            stroke="#10b981"
            fill="#10b98130"
            strokeWidth={2}
          />
        </AreaChart>
      );
    case "iv":
      return (
        <LineChart data={gv.iv_smile_and_skew.smile}>
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
          <XAxis dataKey="strike" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Line
            type="monotone"
            dataKey="ce_iv"
            name="Active CE IV%"
            stroke="#22c55e"
            strokeWidth={2.5}
            dot={{ r: 2 }}
          />
          <Line
            type="monotone"
            dataKey="pe_iv"
            name="Active PE IV%"
            stroke="#f43f5e"
            strokeWidth={2.5}
            dot={{ r: 2 }}
          />
          <Line
            type="monotone"
            dataKey="raw_ce_iv"
            name="Raw CE IV%"
            stroke="#94a3b8"
            strokeDasharray="3 3"
            dot={false}
          />
        </LineChart>
      );
    case "gex":
      return (
        <BarChart data={gv.gamma_exposure.strikes}>
          <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
          <XAxis dataKey="strike" tick={{ fontSize: 11 }} />
          <YAxis tick={{ fontSize: 11 }} />
          <ReferenceLine y={0} stroke="#64748b" />
          <Tooltip contentStyle={TOOLTIP_STYLE} />
          <Bar dataKey="net_gex_proxy" name="Skew-Adjusted Net GEX" fill="#38bdf8" />
        </BarChart>
      );
  }
}

function ChartCard({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactElement;
}) {
  return (
    <div className="rounded-xl border border-border bg-background/50 p-3 flex flex-col gap-1.5">
      <div>
        <div className="text-xs font-semibold leading-tight">{title}</div>
        <div className="text-[10px] text-muted-foreground truncate">{subtitle}</div>
      </div>
      <div className="w-full" style={{ height: 152 }}>
        <ResponsiveContainer width="100%" height={152}>
          {children}
        </ResponsiveContainer>
      </div>
    </div>
  );
}
