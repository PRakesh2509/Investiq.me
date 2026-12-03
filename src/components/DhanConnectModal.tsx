import { useState, useEffect, useRef } from "react";
import { getDhanStatus, connectDhanAccount, disconnectDhanAccount } from "@/lib/dhan.functions";
import { ExternalLink, ShieldCheck, Zap, X, RefreshCw, KeyRound, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";

export function DhanConnectModal({
  isOpen,
  onClose,
  onStatusChange,
}: {
  isOpen: boolean;
  onClose: () => void;
  onStatusChange?: (source: string) => void;
}) {
  const fetchStatus = getDhanStatus;
  const connectFn = connectDhanAccount;
  const disconnectFn = disconnectDhanAccount;

  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{
    connected: boolean;
    clientId: string | null;
    feedSource: string;
    tokenStatus?: {
      configured: boolean;
      statusCode?: string;
      validUntil?: string | null;
      hoursRemaining?: number;
      authError?: string | null;
    };
  }>({
    connected: false,
    clientId: null,
    feedSource: "Checking...",
  });
  const [clientId, setClientId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [dbSyncWarning, setDbSyncWarning] = useState<string | null>(null);

  const refreshStatus = async () => {
    try {
      const [rpcRes, apiRes] = await Promise.allSettled([
        fetchStatus(),
        fetch("/api/dhan/status").then((r) => (r.ok ? r.json() : null)),
      ]);
      const res = rpcRes.status === "fulfilled" ? rpcRes.value : null;
      const api = apiRes.status === "fulfilled" ? apiRes.value : null;
      const merged = {
        connected: Boolean(api?.connected ?? (res as any)?.connected),
        clientId: api?.maskedClientId ?? (res as any)?.clientId ?? null,
        feedSource: api?.feedSource ?? (res as any)?.feedSource ?? "DhanHQ Not Connected",
        tokenStatus: api ?? (res as any)?.tokenStatus,
      };
      setStatus(merged);
      const rawConfiguredCid = String((res as any)?.configuredClientId ?? "");
      if (rawConfiguredCid && !rawConfiguredCid.includes("*")) {
        setClientId((prev) => prev || rawConfiguredCid);
      }
      if (onStatusChange) onStatusChange(merged.feedSource);
    } catch {
      // Status is informational; keep the previous value when the request fails.
    }
  };

  // Latest callback via ref so the effect only re-runs when the modal opens/closes.
  const refreshStatusRef = useRef(refreshStatus);
  refreshStatusRef.current = refreshStatus;
  useEffect(() => {
    if (isOpen) {
      void refreshStatusRef.current();
      setErrorMsg("");
    }
  }, [isOpen]);

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken.trim()) {
      setErrorMsg("Dhan 24-hr Access Token is required");
      return;
    }

    setLoading(true);
    setErrorMsg("");
    try {
      const cleanCid = clientId.includes("*") ? "" : clientId.trim();
      const res = await connectFn({
        data: {
          clientId: cleanCid,
          accessToken: accessToken.trim(),
        },
      });

      if (res.ok) {
        const meta = res as { planRestricted?: boolean; savedToDb?: boolean; dbNote?: string };
        if (meta.planRestricted) {
          toast.warning(res.message);
        } else {
          toast.success(res.message);
        }
        if (meta.savedToDb === false) {
          setDbSyncWarning(
            meta.dbNote ||
              "Token saved in this server isolate only; configure SUPABASE_SERVICE_ROLE_KEY & broker_credentials table so all routes/crons receive updates.",
          );
        } else {
          setDbSyncWarning(null);
        }
        await refreshStatus();
        setAccessToken("");
        if (meta.savedToDb !== false) {
          setTimeout(() => onClose(), 900);
        }
      } else {
        setErrorMsg(res.message);
        toast.error(res.message);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to connect to DhanHQ");
    } finally {
      setLoading(false);
    }
  };

  const handleDisconnect = async () => {
    setLoading(true);
    try {
      const res = await disconnectFn();
      toast.info(res.message);
      await refreshStatus();
      setClientId("");
      setAccessToken("");
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="relative w-full max-w-lg rounded-2xl border border-border bg-hero p-6 shadow-2xl">
        <button
          onClick={onClose}
          className="absolute right-4 top-4 grid h-8 w-8 place-items-center rounded-lg border border-border bg-surface/60 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl border border-primary/40 bg-primary/10 text-primary">
            <Zap className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-lg font-semibold">DhanHQ v2 API Feed</h2>
            <p className="text-xs text-muted-foreground">
              Colocated ultra-low latency live tick feed
            </p>
          </div>
        </div>

        {/* Current status card */}
        <div className="mt-5 rounded-xl border border-border bg-surface/50 p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  status.connected ? "bg-emerald-400 animate-pulse" : "bg-amber-400"
                }`}
              />
              <p className="text-xs font-semibold">
                {status.connected
                  ? "Connected to DhanHQ Live API"
                  : status.tokenStatus?.statusCode === "DATA_PLAN_REQUIRED"
                    ? "Dhan Token Valid (Free Plan — Data APIs Needed)"
                    : status.tokenStatus?.statusCode === "AUTH_REJECTED"
                      ? "Dhan Data API Rejected"
                      : status.tokenStatus?.statusCode === "TOKEN_EXPIRED"
                        ? "Dhan Token Expired"
                        : "DhanHQ API Not Connected"}
              </p>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                status.connected
                  ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                  : status.tokenStatus?.statusCode === "DATA_PLAN_REQUIRED"
                    ? "border border-amber-500/40 bg-amber-500/10 text-amber-300"
                    : "border border-rose-500/40 bg-rose-500/10 text-rose-300"
              }`}
            >
              {status.connected
                ? "Direct Feed"
                : status.tokenStatus?.statusCode === "DATA_PLAN_REQUIRED"
                  ? "Free Plan"
                  : "Not Connected"}
            </span>
          </div>

          <p className="mt-2 text-xs text-muted-foreground">
            {status.connected
              ? `Authorized for client ID: ${status.clientId}. Streaming live quotes, option chains, and BSM Greeks directly from DhanHQ.`
              : status.tokenStatus?.statusCode === "DATA_PLAN_REQUIRED"
                ? `Your DhanHQ trading token (${status.clientId ?? "active"}) is valid, but DhanHQ rejected live quotes/charts: ${status.tokenStatus.authError ?? "This API requires a Data APIs Plan"}. Activate Data APIs on web.dhan.co -> My Profile -> Trading & Data APIs.`
                : status.tokenStatus?.authError
                  ? `Dhan Data API error: ${status.tokenStatus.authError}`
                  : "DhanHQ API credentials are not connected or expired. Paste your 24-hr Dhan Access Token below (Client ID auto-detects from token)."}
          </p>

          {status.connected && (
            <div className="mt-4 flex items-center justify-between border-t border-border pt-3">
              <div className="flex items-center gap-1.5 text-xs text-emerald-400 font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Live ticks streaming
              </div>
              <button
                type="button"
                onClick={handleDisconnect}
                disabled={loading}
                className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/20 disabled:opacity-50"
              >
                {loading ? "Disconnecting..." : "Disconnect Dhan"}
              </button>
            </div>
          )}
        </div>

        {/* Input credentials form */}
        {!status.connected && (
          <form onSubmit={handleConnect} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1">
                Dhan Client ID (optional — auto-detected from JWT)
              </label>
              <input
                type="text"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="Auto-detected from token (or enter 10-digit Client ID)"
                className="h-10 w-full rounded-lg border border-border bg-surface/60 px-3 text-sm outline-none focus:border-primary"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-muted-foreground">
                  Dhan 24-hr Access Token (JWT)
                </label>
                <a
                  href="https://dhanhq.co"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                >
                  Get Token <ExternalLink className="h-2.5 w-2.5" />
                </a>
              </div>
              <textarea
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
                placeholder="Paste your 24-hr Dhan JWT access token here..."
                rows={3}
                required
                className="w-full rounded-lg border border-border bg-surface/60 p-3 text-xs font-mono outline-none focus:border-primary"
              />
              <p className="mt-1 text-[11px] text-muted-foreground flex items-center gap-1">
                <KeyRound className="h-3 w-3 text-primary" />
                Tokens are valid for 24 hours per SEBI guidelines.
              </p>
            </div>

            {errorMsg && (
              <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive">
                {errorMsg}
              </div>
            )}

            {dbSyncWarning && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-2.5 text-xs text-amber-200">
                <p className="font-semibold">Multi-isolate DB sync inactive</p>
                <p className="mt-0.5 leading-relaxed">{dbSyncWarning}</p>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-border bg-surface/60 px-4 py-2 text-xs hover:bg-accent"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={loading}
                className="inline-flex items-center gap-2 rounded-lg bg-gradient-primary px-5 py-2 text-xs font-semibold text-primary-foreground shadow-glow hover:opacity-90 disabled:opacity-50"
              >
                {loading && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                {loading ? "Authenticating..." : "Test & Connect Dhan"}
              </button>
            </div>
          </form>
        )}

        <div className="mt-5 flex items-center gap-2 border-t border-border pt-3 text-[11px] text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          <span>Credentials are stored securely and never shared with 3rd parties.</span>
        </div>
      </div>
    </div>
  );
}
