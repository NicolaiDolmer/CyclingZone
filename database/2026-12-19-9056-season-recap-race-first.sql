-- #9056 · get_season_recap: præmiedelen (team_race_prize) starter i sæsonens løb
--
-- PROBLEM (målt read-only i prod 19/12-2026, pg_stat_statements + EXPLAIN ANALYZE):
-- databasevagten advarede om get_season_recap() (3.925 ms i snit, 18/12). Planneren
-- løb team_race_prize fra den forkerte ende: alle menneskeholds ryttere ->
-- ALLE deres race_results i ALLE sæsoner (idx_race_results_rider_id), og først
-- derefter filter på sæsonens løb. Sæson 5: ca. 790.000 resultatrækker og 1,6 mio.
-- bufferlæsninger for at finde ca. 4.300 (løb, hold)-par. Det vokser med hver ny
-- sæson. Spillerne kalder den fra sæsonafslutningssiden (authenticated, 8 s-loft;
-- største målte kald 7.967 ms).
--
-- RETTELSE: kun WHERE-delen af team_race_prize. Sæsonens seniorløb samles først i
-- et array (InitPlan), så race_results læses pr. løb (bitmap på race_id). Samme
-- rækker, samme sum: races.id er unik, så "race_id = ANY(sæsonens seniorløb)" er
-- præcis det samme filter som JOIN races + WHERE season_id/squad. Intet nyt indeks.
-- Alle andre CTE'er er uændrede. Linjer mærket #9056 er de eneste ændringer i
-- forhold til prods krop fra #5390 (md5(prosrc) 15ae14a4c5f934ce9b95fd5c8598bd53),
-- ud over at JOIN races-linjen er fjernet.
--
-- MÅLT (prod, read-only, sæson 5, varm cache):
--   før:   hele funktionen 2.062 ms, 1.623.599 buffere; team_race_prize alene 1.968 ms
--   efter: team_race_prize 415 ms, 27.636 buffere (generisk plan, sæson 2: 478 ms)
--   paritet: team_race_prize er identisk med den gamle for alle 7 sæsoner i prod.
--
-- IDEMPOTENT: CREATE OR REPLACE. Ingen nye grants: CREATE OR REPLACE bevarer ACL.
-- Rollback: kør CREATE OR REPLACE-blokken fra 2026-09-26-5390-season-recap-classic-wins.sql.

CREATE OR REPLACE FUNCTION public.get_season_recap(p_season_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH team_race_prize AS (
    SELECT rr.race_id,
           ri.team_id,
           SUM(rr.prize_money)::bigint AS prize
    FROM race_results rr
    JOIN riders ri ON ri.id = rr.rider_id
    JOIN teams  t  ON t.id  = ri.team_id
    WHERE rr.race_id = ANY (ARRAY(  -- #9056: start i sæsonens løb, ikke i rytterne
            SELECT r.id FROM races r  -- #9056
            WHERE r.season_id = p_season_id  -- #9056
              AND r.squad = 'senior'  -- #9056 (#5535: kun seniorløb i sæson-recap)
          ))  -- #9056
      AND t.is_ai = false
    GROUP BY rr.race_id, ri.team_id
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
        FROM team_race_prize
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
  '#2891/#5535/#5390/#9056 · Server-side aggregering til sæson-recappen. Returnerer '
  'team_race_prize ({race_id:{team_id:prize}}, kun menneskehold), stage_kings '
  '(top 5 etapesejre), classic_kings (top 5 klassikersejre — endagsløb, rank 1), '
  'team_classic_wins ({team_id:antal}, kun menneskehold) og team_classic_king '
  '({team_id:{rider_id,firstname,lastname,wins}}, kun menneskehold — samme '
  'hold-tilskrivning som team_classic_wins). Alle filtrerer på '
  'r.squad = ''senior''.';

-- =============================================================================
-- Post-verify (kør efter apply, read-only)
-- =============================================================================
-- 1) Kroppen er den nye:
--    SELECT prosrc ~ '#9056' FROM pg_proc WHERE oid = 'public.get_season_recap(uuid)'::regprocedure;  -- t
-- 2) Tid og buffere (forvent under 800 ms og under 100.000 buffere; før 2.062 ms / 1,6 mio.):
--    EXPLAIN (ANALYZE, BUFFERS) SELECT public.get_season_recap('00000000-0000-0000-0000-000000000005');
-- 3) ACL uændret: {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
--    SELECT proacl FROM pg_proc WHERE oid = 'public.get_season_recap(uuid)'::regprocedure;
