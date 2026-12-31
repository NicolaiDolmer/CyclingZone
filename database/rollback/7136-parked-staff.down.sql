-- Rollback for database/2026-12-31-7136-parked-staff.sql. Rul serverkoden tilbage først:
-- den nye kode fejler lukket uden funktionen. Opsagte ansatte ændres ikke.
BEGIN;
DROP FUNCTION IF EXISTS public.finish_parking_sweep_7136(uuid, uuid[], timestamptz);
NOTIFY pgrst, 'reload schema';
COMMIT;
