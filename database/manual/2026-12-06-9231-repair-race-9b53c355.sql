-- =============================================================================
-- #9231 · Reparation af junior-etapeløb 9b53c355 · MANUAL-ONLY (KØRES IKKE AUTOMATISK)
-- =============================================================================
-- Ejer-gated (rule 38 + "Du kører INTET skrivende i prod uden ejerens go"). Rækkefølge:
--   0. Forudsætning: #9215 og #9231 er merget, og begge migrationer er applied
--      (cancel_reason 'missed_date' findes i races_cancel_reason_check).
--   1. DEL A (dry-run, read-only) køres og læses.
--   2. Ejeren ser løbet LIVE og godkender netop DEL B + C.
--   3. DEL B (backup, én transaktion) og DEL C (apply) køres i den rækkefølge. DEL C nægter,
--      hvis en backup-tabel mangler eller har et andet rækkeantal end live-tabellen (så:
--      DROP SCHEMA IF EXISTS backup_9231 CASCADE og kør DEL B igen), eller hvis en tabel uden for
--      backuppen har fået rækker for løbet.
--   4. DEL C genberegner sæson- og ungdomsstillingen i samme transaktion.
--   5. DEL D (obligatorisk) refresher rangliste-matviews. DEL E verificerer alt.
--
-- Hvad skete der: etape 1 var planlagt 4/12 og blev kørt 5/12 23:35 UTC med et felt, der
-- blev autofyldt ved den sene kørsel. Én startende havde allerede en færdig træningsafregning
-- for 4/12, så etapens belastning kunne aldrig bogføres. Træthedstrinnet fejlede hvert 5. min.
--
-- Løsningen (ejer 6/12, valg A via dirigenten, samme regel som #9205): løbet kunne ikke køres
-- på sin dato, så det behandles som aldrig afholdt. Etape 1's resultater og afledte data
-- fjernes, løbet aflyses med grunden 'missed_date', og holdene i puljen får den sande besked.
-- race_entries og race_entry_days bevares som spor af udtagelsen (som #9205-RPC'en);
-- status 'completed' frigiver bindingerne via status-triggeren.
-- Ikke rørt: rider_condition (træthedstrinnet nåede aldrig at skrive, 0 ledger-rækker; DEL C
-- nægter, hvis etapen gav en styrt-skade eller et udgået, så ingen skade står tilbage fra et
-- løb, der "ikke blev kørt") og
-- training_condition_settlements. Dry-run 6/12 (kun aggregater): 1 af 6 startende har en færdig
-- afregning for 4/12; de 5 andre har ingen, fordi etapen holdt deres dato åben som ventende bevis.
-- Når løbet er aflyst, springer readiness det over (#9205), og træningssweepen afregner de 5 som
-- almindelig træning ved sin næste kørsel for datoen. Det sker ikke i denne fil; DEL E tjekker det.
-- =============================================================================

-- ─── DEL A · DRY-RUN (read-only) ────────────────────────────────────────────
-- Forventet tilstand før apply: status scheduled, stages_completed 1,
-- finalize_state.done = write,standings,enrichment, ingen cancelled_at.
SELECT status, stages_completed, finalize_state, cancelled_at, cancel_reason, prize_paid_at
  FROM public.races WHERE id = '9b53c355-0b03-419d-a33f-57010af47835';

SELECT t, n FROM (
  SELECT 'race_results' t, count(*) n FROM public.race_results WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_simulation_runs', count(*) FROM public.race_simulation_runs WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_simulation_rider_scores (cascader fra runs)', count(*) FROM public.race_simulation_rider_scores
    WHERE run_id IN (SELECT id FROM public.race_simulation_runs WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835') UNION ALL
  SELECT 'race_stage_engine_inputs', count(*) FROM public.race_stage_engine_inputs WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_stage_moments', count(*) FROM public.race_stage_moments WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_stage_passages', count(*) FROM public.race_stage_passages WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_stage_timelines', count(*) FROM public.race_stage_timelines WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_incidents', count(*) FROM public.race_incidents WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_withdrawals', count(*) FROM public.race_withdrawals WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'rider_career_events', count(*) FROM public.rider_career_events WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'rider_reputation_events', count(*) FROM public.rider_reputation_events WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_day_participation', count(*) FROM public.race_day_participation WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'ranking_race_contrib', count(*) FROM public.ranking_race_contrib WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'training_race_loads', count(*) FROM public.training_race_loads WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'finance_transactions', count(*) FROM public.finance_transactions WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_entries (bevares)', count(*) FROM public.race_entries WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_entry_days (bevares)', count(*) FROM public.race_entry_days WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'notifications for løbet', count(*) FROM public.notifications WHERE related_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_incidents med udgået/skade (skal være 0)', count(*) FROM public.race_incidents WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835'
    AND (outcome = 'abandon' OR COALESCE(injury_days, 0) > 0) UNION ALL
  SELECT 'startende med styrt-skade i rider_condition', count(*) FROM public.rider_condition rc
    WHERE rc.injury_cause = 'race_crash' AND rc.rider_id IN (SELECT rider_id FROM public.race_entries WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835') UNION ALL
  SELECT 'board_satisfaction_events (skal være 0)', count(*) FROM public.board_satisfaction_events WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'ranking_team_race_points (skal være 0)', count(*) FROM public.ranking_team_race_points WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_stage_claims (skal være 0)', count(*) FROM public.race_stage_claims WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_notify_outbox (skal være 0)', count(*) FROM public.race_notify_outbox WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'race_tactics_stage_state (skal være 0)', count(*) FROM public.race_tactics_stage_state WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835' UNION ALL
  SELECT 'menneskehold i puljen (beskeder)', count(*) FROM public.teams t JOIN public.races r ON r.id = '9b53c355-0b03-419d-a33f-57010af47835'
    WHERE NOT t.is_ai AND t.user_id IS NOT NULL AND t.junior_league_division_id = r.league_division_id
) x ORDER BY t;

-- ─── DEL B · BACKUP (kun efter ejerens go; én transaktion; idempotent) ──────
-- Alt eller intet: fejler én kopi (fx lock_timeout), findes ingen af tabellerne, og DEL C nægter.
BEGIN;
CREATE SCHEMA IF NOT EXISTS backup_9231;
CREATE TABLE IF NOT EXISTS backup_9231.races AS SELECT * FROM public.races WHERE id = '9b53c355-0b03-419d-a33f-57010af47835';
CREATE TABLE IF NOT EXISTS backup_9231.race_results AS SELECT * FROM public.race_results WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
CREATE TABLE IF NOT EXISTS backup_9231.race_simulation_runs AS SELECT * FROM public.race_simulation_runs WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
-- Slettes via ON DELETE CASCADE fra race_simulation_runs i DEL C (rule 38: backup først).
CREATE TABLE IF NOT EXISTS backup_9231.race_simulation_rider_scores AS SELECT * FROM public.race_simulation_rider_scores
  WHERE run_id IN (SELECT id FROM public.race_simulation_runs WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835');
CREATE TABLE IF NOT EXISTS backup_9231.race_stage_engine_inputs AS SELECT * FROM public.race_stage_engine_inputs WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
CREATE TABLE IF NOT EXISTS backup_9231.race_stage_moments AS SELECT * FROM public.race_stage_moments WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
CREATE TABLE IF NOT EXISTS backup_9231.race_stage_passages AS SELECT * FROM public.race_stage_passages WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
CREATE TABLE IF NOT EXISTS backup_9231.race_stage_timelines AS SELECT * FROM public.race_stage_timelines WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
CREATE TABLE IF NOT EXISTS backup_9231.race_incidents AS SELECT * FROM public.race_incidents WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
CREATE TABLE IF NOT EXISTS backup_9231.race_withdrawals AS SELECT * FROM public.race_withdrawals WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
CREATE TABLE IF NOT EXISTS backup_9231.rider_career_events AS SELECT * FROM public.rider_career_events WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
CREATE TABLE IF NOT EXISTS backup_9231.rider_reputation_events AS SELECT * FROM public.rider_reputation_events WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
CREATE TABLE IF NOT EXISTS backup_9231.race_day_participation AS SELECT * FROM public.race_day_participation WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
CREATE TABLE IF NOT EXISTS backup_9231.ranking_race_contrib AS SELECT * FROM public.ranking_race_contrib WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835';
REVOKE ALL ON ALL TABLES IN SCHEMA backup_9231 FROM PUBLIC, anon, authenticated;
COMMIT;

-- ─── DEL C · APPLY (én transaktion, fail-closed, idempotent) ───────────────
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
DECLARE
  v_race public.races%ROWTYPE;
  v_now timestamptz := now();
  v_tables text[] := ARRAY['races', 'race_results', 'race_simulation_runs', 'race_stage_engine_inputs',
    'race_stage_moments', 'race_stage_passages', 'race_stage_timelines', 'race_incidents', 'race_withdrawals',
    'rider_career_events', 'rider_reputation_events', 'race_day_participation', 'ranking_race_contrib'];
  v_table text;
  v_backup_n bigint;
  v_live_n bigint;
BEGIN
  SELECT * INTO v_race FROM public.races WHERE id = '9b53c355-0b03-419d-a33f-57010af47835' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '9231: race not found'; END IF;
  -- Allerede repareret: no-op.
  IF v_race.cancelled_at IS NOT NULL AND v_race.cancel_reason = 'missed_date' THEN
    RAISE NOTICE '9231: already repaired, nothing to do';
    RETURN;
  END IF;
  -- Kun præcis den tilstand dry-runnet viste. Alt andet: stop og se igen.
  IF v_race.cancelled_at IS NOT NULL OR v_race.status <> 'scheduled' OR v_race.stages_completed <> 1
     OR v_race.finalize_state->>'stage_number' IS DISTINCT FROM '1'
     OR v_race.finalize_state->'done' ? 'fatigue' THEN
    RAISE EXCEPTION '9231: race state changed since the dry-run (status %, completed %, state %)',
      v_race.status, v_race.stages_completed, v_race.finalize_state;
  END IF;
  IF EXISTS (SELECT 1 FROM public.race_results WHERE race_id = v_race.id AND stage_number > 1)
     OR EXISTS (SELECT 1 FROM public.training_race_loads WHERE race_id = v_race.id)
     OR EXISTS (SELECT 1 FROM public.finance_transactions WHERE race_id = v_race.id) THEN
    RAISE EXCEPTION '9231: unexpected stage-2 results, recorded loads or money for this race';
  END IF;
  -- Tabeller, reparationen ikke tager backup af eller sletter i: de skal være tomme for løbet
  -- (dry-run 6/12: 0 i alle fem). Har de fået rækker siden, stop og se igen.
  IF EXISTS (SELECT 1 FROM public.board_satisfaction_events WHERE race_id = v_race.id)
     OR EXISTS (SELECT 1 FROM public.ranking_team_race_points WHERE race_id = v_race.id)
     OR EXISTS (SELECT 1 FROM public.race_stage_claims WHERE race_id = v_race.id)
     OR EXISTS (SELECT 1 FROM public.race_notify_outbox WHERE race_id = v_race.id)
     OR EXISTS (SELECT 1 FROM public.race_tactics_stage_state WHERE race_id = v_race.id) THEN
    RAISE EXCEPTION '9231: board, ranking, claim, notify or tactics rows exist for this race; not covered by the backup, stop and look again';
  END IF;
  -- Ingen skade eller udgået fra etapen: ellers står en skade tilbage fra et løb, der
  -- "ikke blev kørt" (rider_condition slås op via race_incidents). Stop og se igen.
  IF EXISTS (SELECT 1 FROM public.race_incidents WHERE race_id = v_race.id
             AND (outcome = 'abandon' OR COALESCE(injury_days, 0) > 0)) THEN
    RAISE EXCEPTION '9231: stage 1 caused an abandon or injury; restore rider_condition first';
  END IF;
  -- Backup skal være komplet: hver tabel findes og har præcis live-tabellens rækkeantal.
  FOREACH v_table IN ARRAY v_tables LOOP
    IF to_regclass('backup_9231.' || v_table) IS NULL THEN
      RAISE EXCEPTION '9231: backup_9231.% is missing; DROP SCHEMA IF EXISTS backup_9231 CASCADE and rerun DEL B', v_table;
    END IF;
    EXECUTE format('SELECT count(*) FROM backup_9231.%I', v_table) INTO v_backup_n;
    EXECUTE format('SELECT count(*) FROM public.%I WHERE %I = $1', v_table,
                   CASE WHEN v_table = 'races' THEN 'id' ELSE 'race_id' END) INTO v_live_n USING v_race.id;
    IF v_backup_n <> v_live_n THEN
      -- DEL B bruger IF NOT EXISTS: en forældet tabel fyldes aldrig igen af en ny kørsel alene.
      RAISE EXCEPTION '9231: backup_9231.% has % rows, live has %; DROP SCHEMA IF EXISTS backup_9231 CASCADE and rerun DEL B', v_table, v_backup_n, v_live_n;
    END IF;
  END LOOP;
  -- race_simulation_rider_scores har ingen race_id; den slettes via cascade fra runs.
  IF to_regclass('backup_9231.race_simulation_rider_scores') IS NULL THEN
    RAISE EXCEPTION '9231: backup_9231.race_simulation_rider_scores is missing; DROP SCHEMA IF EXISTS backup_9231 CASCADE and rerun DEL B';
  END IF;
  SELECT count(*) INTO v_backup_n FROM backup_9231.race_simulation_rider_scores;
  SELECT count(*) INTO v_live_n FROM public.race_simulation_rider_scores
   WHERE run_id IN (SELECT id FROM public.race_simulation_runs WHERE race_id = v_race.id);
  IF v_backup_n <> v_live_n THEN
    RAISE EXCEPTION '9231: backup_9231.race_simulation_rider_scores has % rows, live has %; DROP SCHEMA IF EXISTS backup_9231 CASCADE and rerun DEL B', v_backup_n, v_live_n;
  END IF;

  DELETE FROM public.race_results WHERE race_id = v_race.id;
  DELETE FROM public.race_simulation_runs WHERE race_id = v_race.id;
  DELETE FROM public.race_stage_engine_inputs WHERE race_id = v_race.id;
  DELETE FROM public.race_stage_moments WHERE race_id = v_race.id;
  DELETE FROM public.race_stage_passages WHERE race_id = v_race.id;
  DELETE FROM public.race_stage_timelines WHERE race_id = v_race.id;
  DELETE FROM public.race_incidents WHERE race_id = v_race.id;
  DELETE FROM public.race_withdrawals WHERE race_id = v_race.id;
  DELETE FROM public.rider_career_events WHERE race_id = v_race.id;
  DELETE FROM public.rider_reputation_events WHERE race_id = v_race.id;
  DELETE FROM public.race_day_participation WHERE race_id = v_race.id;
  -- #9262: FEJL, kopier ikke. Linjen herunder gjorde ranglisten forkert (processoren kunne ikke
  -- traekke bidragene fra) og afvises nu af DB-vagten. Se database/templates/manual-repair-script.md.
  DELETE FROM public.ranking_race_contrib WHERE race_id = v_race.id;

  UPDATE public.races
     SET status = 'completed', stages_completed = 0, finalize_state = NULL, finalize_updated_at = NULL,
         cancelled_at = v_now, cancel_reason = 'missed_date', prize_paid_at = COALESCE(prize_paid_at, v_now)
   WHERE id = v_race.id;

  -- Den sande besked til menneskeholdene i puljen (som motorens notifyRaceCancelled, #9231-teksten).
  INSERT INTO public.notifications (user_id, type, title, message, related_id, metadata)
  SELECT t.user_id, 'selection_warning', 'Race cancelled',
         v_race.name || ' was cancelled: it could not be ridden on its date. Your riders train as normal instead.',
         v_race.id,
         jsonb_build_object('raceId', v_race.id, 'titleCode', 'notif.raceCancelledMissedDate.title', 'titleParams', '{}'::jsonb,
                            'messageCode', 'notif.raceCancelledMissedDate.message', 'messageParams', jsonb_build_object('race', v_race.name))
    FROM public.teams t
   WHERE NOT t.is_ai AND t.user_id IS NOT NULL AND t.junior_league_division_id = v_race.league_division_id
     AND NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.user_id = t.user_id AND n.related_id = v_race.id
                     AND n.metadata->>'messageCode' = 'notif.raceCancelledMissedDate.message');

  -- Stillingen uden etape 1 (standings-trinnet var kørt): i samme transaktion, så
  -- "ingen resultater, point eller præmiepenge" er sandt i det øjeblik, løbet er aflyst.
  -- Uden en JWT er auth.role() NULL i en ren SQL-session, og RPC'erne kaster 'forbidden'.
  -- Kun for denne transaktion (is_local = true).
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM public.recompute_season_standings(v_race.season_id);
  IF v_race.squad IS DISTINCT FROM 'senior' THEN
    PERFORM public.recompute_youth_season_standings(v_race.season_id, v_race.squad);
  END IF;
END $$;
COMMIT;

-- ─── DEL D · RANGLISTER (obligatorisk, straks efter DEL C) ─────────────────
-- ranking_race_contrib er ryddet; matviews læser den først efter refresh.
SELECT public.refresh_rider_rankings_mv();
SELECT public.refresh_team_standings_ext_mv();
SELECT public.refresh_team_race_points_mv();
SELECT public.refresh_global_rank_mv();
SELECT public.refresh_youth_rider_rankings_mv();

-- ─── DEL E · VERIFIKATION (read-only) ───────────────────────────────────────
SELECT status, stages_completed, finalize_state, cancel_reason, cancelled_at IS NOT NULL AS cancelled
  FROM public.races WHERE id = '9b53c355-0b03-419d-a33f-57010af47835';
SELECT (SELECT count(*) FROM public.race_results WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835') AS results_left,
       (SELECT count(*) FROM public.race_simulation_runs WHERE race_id = '9b53c355-0b03-419d-a33f-57010af47835') AS runs_left,
       (SELECT count(*) FROM public.notifications WHERE related_id = '9b53c355-0b03-419d-a33f-57010af47835'
          AND metadata->>'messageCode' = 'notif.raceCancelledMissedDate.message') AS messages_sent;

-- Stillingen er genberegnet efter aflysningen (alle rækker i puljen er nyere end cancelled_at):
SELECT count(*) FILTER (WHERE ys.updated_at < r.cancelled_at) AS stale_youth_rows, count(*) AS youth_rows
  FROM public.youth_season_standings ys
  JOIN public.races r ON r.id = '9b53c355-0b03-419d-a33f-57010af47835'
 WHERE ys.season_id = r.season_id AND ys.squad = r.squad AND ys.league_division_id = r.league_division_id;
-- Træningen for 4/12: de startende uden afregning afregnes af træningssweepen ved dens næste
-- kørsel for datoen (løbet er aflyst = intet bevis at vente på). Kør igen efter næste sweep;
-- forventet 0 uden afregning. Står de der stadig, meld det til drift (afregningen kører ikke).
SELECT count(*) FILTER (WHERE s.rider_id IS NULL) AS starters_without_settlement, count(*) AS starters
  FROM public.race_entries e
  LEFT JOIN public.training_condition_settlements s ON s.rider_id = e.rider_id AND s.tick_date = '2026-12-04'
 WHERE e.race_id = '9b53c355-0b03-419d-a33f-57010af47835';
--
-- ROLLBACK (kun ved fejl, ejer-gated): genindsæt fra backup_9231.* og gendan races-rækken:
--   INSERT INTO public.race_results SELECT * FROM backup_9231.race_results; (osv. pr. tabel;
--   race_simulation_runs før race_simulation_rider_scores)
--   Kør derefter recompute-kaldene fra DEL C og refresh fra DEL D igen.
--   UPDATE public.races r SET status=b.status, stages_completed=b.stages_completed, finalize_state=b.finalize_state,
--     finalize_updated_at=b.finalize_updated_at, cancelled_at=NULL, cancel_reason=NULL, prize_paid_at=b.prize_paid_at
--     FROM backup_9231.races b WHERE r.id=b.id;
--   DELETE FROM public.notifications WHERE related_id='9b53c355-0b03-419d-a33f-57010af47835'
--     AND metadata->>'messageCode'='notif.raceCancelledMissedDate.message';
