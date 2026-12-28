/**
 * InvestIQ 5-Index Pre-Market Directional Brief & Alert Engine (`premarket-brief-engine.ts`)
 *
 * Pure, deterministic scoring & expected-range engine running cleanly alongside the existing
 * macro pre-market sentiment gauge (-100..+100).
 *
 * Covered Indices (exact 5):
 *   NIFTY 50, BANK NIFTY, SENSEX, FINNIFTY, MIDCPNIFTY
 *
 * Scoring Weights (-1 to +1):
 *   - Gift Nifty vs NIFTY Prev Close : 0.45  (+1 if gap > +0.25%, -1 if gap < -0.25%, else 0)
 *   - US Markets (Avg SPX & Nasdaq)  : 0.30  (+1 if avg > +0.50%, -1 if avg < -0.50%, else 0)
 *   - NSE Breadth (Adv / Dec Ratio)  : 0.25  (+1 if ratio > 1.2, -1 if ratio < 0.8, else 0)
 *
 * Expected Range:
 *   - NIFTY 50, SENSEX, FINNIFTY, MIDCPNIFTY : dailyMove = India VIX / sqrt(252) (%)
 *   - BANK NIFTY                             : 20-day realized volatility (std dev of daily log returns)
 *   - VIX > 15 ("elevated volatility") widens range by 1.25x and lowers confidence one level.
 *   - VIX never alters bias direction.
 */

export const BRIEF_INDICES = [
  "NIFTY 50",
  "BANK NIFTY",
  "SENSEX",
  "FINNIFTY",
  "MIDCPNIFTY",
] as const;

export type BriefIndexName = (typeof BRIEF_INDICES)[number];

export const BRIEF_VOLATILITY_REMINDER =
  "The opening 30 minutes are volatile. Wait until 9:45 AM before looking for trades.";

export const BRIEF_DISCLAIMER_FOOTER =
  "Pre-market indicators are probabilistic and not investment advice.";

export type BriefRunStage =
  | "CLOSED_HOLIDAY_OR_WEEKEND"
  | "AWAITING_900_IST"
  | "FIRST_0900"
  | "REFRESH_0910"
  | "LOCKED_0914";

export type BriefBias = "Bullish" | "Bearish" | "Neutral" | "Insufficient data";
export type BriefStrength = "mild" | "moderate" | "strong" | null;
export type BriefConfidence = "High" | "Medium" | "Low";
export type BriefVixRegime = "normal volatility" | "elevated volatility" | "unavailable";

export interface RealizedVol20dResult {
  status: "AVAILABLE" | "UNAVAILABLE";
  sampleReturnsCount: number;
  dailyVolPct: number | null;
  annualizedVolPct: number | null;
  note?: string;
}

export interface BriefInputRow {
  key: "gift_nifty" | "us_markets" | "dow_jones" | "india_vix" | "nse_breadth" | "pre_open";
  label: string;
  valueDisplay: string;
  signal: -1 | 0 | 1 | null;
  weight: number | null;
  status: "AVAILABLE" | "COMPUTED" | "PROXY" | "UNAVAILABLE";
  source: string;
  note?: string;
}

export interface IndexPreOpenQuote {
  index: BriefIndexName;
  previousClose: number | null;
  indicativeOpen: number | null;
  realizedVol20d: RealizedVol20dResult;
  source: string;
}

export interface BriefRawInputs {
  istDateStr: string;
  istTimeStr: string;
  minutesSinceMidnightIst: number;
  isTradingDay: boolean;
  holidayName?: string | null;
  upstoxConnected: boolean;
  upstoxStatusReason: string;
  giftNiftyPrice: number | null;
  giftNiftySource: string;
  sp500ChangePct: number | null;
  nasdaqChangePct: number | null;
  dowChangePct: number | null;
  usSource: string;
  indiaVix: number | null;
  indiaVixSource: string;
  breadth: {
    advances: number | null;
    declines: number | null;
    unchanged: number | null;
    mode: "computed" | "direct" | "unavailable";
    source: string;
    note?: string;
  };
  indices: Record<BriefIndexName, IndexPreOpenQuote>;
}

