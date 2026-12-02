-- Institutional Quantitative F&O Intelligence Engine Schema (Module 17)
-- Server-only quantitative tables (RLS enabled, anon/authenticated revoked, service_role only).
-- Time-series tables use monthly RANGE partitioning + retention maintenance helpers.

CREATE TABLE IF NOT EXISTS public.instruments (
  security_id       bigint PRIMARY KEY,
  exchange_segment  text NOT NULL,
  symbol            text NOT NULL,
  underlying_symbol text NOT NULL,
  instrument_type   text NOT NULL,
  strike_price      numeric,
  option_type       text CHECK (option_type IN ('CE', 'PE') OR option_type IS NULL),
  expiry_date       date,
  lot_size          integer NOT NULL DEFAULT 1,
  tick_size         numeric NOT NULL DEFAULT 0.05,
  is_active         boolean NOT NULL DEFAULT true,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_instruments_underlying_expiry ON public.instruments (underlying_symbol, expiry_date);

CREATE TABLE IF NOT EXISTS public.expiries (
  underlying_symbol text NOT NULL,
  expiry_date       date NOT NULL,
  is_weekly         boolean NOT NULL DEFAULT true,
  is_monthly        boolean NOT NULL DEFAULT false,
  is_active         boolean NOT NULL DEFAULT true,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (underlying_symbol, expiry_date)
);

CREATE TABLE IF NOT EXISTS public.market_snapshots (
  id                bigint GENERATED ALWAYS AS IDENTITY,
  ts                timestamptz NOT NULL,
  security_id       bigint NOT NULL,
  underlying_symbol text NOT NULL,
  spot_ltp          numeric NOT NULL,
  futures_ltp       numeric,
  prev_close        numeric,
  volume            bigint DEFAULT 0,
  change_pct        numeric,
  feed_frequency_ms integer,
  data_source       text NOT NULL DEFAULT 'dhan_ws',
  freshness_status  text NOT NULL DEFAULT 'LIVE',
  PRIMARY KEY (ts, id)
) PARTITION BY RANGE (ts);
CREATE INDEX IF NOT EXISTS idx_market_snapshots_sym_ts ON public.market_snapshots (underlying_symbol, ts DESC);

CREATE TABLE IF NOT EXISTS public.option_chain_snapshots (
  id                bigint GENERATED ALWAYS AS IDENTITY,
  ts                timestamptz NOT NULL,
  underlying_symbol text NOT NULL,
  expiry_date       date NOT NULL,
  strike_price      numeric NOT NULL,
  option_type       text NOT NULL CHECK (option_type IN ('CE', 'PE')),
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
  dhan_iv           numeric,
  spot_price        numeric NOT NULL,
  lot_size          integer NOT NULL DEFAULT 1,
  PRIMARY KEY (ts, id)
) PARTITION BY RANGE (ts);
CREATE INDEX IF NOT EXISTS idx_oc_snapshots_lookup ON public.option_chain_snapshots (underlying_symbol, expiry_date, strike_price, ts DESC);

CREATE TABLE IF NOT EXISTS public.greeks_snapshots (
  id                bigint GENERATED ALWAYS AS IDENTITY,
  ts                timestamptz NOT NULL,
  underlying_symbol text NOT NULL,
  expiry_date       date NOT NULL,
  strike_price      numeric NOT NULL,
  option_type       text NOT NULL CHECK (option_type IN ('CE', 'PE')),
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
  dhan_iv           numeric,
  dhan_delta        numeric,
  dhan_gamma        numeric,
  dhan_theta        numeric,
  dhan_vega         numeric,
  iv_diff_abs       numeric,
  iv_diff_pct       numeric,
  delta_diff_abs    numeric,
  gamma_diff_abs    numeric,
  pricing_error     numeric,
  solver_converged  boolean NOT NULL DEFAULT false,
  solver_method     text,
  quality_flag      text NOT NULL DEFAULT 'OK',
  PRIMARY KEY (ts, id)
) PARTITION BY RANGE (ts);
CREATE INDEX IF NOT EXISTS idx_greeks_snapshots_lookup ON public.greeks_snapshots (underlying_symbol, expiry_date, ts DESC);

CREATE TABLE IF NOT EXISTS public.iv_history (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts                   timestamptz NOT NULL DEFAULT now(),
  underlying_symbol    text NOT NULL,
  expiry_date          date NOT NULL,
  atm_iv               numeric NOT NULL,
  iv_rank              numeric,
  iv_percentile        numeric,
  iv_skew              numeric,
  hv_20                numeric,
  rv_20                numeric,
  iv_rv_spread         numeric,
  iv_regime            text NOT NULL CHECK (iv_regime IN ('LOW_VOLATILITY', 'NORMAL_VOLATILITY', 'HIGH_VOLATILITY')),
  term_structure_slope numeric
);
CREATE INDEX IF NOT EXISTS idx_iv_history_sym_ts ON public.iv_history (underlying_symbol, ts DESC);

CREATE TABLE IF NOT EXISTS public.futures_snapshots (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts                timestamptz NOT NULL DEFAULT now(),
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
CREATE INDEX IF NOT EXISTS idx_futures_sym_ts ON public.futures_snapshots (underlying_symbol, ts DESC);

CREATE TABLE IF NOT EXISTS public.technical_indicators (
  id                  bigint GENERATED ALWAYS AS IDENTITY,
  ts                  timestamptz NOT NULL,
  symbol              text NOT NULL,
  timeframe           text NOT NULL CHECK (timeframe IN ('5m', '15m', '30m', '1h', '1d')),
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
  supertrend_dir      text CHECK (supertrend_dir IN ('UP', 'DOWN') OR supertrend_dir IS NULL),
  atr_14              numeric,
  bb_upper            numeric,
  bb_mid              numeric,
  bb_lower            numeric,
  adx_14              numeric,
  patterns            text[],
  volume_breakout     boolean NOT NULL DEFAULT false,
  PRIMARY KEY (ts, id)
) PARTITION BY RANGE (ts);
CREATE INDEX IF NOT EXISTS idx_tech_ind_sym_tf ON public.technical_indicators (symbol, timeframe, ts DESC);

CREATE TABLE IF NOT EXISTS public.news_events (
  id              text PRIMARY KEY,
  published_at    timestamptz NOT NULL,
  fetched_at      timestamptz NOT NULL DEFAULT now(),
  source          text NOT NULL,
  headline        text NOT NULL,
  category        text NOT NULL,
  relevance_score numeric NOT NULL,
  sentiment_score numeric NOT NULL,
  event_impact    text NOT NULL CHECK (event_impact IN ('LOW', 'MEDIUM', 'HIGH')),
  confidence      numeric NOT NULL,
  is_verified     boolean NOT NULL DEFAULT false,
  url             text
);
CREATE INDEX IF NOT EXISTS idx_news_events_pub ON public.news_events (published_at DESC);

CREATE TABLE IF NOT EXISTS public.trade_signals (
  signal_id         text PRIMARY KEY,
  ts                timestamptz NOT NULL DEFAULT now(),
  underlying_symbol text NOT NULL,
  strategy          text NOT NULL,
  direction         text NOT NULL,
  option_type       text CHECK (option_type IN ('CE', 'PE') OR option_type IS NULL),
  expiry_date       date,
  strike_price      numeric,
  ltp               numeric,
  factor_score      numeric NOT NULL,
  bullish_score     numeric NOT NULL,
  bearish_score     numeric NOT NULL,
  market_regime     text NOT NULL,
  data_quality_score numeric NOT NULL,
  confidence        numeric,
  is_calibrated     boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'ACTIVE',
  rationale         text NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trade_signals_ts ON public.trade_signals (underlying_symbol, ts DESC);

CREATE TABLE IF NOT EXISTS public.trade_candidates (
  candidate_id            text PRIMARY KEY,
  ts                      timestamptz NOT NULL DEFAULT now(),
  underlying_symbol       text NOT NULL,
  tier                    text NOT NULL,
  strategy                text NOT NULL,
  legs_json               jsonb NOT NULL,
  strike_price            numeric,
  expiry_date             date,
  option_type             text CHECK (option_type IN ('CE', 'PE') OR option_type IS NULL),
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
CREATE INDEX IF NOT EXISTS idx_trade_candidates_ts ON public.trade_candidates (underlying_symbol, ts DESC);

CREATE TABLE IF NOT EXISTS public.backtest_results (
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

CREATE TABLE IF NOT EXISTS public.risk_metrics (
  id                      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts                      timestamptz NOT NULL DEFAULT now(),
  portfolio_delta         numeric NOT NULL,
  portfolio_gamma         numeric NOT NULL,
  portfolio_theta         numeric NOT NULL,
  portfolio_vega          numeric NOT NULL,
  open_positions_count    integer NOT NULL DEFAULT 0,
  daily_realized_pnl      numeric NOT NULL DEFAULT 0,
  daily_unrealized_pnl    numeric NOT NULL DEFAULT 0,
  max_daily_loss_limit    numeric NOT NULL,
  drawdown_pct            numeric NOT NULL DEFAULT 0,
  risk_status             text NOT NULL CHECK (risk_status IN ('OK', 'WARNING', 'HALTED')),
  details_json            jsonb
);

CREATE TABLE IF NOT EXISTS public.model_configurations (
  config_id          text PRIMARY KEY,
  model_version      text NOT NULL,
  is_active          boolean NOT NULL DEFAULT false,
  factor_weights_json jsonb NOT NULL,
  greeks_params_json jsonb NOT NULL,
  risk_limits_json   jsonb NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.data_quality_logs (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts                timestamptz NOT NULL DEFAULT now(),
  component         text NOT NULL,
  underlying_symbol text,
  status            text NOT NULL CHECK (status IN ('OK', 'DEGRADED', 'STALE', 'UNAVAILABLE')),
  latency_ms        numeric,
  stale_seconds     numeric,
  missing_fields    text[],
  message           text NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_data_quality_ts ON public.data_quality_logs (ts DESC);

-- Create initial default partitions + monthly partitions helper
CREATE OR REPLACE FUNCTION public.maintain_quant_partitions(retention_days integer DEFAULT 90)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  tbl text;
  cur_month date := date_trunc('month', now())::date;
  next_month date := (date_trunc('month', now()) + interval '1 month')::date;
  after_next date := (date_trunc('month', now()) + interval '2 month')::date;
  p_cur text;
  p_next text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'market_snapshots', 'option_chain_snapshots', 'greeks_snapshots', 'technical_indicators'
  ]
  LOOP
    p_cur := format('%s_%s', tbl, to_char(cur_month, 'YYYY_MM'));
    p_next := format('%s_%s', tbl, to_char(next_month, 'YYYY_MM'));
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.%I FOR VALUES FROM (%L) TO (%L)',
      p_cur, tbl, cur_month, next_month
    );
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.%I FOR VALUES FROM (%L) TO (%L)',
      p_next, tbl, next_month, after_next
    );
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.%I DEFAULT',
      tbl || '_default', tbl
    );
  END LOOP;

  -- Prune old rows beyond retention policy
  DELETE FROM public.market_snapshots WHERE ts < now() - make_interval(days => retention_days);
  DELETE FROM public.option_chain_snapshots WHERE ts < now() - make_interval(days => retention_days);
  DELETE FROM public.greeks_snapshots WHERE ts < now() - make_interval(days => retention_days);
  DELETE FROM public.technical_indicators WHERE ts < now() - make_interval(days => retention_days);
  DELETE FROM public.data_quality_logs WHERE ts < now() - make_interval(days => retention_days);
END;
$$;

SELECT public.maintain_quant_partitions(90);

-- Apply strict RLS hardening across all 15 quantitative tables (service_role only)
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'instruments', 'expiries', 'market_snapshots', 'option_chain_snapshots',
    'greeks_snapshots', 'iv_history', 'futures_snapshots', 'technical_indicators',
    'news_events', 'trade_signals', 'trade_candidates', 'backtest_results',
    'risk_metrics', 'model_configurations', 'data_quality_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS service_role_all ON public.%I', t);
    EXECUTE format('CREATE POLICY service_role_all ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
