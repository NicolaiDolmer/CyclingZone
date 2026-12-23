-- #9566 · Et tvangssalg afdrager lånet direkte (ejerens beslutning 10/7, #2303), også når
-- holdets kasse er i minus efter lønnen. Før afviste funktionen afdraget med "Ikke nok midler",
-- og sæsonstarten stoppede for alle hold.
-- Eneste ændring er kravet om dækning. Resten er funktionen, som den står i driften 23/12.
-- Idempotent. Lægges på efter merge (auto-migrate, #2642).
-- Tilbage igen: kør funktionen fra 2026-07-11-repay-loan-interest-split-2326.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE OR REPLACE FUNCTION public.repay_loan_atomic(p_loan_id uuid, p_team_id uuid, p_amount bigint, p_finance_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_loan loans;
  v_before_balance BIGINT;
  v_after_balance BIGINT;
  v_actual_amount BIGINT;
  v_new_remaining BIGINT;
  v_is_paid_off BOOLEAN;
  v_metadata JSONB;
  v_code_final TEXT;
  v_code_remaining TEXT;
  v_interest_paid BIGINT;
  v_principal_paid BIGINT;
BEGIN
  IF p_amount IS NULL OR p_amount < 1 THEN
    RAISE EXCEPTION 'p_amount skal være >= 1' USING ERRCODE = 'check_violation';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_team_id::text, 0));

  SELECT * INTO v_loan FROM loans WHERE id = p_loan_id FOR UPDATE;

  IF NOT FOUND OR v_loan.team_id <> p_team_id THEN
    RAISE EXCEPTION 'Lån ikke fundet' USING ERRCODE = 'no_data_found';
  END IF;

  IF v_loan.status = 'paid_off' THEN
    RAISE EXCEPTION 'Lånet er allerede betalt' USING ERRCODE = 'check_violation';
  END IF;

  v_actual_amount := LEAST(p_amount, v_loan.amount_remaining);

  SELECT balance INTO v_before_balance FROM teams WHERE id = p_team_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Team % not found', p_team_id USING ERRCODE = 'no_data_found';
  END IF;

  -- #9566: pengene fra et tvangssalg går til lånet, også når lønnen har bragt kassen i minus (#2303).
  -- Kun sæsonstarten sender denne årsag. Et afdrag fra manageren kræver stadig dækning.
  IF v_before_balance < v_actual_amount
     AND p_finance_payload->>'reason_code' IS DISTINCT FROM 'forced_debt_repayment' THEN
    RAISE EXCEPTION 'Ikke nok midler' USING ERRCODE = 'check_violation';
  END IF;

  v_new_remaining := v_loan.amount_remaining - v_actual_amount;
  v_is_paid_off := v_new_remaining <= 0;
  IF v_new_remaining < 0 THEN
    v_new_remaining := 0;
  END IF;

  -- #2326: interest-first split. GREATEST(...,0) forsvarer mod evt. negative
  -- accrued_interest-værdier fra manuelle datarettelser.
  v_interest_paid := LEAST(v_actual_amount, GREATEST(COALESCE(v_loan.accrued_interest, 0), 0));
  v_principal_paid := v_actual_amount - v_interest_paid;

  UPDATE teams
    SET balance = balance - v_actual_amount
    WHERE id = p_team_id
    RETURNING balance INTO v_after_balance;

  UPDATE loans
    SET amount_remaining = v_new_remaining,
        accrued_interest = GREATEST(COALESCE(accrued_interest, 0) - v_interest_paid, 0),
        status = CASE WHEN v_is_paid_off THEN 'paid_off' ELSE 'active' END,
        updated_at = now()
    WHERE id = p_loan_id;

  v_code_final := COALESCE(p_finance_payload->>'metadata_code_final', 'tx.loanRepaymentFinal');
  v_code_remaining := COALESCE(p_finance_payload->>'metadata_code_remaining', 'tx.loanRepaymentRemaining');

  v_metadata := CASE WHEN v_is_paid_off
    THEN jsonb_build_object('code', v_code_final, 'params', '{}'::jsonb)
    ELSE jsonb_build_object('code', v_code_remaining, 'params', jsonb_build_object('remaining', v_new_remaining))
  END;

  v_metadata := v_metadata || jsonb_build_object(
    'interest_paid', v_interest_paid,
    'principal_paid', v_principal_paid
  );

  INSERT INTO finance_transactions(
    team_id, type, amount, description,
    season_id, related_loan_id,
    actor_type, actor_id, source_path, reason_code,
    before_balance, after_balance,
    related_entity_type, related_entity_id, idempotency_key,
    metadata
  ) VALUES (
    p_team_id,
    'loan_repayment',
    -v_actual_amount,
    NULL,
    NULLIF(p_finance_payload->>'season_id', '')::UUID,
    p_loan_id,
    p_finance_payload->>'actor_type',
    NULLIF(p_finance_payload->>'actor_id', '')::UUID,
    p_finance_payload->>'source_path',
    p_finance_payload->>'reason_code',
    v_before_balance,
    v_after_balance,
    p_finance_payload->>'related_entity_type',
    NULLIF(p_finance_payload->>'related_entity_id', '')::UUID,
    NULLIF(p_finance_payload->>'idempotency_key', ''),
    v_metadata
  );

  RETURN jsonb_build_object(
    'paid', v_actual_amount,
    'remaining', v_new_remaining,
    'paid_off', v_is_paid_off,
    'balance', v_after_balance,
    'interest_paid', v_interest_paid,
    'principal_paid', v_principal_paid
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.repay_loan_atomic(uuid, uuid, bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.repay_loan_atomic(uuid, uuid, bigint, jsonb) TO service_role;
COMMIT;
