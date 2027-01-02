-- #7982 · Træn nu: dagens etaper slås op én gang for hele holdet, ikke én gang pr. rytter.
--
-- Additiv og idempotent (kun CREATE OR REPLACE). Køres post-merge af auto-migrate; kan køres igen.
--
-- Baggrund: freeze_train_now_date_entries fryser, hvilke løbspladser hver rytter har på datoen.
-- Den gamle udgave (2026-11-09-7737-train-now-instant) fandt datoens etaper forfra for hver
-- rytter: hele sæsonens løb blev læst, og hver startliste blev pakket ud, én gang pr. rytter.
-- Her findes datoens etaper og deres startlister én gang, og rytterne slås op i dem.
--
-- Uændret: signatur, rettigheder, låse og deres rækkefølge (hold, rytter-nøgler, låserækker i
-- rytter-rækkefølge), at en allerede frosset rytter aldrig røres, de samme fejl, og svaret.
-- Reglen pr. rytter og etape er den samme: er startlisten gyldig, bestemmer den; ellers bestemmer
-- udtagelsen. En etape, hvis løbsbelastning er skrevet, og som er afgjort, er ikke en åben plads.
-- Datoen er et tidsrum på scheduled_at (dansk døgn), så indekset på scheduled_at kan bruges.
-- Opslagene pr. rytter er skalare underforespørgsler, så planlæggeren ikke kan gøre dem til en
-- gennemlæsning af hele tabellen (samme greb som 2026-11-13-7982).

-- #6342: fail fast instead of queueing behind live traffic. Safe to re-trigger.
SET lock_timeout = '3s';

