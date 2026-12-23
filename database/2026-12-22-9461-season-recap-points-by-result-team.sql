-- #9461 · get_season_recap: rigtige point pr. løb, og præmier på det hold rytteren kørte for
--
-- PROBLEM (målt read-only i prod 22/12-2026, sæson 6): "Dit holds pointudvikling" på
-- /seasons viste præmiepenge, ikke point. team_race_prize lagde desuden pengene på
-- rytterens NUVÆRENDE hold (riders.team_id), så hold der har købt eller solgt ryttere
-- fik en forkert sum, både på grafen og på kortet med sæsonens præmiekonge.
--
-- RETTELSE: beløb og point samles pr. (løb, rr.team_id), dvs. holdet på resultat-
-- tidspunktet, som team_classic_wins allerede gør. Ny nøgle team_race_points med samme
-- form som team_race_prize. Alle andre CTE'er og nøgler er uændrede.
--
-- MÅLT (prod, read-only, 22/12): summen af points_earned pr. rr.team_id er lig
-- season_standings.total_points for samtlige menneskehold i sæson 2-6. I sæson 1 afviger
-- ét hold (37 point): stillingen falder tilbage til rytterens hold, når resultatet mangler
-- et hold. Det gør recappen ikke, for det er netop det fald, der gav forkerte præmier.
--
-- Ingen data ændres. IDEMPOTENT: CREATE OR REPLACE, som bevarer ACL.
-- Rollback: kør CREATE OR REPLACE-blokken fra 2026-12-19-9056-season-recap-race-first.sql.