export interface IndexBriefOutput {
  index: BriefIndexName;
  previousClose: number | null;
  realizedVol20dAnnualizedPct: number | null;
  realizedVol20dDailyPct: number | null;
  indicativePreOpen: number | null;
  bias: BriefBias;
  strength: BriefStrength;
  compositeScore: number | null;
  estimatedOpen: number | null;
  gapUsedPct: number | null;
  gapSourceLabel: "gift" | "indicative" | "proxy" | "unavailable";
  expectedRange: {
    low: number;
    high: number;
    dailyMovePct: number;
    widenedMovePct: number;
    volatilityBasis: "INDIA_VIX" | "BANK_NIFTY_20D_RV";
  } | null;
  rangeUnavailableReason?: string;
  confidence: BriefConfidence;
  vixRegime: BriefVixRegime;
  inputTable: BriefInputRow[];
  timestampIst: string;
}

export interface PreMarketFiveIndexBrief {
  status: "OK" | "UPSTOX_UNAVAILABLE" | "MARKET_CLOSED";
  statusReason: string;
  istDateStr: string;
  istTimeStr: string;
  timestampIst: string;
  runStage: BriefRunStage;
  locked: boolean;
  lockedAtIst: string | null;
  bias: BriefBias;
  strength: BriefStrength;
  compositeScore: number | null;
  confidence: BriefConfidence;
  vixRegime: BriefVixRegime;
  indiaVixValue: number | null;
  giftGapPct: number | null;
  usAvgPct: number | null;
  breadthRatio: number | null;
  breadthLabel: "computed" | "direct" | "unavailable";
  unavailableInputs: string[];
  inputTable: BriefInputRow[];
  indices: IndexBriefOutput[];
  reminder: string;
  disclaimer: string;
}

function round(n: number, dp = 2): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

/**
 * Sample standard deviation of the most recent 20 daily log returns (21 daily closes).
 * Returns unavailable if fewer than 20 valid log returns exist (never fabricates).
 */
export function computeRealizedVolatility20d(dailyCloses: number[]): RealizedVol20dResult {
  const clean = dailyCloses.filter((c) => typeof c === "number" && Number.isFinite(c) && c > 0);
  if (clean.length < 21) {
    return {
      status: "UNAVAILABLE",
      sampleReturnsCount: Math.max(0, clean.length - 1),
      dailyVolPct: null,
      annualizedVolPct: null,
      note: `Requires >= 21 daily closes for 20 log returns (got ${clean.length}).`,
    };
  }

  const slice = clean.slice(-21);
  const returns: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    returns.push(Math.log(slice[i]! / slice[i - 1]!));
  }

  const n = returns.length;
  const mean = returns.reduce((s, r) => s + r, 0) / n;
  const variance = returns.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, n - 1);
  const dailyStd = Math.sqrt(variance);
  return {
    status: "AVAILABLE",
    sampleReturnsCount: n,
    dailyVolPct: round(dailyStd * 100, 4),
    annualizedVolPct: round(dailyStd * Math.sqrt(252) * 100, 2),
  };
}

export function resolveBriefRunStage(params: {
  isTradingDay: boolean;
  minutesSinceMidnightIst: number;
  existingLocked?: boolean;
}): BriefRunStage {
  if (!params.isTradingDay) return "CLOSED_HOLIDAY_OR_WEEKEND";
  if (params.existingLocked || params.minutesSinceMidnightIst >= 9 * 60 + 14) {
    return "LOCKED_0914";
  }
  if (params.minutesSinceMidnightIst < 9 * 60) return "AWAITING_900_IST";
  if (params.minutesSinceMidnightIst < 9 * 60 + 10) return "FIRST_0900";
  return "REFRESH_0910";
}

function classifyStrength(absScore: number): BriefStrength {
  if (absScore > 0.75) return "strong";
  if (absScore >= 0.5) return "moderate";
  if (absScore >= 0.25) return "mild";
  return null;
}

function lowerConfidenceOneLevel(c: BriefConfidence): BriefConfidence {
  if (c === "High") return "Medium";
  return "Low";
}

