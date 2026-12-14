import { useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Clock, ExternalLink, Globe, RefreshCw } from "lucide-react";
import type { MacroIntelligenceReport } from "@/lib/ai-market-analysis.server";
import type { VerifiedNewsItem } from "@/lib/market-news-service.server";
import { selectImportantMacroEvents } from "@/lib/macro-news-filter";

interface GeopoliticalMacroIntelligenceProps {
  report: MacroIntelligenceReport | null;
  newsItems: VerifiedNewsItem[];
  onRefresh?: () => void;
}

function formatAgeLabel(isoString: string): string {
  const pub = new Date(isoString).getTime();
  const diffMin = Math.max(1, Math.floor((Date.now() - pub) / 60_000));
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export default function GeopoliticalMacroIntelligence({
  report,
  newsItems,
  onRefresh,
}: GeopoliticalMacroIntelligenceProps) {
  const [isOpen, setIsOpen] = useState<boolean>(true);
  const [isRefreshingLocal, setIsRefreshingLocal] = useState<boolean>(false);

  const importantBullets = useMemo(
    () => selectImportantMacroEvents(report?.verifiedEvents ?? [], newsItems, 15),
    [report?.verifiedEvents, newsItems],
  );

  if (!report) {
    return null;
  }

  const {
    headlineSummary,
    compositeMacroScore,
    macroRegime,
    indiaMarketImpact,
    lastAnalysisTimestamp,
  } = report;

  const handleRefresh = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (onRefresh) {
      setIsRefreshingLocal(true);
      onRefresh();
      setTimeout(() => setIsRefreshingLocal(false), 2000);
    }
  };

  const formattedTime = new Date(lastAnalysisTimestamp).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });

  return (
    <section className="rounded-xl border border-border bg-surface/65 shadow-sm backdrop-blur text-xs overflow-hidden">
      {/* Compact Header */}
      <div
        onClick={() => setIsOpen(!isOpen)}
        className="cursor-pointer px-3.5 py-2.5 border-b border-border/80 bg-surface/90 flex flex-wrap items-center justify-between gap-2 hover:bg-accent/15 transition select-none"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Globe className="h-4 w-4 text-primary shrink-0" />
          <h3 className="font-mono text-xs sm:text-sm font-bold uppercase tracking-wide text-foreground truncate">
            Geopolitical &amp; Macroeconomic Intelligence
          </h3>
          <span className="rounded bg-emerald-500/10 border border-emerald-500/30 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-400 shrink-0">
            IMPORTANT ({importantBullets.length})
          </span>
        </div>

        <div className="flex items-center gap-2 font-mono text-[10px]">
          <span
            className={`rounded px-2 py-0.5 font-bold border ${
              compositeMacroScore > 0.15
                ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                : compositeMacroScore < -0.15
                  ? "bg-rose-500/15 text-rose-400 border-rose-500/30"
                  : "bg-background text-foreground border-border"
            }`}
          >
            {macroRegime}
          </span>
          <span className="hidden sm:inline-flex items-center gap-1 text-muted-foreground">
            <Clock className="h-3 w-3" />
            {formattedTime} IST
          </span>

          {onRefresh && (
            <button
              type="button"
              onClick={handleRefresh}
              disabled={isRefreshingLocal}
              className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary hover:bg-primary/20 transition disabled:opacity-50"
              title="Refresh important geopolitical & macro headlines"
            >
              <RefreshCw className={`h-2.5 w-2.5 ${isRefreshingLocal ? "animate-spin" : ""}`} />
              <span>{isRefreshingLocal ? "..." : "Refresh"}</span>
            </button>
          )}

          <button
            type="button"
            className="text-muted-foreground hover:text-foreground p-0.5"
            aria-label={isOpen ? "Collapse panel" : "Expand panel"}
          >
            {isOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Compact Scrollable Body */}
      {isOpen && (
        <div className="p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <p className="line-clamp-1 font-sans text-foreground/85">{headlineSummary}</p>
            <span className="font-mono text-[10px] shrink-0">
              Impact:{" "}
              <strong className="text-foreground">
                {indiaMarketImpact.primarySectorExposure.slice(0, 3).join(", ")}
              </strong>
            </span>
          </div>

          <div
            className="max-h-52 overflow-y-auto overscroll-contain rounded-lg border border-border/70 bg-background/50 px-3 py-2.5 pr-2"
            tabIndex={0}
            aria-label="Important geopolitical and macroeconomic news bullets"
          >
            {importantBullets.length === 0 ? (
              <p className="py-4 text-center text-[11px] text-muted-foreground">
                No high-impact geopolitical or macroeconomic alerts right now.
              </p>
            ) : (
              <ul className="list-disc pl-4 space-y-2 marker:text-primary">
                {importantBullets.map((evt) => {
                  const exposure = evt.potentialIndianMarketExposure || "MEDIUM";
                  const isHigh = exposure === "HIGH" || evt.significance === "HIGH";
                  return (
                    <li key={evt.id} className="text-xs leading-snug">
                      <a
                        href={evt.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-sans font-medium text-foreground hover:text-primary transition inline-flex items-baseline gap-1 group"
                      >
                        <span>{evt.headline}</span>
                        <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-50 group-hover:opacity-100 self-center text-primary" />
                      </a>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                        <span
                          className={`rounded px-1 py-0 text-[9px] font-bold border ${
                            isHigh
                              ? "border-rose-500/40 bg-rose-500/10 text-rose-400"
                              : "border-amber-500/30 bg-amber-500/10 text-amber-400"
                          }`}
                        >
                          {evt.categoryLabel}
                        </span>
                        <span>{evt.source}</span>
                        <span>·</span>
                        <span>{formatAgeLabel(evt.publishedAt)}</span>
                        {evt.affectedSectors.length > 0 && (
                          <>
                            <span>·</span>
                            <span className="text-foreground/75">
                              {evt.affectedSectors.slice(0, 2).join(", ")}
                            </span>
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
