-- #9988 · En junior, som manageren frigiver mellem to etaper, koerer loebet faerdigt.
--
-- Problemet: #8153 lod en frigivelse midt i et etapeloeb vente til loebets slut, men kun
-- for seniorer. order_rider_release_8153 afviser en akademirytter, og ungdomsruten spurgte
-- aldrig. En junior forsvandt derfor fra loebet fra naeste etape uden resultat.
--
-- Tre dele:
--   1. order_rider_release_8153: ogsaa akademiryttere kan bestilles. Truppens gulv gaelder
--      seniortruppen: en ungdomsrytter er ikke bundet af det, og en ventende ungdomsrytter
--      taeller ikke som senior-afgang. (Gulvet er 0 i dag, saa det er uden virkning nu.)
--   2. record_rider_team_exit(): haendelsen i rider_ownership_events faar den aktoer, som
--      transaktionen har sat i cz.ownership_actor_type / cz.ownership_actor_id. Ingen eller
--      ugyldig vaerdi = 'system' uden id, som foer. Aarsag og kontraktfelter er uaendrede
--      (#6504, #7246, #9117), og en fejl i loggen vaelter stadig aldrig frigivelsen.
--   3. execute_pending_rider_release_8153: saetter aktoeren ud fra ordered_by. Managerens
--      egen bestilling staar som 'api' med hans id; systemets (ordered_by NULL, #9258) som
--      'system'. Vaerdien nulstilles bagefter, saa den ikke foelger med i transaktionen.
--
-- Frigivelsen, der sker straks, faar sin aktoer i 2026-12-31-9988-paid-release-actor.sql.
--
-- De to #8153-funktioner rettes paa stedet ud fra pg_get_functiondef (som #8015 og #2176),
-- saa intet andet i dem kan rulles tilbage. Hvert stykke skal findes praecis een gang,
-- ellers stopper hele transaktionen. Signatur, ejer og rettigheder er uaendrede.
--
-- ADDITIV OG IDEMPOTENT. Applies post-merge af auto-migrate.yml (#2642). Ingen data roeres.
-- Er backenden ude foer migrationen, faar manageren et 409-svar paa en junior midt i et
-- etapeloeb; intet er da trukket eller aendret.
--
-- POST-VERIFY (read-only):
--   SELECT proname, prosrc LIKE '%#9988%' AS ok FROM pg_proc WHERE proname IN
--     ('order_rider_release_8153','execute_pending_rider_release_8153','record_rider_team_exit');  -- 3 x true
--
-- Rollback: database/rollback/9988-academy-release-defer.down.sql
--
-- Refs #9988, #8153

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $migration$
DECLARE
  step record;
  fn regprocedure;
  def text;
BEGIN
  FOR step IN
    SELECT * FROM (VALUES
      (1, 'public.order_rider_release_8153(uuid,uuid,uuid,bigint,jsonb,uuid,timestamptz,integer,uuid[])',
       $q$OR r.is_academy OR coalesce(r.is_retired, false) THEN$q$,
       $q$OR coalesce(r.is_retired, false) THEN -- #9988: ogsaa akademiryttere$q$),
      (2, 'public.order_rider_release_8153(uuid,uuid,uuid,bigint,jsonb,uuid,timestamptz,integer,uuid[])',
       $q$IF coalesce(p_min_riders, 0) > 0 THEN$q$,
       $q$IF coalesce(p_min_riders, 0) > 0 AND NOT r.is_academy THEN$q$),
      (3, 'public.order_rider_release_8153(uuid,uuid,uuid,bigint,jsonb,uuid,timestamptz,integer,uuid[])',
       $q$WHERE p.team_id = p_team_id AND p.status = 'pending';$q$,
       $q$WHERE p.team_id = p_team_id AND p.status = 'pending' AND EXISTS (SELECT 1 FROM public.riders y WHERE y.id = p.rider_id AND y.squad = 'senior' AND NOT y.is_academy);$q$),
      (4, 'public.execute_pending_rider_release_8153(uuid,timestamptz)',
       $q$UPDATE public.riders$q$,
       $q$PERFORM set_config('cz.ownership_actor_type', CASE WHEN p.ordered_by IS NULL THEN '' ELSE 'api' END, true), set_config('cz.ownership_actor_id', coalesce(p.ordered_by::text, ''), true); -- #9988
  UPDATE public.riders$q$),
      (5, 'public.execute_pending_rider_release_8153(uuid,timestamptz)',
       $q$UPDATE public.transfer_listings SET status = 'withdrawn'$q$,
       $q$PERFORM set_config('cz.ownership_actor_type', '', true), set_config('cz.ownership_actor_id', '', true); -- #9988
  UPDATE public.transfer_listings SET status = 'withdrawn'$q$)
    ) AS s(n, sig, old_text, new_text) ORDER BY n
  LOOP
    fn := to_regprocedure(step.sig);
    IF fn IS NULL THEN
      RAISE EXCEPTION '#9988: prerequisite % missing', step.sig;
    END IF;
    def := pg_get_functiondef(fn);
    IF position(step.new_text IN def) > 0 THEN
      CONTINUE;
    END IF;
    IF (length(def) - length(replace(def, step.old_text, ''))) <> length(step.old_text) THEN
      RAISE EXCEPTION '#9988: step % does not match exactly once in %', step.n, step.sig;
    END IF;
    EXECUTE replace(def, step.old_text, step.new_text);
  END LOOP;
END
$migration$;

CREATE OR REPLACE FUNCTION public.record_rider_team_exit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_reason text := NULLIF(current_setting('cz.ownership_reason', true), '');
  -- #9988: hvem frigav ham. Kun kendte typer; alt andet er systemet, som foer.
  v_actor_type text := NULLIF(current_setting('cz.ownership_actor_type', true), '');
  v_actor_id text := NULLIF(current_setting('cz.ownership_actor_id', true), '');
BEGIN
  IF v_reason IS NULL OR v_reason NOT IN ('release', 'retirement', 'admin', 'fair_play_sanction') THEN
    v_reason := CASE WHEN NEW.is_retired IS TRUE THEN 'retirement' ELSE 'release' END;
  END IF;
  IF v_actor_type IS NULL OR v_actor_type NOT IN ('api', 'admin', 'cron', 'migration') THEN
    v_actor_type := 'system';
    v_actor_id := NULL;
  ELSIF v_actor_id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    v_actor_id := NULL;
  END IF;
  BEGIN
    INSERT INTO public.rider_ownership_events(
      rider_id, rider_firstname, rider_lastname, from_team_id, to_team_id, reason, actor_type, actor_id, meta)
    VALUES (NEW.id, NEW.firstname, NEW.lastname, OLD.team_id, NULL, v_reason, v_actor_type, v_actor_id::uuid,
      jsonb_build_object('contract_end_season', OLD.contract_end_season,
                         'contract_length', OLD.contract_length));
  EXCEPTION WHEN OTHERS THEN
    -- Preserve #6504's best-effort policy: audit failures cannot roll back release.
    RAISE WARNING 'record_rider_team_exit: % (rider %)', SQLERRM, NEW.id;
  END;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.record_rider_team_exit() FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
