-- #7250: kvitteringer for den automatiske paamindelse foer saesonskiftet.
--
-- ADDITIV OG IDEMPOTENT. Ingen eksisterende raekke aendres, intet slettes, og intet sendes:
-- kontakten season_transition_reminder_enabled foedes 'off' og taendes kun af ejeren.
--
-- Kvittering og indbakkebesked skrives i SAMME transaktion. Et nedbrud midt i udsendelsen
-- efterlader derfor enten begge dele eller ingen af dem, og to samtidige processer kan hoejst
-- give en besked pr. hold, saeson og trin (primaernoeglen). Spilleren kan slette sin besked;
-- kvitteringen bliver staaende, saa den ikke sendes igen.
--
-- ON DELETE CASCADE paa begge fremmednoegler: beta-nulstillingen sletter saesoner og hold.
--
-- Verificering:
--   SELECT value FROM public.app_config WHERE key = 'season_transition_reminder_enabled'; -- "off"
--   SELECT count(*) FROM public.season_transition_reminders;                              -- 0
--   SELECT has_function_privilege('authenticated',
--     'public.deliver_season_transition_reminder(uuid,uuid,text,text,text,jsonb)', 'EXECUTE'); -- false

SET lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.season_transition_reminders (
  season_id uuid NOT NULL REFERENCES public.seasons (id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.teams (id) ON DELETE CASCADE,
  step text NOT NULL CHECK (step IN ('7d', '48h')),
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season_id, team_id, step)
);

CREATE INDEX IF NOT EXISTS season_transition_reminders_team_id_idx
  ON public.season_transition_reminders (team_id);

ALTER TABLE public.season_transition_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.season_transition_reminders FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.season_transition_reminders TO service_role;

COMMENT ON TABLE public.season_transition_reminders IS
  '#7250: one row per team, season and step (7d, 48h) once the reminder before the season change is in the inbox. Written only by deliver_season_transition_reminder.';

CREATE OR REPLACE FUNCTION public.deliver_season_transition_reminder(
  p_season_id uuid, p_team_id uuid, p_step text, p_title text, p_message text, p_metadata jsonb
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
BEGIN
  -- Kontakten laeses pr. hold: slukker ejeren midt i udsendelsen, stopper den her.
  IF NOT EXISTS (
    SELECT 1 FROM public.app_config
     WHERE key = 'season_transition_reminder_enabled' AND value #>> '{}' IN ('on', 'true')
  ) THEN
    RETURN 'switched_off';
  END IF;

  SELECT user_id INTO v_user_id FROM public.teams
   WHERE id = p_team_id AND user_id IS NOT NULL AND parked_at IS NULL
     AND NOT is_ai AND NOT is_bank AND NOT is_frozen AND NOT is_test_account;
  IF v_user_id IS NULL THEN
    RETURN 'ineligible';
  END IF;

  -- Aldrig to samlede kontraktbeskeder samme danske dag. Uden kvittering proever jobbet igen
  -- naeste dag i vinduet. Enkeltadvarsler (uden contractRiders) taeller ikke med.
  IF EXISTS (
    SELECT 1 FROM public.notifications
     WHERE user_id = v_user_id
       AND type IN ('contract_expiring', 'contract_expired_release')
       AND metadata -> 'messageParams' ? 'contractRiders'
       AND metadata ->> 'reminderStep' IS NULL
       AND created_at >= date_trunc('day', now() AT TIME ZONE 'Europe/Copenhagen') AT TIME ZONE 'Europe/Copenhagen'
  ) THEN
    RETURN 'postponed';
  END IF;

  INSERT INTO public.season_transition_reminders (season_id, team_id, step)
  VALUES (p_season_id, p_team_id, p_step)
  ON CONFLICT (season_id, team_id, step) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'duplicate';
  END IF;

  INSERT INTO public.notifications (user_id, type, title, message, metadata)
  VALUES (v_user_id, 'contract_expiring', p_title, p_message, p_metadata);
  RETURN 'delivered';
END;
$$;

REVOKE ALL ON FUNCTION public.deliver_season_transition_reminder(uuid, uuid, text, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deliver_season_transition_reminder(uuid, uuid, text, text, text, jsonb)
  TO service_role;

INSERT INTO public.app_config (key, value, description)
VALUES (
  'season_transition_reminder_enabled',
  '"off"'::jsonb,
  'Stage flag (off|on) for #7250: the automatic inbox reminder 7 days and 48 hours before the season change, to active human teams that lose riders. Off = nothing is sent. Owner-only flip.'
)
ON CONFLICT (key) DO NOTHING;
