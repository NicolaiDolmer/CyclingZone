-- Holdtabellens adgang foelger det, siderne bruger.
--
-- Navnetjekket ved oprettelse gaar gennem serveren (GET /api/public/team-name), saa ingen side
-- uden login bruger tabellen. authenticated, service_role og codex_readonly er uaendrede, og det
-- samme er alle regler for skrivning.
--
-- Kan koeres igen.
BEGIN;
SET LOCAL lock_timeout = '3s';

REVOKE SELECT ON public.teams FROM PUBLIC, anon;

COMMIT;

NOTIFY pgrst, 'reload schema';
