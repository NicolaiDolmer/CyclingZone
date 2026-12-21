-- #9667: schema first. Keep every selection and all original role indexes.
-- Existing readers and writers use NULL. No historical roles are inferred.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.race_entries
  ADD COLUMN IF NOT EXISTS start_rescue_role text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.race_entries'::regclass
      AND attname = 'start_rescue_role' AND NOT attisdropped
      AND atttypid = 'text'::regtype AND NOT attnotnull AND NOT atthasdef
  ) THEN
    RAISE EXCEPTION 'Unexpected race_entries.start_rescue_role definition';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.race_entries'::regclass
      AND conname = 'race_entries_start_rescue_role_check'
  ) THEN
    ALTER TABLE public.race_entries
      ADD CONSTRAINT race_entries_start_rescue_role_check CHECK (
        start_rescue_role IS NULL OR (
          is_auto_filled IS TRUE
          AND auto_filled_source IS NOT DISTINCT FROM 'start_rescue'
          AND race_role IS NOT DISTINCT FROM 'helper'
          AND start_rescue_role IN ('captain', 'sprint_captain')
        )
      ) NOT VALID;
  END IF;
END $$;
COMMIT;

-- Scan historical rows after releasing the exclusive schema lock.
ALTER TABLE public.race_entries
  VALIDATE CONSTRAINT race_entries_start_rescue_role_check;

NOTIFY pgrst, 'reload schema';
