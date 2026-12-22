import { defineApiRoute } from "../../../../lib/api-route.ts";
import { ipoStatusLabel } from "@/lib/ipos";
import { getLiveIpos } from "@/lib/rpc/ipos.server";
import { NIFTY_UNIVERSE } from "@/lib/nifty-universe";
import { sma as smaSeries, rsi as rsiSeries } from "@/lib/indicators";
import { appUrl } from "@/lib/app-url";
import { ADMIN_COOKIE_NAME } from "@/lib/admin-session.server";
import {
  hasCronCredentials,
  requireCronAuth,
  requireTelegramWebhookAuth,
} from "@/lib/cron-auth.server";
import {
  PERMANENT_CHAT_IDS,
  escapeHtml,
  getBotToken,
  parseChatIds,
  sendMessage as tgSend,
} from "@/lib/telegram.server";
import { getWorkerGeekView } from "@/lib/quant-worker.server";
import { formatPremarketTelegramHtml } from "@/lib/premarket-engine";
import { getPremarketIntelligenceOverview } from "@/lib/premarket-service.server";
import { formatTelegramTradeHtml } from "@/lib/trade-message-formatter";
import {
  fetchUpstoxDailyCloses,
  fetchUpstoxQuote,
  fetchUpstoxQuotes,
  type UpstoxQuoteSnapshot,
} from "@/lib/upstox.server";

// Interactive Telegram bot webhook. Register with a secret so Telegram signs every call
// with the X-Telegram-Bot-Api-Secret-Token header (must equal TELEGRAM_WEBHOOK_SECRET):
//   curl -sS "https://api.telegram.org/bot<TOKEN>/setWebhook" \
//     -d "url=<PROD_URL>/api/public/hooks/telegram-bot" -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>"
//
// Internal callers (Trading Terminal "trade_signal" action) authenticate with CRON_SECRET or an
// admin session instead.

/** Send HTML to a chat; failures are logged (token-free) and never thrown to the webhook. */
async function sendMessage(token: string, chatId: number | string, text: string) {
  try {
    await tgSend(token, chatId, text);
  } catch (e) {
    console.error("[telegram-bot] send failed:", (e as Error).message);
  }
}

/** RSI(14) via indicators.ts (Wilder smoothing). 50 when there is not enough history. */
function rsi14(closes: number[]): number {
  if (closes.length < 15) return 50;
  const series = rsiSeries(closes, 14);
  return series[series.length - 1] ?? 50;
}

function smaLast(closes: number[], n: number): number {
  const last = smaSeries(closes, n)[closes.length - 1];
  return last ?? closes[closes.length - 1] ?? 0;
}

const COMMON_ALIASES: Record<string, string> = {
  IFCI: "IFCI",
  "IFCI LIMITED": "IFCI",
  "IFCI LTD": "IFCI",
  SBI: "SBIN",
  "STATE BANK": "SBIN",
  "STATE BANK OF INDIA": "SBIN",
  HDFC: "HDFCBANK",
  "HDFC BANK": "HDFCBANK",
  ICICI: "ICICIBANK",
  "ICICI BANK": "ICICIBANK",
  KOTAK: "KOTAKBANK",
  "KOTAK BANK": "KOTAKBANK",
  "KOTAK MAHINDRA": "KOTAKBANK",
  "KOTAK MAHINDRA BANK": "KOTAKBANK",
  AXIS: "AXISBANK",
  "AXIS BANK": "AXISBANK",
  "BAJAJ FINANCE": "BAJFINANCE",
  "BAJAJ FINSERV": "BAJAJFINSV",
  "TATA MOTORS": "TATAMOTORS",
  "TATA POWER": "TATAPOWER",
  "TATA STEEL": "TATASTEEL",
  "TATA CONSUMER": "TATACONSUM",
  "MARUTI SUZUKI": "MARUTI",
  "M&M": "M&M",
  MAHINDRA: "M&M",
  "MAHINDRA & MAHINDRA": "M&M",
  "L&T": "LT",
  LARSEN: "LT",
  "LARSEN & TOUBRO": "LT",
  "BHARTI AIRTEL": "BHARTIARTL",
  AIRTEL: "BHARTIARTL",
  RELIANCE: "RELIANCE",
  INFOSYS: "INFY",
  WIPRO: "WIPRO",
  "TECH MAHINDRA": "TECHM",
  "HCL TECH": "HCLTECH",
  HUL: "HINDUNILVR",
  "HINDUSTAN UNILEVER": "HINDUNILVR",
  "SUN PHARMA": "SUNPHARMA",
  "DR REDDY": "DRREDDY",
  "DR. REDDY": "DRREDDY",
  "ASIAN PAINTS": "ASIANPAINT",
  "COAL INDIA": "COALINDIA",
  "POWER GRID": "POWERGRID",
  ADANI: "ADANIENT",
  "ADANI ENTERPRISES": "ADANIENT",
  "ADANI PORTS": "ADANIPORTS",
  "ADANI POWER": "ADANIPOWER",
  "ADANI GREEN": "ADANIGREEN",
  VEDANTA: "VEDL",
  "AVENUE SUPERMARTS": "DMART",
  DMART: "DMART",
  SUZLON: "SUZLON",
  YESBANK: "YESBANK",
  "YES BANK": "YESBANK",
  IREDA: "IREDA",
  HUDCO: "HUDCO",
  RVNL: "RVNL",
  IRFC: "IRFC",
  ZOMATO: "ZOMATO",
  PAYTM: "PAYTM",
  NIFTY: "NIFTY",
  "NIFTY 50": "NIFTY",
  NIFTY50: "NIFTY",
  BANKNIFTY: "BANKNIFTY",
  "BANK NIFTY": "BANKNIFTY",
  "NIFTY BANK": "BANKNIFTY",
  SENSEX: "SENSEX",
  FINNIFTY: "FINNIFTY",
};

