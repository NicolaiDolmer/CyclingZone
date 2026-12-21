-- #9618 F4: ét ejerskifte og én kreditering pr. rytter og vindue.
BEGIN;

CREATE OR REPLACE FUNCTION public.squad_auto_sale_atomic(
  p_team_id uuid, p_rider_id uuid, p_window_key text, p_finance_payload jsonb
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_credit bigint;
BEGIN
  IF NULLIF(p_window_key, '') IS NULL THEN
    RAISE EXCEPTION 'Missing squad sale window key';
  END IF;

  -- STRICT kræver præcis én række. Lad også auktionsvagten (#9390)
  -- og fejl i bogføringen afbryde hele transaktionen.
  UPDATE public.riders
     SET team_id = ai_team_id, pending_team_id = NULL
   WHERE id = p_rider_id AND team_id = p_team_id
     AND ai_team_id IS DISTINCT FROM p_team_id
  RETURNING COALESCE(market_value, 0) INTO STRICT v_credit;

  PERFORM public.increment_balance_with_audit(
    p_team_id, v_credit,
    p_finance_payload || jsonb_build_object(
      'type', 'auto_squad_sale',
      'amount', v_credit,
      'idempotency_key', 'squad_auto_sale:' || p_window_key || ':' || p_rider_id::text
    )
  );
  RETURN v_credit;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.squad_auto_sale_atomic(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.squad_auto_sale_atomic(uuid, uuid, text, jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
