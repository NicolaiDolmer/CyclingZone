-- #6514 trin 2: én målrettet læsning til løbssiden (rekordlinje,
-- palmarès-matrix, vindere pr. sæson, mest succesfulde). Erstatter
-- klientens hentning af alle race_results for løbet (Giro della Penisola:
-- 86.903 rækker, ~40 MB, mean 966 ms) med ét svar på ~10 KB. Kroppen er
-- målt read-only på prod 8/12 med eksisterende indekser.
--
-- Kanoniske tal (GAME_INVARIANTS):
--   * kun kørte udgaver (races.status = 'completed')
--   * 'gc', 'points', 'mountain', 'young' er altid den ENDELIGE stilling
--     (dagens stilling hedder 'leader', 'points_day', ...), så podie og
--     trøjer læses direkte uden etapefilter
--   * etapesejre/etape-top-3 tæller kun result_type 'stage' i etapeløb
--   * #7031: intet ungdomsklassement i U23-/juniorløb, heller ikke i ældre
--     udgaver (samme regel som frontend/src/lib/youthClassification.ts)
-- Review 9/12:
--   * p_name matches som lighed (uden store/små bogstaver), aldrig som
--     mønster: '%' og '_' er bogstaver, så '%' læser ikke alle løb
--   * rækker uden navn (hverken en eksisterende rytter eller rider_name)
--     springes over: ingen NULL-nøgle og intet tomt navn
--   * sortering har en sidste nøgle (race_id/rytternøgle), så samme kald
--     giver samme rækkefølge, også ved lighed på plads 25
--   * tal grupperes pr. udgave (race_id), ikke pr. sæson: to udgaver i samme
--     sæson i hver sin division (p_pool NULL) tæller som to
-- SECURITY INVOKER: læseren ser kun, hvad RLS allerede tillader.
BEGIN;