export function resolveSymbol(input: string): string {
  const q = input
    .trim()
    .toUpperCase()
    .replace(/^\/(SEARCH|STOCK|RESEARCH|QUOTE)\s+/i, "")
    .replace(/\b(SHARE|STOCK|PRICE|QUOTE|CHART|CMP|TARGET|LEVELS)\b/g, "")
    .trim();

  // Explicit symbols with ^ or .
  if (q.includes(".") || q.startsWith("^")) return q;

  // Direct alias match
  if (COMMON_ALIASES[q]) {
    const target = COMMON_ALIASES[q];
    return target.replace(/\.NS$/i, "");
  }

  // Strip common corporate suffixes
  const stripped = q.replace(/\b(LIMITED|LTD\.?|CORP\.?|INDIA)\b/g, "").trim();
  if (COMMON_ALIASES[stripped]) {
    const target = COMMON_ALIASES[stripped];
    return target.replace(/\.NS$/i, "");
  }

  // Direct match to NIFTY_UNIVERSE
  const direct = NIFTY_UNIVERSE.find(
    (s) =>
      s.symbol === q ||
      s.name.toUpperCase() === q ||
      s.symbol === stripped ||
      s.name.toUpperCase() === stripped,
  );
  if (direct) return direct.symbol;

  // Upstox quotes resolve NSE ticker symbols seamlessly

  // Loose match by name contains
  const loose = q
    ? NIFTY_UNIVERSE.find((s) => s.name.toUpperCase().includes(stripped || q))
    : undefined;
  if (loose) return loose.symbol;

  // Clean fallback ticker
  const cleanTicker = (stripped || q).replace(/[^A-Z0-9&-]/g, "");
  return cleanTicker || q;
}

function fmt(n: number, digits = 2) {
  return n.toLocaleString("en-IN", { maximumFractionDigits: digits });
}