/**
 * Pure deterministic builder for the 5-Index Pre-Market Directional Brief.
 */
export function buildPreMarketFiveIndexBrief(
  raw: BriefRawInputs,
  opts?: { forceLock?: boolean; lockedAtIso?: string | null },
): PreMarketFiveIndexBrief {
  const timestampIst = `${raw.istDateStr} ${raw.istTimeStr} IST`;
  const runStage = resolveBriefRunStage({
    isTradingDay: raw.isTradingDay,
    minutesSinceMidnightIst: raw.minutesSinceMidnightIst,
    existingLocked: opts?.forceLock,
  });

  if (!raw.upstoxConnected) {
    return {
      status: "UPSTOX_UNAVAILABLE",
      statusReason:
        raw.upstoxStatusReason || "Upstox access token is missing, expired, or rejected.",
      istDateStr: raw.istDateStr,
      istTimeStr: raw.istTimeStr,
      timestampIst,
      runStage,
      locked: false,
      lockedAtIst: null,
      bias: "Insufficient data",
      strength: null,
      compositeScore: null,
      confidence: "Low",
      vixRegime: "unavailable",
      indiaVixValue: null,
      giftGapPct: null,
      usAvgPct: null,
      breadthRatio: null,
      breadthLabel: "unavailable",
      unavailableInputs: [
        "Upstox token unavailable — previous closes, India VIX, breadth, and 20d realized volatility halted.",
      ],
      inputTable: [],
      indices: [],
      reminder: BRIEF_VOLATILITY_REMINDER,
      disclaimer: BRIEF_DISCLAIMER_FOOTER,
    };
  }

  const unavailableInputs: string[] = [];

  // 1. Gift Nifty vs NIFTY 50 previous close -> Gift signal (0.45)
  const niftyPrevClose = raw.indices["NIFTY 50"]?.previousClose ?? null;
  let giftGapPct: number | null = null;
  let giftSignal: -1 | 0 | 1 | null = null;
  if (
    raw.giftNiftyPrice !== null &&
    Number.isFinite(raw.giftNiftyPrice) &&
    raw.giftNiftyPrice > 0 &&
    niftyPrevClose !== null &&
    Number.isFinite(niftyPrevClose) &&
    niftyPrevClose > 0
  ) {
    giftGapPct = round(((raw.giftNiftyPrice - niftyPrevClose) / niftyPrevClose) * 100, 2);
    giftSignal = giftGapPct > 0.25 ? 1 : giftGapPct < -0.25 ? -1 : 0;
  } else {
    unavailableInputs.push("Gift Nifty gap (Gift price or NIFTY prev close missing)");
  }

  // 2. US Markets: average of S&P 500 & Nasdaq change -> US signal (0.30)
  let usAvgPct: number | null = null;
  let usSignal: -1 | 0 | 1 | null = null;
  if (
    raw.sp500ChangePct !== null &&
    Number.isFinite(raw.sp500ChangePct) &&
    raw.nasdaqChangePct !== null &&
    Number.isFinite(raw.nasdaqChangePct)
  ) {
    usAvgPct = round((raw.sp500ChangePct + raw.nasdaqChangePct) / 2, 2);
    usSignal = usAvgPct > 0.5 ? 1 : usAvgPct < -0.5 ? -1 : 0;
  } else {
    unavailableInputs.push("US Markets avg (S&P 500 or Nasdaq change unavailable)");
  }

  // 3. Breadth: NSE Advances vs Declines -> Breadth signal (0.25)
  let breadthRatio: number | null = null;
  let breadthSignal: -1 | 0 | 1 | null = null;
  const adv = raw.breadth.advances;
  const dec = raw.breadth.declines;
  if (
    raw.breadth.mode !== "unavailable" &&
    adv !== null &&
    dec !== null &&
    Number.isFinite(adv) &&
    Number.isFinite(dec) &&
    adv + dec > 0
  ) {
    breadthRatio = dec === 0 ? adv : round(adv / dec, 2);
    breadthSignal = breadthRatio > 1.2 ? 1 : breadthRatio < 0.8 ? -1 : 0;
  } else {
    unavailableInputs.push(raw.breadth.note || "NSE breadth (Advances/Declines unavailable)");
  }

  // 4. India VIX regime (range & confidence ONLY, never bias direction)
  const vixVal =
    raw.indiaVix !== null && Number.isFinite(raw.indiaVix) && raw.indiaVix > 0
      ? round(raw.indiaVix, 2)
      : null;
  const vixRegime: BriefVixRegime =
    vixVal === null ? "unavailable" : vixVal > 15 ? "elevated volatility" : "normal volatility";
  if (vixVal === null) {
    unavailableInputs.push("India VIX (needed for NIFTY/SENSEX/FINNIFTY/MIDCPNIFTY ranges)");
  }

  // Composite score calculation (-1 to +1) with dynamic re-weighting
  const weightedTerms: Array<{ weight: number; signal: -1 | 0 | 1 }> = [];
  if (giftSignal !== null) weightedTerms.push({ weight: 0.45, signal: giftSignal });
  if (usSignal !== null) weightedTerms.push({ weight: 0.3, signal: usSignal });
  if (breadthSignal !== null) weightedTerms.push({ weight: 0.25, signal: breadthSignal });

  let compositeScore: number | null = null;
  let bias: BriefBias = "Insufficient data";
  let strength: BriefStrength = null;

  if (weightedTerms.length >= 2) {
    const activeWeightSum = weightedTerms.reduce((s, t) => s + t.weight, 0);
    const weightedSum = weightedTerms.reduce((s, t) => s + t.weight * t.signal, 0);
    compositeScore = round(weightedSum / activeWeightSum, 3);
    if (compositeScore >= 0.25) {
      bias = "Bullish";
      strength = classifyStrength(Math.abs(compositeScore));
    } else if (compositeScore <= -0.25) {
      bias = "Bearish";
      strength = classifyStrength(Math.abs(compositeScore));
    } else {
      bias = "Neutral";
      strength = null;
    }
  }

  // Confidence rules (independent of VIX bias, then lowered 1 level when VIX > 15)
  let baseConfidence: BriefConfidence = "Low";
  if (weightedTerms.length >= 2) {
    const signals = weightedTerms.map((t) => t.signal);
    const hasPos = signals.includes(1);
    const hasNeg = signals.includes(-1);
    if (hasPos && hasNeg) {
      baseConfidence = "Low";
    } else {
      const targetPolarity = bias === "Bullish" ? 1 : bias === "Bearish" ? -1 : 0;
      const agreeCount = signals.filter((s) => s === targetPolarity).length;
      if (weightedTerms.length === 3 && agreeCount === 3) {
        baseConfidence = "High";
      } else if (agreeCount >= 2) {
        baseConfidence = "Medium";
      } else {
        baseConfidence = "Low";
      }
    }
  }
  const finalConfidence =
    vixRegime === "elevated volatility" ? lowerConfidenceOneLevel(baseConfidence) : baseConfidence;

  const baseInputTable: BriefInputRow[] = [
    {
      key: "gift_nifty",
      label: "Gift Nifty vs NIFTY Prev Close",
      valueDisplay:
        giftGapPct !== null
          ? `${raw.giftNiftyPrice?.toLocaleString("en-IN")} (${giftGapPct >= 0 ? "+" : ""}${giftGapPct.toFixed(2)}%)`
          : "unavailable",
      signal: giftSignal,
      weight: 0.45,
      status: giftSignal !== null ? "AVAILABLE" : "UNAVAILABLE",
      source: raw.giftNiftySource,
    },
    {
      key: "us_markets",
      label: "US Markets (Avg S&P 500 & Nasdaq)",
      valueDisplay:
        usAvgPct !== null
          ? `Avg ${usAvgPct >= 0 ? "+" : ""}${usAvgPct.toFixed(2)}% (SPX ${raw.sp500ChangePct! >= 0 ? "+" : ""}${raw.sp500ChangePct!.toFixed(2)}%, NDX ${raw.nasdaqChangePct! >= 0 ? "+" : ""}${raw.nasdaqChangePct!.toFixed(2)}%)`
          : "unavailable",
      signal: usSignal,
      weight: 0.3,
      status: usSignal !== null ? "AVAILABLE" : "UNAVAILABLE",
      source: raw.usSource,
    },
    {
      key: "dow_jones",
      label: "Dow Jones Industrial (Ref)",
      valueDisplay:
        raw.dowChangePct !== null
          ? `${raw.dowChangePct >= 0 ? "+" : ""}${raw.dowChangePct.toFixed(2)}%`
          : "unavailable",
      signal: null,
      weight: null,
      status: raw.dowChangePct !== null ? "AVAILABLE" : "UNAVAILABLE",
      source: raw.usSource,
    },
    {
      key: "nse_breadth",
      label: `NSE Breadth (${raw.breadth.mode === "computed" ? "computed" : "A/D"})`,
      valueDisplay:
        breadthRatio !== null
          ? `${adv} Adv / ${dec} Dec (Ratio ${dec === 0 ? `${adv}:0` : breadthRatio.toFixed(2)}, ${raw.breadth.mode})`
          : "unavailable",
      signal: breadthSignal,
      weight: 0.25,
      status:
        breadthSignal !== null
          ? raw.breadth.mode === "computed"
            ? "COMPUTED"
            : "AVAILABLE"
          : "UNAVAILABLE",
      source: raw.breadth.source,
      note: raw.breadth.note,
    },
    {
      key: "india_vix",
      label: "India VIX (Range & Confidence only)",
      valueDisplay: vixVal !== null ? `${vixVal.toFixed(2)} (${vixRegime})` : "unavailable",
      signal: null,
      weight: null,
      status: vixVal !== null ? "AVAILABLE" : "UNAVAILABLE",
      source: raw.indiaVixSource,
    },
  ];

  // Expected Range for each of the 5 covered indices
  const rangeWideningFactor = vixRegime === "elevated volatility" ? 1.25 : 1.0;

  const indices: IndexBriefOutput[] = BRIEF_INDICES.map((indexName) => {
    const idxData = raw.indices[indexName];
    const prevClose =
      idxData?.previousClose !== null &&
      idxData?.previousClose !== undefined &&
      Number.isFinite(idxData.previousClose) &&
      idxData.previousClose > 0
        ? round(idxData.previousClose, 2)
        : null;

    const indicativePreOpen =
      idxData?.indicativeOpen !== null &&
      idxData?.indicativeOpen !== undefined &&
      Number.isFinite(idxData.indicativeOpen) &&
      idxData.indicativeOpen > 0
        ? round(idxData.indicativeOpen, 2)
        : null;

    let gapUsedPct: number | null = null;
    let gapSourceLabel: IndexBriefOutput["gapSourceLabel"] = "unavailable";

    if (indicativePreOpen !== null && prevClose !== null) {
      gapUsedPct = round(((indicativePreOpen - prevClose) / prevClose) * 100, 2);
      gapSourceLabel = "indicative";
    } else if (giftGapPct !== null) {
      gapUsedPct = giftGapPct;
      gapSourceLabel = indexName === "NIFTY 50" ? "gift" : "proxy";
    }

    const estimatedOpen =
      prevClose !== null && gapUsedPct !== null
        ? round(prevClose * (1 + gapUsedPct / 100), 2)
        : null;

    const rv = idxData?.realizedVol20d;
    const isBankNifty = indexName === "BANK NIFTY";
    let baseDailyMovePct: number | null = null;
    let rangeUnavailableReason: string | undefined;

    if (isBankNifty) {
      if (rv && rv.status === "AVAILABLE" && rv.dailyVolPct !== null && rv.dailyVolPct > 0) {
        baseDailyMovePct = rv.dailyVolPct;
      } else {
        rangeUnavailableReason =
          "BANK NIFTY 20-day realized volatility unavailable from Upstox daily history.";
      }
    } else if (vixVal !== null) {
      baseDailyMovePct = vixVal / Math.sqrt(252);
    } else {
      rangeUnavailableReason = "India VIX unavailable; expected range cannot be computed.";
    }

    let expectedRange: IndexBriefOutput["expectedRange"] = null;
    if (estimatedOpen !== null && baseDailyMovePct !== null) {
      const widenedMovePct = baseDailyMovePct * rangeWideningFactor;
      const movePts = estimatedOpen * (widenedMovePct / 100);
      expectedRange = {
        low: round(estimatedOpen - movePts, 2),
        high: round(estimatedOpen + movePts, 2),
        dailyMovePct: round(baseDailyMovePct, 3),
        widenedMovePct: round(widenedMovePct, 3),
        volatilityBasis: isBankNifty ? "BANK_NIFTY_20D_RV" : "INDIA_VIX",
      };
    } else if (!rangeUnavailableReason) {
      rangeUnavailableReason =
        prevClose === null
          ? `${indexName} previous close unavailable.`
          : "Gift Nifty gap & indicative pre-open unavailable.";
    }

    const preOpenRow: BriefInputRow = {
      key: "pre_open",
      label: `${indexName} Pre-Open Indicative`,
      valueDisplay:
        indicativePreOpen !== null
          ? `${indicativePreOpen.toLocaleString("en-IN")} (${gapUsedPct! >= 0 ? "+" : ""}${gapUsedPct!.toFixed(2)}%)`
          : gapSourceLabel === "proxy" && giftGapPct !== null
            ? `unavailable (using Gift ${giftGapPct >= 0 ? "+" : ""}${giftGapPct.toFixed(2)}% proxy)`
            : "unavailable",
      signal: null,
      weight: null,
      status:
        indicativePreOpen !== null
          ? "AVAILABLE"
          : gapSourceLabel === "proxy"
            ? "PROXY"
            : "UNAVAILABLE",
      source: idxData?.source ?? "Upstox API",
    };

    return {
      index: indexName,
      previousClose: prevClose,
      realizedVol20dAnnualizedPct: rv?.annualizedVolPct ?? null,
      realizedVol20dDailyPct: rv?.dailyVolPct ?? null,
      indicativePreOpen,
      bias,
      strength,
      compositeScore,
      estimatedOpen,
      gapUsedPct,
      gapSourceLabel,
      expectedRange,
      rangeUnavailableReason,
      confidence: finalConfidence,
      vixRegime,
      inputTable: [...baseInputTable, preOpenRow],
      timestampIst,
    };
  });

  const isLocked = runStage === "LOCKED_0914" || Boolean(opts?.forceLock);

  return {
    status: raw.isTradingDay ? "OK" : "MARKET_CLOSED",
    statusReason: raw.isTradingDay
      ? runStage === "REFRESH_0910"
        ? "Refreshed with post-9:00 AM pre-open/global inputs."
        : runStage === "LOCKED_0914"
          ? "Final pre-market brief locked at 09:14 AM IST."
          : "Pre-market 09:00 AM brief generated."
      : `Exchange closed${raw.holidayName ? ` (${raw.holidayName})` : ""}.`,
    istDateStr: raw.istDateStr,
    istTimeStr: raw.istTimeStr,
    timestampIst,
    runStage,
    locked: isLocked,
    lockedAtIst: isLocked ? (opts?.lockedAtIso ?? timestampIst) : null,
    bias,
    strength,
    compositeScore,
    confidence: finalConfidence,
    vixRegime,
    indiaVixValue: vixVal,
    giftGapPct,
    usAvgPct,
    breadthRatio,
    breadthLabel: raw.breadth.mode,
    unavailableInputs,
    inputTable: baseInputTable,
    indices,
    reminder: BRIEF_VOLATILITY_REMINDER,
    disclaimer: BRIEF_DISCLAIMER_FOOTER,
  };
}

