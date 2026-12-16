import { Clock, Radio } from "lucide-react";
import { useSecondsSince } from "./hooks";
import type { WorkstationData } from "./types";
import { formatTimeIst, type UnifiedFnoSignalState } from "./unifiedSignal";

/**
 * Bottom workstation status strip with strictly IST timestamps and clear feed status.
 */
export function StatusStrip({
  data,
  unified,
  stale,
  updatedAt,
  refreshSeconds,
}: {
  data: WorkstationData | null;
  unified?: UnifiedFnoSignalState | null;
  stale: boolean;
  updatedAt: number | null;
  refreshSeconds: number;
}) {
  const age = useSecondsSince(updatedAt);
  const marketStatus = unified?.marketStatusLabel ?? "Open";
  const lastUpdatedIst = unified?.lastUpdatedIst ?? (updatedAt ? formatTimeIst(updatedAt) : "—");

  return (
    <div className="nb-card flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-border bg-card px-4 py-2.5 text-[13px] font-mono text-muted-foreground">
      <div className="flex flex-wrap items-center gap-3">
        <span className="inline-flex items-center gap-1.5 text-foreground font-semibold">
          <Radio
            className={`h-3.5 w-3.5 ${
              unified?.feedAvailable === false
                ? "text-destructive"
                : stale
                  ? "text-amber-400"
                  : "text-success"
            }`}
          />
          {unified?.feedAvailable === false
            ? "Feed Unavailable"
            : stale
              ? "Feed Delayed"
              : "Live Research Sync"}
        </span>
        <span>· Last update: {lastUpdatedIst}</span>
        <span>· Age: {age == null ? "—" : `${age}s`}</span>
        <span>· Auto-refresh: {refreshSeconds}s</span>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span className="inline-flex items-center gap-1 text-foreground">
          <Clock className="h-3.5 w-3.5 text-primary" />
          Market: {marketStatus} (Ends 3:30 PM IST)
        </span>
        {data?.dataSource && <span className="hidden sm:inline">· {data.dataSource}</span>}
      </div>
    </div>
  );
}
