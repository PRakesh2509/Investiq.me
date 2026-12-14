import type { CombinedFnoGreekSummary } from "./fno-greeks-fusion";
import type { GeekMarketRegime, GeekScorePayload } from "./geek-score-engine";

export type { GeekMarketRegime, GeekScorePayload };

export interface GeekScoreHistoryPoint {
  ts: string;
  spot: number;
  ce_score: number | null;
  pe_score: number | null;
  market_regime: GeekMarketRegime;
  eligibility_status: string;
}

export type GeekPricingModel = "BSM_DIVIDEND" | "BLACK_76_FUTURES";
export type GeekDteBasis = 365 | 252;
export type GeekPriceSource = "MID_OR_LTP" | "LTP_ONLY";
export type GeekIvMode = "RAW_SOLVED" | "QUADRATIC_SMILE";

export interface GeekAlgorithmParams {
  model: GeekPricingModel;
  riskFreeRatePct: number; // e.g. 6.8
  dividendYieldPct: number; // e.g. 1.2
  dteBasis: GeekDteBasis;
  priceSource: GeekPriceSource;
  ivMode: GeekIvMode;
}

export interface QuantHealthSnapshot {
  authenticated?: boolean;
  ws_connected?: boolean;
  ws_reconnect_count?: number;
  quote_age_sec?: number | null;
  chain_age_sec?: number | null;
  is_stale?: boolean;
  avg_ws_interval_ms?: number | null;
  missing_field_count?: number;
  recent_missing_fields?: string[];
  last_error?: string | null;
  redis_connected?: boolean;
  db_connected?: boolean;
}

export interface GeekStrikeRow {
  strike: number;
  is_atm: boolean;
  ce_ltp: number | null;
  pe_ltp: number | null;
  ce_iv: number | null;
  pe_iv: number | null;
  raw_ce_iv?: number | null;
  raw_pe_iv?: number | null;
  ce_delta: number | null;
  pe_delta: number | null;
  ce_gamma: number | null;
  pe_gamma: number | null;
  ce_theta: number | null;
  pe_theta: number | null;
  ce_vega: number | null;
  pe_vega: number | null;
  ce_rho?: number | null;
  pe_rho?: number | null;
  vanna?: number | null;
  ce_charm?: number | null;
  pe_charm?: number | null;
  volga?: number | null;
  theoretical_ce_price?: number | null;
  theoretical_pe_price?: number | null;
  ce_oi: number;
  pe_oi: number;
  ce_oi_change: number;
  pe_oi_change: number;
  ce_buildup: string;
  pe_buildup: string;
  net_gex_proxy: number;
  gross_gex_oi?: number;
  ce_dex?: number;
  pe_dex?: number;
  net_dex?: number;
  ce_iv_reliable?: boolean;
  pe_iv_reliable?: boolean;
  ce_spread_pct?: number | null;
  pe_spread_pct?: number | null;
  ce_quality_flags?: string[];
  pe_quality_flags?: string[];
}

