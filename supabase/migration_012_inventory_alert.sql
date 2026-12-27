-- Apply in the Sentimo production database, after deploying api/bundle-availability.js.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.inventory_alert_state (
  item_key text PRIMARY KEY,
  episode_id uuid NOT NULL DEFAULT gen_random_uuid(),
  quantity integer NOT NULL,
  sent_at timestamptz
);
ALTER TABLE public.inventory_alert_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_alert_state FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.inventory_alert_state TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'sentimo_inventory_alert_token') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'sentimo_inventory_alert_token');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_inventory_alert_token(token text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets
    WHERE name = 'sentimo_inventory_alert_token' AND decrypted_secret = token
  );
$$;
REVOKE ALL ON FUNCTION public.verify_inventory_alert_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_inventory_alert_token(text) TO service_role;

SELECT cron.schedule('sentimo-inventory-alert', '0 * * * *', $job$
  SELECT net.http_post(
    url := 'https://www.sentimonotes.com/api/bundle-availability',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-inventory-alert-token', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sentimo_inventory_alert_token')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
$job$);
COMMIT;

