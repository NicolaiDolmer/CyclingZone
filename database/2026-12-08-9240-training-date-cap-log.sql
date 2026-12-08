-- Refs #9240 #9231. One audit record per Danish date and senior skip set.
BEGIN;

-- data-api-access: {"table":"public.training_date_cap_log","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT"]},"reason":"Durable logging claims used by the training sweep"}
CREATE TABLE IF NOT EXISTS public.training_date_cap_log (
  tick_date date NOT NULL,
  content_hash bytea NOT NULL,
  skipped text[] NOT NULL CHECK (cardinality(skipped) > 0),
  PRIMARY KEY (tick_date, content_hash)
);
ALTER TABLE public.training_date_cap_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.training_date_cap_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.training_date_cap_log TO service_role;

CREATE OR REPLACE FUNCTION public.claim_training_date_cap_log(p_tick_date date, p_skipped text[])
RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.training_date_cap_log (tick_date, content_hash, skipped)
  VALUES (p_tick_date, sha256(convert_to(to_jsonb(p_skipped)::text, 'UTF8')), p_skipped)
  ON CONFLICT (tick_date, content_hash) DO NOTHING;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_training_date_cap_log(date,text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_training_date_cap_log(date,text[]) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
