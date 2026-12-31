-- Holdtabellens laeseadgang uden login: id og name.
--
-- Det er det, oprettelsen af en ny bruger bruger til at se, om et holdnavn er optaget
-- (frontend/src/pages/LoginPage.jsx). Et nyt felt paa teams aabnes kun med vilje.
-- authenticated, service_role og codex_readonly er uaendrede, og det samme er alle regler for skrivning.
--
-- Kan koeres igen.
BEGIN;
SET LOCAL lock_timeout = '3s';

REVOKE SELECT ON public.teams FROM PUBLIC, anon;
GRANT SELECT (id, name) ON public.teams TO anon;

COMMIT;

NOTIFY pgrst, 'reload schema';
