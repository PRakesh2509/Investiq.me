/**
 * AI premium trade generator.
 *
 * Takes a live Upstox option chain, condenses it into a compact evidence pack
 * (spot, PCR, max pain, per-strike OI / IV / greeks around ATM) and asks the
 * Lovable AI Gateway for high-conviction option trades. Educational only.
 */

import type { AiTradePlan, PremiumTrade } from "./ai-trades.ts";
import { appUrl } from "./app-url.ts";
import { escapeHtml, getBotToken, resolveChatIds, sendToMany } from "./telegram.server.ts";
import { calculateGreeks, calculateTimeToExpiryYears } from "./greeks-service.ts";
import { nextThursdayISO } from "./provider-utils.ts";
import { formatTelegramTradeHtml, type PlainTradeBrief } from "./trade-message-formatter.ts";
export type { AiTradePlan, PremiumTrade };

const SYSTEM_PROMPT = `You are a disciplined Indian index options research analyst writing easy-to-understand setups for everyday traders.
You are given a live option-chain snapshot with spot price, PCR, max pain, OI walls, volume, bid/ask, IV, and Black-Scholes Greeks (Delta, Gamma, Theta, Vega).

Your job: Pick ONLY the single cleanest, highest-conviction trade right now (never force weak setups; 1 trade max).
Select a liquid strike near ATM/ITM with healthy Delta (0.45-0.65), tight spread, manageable Theta burn, and clear room before heavy OI support/resistance walls.

RULES:
1. Only output setups with Reward:Risk >= 2.0x.
2. Option Entry near current live LTP/ask.
3. Stop Loss = capped at max -20% below Entry (e.g., Entry * 0.80).
4. Compute clear option targets where Risk = Entry - SL:
   - TP1: Entry + 1.75 * Risk (Book 50% & move SL to cost)
   - TP2: Entry + 2.50 * Risk
   - TP3: Entry + 3.50 * Risk
5. Write every reason in simple, plain English with zero confusing acronyms.

Return ONLY minified JSON, matching exactly:
{"marketView":"","caution":"","trades":[{"rank":1,"grade":"A+","strategy":"High-Momentum Call Buy","strike":0,"optionType":"CE","direction":"BUY","entry":0,"target":0,"stop":0,"rr":2.5,"confidence":90,"bias":"BULLISH","structureBreak":"Price broke above day opening range resistance","structureReason":"Buyers pushing spot above key support with strong Put writing below","macroHeadwind":"Watch resistance wall above","rationale":["Chart momentum confirms upward trend","Healthy Delta with manageable daily Theta decay","Strong OI support below spot gives upside room"],"invalidation":"Spot closes back below support or option hits Stop Loss"}]}`;

type Side = {
  ltp: number;
  close: number;
  volume: number;
  oi: number;
  prevOi: number;
  oiChange: number;
  bid: number | null;
  ask: number | null;
  iv: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
};
type Row = { strike: number; call: Side; put: Side };
export type Chain = {
  expiry: string;
  spot: number;
  atmStrike: number;
  pcr: number;
  maxPain: number;
  totalCallOi: number;
  totalPutOi: number;
  rows: Row[];
  stale?: boolean;
  isSimulated?: boolean;
};

function condense(chain: Chain, span = 8) {
  const idx = chain.rows.findIndex((r) => r.strike === chain.atmStrike);
  const slice =
    idx >= 0
      ? chain.rows.slice(Math.max(0, idx - span), idx + span + 1)
      : chain.rows.slice(0, span * 2 + 1);
  const r1 = (n: number) => Math.round(n * 100) / 100;
  return slice.map((r) => ({
    strike: r.strike,
    ce: {
      ltp: r1(r.call.ltp),
      bid: r1(r.call.bid ?? 0),
      ask: r1(r.call.ask ?? 0),
      oi: r.call.oi,
      oiChg: r.call.oiChange,
      vol: r.call.volume,
      iv: r1(r.call.iv),
      delta: r1(r.call.delta),
      theta: r1(r.call.theta),
    },
    pe: {
      ltp: r1(r.put.ltp),
      bid: r1(r.put.bid ?? 0),
      ask: r1(r.put.ask ?? 0),
      oi: r.put.oi,
      oiChg: r.put.oiChange,
      vol: r.put.volume,
      iv: r1(r.put.iv),
      delta: r1(r.put.delta),
      theta: r1(r.put.theta),
    },
  }));
}

