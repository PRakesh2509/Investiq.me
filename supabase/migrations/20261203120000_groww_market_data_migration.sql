-- ============================================================================
-- Phase 15 Migration: Complete Groww Market Data Migration & Research Schema
-- ============================================================================
-- 1. Safely remove legacy Dhan broker rows from broker_credentials while
--    preserving unrelated user/app tables and allowing provider = 'groww'.
-- 2. Rename any legacy provider columns on greeks_snapshots and add Rho + diff.
-- 3. Create normalized research tables (NO personal portfolio/holdings/orders):
--      - stock_fundamentals
--      - ipo_records
--      - ipo_subscription_history
--      - ipo_financials
--      - quant_model_versions
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'broker_credentials'
  ) THEN
    DELETE FROM public.broker_credentials WHERE provider = 'dhan';

    ALTER TABLE public.broker_credentials
      DROP CONSTRAINT IF EXISTS broker_credentials_provider_check;

    ALTER TABLE public.broker_credentials
      ADD CONSTRAINT broker_credentials_provider_check
      CHECK (provider IN ('groww', 'upstox', 'custom_rest', 'market_data'));
  END IF;
END $$;

-- Update greeks_snapshots to add Rho & provider comparison columns
ALTER TABLE IF EXISTS public.greeks_snapshots
  ADD COLUMN IF NOT EXISTS rho numeric,
  ADD COLUMN IF NOT EXISTS provider_iv numeric,
  ADD COLUMN IF NOT EXISTS provider_delta numeric,
  ADD COLUMN IF NOT EXISTS provider_rho numeric,
  ADD COLUMN IF NOT EXISTS rho_diff_abs numeric;

-- Stock Market Intelligence fundamentals (NSE/BSE non-personal market metadata)
CREATE TABLE IF NOT EXISTS public.stock_fundamentals (
  symbol           text PRIMARY KEY,
  exchange         text NOT NULL DEFAULT 'NSE',
  company_name     text,
  sector           text,
  industry         text,
  market_cap       numeric,
  pe_ttm           numeric,
  pb_ratio         numeric,
  roe              numeric,
  eps_ttm          numeric,
  dividend_yield   numeric,
  week_52_high     numeric,
  week_52_low      numeric,
  source_url       text,
  retrieved_at     timestamptz NOT NULL DEFAULT now()
);

-- Independent IPO Intelligence (NSE / BSE + Prospectus + Unofficial GMP separation)
CREATE TABLE IF NOT EXISTS public.ipo_records (
  ipo_id                     text PRIMARY KEY,
  symbol                     text NOT NULL,
  company                    text NOT NULL,
  category                   text NOT NULL CHECK (category IN ('MAINBOARD', 'SME')),
  status                     text NOT NULL CHECK (status IN ('open', 'upcoming', 'closed', 'listed')),
  open_date                  date,
  close_date                 date,
  allotment_date             date,
  listing_date               date,
  price_band                 text,
  issue_price                numeric,
  lot_size                   integer,
  issue_size_cr              numeric,
  official_data_json         jsonb NOT NULL DEFAULT '{}'::jsonb,
  market_estimates_json      jsonb NOT NULL DEFAULT '{}'::jsonb,
  grey_market_premium_unofficial numeric,
  source_url                 text NOT NULL,
  retrieved_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ipo_records_status ON public.ipo_records (status, listing_date DESC);

CREATE TABLE IF NOT EXISTS public.ipo_subscription_history (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ipo_id             text NOT NULL REFERENCES public.ipo_records (ipo_id) ON DELETE CASCADE,
  ts                 timestamptz NOT NULL DEFAULT now(),
  qib_x              numeric,
  nii_x              numeric,
  retail_x           numeric,
  total_x            numeric,
  source_url         text NOT NULL,
  retrieved_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ipo_sub_hist_lookup ON public.ipo_subscription_history (ipo_id, ts DESC);

CREATE TABLE IF NOT EXISTS public.ipo_financials (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ipo_id             text NOT NULL REFERENCES public.ipo_records (ipo_id) ON DELETE CASCADE,
  fiscal_year        text NOT NULL,
  revenue_cr         numeric,
  ebitda_cr          numeric,
  pat_cr             numeric,
  eps                numeric,
  roe_pct            numeric,
  debt_to_equity     numeric,
  source_url         text NOT NULL,
  retrieved_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ipo_fin_lookup ON public.ipo_financials (ipo_id, fiscal_year DESC);

CREATE TABLE IF NOT EXISTS public.quant_model_versions (
  version_id         text PRIMARY KEY,
  factor_weights_json jsonb NOT NULL,
  greeks_engine      text NOT NULL DEFAULT 'INVESTIQ_BSM_DIV_v2',
  is_active          boolean NOT NULL DEFAULT false,
  notes              text,
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- Strict service_role-only RLS on all new research tables (no personal holdings/orders tables)
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'stock_fundamentals',
    'ipo_records',
    'ipo_subscription_history',
    'ipo_financials',
    'quant_model_versions'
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

-- Phase 15B: Rename legacy provider-specific columns created by 20261201120000_quant_fno_engine_tables.sql
-- cleanly and idempotently without losing existing snapshot history.
DO $$
DECLARE
  rename_pair record;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'market_snapshots' AND column_name = 'data_source'
  ) THEN
    ALTER TABLE public.market_snapshots ALTER COLUMN data_source SET DEFAULT 'groww_ws';
    UPDATE public.market_snapshots SET data_source = 'groww_ws' WHERE data_source IN ('dhan', 'dhan_ws', 'dhan_rest');
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'option_chain_snapshots' AND column_name = 'dhan_iv'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'option_chain_snapshots' AND column_name = 'provider_iv'
    ) THEN
      ALTER TABLE public.option_chain_snapshots RENAME COLUMN dhan_iv TO provider_iv;
    ELSE
      EXECUTE 'UPDATE public.option_chain_snapshots SET provider_iv = COALESCE(provider_iv, dhan_iv) WHERE provider_iv IS NULL';
      ALTER TABLE public.option_chain_snapshots DROP COLUMN dhan_iv;
    END IF;
  END IF;

  FOR rename_pair IN
    SELECT * FROM (VALUES
      ('dhan_iv', 'provider_iv'),
      ('dhan_delta', 'provider_delta'),
      ('dhan_gamma', 'provider_gamma'),
      ('dhan_theta', 'provider_theta'),
      ('dhan_vega', 'provider_vega')
    ) AS t(old_col, new_col)
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'greeks_snapshots' AND column_name = rename_pair.old_col
    ) THEN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'greeks_snapshots' AND column_name = rename_pair.new_col
      ) THEN
        EXECUTE format('ALTER TABLE public.greeks_snapshots RENAME COLUMN %I TO %I', rename_pair.old_col, rename_pair.new_col);
      ELSE
        EXECUTE format(
          'UPDATE public.greeks_snapshots SET %I = COALESCE(%I, %I) WHERE %I IS NULL',
          rename_pair.new_col, rename_pair.new_col, rename_pair.old_col, rename_pair.new_col
        );
        EXECUTE format('ALTER TABLE public.greeks_snapshots DROP COLUMN %I', rename_pair.old_col);
      END IF;
    END IF;
  END LOOP;
END $$;
