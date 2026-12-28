import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Clock,
  Globe,
  History,
  Lock,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import type {
  IndexQuotePoint,
  PremarketSentimentClassification,
  TradingOpportunityCandidate,
} from "@/lib/premarket-engine";
import type { PremarketIntelligenceSnapshot } from "@/lib/premarket.functions";
import { PreMarketBriefView } from "@/components/PreMarketBriefView";

async function fetchPremarketSnapshot(
  forceRefresh = false,
): Promise<PremarketIntelligenceSnapshot> {
  const qs = forceRefresh ? "?refresh=1" : "";
  const res = await fetch(`/api/premarket/overview${qs}`, {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Pre-market service returned HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    ok: boolean;
    data?: PremarketIntelligenceSnapshot;
    error?: string;
  };
  if (!json.ok || !json.data) {
    throw new Error(json.error ?? "Unavailable");
  }
  return json.data;
}

function fmtSignedPct(v: number | null | undefined, dp = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(dp)}%`;
}

function fmtNum(v: number | null | undefined, dp = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return v.toLocaleString("en-IN", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

function fmtIstTime(iso: string | null | undefined): string {
  if (!iso) return "Unavailable";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return (
    new Date(ts).toLocaleTimeString("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }) + " IST"
  );
}

function sentimentTone(classification: PremarketSentimentClassification) {
  switch (classification) {
    case "Strong Positive":
      return {
        text: "text-emerald-400",
        bg: "bg-emerald-500/15",
        border: "border-emerald-500/35",
        hex: "#34d399",
      };
    case "Positive":
      return {
        text: "text-teal-300",
        bg: "bg-teal-500/10",
        border: "border-teal-500/30",
        hex: "#5eead4",
      };
    case "Strong Negative":
      return {
        text: "text-rose-400",
        bg: "bg-rose-500/15",
        border: "border-rose-500/35",
        hex: "#fb7185",
      };
    case "Negative":
      return {
        text: "text-orange-400",
        bg: "bg-orange-500/10",
        border: "border-orange-500/30",
        hex: "#fb923c",
      };
    case "Neutral / Mixed":
      return {
        text: "text-primary",
        bg: "bg-primary/10",
        border: "border-primary/30",
        hex: "#f5c451",
      };
    default:
      return {
        text: "text-muted-foreground",
        bg: "bg-muted/20",
        border: "border-border",
        hex: "#94a3b8",
      };
  }
}

function FreshnessPill({ status }: { status: string }) {
  const cls =
    status === "LIVE"
      ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
      : status === "LAST_CLOSE" || status === "DELAYED"
        ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
        : status === "STALE" || status === "UNAVAILABLE"
          ? "bg-rose-500/15 text-rose-400 border-rose-500/30"
          : "bg-muted text-muted-foreground border-border";
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${cls}`}
    >
      {status.replace(/_/g, " ")}
    </span>
  );
}

/**
 * Section D: Semi-circular SVG Market Direction Gauge (-100 to +100)
 */