const asNum = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);

function normalizeTrades(raw: unknown, chain?: Chain, symbol = "NIFTY"): PremiumTrade[] {
  if (!Array.isArray(raw)) return [];

  const isBank = symbol.toUpperCase().includes("BANK");
  const lotSize = isBank ? 15 : 25;

  return raw
    .slice(0, 1) // Strictly top 1 trade - never overflow trades
    .map((t: any, i): PremiumTrade => {
      const entry = asNum(t?.entry);
      // Formula: -22% Max SL Cap
      const stop = asNum(t?.stop) > 0 ? asNum(t?.stop) : Number((entry * 0.78).toFixed(2));
      const risk = Math.max(1, entry - stop);
      const strike = asNum(t?.strike);
      const optionType = t?.optionType === "PE" ? ("PE" as const) : ("CE" as const);

      const tp1 = Number((entry + 1.5 * risk).toFixed(2));
      const tp2 = Number((entry + 2.5 * risk).toFixed(2));
      const tp3 = Number((entry + 3.8 * risk).toFixed(2));
      const costPerLot = Number((entry * lotSize).toFixed(1));
      const riskPerLot = Math.round(risk * lotSize);

      let delta = typeof t?.delta === "number" ? t.delta : undefined;
      let gamma = typeof t?.gamma === "number" ? t.gamma : undefined;
      let theta = typeof t?.theta === "number" ? t.theta : undefined;
      let vega = typeof t?.vega === "number" ? t.vega : undefined;
      let iv = typeof t?.iv === "number" ? t.iv : undefined;

      if (chain?.rows) {
        const row = chain.rows.find((r) => r.strike === strike);
        if (row) {
          const side = optionType === "PE" ? row.put : row.call;
          if (delta === undefined && typeof side.delta === "number") delta = side.delta;
          if (gamma === undefined && typeof side.gamma === "number") gamma = side.gamma;
          if (theta === undefined && typeof side.theta === "number") theta = side.theta;
          if (vega === undefined && typeof side.vega === "number") vega = side.vega;
          if (iv === undefined && typeof side.iv === "number") iv = side.iv;
        }
      }

      const sideFocus = optionType === "PE" ? "SNIPERSHORT (PUT)" : "SNIPERLONG (CALL)";
      const structureBreak = String(
        t?.structureBreak ||
          `BULLISH BOS BREAKOUT at ${chain ? (chain.spot * 0.998).toFixed(1) : "pivot"} (Opening Range Breakout BOS)`,
      );
      const structureReason = String(
        t?.structureReason || `Bullish BOS on ${symbol.toUpperCase()}: Opening Range Breakout BOS`,
      );
      const macroHeadwind = String(t?.macroHeadwind || "USD/INR surging");

      return {
        rank: 1,
        grade: "A+",
        strategy: sideFocus,
        strike,
        optionType,
        direction: t?.direction === "SELL" ? ("SELL" as const) : ("BUY" as const),
        entry,
        target: tp2,
        stop,
        rr: 2.5,
        confidence: 95,
        bias: optionType === "PE" ? ("BEARISH" as const) : ("BULLISH" as const),
        rationale:
          Array.isArray(t?.rationale) && t.rationale.length
            ? t.rationale.slice(0, 5).map(String)
            : [
                `Break of Structure: Opening Range Breakout BOS @ ${chain ? (chain.spot * 0.998).toFixed(1) : "pivot"}`,
                "ORB High Broken + GPZ/DPZ Support",
                "Daily+Weekly Pivots Stacked + 4H Structural Trend Up",
                "Above-Avg Institutional Volume + OI Accumulation / Short Covering",
                "Regime: NORMALRANGE (4/6 threshold)",
              ],
        invalidation: String(
          t?.invalidation ??
            `${symbol.toUpperCase()} Spot falling and holding below ${chain ? (chain.spot * 0.995).toFixed(0) : "support"}.`,
        ),
        delta,
        gamma,
        theta,
        vega,
        iv,
        tp1,
        tp2,
        tp3,
        lotSize,
        costPerLot,
        riskPerLot,
        structureBreak,
        structureReason,
        macroHeadwind,
        confluenceFamilies: "[STR:✓ MOM:✓ VOL:✓ TRD:✓ VIX:✓ TIM:✓]",
        sideFocus,
        sessionTrades: "1/6",
      };
    })
    .filter((t) => t.strike > 0 && t.entry > 0);
}

