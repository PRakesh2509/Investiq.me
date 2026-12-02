import { defineApiRoute } from "../../../../lib/api-route.ts";
import { hookFailure, hookResponse, readJsonBody, requireCronAuth } from "@/lib/cron-auth.server";
import { claimOnce, releaseClaim } from "@/lib/hook-dedupe.server";
import { escapeHtml, getBotToken, resolveChatIds, sendToMany } from "@/lib/telegram.server";
import {
  analyzeGlobalTradingViewTrade,
  fetchAllGlobalTradingViewQuotes,
  getUsMarketSessionInfo,
  type GlobalBestTradeAnalysis,
} from "@/lib/tradingview-global.server";

const INDEX_ORDER = ["S&P 500", "NASDAQ 100", "DOW JONES"] as const;

const GRADE_RANK: Record<GlobalBestTradeAnalysis["grade"], number> = {
  "A+ CONFLUENCE": 3,
  "A CONFLUENCE": 2,
  "WATCH / WAIT": 1,
};

function rankGlobalAnalyses(list: GlobalBestTradeAnalysis[]): GlobalBestTradeAnalysis[] {
  return [...list].sort((a, b) => {
    const aActive = a.direction !== "NO TRADE" ? 1 : 0;
    const bActive = b.direction !== "NO TRADE" ? 1 : 0;
    if (bActive !== aActive) return bActive - aActive;
    const gradeDiff = GRADE_RANK[b.grade] - GRADE_RANK[a.grade];
    if (gradeDiff !== 0) return gradeDiff;
    if (b.confidenceScore !== a.confidenceScore) return b.confidenceScore - a.confidenceScore;
    return b.confluences.passedCount - a.confluences.passedCount;
  });
}

