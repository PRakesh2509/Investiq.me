import { useCallback, useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { useAdmin } from "@/context/AdminContext";
import { ApiKeyCard } from "./ApiKeyCard";
import { UpstoxConnectionPanel } from "./UpstoxConnectionPanel";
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

  const refreshUpstoxCount = useCallback(() => {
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
  }, []);

  useEffect(() => {
    refreshUpstoxCount();
    const onUpdate = () => refreshUpstoxCount();
    window.addEventListener("investiq-upstox-updated", onUpdate);
    window.addEventListener("investiq-market-data-updated", onUpdate);
    return () => {
      window.removeEventListener("investiq-upstox-updated", onUpdate);
      window.removeEventListener("investiq-market-data-updated", onUpdate);
    };
  }, [refreshUpstoxCount]);

  const activeCount =
    [keyStatus.nse, keyStatus.global].filter((k) => k.configured).length +
    (serverUpstoxConnected ? 1 : 0);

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
          </div>
          <p className="mt-1 text-xs text-muted-foreground max-w-2xl leading-relaxed">
            Manage your permanent primary <strong>Upstox Market Data API</strong> connection
            alongside dedicated REST API keys. Use <strong>Upstox Connection</strong> (market-data
            only, personal account excluded) for live NSE/BSE quotes, historical candles &amp;
            option chains, the <strong>1st Key</strong> for NSE F&amp;O research signals, and the{" "}
            <strong>2nd Key</strong> for Global index feeds.
          </p>
          <SystemConnectionIndicators className="mt-3" />
          {keyStatus.storageConfigured === false && (
            <p className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
              Note: Server-side key rotation requires{" "}
              <code className="font-mono text-amber-100">BLOB_READ_WRITE_TOKEN</code> or{" "}
              <code className="font-mono text-amber-100">SUPABASE_SERVICE_ROLE_KEY</code> in
              deployment env vars (or pre-configure{" "}
              <code className="font-mono text-amber-100">NSE_FNO_API_KEY</code> /{" "}
              <code className="font-mono text-amber-100">GLOBAL_API_KEY</code>).
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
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
        </div>
      </div>

      {/* SECTION 1: Permanent Primary Upstox Market Data API Connection */}
      <UpstoxConnectionPanel />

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
