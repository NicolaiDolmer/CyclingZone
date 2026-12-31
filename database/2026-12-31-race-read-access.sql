-- Klientens laeseadgang til race_entries og race_stage_timelines svarer til det, siderne bruger.
--
-- race_entries: startlisten (loeb, rytter, hold) og is_auto_filled. Alt andet faar klienten fra
--   serveren (/api/races/...), som selv afgoer, hvad managerens eget hold maa se.
-- race_stage_timelines: laeses kun af serveren. Klienten henter GET /api/races/:raceId/timeline.
--
-- Uden login er begge tabeller lukkede. Laesereglerne gav i forvejen kun raekker til indloggede.
-- service_role og codex_readonly er uaendrede, og det samme er alle regler for skrivning.
-- Et nyt felt paa race_entries er lukket for klienten, indtil det aabnes med vilje
-- (scripts/lint-riders-column-grant.mjs og scripts/lint-race-read-access.mjs vogter det).
--
-- Kan koeres igen. Vejen tilbage: database/rollback/2026-12-31-race-read-access.down.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';

DROP POLICY IF EXISTS race_stage_timelines_read ON public.race_stage_timelines;
REVOKE SELECT ON public.race_stage_timelines FROM anon, authenticated;

REVOKE SELECT ON public.race_entries FROM anon, authenticated;
GRANT SELECT (race_id, rider_id, team_id, is_auto_filled) ON public.race_entries TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
