import { useCallback, useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { useAdmin } from "@/context/AdminContext";
import { ApiKeyCard } from "./ApiKeyCard";
import { UpstoxConnectionPanel } from "./UpstoxConnectionPanel";
import { GrowwConnectionPanel } from "./GrowwConnectionPanel";
import { MarketDataProviderCard } from "./MarketDataProviderCard";
import { SystemConnectionIndicators } from "@/components/SystemConnectionIndicators";
import { HighProfitTradesPanel } from "./HighProfitTradesPanel";
import { ResponseConsole } from "./ResponseConsole";
import { TradeExecutionGuide } from "./TradeExecutionGuide";
import { useApiKeyTester } from "./useApiKeyTester";
import { useKeyActions } from "./useKeyActions";

export function ApiKeysSection() {
  const { keyStatus } = useAdmin();
  const { fresh, busy, rotate, revoke, dismiss } = useKeyActions();
  const { testingEndpoint, testResult, setTestResult, runLiveTest } = useApiKeyTester();
  const [serverUpstoxConnected, setServerUpstoxConnected] = useState(false);
  const [serverUpstoxConfigured, setServerUpstoxConfigured] = useState(false);
  const [serverGrowwConnected, setServerGrowwConnected] = useState(false);
  const [serverGrowwConfigured, setServerGrowwConfigured] = useState(false);

  const refreshBrokerCounts = useCallback(() => {
    void fetch("/api/upstox/status", {
      credentials: "same-origin",
      headers: { "Cache-Control": "no-store" },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { connected?: boolean; configured?: boolean; isExpired?: boolean } | null) => {
        if (d) {
          setServerUpstoxConnected(Boolean(d.connected && !d.isExpired));
          setServerUpstoxConfigured(Boolean(d.configured));
        }
      })
      .catch(() => {});

    void fetch("/api/groww/status", {
      credentials: "same-origin",
      headers: { "Cache-Control": "no-store" },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { connected?: boolean; configured?: boolean; isExpired?: boolean } | null) => {
        if (d) {
          setServerGrowwConnected(Boolean(d.connected && !d.isExpired));
          setServerGrowwConfigured(Boolean(d.configured));
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshBrokerCounts();
    const onUpdate = () => refreshBrokerCounts();
    window.addEventListener("investiq-upstox-updated", onUpdate);
    window.addEventListener("investiq-groww-updated", onUpdate);
    window.addEventListener("investiq-market-data-updated", onUpdate);
    return () => {
      window.removeEventListener("investiq-upstox-updated", onUpdate);
      window.removeEventListener("investiq-groww-updated", onUpdate);
      window.removeEventListener("investiq-market-data-updated", onUpdate);
    };
  }, [refreshBrokerCounts]);

  const activeCount =
    [keyStatus.nse, keyStatus.global, keyStatus.premarket].filter((k) => k.configured).length +
    (serverUpstoxConnected ? 1 : 0) +
    (serverGrowwConnected ? 1 : 0);

  return (
    <div className="space-y-6">
      {/* Top Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-surface/60 p-6 backdrop-blur">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="font-display text-lg font-semibold">API Key Management</h3>
            <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-400">
              {activeCount} Active Credential{activeCount === 1 ? "" : "s"}
              {serverUpstoxConfigured && !serverUpstoxConnected ? " · Upstox Key Linked" : ""}
            </span>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                serverUpstoxConnected
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                  : serverUpstoxConfigured
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                    : "border-rose-500/40 bg-rose-500/10 text-rose-400"
              }`}
            >
              Upstox Token:{" "}
              {serverUpstoxConnected
                ? "Active"
                : serverUpstoxConfigured
                  ? "Linked / Verify"
                  : "Not Set"}
            </span>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                serverGrowwConnected
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                  : serverGrowwConfigured
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                    : "border-rose-500/40 bg-rose-500/10 text-rose-400"
              }`}
            >
              Groww ETF Token:{" "}
              {serverGrowwConnected
                ? "Active"
                : serverGrowwConfigured
                  ? "Linked / Verify"
                  : "Not Set"}
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground max-w-2xl leading-relaxed">
            Run both broker feeds concurrently every day: <strong>Upstox Market Data API</strong>{" "}
            powers Stocks, F&amp;O LIVE &amp; Greeks View, while{" "}
            <strong>Groww ETF Market Data API</strong> powers all ETF quotes, live intraday graphs,
            historical data &amp; live Order Block depth. Manage your isolated{" "}
            <strong>NSE F&amp;O</strong>, <strong>Global</strong>, and <strong>Pre-Market</strong>{" "}
            REST keys below.
          </p>
          <SystemConnectionIndicators className="mt-3" />
          {keyStatus.storageConfigured === false && (
            <p className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
              Note: Server-side key rotation requires{" "}
              <code className="font-mono text-amber-100">BLOB_READ_WRITE_TOKEN</code> or{" "}
              <code className="font-mono text-amber-100">SUPABASE_SERVICE_ROLE_KEY</code> in
              deployment env vars (or pre-configure{" "}
              <code className="font-mono text-amber-100">NSE_FNO_API_KEY</code> /{" "}
              <code className="font-mono text-amber-100">GLOBAL_API_KEY</code> /{" "}
              <code className="font-mono text-amber-100">PREMARKET_API_KEY</code>).
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => rotate("nse")}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-xl border border-primary/30 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/20 transition disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Rotate NSE Key
          </button>
          <button
            onClick={() => rotate("global")}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-xl border border-primary/30 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/20 transition disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Rotate Global Key
          </button>
          <button
            onClick={() => rotate("premarket")}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-xl border border-primary/30 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/20 transition disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Rotate Pre-Market Key
          </button>
        </div>
      </div>

      {/* SECTION 1: Permanent Primary Upstox Market Data API Connection (Stocks & F&O) */}
      <UpstoxConnectionPanel />

      {/* SECTION 1A: Concurrent Groww ETF Market Data API Connection (ETFs: Quotes, Live Graph & Order Block) */}
      <GrowwConnectionPanel />

      {/* SECTION 1B: Routing & Optional External Market Data Relay */}
      <MarketDataProviderCard />

      {/* SECTION 2: 1st Dedicated Key - NSE F&O */}
      <ApiKeyCard
        scope="nse"
        title="NSE F&O Signals & Trading Engine Key"
        description={
          <>
            Dedicated REST authorization key for Indian market F&amp;O indices:{" "}
            <strong className="text-foreground">
              NIFTY 50 • BANK NIFTY • FIN NIFTY • SENSEX • MIDCAP NIFTY
            </strong>
            . Streams live entry/exit signals, confluence scores, target/stop-loss levels, and full
            option strike chain Greeks.
          </>
        }
        scopes="read:signals, read:option_chain, write:paper_orders"
        curlPath="/api/v1/fno/signals?instrument=NIFTY%2050"
        info={keyStatus.nse}
        freshKey={fresh.nse}
        busy={busy === "nse"}
        testing={testingEndpoint === "NSE_FNO"}
        onTest={() => runLiveTest("NSE_FNO")}
        onRotate={() => rotate("nse")}
        onRevoke={() => revoke("nse")}
        onDismissFresh={() => dismiss("nse")}
      />

      {/* SECTION 2: 2nd Dedicated Key - GLOBAL */}
      <ApiKeyCard
        scope="global"
        title="Global Indices & Cross-Market API Key"
        description={
          <>
            Dedicated REST authorization key for Global World Indices:{" "}
            <strong className="text-foreground">S&amp;P 500 • NASDAQ 100 • DOW JONES</strong>.
            Streams international trend signals, regime indicators, breakout confirmation, and
            global correlations.
          </>
        }
        scopes="read:global_signals, write:paper_orders"
        curlPath="/api/v1/global/signals?instrument=S%26P%20500"
        info={keyStatus.global}
        freshKey={fresh.global}
        busy={busy === "global"}
        testing={testingEndpoint === "GLOBAL"}
        onTest={() => runLiveTest("GLOBAL")}
        onRotate={() => rotate("global")}
        onRevoke={() => revoke("global")}
        onDismissFresh={() => dismiss("global")}
      />

      {/* SECTION 2C: 3rd Dedicated Key - PRE-MARKET (Strictly Isolated) */}
      <ApiKeyCard
        scope="premarket"
        title="Pre-Market Analysis &amp; Opening Brief Key"
        description={
          <>
            Isolated REST authorization key strictly for the{" "}
            <strong className="text-foreground">
              09:00–09:15 AM IST 5-Index Pre-Market Directional Brief
            </strong>{" "}
            (NIFTY 50, BANK NIFTY, SENSEX, FINNIFTY, MIDCPNIFTY). Rejected by F&amp;O and Global
            endpoints and vice versa.
          </>
        }
        scopes="read:premarket_brief"
        curlPath="/api/v1/premarket/brief"
        info={keyStatus.premarket}
        freshKey={fresh.premarket}
        busy={busy === "premarket"}
        testing={testingEndpoint === "PREMARKET_BRIEF"}
        onTest={() => runLiveTest("PREMARKET_BRIEF")}
        onRotate={() => rotate("premarket")}
        onRevoke={() => revoke("premarket")}
        onDismissFresh={() => dismiss("premarket")}
      />

      <HighProfitTradesPanel testingEndpoint={testingEndpoint} onRun={runLiveTest} />

      {/* SECTION 3: External Paper Trading Webpage Trade Execution */}
      <TradeExecutionGuide testingEndpoint={testingEndpoint} onRun={runLiveTest} />

      {/* SECTION 4: Live Interactive Response Console */}
      <ResponseConsole
        testResult={testResult}
        onClear={() => setTestResult(null)}
        onRun={runLiveTest}
      />
    </div>
  );
}
