/**
 * Unified plain-English trade message formatter shared across:
 *   - F&O Live Terminal (`SignalBanner`)
 *   - InvestIQ Geeks View (`LiveGeekViewPanel`)
 *   - F&O India Signals (`FnoView`)
 *   - Telegram alerts (`ai-trades.server.ts`, `telegram-bot.ts`, `/api/fno-alert`)
 *
 * Designed so every setup reads cleanly in plain English in under 5 seconds:
 * contract to trade, exact entry zone, stop-loss, targets, rupee risk per lot,
 * combined Chart + Greeks + OI reasons, and clear exit rules.
 */

export type PlainTradeDirection = "BUY CALL" | "BUY PUT" | "NO TRADE";

export interface PlainTradeBrief {
  status: PlainTradeDirection;
  instrument: string;
  contract: string;
  expiry: string;
  grade: string;
  combinedScore: number;
  spotPrice: number;
  buyZoneMin: number;
  buyZoneMax: number;
  cmp: number;
  stopLoss: number;
  target1: number;
  target2: number;
  target3?: number;
  riskReward: string;
  lotSize: number;
  lotCost: number;
  riskPerLot: number;
  profitT1PerLot: number;
  profitT2PerLot: number;
  currencySymbol?: string;
  greeksSummary?: {
    delta?: number | null;
    thetaPerDay?: number | null;
    gamma?: number | null;
    ivPct?: number | null;
    netGexProxy?: number | null;
  };
  oiWalls?: {
    pcr?: number | null;
    maxPain?: number | null;
    supportWall?: number | null;
    resistanceWall?: number | null;
  };
  chartReason: string;
  greeksReason: string;
  oiReason: string;
  actionRules: string[];
  noTradeReason?: string;
  waitForTrigger?: string;
  sourceLabel?: string;
  terminalUrl?: string;
  timestampIst?: string;
}

