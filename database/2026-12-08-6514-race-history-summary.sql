-- #6514 trin 2: én målrettet læsning til løbssiden (palmarès-matrix,
-- vindere pr. sæson, mest succesfulde). Erstatter klientens hentning af
-- alle race_results for løbet (Giro della Penisola: 86.903 rækker, ~40 MB,
-- mean 966 ms) med ét svar på ~10-20 KB. Prototype målt på prod
-- (EXPLAIN ANALYZE 8/12) med eksisterende indekser
-- idx_race_results_race_id_rank_id + idx_race_results_rank_dupe_check.
--
-- Kanoniske tal (GAME_INVARIANTS):
--   * kun kørte udgaver (races.status = 'completed')
--   * vinder/podie = gc rank 1-3 efter sidste gc-etape (ikke dagens fører)
--   * etape-top-3 tæller kun result_type 'stage'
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
    SELECT r.id, s.number AS season
    FROM public.races AS r
    JOIN public.seasons AS s ON s.id = r.season_id
    WHERE r.name ILIKE p_name
      AND (p_race_type IS NULL OR r.race_type = p_race_type)
      AND (p_pool IS NULL OR r.league_division_id = p_pool)
      AND r.status = 'completed'
  ), fin AS (
    SELECT rr.race_id, max(rr.stage_number) AS st
    FROM public.race_results AS rr
    JOIN ed ON ed.id = rr.race_id
    WHERE rr.result_type = 'gc' AND rr.rank = 1
    GROUP BY rr.race_id
  ), podium AS (
    SELECT ed.season, rr.race_id, rr.rank, rr.rider_id,
           coalesce(ri.firstname || ' ' || ri.lastname, rr.rider_name) AS name,
           ri.nationality_code AS nat, rr.team_id, rr.team_name
    FROM public.race_results AS rr
    JOIN fin ON fin.race_id = rr.race_id AND rr.stage_number = fin.st
    JOIN ed ON ed.id = rr.race_id
    LEFT JOIN public.riders AS ri ON ri.id = rr.rider_id
    WHERE rr.result_type = 'gc' AND rr.rank <= 3
  ), st AS (
    SELECT ed.season, rr.rider_id, rr.rank,
           coalesce(ri.firstname || ' ' || ri.lastname, rr.rider_name) AS name,
           ri.nationality_code AS nat
    FROM public.race_results AS rr
    JOIN ed ON ed.id = rr.race_id
    LEFT JOIN public.riders AS ri ON ri.id = rr.rider_id
    WHERE rr.result_type = 'stage' AND rr.rank <= 3
  ), per AS (
    SELECT coalesce(rider_id::text, 'n:' || name) AS k, season, max(name) AS name, max(nat) AS nat,
           min(rank) AS gc_rank, 0::bigint AS sw, 0::bigint AS st3
    FROM podium GROUP BY 1, 2
    UNION ALL
    SELECT coalesce(rider_id::text, 'n:' || name), season, max(name), max(nat),
           NULL, count(*) FILTER (WHERE rank = 1), count(*)
    FROM st GROUP BY 1, 2
  ), agg AS (
    SELECT k, season, max(name) AS name, max(nat) AS nat,
           min(gc_rank) AS gc_rank, sum(sw) AS sw, sum(st3) AS st3
    FROM per GROUP BY k, season
  ), palm AS (
    SELECT a.k, max(a.name) AS name, max(a.nat) AS nat,
           count(*) FILTER (WHERE a.gc_rank = 1) AS wins,
           count(*) FILTER (WHERE a.gc_rank <= 3) AS podiums,
           sum(a.sw) AS stage_wins,
           sum(a.st3) AS stage_top3,
           jsonb_agg(jsonb_build_object('season', a.season, 'gc', a.gc_rank, 'stageWins', a.sw)
                     ORDER BY a.season) AS seasons
    FROM agg AS a GROUP BY a.k
  ), pts AS (
    -- Point i alt (alle resultattyper), som den gamle side viste. Kun
    -- raekker med point (~2.100 af ~87.000 for Giro della Penisola).
    SELECT coalesce(rr.rider_id::text, 'n:' || coalesce(ri.firstname || ' ' || ri.lastname, rr.rider_name)) AS k,
           max(coalesce(ri.firstname || ' ' || ri.lastname, rr.rider_name)) AS name,
           max(ri.nationality_code) AS nat,
           sum(rr.points_earned) AS points
    FROM public.race_results AS rr
    JOIN ed ON ed.id = rr.race_id
    LEFT JOIN public.riders AS ri ON ri.id = rr.rider_id
    WHERE rr.points_earned > 0
    GROUP BY 1
  ), riders AS (
    SELECT coalesce(pa.k, pt.k) AS k,
           coalesce(pa.name, pt.name) AS name,
           coalesce(pa.nat, pt.nat) AS nat,
           coalesce(pa.wins, 0) AS wins,
           coalesce(pa.podiums, 0) AS podiums,
           coalesce(pa.stage_wins, 0) AS stage_wins,
           coalesce(pa.stage_top3, 0) AS stage_top3,
           coalesce(pt.points, 0) AS points,
           coalesce(pa.seasons, '[]'::jsonb) AS seasons
    FROM palm AS pa
    FULL JOIN pts AS pt ON pt.k = pa.k
  )
  SELECT jsonb_build_object(
    'editions', coalesce((SELECT jsonb_agg(jsonb_build_object('season', e.season, 'raceId', e.id) ORDER BY e.season DESC) FROM ed AS e), '[]'::jsonb),
    'podiums', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'season', p.season, 'raceId', p.race_id, 'rank', p.rank, 'riderId', p.rider_id,
        'name', p.name, 'nat', p.nat, 'teamId', p.team_id, 'team', p.team_name)
        ORDER BY p.season DESC, p.rank) FROM podium AS p), '[]'::jsonb),
    'riders', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'key', x.k, 'name', x.name, 'nat', x.nat, 'wins', x.wins, 'podiums', x.podiums, 'stageWins', x.stage_wins,
        'stageTop3', x.stage_top3, 'points', x.points, 'seasons', x.seasons)
        ORDER BY x.wins DESC, x.stage_wins DESC, x.podiums DESC, x.stage_top3 DESC, x.points DESC)
      FROM (SELECT * FROM riders ORDER BY wins DESC, stage_wins DESC, podiums DESC, stage_top3 DESC, points DESC LIMIT 25) AS x), '[]'::jsonb)
  );
$$;

REVOKE ALL ON FUNCTION public.race_history_summary(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.race_history_summary(text, text, integer) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
