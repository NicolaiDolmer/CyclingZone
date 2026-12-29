-- Vejen tilbage fra database/2026-12-31-race-read-access.sql: samme laeseadgang som foer for indloggede.
-- Uden login forbliver tabellerne lukkede: laesereglerne gav heller ingen raekker foer.
--
-- Koeres kun i haanden, og kun hvis en side ikke kan hente startlisten eller loebsfilmen.
-- Den ligger uden for auto-migrate (database/2026-*.sql) og kan koeres igen.
-- Migrationen skal bagefter ogsaa koeres i haanden: dens navn staar stadig i schema_migrations.
BEGIN;
SET LOCAL lock_timeout = '3s';

REVOKE SELECT ON public.race_entries FROM anon, authenticated;
GRANT SELECT ON public.race_entries TO authenticated;

GRANT SELECT ON public.race_stage_timelines TO authenticated;
DROP POLICY IF EXISTS race_stage_timelines_read ON public.race_stage_timelines;
CREATE POLICY race_stage_timelines_read ON public.race_stage_timelines FOR SELECT TO authenticated USING (true);

COMMIT;

NOTIFY pgrst, 'reload schema';
