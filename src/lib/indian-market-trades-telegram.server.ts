import { appUrl } from "./app-url.ts";
import { generateSignal, type OHLC, type Signal } from "./fno-engine.ts";
import { claimOnce, releaseClaim } from "./hook-dedupe.server.ts";
import {
  evaluateIndianMarketSituation,
  resolveIndianMarketPhase,
  type IndexTradeEvaluation,
  type IndianMarketSituationPlan,
} from "./indian-market-trades.ts";
import { getInstrumentBars } from "./market-data-provider.server.ts";
import {
  ensureMarketDataProviderLoaded,
  getMarketDataProviderStatus,
} from "./market-data-store.server.ts";
import { getWorkerGeekView } from "./quant-worker.server.ts";
import { tradingSessionService } from "./services/tradingSessionService.ts";
import {
  escapeHtml,
  getBotToken,
  resolveChatIds,
  sendTelegramUpstoxTokenWarning,
  sendToMany,
} from "./telegram.server.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
} from "./upstox-token-store.server.ts";
import { fetchUpstoxQuote, fetchUpstoxQuotes } from "./upstox.server.ts";

const SCAN_INDICES = ["NIFTY", "BANKNIFTY", "SENSEX", "FINNIFTY", "MIDCPNIFTY"] as const;

const STOCK_UNIVERSE_SCAN: ReadonlyArray<{ symbol: string; name: string }> = [
  { symbol: "RELIANCE", name: "Reliance Industries" },
  { symbol: "HDFCBANK", name: "HDFC Bank" },
  { symbol: "ICICIBANK", name: "ICICI Bank" },
  { symbol: "SBIN", name: "SBI" },
  { symbol: "INFY", name: "Infosys" },
  { symbol: "TCS", name: "TCS" },
  { symbol: "AXISBANK", name: "Axis Bank" },
  { symbol: "BHARTIARTL", name: "Bharti Airtel" },
  { symbol: "BAJFINANCE", name: "Bajaj Finance" },
  { symbol: "LT", name: "Larsen & Toubro" },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface DispatchIndianTradesOptions {
  symbol?: string;
  force?: boolean;
  chatIds?: string[];
  maxMessages?: number;
}

export interface DispatchIndianTradesResult {
  ok: boolean;
  sent: number;
  skipped: number;
  delivered: number;
  errors: string[];
  recipients: number;
  dedupe: "ok" | "unavailable";
  reason?: string;
  authStatus?: string;
  plan?: IndianMarketSituationPlan;
}

async function scanStockSetups(): Promise<Signal[]> {
  const out: Signal[] = [];
  const CHUNK = 5;
  for (let i = 0; i < STOCK_UNIVERSE_SCAN.length; i += CHUNK) {
    const batch = STOCK_UNIVERSE_SCAN.slice(i, i + CHUNK);
    const barResults = await Promise.allSettled(
      batch.map((item) =>
        getInstrumentBars({ symbol: item.symbol, range: "3mo", minutes: 1440, isGlobal: false }),
      ),
    );
    batch.forEach((item, idx) => {
      const r = barResults[idx];
      if (!r || r.status !== "fulfilled" || !r.value) return;
      const barRes = r.value;
      if (barRes.freshnessStatus === "STALE" || barRes.bars.length < 22) return;
      const bars: OHLC[] = barRes.bars.map((c) => ({
        t: c.time * 1000,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      }));
      const prev = bars[bars.length - 2]!;
      const cur = bars[bars.length - 1]!;
      const avgVolume =
        bars.slice(-20).reduce((s, b) => s + b.volume, 0) / Math.max(1, Math.min(20, bars.length));
      const sma = (n: number) =>
        bars.slice(-n).reduce((s, b) => s + b.close, 0) / Math.max(1, Math.min(n, bars.length));
      const sma20 = sma(20);
      const sma50 = sma(Math.min(50, bars.length));
      const htfTrend: "up" | "down" | "flat" =
        cur.close > sma20 && sma20 > sma50
          ? "up"
          : cur.close < sma20 && sma20 < sma50
            ? "down"
            : "flat";
      const sig = generateSignal({
        symbol: item.symbol,
        name: item.name,
        prev,
        ltp: cur.close,
        volume: cur.volume,
        avgVolume,
        htfTrend,
      });
      if (sig) out.push(sig);
    });
  }
  return out;
}

/**
 * Evaluates live NSE/BSE Indian market situation (Indices + Greeks + India VIX + Top F&O Stocks)
 * using real Upstox feeds and delivers crystal-clear trade alerts (or NO TRADE protection updates)
 * to Telegram. Never fabricates simulated data when Upstox is disconnected.
 */
export async function dispatchIndianMarketTradesToTelegram(
  opts: DispatchIndianTradesOptions = {},
): Promise<DispatchIndianTradesResult> {
  const token = getBotToken();
  if (!token) {
    return {
      ok: false,
      sent: 0,
      skipped: 0,
      delivered: 0,
      errors: ["TELEGRAM_BOT_TOKEN not configured"],
      recipients: 0,
      dedupe: "ok",
      reason: "TELEGRAM_BOT_TOKEN not configured",
    };
  }

  const chatIds = resolveChatIds(opts.chatIds);
  if (chatIds.length === 0) {
    return {
      ok: false,
      sent: 0,
      skipped: 0,
      delivered: 0,
      errors: ["No Telegram recipients configured"],
      recipients: 0,
      dedupe: "ok",
      reason: "No Telegram recipients configured",
    };
  }

  const now = new Date();
  const session = tradingSessionService.getSessionInfo(now, "NIFTY 50");
  const isHoliday = session.phase === "HOLIDAY";
  const phaseInfo = resolveIndianMarketPhase(now, isHoliday);
  const force = Boolean(opts.force);

  if (!force && (phaseInfo.phase === "CLOSED" || phaseInfo.phase === "PRE_MARKET")) {
    return {
      ok: true,
      sent: 0,
      skipped: 1,
      delivered: 0,
      errors: [],
      recipients: chatIds.length,
      dedupe: "ok",
      reason:
        phaseInfo.phase === "PRE_MARKET"
          ? "Pre-market window (handled by premarket brief)"
          : "Indian market closed",
    };
  }

  await Promise.all([ensureUpstoxCredentialsLoaded(true), ensureMarketDataProviderLoaded()]);
  const upstoxStatus = getUnifiedUpstoxStatus();
  const mdStatus = getMarketDataProviderStatus();

  if (!mdStatus.connected && (!upstoxStatus.connected || upstoxStatus.isExpired)) {
    const authCode =
      upstoxStatus.authStatus === "OAUTH_REQUIRED"
        ? "UPSTOX_OAUTH_REQUIRED"
        : upstoxStatus.isExpired
          ? "UPSTOX_TOKEN_EXPIRED"
          : "UPSTOX_DISCONNECTED";
    const errReason =
      upstoxStatus.lastError ||
      mdStatus.lastError ||
      "Upstox Market Data API is disconnected. Paste/connect your Upstox token in Admin Panel -> API Keys.";

    if (!force) {
      await sendTelegramUpstoxTokenWarning(errReason);
    } else {
      await sendToMany(
        token,
        chatIds,
        [
          "🚨 <b>Indian Market Trades Unavailable (Upstox Disconnected)</b>",
          "",
          `<i>${escapeHtml(errReason)}</i>`,
          "",
          "Connect your Upstox token in Admin Panel → API Keys so live Indian F&amp;O &amp; Stock setups can run cleanly (zero fake data is ever sent).",
        ].join("\n"),
        { delayMs: 150 },
      ).catch(() => {});
    }

    return {
      ok: false,
      sent: 0,
      skipped: 1,
      delivered: 0,
      errors: [errReason],
      recipients: chatIds.length,
      dedupe: "ok",
      authStatus: authCode,
      reason: errReason,
    };
  }

  const targetIndices = opts.symbol ? [opts.symbol.toUpperCase()] : [...SCAN_INDICES];

  const [vixQuote, spotQuotes, stockSetups] = await Promise.all([
    fetchUpstoxQuote("INDIAVIX").catch(() => null),
    fetchUpstoxQuotes(targetIndices).catch(() => []),
    opts.symbol ? Promise.resolve([] as Signal[]) : scanStockSetups().catch(() => [] as Signal[]),
  ]);

  const spotQuoteMap = new Map<string, { price: number; changePct: number }>();
  targetIndices.forEach((sym, i) => {
    const q = spotQuotes[i];
    if (q && q.price > 0) {
      spotQuoteMap.set(sym, { price: q.price, changePct: q.changePct });
    }
  });

  // Evaluate indices cleanly in bounded batches of 3 to respect Upstox rate limits
  const evaluations: IndexTradeEvaluation[] = [];
  for (let i = 0; i < targetIndices.length; i += 3) {
    const chunk = targetIndices.slice(i, i + 3);
    const settled = await Promise.allSettled(
      chunk.map((sym) => getWorkerGeekView({ underlying: sym, strikeWindow: 10 })),
    );
    settled.forEach((res, idx) => {
      const sym = chunk[idx]!;
      if (res.status !== "fulfilled") return;
      const gv = res.value;
      if (!gv.available || !gv.best_combined_trade) return;
      const best = gv.best_combined_trade;
      const qSpot = spotQuoteMap.get(sym);
      evaluations.push({
        symbol: gv.underlying,
        spot: gv.spot_price ?? qSpot?.price ?? 0,
        changePct: qSpot?.changePct ?? null,
        status: best.status,
        combinedScore: best.combinedScore,
        grade: best.grade,
        contract: best.contract,
        expiry: best.expiry,
        strike: best.selectedStrike,
        optionType: best.optionType,
        cmp: best.cmp,
        stopLoss: best.stopLoss,
        target1: best.target1,
        target2: best.target2,
        pcr: best.pcr,
        regime: gv.geek_score?.market_regime ?? null,
        noTradeReason: best.noTradeReason ?? null,
        waitForTrigger: best.waitForTrigger ?? null,
        telegramHtmlMessage: best.telegramHtmlMessage ?? null,
      });
    });
  }

  if (evaluations.length === 0 && stockSetups.length === 0) {
    return {
      ok: false,
      sent: 0,
      skipped: 1,
      delivered: 0,
      errors: ["No live Upstox index chain or stock data available right now."],
      recipients: chatIds.length,
      dedupe: "ok",
      reason: "Live Upstox option chain & market feeds returned empty for all Indian symbols.",
    };
  }

  const plan = evaluateIndianMarketSituation({
    istDateStr: phaseInfo.istDateStr,
    istTimeStr: phaseInfo.istTimeStr,
    istMinutesSinceMidnight: phaseInfo.minsIst,
    isTradingDay: phaseInfo.isTradingDay,
    phase: phaseInfo.phase,
    indiaVix: vixQuote && vixQuote.price > 0 ? vixQuote.price : null,
    indiaVixChangePct: vixQuote?.changePct ?? null,
    indices: evaluations,
    stockSetups,
    force,
    terminalUrl: appUrl("/desktop/terminal"),
  });

  const maxMsgs = Math.max(1, opts.maxMessages ?? 4);
  const candidateCards = plan.cards.slice(0, maxMsgs);

  let sent = 0;
  let skipped = 0;
  let deliveredTotal = 0;
  let dedupeUnavailable = false;
  let headerSent = false;
  const errors: string[] = [];

  for (const card of candidateCards) {
    let claimed = false;
    if (!force) {
      const claim = await claimOnce(
        "ai_trade_sent",
        { trade_key: card.tradeKey, sent_date: plan.istDateStr },
        card.tradeKey,
      );
      if (claim === "duplicate") {
        skipped++;
        continue;
      }
      if (claim === "unavailable") dedupeUnavailable = true;
      else claimed = true;
    }

    // Send executive Indian Market Situation Header right before first actionable card
    if (!headerSent && card.kind !== "MARKET_SITUATION") {
      headerSent = true;
      const hdrRes = await sendToMany(token, chatIds, plan.headerHtml, { delayMs: 200 });
      deliveredTotal += hdrRes.delivered;
      errors.push(...hdrRes.errors);
      await sleep(250);
    }

    const res = await sendToMany(token, chatIds, card.html, {
      delayMs: 250,
      replyMarkup: {
        inline_keyboard: [[{ text: "📊 Open InvestIQ F&O", url: appUrl("/desktop/option-chain") }]],
      },
    });
    deliveredTotal += res.delivered;
    errors.push(...res.errors);

    if (res.delivered > 0) {
      sent++;
    } else if (claimed) {
      await releaseClaim(
        "ai_trade_sent",
        { trade_key: card.tradeKey, sent_date: plan.istDateStr },
        card.tradeKey,
      );
    }
    await sleep(300);
  }

  return {
    ok: sent > 0 || skipped > 0,
    sent,
    skipped,
    delivered: deliveredTotal,
    errors,
    recipients: chatIds.length,
    dedupe: dedupeUnavailable ? "unavailable" : "ok",
    reason: plan.situationSummary,
    plan,
  };
}