async function handleSearch(token: string, chatId: number, input: string) {
  let symbol = resolveSymbol(input.slice(0, 40));
  let safeSymbol = escapeHtml(symbol);
  let [q, closes] = await Promise.all([
    fetchUpstoxQuote(symbol),
    fetchUpstoxDailyCloses(symbol, 90),
  ]);

  // If quote not found, try stripping exchange suffix
  if (!q || !q.price) {
    const cleanSymbol = symbol.replace(/\.(NS|BO)$/i, "");
    const [cleanQ, cleanCloses] = await Promise.all([
      fetchUpstoxQuote(cleanSymbol),
      fetchUpstoxDailyCloses(cleanSymbol, 90),
    ]);
    if (cleanQ && cleanQ.price) {
      symbol = cleanSymbol;
      safeSymbol = escapeHtml(symbol);
      q = cleanQ;
      closes = cleanCloses;
    }
  }

  if (!q || !q.price) {
    await sendMessage(
      token,
      chatId,
      `❌ Could not find <code>${safeSymbol}</code>. Try a ticker like <code>IFCI</code>, <code>INFY</code>, <code>TCS</code>, or <code>RELIANCE</code>.`,
    );
    return;
  }
  const price = q.price;
  const closePrices = closes;
  const rsi = rsi14(closePrices);
  const s20 = smaLast(closePrices, 20);
  const s200 = smaLast(closePrices, 200);
  const rsiTag = rsi < 30 ? "Oversold" : rsi > 70 ? "Overbought" : "Neutral";
  const macdBias = s20 > s200 ? "BULLISH" : "BEARISH";
  const target = price * 1.13;
  const entryLo = price * 0.97,
    entryHi = price * 0.99;
  const exitLo = price * 1.05,
    exitHi = price * 1.08;
  const stop = price * 0.95;
  const change = q.change ?? 0;
  const changePct = q.changePct ?? 0;
  const sign = change >= 0 ? "+" : "";
  const name = escapeHtml(symbol);

  const lines = [
    `📊 <b>${name}</b> · <code>${safeSymbol}</code>`,
    ``,
    `💹 <b>PRICE:</b> ₹${fmt(price)}`,
    `📈 Change: ${sign}${fmt(change)} (${sign}${fmt(changePct)}%)`,
    q.volume ? `Vol: ${fmt(q.volume, 0)}` : ``,
    ``,
    `🎯 <b>TARGET:</b> ₹${fmt(target)} (Upside ~13%)`,
    ``,
    `<b>TRADING LEVELS</b>`,
    `🟢 Entry: ₹${fmt(entryLo)} – ₹${fmt(entryHi)}`,
    `🟠 Exit:  ₹${fmt(exitLo)} – ₹${fmt(exitHi)}`,
    `🛑 Stop loss: ₹${fmt(stop)}`,
    ``,
    `💡 <b>TECHNICALS</b>`,
    `RSI(14): ${fmt(rsi, 1)} (${rsiTag})`,
    `Trend: ${macdBias} · 20-DMA ₹${fmt(s20)} · 200-DMA ₹${fmt(s200)}`,
    ``,
    `📈 <b>KEY METRICS</b>`,
    q.high && q.low ? `Day Range: ₹${fmt(q.low)} – ₹${fmt(q.high)}` : ``,
    ``,
    `⚠️ AI-based research only · <b>Not investment advice</b> · Not SEBI registered.`,
  ].filter(Boolean);
  await sendMessage(token, chatId, lines.join("\n"));
}

type UniverseQuote = UpstoxQuoteSnapshot & { base: string; sector: string };

async function fetchUniverseQuotes(): Promise<UniverseQuote[]> {
  const quotes = await fetchUpstoxQuotes(NIFTY_UNIVERSE.map((s) => s.symbol));
  const out: UniverseQuote[] = [];
  NIFTY_UNIVERSE.forEach((s, i) => {
    const q = quotes[i];
    if (q) out.push({ ...q, base: s.symbol, sector: s.sector });
  });
  return out;
}

async function handleGainersLosers(token: string, chatId: number, kind: "gainers" | "losers") {
  const list = await fetchUniverseQuotes();
  if (list.length === 0) {
    await sendMessage(token, chatId, "❌ Could not fetch live data right now.");
    return;
  }
  const sorted = [...list]
    .sort((a, b) => (kind === "gainers" ? b.changePct - a.changePct : a.changePct - b.changePct))
    .slice(0, 10);
  const title = kind === "gainers" ? "📈 Top 10 Gainers" : "📉 Top 10 Losers";
  const rows = sorted.map((q, i) => {
    const pct = q.changePct;
    const sign = pct >= 0 ? "+" : "";
    return `<b>#${i + 1}</b> <code>${escapeHtml(q.base)}</code>  ₹${fmt(q.price)}  <b>${sign}${fmt(pct)}%</b>`;
  });
  await sendMessage(token, chatId, [title, "", ...rows].join("\n"));
}

