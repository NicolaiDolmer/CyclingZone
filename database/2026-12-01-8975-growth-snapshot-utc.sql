-- #8975: lifecycle for new UTC snapshots. No historical data updates at apply.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.growth_metric_snapshots
  ADD COLUMN IF NOT EXISTS managed_utc boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.refresh_growth_snapshot_utc(
  p_snapshot_date date,
  p_finalize boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
SET timezone = 'UTC'
AS $$
DECLARE
  v_today date := (transaction_timestamp() AT TIME ZONE 'UTC')::date;
  v_existing public.growth_metric_snapshots%ROWTYPE;
BEGIN
  -- The database also enforces the boundary if a request is delayed past midnight.
  IF p_snapshot_date IS NULL OR p_finalize IS NULL OR p_snapshot_date <>
    (CASE WHEN p_finalize THEN v_today - 1 ELSE v_today END)
  THEN
    RETURN;
  END IF;

  -- Boot and the scheduled tick can overlap during deployment.
  PERFORM pg_advisory_xact_lock(hashtextextended('growth_snapshot_utc:' || p_snapshot_date::text, 0));
  SELECT * INTO v_existing
    FROM public.growth_metric_snapshots
    WHERE snapshot_date = p_snapshot_date
    FOR UPDATE;

  -- A delayed daytime request must never replace a row already closed after midnight.
  IF FOUND AND (
    v_existing.generated_at >= (p_snapshot_date + 1)::timestamptz
    OR v_existing.generated_at > transaction_timestamp()
    OR (p_finalize AND NOT v_existing.managed_utc)
  ) THEN
    RETURN;
  END IF;

  PERFORM public.compute_daily_growth_snapshot(p_snapshot_date);
  UPDATE public.growth_metric_snapshots
  SET managed_utc = true
  WHERE snapshot_date = p_snapshot_date AND NOT managed_utc;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_growth_snapshot_utc(date, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_growth_snapshot_utc(date, boolean) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
