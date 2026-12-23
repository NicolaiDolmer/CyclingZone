-- #8931: læg ungdomsgrupperne om til en ny sæson i ÉN transaktion, med gemt før-tilstand.
--
-- ADDITIV: én ny tabel og syv nye funktioner. Migrationen flytter ingen hold og sletter intet.
-- Funktionerne kaldes kun af backend/scripts/applyYouthSeason8931.mjs, og kun med ejerens ja.
--
-- Kørslen står i youth_season_runs, så den kan genoptages fra en anden maskine:
--   planned  -> planen er gemt; computerholdenes nye ryttere er ikke bekræftet endnu
--   riders   -> rytterne er på plads og talt efter
--   applied  -> grupperne er lagt om; before_state er præcis det, der blev ændret
--   restored -> grupperne er lagt tilbage; en ny kørsel kan laves
-- Verificér efter apply af migrationen:
--   SELECT to_regclass('public.youth_season_runs'),
--          to_regprocedure('public.apply_youth_season_groups(uuid,timestamptz)'),
--          to_regprocedure('public.restore_youth_season_groups(uuid,timestamptz,boolean)');
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS public.youth_season_runs (
  id            uuid PRIMARY KEY,
  season_id     uuid NOT NULL REFERENCES public.seasons(id),
  status        text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'riders', 'applied', 'restored')),
  plan          jsonb NOT NULL,
  before_state  jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- Højst én levende kørsel pr. sæson: to samtidige kørsler kan ikke begge oprette en plan.
CREATE UNIQUE INDEX IF NOT EXISTS youth_season_runs_one_live
  ON public.youth_season_runs (season_id) WHERE status <> 'restored';

COMMENT ON TABLE public.youth_season_runs IS
  'Youth group layout per season (#8931): the approved plan, its progress and the exact state before it. Service role only.';

-- data-api-access: {"table":"public.youth_season_runs","roles":{"anon":[],"authenticated":[],"service_role":["SELECT","INSERT","UPDATE"]},"reason":"Youth group plan and its undo state (#8931); only the owner-approved script reads and writes it"}
ALTER TABLE public.youth_season_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.youth_season_runs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.youth_season_runs TO service_role;

