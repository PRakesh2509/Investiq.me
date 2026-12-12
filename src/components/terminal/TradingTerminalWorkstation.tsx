import { Link, useNavigate } from "react-router";
import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useAdmin } from "@/context/AdminContext";
import { adminPost } from "../adminFetch";
import { WORKSTATION_INSTRUMENTS } from "@/lib/terminal-workstation.functions";
import { LiveGeekViewPanel } from "@/components/option-chain/LiveGeekViewPanel";
import GeopoliticalMacroIntelligence from "./GeopoliticalMacroIntelligence";
import BacktestValidationModal from "./BacktestValidationModal";
import { InstitutionalIntelligenceHub } from "./InstitutionalIntelligenceHub";
import { REFRESH_INTERVAL_MS, type TF } from "./workstation/constants";
import type { ChartToggles, ChartType } from "./workstation/types";
import { useWorkstationFeed } from "./workstation/useWorkstationFeed";
import { useOptionCalculator } from "./workstation/useOptionCalculator";
import {
  WorkstationHeader,
  type WorkstationBrokerStatus,
} from "./workstation/WorkstationHeader";
import { InstrumentTabs } from "./workstation/InstrumentTabs";
import { SpotHero } from "./workstation/SpotHero";
import { SignalBanner } from "./workstation/SignalBanner";
import { ChartPanel } from "./workstation/ChartPanel";
import { OptionCalculator } from "./workstation/OptionCalculator";
import { OptionChainPanel } from "./workstation/OptionChainPanel";
import { SignalHistory } from "./workstation/SignalHistory";
import { QuantCandidatesPanel } from "./workstation/QuantCandidatesPanel";
import { GlobalTradingViewBoard } from "./workstation/GlobalTradingViewBoard";
import { StatusStrip } from "./workstation/StatusStrip";

