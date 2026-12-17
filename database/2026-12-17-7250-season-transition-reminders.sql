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
-- Et trin aabnes af sin foerste koersel, der gemmer de beroerte hold. Senere koersler indhenter
-- kun dem: koeber et hold en rytter bagefter, siger enkeltadvarslen det allerede.
--
-- ON DELETE CASCADE paa begge fremmednoegler: beta-nulstillingen sletter saesoner og hold.
--
-- Verificering:
--   SELECT value FROM public.app_config WHERE key = 'season_transition_reminder_enabled'; -- "off"
--   SELECT count(*) FROM public.season_transition_reminders;                              -- 0
--   SELECT has_function_privilege('authenticated',
--     'public.deliver_season_transition_reminder(uuid,uuid,text,uuid[],text,text,jsonb)', 'EXECUTE'); -- false

SET lock_timeout = '3s';

-- data-api-access: {"table":"public.season_transition_reminders","roles":{"anon":[],"authenticated":[],"service_role":["SELECT"]},"reason":"The reminder job counts receipts; only its delivery RPC writes them"}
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

-- data-api-access: {"table":"public.season_transition_reminder_steps","roles":{"anon":[],"authenticated":[],"service_role":["SELECT"]},"reason":"The reminder job checks whether a step ran; only its opening RPC writes the team list"}
CREATE TABLE IF NOT EXISTS public.season_transition_reminder_steps (
  season_id uuid NOT NULL REFERENCES public.seasons (id) ON DELETE CASCADE,
  step text NOT NULL CHECK (step IN ('7d', '48h')),
  team_ids uuid[] NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (season_id, step)
);

ALTER TABLE public.season_transition_reminder_steps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.season_transition_reminder_steps FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.season_transition_reminder_steps TO service_role;

COMMENT ON TABLE public.season_transition_reminder_steps IS
  '#7250: the teams that were affected when a reminder step ran for the first time. Only they can get that step. Written only by open_season_transition_reminder_step.';

-- Funktioner og rettigheder i een transaktion: de er aldrig kaldbare for andre, heller ikke kortvarigt.
BEGIN;

CREATE OR REPLACE FUNCTION public.open_season_transition_reminder_step(
  p_season_id uuid, p_step text, p_team_ids uuid[]
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  INSERT INTO public.season_transition_reminder_steps (season_id, step, team_ids)
  SELECT p_season_id, p_step, p_team_ids
   -- Et slukket trin maa ikke laase holdlisten: den foerste koersel er den foerste, der kan sende.
   WHERE EXISTS (
     SELECT 1 FROM public.app_config
      WHERE key = 'season_transition_reminder_enabled' AND value #>> '{}' IN ('on', 'true')
   )
  ON CONFLICT (season_id, step) DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION public.deliver_season_transition_reminder(
  p_season_id uuid, p_team_id uuid, p_step text, p_rider_ids uuid[], p_title text, p_message text, p_metadata jsonb
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_all_warned boolean;
  v_oldest_warning timestamptz;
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

  IF NOT EXISTS (
    SELECT 1 FROM public.season_transition_reminder_steps
     WHERE season_id = p_season_id AND step = p_step AND p_team_id = ANY (team_ids)
  ) THEN
    RETURN 'not_first_run';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.season_transition_reminders
     WHERE season_id = p_season_id AND team_id = p_team_id AND step = p_step
  ) THEN
    RETURN 'duplicate';
  END IF;

  -- Udskudt = ingen kvittering, saa jobbet proever igen hver time, saa laenge trinnet er aabent.
  -- 1) ALLE beroerte ryttere er allerede varslet enkeltvis: det seneste doegn, eller inden for to
  --    doegn, hvis paamindelsen ellers blev den tredje kontraktbesked. Er bare een rytter ikke
  --    varslet, sendes trinnet, uanset hvor mange beskeder holdet har faaet om andre ryttere.
  SELECT bool_and(warned.latest IS NOT NULL), min(warned.latest) INTO v_all_warned, v_oldest_warning
    FROM (
      SELECT (
        SELECT max(created_at) FROM public.notifications
         WHERE user_id = v_user_id AND type = 'contract_expiring'
           AND metadata ->> 'riderId' = affected.rider_id::text
      ) AS latest
        FROM unnest(p_rider_ids) AS affected (rider_id)
    ) AS warned;
  IF v_all_warned AND (
    v_oldest_warning > now() - interval '24 hours'
    OR (v_oldest_warning > now() - interval '48 hours' AND (
      SELECT count(*) FROM public.notifications
       WHERE user_id = v_user_id AND type = 'contract_expiring'
         AND created_at > now() - interval '48 hours'
    ) >= 2)
  ) THEN
    RETURN 'postponed';
  END IF;

  -- 2) Aldrig to samlede kontraktbeskeder samme danske dag (enkeltadvarsler har ingen contractRiders).
  --    Kun 7d: 48h har kun een dag, saa udskudt ville der vaere tabt.
  IF p_step = '7d' AND EXISTS (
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

REVOKE ALL ON FUNCTION public.open_season_transition_reminder_step(uuid, text, uuid[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.open_season_transition_reminder_step(uuid, text, uuid[])
  TO service_role;
REVOKE ALL ON FUNCTION public.deliver_season_transition_reminder(uuid, uuid, text, uuid[], text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deliver_season_transition_reminder(uuid, uuid, text, uuid[], text, text, jsonb)
  TO service_role;

COMMIT;

INSERT INTO public.app_config (key, value, description)
VALUES (
  'season_transition_reminder_enabled',
  '"off"'::jsonb,
  'Stage flag (off|on) for #7250: the automatic inbox reminder 7 days and 48 hours before the season change, to active human teams that lose riders. Off = nothing is sent. Owner-only flip.'
)
ON CONFLICT (key) DO NOTHING;
