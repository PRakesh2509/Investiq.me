-- ============================================================================
-- InvestIQ Institutional AI Quantitative Intelligence Engine (Modules 1-12)
-- ============================================================================
-- Strict Rules:
--   * Point-in-time attribution on all research data (no future leakage)
--   * Full source, publication_ts, retrieval_ts, confidence & verification_status
--   * Strict separation of filing-verified facts from analytical estimates
--   * Append-only prediction ledger for continuous learning & champion/challenger
-- ============================================================================

-- 1. Multi-Source Macro, Global & Geopolitical Event Intelligence (Modules 1 & 4)
CREATE TABLE IF NOT EXISTS public.intel_external_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key           text UNIQUE NOT NULL,
  domain              text NOT NULL CHECK (domain IN ('GEOPOLITICAL', 'MACRO', 'CORPORATE_FILING', 'GLOBAL_MARKET', 'CRISIS')),
  event_type          text NOT NULL,
  headline            text NOT NULL,
  summary             text NOT NULL,
  source_name         text NOT NULL,
  source_url          text NOT NULL,
  publication_ts      timestamptz NOT NULL,
  retrieval_ts        timestamptz NOT NULL DEFAULT now(),
  confidence          numeric NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  verification_status text NOT NULL CHECK (verification_status IN ('VERIFIED_OFFICIAL', 'VERIFIED_WIRE', 'SECONDARY_REPORTED', 'UNVERIFIED')),
  impact_score        numeric CHECK (impact_score >= 0 AND impact_score <= 1),
  market_relevance    numeric CHECK (market_relevance >= 0 AND market_relevance <= 1),
  transmission_risk   numeric CHECK (transmission_risk >= 0 AND transmission_risk <= 1),
  event_severity      numeric CHECK (event_severity >= 0 AND event_severity <= 1),
  sector_impacts_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  scenarios_json      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_intel_events_pub_ts ON public.intel_external_events (publication_ts DESC);
CREATE INDEX IF NOT EXISTS idx_intel_events_domain ON public.intel_external_events (domain, event_type);

-- 2. Historical Point-in-Time Market & F&O Bars (Module 2)
CREATE TABLE IF NOT EXISTS public.intel_historical_bars (
  symbol              text NOT NULL,
  timeframe           text NOT NULL,
  bar_ts              timestamptz NOT NULL,
  available_from_ts   timestamptz NOT NULL,
  open_price          numeric NOT NULL,
  high_price          numeric NOT NULL,
  low_price           numeric NOT NULL,
  close_price         numeric NOT NULL,
  volume              numeric NOT NULL DEFAULT 0,
  oi                  numeric,
  iv                  numeric,
  source_name         text NOT NULL DEFAULT 'upstox_v2',
  retrieval_ts        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, timeframe, bar_ts)
);

CREATE INDEX IF NOT EXISTS idx_intel_hist_pit ON public.intel_historical_bars (symbol, timeframe, available_from_ts DESC);

-- 3. Historical Crisis & Structural Shock Library (Module 2 & 12)
CREATE TABLE IF NOT EXISTS public.intel_historical_crises (
  crisis_id           text PRIMARY KEY,
  title               text NOT NULL,
  category            text NOT NULL,
  event_start_date    date NOT NULL,
  peak_stress_date    date NOT NULL,
  recovery_date       date,
  nifty_drawdown_pct  numeric NOT NULL,
  india_vix_peak      numeric NOT NULL,
  crude_change_pct    numeric,
  inr_change_pct      numeric,
  affected_sectors    text[] NOT NULL DEFAULT '{}',
  macro_drivers_json  jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_attribution  text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);

