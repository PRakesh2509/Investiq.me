-- ============================================================================
-- Separate Pre-Market Brief API Key Scope (`premarket`)
-- Keeps Pre-Market REST keys strictly isolated from `nse` (F&O) and `global` keys.
-- ============================================================================

ALTER TABLE public.api_keys DROP CONSTRAINT IF EXISTS api_keys_scope_check;
ALTER TABLE public.api_keys
  ADD CONSTRAINT api_keys_scope_check CHECK (scope IN ('nse', 'global', 'premarket'));
