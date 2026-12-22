import { Activity, Maximize2, Minimize2, Send, PlugZap } from "lucide-react";
import { DataQualityBadges } from "@/components/DataQualityBadges";
import { useSecondsSince } from "./hooks";
import type { WorkstationData } from "./types";

export interface WorkstationBrokerStatus {
  connected: boolean;
  configured: boolean;
  tokenPresent?: boolean;
  tokenValidated?: boolean;
  validatedAt?: string | null;
  feedConnected?: boolean;
  lastTickAt?: string | null;
  lastError?: string | null;
  expiringSoon?: boolean;
  minutesRemaining?: number;
  authStatus?: string;
  statusCode?:
    | "NOT_CONNECTED"
    | "CONNECTED"
    | "TOKEN_EXPIRED"
    | "AUTH_REJECTED"
    | "APPROVAL_REQUIRED"
    | "SUBSCRIPTION_INACTIVE"
    | "UNVALIDATED";
  validUntil?: string | null;
  hoursRemaining?: number;
  authError?: string | null;
}

function DataAge({ updatedAt }: { updatedAt: number | null }) {
  const age = useSecondsSince(updatedAt);
  return <strong className="text-foreground">{age == null ? "—" : `${age}s`}</strong>;
}

export function WorkstationHeader({
  data,
  stale,
  updatedAt,
  sendingAlert,
  canSendAlert,
  onSendAlert,
  isFullscreen,
  onToggleFullscreen,
  brokerStatus,
  onOpenConnectModal,
}: {
  data: WorkstationData | null;
  stale: boolean;
  updatedAt: number | null;
  sendingAlert: boolean;
  canSendAlert: boolean;
  onSendAlert: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  brokerStatus?: WorkstationBrokerStatus | null;
  onOpenConnectModal?: () => void;
}) {
  const tokenH =
    brokerStatus ??
    (data?.tokenStatus
      ? {
          connected: Boolean(
            data.tokenStatus.configured &&
            !data.tokenStatus.isExpired &&
            data.tokenStatus.statusCode !== "AUTH_REJECTED",
          ),
          configured: data.tokenStatus.configured,
          statusCode: data.tokenStatus.statusCode,
          validUntil: data.tokenStatus.validUntil,
          hoursRemaining: data.tokenStatus.hoursRemaining,
          authError: data.tokenStatus.authError,
        }
      : null);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface/60 p-4 shadow-sm backdrop-blur">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-primary text-primary-foreground font-bold shadow-glow">
          <Activity className="h-5 w-5" />
        </div>
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-display text-xl font-bold tracking-tight">F&amp;O LIVE</h1>
            <span className="rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-primary">
              Institutional Workstation
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            Multi-pivot confluence, live TradingView charts, option calculator &amp; execution risk
            management.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs">
        {tokenH && (
          <button
            type="button"
            onClick={onOpenConnectModal}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 font-mono text-[11px] font-semibold transition ${
              tokenH.connected && !tokenH.expiringSoon
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20"
                : tokenH.expiringSoon
                  ? "border-amber-500/50 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                  : !tokenH.configured
                    ? "border-rose-500/50 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                    : "border-rose-500/50 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
            }`}
            title={
              tokenH.lastError ??
              tokenH.authError ??
              (tokenH.lastTickAt
                ? `Last live tick: ${new Date(tokenH.lastTickAt).toLocaleTimeString()}`
                : "Click to configure or renew Upstox Market Data API credentials in Admin Panel")
            }
          >
            <PlugZap className="h-3.5 w-3.5" />
            {tokenH.connected
              ? tokenH.expiringSoon
                ? `UPSTOX EXPIRING (${tokenH.minutesRemaining ?? 0}m left)`
                : `UPSTOX API CONNECTED${tokenH.hoursRemaining ? ` (${tokenH.hoursRemaining}h)` : ""}`
              : !tokenH.configured
                ? "UPSTOX API: NOT CONNECTED"
                : tokenH.statusCode === "APPROVAL_REQUIRED"
                  ? "UPSTOX: OAUTH APPROVAL REQUIRED"
                  : tokenH.statusCode === "SUBSCRIPTION_INACTIVE"
                    ? "UPSTOX: PERMISSION REQUIRED"
                    : tokenH.statusCode === "AUTH_REJECTED"
                      ? "UPSTOX AUTH REJECTED"
                      : "UPSTOX TOKEN EXPIRED"}
          </button>
        )}

        {/* Market Session Status (Requirement 2) */}
        <span
          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 font-mono text-[11px] font-semibold ${
            data?.isMarketOpen
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
              : "border-amber-500/40 bg-amber-500/10 text-amber-400"
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${
              data?.isMarketOpen ? "bg-emerald-500 animate-pulse" : "bg-amber-500"
            }`}
          />
          {data?.marketSessionText ?? "CONNECTING…"}
          <DataQualityBadges flags={stale ? { ...data, freshnessStatus: "STALE" } : data} />
        </span>

        {/* Live Tick Updates (Requirement 3) */}
        <span className="inline-flex items-center gap-1 rounded-lg border border-border bg-background/50 px-3 py-1 font-mono text-[11px] text-muted-foreground">
          DATA AGE: <DataAge updatedAt={updatedAt} />
        </span>

        {/* Telegram Alert Button (Requirement 52) */}
        <button
          onClick={onSendAlert}
          disabled={sendingAlert || !canSendAlert}
          className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1 font-medium text-primary hover:bg-primary/20 transition disabled:opacity-50"
          title={canSendAlert ? "Send trade alert to Telegram" : "Admin login required"}
        >
          <Send className={`h-3.5 w-3.5 ${sendingAlert ? "animate-spin" : ""}`} />
          <span>Telegram Alert</span>
        </button>

        {/* Fullscreen Expand (Requirement 17) */}
        <button
          onClick={onToggleFullscreen}
          aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          aria-pressed={isFullscreen}
          className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface/60 px-2.5 py-1 text-muted-foreground hover:bg-accent hover:text-foreground transition"
          title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
        >
          {isFullscreen ? (
            <Minimize2 className="h-3.5 w-3.5" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" />
          )}
        </button>
      </div>
    </div>
  );
}