-- 4. Market Regime Detection & Transition History (Module 3)
CREATE TABLE IF NOT EXISTS public.intel_regime_snapshots (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol              text NOT NULL,
  observed_ts         timestamptz NOT NULL,
  primary_regime      text NOT NULL CHECK (primary_regime IN (
    'STRONG_BULLISH', 'WEAK_BULLISH', 'STRONG_BEARISH', 'WEAK_BEARISH',
    'SIDEWAYS', 'HIGH_VOLATILITY', 'CRISIS', 'RECOVERY', 'LIQUIDITY_STRESS'
  )),
  regime_probabilities jsonb NOT NULL,
  bocpd_changepoint_prob numeric NOT NULL,
  cusum_break_detected boolean NOT NULL DEFAULT false,
  volatility_regime   text NOT NULL,
  breadth_score       numeric,
  detection_delay_bars integer,
  false_alarm_rate    numeric,
  model_version       text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_intel_regime_sym_ts ON public.intel_regime_snapshots (symbol, observed_ts DESC);

-- 5. Company Intelligence: Filing-Stamped Facts vs Analytical Estimates (Module 7)
CREATE TABLE IF NOT EXISTS public.intel_company_research (
  symbol              text NOT NULL,
  exchange            text NOT NULL DEFAULT 'NSE',
  as_of_filing_ts     timestamptz NOT NULL,
  retrieval_ts        timestamptz NOT NULL DEFAULT now(),
  source_name         text NOT NULL,
  verification_status text NOT NULL DEFAULT 'REPORTED_FILING',
  financials_reported jsonb NOT NULL DEFAULT '{}'::jsonb,
  valuation_metrics   jsonb NOT NULL DEFAULT '{}'::jsonb,
  business_orders     jsonb NOT NULL DEFAULT '{}'::jsonb,
  governance_ownership jsonb NOT NULL DEFAULT '{}'::jsonb,
  risk_profile        jsonb NOT NULL DEFAULT '{}'::jsonb,
  analytical_estimates jsonb NOT NULL DEFAULT '{}'::jsonb,
  order_revenue_disclaimer text NOT NULL DEFAULT 'Announced orders are NOT treated as guaranteed future revenue.',
  PRIMARY KEY (symbol, exchange, as_of_filing_ts)
);

-- 6. Prediction Ledger, Continuous Learning & Champion/Challenger Governance (Modules 5, 8, 10)
CREATE TABLE IF NOT EXISTS public.intel_prediction_ledger (
  prediction_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  engine_horizon      text NOT NULL CHECK (engine_horizon IN ('INTRADAY', 'SWING', 'LONG_TERM')),
  symbol              text NOT NULL,
  model_version       text NOT NULL,
  data_ts             timestamptz NOT NULL,
  forecast_horizon_minutes integer NOT NULL,
  feature_snapshot    jsonb NOT NULL,
  predicted_probs     jsonb NOT NULL,
  expected_return_pct numeric NOT NULL,
  confidence          numeric NOT NULL,
  model_disagreement  numeric NOT NULL,
  invalidation_rule   text NOT NULL,
  actual_outcome      text,
  actual_return_pct   numeric,
  brier_error         numeric,
  abs_error           numeric,
  evaluated_at        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_intel_pred_symbol_ts ON public.intel_prediction_ledger (symbol, engine_horizon, data_ts DESC);

CREATE TABLE IF NOT EXISTS public.intel_model_registry (
  model_id            text NOT NULL,
  model_version       text NOT NULL,
  engine_horizon      text NOT NULL,
  role_status         text NOT NULL CHECK (role_status IN ('CHAMPION', 'CHALLENGER', 'CANDIDATE', 'RETIRED')),
  min_observations_gate integer NOT NULL DEFAULT 50,
  evaluated_observations integer NOT NULL DEFAULT 0,
  oos_brier_score     numeric,
  oos_sharpe          numeric,
  drift_psi           numeric,
  promoted_at         timestamptz,
  metadata_json       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (model_id, model_version)
);

-- 7. Walk-Forward Backtest & Crisis Replay Validation Suite (Module 12)
CREATE TABLE IF NOT EXISTS public.intel_backtest_runs (
  run_id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  strategy_name       text NOT NULL,
  benchmark_name      text NOT NULL,
  symbol              text NOT NULL,
  run_mode            text NOT NULL CHECK (run_mode IN ('WALK_FORWARD', 'CRISIS_REPLAY', 'CHRONOLOGICAL_SPLIT')),
  sample_start_ts     timestamptz NOT NULL,
  sample_end_ts       timestamptz NOT NULL,
  precision_score     numeric,
  recall_score        numeric,
  f1_score            numeric,
  brier_score         numeric,
  calibration_ece     numeric,
  mae                 numeric,
  rmse                numeric,
  sharpe_ratio        numeric,
  sortino_ratio       numeric,
  profit_factor       numeric,
  max_drawdown_pct    numeric,
  expected_shortfall_pct numeric,
  crisis_detection_delay_bars integer,
  costs_included_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  bias_checks_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now()
);

-- Row Level Security: public authenticated read-only research telemetry; mutations service_role only
DO $$
DECLARE
  tbl text;
BEGIN
  FOR tbl IN
    SELECT unnest(ARRAY[
      'intel_external_events',
      'intel_historical_bars',
      'intel_historical_crises',
      'intel_regime_snapshots',
      'intel_company_research',
      'intel_prediction_ledger',
      'intel_model_registry',
      'intel_backtest_runs'
    ])
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS "Public read %s" ON public.%I', tbl, tbl);
    EXECUTE format('CREATE POLICY "Public read %s" ON public.%I FOR SELECT USING (true)', tbl, tbl);
  END LOOP;
END $$;
