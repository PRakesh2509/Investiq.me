import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BarChart3,
  BookOpen,
  Calculator,
  CandlestickChart,
  ChevronDown,
  ChevronUp,
  Cpu,
  Layers,
  Newspaper,
  PlugZap,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { toast } from "sonner";
import { useAdmin } from "@/context/AdminContext";
import { WORKSTATION_INSTRUMENTS } from "@/lib/terminal-workstation.functions";
import BacktestValidationModal from "./BacktestValidationModal";
import { InstitutionalIntelligenceHub } from "./InstitutionalIntelligenceHub";
import { ChartPanel } from "./workstation/ChartPanel";
import { NSE_TABS, REFRESH_INTERVAL_MS, type TF } from "./workstation/constants";
import { GreeksTabPanel } from "./workstation/GreeksTabPanel";
import { InstrumentTabs } from "./workstation/InstrumentTabs";
import { NewsTabPanel } from "./workstation/NewsTabPanel";
import { OptionCalculator } from "./workstation/OptionCalculator";
import { OptionChainPanel } from "./workstation/OptionChainPanel";
import { QuantCandidatesPanel } from "./workstation/QuantCandidatesPanel";
import { SignalBanner } from "./workstation/SignalBanner";
import { SignalHistory } from "./workstation/SignalHistory";
import { StatusStrip } from "./workstation/StatusStrip";
import { TerminalSkeleton } from "./workstation/TerminalSkeleton";
import { GlossaryDrawer, TermTooltip } from "./workstation/TermTooltip";
import type { ChartToggles, ChartType, WorkstationData } from "./workstation/types";
import { buildUnifiedSignalState } from "./workstation/unifiedSignal";
import { useOptionCalculator } from "./workstation/useOptionCalculator";
import { useWorkstationFeed } from "./workstation/useWorkstationFeed";
import { WorkstationHeader, type WorkstationBrokerStatus } from "./workstation/WorkstationHeader";

type WorkstationTab = "signal" | "chart" | "chain" | "greeks" | "calculator" | "news";

const WORKSTATION_TABS: Array<{
  id: WorkstationTab;
  label: string;
  icon: typeof BarChart3;
}> = [
  { id: "signal", label: "Signal", icon: ShieldAlert },
  { id: "chart", label: "Chart", icon: CandlestickChart },
  { id: "chain", label: "Option Chain", icon: Layers },
  { id: "greeks", label: "Greeks", icon: BarChart3 },
  { id: "calculator", label: "Risk Calculator", icon: Calculator },
  { id: "news", label: "News", icon: Newspaper },
];

const EMPTY_DATA: WorkstationData = {
  ok: false,
  instrument: "NIFTY 50",
  name: "NIFTY 50",
  tag: "NSE F&O",
  tvSymbol: "NSE:NIFTY",
  spotPrice: 0,
  change: 0,
  changePct: 0,
  open: 0,
  high: 0,
  low: 0,
  volume: 0,
  lotSize: 25,
  step: 50,
  currency: "₹",
  isMarketOpen: false,
  marketSessionText: "Closed",
  timestampIst: "",
  direction: "NO TRADE",
  actionText: "NO TRADE",
  grade: "UNAVAILABLE",
  confidenceScore: 0,
  rationale: "Waiting for live market data feed.",
  contractName: "—",
  expiryDate: "",
  spotEntry: 0,
  recommendedPremium: 0,
  tp1: 0,
  tp2: 0,
  tp3: 0,
  stopLoss: 0,
  trailingSl: 0,
  peakWatermark: 0,
  trailingStatus: "—",
  confluences: {
    structure: false,
    momentum: false,
    volume: false,
    trend: false,
    vix: false,
    timing: false,
    macro: false,
    passedCount: 0,
    totalCount: 7,
  },
  influencingNews: [],
  disclaimer: "Research only. Not a recommendation to trade.",
  strikes: [],
  expiries: [],
  selectedExpiry: "",
  pcr: 0,
  maxPain: 0,
  callBuildup: "",
  putBuildup: "",
  recentSignals: [],
  winRatePct: null,
  winRateText: "Hidden until 30 closed signals (n=0)",
  profitFactor: null,
  profitFactorText: "Hidden until 30 closed signals (n=0)",
  totalSignalsTracked: 0,
  isSimulated: true,
  dataSource: "Unavailable",
  freshnessStatus: "STALE",
  asOf: 0,
};