-- Fælles stop: sæsonen skal være aktiv, tidligere sæsoners ungdomsløb kørt færdigt, og intet
-- ungdomsløb i den nye sæson må være gået i gang. Løb i en gruppe uden hold kan aldrig køres og
-- tæller ikke, samme regel som sæsonskiftet (backend/lib/emptyPoolPolicy.js). Ellers ville løbene i
-- de grupper, der lukkes nu, spærre for næste sæsons omlægning.
CREATE OR REPLACE FUNCTION public.assert_youth_groups_movable(p_season_id uuid, p_now timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_now IS NULL THEN RAISE EXCEPTION 'time_required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.seasons s WHERE s.id = p_season_id AND s.status = 'active') THEN
    RAISE EXCEPTION 'season_not_active';
  END IF;
  IF EXISTS (SELECT 1 FROM public.races r
      WHERE r.squad IN ('u23', 'junior') AND r.season_id <> p_season_id AND r.status <> 'completed'
        AND (r.league_division_id IS NULL OR EXISTS (SELECT 1 FROM public.teams t
              WHERE r.league_division_id = CASE r.squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END))) THEN
    RAISE EXCEPTION 'previous_youth_races_unfinished';
  END IF;
  IF EXISTS (SELECT 1 FROM public.races r
      WHERE r.squad IN ('u23', 'junior') AND r.season_id = p_season_id
        AND (r.status <> 'scheduled' OR coalesce(r.stages_completed, 0) > 0
          OR EXISTS (SELECT 1 FROM public.race_stage_schedule s
                      WHERE s.race_id = r.id AND s.scheduled_at <= p_now))) THEN
    RAISE EXCEPTION 'youth_season_started';
  END IF;
END;
$$;

-- Den fælles lås for ungdomspladser. Al kode, der giver, tager eller bytter en plads, tager den FØRST
-- i sin transaktion og dernæst holdlås og rækker. NULL låser begge trupper, altid i samme rækkefølge.
-- To tal giver et eget navnerum, så låsen aldrig kan ramme et holds lås (hashtext af holdets id).
CREATE OR REPLACE FUNCTION public.lock_youth_seats(p_squad text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_squad IS NOT NULL AND p_squad NOT IN ('junior', 'u23') THEN RAISE EXCEPTION 'unknown_squad: %', p_squad; END IF;
  IF p_squad IS NULL OR p_squad = 'junior' THEN PERFORM pg_catalog.pg_advisory_xact_lock(8931, 1); END IF;
  IF p_squad IS NULL OR p_squad = 'u23' THEN PERFORM pg_catalog.pg_advisory_xact_lock(8931, 2); END IF;
END;
$$;

-- Managernes egne udtagelser hos de hold, planen flytter. Prøvekørslen viser tallet, og flytningen
-- stopper på det, så de to aldrig kan være uenige.
CREATE OR REPLACE FUNCTION public.count_manual_youth_entries(p_season_id uuid, p_plan jsonb)
RETURNS integer LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT count(*)::integer
    FROM pg_catalog.jsonb_to_recordset(p_plan->'moves') AS m(squad text, "teamId" uuid)
    JOIN public.races r ON r.season_id = p_season_id AND r.squad = m.squad
    JOIN public.race_entries e ON e.race_id = r.id AND e.team_id = m."teamId"
   WHERE e.is_auto_filled IS NOT TRUE;
$$;

-- Flyt pladser og ryd de udtagelser, der hører til den gamle gruppe.
--   p_moves:  [{ "squad", "teamId", "from", "to" }]   from/to = gruppe-id eller null
-- Returnerer de slettede udtagelser. Kaldes kun inde i de to funktioner nedenfor.
CREATE OR REPLACE FUNCTION public.move_youth_seats(p_season_id uuid, p_moves jsonb, p_release_manual boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_team uuid;
  v_wrong integer;
  v_manual integer;
  v_removed jsonb;
BEGIN
  -- Samme holdlås som udtagelsen (apply_race_entry_unit_batch, replace_manager_race_selections),
  -- i fast rækkefølge, så hverken assistenten eller en manager kan skrive imens.
  FOR v_team IN SELECT DISTINCT (m->>'teamId')::uuid FROM pg_catalog.jsonb_array_elements(p_moves) m ORDER BY 1 LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_team::text));
  END LOOP;
  -- Hold før grupper, som replace_retired_ai_youth_group, så de to ikke kan låse hinanden fast.
  PERFORM 1 FROM public.teams t
    WHERE t.id IN (SELECT (m->>'teamId')::uuid FROM pg_catalog.jsonb_array_elements(p_moves) m)
    ORDER BY t.id FOR UPDATE;
  PERFORM 1 FROM public.league_divisions d WHERE d.squad IN ('u23', 'junior') ORDER BY d.id FOR UPDATE;

  SELECT count(*) INTO v_wrong
    FROM pg_catalog.jsonb_to_recordset(p_moves) AS m(squad text, "teamId" uuid, "from" bigint, "to" bigint)
    LEFT JOIN public.teams t ON t.id = m."teamId"
   WHERE t.id IS NULL OR m.squad NOT IN ('u23', 'junior')
      OR (CASE m.squad WHEN 'u23' THEN t.u23_league_division_id ELSE t.junior_league_division_id END) IS DISTINCT FROM m."from";
  IF v_wrong > 0 THEN RAISE EXCEPTION 'seat_changed: %', v_wrong; END IF;

  v_manual := public.count_manual_youth_entries(p_season_id, pg_catalog.jsonb_build_object('moves', p_moves));
  IF v_manual > 0 AND p_release_manual IS NOT TRUE THEN RAISE EXCEPTION 'manual_entries: %', v_manual; END IF;

  WITH gone AS (
    DELETE FROM public.race_entries e
     USING public.races r, pg_catalog.jsonb_to_recordset(p_moves) AS m(squad text, "teamId" uuid)
     WHERE r.id = e.race_id AND r.season_id = p_season_id AND r.squad = m.squad AND e.team_id = m."teamId"
    RETURNING e.*
  )
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(gone)), '[]'::jsonb) INTO v_removed FROM gone;

  UPDATE public.teams t SET u23_league_division_id = m."to"
    FROM pg_catalog.jsonb_to_recordset(p_moves) AS m(squad text, "teamId" uuid, "to" bigint)
   WHERE m.squad = 'u23' AND t.id = m."teamId";
  UPDATE public.teams t SET junior_league_division_id = m."to"
    FROM pg_catalog.jsonb_to_recordset(p_moves) AS m(squad text, "teamId" uuid, "to" bigint)
   WHERE m.squad = 'junior' AND t.id = m."teamId";
  RETURN v_removed;
