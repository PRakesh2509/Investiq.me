-- Standalone PostgreSQL + TimescaleDB Initialization Script (Module 17 & 18)
-- Equivalent to Supabase migration, adding TimescaleDB hypertables and automated retention policies.

CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE IF NOT EXISTS instruments (
  security_id       bigint PRIMARY KEY,
  exchange_segment  text NOT NULL,
  symbol            text NOT NULL,
  underlying_symbol text NOT NULL,
  instrument_type   text NOT NULL,
  strike_price      numeric,
  option_type       text,
  expiry_date       date,
  lot_size          integer NOT NULL DEFAULT 1,
  tick_size         numeric NOT NULL DEFAULT 0.05,
  is_active         boolean NOT NULL DEFAULT true,
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS expiries (
  underlying_symbol text NOT NULL,
  expiry_date       date NOT NULL,
  is_weekly         boolean NOT NULL DEFAULT true,
  is_monthly        boolean NOT NULL DEFAULT false,
  is_active         boolean NOT NULL DEFAULT true,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (underlying_symbol, expiry_date)
);

CREATE TABLE IF NOT EXISTS market_snapshots (
  ts                timestamptz NOT NULL,
  security_id       bigint NOT NULL,
  underlying_symbol text NOT NULL,
  spot_ltp          numeric NOT NULL,
  futures_ltp       numeric,
  prev_close        numeric,
  volume            bigint DEFAULT 0,
  change_pct        numeric,
  feed_frequency_ms integer,
  data_source       text NOT NULL DEFAULT 'upstox_feed',
  freshness_status  text NOT NULL DEFAULT 'LIVE'
);
SELECT create_hypertable('market_snapshots', 'ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS option_chain_snapshots (
  ts                timestamptz NOT NULL,
  underlying_symbol text NOT NULL,
  expiry_date       date NOT NULL,
  strike_price      numeric NOT NULL,
  option_type       text NOT NULL,
  security_id       bigint,
  ltp               numeric NOT NULL,
  bid               numeric,
  ask               numeric,
  bid_qty           bigint,
  ask_qty           bigint,
  volume            bigint NOT NULL DEFAULT 0,
  oi                bigint NOT NULL DEFAULT 0,
  prev_oi           bigint NOT NULL DEFAULT 0,
  oi_change_pct     numeric,
  provider_iv       numeric,
  spot_price        numeric NOT NULL,
  lot_size          integer NOT NULL DEFAULT 1
);
SELECT create_hypertable('option_chain_snapshots', 'ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS greeks_snapshots (
  ts                timestamptz NOT NULL,
  underlying_symbol text NOT NULL,
  expiry_date       date NOT NULL,
  strike_price      numeric NOT NULL,
  option_type       text NOT NULL,
  model_version     text NOT NULL DEFAULT 'BSM_DIV_v1',
  spot_price        numeric NOT NULL,
  time_to_expiry    numeric NOT NULL,
  risk_free_rate    numeric NOT NULL,
  dividend_yield    numeric NOT NULL,
  calc_iv           numeric,
  calc_delta        numeric,
  calc_gamma        numeric,
  calc_theta        numeric,
  calc_vega         numeric,
  calc_rho          numeric,
  provider_iv       numeric,
  provider_delta    numeric,
  provider_gamma    numeric,
  provider_theta    numeric,
  provider_vega     numeric,
  provider_rho      numeric,
  iv_diff_abs       numeric,
  iv_diff_pct       numeric,
  delta_diff_abs    numeric,
  gamma_diff_abs    numeric,
  rho_diff_abs      numeric,
  pricing_error     numeric,
  solver_converged  boolean NOT NULL DEFAULT false,
  solver_method     text,
  quality_flag      text NOT NULL DEFAULT 'OK'
);
SELECT create_hypertable('greeks_snapshots', 'ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS iv_history (
  ts                   timestamptz NOT NULL,
  underlying_symbol    text NOT NULL,
  expiry_date          date NOT NULL,
  atm_iv               numeric NOT NULL,
  iv_rank              numeric,
  iv_percentile        numeric,
  iv_skew              numeric,
  hv_20                numeric,
  rv_20                numeric,
  iv_rv_spread         numeric,
  iv_regime            text NOT NULL,
  term_structure_slope numeric
);
SELECT create_hypertable('iv_history', 'ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS futures_snapshots (
  ts                timestamptz NOT NULL,
  underlying_symbol text NOT NULL,
  expiry_date       date NOT NULL,
  security_id       bigint NOT NULL,
  futures_ltp       numeric NOT NULL,
  spot_ltp          numeric NOT NULL,
  basis             numeric NOT NULL,
  basis_pct         numeric NOT NULL,
  oi                bigint NOT NULL DEFAULT 0,
  prev_oi           bigint NOT NULL DEFAULT 0,
  oi_change         bigint NOT NULL DEFAULT 0,
  volume            bigint NOT NULL DEFAULT 0,
  rollover_pct      numeric,
  buildup_type      text NOT NULL
);
SELECT create_hypertable('futures_snapshots', 'ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS technical_indicators (
  ts                  timestamptz NOT NULL,
  symbol              text NOT NULL,
  timeframe           text NOT NULL,
  is_candle_completed boolean NOT NULL DEFAULT true,
  candle_close        numeric NOT NULL,
  rsi_14              numeric,
  macd                numeric,
  macd_signal         numeric,
  macd_hist           numeric,
  vwap                numeric,
  ema_9               numeric,
  ema_21              numeric,
  ema_50              numeric,
  supertrend          numeric,
  supertrend_dir      text,
  atr_14              numeric,
  bb_upper            numeric,
  bb_mid              numeric,
  bb_lower            numeric,
  adx_14              numeric,
  patterns            text[],
  volume_breakout     boolean NOT NULL DEFAULT false
);
SELECT create_hypertable('technical_indicators', 'ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS news_events (
  id              text PRIMARY KEY,
  published_at    timestamptz NOT NULL,
  fetched_at      timestamptz NOT NULL DEFAULT now(),
  source          text NOT NULL,
  headline        text NOT NULL,
  category        text NOT NULL,
  relevance_score numeric NOT NULL,
  sentiment_score numeric NOT NULL,
  event_impact    text NOT NULL,
  confidence      numeric NOT NULL,
  is_verified     boolean NOT NULL DEFAULT false,
  url             text
);

CREATE TABLE IF NOT EXISTS trade_signals (
  signal_id          text PRIMARY KEY,
  ts                 timestamptz NOT NULL DEFAULT now(),
  underlying_symbol  text NOT NULL,
  strategy           text NOT NULL,
  direction          text NOT NULL,
  option_type        text,
  expiry_date        date,
  strike_price       numeric,
  ltp                numeric,
  factor_score       numeric NOT NULL,
  bullish_score      numeric NOT NULL,
  bearish_score      numeric NOT NULL,
  market_regime      text NOT NULL,
  data_quality_score numeric NOT NULL,
  confidence         numeric,
  is_calibrated      boolean NOT NULL DEFAULT false,
  status             text NOT NULL DEFAULT 'ACTIVE',
  rationale          text NOT NULL
);

CREATE TABLE IF NOT EXISTS trade_candidates (
  candidate_id            text PRIMARY KEY,
  ts                      timestamptz NOT NULL DEFAULT now(),
  underlying_symbol       text NOT NULL,
  tier                    text NOT NULL,
  strategy                text NOT NULL,
  legs_json               jsonb NOT NULL,
  strike_price            numeric,
  expiry_date             date,
  option_type             text,
  entry_price             numeric NOT NULL,
  stop_loss               numeric NOT NULL,
  target                  numeric NOT NULL,
  reward_risk             numeric NOT NULL,
  max_loss                numeric NOT NULL,
  estimated_slippage      numeric NOT NULL,
  transaction_costs       numeric NOT NULL,
  liquidity_score         numeric NOT NULL,
  bid_ask_spread_pct      numeric NOT NULL,
  factor_score            numeric NOT NULL,
  risk_approved           boolean NOT NULL,
  rejection_reasons       text[],
  reasons_for             text[],
  reasons_against         text[],
  invalidation_conditions text[]
);

CREATE TABLE IF NOT EXISTS backtest_results (
  run_id                 text PRIMARY KEY,
  created_at             timestamptz NOT NULL DEFAULT now(),
  instrument             text NOT NULL,
  strategy               text NOT NULL,
  start_date             date NOT NULL,
  end_date               date NOT NULL,
  is_walk_forward        boolean NOT NULL DEFAULT true,
  is_out_of_sample       boolean NOT NULL DEFAULT true,
  win_rate               numeric NOT NULL,
  profit_factor          numeric NOT NULL,
  expectancy             numeric NOT NULL,
  avg_profit             numeric NOT NULL,
  avg_loss               numeric NOT NULL,
  max_drawdown_pct       numeric NOT NULL,
  sharpe_ratio           numeric NOT NULL,
  sortino_ratio          numeric NOT NULL,
  consecutive_losses     integer NOT NULL,
  total_trades           integer NOT NULL,
  total_net_pnl          numeric NOT NULL,
  regime_breakdown_json  jsonb NOT NULL,
  config_json            jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS risk_metrics (
  ts                      timestamptz NOT NULL,
  portfolio_delta         numeric NOT NULL,
  portfolio_gamma         numeric NOT NULL,
  portfolio_theta         numeric NOT NULL,
  portfolio_vega          numeric NOT NULL,
  open_positions_count    integer NOT NULL DEFAULT 0,
  daily_realized_pnl      numeric NOT NULL DEFAULT 0,
  daily_unrealized_pnl    numeric NOT NULL DEFAULT 0,
  max_daily_loss_limit    numeric NOT NULL,
  drawdown_pct            numeric NOT NULL DEFAULT 0,
  risk_status             text NOT NULL,
  details_json            jsonb
);
SELECT create_hypertable('risk_metrics', 'ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS model_configurations (
  config_id          text PRIMARY KEY,
  model_version      text NOT NULL,
  is_active          boolean NOT NULL DEFAULT false,
  factor_weights_json jsonb NOT NULL,
  greeks_params_json jsonb NOT NULL,
  risk_limits_json   jsonb NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS data_quality_logs (
  ts                timestamptz NOT NULL,
  component         text NOT NULL,
  underlying_symbol text,
  status            text NOT NULL,
  latency_ms        numeric,
  stale_seconds     numeric,
  missing_fields    text[],
  message           text NOT NULL
);
SELECT create_hypertable('data_quality_logs', 'ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS stock_fundamentals (
  symbol            text NOT NULL,
  exchange          text NOT NULL DEFAULT 'NSE',
  company_name      text,
  sector            text,
  market_cap        numeric,
  pe_ratio          numeric,
  pb_ratio          numeric,
  roe_pct           numeric,
  debt_to_equity    numeric,
  dividend_yield    numeric,
  eps_ttm           numeric,
  data_source       text NOT NULL DEFAULT 'upstox',
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, exchange)
);

CREATE TABLE IF NOT EXISTS ipo_records (
  symbol            text PRIMARY KEY,
  company_name      text NOT NULL,
  issue_name        text,
  status            text NOT NULL,
  open_date         date,
  close_date        date,
  price_band        text,
  lot_size          integer,
  issue_size        text,
  fresh_issue       text,
  offer_for_sale    text,
  allotment_date    date,
  listing_date      date,
  listing_price     numeric,
  source_url        text NOT NULL,
  retrieved_at      timestamptz NOT NULL,
  last_updated_at   timestamptz NOT NULL DEFAULT now(),
  official_json     jsonb,
  estimates_json    jsonb
);

CREATE TABLE IF NOT EXISTS ipo_subscription_history (
  id                bigint GENERATED ALWAYS AS IDENTITY,
  ts                timestamptz NOT NULL,
  ipo_symbol        text NOT NULL,
  qib_multiple      numeric,
  nii_multiple      numeric,
  retail_multiple   numeric,
  employee_multiple numeric,
  shareholder_multiple numeric,
  total_multiple    numeric,
  source_url        text NOT NULL
);
SELECT create_hypertable('ipo_subscription_history', 'ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS ipo_financials (
  ipo_symbol        text NOT NULL,
  fiscal_year       text NOT NULL,
  revenue_cr        numeric,
  profit_cr         numeric,
  debt_cr           numeric,
  is_verified       boolean NOT NULL DEFAULT false,
  source_url        text NOT NULL,
  PRIMARY KEY (ipo_symbol, fiscal_year)
);

CREATE TABLE IF NOT EXISTS quant_model_versions (
  model_version     text PRIMARY KEY,
  greeks_formula    text NOT NULL,
  weights_json      jsonb NOT NULL,
  calibration_notes text,
  is_active         boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now()
);

-- 90-day retention policies on high-frequency tables
SELECT add_retention_policy('market_snapshots', INTERVAL '90 days', if_not_exists => TRUE);
SELECT add_retention_policy('option_chain_snapshots', INTERVAL '90 days', if_not_exists => TRUE);
SELECT add_retention_policy('greeks_snapshots', INTERVAL '90 days', if_not_exists => TRUE);
SELECT add_retention_policy('technical_indicators', INTERVAL '90 days', if_not_exists => TRUE);
SELECT add_retention_policy('data_quality_logs', INTERVAL '90 days', if_not_exists => TRUE);

-- ============================================================================
-- Institutional Intelligence Engine Extensions (Modules 1-12)
-- ============================================================================

CREATE TABLE IF NOT EXISTS intel_external_events (
  id                  bigint GENERATED ALWAYS AS IDENTITY,
  event_key           text NOT NULL,
  domain              text NOT NULL,
  event_type          text NOT NULL,
  headline            text NOT NULL,
  summary             text NOT NULL,
  source_name         text NOT NULL,
  source_url          text NOT NULL,
  publication_ts      timestamptz NOT NULL,
  retrieval_ts        timestamptz NOT NULL DEFAULT now(),
  confidence          numeric NOT NULL,
  verification_status text NOT NULL,
  event_severity      numeric,
  sector_impacts_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  scenarios_json      jsonb NOT NULL DEFAULT '{}'::jsonb
);
SELECT create_hypertable('intel_external_events', 'publication_ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS intel_regime_snapshots (
  observed_ts         timestamptz NOT NULL,
  symbol              text NOT NULL,
  primary_regime      text NOT NULL,
  regime_probabilities jsonb NOT NULL,
  bocpd_changepoint_prob numeric NOT NULL,
  cusum_break_detected boolean NOT NULL DEFAULT false,
  volatility_regime   text NOT NULL,
  breadth_score       numeric,
  model_version       text NOT NULL
);
SELECT create_hypertable('intel_regime_snapshots', 'observed_ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS intel_prediction_ledger (
  data_ts             timestamptz NOT NULL,
  prediction_id       text NOT NULL,
  engine_horizon      text NOT NULL,
  symbol              text NOT NULL,
  model_version       text NOT NULL,
  feature_snapshot    jsonb NOT NULL,
  predicted_probs     jsonb NOT NULL,
  expected_return_pct numeric NOT NULL,
  confidence          numeric NOT NULL,
  model_disagreement  numeric NOT NULL,
  actual_outcome      text,
  actual_return_pct   numeric,
  brier_error         numeric,
  abs_error           numeric
);
SELECT create_hypertable('intel_prediction_ledger', 'data_ts', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS intel_backtest_runs (
  run_id              text PRIMARY KEY,
  created_at          timestamptz NOT NULL DEFAULT now(),
  strategy_name       text NOT NULL,
  benchmark_name      text NOT NULL,
  symbol              text NOT NULL,
  run_mode            text NOT NULL,
  metrics_json        jsonb NOT NULL
);
