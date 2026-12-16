-- #6514 trin 3: data til fanerne Hold og Etapevindere på løbssiden.
-- Egen læse-RPC, som klienten først henter, når en fane åbnes (dirigent
-- 9/12). race_history_summary (#9333) er uændret, så sidevisningen bliver
-- ved én RPC og højst 45 KB. Uden division kan fanernes data alene fylde
-- over 50 KB (Vuelta a los Picos, 36 udgaver), og derfor ligger de her.
--
--   * 'stageWinners': vinderen af hver etape i hver kørt udgave (etapeløb).
--     Kompakt som finals: sæsonen følger af raceId via summary'ens editions,
--     og tomme felter udelades. Holdnavnet er det, der er gemt på resultatet,
--     som i vindertabellen (race_history_summary), med teams.name som reserve
--     (gennemgang 15/12: samme sejr må ikke have to holdnavne på samme side).
--   * 'teams': hvert hold med mindst én top-3 i løbet: samlede sejre, podier,
--     etapesejre, trøjer, holdkonkurrence og udgaver med top-3 (tælles pr.
--     race_id, ikke pr. sæson). Holdnavnet er det nuværende (teams.name), med
--     resultatets navn som reserve, hvis holdet er væk. Resultater uden
--     team_id (AI-hold i de første sæsoner) grupperes på resultatets
--     holdnavn, så summen af sejre altid er antallet af udgaver (dirigent
--     14/12: 4 af 6 er forkert info). teamId er da null.
--
-- Samme kanoniske regler som #9333: kun kørte udgaver, navnet matches som
-- lighed (aldrig som mønster), #7031 (intet ungdomsklassement i U23/junior),
-- og rækker uden både en eksisterende rytter og rider_name springes over.
-- Deterministisk rækkefølge: sidste sorteringsnøgle er altid en unik nøgle.
-- Kun eksisterende indeks (idx_race_results_race_id_rank_id).
-- SECURITY INVOKER: læseren ser kun, hvad RLS allerede tillader.
BEGIN;

CREATE OR REPLACE FUNCTION public.race_history_tabs(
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
  ), sw AS (
    -- Etapevindere: rang 1 pr. etape pr. udgave.
    SELECT ed.season, rr.race_id, rr.stage_number, rr.rider_id,
           coalesce(ri.firstname || ' ' || ri.lastname, rr.rider_name) AS name,
           ri.nationality_code AS nat, rr.team_id,
           coalesce(rr.team_name, t.name) AS team
    FROM public.race_results AS rr
    JOIN ed ON ed.id = rr.race_id AND ed.race_type = 'stage_race'
    LEFT JOIN public.riders AS ri ON ri.id = rr.rider_id
    LEFT JOIN public.teams AS t ON t.id = rr.team_id
    WHERE rr.result_type = 'stage' AND rr.rank = 1
      AND (ri.id IS NOT NULL OR rr.rider_name IS NOT NULL)
  ), tm AS (
    -- Hold med top-3: samme kanoniske regler som rytterne.
    SELECT coalesce(rr.team_id::text, 'n:' || rr.team_name) AS k,
           max(rr.team_id::text) AS team_id,
           coalesce(max(t.name), max(rr.team_name)) AS team,
           count(*) FILTER (WHERE rr.result_type = 'gc' AND rr.rank = 1) AS wins,
           count(*) FILTER (WHERE rr.result_type = 'gc') AS podiums,
           count(*) FILTER (WHERE rr.result_type = 'stage' AND rr.rank = 1 AND ed.race_type = 'stage_race') AS stage_wins,
           count(*) FILTER (WHERE rr.result_type IN ('points', 'mountain', 'young') AND rr.rank = 1) AS jerseys,
           count(*) FILTER (WHERE rr.result_type = 'team' AND rr.rank = 1) AS team_wins,
           count(DISTINCT rr.race_id) AS editions
    FROM public.race_results AS rr
    JOIN ed ON ed.id = rr.race_id
    LEFT JOIN public.teams AS t ON t.id = rr.team_id
    WHERE rr.rank <= 3
      AND (rr.team_id IS NOT NULL OR rr.team_name IS NOT NULL)
      AND rr.result_type IN ('gc', 'stage', 'points', 'mountain', 'young', 'team')
      AND (rr.result_type <> 'young' OR ed.has_youth)
      AND (rr.result_type <> 'stage' OR ed.race_type = 'stage_race')
    GROUP BY 1
  )
  SELECT jsonb_build_object(
    'stageWinners', coalesce((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'raceId', w.race_id, 'stage', w.stage_number, 'riderId', w.rider_id,
        'name', w.name, 'nat', w.nat, 'teamId', w.team_id, 'team', w.team))
        ORDER BY w.season DESC, w.race_id, w.stage_number, w.rider_id, w.name) FROM sw AS w), '[]'::jsonb),
    'teams', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'key', m.k, 'teamId', m.team_id, 'team', m.team, 'wins', m.wins, 'podiums', m.podiums,
        'stageWins', m.stage_wins, 'jerseys', m.jerseys, 'teamWins', m.team_wins, 'editions', m.editions)
        ORDER BY m.wins DESC, m.stage_wins DESC, m.podiums DESC, m.jerseys DESC, m.team, m.k) FROM tm AS m), '[]'::jsonb)
  );
$$;

REVOKE ALL ON FUNCTION public.race_history_tabs(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.race_history_tabs(text, text, integer) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
