/**
 * Small, explicit data-quality badges. Server functions may flag their payloads with
 * `isSimulated`, `dataSource` and `freshnessStatus`; every field is optional and read
 * defensively so the UI never presents flagged data as plain "live" data.
 */
export interface DataQualityFlags {
  isSimulated?: boolean;
  dataSource?: string;
  freshnessStatus?: string;
  /** Optional explicit failure/unavailability reason surfaced in accessible tooltip/title. */
  unavailable?: boolean;
}

type BadgeKind = "SIMULATED" | "DELAYED" | "STALE" | "MARKET CLOSED" | "UNAVAILABLE";

const BADGE_STYLE: Record<BadgeKind, string> = {
  SIMULATED: "border-fuchsia-500/50 bg-fuchsia-500/10 text-fuchsia-300",
  DELAYED: "border-amber-500/50 bg-amber-500/10 text-amber-400",
  STALE: "border-orange-500/50 bg-orange-500/10 text-orange-400",
  "MARKET CLOSED": "border-border bg-surface/80 text-muted-foreground",
  UNAVAILABLE: "border-rose-500/50 bg-rose-500/10 text-rose-300",
};

const BADGE_ARIA_LABEL: Record<BadgeKind, string> = {
  SIMULATED: "Simulated data: synthetic model output, not live market quotes",
  DELAYED: "Delayed market data: lagging behind real-time exchange stream",
  STALE: "Stale market data: feed exceeded freshness limit or fallback cache active",
  "MARKET CLOSED": "Market closed: outside regular exchange session hours",
  UNAVAILABLE: "Unavailable market data: live provider unreachable or disconnected",
};

function resolveDataQualityBadges(flags?: DataQualityFlags | null): BadgeKind[] {
  const out: BadgeKind[] = [];
  if (!flags) return out;
  if (flags.isSimulated) out.push("SIMULATED");
  if (flags.unavailable) out.push("UNAVAILABLE");
  const f = String(flags.freshnessStatus ?? "").toLowerCase();
  if (f.includes("delay")) out.push("DELAYED");
  else if (f.includes("stale")) out.push("STALE");
  else if (f.includes("closed")) out.push("MARKET CLOSED");
  return out;
}

export function DataQualityBadges({
  flags,
  marketClosed,
  className = "",
}: {
  flags?: DataQualityFlags | null;
  /** Optional hint from the caller when the market is known to be closed. */
  marketClosed?: boolean;
  className?: string;
}) {
  const kinds = resolveDataQualityBadges(flags);
  if (marketClosed && !kinds.includes("MARKET CLOSED")) kinds.push("MARKET CLOSED");
  if (!kinds.length) return null;
  const source = flags?.dataSource ? `Source: ${flags.dataSource}` : undefined;
  return (
    <span
      role="status"
      aria-label={`Data quality status: ${kinds.join(", ")}${source ? `. ${source}` : ""}`}
      className={`inline-flex flex-wrap items-center gap-1 ${className}`}
    >
      {kinds.map((k) => (
        <span
          key={k}
          title={source ? `${BADGE_ARIA_LABEL[k]} (${source})` : BADGE_ARIA_LABEL[k]}
          aria-label={BADGE_ARIA_LABEL[k]}
          className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider ${BADGE_STYLE[k]}`}
        >
          {k}
        </span>
      ))}
    </span>
  );
}