CREATE OR REPLACE FUNCTION public.get_season_recap(p_season_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH team_race_totals AS (
    -- #9461: holdet på resultattidspunktet (rr.team_id), ikke rytterens nuværende
    -- hold. Holdresultater uden rytter tæller med, som i season_standings.
    SELECT rr.race_id,
           rr.team_id,
           SUM(rr.prize_money)::bigint AS prize,
           SUM(rr.points_earned)::bigint AS points
    FROM race_results rr
    JOIN teams t ON t.id = rr.team_id
    WHERE rr.race_id = ANY (ARRAY(  -- #9056: start i sæsonens løb, ikke i rytterne
            SELECT r.id FROM races r
            WHERE r.season_id = p_season_id
              AND r.squad = 'senior'  -- #5535: kun seniorløb i sæson-recap
          ))
      AND t.is_ai = false
    GROUP BY rr.race_id, rr.team_id
  ),
  stage_kings AS (
    SELECT rr.rider_id,
           ri.firstname,
           ri.lastname,
           COUNT(*)::int AS wins
    FROM race_results rr
    JOIN races  r  ON r.id  = rr.race_id
    JOIN riders ri ON ri.id = rr.rider_id
    WHERE r.season_id = p_season_id
      AND r.squad = 'senior'  -- #5535: kun seniorløb i sæson-recap
      AND rr.result_type = 'stage'
      AND rr.rank = 1
    GROUP BY rr.rider_id, ri.firstname, ri.lastname
    ORDER BY wins DESC, ri.lastname ASC
    LIMIT 5
  ),
  classic_wins AS (
    -- #5390: endagsløb (aldrig 'stage_race') vundet af rank 1. Motoren skriver
    -- kun 'gc' på stage_number 1 for endagsløb, aldrig 'stage' — se
    -- frontend/src/lib/raceWinnerResultType.ts (#5601) for kilde-reglen.
    -- team_id er COALESCE(rr.team_id, ri.team_id) — samme hold-tilskrivning
    -- som recompute_season_standings' stage_wins/gc_wins (#5535).
    SELECT rr.rider_id,
           COALESCE(rr.team_id, ri.team_id) AS team_id,
           ri.firstname,
           ri.lastname
    FROM race_results rr
    JOIN races  r  ON r.id  = rr.race_id
    JOIN riders ri ON ri.id = rr.rider_id
    WHERE r.season_id = p_season_id
      AND r.squad = 'senior'
      AND r.race_type <> 'stage_race'
      AND rr.result_type = 'gc'
      AND rr.rank = 1
  ),
  classic_kings AS (
    SELECT rider_id, firstname, lastname, COUNT(*)::int AS wins
    FROM classic_wins
    GROUP BY rider_id, firstname, lastname
    ORDER BY wins DESC, lastname ASC
    LIMIT 5
  ),
  team_rider_classic_wins AS (
    -- Pr. (hold, rytter): hvor mange klassikersejre stod DEN rytter for på
    -- DET hold. Grundlaget for både team_classic_wins (sum pr. hold) og
    -- team_classic_king (holdets EGEN bedste rytter) herunder.
    SELECT cw.team_id, cw.rider_id, cw.firstname, cw.lastname, COUNT(*)::int AS wins
    FROM classic_wins cw
    GROUP BY cw.team_id, cw.rider_id, cw.firstname, cw.lastname
  ),
  team_classic_wins AS (
    SELECT trcw.team_id, SUM(trcw.wins)::int AS wins
    FROM team_rider_classic_wins trcw
    JOIN teams t ON t.id = trcw.team_id
    WHERE t.is_ai = false
    GROUP BY trcw.team_id
  ),
  team_classic_king AS (
    -- #5390 (CodeRabbit-fund 26/9): holdets EGEN bedste klassiker-vinder,
    -- attribueret PRÆCIS som team_classic_wins ovenfor (rr.team_id, ikke
    -- rytterens nuværende team_id) — DISTINCT ON garanterer nøjagtig ét hold
    -- pr. team_id, med samme wins-DESC/lastname-ASC-tiebreak som stage_kings/
    -- classic_kings.
    SELECT DISTINCT ON (trcw.team_id)
           trcw.team_id, trcw.rider_id, trcw.firstname, trcw.lastname, trcw.wins
    FROM team_rider_classic_wins trcw
    JOIN teams t ON t.id = trcw.team_id
    WHERE t.is_ai = false
    ORDER BY trcw.team_id, trcw.wins DESC, trcw.lastname ASC
  )
  SELECT jsonb_build_object(
    'team_race_prize', COALESCE((
      SELECT jsonb_object_agg(race_id::text, per_team)
      FROM (
        SELECT race_id, jsonb_object_agg(team_id::text, prize) AS per_team
        FROM team_race_totals
        GROUP BY race_id
      ) grouped
    ), '{}'::jsonb),
    'team_race_points', COALESCE((
      SELECT jsonb_object_agg(race_id::text, per_team)
      FROM (
        SELECT race_id, jsonb_object_agg(team_id::text, points) AS per_team
        FROM team_race_totals
        GROUP BY race_id
      ) grouped
    ), '{}'::jsonb),
    'stage_kings', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'rider_id', rider_id, 'firstname', firstname,
        'lastname', lastname, 'wins', wins
      ) ORDER BY wins DESC, lastname ASC) FROM stage_kings
    ), '[]'::jsonb),
    'classic_kings', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'rider_id', rider_id, 'firstname', firstname,
        'lastname', lastname, 'wins', wins
      ) ORDER BY wins DESC, lastname ASC) FROM classic_kings
    ), '[]'::jsonb),
    'team_classic_wins', COALESCE((
      SELECT jsonb_object_agg(team_id::text, wins) FROM team_classic_wins
    ), '{}'::jsonb),
    'team_classic_king', COALESCE((
      SELECT jsonb_object_agg(team_id::text, jsonb_build_object(
        'rider_id', rider_id, 'firstname', firstname,
        'lastname', lastname, 'wins', wins
      ))
      FROM team_classic_king
    ), '{}'::jsonb)
  );
$function$;

COMMENT ON FUNCTION public.get_season_recap(uuid) IS
  '#2891/#5535/#5390/#9056/#9461 · Server-side aggregering til sæson-recappen. Returnerer '
  'team_race_prize og team_race_points ({race_id:{team_id:sum}}, kun menneskehold, holdet på '
  'resultattidspunktet), stage_kings (top 5 etapesejre), classic_kings (top 5 klassikersejre '
  '— endagsløb, rank 1), team_classic_wins ({team_id:antal}, kun menneskehold) og '
  'team_classic_king ({team_id:{rider_id,firstname,lastname,wins}}, kun menneskehold — samme '
  'hold-tilskrivning som team_classic_wins). Alle filtrerer på r.squad = ''senior''.';

-- =============================================================================
-- Post-verify (kør efter apply, read-only)
-- =============================================================================
-- 1) SELECT prosrc ~ '#9461' FROM pg_proc WHERE oid = 'public.get_season_recap(uuid)'::regprocedure;  -- t
-- 2) SELECT proacl FROM pg_proc WHERE oid = 'public.get_season_recap(uuid)'::regprocedure;  -- uændret
-- 3) Summen af team_race_points pr. hold = season_standings.total_points for den aktive sæson.
