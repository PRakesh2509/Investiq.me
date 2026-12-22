-- ============================================================================
-- InvestIQ Pre-Market Intelligence & Opening Strategy Engine
-- ============================================================================
-- Stores daily 09:00-09:15 IST pre-market observations, 09:15 open & 09:45 ORB
-- checkpoints, and 15:30 IST finalized outcomes for empirical accuracy tracking.
-- No fabricated backtest rows; append/upsert per date_ist.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.premarket_daily_observations (
  date_ist              date PRIMARY KEY,
  recorded_at           timestamptz NOT NULL DEFAULT now(),
  phase_at_capture      text NOT NULL,
  premarket_score       numeric,
  classification        text NOT NULL,
  confidence            integer NOT NULL DEFAULT 0,
  gift_nifty_pct        numeric,
  us_composite_pct      numeric,
  india_vix             numeric,
  volatility_regime     text NOT NULL DEFAULT 'UNAVAILABLE',
  breadth_ad_ratio      numeric,
  nifty_prev_close      numeric,
  nifty_open            numeric,
  nifty_at_945          numeric,
  nifty_high            numeric,
  nifty_low             numeric,
  nifty_close           numeric,
  actual_direction      text CHECK (actual_direction IS NULL OR actual_direction IN ('BULLISH', 'BEARISH', 'FLAT')),
  opening_contradicted  boolean NOT NULL DEFAULT false,
  major_event_tag       text,
  outcome_finalized     boolean NOT NULL DEFAULT false,
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_premarket_obs_finalized
  ON public.premarket_daily_observations (outcome_finalized, date_ist DESC);

CREATE TABLE IF NOT EXISTS public.premarket_execution_logs (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  date_ist              date NOT NULL,
  milestone             text NOT NULL,
  executed_at           timestamptz NOT NULL DEFAULT now(),
  score                 numeric,
  classification        text,
  status                text NOT NULL,
  notes                 text
);

ALTER TABLE public.premarket_daily_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.premarket_execution_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read premarket_daily_observations" ON public.premarket_daily_observations;
CREATE POLICY "Public read premarket_daily_observations"
  ON public.premarket_daily_observations FOR SELECT USING (true);

DROP POLICY IF EXISTS "Public read premarket_execution_logs" ON public.premarket_execution_logs;
CREATE POLICY "Public read premarket_execution_logs"
  ON public.premarket_execution_logs FOR SELECT USING (true);