export interface GeekViewPayload {
  available: boolean;
  status: string;
  underlying: string;
  reason?: string;
  last_successful_at?: string | null;
  is_stale?: boolean;
  expiry_date?: string;
  available_expiries?: string[];
  spot_price?: number;
  forward_price?: number;
  lot_size?: number;
  updated_at?: string;
  source?: string;
  algorithm_config?: {
    engine: string;
    model: GeekPricingModel;
    risk_free_rate_pct: number;
    dividend_yield_pct: number;
    dte_basis: GeekDteBasis;
    price_source: GeekPriceSource;
    iv_mode: GeekIvMode;
    days_to_expiry: number;
    forward_price: number;
  };
  session?: { phase: string; description: string };
  health?: QuantHealthSnapshot;
  geek_view?: {
    greeks_by_strike: GeekStrikeRow[];
    iv_smile_and_skew: {
      atm_strike: number | null;
      atm_iv: number | null;
      iv_rank: number | null;
      iv_percentile: number | null;
      iv_skew: number | null;
      hv_20: number | null;
      rv_intraday: number | null;
      iv_rv_spread: number | null;
      iv_regime: string;
      smile: Array<{
        strike: number;
        ce_iv: number | null;
        pe_iv: number | null;
        raw_ce_iv?: number | null;
        raw_pe_iv?: number | null;
      }>;
    };
    greeks_vs_time: Array<{
      ts: string;
      spot: number;
      atm_strike: number;
      ce_delta: number | null;
      ce_gamma: number | null;
      ce_theta: number | null;
      ce_vega: number | null;
      pe_delta: number | null;
      atm_iv: number | null;
    }>;
    ce_pe_comparison: {
      total_ce_oi: number;
      total_pe_oi: number;
      ce_oi_change: number;
      pe_oi_change: number;
      total_ce_volume: number;
      total_pe_volume: number;
      pcr: number | null;
      ce_iv_avg: number | null;
      pe_iv_avg: number | null;
      support_strike_hypothesis: number | null;
      resistance_strike_hypothesis: number | null;
      hypotheses: string[];
      buildup_summary: Record<string, number>;
    };
    gamma_exposure: {
      available: boolean;
      is_proxy: boolean;
      proxy_label?: string;
      assumptions?: string;
      gross_oi_gex?: number;
      net_gex_proxy?: number;
      peak_gamma_concentration_strike?: number | null;
      estimated_gamma_flip?: number | null;
      strikes: Array<{
        strike: number;
        call_gex_proxy: number;
        put_gex_proxy: number;
        gross_gex_oi?: number;
        net_gex_proxy: number;
        net_gex_change: number | null;
      }>;
    };
    delta_exposure?: {
      total_net_dex: number;
      total_gross_dex: number;
      methodology: string;
      strikes: Array<{
        strike: number;
        ce_dex: number;
        pe_dex: number;
        net_dex: number;
        gross_dex: number;
      }>;
    };
    iv_surface?: Array<{
      strike: number;
      expiry: string;
      dte_days: number;
      call_iv: number | null;
      put_iv: number | null;
      atm_iv: number | null;
      call_iv_reliable?: boolean;
      put_iv_reliable?: boolean;
      is_estimated: boolean;
    }>;
    theta_decay_monitor?: {
      atm_ce_theta: number | null;
      atm_pe_theta: number | null;
      atm_straddle_daily_decay: number | null;
      total_oi_daily_theta_burn: number;
      peak_decay_strikes: Array<{
        strike: number;
        daily_theta_burn: number;
        dominant_side: "CE" | "PE";
      }>;
    };
    pcr_breakdown?: {
      oi_pcr: number | null;
      volume_pcr: number | null;
      strike_wise_pcr: Array<{ strike: number; oi_pcr: number | null; volume_pcr: number | null }>;
      expiry_wise_pcr: Array<{
        expiry: string;
        dte_days: number;
        oi_pcr: number | null;
        volume_pcr: number | null;
      }>;
    };
    max_pain_analysis?: {
      max_pain_strike: number;
      distance_from_spot_pct: number | null;
      methodology: string;
      disclaimer: string;
    };
    ai_quant_brief?: {
      available: boolean;
      reason?: string;
      market_posture: string;
      volatility_regime_view: string;
      gamma_positioning_view: string;
      theta_decay_note: string;
      observations: string[];
      risk_warnings: string[];
      methodology: string;
    };
    oi_heatmap: Array<{
      strike: number;
      ce_oi: number;
      pe_oi: number;
      ce_oi_change: number;
      pe_oi_change: number;
      ce_oi_change_pct: number | null;
      pe_oi_change_pct: number | null;
      ce_buildup: string;
      pe_buildup: string;
    }>;
    pcr_history: Array<{ ts: string; pcr: number | null; spot: number }>;
    iv_term_structure: Array<{ expiry: string; atm_iv: number; dte_days: number }>;
    skew_curve?: Array<{
      strike: number;
      moneyness_pct: number;
      ce_iv: number | null;
      pe_iv: number | null;
      call_put_skew: number | null;
    }>;
    expiry_wise_greeks?: Array<{
      expiry: string;
      dte_days: number;
      atm_strike: number;
      atm_iv: number | null;
      ce_delta: number | null;
      pe_delta: number | null;
      ce_gamma: number | null;
      ce_theta: number | null;
      pe_theta: number | null;
      ce_vega: number | null;
      ce_rho: number | null;
      pe_rho: number | null;
    }>;
    futures_vs_spot: {
      available: boolean;
      reason?: string;
      futures_ltp?: number;
      spot_ltp?: number;
      basis?: number;
      basis_pct?: number;
      cost_of_carry_state?: string;
      oi?: number;
      oi_change?: number;
      volume?: number;
      rollover_pct?: number | null;
      buildup_type?: string;
      futures_spot_divergence?: string | null;
    };
  };
  greeks_validation?: {
    timestamp: string;
    calculation_source: string;
    model_version: string;
    engine_status?: "VALID" | "INVALID INPUTS";
    input_validation?: {
      status: "VALID" | "INVALID INPUTS";
      validContracts: number;
      invalidContracts: number;
      crossedMarkets: number;
      errors: string[];
    };
    compared_contracts: number;
    mean_abs_iv_diff: number | null;
    mean_abs_delta_diff: number | null;
    mean_abs_price_error?: number | null;
    entries: Array<{
      strike_price: number;
      option_type: "CE" | "PE";
      calculated_iv: number | null;
      provider_iv: number | null;
      iv_abs_diff: number | null;
      calculated_delta: number | null;
      provider_delta: number | null;
      delta_abs_diff: number | null;
      calculated_rho?: number | null;
      provider_rho?: number | null;
      rho_abs_diff?: number | null;
      market_price?: number | null;
      theoretical_price?: number | null;
      price_abs_diff?: number | null;
    }>;
  };
  geek_score?: GeekScorePayload;
  geek_score_history?: GeekScoreHistoryPoint[];
  best_combined_trade?: CombinedFnoGreekSummary;
}