function MarketDirectionGauge({
  score,
  classification,
  confidence,
}: {
  score: number | null;
  classification: PremarketSentimentClassification;
  confidence: number;
}) {
  const tone = sentimentTone(classification);
  const clamped = score === null ? 0 : Math.max(-100, Math.min(100, score));
  // Map -100..+100 -> -90 deg (left) .. +90 deg (right)
  const angleDeg = (clamped / 100) * 90;

  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-border/80 bg-background/50 p-4">
      <div className="relative w-full max-w-[230px]">
        <svg viewBox="0 0 220 125" className="w-full overflow-visible">
          {/* Gauge background arc segments (-100..+100 mapped across PI..0) */}
          <path
            d="M 20 110 A 90 90 0 0 1 42 52"
            fill="none"
            stroke="#ef4444"
            strokeOpacity="0.65"
            strokeWidth="14"
            strokeLinecap="butt"
          />
          <path
            d="M 44 50 A 90 90 0 0 1 82 24"
            fill="none"
            stroke="#fb923c"
            strokeOpacity="0.65"
            strokeWidth="14"
            strokeLinecap="butt"
          />
          <path
            d="M 85 23 A 90 90 0 0 1 135 23"
            fill="none"
            stroke="#f5c451"
            strokeOpacity="0.65"
            strokeWidth="14"
            strokeLinecap="butt"
          />
          <path
            d="M 138 24 A 90 90 0 0 1 176 50"
            fill="none"
            stroke="#2dd4bf"
            strokeOpacity="0.65"
            strokeWidth="14"
            strokeLinecap="butt"
          />
          <path
            d="M 178 52 A 90 90 0 0 1 200 110"
            fill="none"
            stroke="#10b981"
            strokeOpacity="0.7"
            strokeWidth="14"
            strokeLinecap="butt"
          />

          {/* Tick labels */}
          <text x="12" y="123" fontSize="9" fill="#94a3b8">
            -100
          </text>
          <text x="105" y="12" fontSize="9" fill="#94a3b8" textAnchor="middle">
            0
          </text>
          <text x="195" y="123" fontSize="9" fill="#94a3b8" textAnchor="end">
            +100
          </text>

          {/* Animated Needle */}
          <g transform={`translate(110, 110) rotate(${angleDeg})`}>
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="-72"
              stroke={score === null ? "#64748b" : tone.hex}
              strokeWidth="3"
              strokeLinecap="round"
            />
            <circle cx="0" cy="0" r="6" fill={score === null ? "#64748b" : tone.hex} />
          </g>
        </svg>
      </div>

      <div className="mt-1 text-center">
        <div className={`font-display text-3xl font-bold tracking-tight ${tone.text}`}>
          {score === null ? "N/A" : `${score >= 0 ? "+" : ""}${score.toFixed(1)}`}
        </div>
        <span
          className={`mt-1 inline-flex items-center rounded-full border px-3 py-0.5 text-xs font-semibold ${tone.bg} ${tone.border} ${tone.text}`}
        >
          {classification}
        </span>
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          Evidence Confidence: <span className="font-semibold text-foreground">{confidence}%</span>{" "}
          <span className="opacity-75">(not profit prob.)</span>
        </p>
      </div>
    </div>
  );
}

function IndexRow({ item }: { item: IndexQuotePoint }) {
  const pos = (item.changePct ?? 0) >= 0;
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-background/40 px-3 py-2">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-xs font-semibold text-foreground">{item.name}</span>
          <FreshnessPill status={item.freshnessStatus} />
        </div>
        <p className="truncate text-[10px] text-muted-foreground">
          {item.source} · {fmtIstTime(item.timestampIso)}
        </p>
      </div>
      <div className="shrink-0 text-right">
        <p className="text-xs font-semibold tabular-nums text-foreground">
          {item.status === "OK" ? fmtNum(item.price, 2) : "Unavailable"}
        </p>
        <p
          className={`text-[11px] font-semibold tabular-nums ${
            item.changePct === null
              ? "text-muted-foreground"
              : pos
                ? "text-emerald-400"
                : "text-rose-400"
          }`}
        >
          {fmtSignedPct(item.changePct)}
        </p>
      </div>
    </div>
  );
}

