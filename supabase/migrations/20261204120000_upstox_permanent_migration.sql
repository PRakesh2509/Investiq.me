-- ============================================================================
-- Permanent Upstox Market Data Migration (Upstox API v2/v3 Only)
-- ============================================================================
-- 1. Safely remove legacy 'groww' credentials from broker_credentials while
--    preserving unrelated user/app data, and allow provider = 'upstox' plus
--    rich connection status values cleanly.
-- 2. Normalize market_snapshots default data_source to 'upstox_feed'.
-- ============================================================================

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'broker_credentials'
  ) THEN
    DELETE FROM public.broker_credentials WHERE provider IN ('dhan', 'groww');

    ALTER TABLE public.broker_credentials
      DROP CONSTRAINT IF EXISTS broker_credentials_provider_check;

    ALTER TABLE public.broker_credentials
      ADD CONSTRAINT broker_credentials_provider_check
      CHECK (provider IN ('upstox', 'custom_rest', 'market_data'));

    ALTER TABLE public.broker_credentials
      DROP CONSTRAINT IF EXISTS broker_credentials_status_check;

    ALTER TABLE public.broker_credentials
      ADD CONSTRAINT broker_credentials_status_check
      CHECK (status IN ('active', 'disconnected', 'connected', 'oauth_required', 'expired', 'auth_error'));
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'market_snapshots' AND column_name = 'data_source'
  ) THEN
    ALTER TABLE public.market_snapshots ALTER COLUMN data_source SET DEFAULT 'upstox_feed';
    UPDATE public.market_snapshots
      SET data_source = 'upstox_feed'
      WHERE data_source IN ('groww', 'groww_ws', 'groww_feed', 'dhan', 'dhan_ws', 'dhan_rest');
  END IF;
END $$;