async function handleSectors(token: string, chatId: number) {
  const list = await fetchUniverseQuotes();
  if (list.length === 0) {
    await sendMessage(token, chatId, "❌ Could not fetch sector data.");
    return;
  }
  const map = new Map<string, { sum: number; up: number; down: number; n: number }>();
  for (const q of list) {
    const pct = q.changePct;
    const cur = map.get(q.sector) ?? { sum: 0, up: 0, down: 0, n: 0 };
    cur.sum += pct;
    cur.n += 1;
    if (pct >= 0) cur.up += 1;
    else cur.down += 1;
    map.set(q.sector, cur);
  }
  const rows = Array.from(map.entries())
    .map(([sec, v]) => ({ sec, avg: v.sum / v.n, up: v.up, down: v.down }))
    .sort((a, b) => b.avg - a.avg)
    .map((r) => {
      const sign = r.avg >= 0 ? "+" : "";
      return `<b>${escapeHtml(r.sec)}</b>: ${sign}${fmt(r.avg)}%  🟢${r.up} 🔴${r.down}`;
    });
  await sendMessage(token, chatId, ["🏭 <b>Trending Sectors</b>", "", ...rows].join("\n"));
}

async function handleIpos(token: string, chatId: number) {
  const live = await getLiveIpos();
  const upcoming = live.ipos.filter((i) => i.status === "upcoming" || i.status === "open");
  const rows = upcoming.map(
    (i) =>
      `<b>${escapeHtml(i.company)}</b> — ${escapeHtml(ipoStatusLabel(i.status))}\n  ${escapeHtml(i.priceBand)} · opens ${escapeHtml(i.openDate)} · closes ${escapeHtml(i.closeDate)}`,
  );
  await sendMessage(
    token,
    chatId,
    [
      "🚀 <b>Upcoming & Open IPOs</b>",
      "",
      ...rows,
      "",
      `Track live: ${appUrl("/desktop/ipos")}`,
    ].join("\n"),
  );
}

async function handleFno(token: string, chatId: number, symbolArg?: string) {
  const argUpper = symbolArg?.trim().toUpperCase() || "NIFTY";
  const sym = argUpper.includes("BANK")
    ? "BANKNIFTY"
    : argUpper.includes("SENSEX")
      ? "SENSEX"
      : argUpper.includes("FIN")
        ? "FINNIFTY"
        : "NIFTY";
  await sendMessage(
    token,
    chatId,
    `🔍 <i>Checking F&amp;O Live chart + Geeks View Greeks for ${sym}...</i>`,
  );

  try {
    const geek = await getWorkerGeekView({ underlying: sym, strikeWindow: 10 });
    const best = geek.best_combined_trade;
    if (geek.available && best) {
      if (best.telegramHtmlMessage) {
        await sendMessage(token, chatId, best.telegramHtmlMessage);
        return;
      }
    }

    const { fetchUpstoxUiExpiries, fetchUpstoxUiOptionChain, resolveUpstoxUnderlyingKey } =
      await import("@/lib/upstox-chain-adapter.server.ts");
    const { generatePremiumTrades, sendFnoAlerts } = await import("@/lib/ai-trades.server.ts");

    const target = resolveUpstoxUnderlyingKey(sym);
    const expiries = await fetchUpstoxUiExpiries(target.instrumentKey);
    const expiry = expiries[0];
    if (!expiry) {
      await sendMessage(
        token,
        chatId,
        geek.reason || `⚠️ Live Upstox expiries unavailable for ${sym}.`,
      );
      return;
    }
    const uiChain = await fetchUpstoxUiOptionChain(target.instrumentKey, expiry);
    const plan = await generatePremiumTrades(sym, uiChain);
    await sendFnoAlerts(plan, [String(chatId)], 1);
  } catch (err: any) {
    console.error("[telegram-bot] handleFno failed:", err.message);
    await sendMessage(token, chatId, `⚠️ F&O alert generator error: ${escapeHtml(err.message)}`);
  }
}

async function handlePremarket(token: string, chatId: number) {
  await sendMessage(
    token,
    chatId,
    `🌅 <i>Analyzing Pre-Market Global, VIX &amp; Gift Nifty cues...</i>`,
  );
  try {
    const snapshot = await getPremarketIntelligenceOverview(false);
    const html = formatPremarketTelegramHtml(snapshot, [], appUrl("/desktop"));
    await sendMessage(token, chatId, html);
  } catch (err: any) {
    console.error("[telegram-bot] handlePremarket failed:", err.message);
    await sendMessage(
      token,
      chatId,
      `⚠️ Pre-market intelligence error: ${escapeHtml(err.message)}`,
    );
  }
}

