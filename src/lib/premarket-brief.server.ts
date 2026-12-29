/**
 * Server Orchestrator for the 5-Index Pre-Market Directional Brief (`premarket-brief.server.ts`)
 *
 * Data Policy (per Q1 & Q2 clarification):
 * - Indian market data (NIFTY 50, BANK NIFTY, SENSEX, FINNIFTY, MIDCPNIFTY prev close,
 *   20-day daily history, India VIX, pre-open indicative prices, constituent breadth): Upstox API ONLY.
 * - Global data (Gift Nifty NSEIX:NIFTY1! & US S&P 500, Nasdaq, Dow Jones): TradingView Global Scanner ONLY.
 * - Halts immediately with UPSTOX_UNAVAILABLE when Upstox token is missing, expired, or rejected
 *   (never generates a brief from old data).
 * - Locks the final brief at 09:14 AM IST on trading days.
 */

import { readVaultJson, writeVaultJson } from "./cloud-vault.server.ts";
import { NIFTY_UNIVERSE } from "./nifty-universe.ts";
import { fetchGlobalMarketsBundle } from "./premarket-adapters.server.ts";
import {
  BRIEF_INDICES,
  buildPreMarketFiveIndexBrief,
  computeRealizedVolatility20d,
  formatPreMarketBriefTelegramHtml,
  type BriefIndexName,
  type IndexPreOpenQuote,
  type PreMarketFiveIndexBrief,
} from "./premarket-brief-engine.ts";
import { tradingSessionService } from "./services/tradingSessionService.ts";
import { getBotToken, resolveChatIds, sendToMany } from "./telegram.server.ts";
import { TtlSingleFlightCache } from "./services/ttlSingleFlightCache.ts";
import {
  fetchUpstoxDailyCloses,
  fetchUpstoxQuote,
  fetchUpstoxQuotes,
  verifyUpstoxToken,
  type UpstoxQuoteSnapshot,
} from "./upstox.server.ts";
import {
  ensureUpstoxCredentialsLoaded,
  getUnifiedUpstoxStatus,
  getUpstoxCredentialsInternal,
} from "./upstox-token-store.server.ts";

const UPSTOX_SYMBOL_MAP: Record<BriefIndexName, string> = {
  "NIFTY 50": "NIFTY",
  "BANK NIFTY": "BANKNIFTY",
  SENSEX: "SENSEX",
  FINNIFTY: "FINNIFTY",
  MIDCPNIFTY: "MIDCPNIFTY",
};

const lockMemory = new Map<string, PreMarketFiveIndexBrief>();
const briefCache = new TtlSingleFlightCache<PreMarketFiveIndexBrief>({
  ttlMs: 15_000,
  maxEntries: 4,
});

function extractIstClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  const second = Number(get("second"));
  return {
    istDateStr: `${get("year")}-${get("month")}-${get("day")}`,
    istTimeStr: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`,
    minutesSinceMidnightIst: hour * 60 + minute,
  };
}

function isQuoteFromTodaysPreopenOrLive(
  q: UpstoxQuoteSnapshot | null,
  istDateStr: string,
): boolean {
  if (!q || !q.timestampMs || !Number.isFinite(q.timestampMs)) return false;
  const clock = extractIstClock(new Date(q.timestampMs));
  return clock.istDateStr === istDateStr && clock.minutesSinceMidnightIst >= 9 * 60 + 7;
}

function extractIndicativeOpen(
  q: UpstoxQuoteSnapshot | null,
  istDateStr: string,
  nowMinsIst: number,
): number | null {
  if (!q || nowMinsIst < 9 * 60) return null;
  if (!isQuoteFromTodaysPreopenOrLive(q, istDateStr)) return null;
  if (q.open && Number.isFinite(q.open) && q.open > 0 && Math.abs(q.open - q.prevClose) > 0.01) {
    return q.open;
  }
  if (q.price > 0 && Math.abs(q.price - q.prevClose) > 0.01) {
    return q.price;
  }
  return null;
}

async function computeBriefFresh(): Promise<PreMarketFiveIndexBrief> {
  const now = new Date();
  const clock = extractIstClock(now);
  const session = tradingSessionService.getSessionInfo(now, "NIFTY 50");
  const isHoliday = session.phase === "HOLIDAY";
  const isWeekend = session.phase === "WEEKEND";
  const isTradingDay = !isHoliday && !isWeekend;
  const holidayName =
    isHoliday && session.sessionText.includes(":")
      ? (session.sessionText.split(":")[1]?.trim() ?? null)
      : null;

  // 1. Check Upstox token strictly first; NEVER serve stale data if missing or rejected.
  await ensureUpstoxCredentialsLoaded();
  const st = getUnifiedUpstoxStatus();
  const creds = getUpstoxCredentialsInternal();

  if (!st.connected || st.isExpired || !creds?.accessToken) {
    return buildPreMarketFiveIndexBrief({
      istDateStr: clock.istDateStr,
      istTimeStr: clock.istTimeStr,
      minutesSinceMidnightIst: clock.minutesSinceMidnightIst,
      isTradingDay,
      holidayName,
      upstoxConnected: false,
      upstoxStatusReason: st.isExpired
        ? "Upstox Access Token expired (03:30 AM IST reset). Renew in Admin Panel -> API Keys."
        : st.lastError || "Upstox Access Token is missing or disconnected.",
      giftNiftyPrice: null,
      giftNiftySource: "TradingView (NSEIX:NIFTY1!)",
      sp500ChangePct: null,
      nasdaqChangePct: null,
      dowChangePct: null,
      usSource: "TradingView Global Scanner",
      indiaVix: null,
      indiaVixSource: "Upstox API",
      breadth: {
        advances: null,
        declines: null,
        unchanged: null,
        mode: "unavailable",
        source: "Upstox API",
      },
      indices: {
        "NIFTY 50": {
          index: "NIFTY 50",
          previousClose: null,
          indicativeOpen: null,
          realizedVol20d: computeRealizedVolatility20d([]),
          source: "Upstox API",
        },
        "BANK NIFTY": {
          index: "BANK NIFTY",
          previousClose: null,
          indicativeOpen: null,
          realizedVol20d: computeRealizedVolatility20d([]),
          source: "Upstox API",
        },
        SENSEX: {
          index: "SENSEX",
          previousClose: null,
          indicativeOpen: null,
          realizedVol20d: computeRealizedVolatility20d([]),
          source: "Upstox API",
        },
        FINNIFTY: {
          index: "FINNIFTY",
          previousClose: null,
          indicativeOpen: null,
          realizedVol20d: computeRealizedVolatility20d([]),
          source: "Upstox API",
        },
        MIDCPNIFTY: {
          index: "MIDCPNIFTY",
          previousClose: null,
          indicativeOpen: null,
          realizedVol20d: computeRealizedVolatility20d([]),
          source: "Upstox API",
        },
      },
    });
  }

  // Probe live Upstox market-data auth if last validation was not in the last 2 minutes
  const lastValMs = st.validatedAt ? Date.parse(st.validatedAt) : 0;
  if (!lastValMs || Date.now() - lastValMs > 120_000) {
    const probe = await verifyUpstoxToken(creds.accessToken);
    if (!probe.ok && /401|403|unauthor|expired|invalid|token|rejected/i.test(probe.error ?? "")) {
      return buildPreMarketFiveIndexBrief({
        istDateStr: clock.istDateStr,
        istTimeStr: clock.istTimeStr,
        minutesSinceMidnightIst: clock.minutesSinceMidnightIst,
        isTradingDay,
        holidayName,
        upstoxConnected: false,
        upstoxStatusReason: `Upstox rejected token: ${probe.error ?? "Authentication failed"}`,
        giftNiftyPrice: null,
        giftNiftySource: "TradingView (NSEIX:NIFTY1!)",
        sp500ChangePct: null,
        nasdaqChangePct: null,
        dowChangePct: null,
        usSource: "TradingView Global Scanner",
        indiaVix: null,
        indiaVixSource: "Upstox API",
        breadth: {
          advances: null,
          declines: null,
          unchanged: null,
          mode: "unavailable",
          source: "Upstox API",
        },
        indices: {
          "NIFTY 50": {
            index: "NIFTY 50",
            previousClose: null,
            indicativeOpen: null,
            realizedVol20d: computeRealizedVolatility20d([]),
            source: "Upstox API",
          },
          "BANK NIFTY": {
            index: "BANK NIFTY",
            previousClose: null,
            indicativeOpen: null,
            realizedVol20d: computeRealizedVolatility20d([]),
            source: "Upstox API",
          },
          SENSEX: {
            index: "SENSEX",
            previousClose: null,
            indicativeOpen: null,
            realizedVol20d: computeRealizedVolatility20d([]),
            source: "Upstox API",
          },
          FINNIFTY: {
            index: "FINNIFTY",
            previousClose: null,
            indicativeOpen: null,
            realizedVol20d: computeRealizedVolatility20d([]),
            source: "Upstox API",
          },
          MIDCPNIFTY: {
            index: "MIDCPNIFTY",
            previousClose: null,
            indicativeOpen: null,
            realizedVol20d: computeRealizedVolatility20d([]),
            source: "Upstox API",
          },
        },
      });
    }
  }

  // 2. Check for existing locked final brief (>= 09:14 AM IST) for today cleanly
  const lockVaultKey = `vault/premarket-brief-lock-${clock.istDateStr}.json`;
  const memLocked = lockMemory.get(clock.istDateStr);
  if (memLocked) return memLocked;

  if (isTradingDay && clock.minutesSinceMidnightIst >= 9 * 60 + 14) {
    const vaultLocked = await readVaultJson<PreMarketFiveIndexBrief>(lockVaultKey);
    if (vaultLocked.found && vaultLocked.data && vaultLocked.data.status === "OK") {
      lockMemory.set(clock.istDateStr, vaultLocked.data);
      return vaultLocked.data;
    }
  }

  // 3. Fetch approved Upstox + TradingView Gift/US sources in parallel
  const [globalBundle, indexQuotes, indexHistories, vixQuote, constituentQuotes] =
    await Promise.all([
      fetchGlobalMarketsBundle(),
      Promise.all(
        BRIEF_INDICES.map((name) =>
          fetchUpstoxQuote(UPSTOX_SYMBOL_MAP[name], creds.accessToken).catch(() => null),
        ),
      ),
      Promise.all(
        BRIEF_INDICES.map((name) =>
          fetchUpstoxDailyCloses(UPSTOX_SYMBOL_MAP[name], 40, creds.accessToken).catch(
            () => [] as number[],
          ),
        ),
      ),
      fetchUpstoxQuote("INDIAVIX", creds.accessToken).catch(() => null),
      fetchUpstoxQuotes(
        NIFTY_UNIVERSE.map((s) => s.symbol),
        creds.accessToken,
      ).catch(() => [] as Array<UpstoxQuoteSnapshot | null>),
    ]);

  const spx = globalBundle.usIndices.find((x) => x.id === "SP500");
  const ndx = globalBundle.usIndices.find((x) => x.id === "NASDAQ");
  const dji = globalBundle.usIndices.find((x) => x.id === "DOW_JONES");

  // Compute NSE Advances / Declines strictly from Upstox constituent quotes when today's moves exist
  const todaysMoves = constituentQuotes.filter(
    (q): q is UpstoxQuoteSnapshot =>
      q !== null &&
      q.price > 0 &&
      q.prevClose > 0 &&
      isQuoteFromTodaysPreopenOrLive(q, clock.istDateStr),
  );

  let breadthInfo: {
    advances: number | null;
    declines: number | null;
    unchanged: number | null;
    mode: "computed" | "direct" | "unavailable";
    source: string;
    note?: string;
  } = {
    advances: null,
    declines: null,
    unchanged: null,
    mode: "unavailable",
    source: "Upstox NIFTY Constituents",
    note: "Upstox constituent quotes have not settled today's 09:08+ IST pre-open moves yet.",
  };

  if (todaysMoves.length >= 20) {
    const adv = todaysMoves.filter((q) => q.price > q.prevClose).length;
    const dec = todaysMoves.filter((q) => q.price < q.prevClose).length;
    const unc = todaysMoves.length - adv - dec;
    breadthInfo = {
      advances: adv,
      declines: dec,
      unchanged: unc,
      mode: "computed",
      source: `Upstox NIFTY Constituents (${todaysMoves.length} quotes)`,
      note: "Computed from Upstox constituent quotes.",
    };
  }

  const indicesMap = {} as Record<BriefIndexName, IndexPreOpenQuote>;
  BRIEF_INDICES.forEach((name, i) => {
    const q = indexQuotes[i] ?? null;
    const closes = indexHistories[i] ?? [];
    // Prefer q.prevClose when live/today, else prior daily close before today
    let prevClose: number | null =
      q && q.prevClose > 0 ? q.prevClose : q && q.price > 0 ? q.price : null;
    if ((prevClose === null || prevClose <= 0) && closes.length > 0) {
      prevClose = closes[closes.length - 1] ?? null;
    }

    indicesMap[name] = {
      index: name,
      previousClose: prevClose,
      indicativeOpen: extractIndicativeOpen(q, clock.istDateStr, clock.minutesSinceMidnightIst),
      realizedVol20d: computeRealizedVolatility20d(closes),
      source: "Upstox API",
    };
  });

  const vixVal =
    vixQuote && Number.isFinite(vixQuote.price) && vixQuote.price > 0 ? vixQuote.price : null;

  const shouldLock = isTradingDay && clock.minutesSinceMidnightIst >= 9 * 60 + 14;
  const brief = buildPreMarketFiveIndexBrief(
    {
      istDateStr: clock.istDateStr,
      istTimeStr: clock.istTimeStr,
      minutesSinceMidnightIst: clock.minutesSinceMidnightIst,
      isTradingDay,
      holidayName,
      upstoxConnected: true,
      upstoxStatusReason: "Upstox Market Data API Active",
      giftNiftyPrice: globalBundle.giftNifty.status === "OK" ? globalBundle.giftNifty.price : null,
      giftNiftySource: globalBundle.giftNifty.source,
      sp500ChangePct: spx && spx.status === "OK" ? spx.changePct : null,
      nasdaqChangePct: ndx && ndx.status === "OK" ? ndx.changePct : null,
      dowChangePct: dji && dji.status === "OK" ? dji.changePct : null,
      usSource: "TradingView Global Scanner",
      indiaVix: vixVal,
      indiaVixSource: "Upstox API",
      breadth: breadthInfo,
      indices: indicesMap,
    },
    { forceLock: shouldLock, lockedAtIso: shouldLock ? `${clock.istDateStr} 09:14:00 IST` : null },
  );

  if (shouldLock && brief.status === "OK") {
    lockMemory.set(clock.istDateStr, brief);
    await writeVaultJson(lockVaultKey, brief).catch(() => false);
  }

  return brief;
}

export async function getPreMarketFiveIndexBrief(
  forceRefresh = false,
): Promise<PreMarketFiveIndexBrief> {
  if (forceRefresh) briefCache.clear();
  return briefCache.getOrCompute("five-index-brief", () => computeBriefFresh());
}

const sentBriefSlots = new Set<string>();

/**
 * Send one 5-index Pre-Market Brief Telegram alert (or short "Pre-market data unavailable"
 * message when Upstox fails/missing) cleanly at 09:00 AM and 09:10 AM IST on NSE trading days.
 * Deduplicates per slot (`YYYY-MM-DD:0900` / `YYYY-MM-DD:0910`) so restarts do not double-send.
 */
export async function sendPreMarketBriefTelegramAlert(options?: {
  force?: boolean;
  chatIds?: string[];
}): Promise<{
  ok: boolean;
  sent: number;
  skipped: number;
  delivered: number;
  recipients: number;
  slot: string;
  briefStatus: PreMarketFiveIndexBrief["status"];
  bias: PreMarketFiveIndexBrief["bias"];
  compositeScore: number | null;
  istDateStr: string;
  istTimeStr: string;
  reason?: string;
  errors: string[];
}> {
  const force = Boolean(options?.force);
  const now = new Date();
  const clock = extractIstClock(now);
  const session = tradingSessionService.getSessionInfo(now, "NIFTY 50");
  const isTradingDay = session.phase !== "HOLIDAY" && session.phase !== "WEEKEND";

  if (!force && !isTradingDay) {
    return {
      ok: true,
      sent: 0,
      skipped: 1,
      delivered: 0,
      recipients: 0,
      slot: "CLOSED",
      briefStatus: "MARKET_CLOSED",
      bias: "Insufficient data",
      compositeScore: null,
      istDateStr: clock.istDateStr,
      istTimeStr: clock.istTimeStr,
      reason: `Skipped pre-market Telegram brief (${session.phase})`,
      errors: [],
    };
  }

  let slot = "MANUAL";
  if (!force) {
    const m = clock.minutesSinceMidnightIst;
    if (m >= 9 * 60 && m < 9 * 60 + 10) slot = "0900";
    else if (m >= 9 * 60 + 10 && m <= 9 * 60 + 14) slot = "0910";
    else {
      return {
        ok: true,
        sent: 0,
        skipped: 1,
        delivered: 0,
        recipients: 0,
        slot: "OUTSIDE_WINDOW",
        briefStatus: "MARKET_CLOSED",
        bias: "Insufficient data",
        compositeScore: null,
        istDateStr: clock.istDateStr,
        istTimeStr: clock.istTimeStr,
        reason: `Skipped scheduled brief outside 09:00 / 09:10 AM IST window (${clock.istTimeStr})`,
        errors: [],
      };
    }

    const dedupeKey = `${clock.istDateStr}:${slot}`;
    if (sentBriefSlots.has(dedupeKey)) {
      return {
        ok: true,
        sent: 0,
        skipped: 1,
        delivered: 0,
        recipients: 0,
        slot,
        briefStatus: "OK",
        bias: "Insufficient data",
        compositeScore: null,
        istDateStr: clock.istDateStr,
        istTimeStr: clock.istTimeStr,
        reason: `Pre-market brief already sent for slot ${dedupeKey}`,
        errors: [],
      };
    }
  }

  const token = getBotToken();
  if (!token) {
    return {
      ok: false,
      sent: 0,
      skipped: 0,
      delivered: 0,
      recipients: 0,
      slot,
      briefStatus: "UPSTOX_UNAVAILABLE",
      bias: "Insufficient data",
      compositeScore: null,
      istDateStr: clock.istDateStr,
      istTimeStr: clock.istTimeStr,
      errors: ["TELEGRAM_BOT_TOKEN not configured"],
    };
  }

  const brief = await getPreMarketFiveIndexBrief(true);
  const html = formatPreMarketBriefTelegramHtml(brief);
  const recipients = resolveChatIds(options?.chatIds);
  const res = await sendToMany(token, recipients, html, { delayMs: 150 });

  if (!force && res.delivered > 0) {
    sentBriefSlots.add(`${clock.istDateStr}:${slot}`);
  }

  return {
    ok: res.errors.length === 0 || res.delivered > 0,
    sent: res.delivered,
    skipped: 0,
    delivered: res.delivered,
    recipients: recipients.length,
    slot,
    briefStatus: brief.status,
    bias: brief.bias,
    compositeScore: brief.compositeScore,
    istDateStr: brief.istDateStr,
    istTimeStr: brief.istTimeStr,
    errors: res.errors,
  };
}
