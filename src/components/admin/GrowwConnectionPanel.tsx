import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  Check,
  Clock,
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
  maskedApiKey: string | null;
  maskedToken: string | null;
  lastSuccessfulConnection: string | null;
  lastSuccessfulMarketDataTimestamp: string | null;
  tokenExpiry: string | null;
  minutesRemaining: number;
  expiringSoon: boolean;
  lastError: string | null;
  personalDataAccess: "BLOCKED_BY_ALLOWLIST";
  message?: string;
  error?: string;
}

export function GrowwConnectionPanel() {
  const [status, setStatus] = useState<GrowwStatusPayload | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [busy, setBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/groww", {
        headers: { Accept: "application/json", "Cache-Control": "no-store" },
      });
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
    if ((!apiKey.trim() || !apiSecret.trim()) && !status?.configured) {
      toast.error("Enter both Groww API Key and Groww API Secret.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/groww", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          apiKey: apiKey.trim() || undefined,
          apiSecret: apiSecret.trim() || undefined,
        }),
      });
      const data = (await res.json()) as GrowwStatusPayload;
      setStatus(data);
      if (!res.ok || !data.ok) {
        toast.error(data.error || data.message || "Groww authentication failed.");
        return;
      }
      toast.success(data.message || "Groww Market Data API authenticated.");
      // Never retain secrets in browser state after server persistence
      setApiKey("");
      setApiSecret("");
      window.dispatchEvent(new CustomEvent("investiq-groww-updated"));
      window.dispatchEvent(new CustomEvent("investiq-market-data-updated"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Network error authenticating Groww");
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/admin/groww", { method: "DELETE" });
      const data = (await res.json()) as GrowwStatusPayload;
      setStatus(data);
      setApiKey("");
      setApiSecret("");
      window.dispatchEvent(new CustomEvent("investiq-groww-updated"));
      window.dispatchEvent(new CustomEvent("investiq-market-data-updated"));
      toast.success(data.message || "Groww Market Data credentials disconnected.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Disconnect failed");
    } finally {
      setBusy(false);
    }
  };

  const formatStamp = (iso: string | null | undefined) => {
    if (!iso) return "—";
    try {
      return new Date(iso).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        dateStyle: "short",
        timeStyle: "short",
      }) + " IST";
    } catch {
      return iso;
    }
  };

  const isConnected = Boolean(status?.connected && !status?.isExpired);
  const needsApprovalOrSub =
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
                Groww Market Data API Connection (Primary Provider)
              </h4>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase ${
                  isConnected
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                    : needsApprovalOrSub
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
              Authenticate strictly on the backend using your <strong>Groww API Key</strong> and{" "}
              <strong>API Secret</strong> for authorized NSE/BSE quotes, historical candles, and
              option chains (tokens expire daily at <strong>06:00 AM IST</strong> — ensure API
              access &amp; daily approval are enabled in Groww Cloud). Personal holdings, orders,
              funds, profile, and balances are blocked by backend allowlist.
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
          <div className={`mt-1 font-mono font-semibold ${isConnected ? "text-emerald-400" : "text-amber-300"}`}>
            {status?.authStatus ?? "DISCONNECTED"}
          </div>
          {status?.maskedApiKey && (
            <div className="mt-0.5 text-[10px] text-muted-foreground font-mono">
              Key: {status.maskedApiKey}
            </div>
          )}
        </div>
        <div className="rounded-xl border border-border/60 bg-background/50 p-3">
          <div className="text-[10px] uppercase text-muted-foreground">Market Data Sub</div>
          <div className="mt-1 font-mono font-semibold">
            {status?.marketDataSubscriptionStatus ?? "UNKNOWN"}
          </div>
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
            <Clock className="h-3 w-3" /> Token Expiry (06:00 IST)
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
            {status.authStatus === "SUBSCRIPTION_REQUIRED" && (
              <div className="text-[11px] text-amber-200/90">
                Your Groww API Key &amp; Secret authenticated cleanly, but Groww&apos;s server rejected
                Market Data endpoints (`HTTP 403`) because this key does not yet have Market Data API
                permissions active. Enable Trading/Market Data access under{" "}
                <strong>Groww Web -&gt; Profile -&gt; Settings -&gt; Trading APIs</strong>, or
                select an alternative feed in <strong>Alternative Authorized Market Data Provider</strong>{" "}
                below.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Credential entry — strictly API Key + API Secret, submitted over HTTPS to backend */}
      <div className="grid gap-3 md:grid-cols-2 text-xs">
        <div>
          <label className="block font-medium text-muted-foreground mb-1">
            Groww API Key {status?.maskedApiKey ? `(${status.maskedApiKey})` : ""}
          </label>
          <input
            type="password"
            name="groww-api-key"
            autoComplete="new-password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="Paste Groww API Key"
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs focus:border-primary focus:outline-none"
          />
        </div>
        <div>
          <label className="block font-medium text-muted-foreground mb-1">
            Groww API Secret
          </label>
          <input
            type="password"
            name="groww-api-secret"
            autoComplete="new-password"
            value={apiSecret}
            onChange={(e) => setApiSecret(e.target.value)}
            placeholder="Paste Groww API Secret"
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
            {busy ? "Authenticating..." : "Verify & Connect Groww"}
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
        <span className="text-[11px] text-muted-foreground">
          Zero credentials stored in browser localStorage or React persistence.
        </span>
      </div>
    </div>
  );
}
