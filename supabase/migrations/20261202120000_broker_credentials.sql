-- Server-only storage for runtime-configured DhanHQ credentials shared across Cloudflare Worker isolates.
-- Never readable or writable from anon/authenticated; service_role only.

CREATE TABLE IF NOT EXISTS public.broker_credentials (
  provider          text PRIMARY KEY CHECK (provider IN ('dhan')),
  client_id         text NOT NULL DEFAULT '',
  access_token_enc  text NOT NULL DEFAULT '',
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected')),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.broker_credentials IS
  'AES-GCM encrypted broker credentials saved from Admin Panel for multi-isolate Worker persistence. Service role only.';

ALTER TABLE public.broker_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.broker_credentials FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.broker_credentials FROM PUBLIC;
REVOKE ALL ON TABLE public.broker_credentials FROM anon, authenticated;
GRANT ALL ON TABLE public.broker_credentials TO service_role;

DROP POLICY IF EXISTS service_role_all ON public.broker_credentials;
CREATE POLICY service_role_all
  ON public.broker_credentials
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