export default function TradingTerminalWorkstation() {
  const navigate = useNavigate();
  const { isAdmin } = useAdmin();

  const [instrument, setInstrumentState] = useState<string>(NSE_TABS[0]);
  const [activeTab, setActiveTab] = useState<WorkstationTab>("signal");
  const [tf, setTf] = useState<TF>("1M");
  const [chartType, setChartType] = useState<ChartType>("CANDLES");
  const [toggles, setToggles] = useState<ChartToggles>({
    ema9: true,
    ema21: true,
    vwap: true,
    supertrend: true,
    volume: true,
  });
  const [setupActive, setSetupActive] = useState(true);
  const [showAdvancedSignal, setShowAdvancedSignal] = useState(false);
  const [isGlossaryOpen, setIsGlossaryOpen] = useState(false);
  const [isBacktestModalOpen, setIsBacktestModalOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [sendingAlert, setSendingAlert] = useState(false);
  const [selectedExpiry, setSelectedExpiry] = useState("");
  const [feedRefreshNonce, setFeedRefreshNonce] = useState(0);
  const [brokerStatus, setBrokerStatus] = useState<WorkstationBrokerStatus | null>(null);
  const [lastSuccessAtMs, setLastSuccessAtMs] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const setInstrument = useCallback((next: string) => {
    setInstrumentState((NSE_TABS as readonly string[]).includes(next) ? next : NSE_TABS[0]);
    setSelectedExpiry("");
  }, []);

  const cfg = useMemo(
    () => WORKSTATION_INSTRUMENTS[instrument] ?? WORKSTATION_INSTRUMENTS[NSE_TABS[0]],
    [instrument],
  );

  const feed = useWorkstationFeed(instrument, tf);
  const {
    data,
    error,
    updatedAt,
    isRefreshing,
    intelligence,
    bars,
    barsFlags,
    barsLoading,
    barsError,
    refresh,
  } = feed;

  const fetchBrokerStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/upstox/status", { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as WorkstationBrokerStatus;
      setBrokerStatus(body);
    } catch {
      /* ignore transient poll error */
    }
  }, []);

  useEffect(() => {
    void fetchBrokerStatus();
    const id = window.setInterval(() => void fetchBrokerStatus(), REFRESH_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [fetchBrokerStatus]);

  useEffect(() => {
    if (data?.ok && !data.isSimulated && data.spotPrice > 0) {
      setLastSuccessAtMs(Date.now());
    }
  }, [data]);

  const unified = useMemo(() => {
    const state = buildUnifiedSignalState(data, brokerStatus, lastSuccessAtMs);
    if (error && state.feedAvailable) {
      return {
        ...state,
        feedAvailable: false,
        feedErrorReason: error,
        verdict: "NO TRADE" as const,
        gradeLabel: "WAIT / NO TRADE",
      };
    }
    if (error && !data) {
      return {
        ...state,
        feedAvailable: false,
        feedErrorReason: error,
      };
    }
    return state;
  }, [data, brokerStatus, lastSuccessAtMs, error]);

  const calc = useOptionCalculator(instrument, data, cfg, unified);

  const stale = useMemo(
    () =>
      Boolean(
        data?.freshnessStatus === "STALE" || (updatedAt != null && Date.now() - updatedAt > 60_000),
      ),
    [data?.freshnessStatus, updatedAt],
  );

  const handleRefreshAll = useCallback(
    (force = false) => {
      setFeedRefreshNonce((n) => n + 1);
      void fetchBrokerStatus();
      return refresh(force);
    },
    [refresh, fetchBrokerStatus],
  );

  const handleToggleFullscreen = useCallback(() => {
    const next = !isFullscreen;
    setIsFullscreen(next);
    if (typeof document !== "undefined") {
      if (next && rootRef.current?.requestFullscreen) {
        void rootRef.current.requestFullscreen().catch(() => {});
      } else if (!next && document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => {});
      }
    }
  }, [isFullscreen]);

  const handleSendAlert = useCallback(async () => {
    if (!isAdmin || unified.verdict === "NO TRADE") return;
    setSendingAlert(true);
    try {
      const symbol = instrument.replace(/\s+/g, "").replace("NIFTY50", "NIFTY");
      const res = await fetch("/api/fno-alert", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ symbol }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        toast.error(json.error || "Could not dispatch Telegram alert.");
      } else {
        toast.success(`Telegram alert sent for ${instrument}.`);
      }
    } catch {
      toast.error("Failed to send alert.");
    } finally {
      setSendingAlert(false);
    }
  }, [isAdmin, unified.verdict, instrument]);

  const handleSelectStrikeToCalc = useCallback(
    (strike: number, type: "CE" | "PE", ltp: number) => {
      calc.handleSelectStrike(strike, type, ltp);
      setActiveTab("calculator");
      toast.success(`Loaded ${strike} ${type} into Risk Calculator`);
    },
    [calc],
  );

  const curSymbol = unified.currency || cfg.currency || "₹";
  const effectiveData = data ?? { ...EMPTY_DATA, instrument, currency: curSymbol };
  const isInitialLoading =
    !data && !error && (isRefreshing || barsLoading) && brokerStatus?.configured !== false;

  const verdictColorClass =
    unified.verdict === "BUY CALL"
      ? "border-success/60 bg-success/15 text-success"
      : unified.verdict === "BUY PUT"
        ? "border-destructive/60 bg-destructive/15 text-destructive"
        : "border-amber-500/60 bg-amber-500/15 text-amber-300";

  const activeSkeletonVariant =
    activeTab === "chart"
      ? "chart"
      : activeTab === "chain"
        ? "chain"
        : activeTab === "greeks"
          ? "greeks"
          : activeTab === "calculator"
            ? "calculator"
            : activeTab === "news"
              ? "news"
              : "signal";

  return (
    <div
      ref={rootRef}
      className={`fno-quick-transition space-y-4 overflow-x-hidden ${
        isFullscreen ? "bg-background p-4 min-h-screen overflow-y-auto" : ""
      }`}
    >
      <GlossaryDrawer open={isGlossaryOpen} onClose={() => setIsGlossaryOpen(false)} />

      {/* Header */}
      <WorkstationHeader
        data={data}
        unified={unified}
        stale={stale}
        updatedAt={updatedAt}
        sendingAlert={sendingAlert}
        canSendAlert={isAdmin && unified.verdict !== "NO TRADE"}
        onSendAlert={() => void handleSendAlert()}
        isFullscreen={isFullscreen}
        onToggleFullscreen={handleToggleFullscreen}
        brokerStatus={brokerStatus}
        onOpenConnectModal={isAdmin ? () => navigate("/desktop/admin") : undefined}
        isAdmin={isAdmin}
        onOpenGlossary={() => setIsGlossaryOpen(true)}
      />

      {/* Indian F&O Instrument Tabs */}
      <InstrumentTabs instrument={instrument} setInstrument={setInstrument} />

      {/* Feed Unavailable State Banner (never shows stale or placeholder numbers) */}
      {!isInitialLoading && !unified.feedAvailable && (
        <section
          role="alert"
          data-testid="feed-unavailable-banner"
          className="nb-card rounded-xl border-2 border-destructive/70 bg-destructive/10 p-4 space-y-2.5 text-[13px]"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-5 w-5 shrink-0 text-destructive mt-0.5" />
              <div className="space-y-1">
                <h2 className="font-mono text-sm font-extrabold uppercase text-destructive">
                  Market Data Feed Unavailable
                </h2>
                <p className="text-[14px] font-semibold text-foreground">
                  {unified.feedErrorReason || "Live feed connection is currently unavailable."}
                </p>
                <p className="font-mono text-xs text-muted-foreground">
                  Last successful update:{" "}
                  <strong className="text-foreground">
                    {unified.lastSuccessfulUpdateIst ?? "No recent update"}
                  </strong>{" "}
                  · Zero placeholder numbers shown.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleRefreshAll(true)}
                className="nb-btn inline-flex items-center gap-1.5 rounded-lg border-2 border-border bg-card px-3 py-1.5 font-mono text-xs font-bold text-foreground hover:border-primary"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin text-primary" : ""}`}
                />
                Retry Feed
              </button>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => navigate("/desktop/admin")}
                  className="nb-btn inline-flex items-center gap-1.5 rounded-lg border-2 border-primary bg-primary px-3 py-1.5 font-mono text-xs font-bold text-primary-foreground"
                >
                  <PlugZap className="h-3.5 w-3.5" />
                  Configure Feed (Admin)
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Top Verdict Bar (always reads from UnifiedFnoSignalState) */}
      {isInitialLoading ? (
        <TerminalSkeleton variant="verdict" />
      ) : (
        <section
          aria-label="Current Signal Verdict"
          data-testid="top-verdict-bar"
          className="nb-card rounded-xl border-2 border-border bg-card p-4 space-y-3 text-[13px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Spot + Verdict + Score */}
            <div className="flex flex-wrap items-center gap-3">
              <div>
                <div className="font-mono text-xs uppercase text-muted-foreground">
                  {unified.instrument} {unified.expiryDate ? `· Exp ${unified.expiryDate}` : ""}
                </div>
                <div className="flex items-baseline gap-2 font-mono">
                  <span className="text-xl font-extrabold text-foreground">
                    {unified.feedAvailable && unified.spotPrice > 0
                      ? `${curSymbol}${unified.spotPrice.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                      : "—"}
                  </span>
                  {unified.feedAvailable && unified.spotPrice > 0 && (
                    <span
                      className={`text-xs font-bold ${
                        unified.change >= 0 ? "text-success" : "text-destructive"
                      }`}
                    >
                      {unified.change >= 0 ? "+" : ""}
                      {unified.change.toFixed(2)} ({unified.change >= 0 ? "+" : ""}
                      {unified.changePct.toFixed(2)}%)
                    </span>
                  )}
                </div>
              </div>

              <span
                data-testid="verdict-badge"
                className={`inline-flex items-center gap-1.5 rounded-lg border-2 px-3 py-1.5 font-mono text-sm font-extrabold uppercase ${verdictColorClass}`}
              >
                {unified.verdict === "NO TRADE" ? (
                  <AlertCircle className="h-4 w-4" />
                ) : unified.verdict === "BUY CALL" ? (
                  <ArrowUp className="h-4 w-4" />
                ) : (
                  <ArrowDown className="h-4 w-4" />
                )}
                {unified.verdict}
              </span>

              <span className="rounded-lg border-2 border-border bg-background px-2.5 py-1 font-mono text-xs font-bold text-foreground">
                Score: {unified.score}/100 ({unified.gradeLabel})
              </span>
            </div>

            {/* Timestamp + Research Disclaimer */}
            <div className="text-left sm:text-right space-y-0.5">
              <div className="font-mono text-xs text-muted-foreground">
                Updated: <strong className="text-foreground">{unified.lastUpdatedIst}</strong>
              </div>
              <div className="text-[13px] font-bold text-foreground">
                Research only. Not a recommendation to trade.
              </div>
            </div>
          </div>

          {/* Top 2 to 3 Reasons */}
          <ul className="grid gap-2 sm:grid-cols-3 text-[13px]">
            {unified.topReasons.slice(0, 3).map((reason, idx) => (
              <li
                key={idx}
                className="rounded-lg border border-border bg-background/70 px-3 py-2 text-foreground/95 leading-snug"
              >
                <span className="font-mono text-xs font-bold text-primary mr-1.5">{idx + 1}.</span>
                {reason}
              </li>
            ))}
          </ul>

          {/* Single-Line AI Regime Status (Replaces 7-module panel on main view) */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 font-mono text-xs">
            <div className="inline-flex items-center gap-2 text-foreground">
              <Cpu className="h-3.5 w-3.5 text-primary shrink-0" />
              <span data-testid="regime-status-line">{unified.regimeStatusLine}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveTab("signal");
                setShowAdvancedSignal(true);
              }}
              className="text-primary font-bold hover:underline"
            >
              Advanced AI Details →
            </button>
          </div>
        </section>
      )}

      {/* 6 Single-View Tabs */}
      <nav
        role="tablist"
        aria-label="F&O Workstation Sections"
        className="w-full overflow-x-auto pb-1"
      >
        <div className="inline-flex min-w-full sm:w-full items-center gap-2 rounded-xl border-2 border-border bg-card p-2">
          {WORKSTATION_TABS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`tab-${id}`}
                onClick={() => setActiveTab(id)}
                className={`nb-btn inline-flex shrink-0 items-center gap-2 rounded-lg border-2 px-3.5 py-2 font-mono text-[13px] font-bold transition ${
                  active
                    ? "border-primary bg-primary text-primary-foreground shadow-[2px_2px_0px_0px_var(--nb-shadow)]"
                    : "border-transparent bg-background/60 text-muted-foreground hover:border-border hover:text-foreground"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setIsGlossaryOpen(true)}
            className="ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-lg border-2 border-border bg-background/60 px-3 py-2 font-mono text-xs font-semibold text-foreground hover:border-primary"
          >
            <BookOpen className="h-3.5 w-3.5 text-primary" />
            <span>Terms Help</span>
          </button>
        </div>
      </nav>

      {/* Active Tab Content — Show Only One Tab At A Time */}
      <div role="tabpanel" className="space-y-4">
        {isInitialLoading ? (
          <TerminalSkeleton variant={activeSkeletonVariant} />
        ) : (
          <>
            {activeTab === "signal" && (
              <div className="space-y-4">
                <SignalBanner
                  data={effectiveData}
                  unified={unified}
                  curSymbol={curSymbol}
                  onLoadStrike={handleSelectStrikeToCalc}
                />

                <SignalHistory
                  data={effectiveData}
                  unified={unified}
                  onOpenBacktest={() => setIsBacktestModalOpen(true)}
                  backtestReady={!!intelligence?.backtestReport}
                />

                {/* Advanced Drawer for Multi-Module Research (kept off main view) */}
                <div className="nb-card rounded-xl border-2 border-border bg-card p-4">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedSignal((v) => !v)}
                    aria-expanded={showAdvancedSignal}
                    className="nb-btn w-full flex items-center justify-between gap-3 rounded-lg border-2 border-border bg-background px-4 py-2.5 font-mono text-xs font-bold uppercase text-foreground hover:border-primary"
                  >
                    <span>
                      Advanced Multi-Factor Research &amp; Model Regime Details (Hidden by default)
                    </span>
                    {showAdvancedSignal ? (
                      <ChevronUp className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )}
                  </button>

                  {showAdvancedSignal && (
                    <div className="mt-4 space-y-4">
                      <InstitutionalIntelligenceHub
                        instrument={instrument}
                        refreshSignal={feedRefreshNonce}
                      />
                      <QuantCandidatesPanel instrument={instrument} />
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === "chart" && (
              <ChartPanel
                data={effectiveData}
                unified={unified}
                cfg={cfg}
                instrument={instrument}
                curSymbol={curSymbol}
                tf={tf}
                setTf={setTf}
                chartType={chartType}
                setChartType={setChartType}
                toggles={toggles}
                setToggles={setToggles}
                setupActive={setupActive}
                setSetupActive={setSetupActive}
                bars={bars}
                barsFlags={barsFlags}
                barsLoading={barsLoading}
                barsError={barsError}
                isRefreshing={isRefreshing}
                onRefresh={() => void handleRefreshAll()}
                updatedAt={updatedAt}
                stale={stale}
                maxLoss={calc.maxLoss}
                tp2Profit={calc.tp2Profit}
              />
            )}

            {activeTab === "chain" && (
              <OptionChainPanel
                data={selectedExpiry ? { ...effectiveData, selectedExpiry } : effectiveData}
                unified={unified}
                cfg={cfg}
                instrument={instrument}
                curSymbol={curSymbol}
                isRefreshing={isRefreshing}
                onRefresh={() => void handleRefreshAll()}
                onSelectStrike={handleSelectStrikeToCalc}
                onSelectExpiry={setSelectedExpiry}
              />
            )}

            {activeTab === "greeks" && (
              <GreeksTabPanel
                instrument={instrument}
                expiry={selectedExpiry || data?.selectedExpiry || undefined}
                highlightedStrike={unified.selectedStrike}
                refreshSignal={feedRefreshNonce}
                isAdmin={isAdmin}
                onSelectTradeStrike={handleSelectStrikeToCalc}
                onOpenConnect={isAdmin ? () => navigate("/desktop/admin") : undefined}
              />
            )}

            {activeTab === "calculator" && (
              <OptionCalculator
                data={effectiveData}
                unified={unified}
                instrument={instrument}
                calc={calc}
              />
            )}

            {activeTab === "news" && (
              <NewsTabPanel
                report={intelligence?.macroReport ?? null}
                newsItems={intelligence?.newsEvents ?? []}
                loading={isRefreshing && !intelligence}
                isRefreshing={isRefreshing}
                onRefresh={() => void handleRefreshAll(true)}
              />
            )}
          </>
        )}
      </div>

      {/* Essential Terms Quick Footer (meets plain-language glossary access) */}
      <div className="nb-card flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-border bg-card px-4 py-2.5 text-xs font-mono text-muted-foreground">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-bold text-foreground">Key Terms:</span>
          <TermTooltip term="ATM" label="ATM" />
          <TermTooltip term="OI" label="OI" />
          <TermTooltip term="PCR" label="PCR" />
          <TermTooltip term="IV" label="IV" />
          <TermTooltip term="DELTA" label="Delta" />
          <TermTooltip term="THETA" label="Theta" />
          <TermTooltip term="VWAP" label="VWAP" />
          <TermTooltip term="SUPERTREND" label="Supertrend" />
          <TermTooltip term="CONFLUENCE" label="Confluence" />
        </div>
        <button
          type="button"
          onClick={() => setIsGlossaryOpen(true)}
          className="text-primary font-bold hover:underline"
        >
          Open Full Glossary
        </button>
      </div>

      <StatusStrip
        data={data}
        unified={unified}
        stale={stale}
        updatedAt={updatedAt}
        refreshSeconds={REFRESH_INTERVAL_MS / 1000}
      />

      <BacktestValidationModal
        report={intelligence?.backtestReport ?? null}
        isOpen={isBacktestModalOpen}
        onClose={() => setIsBacktestModalOpen(false)}
      />

      <footer className="pb-4 pt-1 text-center font-mono text-xs text-muted-foreground">
        InvestIQ F&amp;O LIVE · Research only. Not a recommendation to trade. · All times in IST
        (Asia/Kolkata)
      </footer>
    </div>
  );
}
