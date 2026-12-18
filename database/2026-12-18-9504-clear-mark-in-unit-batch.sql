-- Refs #9504. The assistant's write RPC checks the manager's "cleared" mark again, under the
-- team lock. Before: a tick that read race_entry_clears before the manager cleared and saved
-- could still insert riders into the race afterwards; the JS check runs outside the lock.
-- Base: database/2026-09-23-5246-late-fill-log.sql, section 6 (the latest file that defines
-- this function; checked on main @ b02f8534). Body unchanged apart from the #9504 blocks, their
-- variables and two extra keys in the result: "skipped_cleared" (race ids of units skipped
-- because they are cleared) and "skipped_moves" (race ids of units skipped because they would
-- move a rider into a skipped unit). Callers that ignore the keys are unaffected.
-- Signature, language, search_path and SECURITY INVOKER are unchanged; create or replace keeps
-- the existing grants.
-- Idempotent: create or replace. No table change, no data repair.
-- Rollback: re-run section 6 of database/2026-09-23-5246-late-fill-log.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
create or replace function public.apply_race_entry_unit_batch(p_team_id uuid, p_units jsonb)
returns jsonb
language plpgsql
set search_path to 'public', 'pg_catalog'
as $batch$
declare
  v_unit jsonb;
  v_race_id uuid;
  v_vacate uuid[];
  v_deletes uuid[];
  v_rows bigint;
  v_inserted int := 0;
  v_removed int := 0;
  v_role_updated int := 0;
  v_skipped_cleared uuid[] := '{}'::uuid[];
  v_skipped_moves uuid[] := '{}'::uuid[];
  v_skip uuid[];
  v_skip_riders uuid[];
  v_new uuid[];
