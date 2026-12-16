import { Activity, BookOpen, Clock, Maximize2, Minimize2, PlugZap, Send } from "lucide-react";
import { useSecondsSince } from "./hooks";
import type { WorkstationData } from "./types";
import { formatTimeIst, type UnifiedFnoSignalState } from "./unifiedSignal";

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
  unified,
  stale,
  updatedAt,
  sendingAlert,
  canSendAlert,
  onSendAlert,
  isFullscreen,
  onToggleFullscreen,
  brokerStatus,
  onOpenConnectModal,
  isAdmin = false,
  onOpenGlossary,
}: {
  data: WorkstationData | null;
  unified?: UnifiedFnoSignalState | null;
  stale: boolean;
  updatedAt: number | null;
  sendingAlert: boolean;
  canSendAlert: boolean;
  onSendAlert: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  brokerStatus?: WorkstationBrokerStatus | null;
  onOpenConnectModal?: () => void;
  isAdmin?: boolean;
  onOpenGlossary?: () => void;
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

  const feedOk = unified ? unified.feedAvailable : Boolean(tokenH?.connected);
  const marketOpen = unified?.isMarketOpen ?? false;
  const lastUpdatedIst =
    unified?.lastUpdatedIst ?? (updatedAt ? formatTimeIst(updatedAt) : "Waiting…");

  const statusPillClass = !feedOk
    ? "border-destructive/60 bg-destructive/15 text-destructive"
    : stale
      ? "border-amber-500/60 bg-amber-500/15 text-amber-300"
      : "border-success/60 bg-success/15 text-success";

  return (
    <header className="nb-card rounded-xl border-2 border-border bg-card p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border-2 border-primary/50 bg-primary/15 text-primary shadow-[2px_2px_0px_0px_var(--nb-shadow)]">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-foreground">
                F&amp;O LIVE
              </h1>
              <span
                className={`rounded border-2 px-2 py-0.5 font-mono text-xs font-bold uppercase ${
                  marketOpen
                    ? "border-success/60 bg-success/15 text-success"
                    : "border-amber-500/60 bg-amber-500/15 text-amber-300"
                }`}
              >
                Market {unified?.marketStatusLabel ?? "Closed"} · Ends 3:30 PM IST
              </span>
            </div>
            <p className="mt-1 text-[13px] text-muted-foreground">
              {unified?.liveAlertsWindowLabel ?? "Live alerts run 9:15 AM – 3:30 PM IST"} · Research
              only. Not a recommendation to trade.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          {onOpenGlossary && (
            <button
              type="button"
              onClick={onOpenGlossary}
              className="nb-btn inline-flex items-center gap-1.5 rounded-lg border-2 border-border bg-background/80 px-3 py-1.5 font-mono text-[13px] font-semibold text-foreground hover:border-primary"
            >
              <BookOpen className="h-3.5 w-3.5 text-primary" />
              Glossary
            </button>
          )}

          {tokenH &&
            (isAdmin && onOpenConnectModal ? (
              <button
                type="button"
                onClick={onOpenConnectModal}
                className={`nb-btn inline-flex items-center gap-1.5 rounded-lg border-2 px-3 py-1.5 font-mono text-xs font-bold ${statusPillClass}`}
              >
                <PlugZap className="h-3.5 w-3.5" />
                {feedOk ? "Feed Active (Admin)" : "Feed Issue · Configure"}
              </button>
            ) : (
              <span
                className={`inline-flex items-center gap-1.5 rounded-lg border-2 px-3 py-1.5 font-mono text-xs font-bold ${statusPillClass}`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    feedOk ? (stale ? "bg-amber-400" : "bg-success") : "bg-destructive"
                  }`}
                />
                {feedOk ? (stale ? "Feed Delayed" : "Feed Live") : "Feed Unavailable"}
              </span>
            ))}

          {isAdmin && canSendAlert && (
            <button
              type="button"
              onClick={onSendAlert}
              disabled={sendingAlert}
              className="nb-btn inline-flex items-center gap-1.5 rounded-lg border-2 border-primary bg-primary px-3 py-1.5 font-mono text-xs font-bold text-primary-foreground disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {sendingAlert ? "Sending…" : "Send Alert"}
            </button>
          )}

          <button
            type="button"
            onClick={onToggleFullscreen}
            aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            className="nb-btn inline-flex items-center justify-center rounded-lg border-2 border-border bg-background/80 p-1.5 text-foreground hover:border-primary"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 font-mono text-[13px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-foreground">
            <Clock className="h-3.5 w-3.5 text-primary" />
            Updated: <strong>{lastUpdatedIst}</strong>
          </span>
          <span>
            Age: <DataAge updatedAt={updatedAt} />
          </span>
        </div>
        <span>All timestamps shown in IST (Asia/Kolkata)</span>
      </div>
    </header>
  );
}