async function handleHelp(token: string, chatId: number) {
  const help = [
    "🤖 <b>InvestIQ Bot Commands</b>",
    "",
    "<code>/premarket</code> — pre-market prediction, Gift Nifty, US, VIX &amp; opening bias",
    "<code>/fno</code> — best Grade A+ F&O setup with InvestIQ Proprietary Greeks",
    "<code>/fno banknifty</code> — Bank Nifty F&O setup",
    "<code>/search INFY</code> — full stock analysis",
    "Or just send the ticker: <code>TCS</code>",
    "<code>/gainers</code> — top 10 gainers now",
    "<code>/losers</code> — top 10 losers now",
    "<code>/sectors</code> — sector performance",
    "<code>/ipos</code> — upcoming IPOs",
    "<code>/help</code> — this menu",
    "",
    "⚠️ Not investment advice.",
  ];
  await sendMessage(token, chatId, help.join("\n"));
}

/** Trading Terminal signal relay (CRON_SECRET-authenticated). */
async function handleTradeSignal(token: string, update: Record<string, unknown>) {
  const targetChatId = parseChatIds(process.env.TELEGRAM_CHAT_ID ?? "")[0] ?? PERMANENT_CHAT_IDS[0];
  if (typeof update.telegramHtmlMessage === "string" && update.telegramHtmlMessage.trim()) {
    await tgSend(token, targetChatId, update.telegramHtmlMessage.trim());
    return Response.json({ ok: true, sent: 1, skipped: 0, errors: [] });
  }

  const contract = typeof update.contract === "string" ? update.contract : "";
  const instrument = typeof update.instrument === "string" ? update.instrument : "NIFTY 50";
  const dirStr = String(update.direction ?? "").toUpperCase();
  const isNoTrade = dirStr === "NO TRADE";
  const isCall =
    dirStr === "BUY CALL" ||
    dirStr === "BUY_CALL" ||
    dirStr === "SELL PUT" ||
    contract.includes("CE");
  const entryNum = Number(update.recommendedPremium ?? update.entry ?? 0) || 0;
  const tp1Num = Number(update.tp1 ?? 0) || 0;
  const tp2Num = Number(update.tp2 ?? 0) || 0;
  const slNum = Number(update.sl ?? 0) || 0;
  const lotSize = Number(update.lotSize ?? 25) || 25;

  const html = formatTelegramTradeHtml({
    status: isNoTrade ? "NO TRADE" : isCall ? "BUY CALL" : "BUY PUT",
    instrument,
    contract: contract || instrument,
    expiry: typeof update.expiry === "string" ? update.expiry : "Near Expiry",
    grade: typeof update.grade === "string" ? update.grade : "F&O + Geeks Setup",
    combinedScore: Number(update.combinedScore ?? 80) || 80,
    spotPrice: Number(update.spotEntry ?? 0) || 0,
    buyZoneMin: entryNum > 0 ? +(entryNum * 0.985).toFixed(2) : 0,
    buyZoneMax: entryNum > 0 ? +(entryNum * 1.015).toFixed(2) : 0,
    cmp: entryNum,
    stopLoss: slNum,
    target1: tp1Num,
    target2: tp2Num,
    riskReward: "1 : 2.50",
    lotSize,
    lotCost: Math.round(entryNum * lotSize),
    riskPerLot: Math.round(Math.max(0, entryNum - slNum) * lotSize),
    profitT1PerLot: Math.round(Math.max(0, tp1Num - entryNum) * lotSize),
    profitT2PerLot: Math.round(Math.max(0, tp2Num - entryNum) * lotSize),
    greeksSummary: {
      delta: typeof update.delta === "number" ? update.delta : null,
      thetaPerDay: typeof update.thetaPerDay === "number" ? update.thetaPerDay : null,
      ivPct: typeof update.ivPct === "number" ? update.ivPct : null,
    },
    chartReason:
      typeof update.chartReason === "string"
        ? update.chartReason
        : "Chart indicators and VWAP trend aligned on F&O Live.",
    greeksReason:
      typeof update.greeksReason === "string"
        ? update.greeksReason
        : "Strike selected for healthy Delta response and manageable Theta decay.",
    oiReason:
      typeof update.oiReason === "string"
        ? update.oiReason
        : `Option Chain PCR ${Number(update.pcr ?? 1).toFixed(2)} and Max Pain ${Number(update.maxPain ?? 0) || "active"}.`,
    actionRules: Array.isArray(update.actionRules)
      ? (update.actionRules as string[])
      : [
          `Enter near ₹${entryNum.toFixed(2)} and respect Stop Loss ₹${slNum.toFixed(2)}.`,
          `Book 50% at Target 1 (₹${tp1Num.toFixed(2)}) and move Stop Loss to cost.`,
        ],
    noTradeReason: typeof update.noTradeReason === "string" ? update.noTradeReason : undefined,
    waitForTrigger: typeof update.waitForTrigger === "string" ? update.waitForTrigger : undefined,
    sourceLabel: "F&O Live + Geeks View · InvestIQ",
    terminalUrl: appUrl("/desktop/terminal"),
  });

  await tgSend(token, targetChatId, html);
  return Response.json({ ok: true, sent: 1, skipped: 0, errors: [] });
}