begin
  if p_units is null or jsonb_typeof(p_units) <> 'array' then
    raise exception 'sweep_invalid_batch' using errcode = 'check_violation';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_team_id::text));

  -- Udskyd dobbeltbooking-checket til batchens afslutning: en swaps insert maa
  -- gerne eksistere FOER dens delete inden for DENNE transaktion. Alle andre
  -- transaktioner ser stadig kun lovlige committede tilstande.
  set constraints no_rider_double_booking_day deferred;

  -- #9504: has the manager cleared a race since the assistant read the marks? Checked under the
  -- team lock that replace_manager_race_selections also takes, so a clear that committed before
  -- this point always wins: the unit is skipped and nothing is written in it.
  -- Same rule as the assistant (raceEntryGenerator.js, #2599): a mark counts only while the
  -- team has no manual rider in the race; a manual selection overrides a stale mark.
  select coalesce(array_agg(distinct (u->>'race_id')::uuid), '{}'::uuid[])
    into v_skipped_cleared
    from jsonb_array_elements(p_units) u
   where exists (
           select 1 from public.race_entry_clears c
            where c.race_id = (u->>'race_id')::uuid and c.team_id = p_team_id)
     and not exists (
           select 1 from public.race_entries e
            where e.race_id = (u->>'race_id')::uuid and e.team_id = p_team_id
              and e.is_auto_filled = false);
  -- A unit that deletes a rider whom a skipped unit would insert is a move into a skipped race:
  -- the rider would vanish from both races. Reject the whole move: skip the source unit too,
  -- and repeat until no unit is added (chains of moves). Same rule as unitsFeedingDroppedUnits.
  v_skip := v_skipped_cleared;
  loop
    select coalesce(array_agg(distinct (i->>'rider_id')::uuid), '{}'::uuid[])
      into v_skip_riders
      from jsonb_array_elements(p_units) u
     cross join lateral jsonb_array_elements(coalesce(u->'inserts', '[]'::jsonb)) i
     where (u->>'race_id')::uuid = any (v_skip);
    select coalesce(array_agg(distinct (u->>'race_id')::uuid), '{}'::uuid[])
      into v_new
      from jsonb_array_elements(p_units) u
     where not ((u->>'race_id')::uuid = any (v_skip))
       and exists (
             select 1 from jsonb_array_elements_text(coalesce(u->'deletes', '[]'::jsonb)) d(x)
              where d.x::uuid = any (v_skip_riders));
    exit when cardinality(v_new) = 0;
    v_skipped_moves := v_skipped_moves || v_new;
    v_skip := v_skip || v_new;
  end loop;
  -- end #9504

  for v_unit in select * from jsonb_array_elements(p_units) loop
    v_race_id := (v_unit->>'race_id')::uuid;

    -- Forward-guard (#2074, spejler JS-laget): et igangvaerende/afsluttet loebs
    -- felt er frosset - hele batchen afvises eksplicit i stedet for at skrive.
    if exists (
      select 1 from public.races r
       where r.id = v_race_id
         and (coalesce(r.stages_completed, 0) > 0 or r.status <> 'scheduled')
    ) then
      raise exception 'sweep_race_lineup_frozen' using errcode = 'check_violation';
    end if;

    -- #9504: skip units the manager has cleared, and units that would move a rider into them
    -- (computed once above, under the team lock).
    if v_race_id = any (v_skip) then
      continue;
    end if;

    v_vacate := coalesce(
      (select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(v_unit->'vacate', '[]'::jsonb)) t(x)),
      '{}'::uuid[]);
    v_deletes := coalesce(
      (select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(v_unit->'deletes', '[]'::jsonb)) t(x)),
      '{}'::uuid[]);

    -- Vacate: special-rolle -> helper (frigoer uq_race_entries_*-slottet, CYCLINGZONE-2D).
    if array_length(v_vacate, 1) is not null then
      update public.race_entries
         set race_role = 'helper'
       where race_id = v_race_id and team_id = p_team_id
         and is_auto_filled = true and rider_id = any (v_vacate);
    end if;

    -- Delete FOER insert (raekkefoelgen er fri under transaktions-atomicitet; delete
    -- foerst minimerer hvor meget det udskudte check skal taale).
    if array_length(v_deletes, 1) is not null then
      delete from public.race_entries
       where race_id = v_race_id and team_id = p_team_id
         and is_auto_filled = true and rider_id = any (v_deletes);
      get diagnostics v_rows = row_count;
      v_removed := v_removed + v_rows;
    end if;

    -- #5246: auto_filled_source er valgfri pr. raekke i payloaden (NULL uden noeglen).
    insert into public.race_entries (race_id, rider_id, team_id, race_role, is_auto_filled, auto_filled_source)
    select v_race_id, (i->>'rider_id')::uuid, p_team_id, i->>'race_role', true, i->>'auto_filled_source'
      from jsonb_array_elements(coalesce(v_unit->'inserts', '[]'::jsonb)) i
    on conflict (race_id, rider_id) do nothing;
    get diagnostics v_rows = row_count;
    v_inserted := v_inserted + v_rows;

    update public.race_entries e
       set race_role = p.race_role
      from (
        select (i->>'rider_id')::uuid as rider_id, i->>'race_role' as race_role
          from jsonb_array_elements(coalesce(v_unit->'promotions', '[]'::jsonb)) i
      ) p
     where e.race_id = v_race_id and e.team_id = p_team_id
       and e.is_auto_filled = true and e.rider_id = p.rider_id;
    get diagnostics v_rows = row_count;
    v_role_updated := v_role_updated + v_rows;
  end loop;

  -- Tving det udskudte check til at koere HER (inde i funktionen) i stedet for ved
  -- transaktions-commit - ellers kan EXCEPTION-blokken ikke fange fejlen, og kalderen
  -- ville faa en raa unique_violation i stedet for en navngiven fejl.
  begin
    set constraints no_rider_double_booking_day immediate;
  exception when unique_violation then
    raise exception 'sweep_rider_bound' using errcode = 'check_violation';
  end;

  return jsonb_build_object(
    'inserted', v_inserted,
    'removed', v_removed,
    'role_updated', v_role_updated,
    'skipped_cleared', to_jsonb(v_skipped_cleared),
    'skipped_moves', to_jsonb(v_skipped_moves)
  );
end;
$batch$;

NOTIFY pgrst, 'reload schema';
COMMIT;