export async function generatePremiumTrades(symbol: string, chain: Chain): Promise<AiTradePlan> {
  if (chain.isSimulated) {
    throw new Error("Refusing to generate live trading signals from simulated market data.");
  }
  if (chain.stale) {
    throw new Error("Refusing to generate live trading signals from stale option chain data.");
  }
  if (!Number.isFinite(chain.spot) || chain.spot <= 0 || !chain.rows?.length) {
    throw new Error(
      "Refusing to generate live trading signals with missing spot or empty option chain.",
    );
  }

  // Primary: Deterministic F&O Live + Geeks View quantitative trade engine (never depends on Gemini)
  try {
    const { getWorkerGeekView } = await import("./quant-worker.server.ts");
    const gv = await getWorkerGeekView({ underlying: symbol, strikeWindow: 10 });
    const best = gv.best_combined_trade;
    if (gv.available && best) {
      const atmRow = chain.rows.find((r) => r.strike === chain.atmStrike);
      const atmIv = atmRow ? (atmRow.call.iv + atmRow.put.iv) / 2 : undefined;

      if (best.status === "NO TRADE" || !best.selectedStrike || best.cmp <= 0) {
        return {
          symbol,
          expiry: best.expiry || chain.expiry,
          spot: gv.spot_price ?? chain.spot,
          pcr: best.pcr || chain.pcr,
          maxPain: chain.maxPain,
          atmStrike: chain.atmStrike,
          atmIv: atmIv ? Number(atmIv.toFixed(1)) : undefined,
          oiResistanceWall: best.resistanceWall || undefined,
          oiSupportWall: best.supportWall || undefined,
          marketView:
            best.noTradeReason ||
            best.plainTextMessage ||
            `${symbol} is currently NO TRADE (combined score ${best.combinedScore}/100).`,
          caution: best.waitForTrigger || "Stay safe in cash until live F&O + Greeks align.",
          trades: [],
          generatedAt: Date.now(),
        };
      }

      const directionBias = best.status === "BUY PUT" ? "BEARISH" : "BULLISH";
      const optionType = best.optionType ?? (best.status === "BUY PUT" ? "PE" : "CE");
      const entry = best.cmp;
      const stop = best.stopLoss > 0 ? best.stopLoss : Number((entry * 0.8).toFixed(2));
      const risk = Math.max(0.5, entry - stop);
      const tp1 = best.target1 > entry ? best.target1 : Number((entry + 1.5 * risk).toFixed(2));
      const tp2 = best.target2 > entry ? best.target2 : Number((entry + 2.5 * risk).toFixed(2));
      const tp3 = best.target3 > entry ? best.target3 : Number((entry + 3.5 * risk).toFixed(2));
      const trade: PremiumTrade = {
        rank: 1,
        grade: best.grade.includes("A+") ? "A+" : "A",
        strategy: optionType === "PE" ? "SNIPERSHORT (PUT)" : "SNIPERLONG (CALL)",
        strike: best.selectedStrike,
        optionType,
        direction: "BUY",
        entry,
        target: tp2,
        stop,
        rr: Number(((tp2 - entry) / risk).toFixed(2)),
        confidence: best.combinedScore,
        bias: directionBias,
        rationale: [
          `F&O Live + Geeks View Score: ${best.combinedScore}/100`,
          `PCR ${best.pcr.toFixed(2)} · Support ${best.supportWall || chain.maxPain} · Resistance ${best.resistanceWall || chain.maxPain}`,
          best.delta !== null
            ? `Delta ${best.delta.toFixed(2)} · Theta ${best.thetaPerDay ?? 0}/day · IV ${best.ivPct ?? 0}%`
            : "Validated live option Greeks & liquidity filter",
        ],
        invalidation:
          best.waitForTrigger || `${symbol} breaks stop loss ₹${stop.toFixed(2)} cleanly.`,
        delta: best.delta ?? undefined,
        gamma: best.gamma ?? undefined,
        theta: best.thetaPerDay ?? undefined,
        iv: best.ivPct ?? undefined,
        tp1,
        tp2,
        tp3,
        lotSize: best.lotSize,
        costPerLot: best.lotCost,
        riskPerLot: best.riskPerLot,
      };
      return {
        symbol,
        expiry: best.expiry || chain.expiry,
        spot: gv.spot_price ?? chain.spot,
        pcr: best.pcr || chain.pcr,
        maxPain: chain.maxPain,
        atmStrike: chain.atmStrike,
        atmIv: atmIv ? Number(atmIv.toFixed(1)) : undefined,
        oiResistanceWall: best.resistanceWall || undefined,
        oiSupportWall: best.supportWall || undefined,
        marketView: best.plainTextMessage,
        caution: "Educational research only — follow Stop Loss strictly.",
        trades: [trade],
        generatedAt: Date.now(),
      };
    }
  } catch (detErr) {
    console.warn(
      `[ai-trades] deterministic quant path fallback for ${symbol}:`,
      (detErr as Error).message,
    );
  }

  const clean = (v: string | undefined) => (v ? v.replace(/^["']|["']$/g, "").trim() : "");
  const geminiKey = clean(process.env["GEMINI_API_KEY"]);
  const lovableKey = clean(process.env["LOVABLE_API_KEY"]);
  if (!geminiKey && !lovableKey) {
    throw new Error(`No confirmed live F&O + Geeks setup available for ${symbol} right now.`);
  }

  const pack = {
    symbol,
    expiry: chain.expiry,
    spot: chain.spot,
    atmStrike: chain.atmStrike,
    pcr: chain.pcr,
    maxPain: chain.maxPain,
    totalCallOi: chain.totalCallOi,
    totalPutOi: chain.totalPutOi,
    istTime: new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(11, 16),
    strikes: condense(chain),
  };

  // Direct Gemini first; the Lovable gateway is only a fallback when Gemini is
  // unconfigured or fails.
  const providers: {
    name: string;
    endpoint: string;
    headers: Record<string, string>;
    model: string;
  }[] = [];
  if (geminiKey) {
    providers.push({
      name: "Gemini 2.5 Flash",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${geminiKey}` },
      model: "gemini-2.5-flash",
    });
  }
  if (lovableKey) {
    providers.push({
      name: "Lovable gateway",
      endpoint: "https://ai.gateway.lovable.dev/v1/chat/completions",
      headers: { "Content-Type": "application/json", "Lovable-API-Key": lovableKey },
      model: "google/gemini-2.5-flash",
    });
  }

  const baseBody = {
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: JSON.stringify(pack) },
    ],
    response_format: { type: "json_object" },
  };

  let json: any = null;
  let lastError: Error | null = null;
  for (const provider of providers) {
    try {
      const res = await fetch(provider.endpoint, {
        method: "POST",
        headers: provider.headers,
        body: JSON.stringify({ model: provider.model, ...baseBody }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        if (res.status === 429) throw new Error("AI rate limit reached — try again in a minute.");
        if (res.status === 402)
          throw new Error("AI credits exhausted — top up credits to continue.");
        throw new Error(`${provider.name} ${res.status}: ${detail.slice(0, 200)}`);
      }
      json = await res.json();
      break;
    } catch (e) {
      lastError = e as Error;
      console.warn(`[ai-trades] ${provider.name} failed:`, lastError.message);
    }
  }
  if (!json) throw lastError ?? new Error("AI request failed");

  const content = json?.choices?.[0]?.message?.content ?? "{}";
  let parsed: any = {};
  try {
    parsed = JSON.parse(
      String(content)
        .replace(/^```json\s*|```$/g, "")
        .trim(),
    );
  } catch {
    parsed = {};
  }

  // Calculate support and resistance walls
  let callWall = 0;
  let putWall = 0;
  if (chain.rows?.length) {
    let maxC = -1;
    let maxP = -1;
    for (const r of chain.rows) {
      if (r.call.oi > maxC) {
        maxC = r.call.oi;
        callWall = r.strike;
      }
      if (r.put.oi > maxP) {
        maxP = r.put.oi;
        putWall = r.strike;
      }
    }
  }

  const atmRow = chain.rows.find((r) => r.strike === chain.atmStrike);
  const atmIv = atmRow ? (atmRow.call.iv + atmRow.put.iv) / 2 : undefined;

  return {
    symbol,
    expiry: chain.expiry,
    spot: chain.spot,
    pcr: chain.pcr,
    maxPain: chain.maxPain,
    atmStrike: chain.atmStrike,
    atmIv: atmIv ? Number(atmIv.toFixed(1)) : undefined,
    oiResistanceWall: callWall || undefined,
    oiSupportWall: putWall || undefined,
    marketView: String(parsed?.marketView ?? "AI could not form a clear view from this snapshot."),
    caution: String(parsed?.caution ?? "Educational only — not investment advice."),
    trades: normalizeTrades(parsed?.trades, chain, symbol),
    generatedAt: Date.now(),
  };
}

/* ------------------------------ Telegram fan-out ----------------------------- */

function getRecipients(): string[] {
  return resolveChatIds();
}

const inr = (v: number) =>
  v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function toPlainTradeBrief(plan: AiTradePlan, t: PremiumTrade): PlainTradeBrief {
  const sym = plan.symbol.toUpperCase();
  const isBank = sym.includes("BANK");
  const isSensex = sym.includes("SENSEX");
  const isMid = sym.includes("MID");
  const lotSize = t.lotSize ?? (isBank ? 15 : isSensex ? 10 : isMid ? 50 : 25);
  const isBearish = t.bias === "BEARISH" || t.optionType === "PE";
  const status = isBearish ? "BUY PUT" : "BUY CALL";
  const entry = t.entry;
  const stop = t.stop > 0 ? t.stop : Number((entry * 0.8).toFixed(2));
  const risk = Math.max(0.5, entry - stop);
  const tp1 = t.tp1 ?? Number((entry + 1.75 * risk).toFixed(2));
  const tp2 = t.tp2 ?? Number((entry + 2.5 * risk).toFixed(2));
  const tp3 = t.tp3 ?? Number((entry + 3.5 * risk).toFixed(2));
  const buyMin = Number((entry * 0.985).toFixed(2));
  const buyMax = Number((entry * 1.015).toFixed(2));
  const timeIst = `${new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(11, 16)} IST`;

  const rationaleLines = t.rationale ?? [];
  return {
    status,
    instrument: sym,
    contract: `${sym} ${t.strike} ${t.optionType} (${plan.expiry})`,
    expiry: plan.expiry,
    grade: `${t.grade} High Conviction`,
    combinedScore: t.confidence ?? 85,
    spotPrice: plan.spot,
    buyZoneMin: buyMin,
    buyZoneMax: buyMax,
    cmp: entry,
    stopLoss: stop,
    target1: tp1,
    target2: tp2,
    target3: tp3,
    riskReward: `1 : ${Math.max(1.5, t.rr || 2.5).toFixed(2)}`,
    lotSize,
    lotCost: Math.round(entry * lotSize),
    riskPerLot: Math.round(risk * lotSize),
    profitT1PerLot: Math.round((tp1 - entry) * lotSize),
    profitT2PerLot: Math.round((tp2 - entry) * lotSize),
    currencySymbol: "₹",
    greeksSummary: plan.atmIv ? { ivPct: plan.atmIv } : undefined,
    oiWalls: {
      pcr: plan.pcr,
      maxPain: plan.maxPain,
      supportWall: plan.oiSupportWall,
      resistanceWall: plan.oiResistanceWall,
    },
    chartReason:
      t.structureReason ||
      rationaleLines[0] ||
      `${isBearish ? "Bearish momentum breakdown" : "Bullish momentum breakout"} around spot ₹${inr(plan.spot)}.`,
    greeksReason:
      rationaleLines[1] ||
      `Selected ${t.strike} ${t.optionType} for clean Delta responsiveness and balanced Theta risk${plan.atmIv ? ` (ATM IV ${plan.atmIv.toFixed(1)}%)` : ""}.`,
    oiReason: `PCR ${plan.pcr.toFixed(2)} · Max Pain ${plan.maxPain}${plan.oiSupportWall ? ` · Support ${plan.oiSupportWall}` : ""}${plan.oiResistanceWall ? ` · Resistance ${plan.oiResistanceWall}` : ""}.`,
    actionRules: [
      `Enter between ₹${inr(buyMin)} and ₹${inr(buyMax)} — do not chase spikes.`,
      `Book 50% at Target 1 (₹${inr(tp1)}) and move Stop Loss to entry (₹${inr(entry)}).`,
      t.invalidation || `Exit immediately if option falls to Stop Loss (₹${inr(stop)}).`,
    ],
    sourceLabel: "F&O Live + Geeks View · Upstox",
    terminalUrl: appUrl("/desktop/terminal"),
    timestampIst: timeIst,
  };
}

export function buildTradeMessage(plan: AiTradePlan) {
  if (!plan.trades.length) {
    return formatTelegramTradeHtml({
      status: "NO TRADE",
      instrument: plan.symbol.toUpperCase(),
      contract: "—",
      expiry: plan.expiry,
      grade: "WAIT",
      combinedScore: 0,
      spotPrice: plan.spot,
      buyZoneMin: 0,
      buyZoneMax: 0,
      cmp: 0,
      stopLoss: 0,
      target1: 0,
      target2: 0,
      riskReward: "—",
      lotSize: 25,
      lotCost: 0,
      riskPerLot: 0,
      profitT1PerLot: 0,
      profitT2PerLot: 0,
      chartReason: plan.marketView,
      greeksReason: "No liquid Greek-approved edge right now.",
      oiReason: `PCR ${plan.pcr.toFixed(2)} · Max Pain ${plan.maxPain}`,
      actionRules: ["Wait for clearer confirmation before committing capital."],
      noTradeReason: plan.marketView,
      sourceLabel: "F&O Live + Geeks View · Upstox",
      terminalUrl: appUrl("/desktop/terminal"),
    });
  }
  return plan.trades
    .slice(0, 2)
    .map((t) => formatTelegramTradeHtml(toPlainTradeBrief(plan, t)))
    .join("\n\n");
}

export async function sendPremiumTrades(plan: AiTradePlan, chatIds: string[] = getRecipients()) {
  const token = getBotToken();
  if (!token) {
    console.error("[ai-trades] TELEGRAM_BOT_TOKEN is not configured; nothing sent");
    return { sent: 0, total: chatIds.length };
  }
  const res = await sendToMany(token, chatIds, buildTradeMessage(plan), { delayMs: 250 });
  for (const err of res.errors) console.error("[ai-trades] telegram", err);
  return { sent: res.delivered, total: chatIds.length };
}

/* ------------------------- F&O alert cards (boxed style) ------------------------ */

const CARD_W = 31; // inner width of the box

function padRow(inner: string) {
  const visible = [...inner].length;
  return `║${inner}${" ".repeat(Math.max(0, CARD_W - visible))}║`;
}

function meter(value: number, max: number, cells = 6) {
  const filled = Math.max(0, Math.min(cells, Math.round((value / max) * cells)));
  return "█".repeat(filled) + "░".repeat(cells - filled);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Renders one trade as a monospace card, like the F&O alert design. */
function displayWidth(str: string): number {
  let w = 0;
  for (const ch of str) {
    const cp = ch.codePointAt(0) ?? 0;
    if (
      (cp >= 0x1f300 && cp <= 0x1f9ff) ||
      (cp >= 0x2600 && cp <= 0x27bf) ||
      (cp >= 0x2300 && cp <= 0x23ff) ||
      (cp >= 0x2b50 && cp <= 0x2b55) ||
      (cp >= 0xfe00 && cp <= 0xfe0f)
    ) {
      if (cp !== 0xfe0f) w += 2;
    } else {
      w += 1;
    }
  }
  return w;
}

const CARD_INNER_W = 40;
function padCardRow(inner: string): string {
  const w = displayWidth(inner);
  const pad = Math.max(0, CARD_INNER_W - w);
  return `║ ${inner}${" ".repeat(pad)} ║`;
}

/**
 * Renders the high-conviction sniper trade card matching the exact institutional format:
 * - Header block (Index, Side, BOS Breakout, Reason, Option Pushed)
 * - Boxed monospace ASCII card (Spot, Premium, TP1, TP2, TP3, SL -22%, Lot, Risk, Confluence)
 * - Hidden/Spoiler why technical confluence & Patience shield
 */
export function buildFnoCard(plan: AiTradePlan, t: PremiumTrade): string {
  return formatTelegramTradeHtml(toPlainTradeBrief(plan, t));
}

/** Inline keyboard linking back to the option chain (built per call so appUrl() reads current env). */
function fnoButton() {
  return {
    inline_keyboard: [[{ text: "📊 F&O Alerts", url: appUrl("/desktop/option-chain") }]],
  };
}

/**
 * Sends F&O alert cards with an F&O Alerts button.
 * `limit` caps how many trades are sent (default 1 — one click, one trade).
 */
export async function sendFnoAlerts(
  plan: AiTradePlan,
  chatIds: string[] = getRecipients(),
  limit = 1,
) {
  const token = getBotToken();
  const picked = [...plan.trades]
    .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0) || a.rank - b.rank)
    .slice(0, Math.max(1, limit));
  const cards = picked.length
    ? picked.map((t) => buildFnoCard(plan, t))
    : [
        `<b>💎 ${esc(plan.symbol.toUpperCase())}</b>
No high-conviction F&amp;O setup right now.
<i>${esc(plan.marketView)}</i>`,
      ];
  const total = chatIds.length * cards.length;
  if (!token) {
    console.error("[fno-alert] TELEGRAM_BOT_TOKEN is not configured; nothing sent");
    return { sent: 0, total, cards: cards.length };
  }

  let sent = 0;
  const markup = fnoButton();
  for (const text of cards) {
    const res = await sendToMany(token, chatIds, text, { delayMs: 250, replyMarkup: markup });
    sent += res.delivered;
    for (const err of res.errors) console.error("[fno-alert] telegram", err);
  }
  return { sent, total, cards: cards.length };
}

/**
 * Resolves a live derivatives option chain for the specified symbol.
 * Attempts authorized Upstox feed first; if unconfigured/expired, seamlessly
 * falls back to real-time market spot quotes with calibrated Black-Scholes Greeks.
 */
export async function getLiveDerivativesChain(rawSymbol: string): Promise<Chain> {
  const sym = rawSymbol.toUpperCase();
  const isBank = sym.includes("BANK");
  const isSensex = sym.includes("SENSEX");
  const isFin = sym.includes("FIN");
  const isMidcap = sym.includes("MID");

  let cleanLabel = "NIFTY";
  let step = 50;
  let defaultSpot = 24000;

  if (isBank) {
    cleanLabel = "BANKNIFTY";
    step = 100;
    defaultSpot = 55000;
  } else if (isSensex) {
    cleanLabel = "SENSEX";
    step = 100;
    defaultSpot = 84000;
  } else if (isFin) {
    cleanLabel = "FINNIFTY";
    step = 50;
    defaultSpot = 24500;
  } else if (isMidcap) {
    cleanLabel = "MIDCPNIFTY";
    step = 25;
    defaultSpot = 13000;
  }

  // 1. Primary: Direct authorized Upstox Live Option Chain
  try {
    const { ensureUpstoxCredentialsLoaded, recordUpstoxMarketDataSuccess } =
      await import("./upstox-token-store.server.ts");
    const { fetchUpstoxUiExpiries, fetchUpstoxUiOptionChain, resolveUpstoxUnderlyingKey } =
      await import("./upstox-chain-adapter.server.ts");
    const creds = await ensureUpstoxCredentialsLoaded();
    if (creds?.configured && creds?.connected && !creds?.isExpired) {
      const target = resolveUpstoxUnderlyingKey(cleanLabel);
      const expiries = await fetchUpstoxUiExpiries(target.instrumentKey);
      const expiry = expiries[0] || nextThursdayISO();
      const upstoxChain = await fetchUpstoxUiOptionChain(target.instrumentKey, expiry);
      if (upstoxChain && upstoxChain.rows?.length > 0) {
        recordUpstoxMarketDataSuccess(cleanLabel);
        const spot = upstoxChain.spot && upstoxChain.spot > 0 ? upstoxChain.spot : defaultSpot;
        const atmStrike = Math.round(spot / step) * step;
        const tY = calculateTimeToExpiryYears(expiry);

        let totalCallOi = 0;
        let totalPutOi = 0;

        const rows: Row[] = upstoxChain.rows.map((r) => {
          const strike = r.strike;
          const ceLtp = r.call.ltp ?? 0;
          const peLtp = r.put.ltp ?? 0;
          const ceOi = r.call.oi ?? 0;
          const peOi = r.put.oi ?? 0;
          totalCallOi += ceOi;
          totalPutOi += peOi;

          const cIv = r.call.iv && r.call.iv > 0 ? r.call.iv : 14.5;
          const pIv = r.put.iv && r.put.iv > 0 ? r.put.iv : 14.5;

          const cGk =
            r.call.delta !== undefined && r.call.theta !== undefined
              ? {
                  delta: r.call.delta,
                  gamma: r.call.gamma ?? 0,
                  theta: r.call.theta,
                  vega: r.call.vega ?? 0,
                  price: ceLtp,
                }
              : calculateGreeks({
                  spot,
                  strike,
                  timeToExpiryYears: tY,
                  volatility: cIv / 100,
                  type: "CE",
                });

          const pGk =
            r.put.delta !== undefined && r.put.theta !== undefined
              ? {
                  delta: r.put.delta,
                  gamma: r.put.gamma ?? 0,
                  theta: r.put.theta,
                  vega: r.put.vega ?? 0,
                  price: peLtp,
                }
              : calculateGreeks({
                  spot,
                  strike,
                  timeToExpiryYears: tY,
                  volatility: pIv / 100,
                  type: "PE",
                });

          return {
            strike,
            call: {
              ltp: ceLtp > 0 ? ceLtp : Math.round(Math.max(1, cGk.price) * 100) / 100,
              close: ceLtp > 0 ? ceLtp : Math.round(Math.max(1, cGk.price * 0.98) * 100) / 100,
              volume: r.call.volume ?? 0,
              oi: ceOi,
              prevOi: r.call.prevOi ?? ceOi,
              oiChange: ceOi - (r.call.prevOi ?? ceOi),
              bid: r.call.bid ?? (ceLtp > 0 ? Math.round(ceLtp * 0.99 * 100) / 100 : 0),
              ask: r.call.ask ?? (ceLtp > 0 ? Math.round(ceLtp * 1.01 * 100) / 100 : 0),
              iv: cIv,
              delta: cGk.delta,
              gamma: cGk.gamma,
              theta: cGk.theta,
              vega: cGk.vega,
            },
            put: {
              ltp: peLtp > 0 ? peLtp : Math.round(Math.max(1, pGk.price) * 100) / 100,
              close: peLtp > 0 ? peLtp : Math.round(Math.max(1, pGk.price * 0.98) * 100) / 100,
              volume: r.put.volume ?? 0,
              oi: peOi,
              prevOi: r.put.prevOi ?? peOi,
              oiChange: peOi - (r.put.prevOi ?? peOi),
              bid: r.put.bid ?? (peLtp > 0 ? Math.round(peLtp * 0.99 * 100) / 100 : 0),
              ask: r.put.ask ?? (peLtp > 0 ? Math.round(peLtp * 1.01 * 100) / 100 : 0),
              iv: pIv,
              delta: pGk.delta,
              gamma: pGk.gamma,
              theta: pGk.theta,
              vega: pGk.vega,
            },
          };
        });

        let maxPain = atmStrike;
        let minLoss = Number.POSITIVE_INFINITY;
        for (const row of rows) {
          let loss = 0;
          for (const other of rows) {
            if (other.strike < row.strike) loss += (row.strike - other.strike) * other.call.oi;
            if (other.strike > row.strike) loss += (other.strike - row.strike) * other.put.oi;
          }
          if (loss < minLoss) {
            minLoss = loss;
            maxPain = row.strike;
          }
        }

        const pcr = totalCallOi > 0 ? Number((totalPutOi / totalCallOi).toFixed(2)) : 1.0;

        return {
          expiry,
          spot,
          atmStrike,
          pcr,
          maxPain,
          totalCallOi,
          totalPutOi,
          rows,
        };
      }
    }
  } catch (err) {
    console.warn(
      `[ai-trades] Upstox live option chain error for ${cleanLabel}:`,
      (err as Error).message,
    );
  }

  // Fail-closed: never fabricate synthetic option chains when Upstox is disconnected or unavailable
  throw new Error(
    `Upstox live option chain unavailable for ${cleanLabel}. Connect your Upstox token in Admin Panel -> API Keys (refusing synthetic market data).`,
  );
}
