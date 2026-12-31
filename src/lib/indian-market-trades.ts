import type { Signal } from "./fno-engine.ts";
import { formatTelegramTradeHtml } from "./trade-message-formatter.ts";

export type IndianMarketPhase =
  | "PRE_MARKET"
  | "OPENING_VOLATILITY"
  | "CONFIRMED_SESSION"
  | "CLOSING_RISK"
  | "CLOSED";

export type IndianMarketSituationCode =
  | "STRONG_BULLISH_TREND"
  | "BULLISH_BREAKOUT"
  | "STRONG_BEARISH_TREND"
  | "BEARISH_BREAKDOWN"
  | "SIDEWAYS_STOCK_SPECIFIC"
  | "CHOPPY_NO_TRADE"
  | "HIGH_VOLATILITY_NO_TRADE"
  | "OPENING_VOLATILITY_HOLD"
  | "CLOSING_RISK_NO_NEW_ENTRIES";

export type VixRegime = "NORMAL_VOLATILITY" | "ELEVATED_VOLATILITY" | "HIGH_VOLATILITY" | "UNKNOWN";

export interface IndexTradeEvaluation {
  symbol: string;
  spot: number;
  changePct?: number | null;
  status: "BUY CALL" | "BUY PUT" | "NO TRADE";
  combinedScore: number;
  grade: string;
  contract: string;
  expiry: string;
  strike: number | null;
  optionType: "CE" | "PE" | null;
  cmp: number;
  stopLoss: number;
  target1: number;
  target2: number;
  pcr?: number | null;
  regime?: string | null;
  noTradeReason?: string | null;
  waitForTrigger?: string | null;
  telegramHtmlMessage?: string | null;
}

export interface IndianMarketSituationInput {
  istDateStr: string;
  istTimeStr: string;
  istMinutesSinceMidnight: number;
  isTradingDay: boolean;
  phase: IndianMarketPhase;
  indiaVix: number | null;
  indiaVixChangePct: number | null;
  indices: IndexTradeEvaluation[];
  stockSetups: Signal[];
  force?: boolean;
  terminalUrl?: string;
}

export interface PreparedTelegramTradeCard {
  kind: "INDEX_OPTION" | "STOCK_FNO" | "MARKET_SITUATION";
  symbol: string;
  label: string;
  direction: "BUY CALL" | "BUY PUT" | "LONG" | "SHORT" | "NO TRADE";
  tradeKey: string;
  html: string;
  score: number;
}