function fmtSignedPct(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

export const Route = defineApiRoute("/api/public/hooks/us-market-alert")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await requireCronAuth(request);
        if (denied) return denied;

        const body = await readJsonBody<{ force?: boolean; chatIds?: string[] }>(request);
        const force = !!body?.force;

        try {
          const session = getUsMarketSessionInfo();
          if (!force && !session.isRegularOpen) {
            return hookResponse({
              sent: 0,
              skipped: 1,
              errors: [],
              reason: `US market closed (${session.phase}, ${session.etTimeString})`,
            });
          }

          const token = getBotToken();
          if (!token) return hookFailure("TELEGRAM_BOT_TOKEN not configured", 503);
          const chatIds = resolveChatIds(body?.chatIds);

          const quotesMap = await fetchAllGlobalTradingViewQuotes(true);
          const analyses: GlobalBestTradeAnalysis[] = [];
          for (const name of INDEX_ORDER) {
            const q = quotesMap[name];
            if (q) analyses.push(analyzeGlobalTradingViewTrade(q, session));
          }

          if (analyses.length === 0) {
            return hookFailure("TradingView global scanner returned no US index quotes", 502);
          }

          const ranked = rankGlobalAnalyses(analyses);
          const activeSetups = ranked.filter((a) => a.direction !== "NO TRADE");

          if (!force && !session.isOpeningWindow && activeSetups.length === 0) {
            return hookResponse({
              sent: 0,
              skipped: 1,
              errors: [],
              reason: "No directional US TradingView trade setup outside opening window",
            });
          }

          const best = ranked[0];
          const atmStrike =
            Math.round(
              best.spotEntry / (best.quote.tag === "SPX" ? 10 : best.quote.tag === "NDX" ? 25 : 50),
            ) * (best.quote.tag === "SPX" ? 10 : best.quote.tag === "NDX" ? 25 : 50);
          const tradeKey = session.isOpeningWindow
            ? `US_OPEN|${session.etDateString}|${best.quote.tag}|${best.direction}`
            : `US_TV|${best.quote.tag}|${best.direction}|${atmStrike}|${best.grade === "A+ CONFLUENCE" ? "A+" : "A"}`;
          const dedupePayload = { trade_key: tradeKey, sent_date: session.etDateString };
          const dedupeMemKey = `${tradeKey}|${session.etDateString}`;

          let dedupeUnavailable = false;
          if (!force) {
            const claim = await claimOnce("ai_trade_sent", dedupePayload, dedupeMemKey);
            if (claim === "duplicate") {
              return hookResponse({
                sent: 0,
                skipped: 1,
                errors: [],
                reason: "US market alert already sent for this session window/setup",
              });
            }
            if (claim === "unavailable") dedupeUnavailable = true;
          }

          const blocks = ranked.map((a, idx) => {
            const q = a.quote;
            const futPart =
              q.futuresPrice !== null
                ? `Fut <code>$${q.futuresPrice.toFixed(2)}</code> (${fmtSignedPct(q.futuresChangePct)})`
                : `Fut —`;
            const header =
              `<b>#${idx + 1} ${escapeHtml(q.name)} (${escapeHtml(q.tag)})</b> — ` +
              `<code>$${q.price.toFixed(2)}</code> (${fmtSignedPct(q.changePct)})\n` +
              `   ${futPart} · TV Rating: <b>${escapeHtml(a.tvRatingLabel)}</b> · RSI(5m): <code>${q.intraday5m.rsi ?? "—"}</code>`;

            if (a.direction === "NO TRADE") {
              return `${header}\n   🟡 <b>NO TRADE / WAIT</b> · ${escapeHtml(a.keyLevelsNote)}`;
            }

            const dirEmoji = a.direction === "BUY CALL" ? "🟢" : "🔴";
            return (
              `${header}\n` +
              `   ${dirEmoji} <b>${escapeHtml(a.actionText)}</b> · <b>${escapeHtml(a.grade)}</b> (${a.confidenceScore}%)\n` +
              `   Contract: <code>${escapeHtml(a.contractName)}</code>\n` +
              `   Spot Entry: <code>$${a.spotEntry}</code> · SL: <code>$${a.stopLoss}</code>\n` +
              `   Targets: <code>$${a.tp1}</code> / <code>$${a.tp2}</code> / <code>$${a.tp3}</code>\n` +
              `   Ref Opt: <code>$${a.optionRefPremium}</code> (SL <code>$${a.optionSl}</code> · TP1 <code>$${a.optionTp1}</code>)`
            );
          });

          const titleEmoji = session.isOpeningWindow ? "🔔" : "🇺🇸";
          const titleLabel = session.isOpeningWindow
            ? "InvestIQ US Market Open — Best Trades"
            : "InvestIQ US Market — TradingView Live Setups";

          const message =
            `${titleEmoji} <b>${titleLabel}</b>\n` +
            `<i>${escapeHtml(session.sessionText)} · ${escapeHtml(session.istTimeString)}</i>\n\n` +
            blocks.join("\n\n") +
            `\n\n<i>Source: TradingView Live Scanner &amp; CME/CBOT Futures · Educational research only, not financial advice.</i>`;

          const delivery = await sendToMany(token, chatIds, message, { delayMs: 150 });
          if (delivery.delivered === 0 && !force) {
            await releaseClaim("ai_trade_sent", dedupePayload, dedupeMemKey);
          }

          return hookResponse({
            sent: delivery.delivered,
            skipped: 0,
            errors: delivery.errors,
            delivered: delivery.delivered,
            recipients: chatIds.length,
            dedupe: dedupeUnavailable ? "unavailable" : "ok",
            session: session.phase,
            topPick: best.quote.tag,
            setups: ranked.map((a) => ({
              instrument: a.quote.instrument,
              tag: a.quote.tag,
              price: a.quote.price,
              direction: a.direction,
              grade: a.grade,
              confidence: a.confidenceScore,
              tvRating: a.tvRatingLabel,
            })),
          });
        } catch (e) {
          const err = e as Error;
          console.error("[us-market-alert]", err.message);
          return hookFailure(err.message);
        }
      },
    },
  },
});