CREATE OR REPLACE FUNCTION public.race_history_summary(
  p_name text,
  p_race_type text DEFAULT NULL,
  p_pool integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
  WITH ed AS (
    SELECT r.id, r.race_type, s.number AS season,
           coalesce(r.squad, '') NOT IN ('u23', 'junior') AS has_youth
    FROM public.races AS r
    JOIN public.seasons AS s ON s.id = r.season_id
    WHERE lower(r.name) = lower(p_name)
      AND (p_race_type IS NULL OR r.race_type = p_race_type)
      AND (p_pool IS NULL OR r.league_division_id = p_pool)
      AND r.status = 'completed'
  ), fin AS (
    -- Endelig stilling: podie (gc 1-3) og trøjevindere (rang 1).
    SELECT ed.season, rr.race_id, rr.result_type, rr.rank, rr.rider_id,
           coalesce(ri.firstname || ' ' || ri.lastname, rr.rider_name) AS name,
           ri.nationality_code AS nat, rr.team_id, rr.team_name
    FROM public.race_results AS rr
    JOIN ed ON ed.id = rr.race_id
    LEFT JOIN public.riders AS ri ON ri.id = rr.rider_id
    WHERE ((rr.result_type = 'gc' AND rr.rank <= 3)
       OR (rr.result_type IN ('points', 'mountain') AND rr.rank = 1)
       OR (rr.result_type = 'young' AND rr.rank = 1 AND ed.has_youth))
      AND (ri.id IS NOT NULL OR rr.rider_name IS NOT NULL)
  ), st AS (
    SELECT ed.season, rr.race_id, rr.rider_id, rr.rank,
           coalesce(ri.firstname || ' ' || ri.lastname, rr.rider_name) AS name,
           ri.nationality_code AS nat
    FROM public.race_results AS rr
    JOIN ed ON ed.id = rr.race_id AND ed.race_type = 'stage_race'
    LEFT JOIN public.riders AS ri ON ri.id = rr.rider_id
    WHERE rr.result_type = 'stage' AND rr.rank <= 3
      AND (ri.id IS NOT NULL OR rr.rider_name IS NOT NULL)
  ), per AS (
    -- Pr. udgave (race_id): to udgaver i samme sæson tæller hver for sig.
    SELECT coalesce(rider_id::text, 'n:' || name) AS k, race_id, max(season) AS season, max(name) AS name, max(nat) AS nat,
           min(rank) FILTER (WHERE result_type = 'gc') AS gc_rank,
           count(*) FILTER (WHERE result_type <> 'gc') AS jerseys,
           0::bigint AS sw, 0::bigint AS st3
    FROM fin GROUP BY 1, 2
    UNION ALL
    SELECT coalesce(rider_id::text, 'n:' || name), race_id, max(season), max(name), max(nat),
           NULL, 0, count(*) FILTER (WHERE rank = 1), count(*)
    FROM st GROUP BY 1, 2
  ), agg AS (
    SELECT k, race_id, max(season) AS season, max(name) AS name, max(nat) AS nat, min(gc_rank) AS gc_rank,
           sum(jerseys) AS jerseys, sum(sw) AS sw, sum(st3) AS st3
    FROM per GROUP BY k, race_id
  ), palm AS (
    SELECT a.k, max(a.name) AS name, max(a.nat) AS nat,
           count(*) FILTER (WHERE a.gc_rank = 1) AS wins,
           count(*) FILTER (WHERE a.gc_rank <= 3) AS podiums,
           sum(a.jerseys) AS jerseys,
           sum(a.sw) AS stage_wins,
           sum(a.st3) AS stage_top3,
           jsonb_agg(jsonb_build_object('season', a.season, 'raceId', a.race_id, 'gc', a.gc_rank, 'stageWins', a.sw)
                     ORDER BY a.season, a.race_id) AS seasons
    FROM agg AS a GROUP BY a.k
  ), pts AS (
    -- Point i alt (alle resultattyper), som den gamle side viste. Kun
    -- rækker med point (~2.100 af ~87.000 for Giro della Penisola).
    SELECT coalesce(rr.rider_id::text, 'n:' || coalesce(ri.firstname || ' ' || ri.lastname, rr.rider_name)) AS k,
           max(coalesce(ri.firstname || ' ' || ri.lastname, rr.rider_name)) AS name,
           max(ri.nationality_code) AS nat,
           sum(rr.points_earned) AS points
    FROM public.race_results AS rr
    JOIN ed ON ed.id = rr.race_id
    LEFT JOIN public.riders AS ri ON ri.id = rr.rider_id
    WHERE rr.points_earned > 0
      AND (ed.has_youth OR rr.result_type NOT IN ('young', 'young_day'))
      AND (ri.id IS NOT NULL OR rr.rider_name IS NOT NULL)
    GROUP BY 1
  ), riders AS (
    SELECT coalesce(pa.k, pt.k) AS k,
           coalesce(pa.name, pt.name) AS name,
           coalesce(pa.nat, pt.nat) AS nat,
           coalesce(pa.wins, 0) AS wins,
           coalesce(pa.podiums, 0) AS podiums,
           coalesce(pa.jerseys, 0) AS jerseys,
           coalesce(pa.stage_wins, 0) AS stage_wins,
           coalesce(pa.stage_top3, 0) AS stage_top3,
           coalesce(pt.points, 0) AS points,
           coalesce(pa.seasons, '[]'::jsonb) AS seasons
    FROM palm AS pa
    FULL JOIN pts AS pt ON pt.k = pa.k
  ), rider_json AS (
    SELECT r.*, jsonb_build_object(
        'key', r.k, 'name', r.name, 'nat', r.nat, 'wins', r.wins, 'podiums', r.podiums,
        'jerseys', r.jerseys, 'stageWins', r.stage_wins, 'stageTop3', r.stage_top3,
        'points', r.points, 'seasons', r.seasons) AS j
    FROM riders AS r
  )
  SELECT jsonb_build_object(
    'editions', coalesce((SELECT jsonb_agg(jsonb_build_object('season', e.season, 'raceId', e.id) ORDER BY e.season DESC, e.id) FROM ed AS e), '[]'::jsonb),
    -- Kompakt (review 9/12: <=50 KB også uden division, 36 udgaver): sæson
    -- følger af raceId via editions, og hold vises kun for vinderen. Tomme
    -- felter udelades; klienten (normalizeSummary) sætter dem til null.
    'finals', coalesce((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'raceId', f.race_id, 'type', f.result_type, 'rank', f.rank,
        'riderId', f.rider_id, 'name', f.name, 'nat', f.nat,
        'teamId', CASE WHEN f.result_type = 'gc' AND f.rank = 1 THEN f.team_id END,
        'team', CASE WHEN f.result_type = 'gc' AND f.rank = 1 THEN f.team_name END))
        ORDER BY f.season DESC, f.race_id, f.result_type, f.rank) FROM fin AS f), '[]'::jsonb),
    -- Mest succesfulde: top 25 efter sejre, etapesejre, podier, etape-top-3, point.
    'riders', coalesce((SELECT jsonb_agg(x.j ORDER BY x.wins DESC, x.stage_wins DESC, x.podiums DESC, x.stage_top3 DESC, x.points DESC, x.k)
      FROM (SELECT * FROM rider_json ORDER BY wins DESC, stage_wins DESC, podiums DESC, stage_top3 DESC, points DESC, k LIMIT 25) AS x), '[]'::jsonb),
    -- Rekord for flest etapesejre, uafhængigt af top 25 (alle med flest).
    'stageWinRecord', coalesce((SELECT jsonb_agg(x.j ORDER BY x.name, x.k)
      FROM rider_json AS x
      WHERE x.stage_wins > 0 AND x.stage_wins = (SELECT max(stage_wins) FROM riders)), '[]'::jsonb)
  );
$$;

REVOKE ALL ON FUNCTION public.race_history_summary(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.race_history_summary(text, text, integer) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
