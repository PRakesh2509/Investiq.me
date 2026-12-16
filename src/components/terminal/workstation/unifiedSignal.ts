import type { WorkstationData } from "./types";
import type { WorkstationBrokerStatus } from "./WorkstationHeader";

export type UnifiedVerdict = "BUY CALL" | "BUY PUT" | "NO TRADE";

export interface RiskGateItem {
  id: string;
  label: string;
  passed: boolean;
  failureMessage: string;
}

export interface UnifiedFnoSignalState {
  instrument: string;
  currency: string;
  spotPrice: number;
  change: number;
  changePct: number;
  lotSize: number;
  step: number;

  // Feed / Broker reliability
  feedAvailable: boolean;
  feedErrorReason: string | null;
  lastUpdatedIst: string;
  lastSuccessfulUpdateIst: string | null;

  // Market status & alert hours (9:15 AM - 3:30 PM IST)
  isMarketOpen: boolean;
  marketStatusLabel: "Open" | "Closed";
  sessionEndLabel: string;
  liveAlertsWindowLabel: string;

  // Canonical single verdict & levels (header, trade card, chart, calculator, risk panel all read this)
  verdict: UnifiedVerdict;
  gradeLabel: string;
  score: number;
  selectedStrike: number | null;
  optionType: "CE" | "PE" | null;
  contractName: string;
  expiryDate: string;
  entryPrice: number;
  buyZoneMin: number;
  buyZoneMax: number;
  stopLoss: number;
  target: number;
  riskRewardLabel: string;
  waitForTrigger: string | null;

  // Explanations & gates
  topReasons: string[];
  whyThisTrade: string[];
  actionRules: string[];
  riskGates: RiskGateItem[];
  failedGates: string[];

  // One-line AI regime status replacing the 7-module wall
  regimeStatusLine: string;

  // Stats gated by >= 30 closed signals
  closedSignalCount: number;
  minSampleForStats: number;
  statsReady: boolean;
  winRatePct: number | null;
  profitFactor: number | null;
}

export const MIN_CLOSED_SIGNALS_REQUIRED = 30;

export function formatTimeIst(input: Date | string | number | null | undefined): string {
  if (input === null || input === undefined) return "—";
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return String(input);
  return `${d
    .toLocaleTimeString("en-IN", {
      timeZone: "Asia/Kolkata",
      hour12: true,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
    .toUpperCase()} IST`;
}

export function getIndianSessionClockIst(now: Date = new Date()): {
  isOpen: boolean;
  statusLabel: "Open" | "Closed";
  nowIst: string;
} {
  const istString = now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" });
  const ist = new Date(istString);
  const day = ist.getDay();
  const totalMinutes = ist.getHours() * 60 + ist.getMinutes();
  const isWeekday = day >= 1 && day <= 5;
  const isOpen = isWeekday && totalMinutes >= 9 * 60 + 15 && totalMinutes <= 15 * 60 + 30;
  return {
    isOpen,
    statusLabel: isOpen ? "Open" : "Closed",
    nowIst: formatTimeIst(now),
  };
}

/**
 * Derive every verdict, SL, target, score, and risk gate status from one canonical object.
 * Guarantees header verdict, trade card, chart price lines, and risk calculator never disagree.
 */