function escapeBriefTgHtml(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Formats one concise Telegram HTML alert covering all 5 required indices
 * (or short "Pre-market data unavailable" message when halted).
 */
export function formatPreMarketBriefTelegramHtml(brief: PreMarketFiveIndexBrief): string {
  if (brief.status === "UPSTOX_UNAVAILABLE") {
    return [
      `⚠️ <b>InvestIQ — Pre-market data unavailable</b>`,
      `<i>${escapeBriefTgHtml(brief.timestampIst)}</i>`,
      ``,
      `Could not generate the 5-index pre-market brief because ${escapeBriefTgHtml(brief.statusReason)}`,
      ``,
      `<i>${escapeBriefTgHtml(BRIEF_DISCLAIMER_FOOTER)}</i>`,
    ].join("\n");
  }

  const biasEmoji =
    brief.bias === "Bullish"
      ? "🟢"
      : brief.bias === "Bearish"
        ? "🔴"
        : brief.bias === "Neutral"
          ? "🟡"
          : "⚪";

  const stageLabel =
    brief.runStage === "FIRST_0900"
      ? "9:00 AM First Brief"
      : brief.runStage === "REFRESH_0910"
        ? "9:10 AM Pre-Open Refresh"
        : brief.runStage === "LOCKED_0914"
          ? "Final Locked Brief (9:14 AM)"
          : "Pre-Market Brief";

  const scoreStr =
    brief.compositeScore !== null
      ? `${brief.compositeScore >= 0 ? "+" : ""}${brief.compositeScore.toFixed(2)}`
      : "N/A";
  const giftStr =
    brief.giftGapPct !== null
      ? `${brief.giftGapPct >= 0 ? "+" : ""}${brief.giftGapPct.toFixed(2)}%`
      : "unavailable";
  const usStr =
    brief.usAvgPct !== null
      ? `${brief.usAvgPct >= 0 ? "+" : ""}${brief.usAvgPct.toFixed(2)}%`
      : "unavailable";
  const breadthStr =
    brief.breadthRatio !== null
      ? `${brief.breadthRatio.toFixed(2)} (${brief.breadthLabel})`
      : "unavailable";
  const vixStr =
    brief.indiaVixValue !== null
      ? `${brief.indiaVixValue.toFixed(2)} (${brief.vixRegime})`
      : "unavailable";

  const lines: string[] = [
    `🌅 <b>InvestIQ Pre-Market Brief · ${escapeBriefTgHtml(stageLabel)}</b>`,
    `<i>${escapeBriefTgHtml(brief.timestampIst)}</i>`,
    ``,
    `${biasEmoji} <b>${escapeBriefTgHtml(brief.bias)}</b>${brief.strength ? ` (<b>${escapeBriefTgHtml(brief.strength)}</b>)` : ""} · Score: <code>${scoreStr}</code> · Conf: <b>${escapeBriefTgHtml(brief.confidence)}</b>`,
    `• Gift Gap: <b>${escapeBriefTgHtml(giftStr)}</b> · US Avg: <b>${escapeBriefTgHtml(usStr)}</b>`,
    `• Breadth: <b>${escapeBriefTgHtml(breadthStr)}</b> · VIX: <b>${escapeBriefTgHtml(vixStr)}</b>`,
    ``,
    `<b>5-INDEX OUTLOOK &amp; EXPECTED OPEN RANGE</b>`,
  ];

  for (const idx of brief.indices) {
    const rangeTxt = idx.expectedRange
      ? `${idx.expectedRange.low.toLocaleString("en-IN")} – ${idx.expectedRange.high.toLocaleString("en-IN")}`
      : "range unavailable";
    const proxyTag = idx.gapSourceLabel === "proxy" ? " [proxy]" : "";
    lines.push(
      `• <b>${escapeBriefTgHtml(idx.index)}</b>: ${escapeBriefTgHtml(idx.bias)}${idx.strength ? ` (${escapeBriefTgHtml(idx.strength)})` : ""} · Range <b>${escapeBriefTgHtml(rangeTxt)}</b>${proxyTag} · Conf ${escapeBriefTgHtml(idx.confidence)}`,
    );
  }

  if (brief.unavailableInputs.length > 0) {
    lines.push(``, `ℹ️ Unavailable: ${escapeBriefTgHtml(brief.unavailableInputs.join("; "))}`);
  }

  lines.push(
    ``,
    `⏱ <i>${escapeBriefTgHtml(BRIEF_VOLATILITY_REMINDER)}</i>`,
    `<i>${escapeBriefTgHtml(BRIEF_DISCLAIMER_FOOTER)}</i>`,
  );

  return lines.join("\n");
}
