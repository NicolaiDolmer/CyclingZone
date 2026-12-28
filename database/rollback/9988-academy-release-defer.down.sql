-- #9988: vejen tilbage for 2026-12-31-9988-academy-release-defer.sql og
-- 2026-12-31-9988-paid-release-actor.sql.
--
-- Koeres KUN i haanden, og foerst naar backenden er rullet tilbage. Funktionerne bliver igen
-- ord for ord som foer. Ryttere, der allerede venter paa loebets slut, roeres ikke: udfoerelsen
-- frigiver ogsaa en akademirytter med den gamle udgave. Filen ligger uden for auto-migrate
-- (database/2026-*.sql) og er idempotent.
--
-- Skal rettelsen ud igen senere: koer de to migrationer i haanden, foer serveren rulles frem.
-- auto-migrate springer dem over, fordi navnene stadig staar i schema_migrations.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $rollback$
DECLARE
  step record;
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
  UPDATE public.transfer_listings SET status = 'withdrawn'$q$),
      (6, 'public.auto_accept_release_paid_2176(uuid,uuid,integer,uuid[],boolean,bigint,jsonb)',
       $q$IF p_academy THEN$q$,
       $q$PERFORM set_config('cz.ownership_actor_type',coalesce(p_finance_payload->>'actor_type',''),true),set_config('cz.ownership_actor_id',coalesce(p_finance_payload->>'actor_id',''),true); -- #9988
 IF p_academy THEN$q$),
      (7, 'public.auto_accept_release_paid_2176(uuid,uuid,integer,uuid[],boolean,bigint,jsonb)',
       $q$IF v_result->>'status' IS DISTINCT FROM 'released' THEN$q$,
       $q$PERFORM set_config('cz.ownership_actor_type','',true),set_config('cz.ownership_actor_id','',true); -- #9988
 IF v_result->>'status' IS DISTINCT FROM 'released' THEN$q$)
    ) AS s(n, sig, old_text, new_text) ORDER BY n
  LOOP
    def := pg_get_functiondef(step.sig::regprocedure);
    IF position(step.new_text IN def) > 0 THEN
      EXECUTE replace(def, step.new_text, step.old_text);
    END IF;
  END LOOP;
END
$rollback$;

-- Som i 2026-12-04-9117-fair-play-sanction-reason.sql.
CREATE OR REPLACE FUNCTION public.record_rider_team_exit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_reason text := NULLIF(current_setting('cz.ownership_reason', true), '');
BEGIN
  IF v_reason IS NULL OR v_reason NOT IN ('release', 'retirement', 'admin', 'fair_play_sanction') THEN
    v_reason := CASE WHEN NEW.is_retired IS TRUE THEN 'retirement' ELSE 'release' END;
  END IF;
  BEGIN
    INSERT INTO public.rider_ownership_events(
      rider_id, rider_firstname, rider_lastname, from_team_id, to_team_id, reason, actor_type, meta)
    VALUES (NEW.id, NEW.firstname, NEW.lastname, OLD.team_id, NULL, v_reason, 'system',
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