export default function TradingTerminalWorkstation() {
  const navigate = useNavigate();
  const { isAdmin } = useAdmin();
  const [instrument, setInstrument] = useState<string>("NIFTY 50");
  const [tf, setTf] = useState<TF>("1M");
  const [chartType, setChartType] = useState<ChartType>("CANDLES");
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [sendingAlert, setSendingAlert] = useState<boolean>(false);
  const [setupActive, setSetupActive] = useState<boolean>(true);
  const [isBacktestModalOpen, setIsBacktestModalOpen] = useState<boolean>(false);
  const [brokerStatus, setBrokerStatus] = useState<WorkstationBrokerStatus | null>(null);
  const [feedRefreshNonce, setFeedRefreshNonce] = useState<number>(0);

  const loadBrokerStatus = useCallback(async () => {
    try {
      const r = await fetch("/api/upstox/status", { headers: { Accept: "application/json" } });
      if (!r.ok) return;
      const s = (await r.json()) as WorkstationBrokerStatus;
      setBrokerStatus(s);
    } catch {
      /* ignore transient network error */
    }
  }, []);

  useEffect(() => {
    void loadBrokerStatus();
    const timer = setInterval(() => void loadBrokerStatus(), 30_000);
    const onRefreshEvent = () => {
      void loadBrokerStatus();
      setFeedRefreshNonce((n) => n + 1);
    };
    window.addEventListener("focus", onRefreshEvent);
    window.addEventListener("investiq-upstox-updated", onRefreshEvent);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onRefreshEvent);
      window.removeEventListener("investiq-upstox-updated", onRefreshEvent);
    };
  }, [loadBrokerStatus]);

  // Technical indicator overlays
  const [toggles, setToggles] = useState<ChartToggles>({
    ema9: true,
    ema21: true,
    vwap: true,
    supertrend: true,
    volume: true,
  });

  const feed = useWorkstationFeed(instrument, tf);
  const { data, error, updatedAt, isRefreshing, intelligence, bars, refresh } = feed;

  const cfg = WORKSTATION_INSTRUMENTS[instrument] ?? WORKSTATION_INSTRUMENTS["NIFTY 50"];
  const curSymbol = data?.currency ?? cfg.currency;
  const tvSymbol = cfg.tvSymbol ?? "NSE:NIFTY";
  const calc = useOptionCalculator(instrument, data, cfg);

  // The last server payload is kept on a failed refresh; flag it as stale rather than hiding it.
  const stale = !!data && !!error;

  // Escape leaves fullscreen.
  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFullscreen]);

  const handleSendTelegramAlert = async () => {
    if (!data) return;
    setSendingAlert(true);
    try {
      const combined = data.combinedGreeksTrade;
      const res = await adminPost("/api/public/hooks/telegram-bot", {
        action: "trade_signal",
        instrument,
        contract: combined?.contract && combined.contract !== "—" ? combined.contract : calc.selectedContract,
        entry: data.spotEntry,
        spotEntry: data.spotEntry,
        recommendedPremium: combined?.cmp && combined.cmp > 0 ? combined.cmp : data.recommendedPremium,
        tp1: combined?.target1 && combined.target1 > 0 ? combined.target1 : data.tp1,
        tp2: combined?.target2 && combined.target2 > 0 ? combined.target2 : data.tp2,
        sl: combined?.stopLoss && combined.stopLoss > 0 ? combined.stopLoss : data.stopLoss,
        direction: data.direction,
        grade: combined?.grade ?? data.grade,
        combinedScore: combined?.combinedScore ?? data.confidenceScore,
        lotSize: combined?.lotSize ?? data.lotSize,
        delta: combined?.delta ?? undefined,
        thetaPerDay: combined?.thetaPerDay ?? undefined,
        ivPct: combined?.ivPct ?? undefined,
        chartReason: combined?.chartReason ?? data.rationale,
        greeksReason: combined?.greeksReason,
        oiReason: combined?.oiReason,
        actionRules: combined?.actionRules,
        noTradeReason: combined?.noTradeReason,
        waitForTrigger: combined?.waitForTrigger,
        telegramHtmlMessage: combined?.telegramHtmlMessage,
        pcr: data.pcr,
        maxPain: data.maxPain,
      });
      if (res.ok) {
        toast.success(`Alert sent to Telegram for ${calc.selectedContract}!`);
      } else {
        toast.error(`Telegram alert failed: ${res.error ?? "unknown error"}`);
      }
    } finally {
      setSendingAlert(false);
    }
  };

  return (
    <div
      className={`space-y-4 text-foreground ${isFullscreen ? "fixed inset-0 z-50 overflow-y-auto bg-hero p-6" : ""}`}
    >
      <WorkstationHeader
        data={data}
        stale={stale}
        updatedAt={updatedAt}
        sendingAlert={sendingAlert}
        canSendAlert={isAdmin}
        onSendAlert={handleSendTelegramAlert}
        isFullscreen={isFullscreen}
        onToggleFullscreen={() => setIsFullscreen((prev) => !prev)}
        brokerStatus={brokerStatus}
        onOpenConnectModal={() => navigate("/desktop/admin")}
      />

      <InstrumentTabs instrument={instrument} setInstrument={setInstrument} />

      {!cfg.isGlobal &&
        (brokerStatus?.configured === false ||
          data?.tokenStatus?.configured === false ||
          data?.grade === "UPSTOX_NOT_CONNECTED") && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/60 bg-rose-950/40 p-3.5 text-xs text-rose-200 shadow-md backdrop-blur"
        >
          <div className="space-y-0.5">
            <div className="font-bold uppercase tracking-wider text-rose-400">
              🔌 UPSTOX MARKET DATA API NOT CONNECTED
            </div>
            <p className="text-rose-200/90">
              No active Upstox Market Data API credential is configured on the server. Add your
              Upstox API credentials in <strong>Admin Panel → API Keys</strong> (market data only,
              personal account excluded) to stream live F&amp;O feeds, candles, option chain &amp;
              Greeks.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/desktop/admin"
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3 py-1.5 font-mono text-xs font-bold text-white shadow hover:bg-rose-600 transition"
            >
              Connect Upstox in Admin
            </Link>
          </div>
        </div>
      )}

      {!cfg.isGlobal &&
        brokerStatus?.expiringSoon &&
        !brokerStatus?.statusCode?.includes("EXPIRED") &&
        brokerStatus?.statusCode !== "AUTH_REJECTED" && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/60 bg-amber-950/35 p-3.5 text-xs text-amber-200 shadow-md backdrop-blur"
        >
          <div className="flex items-center gap-2.5">
            <span className="font-bold uppercase tracking-wider text-amber-400">
              ⏳ UPSTOX TOKEN EXPIRING SOON:
            </span>
            <span>
              Your Upstox Access Token expires in{" "}
              <strong>{brokerStatus.minutesRemaining ?? "under 30"} min</strong> (
              {brokerStatus.validUntil ?? "03:30 AM IST"}). Renew it now in Admin Panel to avoid feed interruption.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/desktop/admin"
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 font-mono text-xs font-bold text-slate-950 shadow hover:bg-amber-400 transition"
            >
              Renew in Admin Panel
            </Link>
          </div>
        </div>
      )}

      {!cfg.isGlobal &&
        (data?.tokenStatus?.isExpired ||
          brokerStatus?.statusCode === "TOKEN_EXPIRED" ||
          brokerStatus?.statusCode === "AUTH_REJECTED") && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/60 bg-rose-950/40 p-3.5 text-xs text-rose-300 shadow-md backdrop-blur"
        >
          <div className="flex items-center gap-2.5">
            <span className="font-bold uppercase tracking-wider text-rose-400">
              {brokerStatus?.statusCode === "AUTH_REJECTED"
                ? "🚨 UPSTOX AUTHENTICATION REJECTED:"
                : "🚨 UPSTOX ACCESS TOKEN EXPIRED:"}
            </span>
            <span>
              {(brokerStatus?.lastError ?? brokerStatus?.authError ?? data?.tokenStatus?.authError)
                ? `${brokerStatus?.lastError ?? brokerStatus?.authError ?? data?.tokenStatus?.authError} · `
                : ""}
              {(data?.tokenStatus?.validUntil ?? brokerStatus?.validUntil)
                ? `(${data?.tokenStatus?.validUntil ?? brokerStatus?.validUntil}) `
                : ""}
              Update credentials in Admin Panel to resume live F&amp;O feeds.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/desktop/admin"
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3 py-1.5 font-mono text-xs font-bold text-white shadow hover:bg-rose-600 transition"
            >
              Open Admin API Keys
            </Link>
          </div>
        </div>
      )}

      {!cfg.isGlobal &&
        (!data || data.grade === "UPSTOX_UNAVAILABLE" || data.spotPrice <= 0) &&
        (data?.tokenStatus?.statusCode === "APPROVAL_REQUIRED" ||
          data?.tokenStatus?.statusCode === "SUBSCRIPTION_INACTIVE" ||
          brokerStatus?.statusCode === "APPROVAL_REQUIRED" ||
          brokerStatus?.statusCode === "SUBSCRIPTION_INACTIVE") && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/60 bg-amber-950/30 p-3.5 text-xs text-amber-200 shadow-md backdrop-blur"
        >
          <div className="space-y-0.5">
            <span className="font-bold uppercase tracking-wider text-amber-400">
              ℹ️ UPSTOX APPROVAL OR TOKEN REQUIRED:
            </span>{" "}
            <span>
              {data?.tokenStatus?.authError ??
                brokerStatus?.authError ??
                "Upstox daily OAuth approval (03:30 AM IST reset) or valid read-only Analytics Token is required — or switch to"}{" "}
              <strong>GLOBAL (S&amp;P 500, NASDAQ 100, DOW JONES)</strong> for live TradingView
              data.
            </span>
          </div>
          <Link
            to="/desktop/admin"
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 font-mono text-xs font-bold text-amber-950 hover:bg-amber-400 transition"
          >
            Check Upstox Status
          </Link>
        </div>
      )}

      {!cfg.isGlobal &&
        data?.grade === "UPSTOX_UNAVAILABLE" &&
        data?.tokenStatus?.statusCode === "CONNECTED" && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/50 bg-amber-950/30 p-3.5 text-xs text-amber-300 shadow-md backdrop-blur"
        >
          <div className="flex items-center gap-2">
            <span className="font-bold uppercase tracking-wider text-amber-400">
              ⚠️ UPSTOX FEED STATUS:
            </span>
            <span>
              {data.rationale} · Last check: <strong>{data.timestampIst}</strong>
            </span>
          </div>
          <button
            onClick={() => refresh(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/20 px-3 py-1 font-mono text-xs font-bold text-amber-200 hover:bg-amber-500/30 transition"
          >
            Retry Upstox Feed
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
        >
          <span>
            {data
              ? `Showing the last server quote (stale): ${error}`
              : `Could not load ${instrument}: ${error}`}
          </span>
          <button
            onClick={() => refresh()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/40 px-2.5 py-1 font-semibold hover:bg-destructive/20"
          >
            <RefreshCw className={`h-3 w-3 ${isRefreshing ? "animate-spin" : ""}`} />
            Retry
          </button>
        </div>
      )}

      {!data ? (
        <div className="rounded-2xl border border-border bg-surface/60 p-12 text-center text-sm text-muted-foreground">
          {error
            ? "No live data to display."
            : `Loading live ${instrument} quote and option chain…`}
        </div>
      ) : (
        <>
          <SpotHero
            data={data}
            instrument={instrument}
            cfg={cfg}
            curSymbol={curSymbol}
            stale={stale}
          />

          <SignalBanner data={data} curSymbol={curSymbol} />

          {/* 2-Column Workstation Grid */}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <div className="space-y-3 xl:col-span-7">
              <ChartPanel
                data={data}
                cfg={cfg}
                curSymbol={curSymbol}
                tvSymbol={tvSymbol}
                tf={tf}
                setTf={setTf}
                chartType={chartType}
                setChartType={setChartType}
                toggles={toggles}
                setToggles={setToggles}
                setupActive={setupActive}
                setSetupActive={setSetupActive}
                bars={bars}
                barsFlags={feed.barsFlags}
                barsLoading={feed.barsLoading}
                barsError={feed.barsError}
                isRefreshing={isRefreshing}
                onRefresh={() => refresh()}
                updatedAt={updatedAt}
                stale={stale}
                maxLoss={calc.maxLoss}
                tp2Profit={calc.tp2Profit}
              />
            </div>
            <div className="space-y-3 xl:col-span-5">
              <OptionCalculator data={data} instrument={instrument} calc={calc} />
            </div>
          </div>

          {cfg.isGlobal ? (
            <GlobalTradingViewBoard
              activeInstrument={instrument}
              onSelectInstrument={setInstrument}
            />
          ) : (
            <>
              <OptionChainPanel
                data={data}
                cfg={cfg}
                instrument={instrument}
                curSymbol={curSymbol}
                isRefreshing={isRefreshing}
                onRefresh={() => refresh()}
                onSelectStrike={calc.handleSelectStrike}
              />

              <SignalHistory
                data={data}
                onOpenBacktest={() => setIsBacktestModalOpen(true)}
                backtestReady={!!intelligence?.backtestReport}
              />
            </>
          )}
        </>
      )}

      {!cfg.isGlobal && (
        <>
          <LiveGeekViewPanel
            underlyingLabel={instrument}
            expiry={data?.selectedExpiry || undefined}
            optionFilter="ALL"
            strikeWindow={10}
            highlightedStrike={data?.combinedGreeksTrade?.selectedStrike ?? null}
            onSelectTradeStrike={(strike, type, ltp) => calc.handleSelectStrike(strike, type, ltp)}
            onOpenConnect={() => navigate("/desktop/admin")}
            refreshSignal={feedRefreshNonce}
          />

          <QuantCandidatesPanel instrument={instrument} />
        </>
      )}

      {/* Institutional Quantitative Intelligence Engine (Modules 1-12) */}
      {!cfg.isGlobal && (
        <InstitutionalIntelligenceHub instrument={instrument} refreshSignal={feedRefreshNonce} />
      )}

      {/* Geopolitical & Macroeconomic Intelligence */}
      <GeopoliticalMacroIntelligence
        report={intelligence?.macroReport ?? null}
        newsItems={intelligence?.newsEvents ?? []}
        onRefresh={() => refresh(true)}
      />

      {/* Comparative Backtest & Alpha Benchmark Modal */}
      <BacktestValidationModal
        report={intelligence?.backtestReport ?? null}
        isOpen={isBacktestModalOpen}
        onClose={() => setIsBacktestModalOpen(false)}
      />

      <StatusStrip
        data={data}
        stale={stale}
        updatedAt={updatedAt}
        refreshSeconds={REFRESH_INTERVAL_MS / 1000}
      />

      <footer className="border-t border-border pt-4 pb-8 text-center text-[10px] font-mono uppercase tracking-widest text-muted-foreground">
        INSTITUTIONAL TRADING ENGINE LOGIC. EDUCATIONAL &amp; RESEARCH SIGNALS. TRADE RESPONSIBLY.
      </footer>
    </div>
  );
}