function fmtPrice(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "—";
  return value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtWhole(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  return Math.round(value).toLocaleString("en-IN");
}

function pctDiff(target: number, base: number): string {
  if (!Number.isFinite(target) || !Number.isFinite(base) || base <= 0) return "";
  const pct = ((target - base) / base) * 100;
  const sign = pct >= 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

function escHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildGreekBadges(brief: PlainTradeBrief): string {
  const g = brief.greeksSummary;
  if (!g) return "";
  const parts: string[] = [];
  if (typeof g.delta === "number" && Number.isFinite(g.delta)) {
    parts.push(`Delta ${Math.abs(g.delta).toFixed(2)}`);
  }
  if (typeof g.thetaPerDay === "number" && Number.isFinite(g.thetaPerDay)) {
    parts.push(`Time Decay -${brief.currencySymbol ?? "₹"}${Math.abs(g.thetaPerDay).toFixed(1)}/day`);
  }
  if (typeof g.ivPct === "number" && Number.isFinite(g.ivPct) && g.ivPct > 0) {
    parts.push(`IV ${g.ivPct.toFixed(1)}%`);
  }
  return parts.join(" · ");
}

/**
 * Formats a concise, crystal-clear plain text message for UI cards, copy-to-clipboard, and previews.
 */
export function formatPlainTextTradeMessage(brief: PlainTradeBrief): string {
  const cur = brief.currencySymbol ?? "₹";
  const ist = brief.timestampIst ?? "";

  if (brief.status === "NO TRADE") {
    const lines = [
      `⏸️ NO TRADE · ${brief.instrument}`,
      `Combined Score: ${Math.round(brief.combinedScore)}/100 (F&O Live + Geeks View)`,
      "",
      `WHY STAY IN CASH`,
      `• ${brief.noTradeReason || brief.chartReason}`,
      ...(brief.waitForTrigger ? [`• What to wait for: ${brief.waitForTrigger}`] : []),
      "",
      `⚠️ Research & educational view only — protecting capital in unclear conditions.`,
    ];
    if (ist) lines.push(`Updated: ${ist}`);
    return lines.join("\n");
  }

  const badge = brief.status === "BUY CALL" ? "🟢 BUY CALL" : "🔴 BUY PUT";
  const slPct = pctDiff(brief.stopLoss, brief.cmp);
  const t1Pct = pctDiff(brief.target1, brief.cmp);
  const t2Pct = pctDiff(brief.target2, brief.cmp);
  const greekLine = buildGreekBadges(brief);

  const lines: string[] = [
    `${badge} · ${brief.contract}`,
    `${brief.grade} · Score: ${Math.round(brief.combinedScore)}/100 (F&O Live + Geeks View)`,
    "",
    `TRADE LEVELS (Option Price)`,
    `• Buy Zone  : ${cur}${fmtPrice(brief.buyZoneMin)} – ${cur}${fmtPrice(brief.buyZoneMax)} (CMP ${cur}${fmtPrice(brief.cmp)})`,
    `• Stop Loss : ${cur}${fmtPrice(brief.stopLoss)} (${slPct} · Risk ${cur}${fmtWhole(brief.riskPerLot)} / lot)`,
    `• Target 1  : ${cur}${fmtPrice(brief.target1)} (${t1Pct} · Book 50% & move SL to cost · +${cur}${fmtWhole(brief.profitT1PerLot)}/lot)`,
    `• Target 2  : ${cur}${fmtPrice(brief.target2)} (${t2Pct} · Risk:Reward ${brief.riskReward} · +${cur}${fmtWhole(brief.profitT2PerLot)}/lot)`,
    `• 1 Lot Cost: ${cur}${fmtWhole(brief.lotCost)} (${brief.lotSize} qty)`,
    ...(greekLine ? [`• Greeks    : ${greekLine}`] : []),
    "",
    `WHY THIS TRADE`,
    `1. Chart (F&O Live): ${brief.chartReason}`,
    `2. Greeks (Geeks View): ${brief.greeksReason}`,
    `3. Option Chain OI: ${brief.oiReason}`,
    "",
    `SIMPLE ACTION RULES`,
    ...brief.actionRules.map((rule) => `• ${rule}`),
    "",
    `⚠️ Educational research setup — follow your Stop Loss strictly.${ist ? ` · ${ist}` : ""}`,
  ];

  return lines.join("\n");
}

/**
 * Formats the exact same unified brief into mobile-friendly Telegram HTML.
 */
export function formatTelegramTradeHtml(brief: PlainTradeBrief): string {
  const cur = escHtml(brief.currencySymbol ?? "₹");
  const source = escHtml(brief.sourceLabel ?? "F&O Live + Geeks View");
  const ist = brief.timestampIst ? escHtml(brief.timestampIst) : "";

  if (brief.status === "NO TRADE") {
    const out = [
      `⏸️ <b>NO TRADE · ${escHtml(brief.instrument)}</b>`,
      `<b>Score:</b> ${Math.round(brief.combinedScore)}/100 (<i>${source}</i>)`,
      ``,
      `🛡️ <b>Why Stay Safe in Cash:</b>`,
      `• ${escHtml(brief.noTradeReason || brief.chartReason)}`,
      ...(brief.waitForTrigger
        ? [`• <b>Wait for trigger:</b> ${escHtml(brief.waitForTrigger)}`]
        : []),
      ``,
      brief.terminalUrl
        ? `🔗 <a href="${escHtml(brief.terminalUrl)}">Open F&amp;O Live Terminal</a>`
        : ``,
      `⚠️ <i>Discipline protects capital · Educational research only${ist ? ` · ${ist}` : ""}</i>`,
    ].filter(Boolean);
    return out.join("\n");
  }

  const badge = brief.status === "BUY CALL" ? "🟢 <b>BUY CALL</b>" : "🔴 <b>BUY PUT</b>";
  const slPct = pctDiff(brief.stopLoss, brief.cmp);
  const t1Pct = pctDiff(brief.target1, brief.cmp);
  const t2Pct = pctDiff(brief.target2, brief.cmp);
  const greekLine = buildGreekBadges(brief);

  const lines: string[] = [
    `${badge} · <code>${escHtml(brief.contract)}</code>`,
    `⭐ <b>${escHtml(brief.grade)}</b> · Score: <b>${Math.round(brief.combinedScore)}/100</b> (<i>${source}</i>)`,
    ``,
    `💰 <b>TRADE LEVELS (Option Price)</b>`,
    `• <b>Buy Zone:</b> ${cur}${fmtPrice(brief.buyZoneMin)} – ${cur}${fmtPrice(brief.buyZoneMax)} (CMP ${cur}${fmtPrice(brief.cmp)})`,
    `• <b>Stop Loss:</b> ${cur}${fmtPrice(brief.stopLoss)} (${escHtml(slPct)} · Max Risk ${cur}${fmtWhole(brief.riskPerLot)}/lot)`,
    `• <b>Target 1:</b> ${cur}${fmtPrice(brief.target1)} (${escHtml(t1Pct)} · Book 50% &amp; move SL to cost)`,
    `• <b>Target 2:</b> ${cur}${fmtPrice(brief.target2)} (${escHtml(t2Pct)} · R:R ${escHtml(brief.riskReward)})`,
    `• <b>1 Lot Cost:</b> ${cur}${fmtWhole(brief.lotCost)} (${brief.lotSize} qty)`,
    ...(greekLine ? [`• <b>Greeks Check:</b> ${escHtml(greekLine)}`] : []),
    ``,
    `📊 <b>WHY THIS TRADE (Plain English)</b>`,
    `1️⃣ <b>Chart:</b> ${escHtml(brief.chartReason)}`,
    `2️⃣ <b>Greeks:</b> ${escHtml(brief.greeksReason)}`,
    `3️⃣ <b>Option Chain:</b> ${escHtml(brief.oiReason)}`,
    ``,
    `🛡️ <b>SIMPLE RULES</b>`,
    ...brief.actionRules.map((r) => `• ${escHtml(r)}`),
    ``,
    ...(brief.terminalUrl
      ? [`🔗 <a href="${escHtml(brief.terminalUrl)}">Open Live F&amp;O + Geeks Workstation</a>`]
      : []),
    `⚠️ <i>Educational research setup only — always respect Stop Loss${ist ? ` · ${ist}` : ""}</i>`,
  ];

  return lines.join("\n");
}