function OpportunityCard({ item }: { item: TradingOpportunityCandidate }) {
  const badgeCls =
    item.classification === "BUY CALL Candidate"
      ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/35"
      : item.classification === "BUY PUT Candidate"
        ? "bg-rose-500/15 text-rose-400 border-rose-500/35"
        : item.classification === "WATCHLIST"
          ? "bg-primary/15 text-primary border-primary/35"
          : "bg-muted/20 text-muted-foreground border-border";

  return (
    <div className="rounded-xl border border-border/80 bg-background/50 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {item.underlying}
          </span>
          <h4 className="font-display text-sm font-bold text-foreground">
            {item.contract ?? `${item.underlying} · Standing Aside`}
          </h4>
        </div>
        <div className="flex items-center gap-2">
          <FreshnessPill status={item.dataFreshness} />
          <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badgeCls}`}>
            {item.classification}
          </span>
        </div>
      </div>

      {item.entryZone && item.stopLoss !== null && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
          <div className="rounded-lg border border-border/60 bg-surface/50 px-2.5 py-1.5">
            <p className="text-[10px] text-muted-foreground">Entry Zone</p>
            <p className="font-semibold tabular-nums">
              ₹{item.entryZone.min.toFixed(1)} – ₹{item.entryZone.max.toFixed(1)}
            </p>
          </div>
          <div className="rounded-lg border border-border/60 bg-surface/50 px-2.5 py-1.5">
            <p className="text-[10px] text-muted-foreground">Stop Loss</p>
            <p className="font-semibold text-rose-400 tabular-nums">₹{item.stopLoss.toFixed(1)}</p>
          </div>
          <div className="rounded-lg border border-border/60 bg-surface/50 px-2.5 py-1.5">
            <p className="text-[10px] text-muted-foreground">Targets</p>
            <p className="font-semibold text-emerald-400 tabular-nums">
              {item.targets.map((t) => `₹${t.toFixed(0)}`).join(" / ") || "—"}
            </p>
          </div>
          <div className="rounded-lg border border-border/60 bg-surface/50 px-2.5 py-1.5">
            <p className="text-[10px] text-muted-foreground">R:R / Confidence</p>
            <p className="font-semibold tabular-nums">
              {item.riskRewardRatio ? `1:${item.riskRewardRatio.toFixed(1)}` : "—"} ·{" "}
              {item.confidenceScore}%
            </p>
          </div>
        </div>
      )}

      <p className="text-xs text-muted-foreground">{item.gateReason}</p>

      {item.supportingIndicators.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {item.supportingIndicators.map((sig) => (
            <span
              key={sig}
              className="rounded-md bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 text-[11px] text-emerald-300"
            >
              {sig}
            </span>
          ))}
        </div>
      )}

      {item.invalidationConditions.length > 0 && (
        <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">
            Invalidation Rules
          </p>
          <ul className="mt-1 space-y-0.5 text-[11px] text-amber-200/90">
            {item.invalidationConditions.map((inv) => (
              <li key={inv}>• {inv}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function PreMarketIntelligencePanel() {
  const [activeTab, setActiveTab] = useState<"brief" | "overview" | "opportunities" | "backtest">(
    "brief",
  );
  const [forceNonce, setForceNonce] = useState(0);
  const [sendingTelegram, setSendingTelegram] = useState(false);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["premarket-intelligence", forceNonce],
    queryFn: () => fetchPremarketSnapshot(forceNonce > 0),
    refetchInterval: 45_000,
    staleTime: 20_000,
  });

  const handleRefresh = () => {
    setForceNonce((n) => n + 1);
    void refetch();
  };

  const handleSendTelegram = async () => {
    setSendingTelegram(true);
    try {
      const res = await fetch("/api/public/hooks/premarket-alert", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        delivered?: number;
        classification?: string;
        premarketScore?: number | null;
        error?: string;
      };
      if (res.ok && json.ok) {
        toast.success(
          `Pre-Market Prediction sent to ${json.delivered ?? 1} Telegram chat(s) (${json.classification ?? "Outlook"}${json.premarketScore != null ? ` ${json.premarketScore}` : ""})`,
        );
      } else if (res.status === 401 || res.status === 403) {
        toast.error("Admin sign-in required to broadcast, or send /premarket in the Telegram bot.");
      } else {
        toast.error(json.error ?? `Telegram dispatch failed (HTTP ${res.status})`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Telegram dispatch failed");
    } finally {
      setSendingTelegram(false);
    }
  };

  if (activeTab === "brief" && (isLoading || error || !data)) {
    return (
      <section className="rounded-2xl border border-border bg-surface/60 p-5 space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-border/70 pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              <h2 className="font-display text-lg font-semibold">
                Pre-Market Intelligence &amp; 5-Index Directional Brief
              </h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              09:00–09:14 AM IST schedule · NIFTY 50, BANK NIFTY, SENSEX, FINNIFTY, MIDCPNIFTY
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-border bg-background/70 p-0.5 text-xs">
              {(
                [
                  { id: "brief", label: "5-Index Brief" },
                  { id: "overview", label: "Overview & Gauge" },
                  { id: "opportunities", label: "Post-9:45 Strategy" },
                  { id: "backtest", label: "History" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
                    activeTab === tab.id
                      ? "bg-primary text-primary-foreground font-semibold"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={handleSendTelegram}
              disabled={sendingTelegram}
              className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/20 cursor-pointer disabled:opacity-60"
            >
              <Send className="h-3.5 w-3.5" />
              {sendingTelegram ? "Sending…" : "Telegram Alert"}
            </button>
          </div>
        </div>
        <PreMarketBriefView />
      </section>
    );
  }

  if (isLoading) {
    return (
      <section className="rounded-2xl border border-border bg-surface/60 p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <h2 className="font-display text-lg font-semibold">Pre-Market Intelligence</h2>
          </div>
          <span className="text-xs text-muted-foreground">Collecting global &amp; IST feeds…</span>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-20 animate-pulse rounded-xl bg-background/50 border border-border/50"
            />
          ))}
        </div>
      </section>
    );
  }

  if (error || !data) {
    return (
      <section className="rounded-2xl border border-rose-500/30 bg-surface/60 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-rose-400" />
            <h2 className="font-display text-lg font-semibold">Pre-Market Intelligence</h2>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/70 px-3 py-1.5 text-xs font-medium hover:bg-accent cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
        <p className="mt-2 text-xs text-rose-300">
          Failed to load Pre-Market Intelligence feed:{" "}
          {error instanceof Error ? error.message : "Unknown error"}
        </p>
      </section>
    );
  }

  const {
    schedule,
    globalMarkets,
    indianMarkets,
    breadth,
    sentiment,
    openingObservation,
    opportunities,
    backtest,
  } = data;
  const adv = breadth.advances ?? 0;
  const dec = breadth.declines ?? 0;
  const totalBreadth = adv + dec;
  const advPct = totalBreadth > 0 ? Math.round((adv / totalBreadth) * 100) : 50;

  return (
    <section className="rounded-2xl border border-border bg-surface/60 p-5 space-y-5">
      {/* Header & Schedule Status Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-border/70 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <h2 className="font-display text-lg font-semibold">
              Pre-Market Intelligence &amp; Opening Strategy Engine
            </h2>
            <span className="rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-primary">
              {schedule.phaseLabel}
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {schedule.phaseDescription} · Clock:{" "}
            <span className="font-medium text-foreground">
              {schedule.istDateStr} {schedule.istTimeStr} IST
            </span>{" "}
            · Next: <span className="text-foreground">{schedule.nextMilestoneIst}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-border bg-background/70 p-0.5 text-xs">
            {(
              [
                { id: "brief", label: "5-Index Brief" },
                { id: "overview", label: "Overview & Gauge" },
                { id: "opportunities", label: "Post-9:45 Strategy" },
                { id: "backtest", label: `History (${backtest.evaluatedDays})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
                  activeTab === tab.id
                    ? "bg-primary text-primary-foreground font-semibold"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={handleSendTelegram}
            disabled={sendingTelegram}
            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/20 cursor-pointer disabled:opacity-60"
            title="Auto-sends daily before 09:15 AM IST (at 09:00 AM IST); click to send now"
          >
            <Send className="h-3.5 w-3.5" />
            {sendingTelegram ? "Sending…" : "Telegram Alert"}
          </button>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={isFetching}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background/70 px-3 py-1.5 text-xs font-medium hover:bg-accent cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Contradiction Alert Banner during Opening Observation / Active */}
      {openingObservation.contradictionDetected && openingObservation.contradictionReason && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
          <div>
            <p className="font-semibold text-amber-300">
              Opening Behavior Contradicts Pre-Market Bias
            </p>
            <p className="mt-0.5">{openingObservation.contradictionReason}</p>
          </div>
        </div>
      )}

      {activeTab === "brief" && <PreMarketBriefView />}

      {activeTab === "overview" && (
        <>
          {/* Section A: Top 5 Market Overview Metric Cards */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>Gift Nifty Futures</span>
                <FreshnessPill status={globalMarkets.giftNifty.freshnessStatus} />
              </div>
              <div className="mt-1.5 flex items-baseline justify-between">
                <span className="font-display text-lg font-bold tabular-nums">
                  {fmtNum(globalMarkets.giftNifty.price, 1)}
                </span>
                <span
                  className={`inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums ${
                    (globalMarkets.giftNifty.changePct ?? 0) >= 0
                      ? "text-emerald-400"
                      : "text-rose-400"
                  }`}
                >
                  {(globalMarkets.giftNifty.changePct ?? 0) >= 0 ? (
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  ) : (
                    <ArrowDownRight className="h-3.5 w-3.5" />
                  )}
                  {fmtSignedPct(globalMarkets.giftNifty.changePct)}
                </span>
              </div>
              <p className="mt-1 text-[10px] text-muted-foreground">
                Opening cue only (not guaranteed) ·{" "}
                {fmtIstTime(globalMarkets.giftNifty.timestampIso)}
              </p>
            </div>

            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>NIFTY 50 Spot</span>
                <FreshnessPill status={indianMarkets.nifty.freshnessStatus} />
              </div>
              <div className="mt-1.5 flex items-baseline justify-between">
                <span className="font-display text-lg font-bold tabular-nums">
                  {fmtNum(indianMarkets.nifty.price, 1)}
                </span>
                <span
                  className={`text-xs font-semibold tabular-nums ${
                    (indianMarkets.nifty.changePct ?? 0) >= 0 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {fmtSignedPct(indianMarkets.nifty.changePct)}
                </span>
              </div>
              <p className="mt-1 text-[10px] text-muted-foreground">
                {indianMarkets.nifty.source} · BankNifty{" "}
                {fmtSignedPct(indianMarkets.bankNifty.changePct)}
              </p>
            </div>

            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>India VIX (Risk Filter)</span>
                <FreshnessPill status={indianMarkets.indiaVix.freshnessStatus} />
              </div>
              <div className="mt-1.5 flex items-baseline justify-between">
                <span className="font-display text-lg font-bold tabular-nums">
                  {fmtNum(indianMarkets.indiaVix.price, 2)}
                </span>
                <span className="rounded bg-background px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                  {sentiment.volatilityRegime}
                </span>
              </div>
              <p className="mt-1 text-[10px] text-muted-foreground">
                Non-directional damper {sentiment.volatilityDampener.toFixed(2)}x (
                {fmtSignedPct(indianMarkets.indiaVix.changePct)})
              </p>
            </div>

            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>NSE Market Breadth</span>
                <FreshnessPill status={breadth.freshnessStatus} />
              </div>
              <div className="mt-1.5 flex items-baseline justify-between">
                <span className="font-display text-lg font-bold tabular-nums">
                  {breadth.advanceDeclineRatioDisplay}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {breadth.advances !== null
                    ? `${breadth.advances}↑ / ${breadth.declines}↓`
                    : "No Match Yet"}
                </span>
              </div>
              <p className="mt-1 truncate text-[10px] text-muted-foreground">
                {breadth.sessionType.replace(/_/g, " ")} · {breadth.source}
              </p>
            </div>

            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>Expected Opening Bias</span>
                <span className="text-[10px] font-medium text-muted-foreground">
                  Cov: {sentiment.dataCoveragePct}%
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between">
                <span
                  className={`font-display text-sm font-bold ${sentimentTone(sentiment.classification).text}`}
                >
                  {sentiment.expectedDirection.replace(/_/g, " ")}
                </span>
              </div>
              <p className="mt-1 text-[10px] text-muted-foreground">
                Score{" "}
                {sentiment.score !== null
                  ? `${sentiment.score >= 0 ? "+" : ""}${sentiment.score}`
                  : "N/A"}{" "}
                · Conf {sentiment.confidence}%
              </p>
            </div>
          </div>

          {/* Section D + C + E: Gauge + Component Breakdown + Opening Monitor */}
          <div className="grid gap-4 lg:grid-cols-12">
            {/* Market Direction Gauge */}
            <div className="lg:col-span-4 space-y-3">
              <MarketDirectionGauge
                score={sentiment.score}
                classification={sentiment.classification}
                confidence={sentiment.confidence}
              />

              {/* Supporting & Conflicting Signals */}
              <div className="rounded-xl border border-border/70 bg-background/40 p-3.5 space-y-2 text-xs">
                {sentiment.supportingReasons.length > 0 && (
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
                      Supporting Evidence
                    </p>
                    <ul className="mt-1 space-y-1 text-[11px] text-muted-foreground">
                      {sentiment.supportingReasons.map((r) => (
                        <li key={r}>• {r}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {sentiment.conflictingSignals.length > 0 && (
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-400">
                      Conflicting / Risk Factors
                    </p>
                    <ul className="mt-1 space-y-1 text-[11px] text-amber-200/90">
                      {sentiment.conflictingSignals.map((r) => (
                        <li key={r}>• {r}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {sentiment.missingInputs.length > 0 && (
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-rose-400">
                      Missing / Excluded Feeds
                    </p>
                    <ul className="mt-1 space-y-1 text-[11px] text-rose-300/90">
                      {sentiment.missingInputs.map((m) => (
                        <li key={m}>• {m}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <p className="pt-1 border-t border-border/60 text-[10px] text-muted-foreground">
                  {sentiment.disclaimer}
                </p>
              </div>
            </div>

            {/* Middle & Right: 4 Weighted Component Bars + Breadth Bar + Opening Confirmation */}
            <div className="lg:col-span-8 space-y-4">
              {/* Component Breakdown */}
              <div className="rounded-xl border border-border/70 bg-background/40 p-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="font-display text-sm font-semibold flex items-center gap-1.5">
                    <BarChart3 className="h-4 w-4 text-primary" /> Sentiment Model Components (
                    {sentiment.version})
                  </h3>
                  <span className="text-[11px] text-muted-foreground">
                    Updated {fmtIstTime(sentiment.computedAtIso)}
                  </span>
                </div>
                <div className="space-y-2.5">
                  {sentiment.components.map((comp) => (
                    <div
                      key={comp.id}
                      className="rounded-lg border border-border/60 bg-surface/40 px-3 py-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-foreground">{comp.label}</span>
                          <span className="rounded bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            Weight {Math.round(comp.weight * 100)}%
                          </span>
                          <FreshnessPill status={comp.freshnessStatus} />
                        </div>
                        <span className="font-mono text-xs font-semibold">
                          {comp.id === "indiaVixVolatility"
                            ? "Non-Directional"
                            : comp.rawScore !== null
                              ? `${comp.rawScore >= 0 ? "+" : ""}${comp.rawScore.toFixed(1)}`
                              : "Unavailable"}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-muted-foreground">{comp.summary}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Section C: Market Breadth Visual + Section E: Opening Confirmation */}
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-border/70 bg-background/40 p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-sm font-semibold flex items-center gap-1.5">
                      <Activity className="h-4 w-4 text-primary" /> NSE Breadth Monitor
                    </h3>
                    <FreshnessPill status={breadth.freshnessStatus} />
                  </div>
                  {breadth.status === "OK" && totalBreadth > 0 ? (
                    <>
                      <div className="flex justify-between text-xs font-medium">
                        <span className="text-emerald-400">Advances: {breadth.advances}</span>
                        <span className="text-muted-foreground">
                          Unch: {breadth.unchanged ?? 0}
                        </span>
                        <span className="text-rose-400">Declines: {breadth.declines}</span>
                      </div>
                      <div className="flex h-2.5 overflow-hidden rounded-full bg-rose-500/30">
                        <div
                          className="h-full bg-emerald-400 transition-all"
                          style={{ width: `${advPct}%` }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] text-muted-foreground">
                        <span>A/D Ratio: {breadth.advanceDeclineRatioDisplay}</span>
                        <span>Universe: {breadth.totalStocks} stocks</span>
                      </div>
                    </>
                  ) : (
                    <p className="text-xs text-muted-foreground py-2">
                      {breadth.note ?? "NSE pre-open or live breadth is currently unavailable."}
                    </p>
                  )}
                  <p className="text-[10px] text-muted-foreground">
                    Session: {breadth.sessionType.replace(/_/g, " ")} · Source: {breadth.source}
                  </p>
                </div>

                {/* Section E: Opening Confirmation (09:15-09:45 IST) */}
                <div className="rounded-xl border border-border/70 bg-background/40 p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-sm font-semibold flex items-center gap-1.5">
                      <Clock className="h-4 w-4 text-primary" /> Opening Confirmation (9:15–9:45)
                    </h3>
                    <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {openingObservation.alignmentWithPremarket.replace(/_/g, " ")}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-[10px] text-muted-foreground">Gap / Open Type</span>
                      <p className="font-semibold">
                        {openingObservation.gapType.replace(/_/g, " ")} (
                        {fmtSignedPct(openingObservation.gapPct)})
                      </p>
                    </div>
                    <div>
                      <span className="text-[10px] text-muted-foreground">
                        Price Action Behavior
                      </span>
                      <p className="font-semibold">
                        {openingObservation.behavior.replace(/_/g, " ")}
                      </p>
                    </div>
                    <div>
                      <span className="text-[10px] text-muted-foreground">30m Opening Range</span>
                      <p className="font-semibold tabular-nums">
                        {openingObservation.openingRangeLow !== null &&
                        openingObservation.openingRangeHigh !== null
                          ? `${openingObservation.openingRangeLow.toFixed(0)} – ${openingObservation.openingRangeHigh.toFixed(0)}`
                          : "Awaiting 9:15–9:45 bars"}
                      </p>
                    </div>
                    <div>
                      <span className="text-[10px] text-muted-foreground">VWAP Status</span>
                      <p className="font-semibold">
                        {openingObservation.priceVsVwap.replace(/_/g, " ")}
                      </p>
                    </div>
                  </div>
                  <ul className="space-y-0.5 text-[11px] text-muted-foreground pt-1 border-t border-border/50">
                    {openingObservation.summaryNotes.slice(0, 2).map((n) => (
                      <li key={n}>• {n}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </div>

          {/* Section B: Global Market Monitor (Asia + US + Overnight News) */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-border/70 bg-background/40 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold flex items-center gap-1.5">
                  <Globe className="h-4 w-4 text-primary" /> Gift Nifty &amp; Asian Markets
                </h3>
                <span className="text-[10px] text-muted-foreground">
                  Overnight &amp; Morning Asia Session
                </span>
              </div>
              <div className="space-y-2">
                <IndexRow item={globalMarkets.giftNifty} />
                {globalMarkets.asianIndices.map((idx) => (
                  <IndexRow key={idx.id} item={idx} />
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-border/70 bg-background/40 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="font-display text-sm font-semibold flex items-center gap-1.5">
                  <TrendingUp className="h-4 w-4 text-primary" /> US Markets Monitor
                </h3>
                <span className="truncate max-w-[230px] text-[10px] text-muted-foreground">
                  {globalMarkets.usSessionText}
                </span>
              </div>
              <div className="space-y-2">
                {globalMarkets.usIndices.map((idx) => (
                  <IndexRow key={idx.id} item={idx} />
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Section F: Post-9:45 Trading Opportunities */}
      {activeTab === "opportunities" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-background/50 px-4 py-3">
            <div className="flex items-center gap-2">
              {opportunities.gateStatus === "ACTIVE_POST_945" ? (
                <TrendingUp className="h-4 w-4 text-emerald-400" />
              ) : (
                <Lock className="h-4 w-4 text-amber-400" />
              )}
              <div>
                <p className="text-xs font-semibold text-foreground">
                  Strategy Activation Gate: {opportunities.gateStatus.replace(/_/g, " ")}
                </p>
                <p className="text-[11px] text-muted-foreground">{opportunities.gateReason}</p>
              </div>
            </div>
            <span className="text-[11px] text-muted-foreground">
              Evaluates only after 09:45 IST
            </span>
          </div>

          {opportunities.items.length === 0 ? (
            <div className="rounded-xl border border-border/70 bg-background/40 p-6 text-center text-xs text-muted-foreground">
              <TrendingDown className="mx-auto mb-2 h-5 w-5 text-muted-foreground/70" />
              {opportunities.gateReason}
            </div>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {opportunities.items.map((item) => (
                <OpportunityCard key={item.underlying} item={item} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Section G: Historical Backtesting & Prediction Tracking */}
      {activeTab === "backtest" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs text-amber-200 flex items-start gap-2">
            <History className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
            <div>
              <p className="font-semibold text-amber-300">Empirical Model Calibration Status</p>
              <p className="mt-0.5">{backtest.sufficiencyNote}</p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <p className="text-[10px] text-muted-foreground">Recorded / Evaluated Days</p>
              <p className="mt-1 font-display text-lg font-bold">
                {backtest.totalRecordedDays} / {backtest.evaluatedDays}
              </p>
            </div>
            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <p className="text-[10px] text-muted-foreground">Directional Accuracy</p>
              <p className="mt-1 font-display text-lg font-bold">
                {backtest.directionalAccuracyPct !== null
                  ? `${backtest.directionalAccuracyPct}%`
                  : "Insufficient"}
              </p>
            </div>
            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <p className="text-[10px] text-muted-foreground">Bullish Prec / Recall</p>
              <p className="mt-1 font-display text-lg font-bold">
                {backtest.bullishPrecisionPct !== null ? `${backtest.bullishPrecisionPct}%` : "—"} /{" "}
                {backtest.bullishRecallPct !== null ? `${backtest.bullishRecallPct}%` : "—"}
              </p>
            </div>
            <div className="rounded-xl border border-border/70 bg-background/50 p-3.5">
              <p className="text-[10px] text-muted-foreground">Bearish Prec / Recall</p>
              <p className="mt-1 font-display text-lg font-bold">
                {backtest.bearishPrecisionPct !== null ? `${backtest.bearishPrecisionPct}%` : "—"} /{" "}
                {backtest.bearishRecallPct !== null ? `${backtest.bearishRecallPct}%` : "—"}
              </p>
            </div>
          </div>

          {data.recentHistory.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-border/70 bg-background/40">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border/70 text-[10px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Date (IST)</th>
                    <th className="px-3 py-2">Score</th>
                    <th className="px-3 py-2">Gift Nifty</th>
                    <th className="px-3 py-2">VIX</th>
                    <th className="px-3 py-2">Nifty Open</th>
                    <th className="px-3 py-2">Close</th>
                    <th className="px-3 py-2">Outcome</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {data.recentHistory.map((row) => (
                    <tr key={row.dateIst}>
                      <td className="px-3 py-2 font-mono">{row.dateIst}</td>
                      <td className="px-3 py-2 font-semibold">
                        {row.premarketScore !== null
                          ? `${row.premarketScore} (${row.classification})`
                          : "—"}
                      </td>
                      <td className="px-3 py-2">{fmtSignedPct(row.giftNiftyPct)}</td>
                      <td className="px-3 py-2">{fmtNum(row.indiaVix, 2)}</td>
                      <td className="px-3 py-2">{fmtNum(row.niftyOpen, 1)}</td>
                      <td className="px-3 py-2">{fmtNum(row.niftyClose, 1)}</td>
                      <td className="px-3 py-2">{row.actualDirection ?? "Pending"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
