import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, BarChart3, ChevronDown, ChevronUp, PlugZap, RefreshCw } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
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
  type GeekViewPayload,
} from "@/lib/quant-client";
import { LiveGeekViewPanel } from "@/components/option-chain/LiveGeekViewPanel";
import { TerminalSkeleton } from "./TerminalSkeleton";
import { TermTooltip } from "./TermTooltip";
import { formatTimeIst } from "./unifiedSignal";

interface GreeksTabPanelProps {
  instrument: string;
  expiry?: string;
  highlightedStrike?: number | null;
  refreshSignal?: number;
  isAdmin?: boolean;
  onSelectTradeStrike?: (strike: number, type: "CE" | "PE", ltp: number) => void;
  onOpenConnect?: () => void;
}

const TOOLTIP_STYLE = {
  background: "#0d131d",
  border: "2px solid #334155",
  fontSize: 12,
  color: "#f1f5f9",
};

/**
 * Clean, plain-language Greeks tab for F&O LIVE.
 * Main view shows ONLY Delta, Gamma, Theta, Vega, and IV with labelled axes & units.
 * Advanced models and secondary sensitivities (GEX, IV Surface, 2nd-order Greeks, etc.)
 * are neatly placed behind a collapsed "Advanced" toggle.
 */
export function GreeksTabPanel({
  instrument,
  expiry,
  highlightedStrike,
  refreshSignal = 0,
  isAdmin = false,
  onSelectTradeStrike,
  onOpenConnect,
}: GreeksTabPanelProps) {
  const underlying = useMemo(() => normalizeQuantUnderlying(instrument), [instrument]);
  const [payload, setPayload] = useState<GeekViewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [offlineError, setOfflineError] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const load = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        const res = await fetchQuantGeekView({
          underlying,
          expiry: expiry || undefined,
          optionType: "ALL",
          strikeWindow: 10,
          refresh,
        });
        setPayload(res);
        setOfflineError(null);
      } catch (err) {
        setOfflineError(err instanceof Error ? err.message : "Greeks service unreachable");
      } finally {
        setLoading(false);
      }
    },
    [underlying, expiry],
  );

  useEffect(() => {
    void load(false);
  }, [load, refreshSignal]);

  useEffect(() => {
    const ws = openQuantLiveSocket(underlying, (liveSnap) => {
      if (liveSnap.geek_view) {
        setPayload(liveSnap as unknown as GeekViewPayload);
        setOfflineError(null);
      }
    });
    if (ws) return () => ws.close();

    const id = window.setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void load(false);
      }
    }, 15_000);
    return () => window.clearInterval(id);
  }, [underlying, load]);

  const gv = payload?.geek_view;
  const rows = useMemo(() => gv?.greeks_by_strike ?? [], [gv]);
  const ivSmileRows = useMemo(() => gv?.iv_smile_and_skew?.smile ?? [], [gv]);

  const summary = useMemo(() => {
    if (!rows.length) return null;
    const atm = rows.find((r) => r.is_atm) ?? rows[Math.floor(rows.length / 2)];
    let peakGamma = 0;
    let peakGammaStrike = atm?.strike ?? 0;
    let maxTheta = 0;
    for (const r of rows) {
      const g = Math.max(r.ce_gamma ?? 0, r.pe_gamma ?? 0);
      if (g > peakGamma) {
        peakGamma = g;
        peakGammaStrike = r.strike;
      }
      const th = Math.max(Math.abs(r.ce_theta ?? 0), Math.abs(r.pe_theta ?? 0));
      if (th > maxTheta) maxTheta = th;
    }
    return {
      atmStrike: atm?.strike ?? 0,
      ceDelta: atm?.ce_delta ?? null,
      peDelta: atm?.pe_delta ?? null,
      peakGamma,
      peakGammaStrike,
      maxTheta,
      atmVega: atm?.ce_vega ?? atm?.pe_vega ?? null,
      atmIv: gv?.iv_smile_and_skew?.atm_iv ?? null,
    };
  }, [rows, gv]);

  if (loading && !payload) {
    return <TerminalSkeleton variant="greeks" />;
  }

  return (
    <section
      aria-label="Options Greeks View"
      className="nb-card rounded-xl border-2 border-border bg-card p-4 sm:p-5 space-y-4 text-[13px]"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-border pb-3">
        <div className="flex items-center gap-2.5">
          <BarChart3 className="h-5 w-5 text-primary" />
          <div>
            <h2 className="font-display text-base font-extrabold text-foreground">
              Greeks View ({underlying})
            </h2>
            <p className="text-[13px] font-mono text-muted-foreground">
              Delta, Gamma, Theta, Vega &amp; IV ·{" "}
              {payload?.updated_at
                ? `Updated ${formatTimeIst(payload.updated_at)}`
                : "Awaiting live tick"}{" "}
              {payload?.expiry_date ? `· Expiry ${payload.expiry_date}` : ""}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void load(true)}
          disabled={loading}
          className="nb-btn inline-flex items-center gap-1.5 rounded-lg border-2 border-border bg-background px-3 py-1.5 font-mono text-xs font-bold text-foreground hover:border-primary disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin text-primary" : ""}`} />
          Refresh Greeks
        </button>
      </div>

      {/* Unavailable State */}
      {!payload?.available || !gv ? (
        <div className="rounded-lg border-2 border-amber-500/60 bg-amber-500/10 p-4 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400 mt-0.5" />
            <div className="space-y-1">
              <div className="font-mono text-sm font-bold text-amber-300">
                Greeks Data Unavailable — Zero placeholder figures shown
              </div>
              <p className="text-[13px] text-foreground">
                {offlineError ||
                  payload?.reason ||
                  "Live market feed is required to compute real-time Delta, Gamma, Theta, Vega, and IV."}
              </p>
              <p className="font-mono text-xs text-muted-foreground">
                Last successful update:{" "}
                {payload?.last_successful_at ? formatTimeIst(payload.last_successful_at) : "—"}
              </p>
            </div>
          </div>
          {isAdmin && onOpenConnect && (
            <button
              type="button"
              onClick={onOpenConnect}
              className="nb-btn inline-flex items-center gap-1.5 rounded-lg border-2 border-primary bg-primary px-3 py-1.5 font-mono text-xs font-bold text-primary-foreground"
            >
              <PlugZap className="h-3.5 w-3.5" /> Configure Feed (Admin)
            </button>
          )}
        </div>
      ) : (
        <>
          {/* 5 Core Summary Cards */}
          {summary && (
            <div className="grid gap-3 grid-cols-2 lg:grid-cols-5 font-mono">
              <div className="rounded-lg border-2 border-border bg-background/70 p-3">
                <div className="text-xs text-muted-foreground flex items-center gap-1">
                  <TermTooltip term="DELTA" label="ATM Delta" />
                </div>
                <div className="mt-1 text-sm font-extrabold">
                  <span className="text-success">
                    CE {summary.ceDelta != null ? summary.ceDelta.toFixed(2) : "—"}
                  </span>{" "}
                  /{" "}
                  <span className="text-destructive">
                    PE {summary.peDelta != null ? summary.peDelta.toFixed(2) : "—"}
                  </span>
                </div>
                <div className="text-xs text-muted-foreground">Strike {summary.atmStrike}</div>
              </div>

              <div className="rounded-lg border-2 border-border bg-background/70 p-3">
                <div className="text-xs text-muted-foreground">Peak Gamma</div>
                <div className="mt-1 text-sm font-extrabold text-primary">
                  {summary.peakGamma.toFixed(5)}
                </div>
                <div className="text-xs text-muted-foreground">
                  At Strike {summary.peakGammaStrike}
                </div>
              </div>

              <div className="rounded-lg border-2 border-border bg-background/70 p-3">
                <div className="text-xs text-muted-foreground flex items-center gap-1">
                  <TermTooltip term="THETA" label="Max Theta Decay" />
                </div>
                <div className="mt-1 text-sm font-extrabold text-amber-300">
                  -₹{summary.maxTheta.toFixed(2)}/day
                </div>
                <div className="text-xs text-muted-foreground">Daily option time burn</div>
              </div>

              <div className="rounded-lg border-2 border-border bg-background/70 p-3">
                <div className="text-xs text-muted-foreground">ATM Vega (per 1% IV)</div>
                <div className="mt-1 text-sm font-extrabold text-success">
                  ₹{summary.atmVega != null ? summary.atmVega.toFixed(2) : "—"}
                </div>
                <div className="text-xs text-muted-foreground">Premium sensitivity to IV</div>
              </div>

              <div className="rounded-lg border-2 border-border bg-background/70 p-3 col-span-2 lg:col-span-1">
                <div className="text-xs text-muted-foreground flex items-center gap-1">
                  <TermTooltip term="IV" label="ATM IV" />
                </div>
                <div className="mt-1 text-sm font-extrabold text-foreground">
                  {summary.atmIv != null ? `${summary.atmIv.toFixed(1)}%` : "—"}
                </div>
                <div className="text-xs text-muted-foreground">Implied Volatility</div>
              </div>
            </div>
          )}

          {/* 5 Core Charts with Labelled Axes & Units */}
          <div className="grid gap-4 lg:grid-cols-2">
            {/* 1. Delta */}
            <div className="rounded-lg border-2 border-border bg-background/70 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-mono text-xs font-bold uppercase text-foreground flex items-center gap-1">
                  <TermTooltip term="DELTA" label="1. Delta by Strike" />
                </h3>
                <span className="font-mono text-xs text-muted-foreground">Unit: Δ (-1 to +1)</span>
              </div>
              <div className="w-full overflow-x-auto">
                <div className="min-w-[300px] h-56">
                  <ResponsiveContainer width="100%" height={220}>
                    <LineChart data={rows} margin={{ top: 10, right: 12, left: 10, bottom: 18 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#33415555" />
                      <XAxis
                        dataKey="strike"
                        tick={{ fontSize: 11, fill: "#94a3b8" }}
                        label={{
                          value: "Strike Price (₹)",
                          position: "insideBottom",
                          offset: -10,
                          fontSize: 11,
                          fill: "#94a3b8",
                        }}
                      />
                      <YAxis
                        domain={[-1, 1]}
                        tick={{ fontSize: 11, fill: "#94a3b8" }}
                        label={{
                          value: "Delta (Δ)",
                          angle: -90,
                          position: "insideLeft",
                          fontSize: 11,
                          fill: "#94a3b8",
                        }}
                      />
                      <Tooltip contentStyle={TOOLTIP_STYLE} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      {summary?.atmStrike ? (
                        <ReferenceLine
                          x={summary.atmStrike}
                          stroke="#e2e8f0"
                          strokeDasharray="4 4"
                          label={{ value: "ATM", fill: "#e2e8f0", fontSize: 10, position: "top" }}
                        />
                      ) : null}
                      <Line
                        type="monotone"
                        dataKey="ce_delta"
                        name="Call Delta"
                        stroke="#22c55e"
                        strokeWidth={2.5}
                        dot={{ r: 2 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="pe_delta"
                        name="Put Delta"
                        stroke="#ef4444"
                        strokeWidth={2.5}
                        dot={{ r: 2 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* 2. Gamma */}
            <div className="rounded-lg border-2 border-border bg-background/70 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-mono text-xs font-bold uppercase text-foreground">
                  2. Gamma by Strike
                </h3>
                <span className="font-mono text-xs text-muted-foreground">
                  Unit: Δ change / ₹1 move
                </span>
              </div>
              <div className="w-full overflow-x-auto">
                <div className="min-w-[300px] h-56">
                  <ResponsiveContainer width="100%" height={220}>
                    <AreaChart data={rows} margin={{ top: 10, right: 12, left: 14, bottom: 18 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#33415555" />
                      <XAxis
                        dataKey="strike"
                        tick={{ fontSize: 11, fill: "#94a3b8" }}
                        label={{
                          value: "Strike Price (₹)",
                          position: "insideBottom",
                          offset: -10,
                          fontSize: 11,
                          fill: "#94a3b8",
                        }}
                      />
                      <YAxis
                        tick={{ fontSize: 11, fill: "#94a3b8" }}
                        label={{
                          value: "Gamma (Γ)",
                          angle: -90,
                          position: "insideLeft",
                          fontSize: 11,
                          fill: "#94a3b8",
                        }}
                      />
                      <Tooltip contentStyle={TOOLTIP_STYLE} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      {summary?.atmStrike ? (
                        <ReferenceLine
                          x={summary.atmStrike}
                          stroke="#e2e8f0"
                          strokeDasharray="4 4"
                          label={{ value: "ATM", fill: "#e2e8f0", fontSize: 10, position: "top" }}
                        />
                      ) : null}
                      <Area
                        type="monotone"
                        dataKey="ce_gamma"
                        name="Call Gamma"
                        stroke="#38bdf8"
                        fill="#38bdf830"
                        strokeWidth={2}
                      />
                      <Area
                        type="monotone"
                        dataKey="pe_gamma"
                        name="Put Gamma"
                        stroke="#a855f7"
                        fill="#a855f720"
                        strokeWidth={2}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* 3. Theta */}
            <div className="rounded-lg border-2 border-border bg-background/70 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-mono text-xs font-bold uppercase text-foreground flex items-center gap-1">
                  <TermTooltip term="THETA" label="3. Theta (Daily Time Decay)" />
                </h3>
                <span className="font-mono text-xs text-muted-foreground">Unit: ₹ / day</span>
              </div>
              <div className="w-full overflow-x-auto">
                <div className="min-w-[300px] h-56">
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={rows} margin={{ top: 10, right: 12, left: 14, bottom: 18 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#33415555" />
                      <XAxis
                        dataKey="strike"
                        tick={{ fontSize: 11, fill: "#94a3b8" }}
                        label={{
                          value: "Strike Price (₹)",
                          position: "insideBottom",
                          offset: -10,
                          fontSize: 11,
                          fill: "#94a3b8",
                        }}
                      />
                      <YAxis
                        tick={{ fontSize: 11, fill: "#94a3b8" }}
                        label={{
                          value: "Daily Decay (₹/day)",
                          angle: -90,
                          position: "insideLeft",
                          fontSize: 11,
                          fill: "#94a3b8",
                        }}
                      />
                      <Tooltip contentStyle={TOOLTIP_STYLE} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Bar dataKey="ce_theta" name="Call Theta (₹/day)" fill="#f59e0b" />
                      <Bar dataKey="pe_theta" name="Put Theta (₹/day)" fill="#ec4899" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* 4. Vega */}
            <div className="rounded-lg border-2 border-border bg-background/70 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-mono text-xs font-bold uppercase text-foreground">
                  4. Vega by Strike
                </h3>
                <span className="font-mono text-xs text-muted-foreground">
                  Unit: ₹ / 1% IV change
                </span>
              </div>
              <div className="w-full overflow-x-auto">
                <div className="min-w-[300px] h-56">
                  <ResponsiveContainer width="100%" height={220}>
                    <LineChart data={rows} margin={{ top: 10, right: 12, left: 10, bottom: 18 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#33415555" />
                      <XAxis
                        dataKey="strike"
                        tick={{ fontSize: 11, fill: "#94a3b8" }}
                        label={{
                          value: "Strike Price (₹)",
                          position: "insideBottom",
                          offset: -10,
                          fontSize: 11,
                          fill: "#94a3b8",
                        }}
                      />
                      <YAxis
                        tick={{ fontSize: 11, fill: "#94a3b8" }}
                        label={{
                          value: "Vega (₹ / 1% IV)",
                          angle: -90,
                          position: "insideLeft",
                          fontSize: 11,
                          fill: "#94a3b8",
                        }}
                      />
                      <Tooltip contentStyle={TOOLTIP_STYLE} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Line
                        type="monotone"
                        dataKey="ce_vega"
                        name="Call Vega"
                        stroke="#10b981"
                        strokeWidth={2.5}
                        dot={{ r: 2 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="pe_vega"
                        name="Put Vega"
                        stroke="#6366f1"
                        strokeWidth={2.5}
                        dot={{ r: 2 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            {/* 5. Implied Volatility (IV) Smile */}
            <div className="rounded-lg border-2 border-border bg-background/70 p-3.5 space-y-2 lg:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-mono text-xs font-bold uppercase text-foreground flex items-center gap-1">
                  <TermTooltip term="IV" label="5. Implied Volatility (IV) by Strike" />
                </h3>
                <span className="font-mono text-xs text-muted-foreground">Unit: IV %</span>
              </div>
              <div className="w-full overflow-x-auto">
                <div className="min-w-[300px] h-56">
                  <ResponsiveContainer width="100%" height={220}>
                    <LineChart
                      data={ivSmileRows}
                      margin={{ top: 10, right: 12, left: 10, bottom: 18 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#33415555" />
                      <XAxis
                        dataKey="strike"
                        tick={{ fontSize: 11, fill: "#94a3b8" }}
                        label={{
                          value: "Strike Price (₹)",
                          position: "insideBottom",
                          offset: -10,
                          fontSize: 11,
                          fill: "#94a3b8",
                        }}
                      />
                      <YAxis
                        tick={{ fontSize: 11, fill: "#94a3b8" }}
                        label={{
                          value: "Implied Vol (%)",
                          angle: -90,
                          position: "insideLeft",
                          fontSize: 11,
                          fill: "#94a3b8",
                        }}
                      />
                      <Tooltip contentStyle={TOOLTIP_STYLE} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      {summary?.atmStrike ? (
                        <ReferenceLine
                          x={summary.atmStrike}
                          stroke="#e2e8f0"
                          strokeDasharray="4 4"
                          label={{ value: "ATM", fill: "#e2e8f0", fontSize: 10, position: "top" }}
                        />
                      ) : null}
                      <Line
                        type="monotone"
                        dataKey="ce_iv"
                        name="Call IV (%)"
                        stroke="#22c55e"
                        strokeWidth={2.5}
                        dot={{ r: 2 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="pe_iv"
                        name="Put IV (%)"
                        stroke="#ef4444"
                        strokeWidth={2.5}
                        dot={{ r: 2 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Collapsed Advanced Section — Remaining Quantitative Panels */}
      <div className="border-t-2 border-border pt-3">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          aria-expanded={showAdvanced}
          className="nb-btn w-full flex items-center justify-between gap-3 rounded-lg border-2 border-border bg-background/80 px-4 py-2.5 font-mono text-xs font-bold uppercase text-foreground hover:border-primary"
        >
          <span>Advanced Greeks &amp; Exposure Analytics (GEX, IV Surface, Stress Test)</span>
          {showAdvanced ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>

        {showAdvanced && (
          <div className="mt-4">
            <LiveGeekViewPanel
              underlyingLabel={instrument}
              expiry={expiry}
              optionFilter="ALL"
              strikeWindow={10}
              highlightedStrike={highlightedStrike}
              onSelectTradeStrike={onSelectTradeStrike}
              onOpenConnect={isAdmin ? onOpenConnect : undefined}
              refreshSignal={refreshSignal}
            />
          </div>
        )}
      </div>
    </section>
  );
}