export interface QuantFactorDetail {
  factor_name: string;
  weight: number;
  normalized_score: number | null;
  weighted_contribution: number;
  available: boolean;
  evidence: string;
}

export interface QuantTradeCandidate {
  candidate_id: string;
  instrument: string;
  tier: "STRONG_BULLISH" | "BULLISH" | "NEUTRAL_NO_TRADE" | "BEARISH" | "STRONG_BEARISH";
  strategy: string;
  option_type: "CE" | "PE" | null;
  expiry: string | null;
  strike: number | null;
  ltp: number | null;
  iv: number | null;
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
  oi: number | null;
  volume: number | null;
  bid_ask_spread_pct: number | null;
  factor_score: number;
  confidence: number | null;
  is_calibrated: boolean;
  entry_conditions: string;
  stop_loss: number | null;
  target: number | null;
  reward_risk: number | null;
  transaction_costs: number;
  estimated_slippage: number;
  max_loss: number | null;
  risk_approved: boolean;
  risk_rejection_reasons: string[];
  trade_invalidation: string;
  reasons_for: string[];
  reasons_against: string[];
  execution_authorized: boolean;
}

export interface QuantTerminalPayload {
  available: boolean;
  status: string;
  underlying: string;
  reason?: string;
  expiry_date?: string;
  spot_price?: number;
  lot_size?: number;
  updated_at?: string;
  source?: string;
  session?: { phase: string; description: string };
  health?: QuantHealthSnapshot;
  score?: {
    underlying: string;
    timestamp: string;
    final_score: number;
    bullish_score: number;
    bearish_score: number;
    signal_agreement: number;
    conflicting_indicators: string[];
    data_quality_score: number;
    market_regime: string;
    factors: QuantFactorDetail[];
    note: string;
  };
  geek_score?: GeekScorePayload;
  geek_score_history?: GeekScoreHistoryPoint[];
  candidates?: QuantTradeCandidate[];
  top_candidate?: QuantTradeCandidate | null;
  execution_separated?: boolean;
}

export function getQuantApiBase(): string {
  const configured = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_QUANT_API_URL;
  return configured ? configured.trim().replace(/\/+$/, "") : "";
}