END;
$$;

-- Grupperne er præcis planens, og ingen hold har plads andre steder. Bruges efter omlægningen og
-- før en tilbagelægning: er bare én plads givet eller byttet imens, stopper den, og intet røres.
CREATE OR REPLACE FUNCTION public.assert_youth_groups_match(p_plan jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_bad integer;
BEGIN
  SELECT count(*) INTO v_bad FROM (
    SELECT g.squad, g."poolId" AS pool, x::uuid AS team
      FROM pg_catalog.jsonb_to_recordset(p_plan->'groups') AS g(squad text, "poolId" bigint, "teamIds" jsonb),
           pg_catalog.jsonb_array_elements_text(g."teamIds") x
  ) want
  FULL JOIN (
    SELECT 'u23'::text AS squad, t.u23_league_division_id::bigint AS pool, t.id AS team FROM public.teams t WHERE t.u23_league_division_id IS NOT NULL
    UNION ALL
    SELECT 'junior', t.junior_league_division_id, t.id FROM public.teams t WHERE t.junior_league_division_id IS NOT NULL
  ) have ON have.squad = want.squad AND have.pool = want.pool AND have.team = want.team
  WHERE want.team IS NULL OR have.team IS NULL;
  IF v_bad > 0 THEN RAISE EXCEPTION 'groups_differ_from_plan: %', v_bad; END IF;
END;
$$;

-- Læg grupperne om efter den gemte plan. Alt eller intet. En ny kørsel af samme id er uden virkning.
CREATE OR REPLACE FUNCTION public.apply_youth_season_groups(p_run_id uuid, p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_run public.youth_season_runs%ROWTYPE;
  v_removed jsonb;
  v_closed bigint[];
  v_bad integer;
BEGIN
  PERFORM public.lock_youth_seats();
  SELECT * INTO v_run FROM public.youth_season_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_found'; END IF;
  IF v_run.status = 'applied' THEN RETURN pg_catalog.jsonb_build_object('applied', false, 'already', true); END IF;
  IF v_run.status <> 'riders' THEN RAISE EXCEPTION 'run_not_ready: %', v_run.status; END IF;
  PERFORM public.assert_youth_groups_movable(v_run.season_id, p_now);

  v_removed := public.move_youth_seats(v_run.season_id, v_run.plan->'moves', (v_run.plan->>'releaseManual')::boolean);

  SELECT coalesce(pg_catalog.array_agg(x::bigint), '{}') INTO v_closed
    FROM pg_catalog.jsonb_array_elements_text(v_run.plan->'closedPoolIds') x;
  UPDATE public.league_divisions SET retired_at = p_now
    WHERE id = ANY (v_closed) AND squad IN ('u23', 'junior') AND retired_at IS NULL;
  GET DIAGNOSTICS v_bad = ROW_COUNT;
  IF v_bad <> pg_catalog.cardinality(v_closed) THEN RAISE EXCEPTION 'closed_group_changed'; END IF;

  -- Efterprøv resultatet, før det gemmes: grupperne er præcis de godkendte, og ingen sidder andre steder.
  PERFORM public.assert_youth_groups_match(v_run.plan);

  SELECT count(*) INTO v_bad
    FROM pg_catalog.jsonb_to_recordset(v_run.plan->'groups') AS g(squad text, "poolId" bigint, "teamIds" jsonb)
    LEFT JOIN public.league_divisions d ON d.id = g."poolId" AND d.squad = g.squad AND d.retired_at IS NULL
   WHERE d.id IS NULL OR pg_catalog.jsonb_array_length(g."teamIds") <> (v_run.plan->>'groupSize')::integer;
  IF v_bad > 0 THEN RAISE EXCEPTION 'group_not_full: %', v_bad; END IF;

  -- En gruppe uden løb i sæsonen kan ikke få dem bagefter: kalenderen skrives før skiftet.
  SELECT count(*) INTO v_bad
    FROM pg_catalog.jsonb_to_recordset(v_run.plan->'groups') AS g(squad text, "poolId" bigint)
   WHERE NOT EXISTS (SELECT 1 FROM public.races r
          WHERE r.season_id = v_run.season_id AND r.squad = g.squad AND r.league_division_id = g."poolId");
  IF v_bad > 0 THEN RAISE EXCEPTION 'group_without_races: %', v_bad; END IF;

  -- En rytter er først færdig, når kontrakten er skrevet. En halvfærdig fra en opgivet kørsel tæller ikke.
  SELECT count(*) INTO v_bad
    FROM pg_catalog.jsonb_to_recordset(v_run.plan->'groups') AS g(squad text, "teamIds" jsonb),
         pg_catalog.jsonb_array_elements_text(g."teamIds") x
   WHERE (SELECT count(*) FROM public.riders r
           WHERE r.team_id = x::uuid AND r.squad = g.squad AND r.is_retired IS NOT TRUE AND r.pending_team_id IS NULL AND r.contract_end_season IS NOT NULL)
         < (v_run.plan->>'minStarters')::integer;
  IF v_bad > 0 THEN RAISE EXCEPTION 'team_cannot_start: %', v_bad; END IF;

  UPDATE public.youth_season_runs SET status = 'applied', updated_at = p_now,
      before_state = pg_catalog.jsonb_build_object('entries', v_removed, 'appliedAt', p_now)
    WHERE id = p_run_id;
  RETURN pg_catalog.jsonb_build_object('applied', true,
    'moved', pg_catalog.jsonb_array_length(v_run.plan->'moves'),
    'closedGroups', pg_catalog.cardinality(v_closed),
    'removedEntries', pg_catalog.jsonb_array_length(v_removed));
END;
$$;

-- Læg præcis den gemte før-tilstand tilbage. Kun indtil første ungdomsløb. Nye ryttere røres ikke.
CREATE OR REPLACE FUNCTION public.restore_youth_season_groups(p_run_id uuid, p_now timestamptz, p_release_manual boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_run public.youth_season_runs%ROWTYPE;
  v_moves jsonb;
  v_entries integer;
BEGIN
  PERFORM public.lock_youth_seats();
  SELECT * INTO v_run FROM public.youth_season_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_found'; END IF;
  IF v_run.status = 'restored' THEN RETURN pg_catalog.jsonb_build_object('restored', false, 'already', true); END IF;
  IF v_run.status <> 'applied' THEN RAISE EXCEPTION 'run_not_applied: %', v_run.status; END IF;
  PERFORM public.assert_youth_groups_movable(v_run.season_id, p_now);

  PERFORM public.assert_youth_groups_match(v_run.plan);
  SELECT pg_catalog.jsonb_agg(m || pg_catalog.jsonb_build_object('from', m->'to', 'to', m->'from')) INTO v_moves
    FROM pg_catalog.jsonb_array_elements(v_run.plan->'moves') m;
  PERFORM public.move_youth_seats(v_run.season_id, coalesce(v_moves, '[]'::jsonb), p_release_manual);
  UPDATE public.league_divisions SET retired_at = NULL
    WHERE squad IN ('u23', 'junior')
      AND id IN (SELECT x::bigint FROM pg_catalog.jsonb_array_elements_text(v_run.plan->'closedPoolIds') x);

  -- Udtagelserne lægges tilbage for de ryttere, der stadig er på holdet.
  INSERT INTO public.race_entries
    SELECT e.* FROM pg_catalog.jsonb_populate_recordset(NULL::public.race_entries, v_run.before_state->'entries') e
      JOIN public.riders r ON r.id = e.rider_id AND r.team_id = e.team_id
    ON CONFLICT (race_id, rider_id) DO NOTHING;
  GET DIAGNOSTICS v_entries = ROW_COUNT;

  UPDATE public.youth_season_runs SET status = 'restored', updated_at = p_now WHERE id = p_run_id;
  RETURN pg_catalog.jsonb_build_object('restored', true,
    'moved', pg_catalog.jsonb_array_length(v_run.plan->'moves'), 'entries', v_entries);
END;
$$;

REVOKE ALL ON FUNCTION public.lock_youth_seats(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assert_youth_groups_movable(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.assert_youth_groups_match(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.count_manual_youth_entries(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.move_youth_seats(uuid, jsonb, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_youth_season_groups(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.restore_youth_season_groups(uuid, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_youth_seats(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.assert_youth_groups_movable(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.assert_youth_groups_match(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.count_manual_youth_entries(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.move_youth_seats(uuid, jsonb, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_youth_season_groups(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.restore_youth_season_groups(uuid, timestamptz, boolean) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
