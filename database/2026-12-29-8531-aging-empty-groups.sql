-- #8531: nattens aldring ventede paa loeb, der aldrig bliver koert.
--
-- Aarsag: apply_due_rider_aging venter, til alle etaper paa den lukkede dato er koert. Lukkede
-- ungdomsgrupper har stadig loeb i kalenderen, men ingen hold, saa loebsplanlaeggeren springer dem
-- over med vilje. Datoen blev derfor aldrig faerdig, og faldet for 28/12 udeblev natten til 29/12.
--
-- Rettelse: spaerren ser bort fra grupper uden hold, med samme regel som loebsplanlaeggeren og
-- saesonskiftet (backend/lib/emptyPoolPolicy.js), baade for den lukkede dato og for, om dagens loeb er
-- begyndt. Et rigtigt loeb, der haenger eller mangler, spaerrer stadig som foer: natten efter sin egen
-- dato. Kroppen er 2026-12-22-8531-gradual-aging.sql uaendret, plus den betingelse de to steder.
--
-- Ingen raekker aendres, og intet falder, naar filen koeres: naeste koersel af cronen indhenter de
-- udeblevne datoer. Idempotent. APPLY IKKE foer merge: auto-migrate.yml applier post-merge (#2642).
-- RAEKKEFOELGE: efter 2026-12-22-8531-gradual-aging.sql. Koeres den igen, skal denne koeres bagefter.
-- ROLLBACK: funktionen fra 2026-12-22-8531-gradual-aging.sql (kun apply_due_rider_aging).
-- VERIFY:   SELECT prosrc LIKE '%junior_league_division_id%' FROM pg_proc
--             WHERE oid='public.apply_due_rider_aging(date,timestamptz,integer,integer)'::regprocedure;
--
-- Refs #8531 #3038.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.apply_due_rider_aging(
  p_close_date date,p_now timestamptz,p_limit integer DEFAULT 100,p_before_season integer DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE
  v_local timestamp:=p_now AT TIME ZONE 'Europe/Copenhagen';
  v_riders uuid[];v_points integer;
BEGIN
  IF p_before_season IS NULL THEN
    IF p_close_date>=v_local::date THEN RAISE EXCEPTION 'Aging falls only after the date has ended'; END IF;
    -- Aldrig mellem to etaper samme dag. Den lukkede dato skal vaere koert faerdig, og er dagens
    -- foerste etape i gang (eller under 10 minutter vaek), venter faldet, til dagens etaper er koert.
    IF EXISTS(
      SELECT 1 FROM public.race_stage_schedule s JOIN public.races r ON r.id=s.race_id
      WHERE s.scheduled_at>=(p_close_date::timestamp AT TIME ZONE 'Europe/Copenhagen')
        AND s.scheduled_at<((v_local::date+1)::timestamp AT TIME ZONE 'Europe/Copenhagen')
        AND r.status IS DISTINCT FROM 'completed' AND COALESCE(r.stages_completed,0)<s.stage_number
        -- #8531 (29/12): et loeb i en gruppe uden hold koeres aldrig. Samme regel som loebsplanlaeggeren
        -- (backend/lib/emptyPoolPolicy.js): et hold taeller i alle sine grupper, et loeb uden gruppe er
        -- aldrig undtaget, og er der slet ingen hold, undtages intet.
        AND (r.league_division_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.teams)
          OR EXISTS(SELECT 1 FROM public.teams t
            WHERE r.league_division_id IN (t.league_division_id,t.u23_league_division_id,t.junior_league_division_id)))
        AND ((s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date=p_close_date
          OR EXISTS(SELECT 1 FROM public.race_stage_schedule b JOIN public.races br ON br.id=b.race_id
            WHERE b.scheduled_at>=(v_local::date::timestamp AT TIME ZONE 'Europe/Copenhagen') AND b.scheduled_at<=p_now+interval '10 minutes'
              -- Dagen begynder heller ikke med et loeb i en gruppe uden hold.
              AND (br.league_division_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.teams)
                OR EXISTS(SELECT 1 FROM public.teams t
                  WHERE br.league_division_id IN (t.league_division_id,t.u23_league_division_id,t.junior_league_division_id)))))
    ) THEN RETURN jsonb_build_object('blocked','stages','riders',0,'points',0); END IF;
  END IF;
  -- Datoens traening afregnes foer faldet. Er den ikke afregnet kl. 06, falder pointet alligevel:
  -- en senere afregning laeser den nye evne, saa intet gaar tabt.
  -- Et holds ryttere falder altid i samme bid (p_limit er loftet over hele hold), saa holdets
  -- traening hoejst afvises én gang pr. koersel og ikke én gang pr. bid. En fri rytter er sit eget hold.
  WITH due AS (
    SELECT DISTINCT p.rider_id,COALESCE(r.team_id,p.rider_id) AS team FROM public.rider_aging_plan p JOIN public.riders r ON r.id=p.rider_id
    WHERE p.applied_at IS NULL AND (p.season_number<p_before_season OR(p_before_season IS NULL AND p.due_date<=p_close_date))
      AND (p_before_season IS NOT NULL OR v_local::time>=time '06:00'
        OR NOT EXISTS(SELECT 1 FROM public.riders r JOIN public.teams t ON t.id=r.team_id WHERE r.id=p.rider_id AND t.is_ai IS NOT TRUE)
        OR EXISTS(SELECT 1 FROM public.training_condition_settlements s WHERE s.rider_id=p.rider_id AND s.tick_date=p_close_date))
  ), sized AS (
    SELECT rider_id,count(*) OVER (ORDER BY team) AS riders_so_far,dense_rank() OVER (ORDER BY team) AS team_no FROM due
  )
  SELECT array_agg(rider_id) INTO v_riders FROM sized WHERE team_no=1 OR riders_so_far<=p_limit;
  IF v_riders IS NULL THEN RETURN jsonb_build_object('riders',0,'points',0); END IF;
  PERFORM id FROM public.riders WHERE id=ANY(v_riders) ORDER BY id FOR UPDATE;
  PERFORM rider_id FROM public.rider_derived_abilities WHERE rider_id=ANY(v_riders) ORDER BY rider_id FOR UPDATE;
  -- Foerst under laasene afgoeres, hvad der mangler: en samtidig koersel har enten gemt det hele eller intet.
  WITH due AS (
    SELECT p.rider_id,p.season_id,p.season_number,p.ability,p.point_no,p.adds_wear,(to_jsonb(a)->>p.ability)::integer AS level,
      row_number() OVER (PARTITION BY p.rider_id,p.ability ORDER BY p.season_number,p.due_date,p.point_no) AS nth
    FROM public.rider_aging_plan p LEFT JOIN public.rider_derived_abilities a ON a.rider_id=p.rider_id
    WHERE p.rider_id=ANY(v_riders) AND p.applied_at IS NULL AND (p.season_number<p_before_season OR(p_before_season IS NULL AND p.due_date<=p_close_date))
  ), marked AS (
    UPDATE public.rider_aging_plan p SET applied_at=p_now,fell=COALESCE(due.nth<=due.level,false)
    FROM due WHERE p.rider_id=due.rider_id AND p.season_id=due.season_id AND p.ability=due.ability AND p.point_no=due.point_no
    RETURNING p.rider_id
  ), per_ability AS (
    SELECT rider_id,ability,max(level) AS level,count(*)::integer AS points,count(*) FILTER (WHERE adds_wear)::integer AS wear
    FROM due WHERE nth<=level GROUP BY rider_id,ability
  ), per_rider AS (
    SELECT rider_id,jsonb_object_agg(ability,points) AS drops,
      jsonb_object_agg(ability,wear) FILTER (WHERE wear>0) AS wear,
      jsonb_agg(jsonb_build_object('ability',ability,'from',level,'to',level-points) ORDER BY ability) AS changes
    FROM per_ability GROUP BY rider_id
  ), fallen AS (
    UPDATE public.rider_derived_abilities a SET
      climbing=GREATEST(0,a.climbing-COALESCE((d.drops->>'climbing')::integer,0)),
      time_trial=GREATEST(0,a.time_trial-COALESCE((d.drops->>'time_trial')::integer,0)),
      flat=GREATEST(0,a.flat-COALESCE((d.drops->>'flat')::integer,0)),
      tempo=GREATEST(0,a.tempo-COALESCE((d.drops->>'tempo')::integer,0)),
      sprint=GREATEST(0,a.sprint-COALESCE((d.drops->>'sprint')::integer,0)),
      acceleration=GREATEST(0,a.acceleration-COALESCE((d.drops->>'acceleration')::integer,0)),
      punch=GREATEST(0,a.punch-COALESCE((d.drops->>'punch')::integer,0)),
      endurance=GREATEST(0,a.endurance-COALESCE((d.drops->>'endurance')::integer,0)),
      recovery=GREATEST(0,a.recovery-COALESCE((d.drops->>'recovery')::integer,0)),
      durability=GREATEST(0,a.durability-COALESCE((d.drops->>'durability')::integer,0)),
      descending=GREATEST(0,a.descending-COALESCE((d.drops->>'descending')::integer,0)),
      cobblestone=GREATEST(0,a.cobblestone-COALESCE((d.drops->>'cobblestone')::integer,0)),
      positioning=GREATEST(0,a.positioning-COALESCE((d.drops->>'positioning')::integer,0)),
      aggression=GREATEST(0,a.aggression-COALESCE((d.drops->>'aggression')::integer,0)),
      tactics=GREATEST(0,a.tactics-COALESCE((d.drops->>'tactics')::integer,0))
    FROM per_rider d WHERE a.rider_id=d.rider_id
    RETURNING a.rider_id,to_jsonb(a)-ARRAY['rider_id','ability_caps','ability_progress','hidden_potential','generated_at','formula_version'] AS abilities
  ), season AS (
    SELECT DISTINCT ON (rider_id) rider_id,season_id,season_number FROM due ORDER BY rider_id,season_number DESC
  ), worn AS (
    INSERT INTO public.rider_wear(rider_id,wear,season_id,updated_at)
      SELECT d.rider_id,d.wear,s.season_id,p_now FROM per_rider d JOIN season s USING(rider_id) WHERE d.wear IS NOT NULL
    ON CONFLICT(rider_id) DO UPDATE SET season_id=EXCLUDED.season_id,updated_at=EXCLUDED.updated_at,
      wear=rider_wear.wear||(SELECT jsonb_object_agg(k,COALESCE((rider_wear.wear->>k)::integer,0)+v::integer) FROM jsonb_each_text(EXCLUDED.wear) AS e(k,v))
    RETURNING 1
  ), receipts AS (
    INSERT INTO public.rider_aging_falls(rider_id,fall_date,season_id,season_number,changes,abilities,created_at)
      SELECT d.rider_id,p_close_date,s.season_id,s.season_number,d.changes,f.abilities,clock_timestamp()
      FROM per_rider d JOIN season s USING(rider_id) JOIN fallen f USING(rider_id)
    ON CONFLICT(rider_id,season_id,fall_date) DO UPDATE SET changes=rider_aging_falls.changes||EXCLUDED.changes,
      abilities=EXCLUDED.abilities,created_at=EXCLUDED.created_at
    RETURNING 1
  )
  SELECT count(*) INTO v_points FROM marked;
  RETURN jsonb_build_object('riders',cardinality(v_riders),'points',v_points);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_due_rider_aging(date,timestamptz,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apply_due_rider_aging(date,timestamptz,integer,integer) TO service_role;

COMMIT;