async function fetchQuantJsonWithRetry<T>(url: string, label: string, retries = 1): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        throw new Error(`${label} HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, 450));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`${label} unreachable`);
}

export function normalizeQuantUnderlying(labelOrSymbol: string): string {
  const clean = labelOrSymbol.trim().toUpperCase();
  if (clean.includes("BANKNIFTY") || clean.includes("BANK NIFTY") || clean.includes("NIFTY BANK")) {
    return "BANKNIFTY";
  }
  if (clean.includes("FINNIFTY") || clean.includes("FIN NIFTY")) return "FINNIFTY";
  if (clean.includes("MIDCPNIFTY") || clean.includes("MIDCAP")) return "MIDCPNIFTY";
  if (clean.includes("SENSEX")) return "SENSEX";
  if (clean.includes("NIFTY")) return "NIFTY";
  return clean.replace(/[^A-Z0-9_-]/g, "");
}

export async function fetchQuantGeekView(params: {
  underlying: string;
  expiry?: string;
  optionType?: "ALL" | "CE" | "PE";
  strikeWindow?: number;
  refresh?: boolean;
  algorithm?: Partial<GeekAlgorithmParams>;
}): Promise<GeekViewPayload> {
  const base = getQuantApiBase();
  const qs = new URLSearchParams({
    underlying: normalizeQuantUnderlying(params.underlying),
    option_type: params.optionType ?? "ALL",
  });
  if (params.expiry) qs.set("expiry", params.expiry);
  if (params.strikeWindow) qs.set("strike_window", String(params.strikeWindow));
  if (params.refresh) qs.set("refresh", "true");
  if (params.algorithm) {
    if (params.algorithm.model) qs.set("model", params.algorithm.model);
    if (params.algorithm.riskFreeRatePct !== undefined) {
      qs.set("r", String(params.algorithm.riskFreeRatePct));
    }
    if (params.algorithm.dividendYieldPct !== undefined) {
      qs.set("q", String(params.algorithm.dividendYieldPct));
    }
    if (params.algorithm.dteBasis) qs.set("dte_basis", String(params.algorithm.dteBasis));
    if (params.algorithm.priceSource) qs.set("price_source", params.algorithm.priceSource);
    if (params.algorithm.ivMode) qs.set("iv_mode", params.algorithm.ivMode);
  }

  return fetchQuantJsonWithRetry<GeekViewPayload>(
    `${base}/api/quant/geek-view?${qs.toString()}`,
    "Quant Geek View",
  );
}

export async function fetchQuantTerminal(params: {
  underlying: string;
  expiry?: string;
  refresh?: boolean;
}): Promise<QuantTerminalPayload> {
  const base = getQuantApiBase();
  const qs = new URLSearchParams({
    underlying: normalizeQuantUnderlying(params.underlying),
  });
  if (params.expiry) qs.set("expiry", params.expiry);
  if (params.refresh) qs.set("refresh", "true");

  return fetchQuantJsonWithRetry<QuantTerminalPayload>(
    `${base}/api/quant/terminal?${qs.toString()}`,
    "Quant Terminal",
  );
}

export async function fetchQuantGeekScore(params: {
  underlying: string;
  expiry?: string;
  refresh?: boolean;
}): Promise<{
  available: boolean;
  underlying: string;
  expiry_date?: string;
  spot_price?: number;
  updated_at?: string;
  source?: string;
  status?: string;
  reason?: string;
  geek_score?: GeekScorePayload;
  geek_score_history?: GeekScoreHistoryPoint[];
}> {
  const base = getQuantApiBase();
  const qs = new URLSearchParams({
    underlying: normalizeQuantUnderlying(params.underlying),
  });
  if (params.expiry) qs.set("expiry", params.expiry);
  if (params.refresh) qs.set("refresh", "true");

  return fetchQuantJsonWithRetry(
    `${base}/api/quant/geek-score?${qs.toString()}`,
    "Quant Geek Score",
  );
}

export async function runQuantStressSimulator(body: {
  strategyName?: string;
  underlyingSpot: number;
  futuresPrice?: number;
  daysToExpiry: number;
  lotSize: number;
  riskFreeRate?: number;
  dividendYield?: number;
  pricingModel?: GeekPricingModel;
  dteBasis?: GeekDteBasis;
  legs: Array<{
    id: string;
    strike: number;
    type: "CE" | "PE";
    action: "BUY" | "SELL";
    quantity: number;
    entryPrice: number;
    currentPrice: number;
    iv: number;
  }>;
  customScenario?: {
    spotChangePct: number;
    ivChangePctPoints: number;
    daysElapsed: number;
    slippagePct?: number;
  };
}) {
  const base = getQuantApiBase();
  const res = await fetch(`${base}/api/quant/stress-simulator`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Stress simulator HTTP ${res.status}`);
  }
  return (await res.json()) as {
    ok: boolean;
    report?: import("./scenario-simulator").StrategyScenarioReport;
    error?: string;
  };
}

export function openQuantLiveSocket(
  underlying: string,
  onMessage: (payload: Record<string, unknown>) => void,
  onError?: () => void,
): WebSocket | null {
  try {
    const httpBase = getQuantApiBase();
    if (!httpBase) return null; // Same-origin Worker uses HTTP polling rather than :8000 WebSocket
    const wsBase = httpBase.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
    const ws = new WebSocket(
      `${wsBase}/ws/live?underlying=${encodeURIComponent(normalizeQuantUnderlying(underlying))}`,
    );
    ws.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as { payload?: Record<string, unknown> };
        if (parsed.payload) onMessage(parsed.payload);
      } catch {
        /* ignore malformed ws frame */
      }
    };
    ws.onerror = () => {
      onError?.();
    };
    return ws;
  } catch {
    onError?.();
    return null;
  }
}