BEGIN;
CREATE OR REPLACE FUNCTION public.freeze_train_now_date_entries(
  p_team_id uuid,p_season_id uuid,p_tick_date date,p_rider_ids uuid[],p_now timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE v_work public.training_date_work%ROWTYPE; v_rider uuid; v_frozen boolean; v_open uuid[]:='{}';
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_team_id::text));
  SELECT * INTO STRICT v_work FROM public.training_date_work
    WHERE team_id=p_team_id AND season_id=p_season_id AND tick_date=p_tick_date;
  IF p_now IS NULL OR p_rider_ids IS NULL OR EXISTS(
    SELECT 1 FROM unnest(p_rider_ids) id WHERE NOT id=ANY(v_work.expected_rider_ids)
  ) THEN RAISE EXCEPTION 'Registered date roster required'; END IF;
  FOR v_rider IN SELECT DISTINCT id FROM unnest(p_rider_ids) id ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('train-now-entry-rider:'||v_rider::text,0));
  END LOOP;
  FOR v_rider IN SELECT DISTINCT id FROM unnest(p_rider_ids) id ORDER BY 1 LOOP
    SELECT instant_entry_snapshot IS NOT NULL INTO v_frozen FROM public.training_train_now_locks
      WHERE rider_id=v_rider AND tick_date=p_tick_date AND team_id=p_team_id AND season_id=p_season_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Registered press rider required'; END IF;
    -- The first freeze decides; a retry never changes it.
    IF NOT v_frozen THEN v_open:=v_open||v_rider; END IF;
  END LOOP;
  IF cardinality(v_open)>0 THEN
    WITH stages AS MATERIALIZED (
      SELECT s.race_id,s.stage_number,s.game_day,r.stages_completed,r.finalize_state,r.race_type,run.entrant_snapshot,
        -- Valid = an array where every entry names a rider. Anything else falls back to the entries.
        COALESCE(jsonb_typeof(run.entrant_snapshot)='array' AND NOT EXISTS(
          SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(run.entrant_snapshot)='array' THEN run.entrant_snapshot ELSE '[]'::jsonb END) x
          WHERE (CASE jsonb_typeof(x)
            WHEN 'string' THEN length(x#>>'{}')>0
            WHEN 'object' THEN jsonb_typeof(x->'rider_id')='string' AND length(x->>'rider_id')>0 ELSE false END) IS NOT TRUE),false) AS has_start_list
      FROM public.race_stage_schedule s JOIN public.races r ON r.id=s.race_id
      LEFT JOIN public.race_simulation_runs run ON run.race_id=s.race_id AND run.stage_number=s.stage_number
      WHERE r.season_id=p_season_id
        AND s.scheduled_at>=(p_tick_date::timestamp AT TIME ZONE 'Europe/Copenhagen')
        AND s.scheduled_at<((p_tick_date+1)::timestamp AT TIME ZONE 'Europe/Copenhagen')
    ), starters AS MATERIALIZED (
      SELECT DISTINCT s.race_id,s.stage_number,COALESCE(x->>'rider_id',x#>>'{}') AS rider_key
      FROM stages s CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN s.has_start_list THEN s.entrant_snapshot ELSE '[]'::jsonb END) x
    ), bound AS MATERIALIZED (
      SELECT o.rider_id,s.race_id,s.stage_number,s.game_day,s.stages_completed,s.finalize_state,s.race_type
      FROM unnest(v_open) o(rider_id) JOIN starters t ON t.rider_key=o.rider_id::text
      JOIN stages s ON s.race_id=t.race_id AND s.stage_number=t.stage_number
      UNION ALL
      SELECT o.rider_id,s.race_id,s.stage_number,s.game_day,s.stages_completed,s.finalize_state,s.race_type
      FROM unnest(v_open) o(rider_id) CROSS JOIN stages s
      WHERE NOT s.has_start_list
        AND COALESCE((SELECT true FROM public.race_entries e WHERE e.race_id=s.race_id AND e.rider_id=o.rider_id LIMIT 1),false)
    ), slots AS MATERIALIZED (
      SELECT b.rider_id,jsonb_agg(jsonb_build_object('raceId',b.race_id,'stageNumber',b.stage_number,'gameDay',b.game_day)
        ORDER BY b.game_day,b.race_id,b.stage_number) AS list
      FROM bound b
      WHERE NOT (COALESCE((SELECT true FROM public.training_race_loads l WHERE l.race_id=b.race_id AND l.stage_number=b.stage_number AND l.rider_id=b.rider_id LIMIT 1),false)
        AND ((b.stages_completed>=b.stage_number AND b.finalize_state IS NULL)
          OR COALESCE((SELECT true FROM public.race_results z WHERE z.race_id=b.race_id AND z.stage_number=b.stage_number AND z.rider_id=b.rider_id
            AND (z.result_type='stage' OR (b.race_type='single' AND z.result_type='gc')) LIMIT 1),false)
          OR COALESCE((SELECT true FROM public.race_incidents i WHERE i.race_id=b.race_id AND i.stage_number=b.stage_number AND i.rider_id=b.rider_id
            AND i.outcome='abandon' LIMIT 1),false)))
      GROUP BY b.rider_id
    ), frozen AS MATERIALIZED (
      SELECT o.rider_id,jsonb_build_object(
        'raceIds',COALESCE((SELECT jsonb_agg(e.race_id ORDER BY e.race_id) FROM public.race_entries e WHERE e.rider_id=o.rider_id),'[]'::jsonb),
        'slots',COALESCE(s.list,'[]'::jsonb)) AS snapshot
      FROM unnest(v_open) o(rider_id) LEFT JOIN slots s ON s.rider_id=o.rider_id
    )
    UPDATE public.training_train_now_locks l SET instant_entry_snapshot=f.snapshot,instant_game_days=v_work.game_days
      FROM frozen f WHERE l.rider_id=f.rider_id AND l.tick_date=p_tick_date AND l.team_id=p_team_id;
  END IF;
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('rider_id',l.rider_id,'slots',l.instant_entry_snapshot->'slots') ORDER BY l.rider_id),'[]'::jsonb)
    FROM public.training_train_now_locks l WHERE l.team_id=p_team_id AND l.season_id=p_season_id AND l.tick_date=p_tick_date AND l.rider_id=ANY(p_rider_ids));
END;
$$;

REVOKE ALL ON FUNCTION public.freeze_train_now_date_entries(uuid,uuid,date,uuid[],timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.freeze_train_now_date_entries(uuid,uuid,date,uuid[],timestamptz) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
RESET lock_timeout;

-- Post-verify (efter auto-migrate):
--   SELECT md5(prosrc), count(*) OVER () FROM pg_proc WHERE proname = 'freeze_train_now_date_entries';
--   -- forventet: én udgave, med fingeraftrykket fra PR-teksten.