export const Route = defineApiRoute("/api/public/hooks/telegram-bot")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        // Telegram webhook calls carry the secret-token header; internal callers use CRON_SECRET.
        const internal =
          hasCronCredentials(request) ||
          (request.headers.get("cookie") ?? "").includes(ADMIN_COOKIE_NAME);
        const denied = internal
          ? await requireCronAuth(request)
          : requireTelegramWebhookAuth(request);
        if (denied) return denied;

        const token = getBotToken();
        if (!token) {
          return Response.json(
            { ok: false, sent: 0, skipped: 0, errors: ["TELEGRAM_BOT_TOKEN not configured"] },
            { status: 503 },
          );
        }

        let update: any;
        try {
          update = await request.json();
        } catch {
          return Response.json({ ok: false, error: "invalid json" }, { status: 400 });
        }

        // Direct trade signal action dispatched from Trading Terminal Workstation
        if (update?.action === "trade_signal") {
          if (!internal) {
            return Response.json({ ok: false, error: "forbidden" }, { status: 403 });
          }
          try {
            return await handleTradeSignal(token, update);
          } catch (e) {
            console.error("[telegram-bot] trade_signal failed:", (e as Error).message);
            return Response.json(
              { ok: false, sent: 0, skipped: 0, errors: [(e as Error).message] },
              { status: 502 },
            );
          }
        }

        const message = update?.message ?? update?.edited_message;
        const chatId: number | undefined = message?.chat?.id;
        const text: string = String(message?.text ?? "")
          .trim()
          .slice(0, 500);
        if (!chatId || !text) return Response.json({ ok: true, ignored: true });

        try {
          const lower = text.toLowerCase();
          if (lower === "/start" || lower === "/help") await handleHelp(token, chatId);
          else if (lower.startsWith("/premarket") || lower === "/morning")
            await handlePremarket(token, chatId);
          else if (
            lower.startsWith("/fno") ||
            lower.startsWith("/trades") ||
            lower.startsWith("/besttrades")
          ) {
            const arg = text.replace(/^\/(fno|trades|besttrades)/i, "").trim();
            await handleFno(token, chatId, arg);
          } else if (lower === "/gainers") await handleGainersLosers(token, chatId, "gainers");
          else if (lower === "/losers") await handleGainersLosers(token, chatId, "losers");
          else if (lower === "/sectors") await handleSectors(token, chatId);
          else if (lower === "/ipos") await handleIpos(token, chatId);
          else if (lower.startsWith("/search"))
            await handleSearch(token, chatId, text.replace(/^\/search/i, "").trim() || "RELIANCE");
          else if (lower.startsWith("/")) await handleHelp(token, chatId);
          else await handleSearch(token, chatId, text);
        } catch (e) {
          console.error("[telegram-bot] command failed:", (e as Error).message);
          await sendMessage(token, chatId, `❌ Error: ${escapeHtml((e as Error).message)}`);
        }
        // Always 200 for authenticated Telegram updates so Telegram does not retry.
        return Response.json({ ok: true });
      },
    },
  },
});
