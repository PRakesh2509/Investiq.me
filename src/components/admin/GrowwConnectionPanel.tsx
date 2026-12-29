import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  Check,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";

interface GrowwStatusPayload {
  ok?: boolean;
  provider: "groww";
  configured: boolean;
  connected: boolean;
  isExpired: boolean;
  authMode: string;
  authStatus: string;
  statusCode: string;
  marketDataSubscriptionStatus: string;
  tokenPresent: boolean;
  tokenRoles?: string[];
  isAuthTotpApiKey?: boolean;
  maskedApiKey: string | null;
  maskedToken: string | null;
  lastSuccessfulConnection: string | null;
  lastSuccessfulMarketDataTimestamp: string | null;
  tokenExpiry: string | null;
  minutesRemaining: number;
  expiringSoon: boolean;
  lastError: string | null;
  persistedSource?:
    | "database"
    | "cloud_vault"
    | "encrypted_session_vault"
    | "local_store"
    | "env"
    | "runtime"
    | "none";
  personalDataAccess: "BLOCKED_BY_ALLOWLIST";
  message?: string;
  error?: string;
}

const SOURCE_LABELS: Record<string, string> = {
  database: "Server DB",
  cloud_vault: "Cloud Vault",
  encrypted_session_vault: "Session Vault",
  local_store: "Local Store",
  env: "Env Fallback",
  runtime: "Runtime Memory",
};

