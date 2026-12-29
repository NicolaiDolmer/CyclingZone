-- #9988 · En frigivelse, der sker straks, staar med den manager, der frigav ham.
--
-- Problemet: triggeren record_rider_team_exit skriver ejerskabshaendelsen og kendte ikke
-- aktoeren, saa managerens egen frigivelse stod som 'system'. auto_accept_release_paid_2176
-- faar allerede aktoeren i betalingens revisionsdata (p_finance_payload.actor_type/actor_id).
-- Den lægges nu i cz.ownership_actor_type/_id, foer rytteren forlader holdet, og nulstilles
-- bagefter. Triggeren laeser den i 2026-12-31-9988-academy-release-defer.sql. Uden den er
-- denne fil uden virkning.
--
-- Egen fil, fordi auto_accept_release_paid_2176 er en af de fem funktioner, som
-- marketAtomicPayments2176.pglite.test.js afspiller alle senere migrationer paa.
--
-- Rettes paa stedet ud fra pg_get_functiondef (som #8015 og #2176): hvert stykke skal findes
-- praecis een gang, ellers stopper transaktionen. Penge, laase, tjek, signatur og
-- rettigheder er uaendrede.
--
-- ADDITIV OG IDEMPOTENT. Applies post-merge af auto-migrate.yml (#2642). Ingen data roeres.
--
-- POST-VERIFY (read-only):
--   SELECT prosrc LIKE '%#9988%' AS ok FROM pg_proc WHERE proname = 'auto_accept_release_paid_2176';  -- true
--
-- Rollback: database/rollback/9988-academy-release-defer.down.sql
--
-- Refs #9988

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $migration$
DECLARE
  step record;
  fn regprocedure := to_regprocedure('public.auto_accept_release_paid_2176(uuid,uuid,integer,uuid[],boolean,bigint,jsonb)');
  def text;
BEGIN
  IF fn IS NULL THEN
    RAISE EXCEPTION '#9988: auto_accept_release_paid_2176 missing';
  END IF;
  FOR step IN
    SELECT * FROM (VALUES
      (1, $q$IF p_academy THEN$q$,
       $q$PERFORM set_config('cz.ownership_actor_type',coalesce(p_finance_payload->>'actor_type',''),true),set_config('cz.ownership_actor_id',coalesce(p_finance_payload->>'actor_id',''),true); -- #9988
 IF p_academy THEN$q$),
      (2, $q$IF v_result->>'status' IS DISTINCT FROM 'released' THEN$q$,
       $q$PERFORM set_config('cz.ownership_actor_type','',true),set_config('cz.ownership_actor_id','',true); -- #9988
 IF v_result->>'status' IS DISTINCT FROM 'released' THEN$q$)
    ) AS s(n, old_text, new_text) ORDER BY n
  LOOP
    def := pg_get_functiondef(fn);
    IF position(step.new_text IN def) > 0 THEN
      CONTINUE;
    END IF;
    IF (length(def) - length(replace(def, step.old_text, ''))) <> length(step.old_text) THEN
      RAISE EXCEPTION '#9988: step % does not match exactly once', step.n;
    END IF;
    EXECUTE replace(def, step.old_text, step.new_text);
  END LOOP;
END
$migration$;

COMMIT;
