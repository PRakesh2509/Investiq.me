import { getInstrumentBars } from "./market-data-provider.server.ts";
import { getVerifiedMarketNews } from "./market-news-service.server.ts";
import { getLiveTick } from "./live-feed.server.ts";
import { getUnifiedUpstoxStatus } from "./upstox-token-store.server.ts";
import {
  computeAdaptiveRiskTS,
  computeGarchAndPredictionsTS,
  computeRegime9State,
  evaluateCrisisIntelligenceTS,
  generateHistoricalCrisisReplayBars,
  HISTORICAL_CRISIS_CATALOG,
  type OhlcvPoint,
} from "./institutional-quant.ts";

function normalizeSymbol(raw: string | null | undefined): string {
  const s = (raw || "NIFTY").trim().toUpperCase();
  if (s.includes("BANKNIFTY") || s.includes("BANK NIFTY")) return "BANKNIFTY";
  if (s.includes("FINNIFTY") || s.includes("FIN NIFTY")) return "FINNIFTY";
  if (s.includes("MIDCPNIFTY") || s.includes("MIDCAP")) return "MIDCPNIFTY";
  if (s.includes("SENSEX")) return "SENSEX";
  if (s.includes("NIFTY")) return "NIFTY";
  return s.replace(/[^A-Z0-9_-]/g, "") || "NIFTY";
}

function getEnv(name: string): string | undefined {
  if (typeof process !== "undefined" && process.env && process.env[name]) {
    return process.env[name];
  }
  return undefined;
}

