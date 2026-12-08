BEGIN;

ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS season_cutover_key text;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_season_cutover_once
  ON public.notifications (user_id, season_cutover_key);

ALTER TABLE public.season_cutover_readiness
  ADD COLUMN IF NOT EXISTS discord_started_queued_at timestamptz,
  ADD COLUMN IF NOT EXISTS discord_ended_queued_at timestamptz;

CREATE OR REPLACE FUNCTION public.enqueue_cutover_discord(
  p_from uuid, p_event text, p_webhook text, p_payload jsonb
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_event NOT IN ('season_started', 'season_ended') OR p_event IS NULL THEN
    RAISE EXCEPTION 'Invalid cutover event' USING ERRCODE = '22023';
  END IF;
  UPDATE public.season_cutover_readiness
  SET discord_started_queued_at = CASE WHEN p_event = 'season_started' THEN statement_timestamp() ELSE discord_started_queued_at END,
      discord_ended_queued_at = CASE WHEN p_event = 'season_ended' THEN statement_timestamp() ELSE discord_ended_queued_at END
  WHERE from_season_id = p_from AND opened_at IS NOT NULL
    AND CASE WHEN p_event = 'season_started' THEN discord_started_queued_at ELSE discord_ended_queued_at END IS NULL;
  IF FOUND THEN
    INSERT INTO public.discord_webhook_outbox (webhook_url, payload, attempts, next_attempt_at)
    VALUES (p_webhook, p_payload, 0, statement_timestamp());
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_cutover_discord(uuid,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_cutover_discord(uuid,text,text,jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
