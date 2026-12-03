import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Activity,
  AlertCircle,
  Check,
  Clipboard,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Play,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Zap,
} from "lucide-react";
import { useAdmin } from "@/context/AdminContext";

interface DhanStatusState {
  loading: boolean;
  configured: boolean;
  verified: boolean;
  clientId: string;
  maskedClientId: string;
  hasToken: boolean;
  feedSource: string;
  latencyMs: number | null;
  lastTestedAt: string | null;
  errorMessage: string | null;
  statusCode?:
    | "NOT_CONNECTED"
    | "CONNECTED"
    | "TOKEN_EXPIRED"
    | "AUTH_REJECTED"
    | "DATA_PLAN_REQUIRED";
  validUntil?: string | null;
  hoursRemaining?: number;
}

export function DhanApiKeyCard() {
  const { settings, updateSettings } = useAdmin();
  const [clientId, setClientId] = useState(settings.dhanClientId || "1114340693");
  const [accessToken, setAccessToken] = useState(settings.dhanAccessToken || "");
  const [showToken, setShowToken] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dbSyncWarning, setDbSyncWarning] = useState<string | null>(null);

  const [status, setStatus] = useState<DhanStatusState>({
    loading: true,
    configured: false,
    verified: false,
    clientId: "1114340693",
    maskedClientId: "111****693",
    hasToken: false,
    feedSource: "Checking...",
    latencyMs: null,
    lastTestedAt: null,
    errorMessage: null,
  });

  const fetchStatus = async () => {
    try {
      const res = await fetch("/api/admin/dhan", {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.ok) {
        const ts = data.tokenStatus;
        setStatus((prev) => ({
          ...prev,
          loading: false,
          configured: data.configured,
          verified: data.verified ?? data.configured,
          clientId: data.clientId || "",
          maskedClientId: data.maskedClientId || "Not Set",
          hasToken: data.hasToken,
          feedSource: data.feedSource,
          statusCode: ts?.statusCode,
          validUntil: ts?.validUntil ?? null,
          hoursRemaining: ts?.hoursRemaining ?? 0,
          errorMessage:
            ts?.statusCode === "TOKEN_EXPIRED"
              ? `Dhan token expired (${ts.validUntil ?? "24h cycle"}).`
              : ts?.statusCode === "DATA_PLAN_REQUIRED"
                ? `DhanHQ Trading auth passed, but Live NSE Market Data requires Dhan's Data APIs Plan (${ts.authError ?? "Current plan: Free Plan"}).`
                : ts?.statusCode === "AUTH_REJECTED"
                  ? ts.authError || "Dhan Data API rejected token."
                  : null,
        }));
        if (data.clientId) {
          setClientId(data.clientId);
        }
      }
    } catch {
      setStatus((prev) => ({ ...prev, loading: false }));
    }
  };

  useEffect(() => {
    void fetchStatus();
  }, []);

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        const clean = text.trim();
        setAccessToken(clean);
        updateSettings({ dhanAccessToken: clean });
        toast.success("Pasted Dhan Access Token from clipboard");
      } else {
        toast.error("Clipboard is empty");
      }
    } catch {
      toast.error("Could not read from clipboard — please paste manually");
    }
  };

  const handleTest = async () => {
    const tokenToTest = accessToken.trim() || settings.dhanAccessToken;
    if (!tokenToTest) {
      toast.error("Enter or paste your Dhan Access Token before testing");
      return;
    }
    setTesting(true);
    try {
      const res = await fetch("/api/admin/dhan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          clientId: clientId.trim(),
          accessToken: tokenToTest,
        }),
      });
      const data = await res.json();
      if (data.ok && !data.planRestricted && data.dataApiOk !== false) {
        setStatus((prev) => ({
          ...prev,
          verified: true,
          statusCode: "CONNECTED",
          latencyMs: data.latencyMs,
          lastTestedAt: new Date().toLocaleTimeString(),
          errorMessage: null,
        }));
        toast.success(
          `DhanHQ API authenticated! Live quote ping verified (${data.latencyMs ?? 100}ms)`,
        );
      } else if (data.ok && data.planRestricted) {
        setStatus((prev) => ({
          ...prev,
          verified: false,
          statusCode: "DATA_PLAN_REQUIRED",
          latencyMs: data.latencyMs ?? null,
          lastTestedAt: new Date().toLocaleTimeString(),
          errorMessage:
            data.message || "Trading token is valid, but live feeds require Dhan Data APIs Plan.",
        }));
        toast.warning(data.message || "Trading auth passed, but DhanHQ requires a Data APIs Plan.");
      } else {
        setStatus((prev) => ({
          ...prev,
          verified: false,
          statusCode: data.statusCode || "AUTH_REJECTED",
          latencyMs: null,
          errorMessage: data.message || data.error || "Authentication failed",
        }));
        toast.error(`DhanHQ test failed: ${data.message || data.error || "Authentication failed"}`);
      }
    } catch (e) {
      toast.error(`Connection error: ${(e as Error).message}`);
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    const tokenToSave = accessToken.trim();
    if (!tokenToSave) {
      toast.error("Enter or paste your Dhan Access Token to save");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/admin/dhan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          clientId: clientId.trim(),
          accessToken: tokenToSave,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        const effClientId = data.clientId || clientId.trim();
        setClientId(effClientId);
        updateSettings({
          dhanClientId: effClientId,
          dhanAccessToken: tokenToSave,
        });
        const ts = data.tokenStatus;
        const isPlan = Boolean(data.planRestricted || ts?.statusCode === "DATA_PLAN_REQUIRED");
        setStatus((prev) => ({
          ...prev,
          configured: true,
          verified: Boolean(data.verified && !isPlan),
          hasToken: true,
          clientId: effClientId,
          feedSource:
            data.feedSource ||
            (isPlan ? "DhanHQ Free Plan (Data APIs Required)" : "DhanHQ Live Direct Feed v2"),
          statusCode: ts?.statusCode || (isPlan ? "DATA_PLAN_REQUIRED" : "CONNECTED"),
          validUntil: ts?.validUntil ?? null,
          hoursRemaining: ts?.hoursRemaining ?? 0,
          latencyMs: data.latencyMs ?? null,
          lastTestedAt: new Date().toLocaleTimeString(),
          errorMessage: isPlan
            ? data.message ||
              `DhanHQ Trading auth passed, but Live NSE Market Data requires Dhan's Data APIs Plan.`
            : null,
        }));
        if (data.savedToDb === false) {
          const note =
            data.dbNote ||
            "SUPABASE_SERVICE_ROLE_KEY or public.broker_credentials table missing — Cloudflare Worker isolates & cron alerts cannot share runtime tokens.";
          setDbSyncWarning(note);
          toast.warning(`Token active in memory only: ${note}`);
        } else {
          setDbSyncWarning(null);
          if (isPlan) {
            toast.warning(
              data.message ||
                "Trading token saved (Free Plan — Data APIs Plan needed for live quotes).",
            );
          } else {
            toast.success(data.message || "DhanHQ access token verified and activated!");
          }
        }
      } else {
        setStatus((prev) => ({
          ...prev,
          configured: false,
          verified: false,
          feedSource: "NSE Live Feed (DhanHQ Offline)",
          latencyMs: null,
          errorMessage: data.error || data.message || "Authentication failed (401)",
        }));
        toast.error(data.error || data.message || "Failed to authenticate DhanHQ token");
      }
    } catch (e) {
      toast.error(`Save error: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    setSaving(true);
    try {
      const res = await fetch("/api/admin/dhan", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
      });
      const data = await res.json();
      if (data.ok) {
        setAccessToken("");
        setDbSyncWarning(null);
        updateSettings({ dhanAccessToken: "" });
        setStatus((prev) => ({
          ...prev,
          configured: false,
          verified: false,
          hasToken: false,
          feedSource: "NSE Live Feed (DhanHQ Offline)",
          latencyMs: null,
          errorMessage: null,
        }));
        toast.info(data.message || "DhanHQ token cleared");
      }
    } catch (e) {
      toast.error(`Clear error: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const isLive = status.configured && status.verified;
  const isError = Boolean(status.errorMessage);

  return (
    <div className="relative overflow-hidden rounded-2xl border border-amber-500/30 bg-gradient-to-br from-surface/80 via-surface/60 to-amber-950/10 p-6 backdrop-blur shadow-lg space-y-6">
      {/* Background radial accent */}
      <div className="pointer-events-none absolute -right-16 -top-16 h-64 w-64 rounded-full bg-amber-500/5 blur-3xl" />

      {/* Header with pill and live status */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-400">
            <Zap className="h-3.5 w-3.5 text-amber-400" /> BROKER API • DHANHQ LIVE FEED
          </span>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium">
            <span className="relative flex h-2 w-2">
              <span
                className={`absolute inline-flex h-full w-full animate-ping rounded-full ${
                  isLive
                    ? "bg-amber-400 opacity-75"
                    : isError
                      ? "bg-rose-500 opacity-75"
                      : "bg-muted-foreground opacity-30"
                }`}
              />
              <span
                className={`relative inline-flex h-2 w-2 rounded-full ${
                  isLive ? "bg-amber-500" : isError ? "bg-rose-500" : "bg-muted-foreground"
                }`}
              />
            </span>
            <span
              className={
                isLive
                  ? "text-amber-400 font-semibold"
                  : isError
                    ? "text-rose-400 font-semibold"
                    : "text-muted-foreground"
              }
            >
              {isLive
                ? `LIVE FEED ACTIVE (v2)${status.hoursRemaining ? ` · ${status.hoursRemaining}h left` : ""}`
                : isError
                  ? status.statusCode === "DATA_PLAN_REQUIRED"
                    ? "FREE PLAN (DATA APIS REQUIRED)"
                    : status.statusCode === "AUTH_REJECTED"
                      ? "DATA API REJECTED"
                      : "TOKEN EXPIRED / AUTH FAILED"
                  : "NOT CONNECTED / API KEY NOT SET"}
            </span>
          </span>
        </div>

        <a
          href="https://web.dhan.co"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-amber-400 hover:text-amber-300 transition-colors"
        >
          <span>Generate Token on Dhan Web</span>
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>

      {/* Title & Description */}
      <div>
        <h4 className="font-display text-base font-semibold text-foreground">
          DhanHQ Broker Live Marketfeed &amp; Access Token
        </h4>
        <p className="mt-1 text-xs text-muted-foreground leading-relaxed max-w-3xl">
          Direct authorized connection via DhanHQ API v2. Streams tick-by-tick real-time NSE stock
          and index quotes, live Option Chain strike data with Greeks (Delta, Gamma, Theta, Vega),
          and supports automated paper / live trade routing.
        </p>
      </div>

      {/* Input Columns Grid */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
        {/* Column 1: Client ID */}
        <div className="md:col-span-4 space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground flex items-center justify-between">
            <span>Dhan Client ID</span>
            <span className="text-[10px] text-muted-foreground/80 font-mono">10 digits</span>
          </label>
          <input
            type="text"
            value={clientId}
            onChange={(e) => {
              setClientId(e.target.value);
              updateSettings({ dhanClientId: e.target.value.trim() });
            }}
            placeholder="e.g. 1114340693"
            className="w-full rounded-xl border border-border/80 bg-background/60 px-3.5 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:border-amber-500/80 focus:outline-none focus:ring-1 focus:ring-amber-500/30"
          />
          <p className="text-[11px] text-muted-foreground">
            Your DhanHQ trading client ID (default: <code>1114340693</code>).
          </p>
        </div>

        {/* Column 2: Access Token */}
        <div className="md:col-span-8 space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground flex items-center justify-between">
            <span>Dhan Access Token (JWT)</span>
            <span className="text-[10px] text-amber-400/90 font-medium">Valid for 24 hours</span>
          </label>
          <div className="relative">
            <input
              type={showToken ? "text" : "password"}
              value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)}
              placeholder="Paste DhanHQ Access Token (eyJhbGciOi...)"
              autoComplete="off"
              spellCheck={false}
              className="w-full rounded-xl border border-border/80 bg-background/60 pl-3.5 pr-28 py-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:border-amber-500/80 focus:outline-none focus:ring-1 focus:ring-amber-500/30"
            />
            <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
              <button
                type="button"
                onClick={handlePaste}
                title="Paste from clipboard"
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-background/80 px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
              >
                <Clipboard className="h-3 w-3" /> Paste
              </button>
              <button
                type="button"
                onClick={() => setShowToken(!showToken)}
                title={showToken ? "Hide token" : "Show token"}
                className="rounded-lg p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
              >
                {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Generate your daily token from{" "}
            <strong>Dhan Web &gt; My Profile &gt; DhanHQ APIs</strong>.
          </p>
        </div>
      </div>

      {/* Status & Diagnostic KPI Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl border border-border/60 bg-background/40 p-3.5">
        <div>
          <span className="text-[10px] uppercase font-semibold text-muted-foreground block">
            Feed Source
          </span>
          <span className="text-xs font-semibold text-foreground flex items-center gap-1 mt-0.5">
            <Activity className="h-3 w-3 text-amber-400" />
            <span className="truncate">{status.feedSource}</span>
          </span>
        </div>

        <div>
          <span className="text-[10px] uppercase font-semibold text-muted-foreground block">
            Active Client ID
          </span>
          <span className="text-xs font-mono text-foreground mt-0.5 block truncate">
            {clientId || status.maskedClientId || "—"}
          </span>
        </div>

        <div>
          <span className="text-[10px] uppercase font-semibold text-muted-foreground block">
            Token Status
          </span>
          <span className="text-xs font-medium mt-0.5 block">
            {isLive ? (
              <span className="text-emerald-400 font-semibold">
                Active &amp; Verified{status.validUntil ? ` (${status.validUntil})` : ""}
              </span>
            ) : isError ? (
              <span className="text-rose-400 font-semibold">
                {status.statusCode === "DATA_PLAN_REQUIRED"
                  ? "Valid (Free Plan)"
                  : status.statusCode === "AUTH_REJECTED"
                    ? "Data API Rejected"
                    : "Invalid / Expired"}
              </span>
            ) : status.hasToken ? (
              <span className="text-amber-400 font-semibold">Configured (Unverified)</span>
            ) : (
              <span className="text-rose-400 font-semibold">Not Connected</span>
            )}
          </span>
        </div>

        <div>
          <span className="text-[10px] uppercase font-semibold text-muted-foreground block">
            Ping Latency
          </span>
          <span className="text-xs font-mono text-foreground mt-0.5 block">
            {isLive && status.latencyMs !== null ? (
              <>
                {`${status.latencyMs}ms`}
                {status.lastTestedAt ? (
                  <span className="text-[10px] text-muted-foreground ml-1">
                    ({status.lastTestedAt})
                  </span>
                ) : null}
              </>
            ) : isError ? (
              <span className="text-rose-400 font-sans text-xs font-semibold">Failed (401)</span>
            ) : (
              "—"
            )}
          </span>
        </div>
      </div>

      {/* DB Persistence Warning when Supabase broker_credentials sync failed */}
      {dbSyncWarning && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-3.5 text-xs text-amber-200 flex items-start gap-2.5">
          <AlertCircle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold text-amber-100">
              Cross-Worker Persistence Incomplete (Memory Only)
            </p>
            <p className="leading-relaxed">{dbSyncWarning}</p>
          </div>
        </div>
      )}

      {/* Error / Plan Alert Banner */}
      {status.errorMessage && (
        <div
          className={`rounded-xl border p-3.5 text-xs flex items-start gap-2.5 ${
            status.statusCode === "DATA_PLAN_REQUIRED"
              ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
              : "border-rose-500/30 bg-rose-500/10 text-rose-300"
          }`}
        >
          <AlertCircle
            className={`h-4 w-4 shrink-0 mt-0.5 ${
              status.statusCode === "DATA_PLAN_REQUIRED" ? "text-amber-400" : "text-rose-400"
            }`}
          />
          <div className="space-y-1">
            <p
              className={`font-semibold ${
                status.statusCode === "DATA_PLAN_REQUIRED" ? "text-amber-100" : "text-rose-200"
              }`}
            >
              {status.statusCode === "DATA_PLAN_REQUIRED"
                ? "DhanHQ Free Plan — Data APIs Plan Required"
                : "DhanHQ Authentication Error"}
            </p>
            <p className="opacity-90 leading-relaxed">{status.errorMessage}</p>
            <p className="text-[11px] text-muted-foreground pt-0.5">
              Tip: DhanHQ access tokens expire every 24 hours. Log in to{" "}
              <a
                href="https://web.dhan.co"
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-amber-400 hover:text-amber-300 font-medium"
              >
                Dhan Web &gt; My Profile &gt; DhanHQ APIs
              </a>{" "}
              to generate a fresh daily token or manage your Data APIs Plan.
            </p>
          </div>
        </div>
      )}

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-border/40">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing || saving || (!accessToken.trim() && !settings.dhanAccessToken)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs font-semibold text-amber-400 hover:bg-amber-500/20 disabled:opacity-50 transition-colors shadow-sm"
          >
            <Play className={`h-3.5 w-3.5 ${testing ? "animate-spin" : ""}`} />
            {testing ? "Testing Ping..." : "Test Dhan Connection"}
          </button>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving || testing || !accessToken.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-xs font-semibold text-amber-950 hover:bg-amber-400 disabled:opacity-50 transition-colors shadow-sm"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {saving ? "Saving..." : "Save & Activate Token"}
          </button>

          {(accessToken || status.hasToken) && (
            <button
              type="button"
              onClick={handleClear}
              disabled={saving || testing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive hover:bg-destructive/20 disabled:opacity-50 transition-colors"
            >
              <Trash2 className="h-3.5 w-3.5" /> Clear Token
            </button>
          )}
        </div>

        <span className="text-[11px] text-muted-foreground">
          Tokens expire every 24 hours · Re-save daily before 09:15 IST
        </span>
      </div>
    </div>
  );
}
