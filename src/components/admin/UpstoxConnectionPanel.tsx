import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  BellRing,
  Check,
  Clock,
  ExternalLink,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";

interface UpstoxStatusPayload {
  ok?: boolean;
  provider: "upstox";
  configured: boolean;
  connected: boolean;
  isExpired: boolean;
  authMode: string;
  authStatus: string;
  statusCode: string;
  tokenKind: "ANALYTICS_1Y" | "DAILY_OAUTH" | "UNKNOWN";
  marketDataSubscriptionStatus: string;
  tokenPresent: boolean;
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

export function UpstoxConnectionPanel() {
  const [status, setStatus] = useState<UpstoxStatusPayload | null>(null);
  const [accessToken, setAccessToken] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      let res = await fetch("/api/admin/upstox", {
        credentials: "same-origin",
        headers: { Accept: "application/json", "Cache-Control": "no-store" },
      });
      if (res.status === 401) {
        res = await fetch("/api/upstox/status", {
          headers: { Accept: "application/json", "Cache-Control": "no-store" },
        });
      }
      if (!res.ok) return;
      const data = (await res.json()) as UpstoxStatusPayload;
      setStatus(data);
    } catch {
      /* ignore network errors */
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const uOk = sp.get("upstox");
      const uErr = sp.get("upstox_error");
      if (uOk === "connected") {
        toast.success("Upstox Market Data API connected via OAuth.");
      } else if (uErr) {
        toast.error(uErr);
      }
      if (uOk || uErr) {
        sp.delete("upstox");
        sp.delete("upstox_error");
        const cleanQuery = sp.toString();
        const nextUrl = `${window.location.pathname}${cleanQuery ? `?${cleanQuery}` : ""}${window.location.hash}`;
        window.history.replaceState({}, "", nextUrl);
      }
    }
  }, [loadStatus]);

  const handleConnect = async (action: "save" | "test" | "request_approval") => {
    if (
      action !== "request_approval" &&
      !accessToken.trim() &&
      !(apiKey.trim() && apiSecret.trim()) &&
      !status?.configured
    ) {
      toast.error("Paste an Upstox Analytics/Access Token, or enter your API Key and API Secret.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/upstox", {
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
      const data = (await res.json()) as UpstoxStatusPayload;
      if (res.status === 401 || res.status === 403) {
        toast.error(data.error || "Admin session expired or blocked — refresh and sign in again.");
        return;
      }
      setStatus(data);
      if (!res.ok || !data.ok) {
        toast.error(data.error || data.message || "Upstox verification failed.");
        return;
      }
      toast.success(data.message || "Upstox Market Data API authenticated.");
      if (data.persistedSource === "runtime") {
        toast.warning(
          "Connected in current serverless instance only — persistent storage (Cloud Vault / Database) is not attached.",
        );
      }
      setAccessToken("");
      setApiKey("");
      setApiSecret("");
      window.dispatchEvent(new CustomEvent("investiq-upstox-updated"));
      window.dispatchEvent(new CustomEvent("investiq-market-data-updated"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Network error connecting Upstox");
    } finally {
      setBusy(false);
    }
  };

  const handleOAuthLogin = async () => {
    if (apiKey.trim() && apiSecret.trim()) {
      setBusy(true);
      try {
        const res = await fetch("/api/admin/upstox", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "save",
            apiKey: apiKey.trim(),
            apiSecret: apiSecret.trim(),
          }),
        });
        const data = (await res.json()) as UpstoxStatusPayload;
        if (!res.ok || !data.ok) {
          toast.error(data.error || data.message || "Could not save Upstox API Key before OAuth.");
          return;
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Network error preparing Upstox OAuth");
        return;
      } finally {
        setBusy(false);
      }
    } else if (!status?.maskedApiKey) {
      toast.error("Enter and save your Upstox API Key & API Secret first to start OAuth login.");
      return;
    }
    window.location.href = "/api/upstox/login";
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/upstox", {
        method: "DELETE",
        credentials: "same-origin",
      });
      const data = (await res.json()) as UpstoxStatusPayload;
      if (!res.ok) {
        toast.error(data.error || "Could not disconnect Upstox.");
        return;
      }
      setStatus(data);
      setAccessToken("");
      setApiKey("");
      setApiSecret("");
      window.dispatchEvent(new CustomEvent("investiq-upstox-updated"));
      window.dispatchEvent(new CustomEvent("investiq-market-data-updated"));
      toast.success(data.message || "Upstox Market Data credentials disconnected.");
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
  const needsAction = status?.authStatus === "OAUTH_REQUIRED";
  const tokenModeLabel =
    status?.tokenKind === "ANALYTICS_1Y"
      ? "ANALYTICS 1Y (READ-ONLY)"
      : status?.tokenPresent
        ? "DAILY TOKEN (03:30 IST)"
        : status?.configured
          ? "OAUTH KEY/SECRET LINKED"
          : "NOT CONFIGURED";
  const originHint =
    typeof window !== "undefined" ? window.location.origin : "https://www.investiqq.me";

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
                Upstox Market Data API Connection (Permanent Primary Provider)
              </h4>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase ${
                  isConnected
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                    : needsAction
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                      : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                }`}
              >
                {status ? status.authStatus : "LOADING"}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-[10px] font-medium text-sky-300">
                <Lock className="h-2.5 w-2.5" />
                Market Data Only · Personal Account Excluded
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground max-w-3xl">
              Authenticate strictly on the backend using a{" "}
              <strong>1-Year Read-Only Upstox Analytics Token</strong> (recommended, zero daily
              logins) or your <strong>Upstox API Key + API Secret</strong> (OAuth / Mobile
              approval). Personal profile, holdings, funds, positions, and orders are blocked by
              backend allowlist.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadStatus()}
          className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-[11px] text-muted-foreground hover:text-foreground"
        >
          <RefreshCw className="h-3 w-3" />
          Refresh
        </button>
      </div>

      {/* Live non-secret telemetry */}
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
          {status?.maskedApiKey && (
            <div className="mt-0.5 text-[10px] text-muted-foreground font-mono">
              Key: {status.maskedApiKey}
            </div>
          )}
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-3">
          <div className="text-[10px] uppercase text-muted-foreground">Token Mode</div>
          <div className="mt-1 font-mono font-semibold text-[11px]">{tokenModeLabel}</div>
          {status?.maskedToken && (
            <div className="mt-0.5 text-[10px] text-muted-foreground font-mono">
              Tok: {status.maskedToken}
            </div>
          )}
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-3">
          <div className="text-[10px] uppercase text-muted-foreground">Last Connection</div>
          <div className="mt-1 font-mono text-[11px]">
            {formatStamp(status?.lastSuccessfulConnection)}
          </div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-3">
          <div className="text-[10px] uppercase text-muted-foreground">Last Market Tick</div>
          <div className="mt-1 font-mono text-[11px]">
            {formatStamp(status?.lastSuccessfulMarketDataTimestamp)}
          </div>
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-3">
          <div className="text-[10px] uppercase text-muted-foreground flex items-center gap-1">
            <Clock className="h-3 w-3" /> Token Expiry
          </div>
          <div className={`mt-1 font-mono text-[11px] ${status?.isExpired ? "text-rose-400" : ""}`}>
            {formatStamp(status?.tokenExpiry)}
          </div>
        </div>
      </div>

      {status?.lastError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200 flex items-start gap-2">
          <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div>{status.lastError}</div>
            <div className="text-[11px] text-muted-foreground">
              OAuth Redirect URL:{" "}
              <code className="text-foreground">{originHint}/api/upstox/callback</code> · Notifier
              URL: <code className="text-foreground">{originHint}/api/upstox/notifier</code>
            </div>
          </div>
        </div>
      )}

      {/* Credential entry — strictly backend-only */}
      <div className="grid gap-3 md:grid-cols-3 text-xs">
        <div className="md:col-span-1">
          <label className="block font-medium text-muted-foreground mb-1">
            Upstox Analytics / Access Token {status?.maskedToken ? `(${status.maskedToken})` : ""}
          </label>
          <input
            type="password"
            name="upstox_access_token_entry"
            autoComplete="one-time-code"
            data-lpignore="true"
            data-1p-ignore="true"
            value={accessToken}
            onChange={(e) => setAccessToken(e.target.value)}
            placeholder={
              status?.tokenPresent
                ? "Saved on server — paste new token only to replace"
                : "Paste 1-Year Analytics or Daily Token"
            }
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs focus:border-primary focus:outline-none"
          />
        </div>
        <div>
          <label className="block font-medium text-muted-foreground mb-1">
            Upstox API Key / Client ID {status?.maskedApiKey ? `(${status.maskedApiKey})` : ""}
          </label>
          <input
            type="password"
            name="upstox_api_key_entry"
            autoComplete="one-time-code"
            data-lpignore="true"
            data-1p-ignore="true"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              status?.maskedApiKey
                ? "Saved on server — enter only to replace"
                : "Upstox API Key / Client ID"
            }
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs focus:border-primary focus:outline-none"
          />
        </div>
        <div>
          <label className="block font-medium text-muted-foreground mb-1">
            Upstox API Secret / Client Secret
          </label>
          <input
            type="password"
            name="upstox_api_secret_entry"
            autoComplete="one-time-code"
            data-lpignore="true"
            data-1p-ignore="true"
            value={apiSecret}
            onChange={(e) => setApiSecret(e.target.value)}
            placeholder={
              status?.maskedApiKey
                ? "Saved on server — enter only to replace"
                : "Upstox API Secret / Client Secret"
            }
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs focus:border-primary focus:outline-none"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/40">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleConnect("save")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {busy ? "Verifying..." : "Verify & Connect Upstox"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleConnect("test")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3.5 py-2 text-xs font-semibold text-primary hover:bg-primary/20 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            Test Connection
          </button>
          {(status?.maskedApiKey || (apiKey.trim() && apiSecret.trim())) && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleOAuthLogin()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3.5 py-2 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Login with Upstox OAuth
              </button>
              {status?.maskedApiKey && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConnect("request_approval")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                >
                  <BellRing className="h-3.5 w-3.5" />
                  Request App Approval
                </button>
              )}
            </>
          )}
          {status?.configured && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDisconnect()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive hover:bg-destructive/20 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Disconnect
            </button>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-border/50 bg-background/40 px-3 py-2 text-[11px] text-muted-foreground flex flex-wrap items-center justify-between gap-2">
        <span>
          Upstox Redirect URL:{" "}
          <code className="text-foreground select-all">{originHint}/api/upstox/callback</code> ·
          Notifier URL:{" "}
          <code className="text-foreground select-all">{originHint}/api/upstox/notifier</code>
        </span>
        <span>
          Zero credentials stored in browser localStorage · Storage:{" "}
          <strong className="text-foreground">
            {status?.persistedSource === "cloud_vault"
              ? "Encrypted Cloud Vault"
              : status?.persistedSource === "database"
                ? "Encrypted Database"
                : status?.persistedSource === "encrypted_session_vault"
                  ? "Encrypted Browser Vault (Persistent across F&O / Stocks)"
                  : status?.persistedSource === "env"
                    ? "Server Env"
                    : status?.persistedSource === "local_store"
                      ? "Local Backend Store"
                      : "Server Backend"}
          </strong>
        </span>
      </div>
    </div>
  );
}
