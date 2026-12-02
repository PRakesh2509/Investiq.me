import { useEffect, useState } from "react";
import { RotateCcw } from "lucide-react";
import { useAdmin } from "@/context/AdminContext";
import { ApiKeyCard } from "./ApiKeyCard";
import { DhanApiKeyCard } from "./DhanApiKeyCard";
import { HighProfitTradesPanel } from "./HighProfitTradesPanel";
import { ResponseConsole } from "./ResponseConsole";
import { TradeExecutionGuide } from "./TradeExecutionGuide";
import { useApiKeyTester } from "./useApiKeyTester";
import { useKeyActions } from "./useKeyActions";

export function ApiKeysSection() {
  const { keyStatus, settings } = useAdmin();
  const { fresh, busy, rotate, revoke, dismiss } = useKeyActions();
  const { testingEndpoint, testResult, setTestResult, runLiveTest } = useApiKeyTester();
  const [serverDhanConnected, setServerDhanConnected] = useState(false);

  useEffect(() => {
    void fetch("/api/dhan/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { connected?: boolean; configured?: boolean } | null) => {
        if (d) setServerDhanConnected(Boolean(d.connected || d.configured));
      })
      .catch(() => {});
  }, [settings.dhanAccessToken]);

  const activeCount =
    [keyStatus.nse, keyStatus.global].filter((k) => k.configured).length +
    (settings.dhanAccessToken || serverDhanConnected ? 1 : 0);

  return (
    <div className="space-y-6">
      {/* Top Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-surface/60 p-6 backdrop-blur">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="font-display text-lg font-semibold">API Key Management</h3>
            <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-400">
              {activeCount} Active Credential{activeCount === 1 ? "" : "s"}
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground max-w-2xl leading-relaxed">
            Manage your DhanHQ live broker access token alongside dedicated REST API keys. Use the{" "}
            <strong>DhanHQ Token</strong> for ultra-low latency live NSE feeds and order routing,
            the <strong>1st Key</strong> to stream NSE F&amp;O signals &amp; option chains, and the{" "}
            <strong>2nd Key</strong> for Global index feeds.
          </p>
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

      {/* SECTION 1: DhanHQ Broker Access Token Card */}
      <DhanApiKeyCard />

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
