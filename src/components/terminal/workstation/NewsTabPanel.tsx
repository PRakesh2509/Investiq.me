import { useMemo } from "react";
import { ExternalLink, Newspaper, RefreshCw } from "lucide-react";
import type { MacroIntelligenceReport } from "@/lib/ai-market-analysis.server";
import type { VerifiedNewsItem } from "@/lib/market-news-service.server";
import { selectImportantMacroEvents } from "@/lib/macro-news-filter";
import { formatTimeIst } from "./unifiedSignal";
import { TerminalSkeleton } from "./TerminalSkeleton";

interface NewsTabPanelProps {
  report: MacroIntelligenceReport | null;
  newsItems: VerifiedNewsItem[];
  loading?: boolean;
  isRefreshing?: boolean;
  onRefresh?: () => void;
}

/**
 * News tab for F&O LIVE.
 * Strictly capped at 5 market-moving items, each displaying verified Source and IST time.
 */
export function NewsTabPanel({
  report,
  newsItems,
  loading = false,
  isRefreshing = false,
  onRefresh,
}: NewsTabPanelProps) {
  const topFive = useMemo(() => {
    const selected = selectImportantMacroEvents(report?.verifiedEvents ?? [], newsItems ?? [], 5);
    return selected.slice(0, 5);
  }, [report, newsItems]);

  if (loading && topFive.length === 0) {
    return <TerminalSkeleton variant="news" />;
  }

  return (
    <section
      aria-label="Market News"
      className="nb-card rounded-xl border-2 border-border bg-card p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-border pb-3">
        <div className="flex items-center gap-2.5">
          <Newspaper className="h-5 w-5 text-primary" />
          <div>
            <h2 className="font-display text-base font-bold text-foreground">
              Market &amp; Policy Wire (Top {Math.max(topFive.length, 0)} / 5)
            </h2>
            <p className="text-[13px] text-muted-foreground">
              Verified headlines filtered for Indian F&amp;O market impact · Times shown in IST
            </p>
          </div>
        </div>

        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            className="nb-btn inline-flex items-center gap-1.5 rounded-lg border-2 border-border bg-background/80 px-3 py-1.5 font-mono text-[13px] font-semibold text-foreground hover:border-primary disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin text-primary" : ""}`}
            />
            Refresh News
          </button>
        )}
      </div>

      {topFive.length === 0 ? (
        <div className="rounded-lg border-2 border-dashed border-border bg-muted/20 p-5 text-[14px] text-muted-foreground">
          No verified market-moving news items are currently available. Click Refresh News to check
          again.
        </div>
      ) : (
        <ul className="space-y-3" data-testid="news-list">
          {topFive.map((item) => {
            const expClass =
              item.potentialIndianMarketExposure === "HIGH"
                ? "border-amber-500/60 bg-amber-500/15 text-amber-300"
                : "border-border bg-muted/40 text-muted-foreground";

            return (
              <li
                key={item.id}
                className="rounded-lg border-2 border-border bg-background/70 p-3.5 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] font-mono">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs font-bold text-primary">
                      {item.source || "Verified Wire"}
                    </span>
                    <span className="text-xs font-semibold text-foreground">
                      {formatTimeIst(item.publishedAt)}
                    </span>
                    <span className={`rounded border px-2 py-0.5 text-xs font-bold ${expClass}`}>
                      {item.categoryLabel || item.category}
                    </span>
                  </div>
                  {item.url && item.url.startsWith("http") && (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
                    >
                      Source <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>

                <h3 className="text-[14px] font-bold leading-snug text-foreground">
                  {item.headline}
                </h3>

                {item.factSummary && (
                  <p className="text-[13px] leading-relaxed text-muted-foreground">
                    {item.factSummary}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
