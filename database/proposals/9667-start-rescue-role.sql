-- #9667. Proposal only. The original selection and its unique indexes remain intact.
ALTER TABLE public.race_entries
  ADD COLUMN IF NOT EXISTS start_rescue_role text
  CONSTRAINT race_entries_start_rescue_role_check CHECK (
    start_rescue_role IS NULL OR (
      is_auto_filled IS TRUE AND auto_filled_source IS NOT DISTINCT FROM 'start_rescue'
      AND race_role = 'helper' AND start_rescue_role IN ('captain', 'sprint_captain')
    )
  );