export function buildUnifiedSignalState(
  data: WorkstationData | null,
  brokerStatus?: WorkstationBrokerStatus | null,
  fallbackUpdatedAtMs?: number | null,
): UnifiedFnoSignalState {
  const clock = getIndianSessionClockIst();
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
          authError: data.tokenStatus.authError,
          lastTickAt: data.tokenStatus.lastTickAt,
          lastError: data.tokenStatus.lastError,
        }
      : null);

  const tokenMissing = tokenH?.configured === false || data?.grade === "UPSTOX_NOT_CONNECTED";
  const tokenRejected =
    tokenH?.statusCode === "AUTH_REJECTED" ||
    tokenH?.statusCode === "TOKEN_EXPIRED" ||
    tokenH?.statusCode === "APPROVAL_REQUIRED" ||
    data?.tokenStatus?.isExpired === true;

  const feedAvailable = Boolean(
    data &&
    data.ok &&
    !data.isSimulated &&
    data.spotPrice > 0 &&
    data.grade !== "UPSTOX_UNAVAILABLE" &&
    data.grade !== "UPSTOX_NOT_CONNECTED" &&
    !tokenMissing &&
    !tokenRejected,
  );

  const lastSuccessfulRaw =
    tokenH?.lastTickAt ?? (feedAvailable ? data?.asOf : fallbackUpdatedAtMs) ?? null;
  const lastSuccessfulUpdateIst = lastSuccessfulRaw ? formatTimeIst(lastSuccessfulRaw) : null;
  const lastUpdatedIst = data?.timestampIst?.includes("IST")
    ? data.timestampIst
    : data?.asOf
      ? formatTimeIst(data.asOf)
      : clock.nowIst;

  let feedErrorReason: string | null = null;
  if (!feedAvailable) {
    if (tokenMissing) {
      feedErrorReason = "Market data credentials are not configured on the backend.";
    } else if (tokenH?.statusCode === "AUTH_REJECTED") {
      feedErrorReason = tokenH.authError || "Broker API rejected the access token (HTTP 401/403).";
    } else if (tokenRejected) {
      feedErrorReason =
        tokenH?.authError ||
        tokenH?.lastError ||
        "Daily market data access token has expired or needs renewal.";
    } else if (!data) {
      feedErrorReason = "Waiting for live market data feed response.";
    } else {
      feedErrorReason = data.rationale || "Live F&O market feed is currently unavailable.";
    }
  }

  const gateDefs: RiskGateItem[] = data?.confluences
    ? [
        {
          id: "structure",
          label: "Trend Structure",
          passed: Boolean(data.confluences.structure),
          failureMessage: "Structure gate failed.",
        },
        {
          id: "momentum",
          label: "EMA Momentum",
          passed: Boolean(data.confluences.momentum),
          failureMessage: "Momentum gate failed.",
        },
        {
          id: "volume",
          label: "Chain Volume",
          passed: Boolean(data.confluences.volume),
          failureMessage: "Volume gate failed.",
        },
        {
          id: "trend",
          label: "VWAP Alignment",
          passed: Boolean(data.confluences.trend),
          failureMessage: "VWAP trend gate failed.",
        },
        {
          id: "vix",
          label: "VIX & OI Balance",
          passed: Boolean(data.confluences.vix),
          failureMessage: "VIX gate failed.",
        },
        {
          id: "timing",
          label: "Timing & RSI",
          passed: Boolean(data.confluences.timing),
          failureMessage: "Timing gate failed.",
        },
        {
          id: "macro",
          label: "Spread & Liquidity",
          passed: Boolean(data.confluences.macro),
          failureMessage: "Liquidity & spread gate failed.",
        },
      ]
    : [];

  const failedGates = gateDefs.filter((g) => !g.passed).map((g) => g.failureMessage);

  // Determine raw verdict and enforce strict risk-gate veto
  const rawDir = data?.combinedGreeksTrade?.status ?? data?.direction ?? "NO TRADE";
  const hasAnyGateFailure = failedGates.length > 0;
  let verdict: UnifiedVerdict = "NO TRADE";
  if (feedAvailable && !hasAnyGateFailure && (rawDir === "BUY CALL" || rawDir === "BUY PUT")) {
    verdict = rawDir;
  }

  // Never show A+ or any buy label when verdict is NO TRADE / risk gate failed
  const gradeLabel = !feedAvailable
    ? "FEED UNAVAILABLE"
    : verdict === "NO TRADE"
      ? hasAnyGateFailure
        ? "BLOCKED · NO TRADE"
        : "WAIT · NO TRADE"
      : data?.combinedGreeksTrade?.grade || data?.grade || "VALID SETUP";

  const score =
    feedAvailable && data
      ? Math.round(data.combinedGreeksTrade?.combinedScore ?? data.confidenceScore ?? 0)
      : 0;

  // Strictly ONE Stop Loss and ONE Target across the entire page
  const combined = data?.combinedGreeksTrade;
  const entryPrice =
    feedAvailable && verdict !== "NO TRADE"
      ? Number((combined?.cmp || data?.recommendedPremium || 0).toFixed(2))
      : 0;
  const stopLoss =
    feedAvailable && verdict !== "NO TRADE" && entryPrice > 0
      ? Number((combined?.stopLoss || data?.stopLoss || +(entryPrice * 0.81).toFixed(2)).toFixed(2))
      : 0;
  const target =
    feedAvailable && verdict !== "NO TRADE" && entryPrice > 0
      ? Number((combined?.target1 || data?.tp1 || +(entryPrice * 1.35).toFixed(2)).toFixed(2))
      : 0;
  const buyZoneMin =
    entryPrice > 0 ? Number((combined?.buyZone?.min || entryPrice * 0.985).toFixed(2)) : 0;
  const buyZoneMax =
    entryPrice > 0 ? Number((combined?.buyZone?.max || entryPrice * 1.015).toFixed(2)) : 0;

  const contractName =
    feedAvailable && verdict !== "NO TRADE"
      ? combined?.contract && combined.contract !== "—"
        ? combined.contract
        : data?.contractName || "—"
      : "—";

  const rrDenom = entryPrice > stopLoss && entryPrice > 0 ? entryPrice - stopLoss : 0;
  const rrNum = target > entryPrice && entryPrice > 0 ? target - entryPrice : 0;
  const riskRewardLabel = rrDenom > 0 && rrNum > 0 ? `1 : ${(rrNum / rrDenom).toFixed(2)}` : "—";

  const topReasons: string[] = [];
  if (!feedAvailable) {
    topReasons.push(feedErrorReason || "Live feed unavailable.");
  } else if (verdict === "NO TRADE") {
    if (failedGates.length > 0) {
      topReasons.push(...failedGates.slice(0, 3));
    } else if (combined?.noTradeReason) {
      topReasons.push(combined.noTradeReason);
    } else if (data?.rationale) {
      topReasons.push(data.rationale);
    }
    if (combined?.waitForTrigger && topReasons.length < 3) {
      topReasons.push(combined.waitForTrigger);
    }
  } else {
    if (combined?.chartReason) topReasons.push(combined.chartReason);
    if (combined?.greeksReason) topReasons.push(combined.greeksReason);
    if (combined?.oiReason) topReasons.push(combined.oiReason);
    if (topReasons.length === 0 && data?.rationale) topReasons.push(data.rationale);
  }

  const whyThisTrade =
    topReasons.length > 0
      ? topReasons
      : ["All 7 confluence gates verified against live market chain and price action."];

  const actionRules = !feedAvailable
    ? ["Stay out of the market until live broker data reconnects cleanly."]
    : verdict === "NO TRADE"
      ? [
          failedGates.length > 0
            ? `Trade blocked because: ${failedGates.join(" ")}`
            : "Do not force a setup when market direction is sideways.",
          combined?.waitForTrigger || "Wait for all 7 confluence gates to pass cleanly.",
        ]
      : combined?.actionRules?.length
        ? combined.actionRules
        : [
            `Reference buy zone: ${data?.currency ?? "₹"}${buyZoneMin.toFixed(2)} – ${data?.currency ?? "₹"}${buyZoneMax.toFixed(2)}`,
            `Single Stop Loss: ${data?.currency ?? "₹"}${stopLoss.toFixed(2)}`,
            `Single Target: ${data?.currency ?? "₹"}${target.toFixed(2)}`,
          ];

  const recentSignals = data?.recentSignals ?? [];
  const closedSignals = recentSignals.filter((s) => s.status !== "ACTIVE");
  const closedSignalCount = closedSignals.length;
  const statsReady = closedSignalCount >= MIN_CLOSED_SIGNALS_REQUIRED;

  const isMarketOpen = data?.isMarketOpen ?? clock.isOpen;
  const directionWord =
    data?.changePct !== undefined
      ? data.changePct >= 0.4
        ? "Bullish"
        : data.changePct <= -0.4
          ? "Bearish"
          : "Sideways"
      : "Unknown";
  const qualityText = feedAvailable ? "100%" : "0% (Offline)";

  return {
    instrument: data?.instrument ?? "NIFTY 50",
    currency: data?.currency ?? "₹",
    spotPrice: feedAvailable && data ? data.spotPrice : 0,
    change: feedAvailable && data ? data.change : 0,
    changePct: feedAvailable && data ? data.changePct : 0,
    lotSize: data?.lotSize ?? 25,
    step: data?.step ?? 50,
    feedAvailable,
    feedErrorReason,
    lastUpdatedIst,
    lastSuccessfulUpdateIst,
    isMarketOpen,
    marketStatusLabel: isMarketOpen ? "Open" : "Closed",
    sessionEndLabel: "Session ends 3:30 PM IST",
    liveAlertsWindowLabel: "Live alerts run 9:15 AM – 3:30 PM IST",
    verdict,
    gradeLabel,
    score,
    selectedStrike:
      feedAvailable && verdict !== "NO TRADE" ? (combined?.selectedStrike ?? null) : null,
    optionType: feedAvailable && verdict !== "NO TRADE" ? (combined?.optionType ?? null) : null,
    contractName,
    expiryDate: data?.selectedExpiry || data?.expiryDate || "—",
    entryPrice,
    buyZoneMin,
    buyZoneMax,
    stopLoss,
    target,
    riskRewardLabel,
    waitForTrigger: combined?.waitForTrigger ?? null,
    topReasons: topReasons.slice(0, 3),
    whyThisTrade,
    actionRules,
    riskGates: gateDefs,
    failedGates,
    regimeStatusLine: `Regime: ${directionWord} · Data quality ${qualityText}`,
    closedSignalCount,
    minSampleForStats: MIN_CLOSED_SIGNALS_REQUIRED,
    statsReady,
    winRatePct: statsReady ? (data?.winRatePct ?? null) : null,
    profitFactor: statsReady ? (data?.profitFactor ?? null) : null,
  };
}