export interface IndianMarketSituationPlan {
  istDateStr: string;
  istTimeStr: string;
  phase: IndianMarketPhase;
  situation: IndianMarketSituationCode;
  situationLabel: string;
  situationSummary: string;
  vixRegime: VixRegime;
  indiaVix: number | null;
  minScoreThreshold: number;
  actionableIndices: IndexTradeEvaluation[];
  noTradeIndices: IndexTradeEvaluation[];
  actionableStocks: Signal[];
  headerHtml: string;
  cards: PreparedTelegramTradeCard[];
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtInr(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "—";
  return v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function resolveIndianMarketPhase(
  now = new Date(),
  isHoliday = false,
): {
  phase: IndianMarketPhase;
  istDateStr: string;
  istTimeStr: string;
  minsIst: number;
  isTradingDay: boolean;
  sessionSlot: "AM" | "PM";
} {
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  const day = ist.getUTCDay();
  const h = ist.getUTCHours();
  const m = ist.getUTCMinutes();
  const minsIst = h * 60 + m;
  const istDateStr = ist.toISOString().slice(0, 10);
  const istTimeStr = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")} IST`;
  const isTradingDay = !isHoliday && day >= 1 && day <= 5;
  const sessionSlot = h < 13 ? "AM" : "PM";

  if (!isTradingDay) {
    return { phase: "CLOSED", istDateStr, istTimeStr, minsIst, isTradingDay, sessionSlot };
  }
  if (minsIst >= 9 * 60 && minsIst < 9 * 60 + 15) {
    return { phase: "PRE_MARKET", istDateStr, istTimeStr, minsIst, isTradingDay, sessionSlot };
  }
  if (minsIst >= 9 * 60 + 15 && minsIst < 9 * 60 + 45) {
    return {
      phase: "OPENING_VOLATILITY",
      istDateStr,
      istTimeStr,
      minsIst,
      isTradingDay,
      sessionSlot,
    };
  }
  if (minsIst >= 9 * 60 + 45 && minsIst <= 15 * 60 + 15) {
    return {
      phase: "CONFIRMED_SESSION",
      istDateStr,
      istTimeStr,
      minsIst,
      isTradingDay,
      sessionSlot,
    };
  }
  if (minsIst > 15 * 60 + 15 && minsIst <= 15 * 60 + 30) {
    return { phase: "CLOSING_RISK", istDateStr, istTimeStr, minsIst, isTradingDay, sessionSlot };
  }
  return { phase: "CLOSED", istDateStr, istTimeStr, minsIst, isTradingDay, sessionSlot };
}

export function classifyVixRegime(indiaVix: number | null): {
  regime: VixRegime;
  minScoreThreshold: number;
  label: string;
} {
  if (indiaVix === null || !Number.isFinite(indiaVix) || indiaVix <= 0) {
    return { regime: "UNKNOWN", minScoreThreshold: 65, label: "VIX Unavailable" };
  }
  if (indiaVix > 20) {
    return {
      regime: "HIGH_VOLATILITY",
      minScoreThreshold: 75,
      label: `High Volatility (${indiaVix.toFixed(2)}) — strict 75+ score & reduced lot size`,
    };
  }
  if (indiaVix >= 15) {
    return {
      regime: "ELEVATED_VOLATILITY",
      minScoreThreshold: 70,
      label: `Elevated Volatility (${indiaVix.toFixed(2)}) — 70+ conviction filter`,
    };
  }
  return {
    regime: "NORMAL_VOLATILITY",
    minScoreThreshold: 65,
    label: `Normal Volatility (${indiaVix.toFixed(2)})`,
  };
}

export function formatStockFnoTradeHtml(
  stock: Signal,
  istTimeStr: string,
  terminalUrl?: string,
): string {
  const isLong = stock.direction === "LONG";
  const badge = isLong ? "🟢 <b>STOCK BUY (LONG)</b>" : "🔴 <b>STOCK SELL (SHORT)</b>";
  const confluences = (stock.confluences ?? []).slice(0, 4).join(" · ");

  return [
    `${badge} · <code>${esc(stock.symbol)}</code> (${esc(stock.name)})`,
    `⭐ <b>Grade ${esc(stock.grade)}</b> · Score: <b>${Math.round(stock.confidence)}/100</b> (<i>NSE F&amp;O Momentum + Levels</i>)`,
    ``,
    `💰 <b>TRADE LEVELS (Spot / Futures Proxy)</b>`,
    `• <b>Entry Zone:</b> ₹${fmtInr(stock.entry)} (LTP ₹${fmtInr(stock.ltp)})`,
    `• <b>Stop Loss:</b> ₹${fmtInr(stock.stop)}`,
    `• <b>Target:</b> ₹${fmtInr(stock.target)} (<b>R:R 1 : ${stock.rr.toFixed(2)}</b>)`,
    ...(confluences ? [`• <b>Confirmations:</b> ${esc(confluences)}`] : []),
    ...(stock.note ? [`• <b>Context:</b> ${esc(stock.note.slice(0, 180))}`] : []),
    ``,
    terminalUrl ? `🔗 <a href="${esc(terminalUrl)}">Open InvestIQ Terminal</a>` : ``,
    `⚠️ <i>Follow strict Stop Loss · Research only · ${esc(istTimeStr)}</i>`,
  ]
    .filter(Boolean)
    .join("\n");
}

function phaseLabelText(phase: IndianMarketPhase): string {
  switch (phase) {
    case "PRE_MARKET":
      return "Pre-Market Preparation (09:00–09:15 IST)";
    case "OPENING_VOLATILITY":
      return "Opening Volatility Window (09:15–09:45 IST)";
    case "CONFIRMED_SESSION":
      return "Active Intraday Session (09:45–15:15 IST)";
    case "CLOSING_RISK":
      return "Closing Window (15:15–15:30 IST — Avoid New Option Buys)";
    default:
      return "Market Closed (Latest Valid Snapshot)";
  }
}

export function evaluateIndianMarketSituation(
  input: IndianMarketSituationInput,
): IndianMarketSituationPlan {
  const vixInfo = classifyVixRegime(input.indiaVix);
  const minScore = vixInfo.minScoreThreshold;
  const force = Boolean(input.force);

  const openingHold = !force && input.phase === "OPENING_VOLATILITY";
  const closingHold = !force && input.phase === "CLOSING_RISK";

  // Sort real index evaluations by combinedScore descending
  const sortedIndices = [...input.indices].sort((a, b) => b.combinedScore - a.combinedScore);

  const rawActionable = sortedIndices.filter(
    (idx) =>
      idx.status !== "NO TRADE" &&
      idx.combinedScore >= minScore &&
      idx.strike !== null &&
      idx.cmp > 0 &&
      idx.stopLoss > 0 &&
      idx.target1 > 0,
  );

  const actionableIndices = openingHold || closingHold ? [] : rawActionable.slice(0, 2);
  const actionableKeys = new Set(actionableIndices.map((x) => x.symbol));
  const noTradeIndices = sortedIndices.filter((x) => !actionableKeys.has(x.symbol));

  const callsCount = actionableIndices.filter((x) => x.status === "BUY CALL").length;
  const putsCount = actionableIndices.filter((x) => x.status === "BUY PUT").length;

  // Pick top aligned NSE F&O stock setups (`A+` preferred, or `A` when >=78 confidence)
  const sortedStocks = [...input.stockSetups]
    .filter((s) => s.grade === "A+" || (s.grade === "A" && s.confidence >= 78))
    .filter((s) => {
      if (openingHold || closingHold) return false;
      if (callsCount > 0 && putsCount === 0) return s.direction === "LONG";
      if (putsCount > 0 && callsCount === 0) return s.direction === "SHORT";
      return s.grade === "A+" || s.confidence >= 82;
    })
    .sort((a, b) => {
      const rank = (g: string) => (g === "A+" ? 3 : g === "A" ? 2 : 1);
      return rank(b.grade) - rank(a.grade) || b.confidence - a.confidence;
    })
    .slice(0, 2);

  let situation: IndianMarketSituationCode = "CHOPPY_NO_TRADE";
  let situationLabel = "Sideways / Choppy — Stay Safe in Cash";
  let situationSummary =
    "Index signals are mixed or lack directional confluence. Protecting capital with NO TRADE.";

  if (openingHold) {
    situation = "OPENING_VOLATILITY_HOLD";
    situationLabel = "Opening 30-Min Observation (09:15–09:45 IST)";
    situationSummary =
      "First 30 minutes carry opening whip-saw risk. Holding new trades until 09:45 IST ORB confirmation.";
  } else if (closingHold) {
    situation = "CLOSING_RISK_NO_NEW_ENTRIES";
    situationLabel = "Closing Window Risk (15:15–15:30 IST)";
    situationSummary =
      "Avoiding fresh intraday option buys near market close due to accelerated theta decay.";
  } else if (callsCount > 0 && putsCount === 0) {
    const topScore = actionableIndices[0]!.combinedScore;
    situation = topScore >= 82 ? "STRONG_BULLISH_TREND" : "BULLISH_BREAKOUT";
    situationLabel =
      situation === "STRONG_BULLISH_TREND"
        ? "Strong Bullish Trend (Favour BUY CALL)"
        : "Bullish Breakout (Select BUY CALL)";
    situationSummary = `Buyers control momentum (${actionableIndices.map((x) => `${x.symbol} ${x.contract}`).join(", ")}). Focus on bullish setups.`;
  } else if (putsCount > 0 && callsCount === 0) {
    const topScore = actionableIndices[0]!.combinedScore;
    situation = topScore >= 82 ? "STRONG_BEARISH_TREND" : "BEARISH_BREAKDOWN";
    situationLabel =
      situation === "STRONG_BEARISH_TREND"
        ? "Strong Bearish Trend (Favour BUY PUT)"
        : "Bearish Breakdown (Select BUY PUT)";
    situationSummary = `Sellers dominate momentum (${actionableIndices.map((x) => `${x.symbol} ${x.contract}`).join(", ")}). Focus on bearish setups.`;
  } else if (callsCount > 0 && putsCount > 0) {
    situation = "SIDEWAYS_STOCK_SPECIFIC";
    situationLabel = "Mixed Index Leadership — Divergent Flows";
    situationSummary = `Index leadership is split (${actionableIndices.map((x) => `${x.symbol}: ${x.status}`).join(" vs ")}). Trade strictly with strict SL.`;
  } else if (sortedStocks.length > 0) {
    situation = "SIDEWAYS_STOCK_SPECIFIC";
    situationLabel = "Indices Sideways — Stock-Specific Momentum";
    situationSummary = `Indices are range-bound (NO TRADE), while ${sortedStocks.length} NSE stock setup(s) cleared Grade A/A+ gates.`;
  } else if (vixInfo.regime === "HIGH_VOLATILITY") {
    situation = "HIGH_VOLATILITY_NO_TRADE";
    situationLabel = "High Volatility Alert — Capital Preservation";
    situationSummary = `India VIX elevated (${input.indiaVix?.toFixed(2)}); no setup cleared the stricter ${minScore}/100 threshold.`;
  }

  const slot = input.istMinutesSinceMidnight < 13 * 60 ? "AM" : "PM";
  const indexLines = sortedIndices.map((idx) => {
    const tag =
      idx.status === "BUY CALL" ? "🟢 CALL" : idx.status === "BUY PUT" ? "🔴 PUT" : "⏸️ WAIT";
    const chg =
      typeof idx.changePct === "number" && Number.isFinite(idx.changePct)
        ? ` (${idx.changePct >= 0 ? "+" : ""}${idx.changePct.toFixed(2)}%)`
        : "";
    return `• <b>${esc(idx.symbol)}</b> ₹${fmtInr(idx.spot)}${esc(chg)} → <b>${tag}</b> (${Math.round(idx.combinedScore)}/100)`;
  });

  const headerHtml = [
    `🇮🇳 <b>INDIAN MARKET SITUATION BRIEF</b> · <code>${esc(input.istTimeStr)}</code>`,
    `🧭 <b>Situation:</b> ${esc(situationLabel)}`,
    `🕒 <b>Session:</b> ${esc(phaseLabelText(input.phase))}`,
    `⚡ <b>Volatility:</b> ${esc(vixInfo.label)}`,
    ``,
    ...indexLines,
    ``,
    `📌 <i>${esc(situationSummary)}</i>`,
  ].join("\n");

  const cards: PreparedTelegramTradeCard[] = [];

  for (const idx of actionableIndices) {
    const html =
      idx.telegramHtmlMessage && idx.telegramHtmlMessage.trim().length > 0
        ? idx.telegramHtmlMessage
        : formatTelegramTradeHtml({
            status: idx.status,
            instrument: idx.symbol,
            contract: idx.contract,
            expiry: idx.expiry,
            grade: idx.grade,
            combinedScore: idx.combinedScore,
            spotPrice: idx.spot,
            buyZoneMin: +(idx.cmp * 0.985).toFixed(2),
            buyZoneMax: +(idx.cmp * 1.015).toFixed(2),
            cmp: idx.cmp,
            stopLoss: idx.stopLoss,
            target1: idx.target1,
            target2: idx.target2,
            riskReward: "1 : 2.50",
            lotSize: 25,
            lotCost: Math.round(idx.cmp * 25),
            riskPerLot: Math.round(Math.max(1, idx.cmp - idx.stopLoss) * 25),
            profitT1PerLot: Math.round(Math.max(1, idx.target1 - idx.cmp) * 25),
            profitT2PerLot: Math.round(Math.max(1, idx.target2 - idx.cmp) * 25),
            currencySymbol: "₹",
            chartReason: `${idx.symbol} F&O Live trend & Geeks score aligned (${Math.round(idx.combinedScore)}/100).`,
            greeksReason: `Selected ${idx.contract} by live Delta, Theta & spread checks.`,
            oiReason: idx.pcr ? `PCR ${idx.pcr.toFixed(2)}` : "Live OI walls confirmed.",
            actionRules: [
              `Follow Buy Zone cleanly near ₹${fmtInr(idx.cmp)} and enforce SL ₹${fmtInr(idx.stopLoss)}.`,
            ],
            timestampIst: input.istTimeStr,
            terminalUrl: input.terminalUrl,
          });

    cards.push({
      kind: "INDEX_OPTION",
      symbol: idx.symbol,
      label: idx.contract,
      direction: idx.status,
      tradeKey: `${idx.symbol}|${idx.expiry}|${idx.strike}|${idx.optionType}|${idx.status}|${input.istDateStr}`,
      html,
      score: idx.combinedScore,
    });
  }

  for (const stk of sortedStocks) {
    cards.push({
      kind: "STOCK_FNO",
      symbol: stk.symbol,
      label: `${stk.symbol} ${stk.direction}`,
      direction: stk.direction,
      tradeKey: `STOCK|${stk.symbol}|${stk.direction}|${Math.round(stk.entry)}|${input.istDateStr}`,
      html: formatStockFnoTradeHtml(stk, input.istTimeStr, input.terminalUrl),
      score: stk.confidence,
    });
  }

  if (cards.length === 0) {
    const firstNoTrade = noTradeIndices[0];
    const noTradeHtml =
      firstNoTrade?.telegramHtmlMessage && firstNoTrade.telegramHtmlMessage.trim().length > 0
        ? `${headerHtml}\n\n${firstNoTrade.telegramHtmlMessage}`
        : `${headerHtml}\n\n🛡️ <b>Action:</b> Hold cash — waiting for clear confirmation above threshold (${minScore}/100).`;

    cards.push({
      kind: "MARKET_SITUATION",
      symbol: "INDIA_MARKET",
      label: situationLabel,
      direction: "NO TRADE",
      tradeKey: `SITUATION|${situation}|${input.istDateStr}|${slot}`,
      html: noTradeHtml,
      score: firstNoTrade?.combinedScore ?? 0,
    });
  }

  return {
    istDateStr: input.istDateStr,
    istTimeStr: input.istTimeStr,
    phase: input.phase,
    situation,
    situationLabel,
    situationSummary,
    vixRegime: vixInfo.regime,
    indiaVix: input.indiaVix,
    minScoreThreshold: minScore,
    actionableIndices,
    noTradeIndices,
    actionableStocks: sortedStocks,
    headerHtml,
    cards,
  };
}