export function GrowwConnectionPanel() {
  const [status, setStatus] = useState<GrowwStatusPayload | null>(null);
  const [accessToken, setAccessToken] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [showKeyPair, setShowKeyPair] = useState(false);
  const [revealSecrets, setRevealSecrets] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      let res = await fetch("/api/admin/groww", {
        credentials: "same-origin",
        headers: { Accept: "application/json", "Cache-Control": "no-store" },
      });
      if (res.status === 401) {
        res = await fetch("/api/groww/status", {
          headers: { Accept: "application/json", "Cache-Control": "no-store" },
        });
      }
      if (!res.ok) return;
      const data = (await res.json()) as GrowwStatusPayload;
      setStatus(data);
    } catch {
      /* ignore network errors */
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleConnect = async (action: "save" | "test") => {
    if (
      action === "save" &&
      !accessToken.trim() &&
      !(apiKey.trim() && apiSecret.trim()) &&
      !status?.configured
    ) {
      toast.error("Paste your Groww Access Token (or open API Key + Secret).");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/groww", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          accessToken: accessToken.trim() || undefined,
          apiKey: apiKey.trim() || undefined,
          apiSecret: apiSecret.trim() || undefined,
        }),
      });
      const data = (await res.json()) as GrowwStatusPayload;
      setStatus(data);
      if (action === "save") {
        setAccessToken("");
        setApiKey("");
        setApiSecret("");
      }
      window.dispatchEvent(new CustomEvent("investiq-groww-updated"));
      window.dispatchEvent(new CustomEvent("investiq-market-data-updated"));
      if (!res.ok || !data.ok) {
        toast.error(data.error || data.message || "Groww verification failed.");
        return;
      }
      toast.success(data.message || "Groww ETF API Access Token connected.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Network error connecting Groww");
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/groww", {
        method: "DELETE",
        credentials: "same-origin",
      });
      const data = (await res.json()) as GrowwStatusPayload;
      setStatus(data);
      setAccessToken("");
      setApiKey("");
      setApiSecret("");
      window.dispatchEvent(new CustomEvent("investiq-groww-updated"));
      window.dispatchEvent(new CustomEvent("investiq-market-data-updated"));
      toast.success(data.message || "Groww ETF credentials disconnected.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Disconnect failed");
    } finally {
      setBusy(false);
    }
  };

  const formatStamp = (iso: string | null | undefined) => {
    if (!iso) return "—";
    try {
      return (
        new Date(iso).toLocaleString("en-IN", {
          timeZone: "Asia/Kolkata",
          dateStyle: "short",
          timeStyle: "short",
        }) + " IST"
      );
    } catch {
      return iso;
    }
  };

  const isConnected = Boolean(status?.connected && !status?.isExpired);
  const needsSubOrApproval =
    status?.authStatus === "APPROVAL_REQUIRED" || status?.authStatus === "SUBSCRIPTION_REQUIRED";

  return (
    <div className="rounded-2xl border border-border bg-surface/60 p-6 backdrop-blur space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 shrink-0">
            <KeyRound className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="font-display text-base font-semibold">
                Groww ETF Market Data API Connection (Concurrent with Upstox)
              </h4>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase ${
                  isConnected
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                    : needsSubOrApproval
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                      : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                }`}
              >
                {status ? status.authStatus : "LOADING"}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-[10px] font-medium text-sky-300">
                <Lock className="h-2.5 w-2.5" />
                ETFs Only · Personal Account Excluded
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground max-w-3xl leading-relaxed">
              Powers all <strong>NSE &amp; BSE ETFs</strong>: live ETF prices, live intraday
              candlestick graphs, chunked historical daily OHLCV, and the{" "}
              <strong>Live Order Block / Top-5 Bid-Ask Market Depth</strong>. Paste your daily{" "}
              <strong>Groww Access Token</strong> below (valid daily until{" "}
              <strong>06:00 AM IST</strong>) — works simultaneously alongside your Upstox Stocks
              &amp; F&amp;O connection.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadStatus()}
          className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
        >
          <RefreshCw className="h-3 w-3" />
          Refresh
        </button>
      </div>

      {/* Telemetry Row */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
        <div className="rounded-xl border border-border/60 bg-background/50 p-3">
          <div className="text-[10px] uppercase text-muted-foreground">Auth Status</div>
          <div
            className={`mt-1 font-mono font-semibold ${
              isConnected ? "text-emerald-400" : "text-amber-300"
            }`}
          >
            {status?.authStatus ?? "DISCONNECTED"}
          </div>
          {status?.maskedToken && (
            <div className="mt-0.5 text-[10px] text-muted-foreground font-mono">
              Tok: {status.maskedToken}
            </div>
          )}
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-3">
          <div className="text-[10px] uppercase text-muted-foreground">ETF Market Feed</div>
          <div className="mt-1 font-mono font-semibold">
            {status?.marketDataSubscriptionStatus ?? "UNKNOWN"}
          </div>
          {status?.persistedSource && status.persistedSource !== "none" && (
            <div className="mt-0.5 text-[10px] text-muted-foreground font-mono">
              Store: {SOURCE_LABELS[status.persistedSource] ?? status.persistedSource}
            </div>
          )}
          {Array.isArray(status?.tokenRoles) && status.tokenRoles.length > 0 && (
            <div className="mt-0.5 text-[10px] text-amber-300/90 font-mono truncate">
              Roles: {status.tokenRoles.join(", ")}
            </div>
          )}
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-3">
          <div className="text-[10px] uppercase text-muted-foreground">Last Verified</div>
          <div className="mt-1 font-mono text-[11px]">
            {formatStamp(status?.lastSuccessfulConnection)}
          </div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-3">
          <div className="text-[10px] uppercase text-muted-foreground">Last ETF Quote</div>
          <div className="mt-1 font-mono text-[11px]">
            {formatStamp(status?.lastSuccessfulMarketDataTimestamp)}
          </div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-3">
          <div className="text-[10px] uppercase text-muted-foreground flex items-center gap-1">
            <Clock className="h-3 w-3" /> Token Expiry (06:00 IST)
          </div>
          <div className={`mt-1 font-mono text-[11px] ${status?.isExpired ? "text-rose-400" : ""}`}>
            {formatStamp(status?.tokenExpiry)}
          </div>
        </div>
      </div>

      {status?.lastError && !isConnected && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200 flex items-start gap-2">
          <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div>{status.lastError}</div>
            {status.authStatus === "SUBSCRIPTION_REQUIRED" && (
              <div className="text-[11px] text-amber-200/90">
                Groww Free Tier (₹0/mo) supports orders &amp; instruments only and returns{" "}
                <strong>HTTP 403</strong> for Live Quotes, Market Depth, and Historical Candles.
                Active Market Data API access requires a paid Trading API subscription in{" "}
                <strong>Groww Web -&gt; Profile -&gt; Trading APIs</strong>.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Primary Access Token input (text input with CSS masking so browsers never autofill dots) */}
      <div className="space-y-3 text-xs">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <label className="font-medium text-muted-foreground">
              Groww Access Token {status?.maskedToken ? `(Saved: ${status.maskedToken})` : ""}
              {status?.maskedApiKey && !status?.maskedToken
                ? ` (API Key: ${status.maskedApiKey})`
                : ""}
            </label>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setRevealSecrets((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
              >
                {revealSecrets ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                {revealSecrets ? "Mask input" : "Show input"}
              </button>
              <button
                type="button"
                onClick={() => setShowKeyPair((v) => !v)}
                className="text-[11px] text-primary hover:underline cursor-pointer"
              >
                {showKeyPair ? "Hide API Key + Secret" : "Or use API Key + Secret"}
              </button>
            </div>
          </div>
          <input
            type="text"
            name="groww_etf_token_field"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-lpignore="true"
            data-1p-ignore="true"
            data-bwignore="true"
            data-form-type="other"
            value={accessToken}
            onChange={(e) => setAccessToken(e.target.value)}
            style={revealSecrets ? undefined : ({ WebkitTextSecurity: "disc" } as CSSProperties)}
            placeholder="Paste daily Groww Access Token (eyJ...) — never paste your API Key here"
            className="w-full rounded-xl border border-border bg-background px-3 py-2.5 text-xs font-mono focus:border-primary focus:outline-none"
          />
        </div>

        {showKeyPair && (
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className="block font-medium text-muted-foreground mb-1">
                Groww API Key {status?.maskedApiKey ? `(Saved: ${status.maskedApiKey})` : ""}
              </label>
              <input
                type="text"
                name="groww_etf_apikey_field"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                style={
                  revealSecrets ? undefined : ({ WebkitTextSecurity: "disc" } as CSSProperties)
                }
                placeholder="Paste Groww API Key"
                className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs font-mono focus:border-primary focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-medium text-muted-foreground mb-1">
                Groww API Secret
              </label>
              <input
                type="text"
                name="groww_etf_apisecret_field"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-lpignore="true"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                value={apiSecret}
                onChange={(e) => setApiSecret(e.target.value)}
                style={
                  revealSecrets ? undefined : ({ WebkitTextSecurity: "disc" } as CSSProperties)
                }
                placeholder="Paste Groww API Secret"
                className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs font-mono focus:border-primary focus:outline-none"
              />
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/40">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleConnect("save")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {busy ? "Verifying..." : "Verify & Connect Groww ETFs"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleConnect("test")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/20 disabled:opacity-50 cursor-pointer"
          >
            <Check className="h-3.5 w-3.5" />
            Test Connection
          </button>
          {status?.configured && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDisconnect()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive hover:bg-destructive/20 disabled:opacity-50 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Disconnect
            </button>
          )}
        </div>
        <span className="text-[11px] text-muted-foreground">
          Active concurrently with Upstox · Stored encrypted server-side &amp; cookie vault
        </span>
      </div>
    </div>
  );
}