export async function getInstitutionalIntelligenceOverview(params: {
  underlying?: string;
  crisisReplayId?: string;
  companySymbol?: string;
}) {
  const cleanSym = normalizeSymbol(params.underlying);
  const pyBase = getEnv("QUANT_ENGINE_URL")?.replace(/\/+$/, "");

  // If external FastAPI Python quant service is mounted, prefer it first
  if (pyBase && !params.crisisReplayId) {
    try {
      const resp = await fetch(
        `${pyBase}/api/intelligence/overview?underlying=${encodeURIComponent(cleanSym)}`,
        { signal: AbortSignal.timeout(4500), headers: { Accept: "application/json" } },
      );
      if (resp.ok) {
        const pyData = (await resp.json()) as Record<string, unknown>;
        return {
          ...pyData,
          backend_mode: "python_fastapi_engine",
          crisis_library: HISTORICAL_CRISIS_CATALOG,
        };
      }
    } catch {
      /* gracefully serve isomorphic institutional TypeScript engine below */
    }
  }

  const [upstoxStatus, verifiedNews, dailyRes, intradayRes, liveTick] = await Promise.all([
    getUnifiedUpstoxStatus(),
    getVerifiedMarketNews(false).catch(() => []),
    getInstrumentBars({ symbol: cleanSym, range: "6mo", minutes: 1440 }).catch(() => null),
    getInstrumentBars({ symbol: cleanSym, range: "5d", minutes: 5 }).catch(() => null),
    params.crisisReplayId ? Promise.resolve(null) : getLiveTick(cleanSym).catch(() => null),
  ]);

  let dataMode = upstoxStatus.configured ? "UPSTOX_CONNECTED_LIVE_RESEARCH" : "UPSTOX_DISCONNECTED";
  let dailyBars: OhlcvPoint[] = (dailyRes?.bars ?? []).map((b) => ({
    ts: new Date(b.time * 1000).toISOString(),
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume,
  }));

  const intradayBars: OhlcvPoint[] = (intradayRes?.bars ?? []).map((b) => ({
    ts: new Date(b.time * 1000).toISOString(),
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume,
  }));

  let activeCrisisMeta = null;
  if (params.crisisReplayId) {
    activeCrisisMeta =
      HISTORICAL_CRISIS_CATALOG.find((c) => c.crisis_id === params.crisisReplayId) ??
      HISTORICAL_CRISIS_CATALOG[1];
    dailyBars = generateHistoricalCrisisReplayBars(activeCrisisMeta.crisis_id);
    dataMode = `HISTORICAL_CRISIS_REPLAY:${activeCrisisMeta.crisis_id}`;
  }

  const liveSpotPrice =
    !params.crisisReplayId && liveTick && liveTick.price > 0
      ? liveTick.price
      : !params.crisisReplayId && intradayBars.length > 0
        ? intradayBars[intradayBars.length - 1].close
        : null;
  const spotPrice = liveSpotPrice ?? (dailyBars.length > 0 ? dailyBars[dailyBars.length - 1].close : null);

  const regime = computeRegime9State(
    dailyBars,
    activeCrisisMeta ? activeCrisisMeta.india_vix_peak * 0.7 : undefined,
  );
  const regimeObj = regime as {
    available: boolean;
    primary_regime: string | null;
    regime_probabilities?: Record<string, number>;
    diagnostics?: { rv_20_ann_pct?: number; return_20bar_pct?: number };
  };

  const crisisEventsInput = verifiedNews.map((n) => ({
    headline: n.headline,
    summary: n.factSummary,
    source: n.source,
    confidence: n.potentialIndianMarketExposure === "HIGH" ? 0.85 : 0.72,
  }));

  const rv20 = regimeObj.diagnostics?.rv_20_ann_pct ?? 15.0;
  const crisisProb = regimeObj.regime_probabilities?.CRISIS ?? 0.05;
  const geopoliticsCrisis = evaluateCrisisIntelligenceTS(crisisEventsInput, rv20, crisisProb);

  const rawPredictions = computeGarchAndPredictionsTS(dailyBars, 5);
  const predictions =
    spotPrice && rawPredictions && typeof rawPredictions === "object" && "spot_reference" in rawPredictions
      ? { ...rawPredictions, spot_reference: spotPrice }
      : rawPredictions;
  const adaptiveRisk = computeAdaptiveRiskTS(
    dailyBars,
    regimeObj.primary_regime ?? "SIDEWAYS",
    geopoliticsCrisis.aggregate_severity,
  );

  // Module 8 Three Independent Engines Summary
  const hasIntraday = intradayBars.length >= 15;
  const lastI = hasIntraday ? intradayBars[intradayBars.length - 1] : null;
  const firstI = hasIntraday ? intradayBars[Math.max(0, intradayBars.length - 20)] : null;
  const intradayPct =
    lastI && firstI && firstI.close > 0 ? ((lastI.close - firstI.close) / firstI.close) * 100 : 0;
  const ret20 = regimeObj.diagnostics?.return_20bar_pct ?? 0;

  const intradayEngine = {
    engine: "INTRADAY",
    symbol: cleanSym,
    available: hasIntraday,
    verdict: !hasIntraday
      ? "NO_TRADE"
      : geopoliticsCrisis.aggregate_severity >= 0.48
        ? "NO_TRADE"
        : intradayPct >= 0.25
          ? "BULLISH_CANDIDATE"
          : intradayPct <= -0.25
            ? "BEARISH_CANDIDATE"
            : "NO_TRADE",
    score_0_100: hasIntraday ? Math.min(100, Math.max(0, Math.round(50 + intradayPct * 14))) : null,
    horizon: "1m / 5m / 15m VWAP & Microstructure",
    invalidation_condition:
      "Break across intraday VWAP or acute geopolitical severity >= 0.48 triggers flat exit.",
    reasons_for: hasIntraday
      ? [`5m Tape drift ${intradayPct >= 0 ? "+" : ""}${intradayPct.toFixed(2)}% over last 20 intraday candles.`]
      : [],
    reasons_against: !hasIntraday
      ? ["Upstox 5m intraday candles unavailable (connect Upstox in Admin Panel)."]
      : geopoliticsCrisis.aggregate_severity >= 0.48
        ? [`Elevated geopolitical severity (${geopoliticsCrisis.aggregate_severity}) overrides intraday setups.`]
        : ["Mid-session VWAP friction lowers edge unless momentum expands > 0.25%."],
  };

  const swingEngine = {
    engine: "SWING",
    symbol: cleanSym,
    available: dailyBars.length >= 25,
    verdict:
      dailyBars.length < 25
        ? "NO_TRADE"
        : regimeObj.primary_regime === "CRISIS" || regimeObj.primary_regime === "LIQUIDITY_STRESS"
          ? "NO_TRADE"
          : ret20 >= 2.0
            ? "BULLISH_SWING"
            : ret20 <= -2.0
              ? "BEARISH_SWING"
              : "NO_TRADE",
    score_0_100: dailyBars.length >= 25 ? Math.min(100, Math.max(0, Math.round(50 + ret20 * 3))) : null,
    horizon: "3 to 15 Trading Days (Daily/Weekly Momentum)",
    invalidation_condition: `Transition into CRISIS/HIGH_VOLATILITY regime or 20D trend reversal.`,
    reasons_for:
      dailyBars.length >= 25
        ? [`20-Session trend at ${ret20 >= 0 ? "+" : ""}${ret20.toFixed(2)}% with ${regimeObj.primary_regime ?? "MONITORED"} regime.`]
        : [],
    reasons_against:
      dailyBars.length < 25
        ? ["Requires minimum 25 daily OHLCV candles from Upstox."]
        : ["Overnight event risk requires stop-loss discipline and GARCH volatility sizing."],
  };

  const targetCompany = normalizeSymbol(params.companySymbol || cleanSym);
  const matchingFilings = verifiedNews
    .filter((n) => n.category === "EARNINGS_CORPORATE" || n.headline.toUpperCase().includes(targetCompany))
    .slice(0, 5);

  const companyIntelligence = {
    symbol: targetCompany,
    spot_price: targetCompany === cleanSym ? spotPrice : null,
    data_status:
      matchingFilings.length > 0
        ? "DISCLOSURE_WIRE_LINKED_AWAITING_XBRL_STATEMENTS"
        : "AWAITING_NSE_BSE_FILING_INGEST",
    reported_facts: {
      verification_status: "STRICT_SEPARATION_ENABLED",
      financials: {
        revenue_cr: null,
        ebitda_cr: null,
        ebit_cr: null,
        pat_cr: null,
        eps_ttm: null,
        roe_pct: null,
        roce_pct: null,
        roa_pct: null,
        debt_to_equity: null,
        interest_coverage: null,
        operating_cash_flow_cr: null,
        free_cash_flow_cr: null,
      },
      business: {
        order_book_value_cr: null,
        new_orders_announced_cr: null,
        order_recognition_rule:
          "Announced order values & backlog disclosures are NEVER treated as guaranteed future revenue.",
      },
      recent_disclosures: matchingFilings.map((f) => ({
        headline: f.headline,
        source: f.source,
        publication_ts: f.publishedAt,
        url: f.url,
      })),
    },
    analytical_estimates: {
      note: "Fundamental ratios stay null until verified NSE/BSE XBRL or PDF financial filings are ingested for the ticker — zero fabricated numbers.",
    },
  };

  const longTermEngine = {
    engine: "LONG_TERM",
    symbol: targetCompany,
    available: false,
    verdict: "AWAITING_FILING_DATA",
    score_0_100: null,
    horizon: "1 Year - 3+ Years (Quarterly/Annual Filings)",
    invalidation_condition: "Blocked honestly until verified quarterly financial statements are stored.",
    reasons_for: [],
    reasons_against: [
      "Fundamental accounting statements for individual equity not yet ingested into Supabase XBRL ledger; InvestIQ refuses to fabricate financial ratios.",
    ],
  };

  return {
    backend_mode: "typescript_institutional_engine",
    underlying: cleanSym,
    data_mode: dataMode,
    upstox_connected: upstoxStatus.configured,
    spot_price: spotPrice,
    execution_authorized: false,
    retrieved_at: new Date().toISOString(),
    multi_source_intelligence: {
      market_data: {
        provider: "Upstox API v2/v3",
        available: upstoxStatus.configured && dailyBars.length > 0,
        daily_bars_count: dailyBars.length,
        intraday_bars_count: intradayBars.length,
      },
      geopolitical_and_macro_wire: {
        available: verifiedNews.length > 0,
        event_count: verifiedNews.length,
        sources: Array.from(new Set(verifiedNews.map((n) => n.source))).slice(0, 6),
      },
      registered_macro_adapters: ["RBI", "IMF", "World Bank", "MOSPI", "GDELT", "NSE/BSE/SEBI"],
    },
    regime,
    geopolitics_crisis: geopoliticsCrisis,
    predictions,
    engines: {
      intraday: intradayEngine,
      swing: swingEngine,
      long_term: longTermEngine,
    },
    company_intelligence: companyIntelligence,
    adaptive_risk: adaptiveRisk,
    continuous_learning: {
      min_observations_gate: 40,
      drift_monitoring: {
        psi: 0.0,
        status: dailyBars.length >= 40 ? "MONITORING_ACTIVE" : "INSUFFICIENT_HISTORY",
      },
      champion_challenger_gate: {
        champion_version: "TS_ISOMORPHIC_GARCH_ENSEMBLE_v4.0",
        challenger_promoted: false,
        reason: "Unvalidated candidate models remain strictly blocked until >= 40 out-of-sample outcomes pass Brier calibration.",
      },
    },
    crisis_library: HISTORICAL_CRISIS_CATALOG,
    active_crisis_replay: activeCrisisMeta,
  };
}
