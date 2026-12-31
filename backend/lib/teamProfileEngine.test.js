import test from "node:test";
import assert from "node:assert/strict";

import {
  upsertOwnTeamProfile,
  ensureSeasonIdentityBasis,
  ensureBoardGoalsCalibrated,
  choosePoolForNewTeam,
  assignYouthGroupsForNewTeam,
} from "./teamProfileEngine.js";
import { generateBoardGoals } from "./boardGoals.js";
import { INITIAL_BALANCE, MANAGER_ENTRY_DIVISION, MAX_DIVISION, POOL_TARGET_SIZE, SPONSOR_INCOME_BASE } from "./economyConstants.js";
import { YOUTH_GROUP_TIER } from "./youthPoolAssignment.js";

// #1560: alle eksisterende tests injicerer en no-op starter-squad-allokering, så
// de ikke rammer den ægte riders/derive-kæde (den dækkes i starterSquadAllocator.test.js).
// upsert(args) = upsertOwnTeamProfile med default-stub; tests der vil verificere
// allokerings-koblingen sender deres egen recording-stub.
//
// Akademi-kuld (forever-relaunch): standard-stubs holder akademi-koblingen ude af
// de eksisterende tests (academyEnabled=false → ingen seeding); tests der vil
// verificere koblingen sender deres egne stubs.
const noopAllocate = async () => ({ assigned: 0, skipped: "test-noop" });
const noopRunAcademyCohort = async () => ({ skipped: "test-noop", candidates: 0 });
const academyDisabled = async () => false;
// #1739: hold AI-fyld-trimmen ude af de eksisterende tests (no-op), så de kun
// verificerer det de var skrevet til. Tests der vil verificere trim-koblingen
// sender deres egen recording-stub.
const noopReconcileAiTeams = async () => ({ created: 0, removed: 0, skipped: "test-noop" });
// #2149: hold kalender-reconcile'n ude af de eksisterende tests (no-op). Den ægte
// default er også et no-op mod doubles uden aktiv sæson, men stubben gør det eksplicit.
const noopReconcileCalendar = async () => ({ skipped: "test-noop" });
// #5676: hold ungdomsgruppe-koblingen ude af de eksisterende tests (no-op). Tests
// der vil verificere koblingen sender deres egen stub eller den ægte funktion.
const noopAssignYouthGroups = async () => ({ assigned: {} });
// #6130: hold mandat-koblingen ude af de eksisterende tests (no-op).
const noopFormationMandate = async () => ({ skipped: "test-noop" });
function upsert(args) {
  return upsertOwnTeamProfile({
    allocateStarterSquad: noopAllocate,
    runAcademyCohort: noopRunAcademyCohort,
    academyEnabled: academyDisabled,
    reconcileAiTeams: noopReconcileAiTeams,
    reconcilePoolCalendar: noopReconcileCalendar,
    assignYouthGroups: noopAssignYouthGroups,
    ensureFormationMandate: noopFormationMandate,
    ...args,
  });
}

function seedTeams({ division, count, league_division_id = null, is_ai = false, is_frozen = false, is_test_account = false }) {
  const kind = is_ai ? "ai" : is_frozen ? "frozen" : is_test_account ? "test" : "human";
  return Array.from({ length: count }, (_, index) => ({
    id: `seed-div${division}-${kind}-${index}`,
    user_id: `seed-user-${division}-${kind}-${index}`,
    name: `Seed ${division} ${kind} ${index}`,
    division,
    league_division_id,
    is_ai,
    is_frozen,
    is_test_account,
  }));
}

// #1608 Task 9: de 8 div-4-puljer (tier 4) som migration 2026-06-21-league-divisions-
// pyramid.sql seeder. id 8..15 matcher seed-rækkefølgen (tier1×1, tier2×2, tier3×4,
// tier4×8 → div-4-puljerne er id 8-15). Selve id-tallene er vilkårlige for testen;
// kun "8 distinkte tier-4-puljer" betyder noget.
function seedDiv4Pools() {
  return Array.from({ length: 8 }, (_, index) => ({
    id: 8 + index,
    tier: MANAGER_ENTRY_DIVISION,
    pool_index: index,
    label: `Division 4 — ${String.fromCharCode(65 + index)}`,
  }));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function matchesFilters(row, filters = []) {
  return filters.every((filter) => {
    if (filter.type === "eq") {
      return row?.[filter.column] === filter.value;
    }

    if (filter.type === "in") {
      return filter.values.includes(row?.[filter.column]);
    }

    if (filter.type === "ilike") {
      return String(row?.[filter.column] ?? "").toLowerCase() === String(filter.value ?? "").toLowerCase();
    }

    if (filter.type === "is") {
      // Kun null-tilfældet bruges (race-sikker guard: WHERE col IS NULL).
      return filter.value === null ? (row?.[filter.column] == null) : row?.[filter.column] === filter.value;
    }

    if (filter.type === "or") {
      // #5536: puljernes senior-scope, .or("squad.is.null,squad.eq.senior")
      // (squads.withSeniorSquadScope). Enhver anden operator fælder højlydt.
      return filter.conds.some((cond) => {
        const [col, op, ...rest] = String(cond).split(".");
        const raw = rest.join(".");
        if (op === "is") return (row?.[col] ?? null) === (raw === "null" ? null : raw);
        if (op === "eq") return row?.[col] === raw;
        throw new Error(`mock: uunderstøttet .or()-operator "${op}" i "${cond}"`);
      });
    }

    return true;
  });
}

// insertErrors/updateErrors: { [table]: [{ error, seedRows? }, ...] } — kø der
// forbruges pr. forsøg. Modellerer #1264-racet: applikations-precheck (select)
// ser INTET, men DB'en afviser insert/update med 23505 fordi en samtidig
// transaktion nåede at committe (seedRows = den samtidige vinders rækker).
function createSupabaseDouble({ teams = [], boardProfiles = [], leagueDivisions = [], riders = [], seasons = [], insertErrors = {}, updateErrors = {} } = {}) {
  const state = {
    teams: clone(teams),
    board_profiles: clone(boardProfiles),
    league_divisions: clone(leagueDivisions),
    riders: clone(riders),
    seasons: clone(seasons),
    updates: [],
    inserts: [],
    insertErrorQueues: clone(insertErrors),
    updateErrorQueues: clone(updateErrors),
  };

  function createSelectQuery(table) {
    const filters = [];
    let limitCount = null;
    let rangeFrom = null;
    let rangeTo = null;

    const execute = () => {
      let rows = clone(state[table] || []).filter((row) => matchesFilters(row, filters));
      if (limitCount !== null) {
        rows = rows.slice(0, limitCount);
      }
      if (rangeFrom !== null) {
        rows = rows.slice(rangeFrom, rangeTo + 1);
      }

      return { data: rows, error: null };
    };

    const query = {
      select() {
        return query;
      },
      ilike(column, value) {
        filters.push({ type: "ilike", column, value });
        return query;
      },
      eq(column, value) {
        filters.push({ type: "eq", column, value });
        return query;
      },
      in(column, values) {
        filters.push({ type: "in", column, values });
        return query;
      },
      or(expr) {
        filters.push({ type: "or", conds: String(expr).split(",") });
        return query;
      },
      order() {
        return query;
      },
      limit(value) {
        limitCount = value;
        return query;
      },
      // #8967-review: pickDivisionForNewTeam paginerer holdene (fetchAllRows).
      range(from, to) {
        rangeFrom = from;
        rangeTo = to;
        return query;
      },
      single() {
        const result = execute();
        return Promise.resolve({
          data: result.data[0] || null,
          error: null,
        });
      },
      maybeSingle() {
        const result = execute();
        return Promise.resolve({
          data: result.data[0] || null,
          error: null,
        });
      },
      then(resolve, reject) {
        return Promise.resolve(execute()).then(resolve, reject);
      },
    };

    return query;
  }

  function consumeQueuedError(queues, table) {
    const entry = (queues[table] || []).shift();
    if (!entry) {
      return null;
    }

    for (const row of entry.seedRows || []) {
      state[table] = state[table] || [];
      state[table].push(clone(row));
    }

    return { data: null, error: clone(entry.error) };
  }

  function createUpdateQuery(table, payload) {
    const filters = [];

    const execute = () => {
      const queued = consumeQueuedError(state.updateErrorQueues, table);
      if (queued) {
        return queued;
      }

      const target = (state[table] || []).find((row) => matchesFilters(row, filters));
      if (!target) {
        return { data: null, error: { message: `${table} row not found` } };
      }

      Object.assign(target, clone(payload));
      state.updates.push({ table, payload: clone(payload), filters: clone(filters) });
      return { data: clone(target), error: null };
    };

    const query = {
      eq(column, value) {
        filters.push({ type: "eq", column, value });
        return query;
      },
      is(column, value) {
        filters.push({ type: "is", column, value });
        return query;
      },
      select() {
        return query;
      },
      single() {
        return Promise.resolve(execute());
      },
      then(resolve, reject) {
        return Promise.resolve(execute()).then(resolve, reject);
      },
    };

    return query;
  }

  function createInsertQuery(table, payload) {
    const rows = Array.isArray(payload) ? payload : [payload];

    const execute = () => {
      const queued = consumeQueuedError(state.insertErrorQueues, table);
      if (queued) {
        return queued;
      }

      const insertedRows = rows.map((row, index) => {
        const nextIndex = (state[table] || []).length + index + 1;
        return {
          id: row.id || `${table}-${nextIndex}`,
          ...clone(row),
        };
      });

      for (const row of insertedRows) {
        state[table].push(clone(row));
      }

      state.inserts.push({ table, rows: clone(insertedRows) });
      return {
        data: insertedRows.length === 1 ? clone(insertedRows[0]) : clone(insertedRows),
        error: null,
      };
    };

    const query = {
      select() {
        return query;
      },
      single() {
        return Promise.resolve(execute());
      },
      then(resolve, reject) {
        return Promise.resolve(execute()).then(resolve, reject);
      },
    };

    return query;
  }

  return {
    state,
    from(table) {
      return {
        select() {
          return createSelectQuery(table);
        },
        update(payload) {
          return createUpdateQuery(table, payload);
        },
        insert(payload) {
          return createInsertQuery(table, payload);
        },
      };
    },
  };
}

test("upsertOwnTeamProfile creates a missing team and bootstraps a board profile", async () => {
  const supabase = createSupabaseDouble();

  const result = await upsert({
    supabase,
    userId: "user-1",
    name: "  Team Nova  ",
    managerName: "  Alex  ",
  });

  assert.equal(result.created, true);
  assert.equal(result.boardProfileCreated, true);
  assert.equal(result.team.name, "Team Nova");
  assert.equal(result.team.manager_name, "Alex");
  assert.equal(supabase.state.teams.length, 1);
  assert.equal(supabase.state.board_profiles.length, 1);
  assert.equal(supabase.state.board_profiles[0].team_id, result.team.id);
});

test("upsertOwnTeamProfile sætter sponsor_income og balance til de delte konstanter (07a regression)", async () => {
  // Slice 07a: locker sponsor_income til SPONSOR_INCOME_BASE (240K) i stedet for stale 260K.
  // Skal fejle hvis nogen rører ved DEFAULT_TEAM_VALUES uden at opdatere DB-default i samme commit.
  assert.equal(SPONSOR_INCOME_BASE, 240000, "DB-default i schema.sql:31 er 240000");
  assert.equal(INITIAL_BALANCE, 500000, "DB-default i schema.sql:59 er 500000 (#1717)");

  const supabase = createSupabaseDouble({ leagueDivisions: seedDiv4Pools() });
  const result = await upsert({
    supabase,
    userId: "user-1",
    name: "Sponsor Check",
    managerName: "Manager",
  });

  assert.equal(result.team.sponsor_income, SPONSOR_INCOME_BASE);
  assert.equal(result.team.balance, INITIAL_BALANCE);
  // #1608 bund-op: en ny manager kommer ind fra BUNDEN (tier 4 = MANAGER_ENTRY_DIVISION),
  // ikke længere fra toppen (div 1).
  assert.equal(result.team.division, MANAGER_ENTRY_DIVISION);
});

// ── #1608 Task 9 · bund-op pulje-bevidst signup-placering ──────────────────────
// Erstatter de tidligere #962 fyld-fra-toppen-tests. Nye ægte managere placeres i
// den mindst-fyldte div-4-pulje (tier 4 = bunden), ikke i div 1 fra toppen.

test("#1608 bund-op: første nye manager lander i en div-4-pulje (tier 4), ikke div 1", async () => {
  const pools = seedDiv4Pools();
  const supabase = createSupabaseDouble({ leagueDivisions: pools });

  const result = await upsert({
    supabase,
    userId: "user-new",
    name: "Bottom Up One",
    managerName: "Manager",
  });

  assert.equal(result.team.division, MANAGER_ENTRY_DIVISION, "ny manager kommer ind i tier 4");
  // Holdet skal være pulje-allokeret (league_division_id sat til en af de 8 div-4-puljer).
  assert.ok(
    pools.some((pool) => pool.id === result.team.league_division_id),
    "holdet skal placeres i en faktisk div-4-pulje",
  );
});

test("#1608 bund-op: nye managere fordeles på den MINDST-fyldte div-4-pulje", async () => {
  const pools = seedDiv4Pools();
  // Forskyd belastningen: første pulje (id 8) har allerede 2 hold, de øvrige 0.
  const supabase = createSupabaseDouble({
    leagueDivisions: pools,
    teams: seedTeams({ division: MANAGER_ENTRY_DIVISION, count: 2, league_division_id: pools[0].id }),
  });

  const result = await upsert({
    supabase,
    userId: "user-new",
    name: "Least Filled Pool",
    managerName: "Manager",
  });

  assert.equal(result.team.division, MANAGER_ENTRY_DIVISION);
  // pool[0] har 2 hold → ny manager må IKKE lande der; en tom pulje er mindst-fyldt.
  assert.notEqual(result.team.league_division_id, pools[0].id, "fyldt pulje skal undgås");
  assert.ok(
    pools.slice(1).some((pool) => pool.id === result.team.league_division_id),
    "ny manager lander i en af de tomme div-4-puljer",
  );
});

test("#1608 bund-op: blød cap — div-4-puljer må vokse forbi POOL_TARGET_SIZE når alle er fulde", async () => {
  // Alle 8 div-4-puljer fyldt til POOL_TARGET_SIZE → ny manager skal STADIG placeres
  // (blød cap). Vi lander i den mindst-fyldte pulje, som ved jævn fyldning er en
  // vilkårlig pulje, men placeringen må aldrig fejle eller efterlade NULL pulje.
  const pools = seedDiv4Pools();
  const teams = pools.flatMap((pool) =>
    seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE, league_division_id: pool.id }),
  );
  const supabase = createSupabaseDouble({ leagueDivisions: pools, teams });

  const result = await upsert({
    supabase,
    userId: "user-new",
    name: "Soft Cap Overflow",
    managerName: "Manager",
  });

  assert.equal(result.team.division, MANAGER_ENTRY_DIVISION, "blød cap → stadig tier 4");
  assert.ok(
    pools.some((pool) => pool.id === result.team.league_division_id),
    "blød cap → holdet får stadig en faktisk div-4-pulje (ingen NULL)",
  );
});

// #6650: prod-formen. Hver aktiv D4-pulje står på POOL_TARGET_SIZE, fyldt op med AI
// omkring puljens rigtige managere. Unikke id'er pr. pulje.
function seedAiFilledPool(pool, realManagers) {
  const tag = (t) => ({ ...t, id: `${t.id}-p${pool.id}`, user_id: `${t.user_id}-p${pool.id}` });
  return [
    ...seedTeams({ division: MANAGER_ENTRY_DIVISION, count: realManagers, league_division_id: pool.id }).map(tag),
    ...seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE - realManagers, league_division_id: pool.id, is_ai: true }).map(tag),
  ];
}

// #5642 S4-formen (pyramide 1/2/4/4): D4 har stadig 8 rækker i league_divisions,
// men E-H er pensioneret (retired_at sat). Kun A-D er et nyt holds mål.
function seedS4Div4Pools() {
  return seedDiv4Pools().map((pool) => (
    pool.pool_index >= 4 ? { ...pool, retired_at: "2026-09-27T20:00:00Z" } : { ...pool, retired_at: null }
  ));
}

test("#6650: entry-divisionen er bunden (Division 4)", () => {
  assert.equal(MANAGER_ENTRY_DIVISION, MAX_DIVISION);
  assert.equal(MANAGER_ENTRY_DIVISION, 4);
});

test("#6650: alle D4-puljer AI-fyldt til 24 → ny manager lander i puljen med færrest rigtige managere", async () => {
  const pools = seedS4Div4Pools();
  const active = pools.filter((p) => p.retired_at == null);
  // Prod 15/10: 5/5/5/5. Her 5/5/4/5, så C er den eneste med færrest.
  const teams = active.flatMap((pool, i) => seedAiFilledPool(pool, i === 2 ? 4 : 5));
  const supabase = createSupabaseDouble({ leagueDivisions: pools, teams });

  const result = await upsert({
    supabase, userId: "user-even-spread", name: "Even Spread", managerName: "Manager",
  });

  assert.equal(result.team.division, MAX_DIVISION);
  assert.equal(result.team.league_division_id, active[2].id, "færrest rigtige managere vinder, ikke færrest AI");
});

test("#5642 S4: en ny manager lander i en AKTIV D4-pulje (A-D), aldrig i en pensioneret (E-H)", async () => {
  const pools = seedS4Div4Pools();
  const active = pools.filter((p) => p.retired_at == null);
  // A-D er AI-fyldte med 3 managere hver, E-H tomme: uden retired-filteret ville E vinde.
  const teams = active.flatMap((pool) => seedAiFilledPool(pool, 3));
  const supabase = createSupabaseDouble({ leagueDivisions: pools, teams });

  const result = await upsert({
    supabase, userId: "user-s4-d4", name: "S4 Newcomer", managerName: "Manager",
  });

  assert.equal(result.team.division, MAX_DIVISION);
  assert.ok(active.some((p) => p.id === result.team.league_division_id),
    `skal lande i D4 A-D, landede i ${result.team.league_division_id}`);
});

test("#5642 choosePoolForNewTeam: en pensioneret pulje tæller hverken i mætnings-testen eller valget", () => {
  const pools = seedS4Div4Pools();
  const active = pools.filter((p) => p.retired_at == null);
  const teams = active.flatMap((pool) => seedAiFilledPool(pool, 2));

  const choice = choosePoolForNewTeam({ pools, teams });

  assert.equal(choice.division, MAX_DIVISION);
  assert.equal(choice.leagueDivisionId, active[0].id, "lige fordelt → deterministisk den første aktive pulje");
});

test("#8967 choosePoolForNewTeam: Division 3-gruppen med færrest menneskehold vinder over Division 4", () => {
  const pools = seedDiv4Pools().slice(0, 2);
  const d3 = { id: 50, tier: 3, pool_index: 0, retired_at: null };
  const teams = [...pools.flatMap((pool) => seedAiFilledPool(pool, 1)), ...seedAiFilledPool(d3, 0)];

  const choice = choosePoolForNewTeam({ pools: [d3, ...pools], teams });

  assert.deepEqual(choice, { division: 3, leagueDivisionId: d3.id });
});

test("#8967 choosePoolForNewTeam: Division 1 og 2 er aldrig et nyt holds mål, heller ikke tomme", () => {
  const pools = seedDiv4Pools().slice(0, 2);
  const d1 = { id: 60, tier: 1, pool_index: 0, retired_at: null };
  const d2 = { id: 61, tier: 2, pool_index: 0, retired_at: null };
  const teams = pools.flatMap((pool) => seedAiFilledPool(pool, 5));

  const choice = choosePoolForNewTeam({ pools: [d1, d2, ...pools], teams });

  assert.equal(choice.division, 4);
  assert.ok(pools.some((p) => p.id === choice.leagueDivisionId));
});

test("#8967 choosePoolForNewTeam: Division 3 og 4 lige → Division 3", () => {
  const d4 = seedDiv4Pools()[0];
  const d3 = { id: 50, tier: 3, pool_index: 0, retired_at: null };
  const teams = [...seedAiFilledPool(d4, 2), ...seedAiFilledPool(d3, 2)];

  assert.deepEqual(choosePoolForNewTeam({ pools: [d4, d3], teams }), { division: 3, leagueDivisionId: d3.id });
});

test("#8967 pickDivisionForNewTeam: læser Division 3 og 4 og lander i Division 3 ved færrest menneskehold", async () => {
  const d4Pools = seedS4Div4Pools();
  const d3 = { id: 70, tier: 3, pool_index: 0, retired_at: null, label: "Division 3 — A" };
  const teams = [
    ...d4Pools.filter((p) => p.retired_at == null).flatMap((pool) => seedAiFilledPool(pool, 4)),
    ...seedAiFilledPool(d3, 1),
  ];
  const supabase = createSupabaseDouble({ leagueDivisions: [...d4Pools, d3], teams });

  const result = await upsert({ supabase, userId: "user-d3", name: "Division Three", managerName: "Manager" });

  assert.equal(result.team.division, 3);
  assert.equal(result.team.league_division_id, d3.id);
});

test("#5536 pickDivisionForNewTeam: en ungdomspulje med samme tier er aldrig et nyt holds pulje", async () => {
  const pools = seedS4Div4Pools().map((p) => ({ ...p, squad: "senior" }));
  // Tom U23-pulje i entry-tieren: uden senior-scope ville den se "ikke mættet" ud,
  // og holdet ville lande i ungdomspuljen.
  const youthPool = { id: 900, tier: MANAGER_ENTRY_DIVISION, pool_index: 0, squad: "u23", retired_at: null };
  const teams = pools.filter((p) => p.retired_at == null).flatMap((pool) => seedAiFilledPool(pool, 2));
  const supabase = createSupabaseDouble({ leagueDivisions: [...pools, youthPool], teams });

  const result = await upsert({
    supabase, userId: "user-youth-guard", name: "Senior Only", managerName: "Manager",
  });

  assert.notEqual(result.team.league_division_id, youthPool.id);
  assert.equal(result.team.division, MAX_DIVISION);
});

test("ledig plads vinder: 7 af 8 puljer ved 24, 1 ved 23 → lander i den ene under-fyldte pulje", async () => {
  // Låser .every()-semantikken: mætning kræver at HVER pulje individuelt er ved
  // POOL_TARGET_SIZE, ikke et aggregat/gennemsnit.
  const entryPools = seedDiv4Pools();
  const underFilledPool = entryPools[entryPools.length - 1];
  const saturatedPools = entryPools.slice(0, -1);

  const teams = [
    ...saturatedPools.flatMap((pool) =>
      seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE, league_division_id: pool.id }),
    ),
    ...seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE - 1, league_division_id: underFilledPool.id }),
  ];
  const supabase = createSupabaseDouble({ leagueDivisions: entryPools, teams });

  const result = await upsert({
    supabase, userId: "user-near-full", name: "Almost Saturated", managerName: "Manager",
  });

  assert.equal(result.team.division, MANAGER_ENTRY_DIVISION);
  assert.equal(
    result.team.league_division_id,
    underFilledPool.id,
    "holdet skal lande i den ene under-fyldte pulje (23 < POOL_TARGET_SIZE), ikke en mættet",
  );
});

test("#1608 bund-op: AI-, test- og frosne hold tæller ikke mod pulje-fyldningen", async () => {
  const pools = seedDiv4Pools();
  // pool[0] er proppet med AI/test/frosne hold (skal ignoreres) + 0 rigtige.
  // pool[1] har 3 rigtige hold. Mindst-fyldte (efter ægte filter) = pool[0] (0 rigtige).
  const supabase = createSupabaseDouble({
    leagueDivisions: pools,
    teams: [
      ...seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE, league_division_id: pools[0].id, is_ai: true }),
      ...seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE, league_division_id: pools[0].id, is_test_account: true }),
      ...seedTeams({ division: MANAGER_ENTRY_DIVISION, count: 3, league_division_id: pools[1].id }),
    ],
  });

  const result = await upsert({
    supabase,
    userId: "user-new",
    name: "Counts Humans Only",
    managerName: "Manager",
  });

  assert.equal(result.team.division, MANAGER_ENTRY_DIVISION);
  // pool[0] har 0 RIGTIGE hold (kun AI/test) → den (eller en anden tom pulje) er mindst-
  // fyldt; pool[1] med 3 rigtige hold må ikke vælges over en tom pulje.
  assert.notEqual(result.team.league_division_id, pools[1].id, "ægte filter ignorerer AI/test");
});

test("#1608 bund-op: graceful fallback — uden seeded puljer placeres holdet i tier 4 med NULL pulje", async () => {
  // Pre-migration / minimal-mock-edge: ingen league_divisions-rækker. Placeringen må
  // ikke kaste; holdet kommer stadig ind i tier 4 (division), league_division_id = null.
  const supabase = createSupabaseDouble({ leagueDivisions: [] });

  const result = await upsert({
    supabase,
    userId: "user-new",
    name: "No Pools Yet",
    managerName: "Manager",
  });

  assert.equal(result.team.division, MANAGER_ENTRY_DIVISION);
  assert.equal(result.team.league_division_id, null);
});

test("upsertOwnTeamProfile updates the existing team without duplicating the board profile", async () => {
  const supabase = createSupabaseDouble({
    teams: [
      {
        id: "team-1",
        user_id: "user-1",
        name: "Old Name",
        manager_name: "Old Manager",
        balance: 750,
        sponsor_income: 125,
      },
    ],
    boardProfiles: [
      { id: "board-1", team_id: "team-1" },
    ],
  });

  const result = await upsert({
    supabase,
    userId: "user-1",
    existingTeam: clone(supabase.state.teams[0]),
    name: "New Name",
    managerName: "New Manager",
  });

  assert.equal(result.created, false);
  assert.equal(result.boardProfileCreated, false);
  assert.equal(result.team.name, "New Name");
  assert.equal(result.team.manager_name, "New Manager");
  assert.equal(supabase.state.board_profiles.length, 1);
});

test("upsertOwnTeamProfile repairs legacy signup placeholder economy values", async () => {
  const supabase = createSupabaseDouble({
    teams: [
      {
        id: "team-1",
        user_id: "user-1",
        name: "Placeholder",
        manager_name: null,
        balance: 500,
        sponsor_income: 100,
      },
    ],
  });

  const result = await upsert({
    supabase,
    userId: "user-1",
    existingTeam: clone(supabase.state.teams[0]),
    name: "Chris Machines",
    managerName: "Chris",
  });

  assert.equal(result.created, false);
  assert.equal(result.team.balance, INITIAL_BALANCE);
  assert.equal(result.team.sponsor_income, SPONSOR_INCOME_BASE);
  assert.equal(result.boardProfileCreated, true);
  assert.equal(supabase.state.board_profiles[0].plan_start_balance, INITIAL_BALANCE);
  assert.equal(supabase.state.board_profiles[0].plan_start_sponsor_income, SPONSOR_INCOME_BASE);
});

test("upsertOwnTeamProfile does not overwrite real existing economy values", async () => {
  const supabase = createSupabaseDouble({
    teams: [
      {
        id: "team-1",
        user_id: "user-1",
        name: "Existing",
        manager_name: "Manager",
        balance: 750000,
        sponsor_income: 216000,
      },
    ],
    boardProfiles: [
      { id: "board-1", team_id: "team-1" },
    ],
  });

  const result = await upsert({
    supabase,
    userId: "user-1",
    existingTeam: clone(supabase.state.teams[0]),
    name: "Existing Renamed",
    managerName: "Manager",
  });

  assert.equal(result.team.balance, 750000);
  assert.equal(result.team.sponsor_income, 216000);
  assert.equal(result.boardProfileCreated, false);
});

test("upsertOwnTeamProfile rejects duplicate team names case-insensitively", async () => {
  const supabase = createSupabaseDouble({
    teams: [
      {
        id: "team-1",
        user_id: "user-1",
        name: "Alpha",
        manager_name: "Alex",
        balance: 500,
        sponsor_income: 100,
      },
      {
        id: "team-2",
        user_id: "user-2",
        name: "Rival Squad",
        manager_name: "Rival",
        balance: 500,
        sponsor_income: 100,
      },
    ],
  });

  await assert.rejects(
    () => upsert({
      supabase,
      userId: "user-1",
      existingTeam: clone(supabase.state.teams[0]),
      name: "rival squad",
      managerName: "Alex",
    }),
    (error) => error.statusCode === 409 && error.message.includes("allerede taget"),
  );
});

test("upsertOwnTeamProfile validates manager and team name lengths", async () => {
  const supabase = createSupabaseDouble();

  await assert.rejects(
    () => upsert({
      supabase,
      userId: "user-1",
      name: "AB",
      managerName: "Alex",
    }),
    (error) => error.statusCode === 400 && error.message.includes("Holdnavn"),
  );

  await assert.rejects(
    () => upsert({
      supabase,
      userId: "user-1",
      name: "Valid Team",
      managerName: "A",
    }),
    (error) => error.statusCode === 400 && error.message.includes("Managernavn"),
  );
});

// ── #1264 · Race-conditions: 23505-håndtering (empirisk bekræftet i load-testen) ──

function uniqueViolation({ constraint, keyDetail }) {
  return {
    code: "23505",
    message: `duplicate key value violates unique constraint "${constraint}"`,
    details: `Key ${keyDetail} already exists.`,
  };
}

const WINNER_TEAM = {
  id: "team-winner",
  user_id: "user-1",
  name: "Team Nova",
  manager_name: "Alex",
  balance: INITIAL_BALANCE,
  sponsor_income: SPONSOR_INCOME_BASE,
  division: 1,
  is_ai: false,
  is_test_account: false,
  is_frozen: false,
};

test("#1264 dobbelt-bootstrap: user_id-konflikt returnerer eksisterende hold idempotent (ikke 500)", async () => {
  // To samtidige PUT /api/teams/my for samme bruger: vinderen committer mellem
  // taberens precheck og insert → 23505 på teams_user_id_unique_idx.
  const supabase = createSupabaseDouble({
    insertErrors: {
      teams: [{
        error: uniqueViolation({ constraint: "teams_user_id_unique_idx", keyDetail: "(user_id)=(user-1)" }),
        seedRows: [WINNER_TEAM],
      }],
    },
  });

  const result = await upsert({
    supabase,
    userId: "user-1",
    name: "Team Nova",
    managerName: "Alex",
  });

  assert.equal(result.created, false);
  assert.equal(result.team.id, "team-winner");
  assert.equal(supabase.state.teams.length, 1);
  // Selvhelende: taber-kaldet sikrer stadig board-profilen for vinder-holdet.
  assert.equal(result.boardProfileCreated, true);
  assert.equal(supabase.state.board_profiles.length, 1);
  assert.equal(supabase.state.board_profiles[0].team_id, "team-winner");
});

test("#1264 navne-konflikt ved insert: bounded retry med suffiks giver holdet et nyt navn", async () => {
  // To FORSKELLIGE brugere racer om samme navn: taberen får 23505 på
  // teams_name_lower_unique_idx og skal ende med et fungerende hold (suffiks),
  // ikke en hold-løs konto.
  const supabase = createSupabaseDouble({
    insertErrors: {
      teams: [{
        error: uniqueViolation({ constraint: "teams_name_lower_unique_idx", keyDetail: "(lower(name))=(team nova)" }),
        seedRows: [WINNER_TEAM],
      }],
    },
  });

  const result = await upsert({
    supabase,
    userId: "user-2",
    name: "Team Nova",
    managerName: "Bobby",
  });

  assert.equal(result.created, true);
  assert.equal(result.team.name, "Team Nova 2");
  assert.equal(result.team.user_id, "user-2");
  assert.equal(supabase.state.teams.length, 2);
});

test("#1264 dobbelt-bootstrap med samme navn: navne-konflikt → retry → user_id-konflikt konvergerer idempotent", async () => {
  // Postgres kan rapportere 23505 på navne-indexet FØR user_id-indexet for
  // samme insert. Suffiks-retry skal derefter ramme user_id-konflikten og
  // konvergere til vinderens hold — ingen uendelig løkke, ingen 500.
  const supabase = createSupabaseDouble({
    boardProfiles: [{ id: "board-1", team_id: "team-winner" }],
    insertErrors: {
      teams: [
        {
          error: uniqueViolation({ constraint: "teams_name_lower_unique_idx", keyDetail: "(lower(name))=(team nova)" }),
          seedRows: [WINNER_TEAM],
        },
        {
          error: uniqueViolation({ constraint: "teams_user_id_unique_idx", keyDetail: "(user_id)=(user-1)" }),
        },
      ],
    },
  });

  const result = await upsert({
    supabase,
    userId: "user-1",
    name: "Team Nova",
    managerName: "Alex",
  });

  assert.equal(result.created, false);
  assert.equal(result.team.id, "team-winner");
  assert.equal(result.boardProfileCreated, false);
  assert.equal(supabase.state.teams.length, 1);
});

test("#1264 navne-konflikt: bounded retry opgiver med 409 efter alle forsøg", async () => {
  const nameConflict = () => ({
    error: uniqueViolation({ constraint: "teams_name_lower_unique_idx", keyDetail: "(lower(name))=(team nova)" }),
  });
  const supabase = createSupabaseDouble({
    insertErrors: {
      // 1 originalt forsøg + 3 retries — alle afvist.
      teams: [nameConflict(), nameConflict(), nameConflict(), nameConflict()],
    },
  });

  await assert.rejects(
    () => upsert({
      supabase,
      userId: "user-2",
      name: "Team Nova",
      managerName: "Bobby",
    }),
    (error) => error.statusCode === 409 && error.message.includes("allerede taget"),
  );

  assert.equal(supabase.state.teams.length, 0);
});

test("#1264 board-profil-konflikt (UNIQUE team_id+plan_type) behandles som allerede oprettet", async () => {
  const supabase = createSupabaseDouble({
    insertErrors: {
      board_profiles: [{
        error: uniqueViolation({ constraint: "board_profiles_team_id_plan_type_key", keyDetail: "(team_id, plan_type)=(teams-1, 1yr)" }),
      }],
    },
  });

  const result = await upsert({
    supabase,
    userId: "user-1",
    name: "Team Nova",
    managerName: "Alex",
  });

  assert.equal(result.created, true);
  assert.equal(result.boardProfileCreated, false);
});

test("#1264 rename til navn taget i race-vinduet giver 409 (ingen auto-suffiks på opdatering)", async () => {
  const supabase = createSupabaseDouble({
    teams: [
      {
        id: "team-mine",
        user_id: "user-2",
        name: "My Old Name",
        manager_name: "Bobby",
        balance: INITIAL_BALANCE,
        sponsor_income: SPONSOR_INCOME_BASE,
      },
    ],
    boardProfiles: [{ id: "board-1", team_id: "team-mine" }],
    updateErrors: {
      teams: [{
        error: uniqueViolation({ constraint: "teams_name_lower_unique_idx", keyDetail: "(lower(name))=(team nova)" }),
        seedRows: [WINNER_TEAM],
      }],
    },
  });

  await assert.rejects(
    () => upsert({
      supabase,
      userId: "user-2",
      existingTeam: clone(supabase.state.teams[0]),
      name: "Team Nova",
      managerName: "Bobby",
    }),
    (error) => error.statusCode === 409 && error.message.includes("allerede taget"),
  );
});

// ── #1560 · starter-squad-allokering koblet til hold-oprettelse ────────────────

test("#1560 created===true udløser starter-squad-allokering for det nye hold", async () => {
  const supabase = createSupabaseDouble();
  const calls = [];
  const recordingAllocate = async (_sb, teamId) => { calls.push(teamId); return { assigned: 8 }; };

  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    name: "Fresh Squad",
    managerName: "Manager",
    allocateStarterSquad: recordingAllocate,
    runAcademyCohort: noopRunAcademyCohort,
    academyEnabled: academyDisabled,
  });

  assert.equal(result.created, true);
  assert.equal(calls.length, 1, "allokering kaldt præcis én gang");
  assert.equal(calls[0], result.team.id, "allokering for det nye holds id");
});

test("#1560 created===false (rename) udløser IKKE allokering", async () => {
  const supabase = createSupabaseDouble({
    teams: [{
      id: "team-1", user_id: "user-1", name: "Old Name", manager_name: "Old Manager",
      balance: INITIAL_BALANCE, sponsor_income: SPONSOR_INCOME_BASE,
    }],
    boardProfiles: [{ id: "board-1", team_id: "team-1" }],
  });
  const calls = [];
  const recordingAllocate = async (_sb, teamId) => { calls.push(teamId); return { assigned: 8 }; };

  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    existingTeam: clone(supabase.state.teams[0]),
    name: "New Name",
    managerName: "New Manager",
    allocateStarterSquad: recordingAllocate,
    runAcademyCohort: noopRunAcademyCohort,
    academyEnabled: academyDisabled,
  });

  assert.equal(result.created, false);
  assert.equal(calls.length, 0, "rename må ikke allokere ny start-trup");
});

test("#1560 allokerings-fejl boblede op (holdet efterlades ikke stille tomt)", async () => {
  const supabase = createSupabaseDouble();
  const failingAllocate = async () => { throw new Error("derive nede"); };

  await assert.rejects(
    () => upsertOwnTeamProfile({
      supabase,
      userId: "user-err",
      name: "Will Fail",
      managerName: "Manager",
      allocateStarterSquad: failingAllocate,
    }),
    (error) => error.statusCode === 500 && error.message.includes("start-truppen kunne ikke tildeles"),
  );
});

test("#1560 created===false ved user_id-race udløser IKKE allokering (vinderen ejer truppen)", async () => {
  const supabase = createSupabaseDouble({
    insertErrors: {
      teams: [{
        error: uniqueViolation({ constraint: "teams_user_id_unique_idx", keyDetail: "(user_id)=(user-1)" }),
        seedRows: [WINNER_TEAM],
      }],
    },
  });
  const calls = [];
  const recordingAllocate = async (_sb, teamId) => { calls.push(teamId); return { assigned: 8 }; };

  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    name: "Team Nova",
    managerName: "Alex",
    allocateStarterSquad: recordingAllocate,
    runAcademyCohort: noopRunAcademyCohort,
    academyEnabled: academyDisabled,
  });

  assert.equal(result.created, false);
  assert.equal(calls.length, 0, "taber-kaldet må ikke allokere — vinderen gjorde det");
});

// ── Akademi-kuld koblet til hold-oprettelse (forever-relaunch, spejler #1560) ──

test("akademi: nyt hold (created===true) med flag ON får ét akademi-kuld for sit holds-id", async () => {
  const supabase = createSupabaseDouble();
  const academyCalls = [];
  const recordingAcademy = async (_sb, teamId) => { academyCalls.push(teamId); return { teamId, candidates: 4 }; };

  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    name: "Fresh Academy",
    managerName: "Manager",
    allocateStarterSquad: noopAllocate,
    runAcademyCohort: recordingAcademy,
    academyEnabled: async () => true,
  });

  assert.equal(result.created, true);
  assert.equal(academyCalls.length, 1, "akademi-kuld seedet præcis én gang");
  assert.equal(academyCalls[0], result.team.id, "akademi-kuld for det nye holds id");
});

test("akademi: flag OFF seeder INTET kuld (global gate)", async () => {
  const supabase = createSupabaseDouble();
  const academyCalls = [];
  const recordingAcademy = async (_sb, teamId) => { academyCalls.push(teamId); return { teamId, candidates: 4 }; };

  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    name: "No Academy Yet",
    managerName: "Manager",
    allocateStarterSquad: noopAllocate,
    runAcademyCohort: recordingAcademy,
    academyEnabled: async () => false,
  });

  assert.equal(result.created, true);
  assert.equal(academyCalls.length, 0, "flag OFF → ingen akademi-seeding");
});

test("akademi: rename (created===false) seeder INTET kuld", async () => {
  const supabase = createSupabaseDouble({
    teams: [{
      id: "team-1", user_id: "user-1", name: "Old Name", manager_name: "Old Manager",
      balance: INITIAL_BALANCE, sponsor_income: SPONSOR_INCOME_BASE,
    }],
    boardProfiles: [{ id: "board-1", team_id: "team-1" }],
  });
  const academyCalls = [];
  const recordingAcademy = async (_sb, teamId) => { academyCalls.push(teamId); return { teamId, candidates: 4 }; };

  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    existingTeam: clone(supabase.state.teams[0]),
    name: "New Name",
    managerName: "New Manager",
    allocateStarterSquad: noopAllocate,
    runAcademyCohort: recordingAcademy,
    academyEnabled: async () => true,
  });

  assert.equal(result.created, false);
  assert.equal(academyCalls.length, 0, "rename må ikke seede akademi-kuld");
});

test("akademi: kuld-fejl er IKKE-fatal — signup lykkes og start-truppen er tildelt", async () => {
  // Bevidst delvis-fejl-adfærd: et manglende akademi er en blødere, genoprettelig
  // blindgyde end en blokeret signup. En fejl i akademi-seedingen fanges (Sentry +
  // console.error) og signup fortsætter — holdet beholder sin start-trup.
  const supabase = createSupabaseDouble();
  const squadCalls = [];
  const recordingAllocate = async (_sb, teamId) => { squadCalls.push(teamId); return { assigned: 8 }; };
  const failingAcademy = async () => { throw new Error("derive nede"); };

  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    name: "Academy Soft Fail",
    managerName: "Manager",
    allocateStarterSquad: recordingAllocate,
    runAcademyCohort: failingAcademy,
    academyEnabled: async () => true,
  });

  assert.equal(result.created, true, "signup lykkes trods akademi-fejl");
  assert.equal(squadCalls.length, 1, "start-truppen blev tildelt");
  assert.equal(supabase.state.teams.length, 1, "holdet blev oprettet");
});

// ── #1739 · AI-fyld-trim koblet til hold-oprettelse ───────────────────────────
// Når et nyt ægte hold rykker ind i en pulje, skal ét AI-fyld-hold trimmes så
// pulje-størrelsen holdes konstant. Reconcile-stien er DI'et (reconcileAiTeams)
// så koblingen kan verificeres uden at mocke hele AI-generator-kæden.

test("#1739 created===true udløser AI-fyld-trim for den pulje holdet landede i", async () => {
  const pools = seedDiv4Pools();
  const supabase = createSupabaseDouble({ leagueDivisions: pools });
  const reconcileCalls = [];
  const recordingReconcile = async ({ poolId, openingSeasonNumber }) => {
    assert.equal(openingSeasonNumber, undefined, "#9808: et nyt hold åbner ingen sæson, så den aktive bruges");
    reconcileCalls.push(poolId);
    return { created: 0, removed: 1 };
  };

  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    name: "Trim Trigger",
    managerName: "Manager",
    allocateStarterSquad: noopAllocate,
    runAcademyCohort: noopRunAcademyCohort,
    academyEnabled: academyDisabled,
    reconcileAiTeams: recordingReconcile,
  });

  assert.equal(result.created, true);
  assert.equal(reconcileCalls.length, 1, "trim kaldt præcis én gang");
  assert.equal(reconcileCalls[0], result.team.league_division_id, "trim for holdets pulje-id");
});

test("#1739 created===false (rename) udløser IKKE AI-fyld-trim", async () => {
  const supabase = createSupabaseDouble({
    teams: [{
      id: "team-1", user_id: "user-1", name: "Old Name", manager_name: "Old Manager",
      balance: INITIAL_BALANCE, sponsor_income: SPONSOR_INCOME_BASE, league_division_id: 8,
    }],
    boardProfiles: [{ id: "board-1", team_id: "team-1" }],
  });
  const reconcileCalls = [];
  const recordingReconcile = async ({ poolId }) => { reconcileCalls.push(poolId); return { created: 0, removed: 0 }; };

  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    existingTeam: clone(supabase.state.teams[0]),
    name: "New Name",
    managerName: "New Manager",
    allocateStarterSquad: noopAllocate,
    runAcademyCohort: noopRunAcademyCohort,
    academyEnabled: academyDisabled,
    reconcileAiTeams: recordingReconcile,
  });

  assert.equal(result.created, false);
  assert.equal(reconcileCalls.length, 0, "rename må ikke trimme AI-fyld");
});

test("#1739 holdet uden pulje (league_division_id=null) udløser IKKE trim", async () => {
  // Pre-migration / mock-edge: ingen puljer → holdet får league_division_id=null.
  // Der er intet pulje-felt at trimme mod, så reconcile springes.
  const supabase = createSupabaseDouble({ leagueDivisions: [] });
  const reconcileCalls = [];
  const recordingReconcile = async ({ poolId }) => { reconcileCalls.push(poolId); return { created: 0, removed: 0 }; };

  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    name: "No Pool Trim",
    managerName: "Manager",
    allocateStarterSquad: noopAllocate,
    runAcademyCohort: noopRunAcademyCohort,
    academyEnabled: academyDisabled,
    reconcileAiTeams: recordingReconcile,
  });

  assert.equal(result.created, true);
  assert.equal(result.team.league_division_id, null);
  assert.equal(reconcileCalls.length, 0, "ingen pulje → ingen trim");
});

test("#1739 trim-fejl er IKKE-fatal — signup lykkes og holdet beholder sin trup", async () => {
  // Bevidst delvis-fejl-adfærd (samme mønster som akademi-kuldet): et utrimmet
  // AI-hold er en kosmetisk pulje-overfyldning, ikke en blokeret signup. En fejl
  // fanges og signup fortsætter.
  const pools = seedDiv4Pools();
  const supabase = createSupabaseDouble({ leagueDivisions: pools });
  const squadCalls = [];
  const recordingAllocate = async (_sb, teamId) => { squadCalls.push(teamId); return { assigned: 8 }; };
  const failingReconcile = async () => { throw new Error("AI-generator nede"); };

  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    name: "Trim Soft Fail",
    managerName: "Manager",
    allocateStarterSquad: recordingAllocate,
    runAcademyCohort: noopRunAcademyCohort,
    academyEnabled: academyDisabled,
    reconcileAiTeams: failingReconcile,
  });

  assert.equal(result.created, true, "signup lykkes trods trim-fejl");
  assert.equal(squadCalls.length, 1, "start-truppen blev tildelt");
  assert.equal(supabase.state.teams.length, 1, "holdet blev oprettet");
});

// ── #2149 · Kalender-reconcile koblet til hold-oprettelse ─────────────────────
// Aktiverer et nyt hold en sovende pulje (første ægte manager i tier 3/4), skal
// puljens løbskalender materialiseres. Stien er DI'et (reconcilePoolCalendar) så
// koblingen kan verificeres uden at mocke hele materialiserings-kæden — selve
// reconcile-logikken dækkes i tierCalendarMaterializer.test.js.

test("#2149 created===true udløser kalender-reconcile for den pulje holdet landede i", async () => {
  const pools = seedDiv4Pools();
  const supabase = createSupabaseDouble({ leagueDivisions: pools });
  const calendarCalls = [];
  const recordingCalendar = async ({ poolId }) => { calendarCalls.push(poolId); return { skipped: "has-calendar" }; };

  const result = await upsert({
    supabase,
    userId: "user-1",
    name: "Calendar Trigger",
    managerName: "Manager",
    reconcilePoolCalendar: recordingCalendar,
  });

  assert.equal(result.created, true);
  assert.equal(calendarCalls.length, 1, "kalender-reconcile kaldt præcis én gang");
  assert.equal(calendarCalls[0], result.team.league_division_id, "reconcile for holdets pulje-id");
});

test("#2149 created===false (rename) udløser IKKE kalender-reconcile", async () => {
  const supabase = createSupabaseDouble({
    teams: [{
      id: "team-1", user_id: "user-1", name: "Old Name", manager_name: "Old Manager",
      balance: INITIAL_BALANCE, sponsor_income: SPONSOR_INCOME_BASE, league_division_id: 8,
    }],
    boardProfiles: [{ id: "board-1", team_id: "team-1" }],
  });
  const calendarCalls = [];
  const recordingCalendar = async ({ poolId }) => { calendarCalls.push(poolId); return { skipped: "has-calendar" }; };

  const result = await upsert({
    supabase,
    userId: "user-1",
    existingTeam: clone(supabase.state.teams[0]),
    name: "New Name",
    managerName: "New Manager",
    reconcilePoolCalendar: recordingCalendar,
  });

  assert.equal(result.created, false);
  assert.equal(calendarCalls.length, 0, "rename må ikke materialisere kalender");
});

test("#2149 holdet uden pulje (league_division_id=null) udløser IKKE kalender-reconcile", async () => {
  const supabase = createSupabaseDouble({ leagueDivisions: [] });
  const calendarCalls = [];
  const recordingCalendar = async ({ poolId }) => { calendarCalls.push(poolId); return { skipped: "no-pool" }; };

  const result = await upsert({
    supabase,
    userId: "user-1",
    name: "No Pool Calendar",
    managerName: "Manager",
    reconcilePoolCalendar: recordingCalendar,
  });

  assert.equal(result.created, true);
  assert.equal(result.team.league_division_id, null);
  assert.equal(calendarCalls.length, 0, "ingen pulje → ingen kalender-reconcile");
});

test("#2149 kalender-reconcile-fejl er IKKE-fatal — signup lykkes og holdet beholder sin trup", async () => {
  const pools = seedDiv4Pools();
  const supabase = createSupabaseDouble({ leagueDivisions: pools });
  const squadCalls = [];
  const recordingAllocate = async (_sb, teamId) => { squadCalls.push(teamId); return { assigned: 8 }; };
  const failingCalendar = async () => { throw new Error("materializer nede"); };

  const result = await upsert({
    supabase,
    userId: "user-1",
    name: "Calendar Soft Fail",
    managerName: "Manager",
    allocateStarterSquad: recordingAllocate,
    reconcilePoolCalendar: failingCalendar,
  });

  assert.equal(result.created, true, "signup lykkes trods kalender-fejl");
  assert.equal(squadCalls.length, 1, "start-truppen blev tildelt");
  assert.equal(supabase.state.teams.length, 1, "holdet blev oprettet");
});

// ── #2022 · Sæson-agnostisk board-dannelse ────────────────────────────────────
// Et nyt holds identitets-grundlag skal sættes ved DANNELSE (uanset global sæson),
// ikke kun ved sæson-1-slut — ellers er en sæson-2+-nykommer permanent låst ude
// af DNA-valg. ensureSeasonIdentityBasis er den sæson-agnostiske skrive-sti.

test("#2022 ensureSeasonIdentityBasis beregner og skriver basis fra truppen for et nyt hold", async () => {
  const team = { id: "team-1", division: 3, season_1_identity_basis: null };
  const riders = Array.from({ length: 5 }, (_, i) => ({
    id: `r-${i}`, team_id: "team-1", nationality_code: "DK", is_u25: i < 2,
    stat_fl: 70, stat_sp: 60, market_value: 200000,
  }));
  const supabase = createSupabaseDouble({ teams: [team], riders });

  const written = await ensureSeasonIdentityBasis({ supabase, team });

  assert.equal(written, true, "basis skrives for et hold uden basis");
  const stored = supabase.state.teams[0].season_1_identity_basis;
  assert.ok(stored, "season_1_identity_basis skal være sat på team-rowen");
  assert.equal(stored.rider_count, 5, "basis afspejler den faktiske trup-størrelse");
});

test("#2022 ensureSeasonIdentityBasis er idempotent — rører ikke et hold der allerede har basis", async () => {
  const existing = { rider_count: 99, primary_specialization: "gc" };
  const team = { id: "team-1", division: 3, season_1_identity_basis: existing };
  const supabase = createSupabaseDouble({ teams: [team] });

  const written = await ensureSeasonIdentityBasis({ supabase, team });

  assert.equal(written, false, "et hold med basis skal ikke overskrives");
  assert.deepEqual(supabase.state.teams[0].season_1_identity_basis, existing);
});

test("#2022 ensureSeasonIdentityBasis stempler den FAKTISKE aktive sæson i grundlaget (ikke hardcoded 1)", async () => {
  const team = { id: "team-1", division: 4, season_1_identity_basis: null };
  const riders = [{ id: "r-0", team_id: "team-1", nationality_code: "DK", stat_fl: 60 }];
  // En sæson-3-nykommer: grundlaget skal observere sæson 3, ikke sæson 1.
  const supabase = createSupabaseDouble({
    teams: [team], riders,
    seasons: [{ id: "s-3", number: 3, status: "active" }],
  });

  const written = await ensureSeasonIdentityBasis({ supabase, team });

  assert.equal(written, true);
  const stored = supabase.state.teams[0].season_1_identity_basis;
  assert.equal(stored.season_number_observed, 3, "grundlaget afspejler den sæson holdet rent faktisk dannes i");
});

test("#2022 ensureSeasonIdentityBasis falder tilbage til sæson 1 når ingen aktiv sæson findes", async () => {
  const team = { id: "team-1", division: 4, season_1_identity_basis: null };
  const riders = [{ id: "r-0", team_id: "team-1", nationality_code: "DK", stat_fl: 60 }];
  const supabase = createSupabaseDouble({ teams: [team], riders, seasons: [] });

  await ensureSeasonIdentityBasis({ supabase, team });

  const stored = supabase.state.teams[0].season_1_identity_basis;
  assert.equal(stored.season_number_observed, 1, "uden aktiv sæson defaulter vi defensivt til 1");
});

test("#2022 upsertOwnTeamProfile sætter identitets-grundlag fra start-truppen ved dannelse", async () => {
  const pools = seedDiv4Pools();
  const supabase = createSupabaseDouble({ leagueDivisions: pools });
  // Allokerings-stub der seeder en faktisk start-trup, så vi kan verificere at
  // grundlaget beregnes EFTER allokering (rider_count > 0), ikke på en tom trup.
  const allocateWithRiders = async (sb, teamId) => {
    await sb.from("riders").insert(
      Array.from({ length: 6 }, (_, i) => ({ id: `r-${teamId}-${i}`, team_id: teamId, nationality_code: "DK" })),
    );
    return { assigned: 6 };
  };

  const result = await upsertOwnTeamProfile({
    supabase, userId: "user-1", name: "Identity At Birth", managerName: "Manager",
    allocateStarterSquad: allocateWithRiders,
    runAcademyCohort: noopRunAcademyCohort,
    academyEnabled: academyDisabled,
    reconcileAiTeams: noopReconcileAiTeams,
  });

  const stored = supabase.state.teams.find((t) => t.id === result.team.id)?.season_1_identity_basis;
  assert.ok(stored, "et nyt hold skal have season_1_identity_basis sat ved dannelse");
  assert.equal(stored.rider_count, 6, "grundlaget beregnes fra den allokerede start-trup, ikke en tom trup");
});

// ── #2022 fase 2 · Board-mål kalibreret ved dannelse ──────────────────────────
// createInitialBoardProfile genererer statiske fallback-mål (min_riders 15) fordi
// det kaldes FØR start-truppen findes. ensureBoardGoalsCalibrated kører EFTER
// allokeringen og erstatter et pending formations-boards mål med dem
// generateBoardGoals giver MED trup-kontekst — så et entry-hold ikke fastlåses af
// et strukturelt uopnåeligt min_riders-mål (#2022 fase 1's postmortem).

test("#2022 ensureBoardGoalsCalibrated kalibrerer et pending formations-boards mål mod truppen", async () => {
  const team = { id: "team-1", division: 3, sponsor_income: 100, balance: 0 };
  const staticGoals = generateBoardGoals({ focus: "balanced", planType: "1yr" });
  assert.equal(staticGoals.find((g) => g.type === "min_riders").target, 15, "udgangspunkt: statisk min_riders er 15");
  const board = {
    id: "bp-1", team_id: "team-1", plan_type: "1yr", focus: "balanced",
    is_baseline: false, negotiation_status: "pending", current_goals: staticGoals,
  };
  const nats = ["FR", "IT", "ES", "BE", "NL", "DE", "GB", "DK", "SE"];
  const riders = Array.from({ length: 9 }, (_, i) => ({
    id: `r-${i}`, team_id: "team-1", nationality_code: nats[i], is_u25: i < 3, stat_fl: 60,
  }));
  const supabase = createSupabaseDouble({ teams: [team], boardProfiles: [board], riders });

  const updated = await ensureBoardGoalsCalibrated({ supabase, team });

  assert.equal(updated, true, "et pending formations-board kalibreres");
  const stored = supabase.state.board_profiles[0].current_goals;
  const minRiders = stored.find((g) => g.type === "min_riders");
  assert.ok(minRiders.target <= riders.length, "kalibreret min_riders er opnåeligt for truppen");
  assert.notEqual(minRiders.target, 15, "den statiske 15 er erstattet");
});

test("#2022 ensureBoardGoalsCalibrated rører ikke et completed/forhandlet board", async () => {
  const team = { id: "team-1", division: 3, sponsor_income: 100, balance: 0 };
  const negotiated = generateBoardGoals({ focus: "balanced", planType: "1yr" });
  const board = {
    id: "bp-1", team_id: "team-1", plan_type: "1yr", focus: "balanced",
    is_baseline: false, negotiation_status: "completed", current_goals: negotiated,
  };
  const riders = [{ id: "r-0", team_id: "team-1", is_u25: false }];
  const supabase = createSupabaseDouble({ teams: [team], boardProfiles: [board], riders });

  const updated = await ensureBoardGoalsCalibrated({ supabase, team });

  assert.equal(updated, false, "kun pending formations-boards kalibreres");
  assert.deepEqual(supabase.state.board_profiles[0].current_goals, negotiated, "forhandlede mål bevares");
});

test("#4865 ensureBoardGoalsCalibrated taber aldrig et bonus_offer-mål ved kalibrering", async () => {
  // #4865 · Kalibreringen overskrev hele current_goals med et FRISKT
  // generateBoardGoals-array, samme fejlklasse som /board/sign og auto-accept
  // havde: et accepteret bonustilbuds ekstra-mål (source: "bonus_offer"), lagt
  // på det pending formations-board FØR truppen var klar, blev slettet
  // stiltiende af kalibreringen. Denne test fejler uden preserveExternalGoals.
  const team = { id: "team-1", division: 3, sponsor_income: 100, balance: 0 };
  const staticGoals = generateBoardGoals({ focus: "balanced", planType: "1yr" });
  const bonusGoal = {
    type: "signature_rider", label: "Sign 1 star (popularity ≥75)",
    source: "bonus_offer", bonus_offer_id: "offer-1", target: 1, cumulative: false, season_number: 1,
  };
  const board = {
    id: "bp-1", team_id: "team-1", plan_type: "1yr", focus: "balanced",
    is_baseline: false, negotiation_status: "pending",
    current_goals: [...staticGoals, bonusGoal],
  };
  const nats = ["FR", "IT", "ES", "BE", "NL", "DE", "GB", "DK", "SE"];
  const riders = Array.from({ length: 9 }, (_, i) => ({
    id: `r-${i}`, team_id: "team-1", nationality_code: nats[i], is_u25: i < 3, stat_fl: 60,
  }));
  const supabase = createSupabaseDouble({ teams: [team], boardProfiles: [board], riders });

  const updated = await ensureBoardGoalsCalibrated({ supabase, team });

  assert.equal(updated, true);
  const stored = supabase.state.board_profiles[0].current_goals;
  const bonusGoals = stored.filter((g) => g.source === "bonus_offer");
  assert.equal(bonusGoals.length, 1, "bonus-målet må ikke forsvinde med den statiske min_riders-kalibrering");
  assert.deepEqual(bonusGoals[0], bonusGoal, "bonus-målet bæres ORDRET med over");
  assert.ok(stored.some((g) => g.type === "min_riders" && g.target !== 15), "kalibreringen af de genererede mål virker stadig");
});

test("#2022 ensureBoardGoalsCalibrated er no-op når truppen endnu er tom (defensivt)", async () => {
  const team = { id: "team-1", division: 3, sponsor_income: 100, balance: 0 };
  const staticGoals = generateBoardGoals({ focus: "balanced", planType: "1yr" });
  const board = {
    id: "bp-1", team_id: "team-1", plan_type: "1yr", focus: "balanced",
    is_baseline: false, negotiation_status: "pending", current_goals: staticGoals,
  };
  const supabase = createSupabaseDouble({ teams: [team], boardProfiles: [board], riders: [] });

  const updated = await ensureBoardGoalsCalibrated({ supabase, team });

  assert.equal(updated, false, "uden trup beholdes de statiske mål");
  assert.deepEqual(supabase.state.board_profiles[0].current_goals, staticGoals);
});

test("#2022 upsertOwnTeamProfile kalibrerer board-mål mod start-truppen ved dannelse", async () => {
  const pools = seedDiv4Pools();
  const supabase = createSupabaseDouble({ leagueDivisions: pools });
  const allocateWithRiders = async (sb, teamId) => {
    const nats = ["FR", "IT", "ES", "BE", "NL", "DE", "GB", "DK"];
    await sb.from("riders").insert(
      Array.from({ length: 8 }, (_, i) => ({ id: `r-${teamId}-${i}`, team_id: teamId, nationality_code: nats[i], is_u25: i < 3 })),
    );
    return { assigned: 8 };
  };

  const result = await upsertOwnTeamProfile({
    supabase, userId: "user-1", name: "Calibrated At Birth", managerName: "Manager",
    allocateStarterSquad: allocateWithRiders,
    runAcademyCohort: noopRunAcademyCohort,
    academyEnabled: academyDisabled,
    reconcileAiTeams: noopReconcileAiTeams,
  });

  const board = supabase.state.board_profiles.find((b) => b.team_id === result.team.id);
  const minRiders = board.current_goals.find((g) => g.type === "min_riders");
  assert.ok(minRiders, "formations-boardet har et min_riders-mål");
  assert.ok(minRiders.target <= 8, "min_riders kalibreret til start-truppen (≤8), ikke statisk 15");
  assert.notEqual(minRiders.target, 15, "den statiske 15 omgås nu ved dannelse");
});

// -- #4183: en PLADS er optaget, uanset hvem der sidder paa den ---------------
//
// Maalt i prod 24/8: Division 3 - A og - C havde hver ét FROSSET hold. Maetnings-
// testen taalte kun ikke-frosne spillere, saa puljerne laeste 24 i stedet for 25
// og fik BEGGE dagens nye tilmeldinger oveni - i strid med #2377 (praecis 24).
// Tre hold landede forkert paa én dag af praecis denne aarsag.

test("#4183: frosset hold holder sin plads - fuld entry-pulje ser IKKE ledig ud", async () => {
  const entryPools = seedDiv4Pools();
  // Puljen med det frosne hold er fysisk fuld (23 aktive + 1 frosset = 24 pladser,
  // praecis som D3-A i prod 24/8). Den sidste pulje har én reel ledig plads.
  const frozenPool = entryPools[0];
  const teams = [
    ...seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE - 1, league_division_id: frozenPool.id }),
    ...seedTeams({ division: MANAGER_ENTRY_DIVISION, count: 1, league_division_id: frozenPool.id, is_frozen: true }),
    ...entryPools.slice(1).flatMap((pool, i, rest) =>
      seedTeams({ division: MANAGER_ENTRY_DIVISION, count: i === rest.length - 1 ? POOL_TARGET_SIZE - 1 : POOL_TARGET_SIZE, league_division_id: pool.id })
        .map((t) => ({ ...t, id: `${t.id}-p${pool.id}` })),
    ),
  ];
  const supabase = createSupabaseDouble({ leagueDivisions: entryPools, teams });

  const result = await upsert({
    supabase, userId: "user-4183-frozen", name: "Frozen Slot Respect", managerName: "Manager",
  });

  assert.notEqual(
    result.team.league_division_id, frozenPool.id,
    "puljen med det frosne hold er FULD (24 pladser) og maa ikke modtage et hold nr. 25",
  );
  assert.equal(result.team.league_division_id, entryPools.at(-1).id, "den reelle ledige plads vinder");
});

test("#4183: frosset hold goer ikke sin pulje til den mindst-fyldte", async () => {
  // Naar der ER en aegte ledig plads et andet sted, skal den vindes af den pulje
  // der faktisk har plads - ikke af den pulje hvis plads bare er usynlig.
  const entryPools = seedDiv4Pools();
  const frozenPool = entryPools[0];
  const genuinelyFreePool = entryPools[3];
  const teams = entryPools.flatMap((pool) => {
    if (pool.id === frozenPool.id) {
      // 20 aktive + 4 frosne = 24 pladser optaget, men kun 20 "spillere".
      return [
        ...seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE - 4, league_division_id: pool.id }),
        ...seedTeams({ division: MANAGER_ENTRY_DIVISION, count: 4, league_division_id: pool.id, is_frozen: true }),
      ];
    }
    if (pool.id === genuinelyFreePool.id) {
      // 22 aktive = 22 pladser optaget. FAERRE optagede pladser, men FLERE spillere
      // end den frosne pulje - saa de to taellinger peger paa hver sin pulje.
      return seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE - 2, league_division_id: pool.id });
    }
    return seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE, league_division_id: pool.id });
  });
  const supabase = createSupabaseDouble({ leagueDivisions: entryPools, teams });

  const result = await upsert({
    supabase, userId: "user-4183-spread", name: "Real Room Wins", managerName: "Manager",
  });

  assert.equal(
    result.team.league_division_id, genuinelyFreePool.id,
    "puljen med 22 optagede pladser skal vinde over puljen med 24 optagede (heraf 4 frosne)",
  );
});

test("#4183: hold markeret til fjernelse frigiver sin plads (modsat frosne)", async () => {
  // pending_removal_at er den EKSISTERENDE markoer for "besluttet ude, venter kun
  // paa at loebene er afviklet" (#2639). Invarianten taeller dem ikke med, og
  // placeringen maa derfor heller ikke goere det - ellers kan puljen aldrig fyldes op igen.
  const entryPools = seedDiv4Pools();
  const pendingPool = entryPools[2];
  const teams = entryPools.flatMap((pool) => {
    if (pool.id === pendingPool.id) {
      const rows = seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE, league_division_id: pool.id });
      rows[0] = { ...rows[0], id: "pending-out", pending_removal_at: "2026-08-24T10:00:00Z" };
      return rows;
    }
    return seedTeams({ division: MANAGER_ENTRY_DIVISION, count: POOL_TARGET_SIZE, league_division_id: pool.id });
  });
  const supabase = createSupabaseDouble({ leagueDivisions: entryPools, teams });

  const result = await upsert({
    supabase, userId: "user-4183-pending", name: "Takes Vacated Slot", managerName: "Manager",
  });

  assert.equal(
    result.team.league_division_id, pendingPool.id,
    "pladsen efter et hold der er markeret til fjernelse skal kunne genbesaettes",
  );
});

// ── #5676 (Y3 opfølgning): nye hold i ungdomsgrupper ────────────────────────

// #8931: gaten "plads kun ved startbar trup" testes for sig; her er truppen startbar.
const startableEverywhere = async () => ({ u23: 6, junior: 6 });

function seedYouthGroups({ squad, count, poolIndexStart = 0 }) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${squad}-youth-${poolIndexStart + index}`,
    squad,
    tier: YOUTH_GROUP_TIER,
    pool_index: poolIndexStart + index,
    label: `${squad} youth ${poolIndexStart + index}`,
  }));
}

function seedYouthOccupant({ id, squad, poolId, isAi = true }) {
  const col = squad === "u23" ? "u23_league_division_id" : "junior_league_division_id";
  return { id, is_ai: isAi, division: MANAGER_ENTRY_DIVISION, [col]: poolId };
}

test("#5676 assignYouthGroupsForNewTeam: nyt hold placeres i ÉN u23- og ÉN junior-gruppe", async () => {
  const u23Groups = seedYouthGroups({ squad: "u23", count: 1 });
  const juniorGroups = seedYouthGroups({ squad: "junior", count: 1 });
  const supabase = createSupabaseDouble({
    leagueDivisions: [...u23Groups, ...juniorGroups],
    teams: [
      { id: "new-team-1", division: MANAGER_ENTRY_DIVISION },
      seedYouthOccupant({ id: "ai-u23-1", squad: "u23", poolId: u23Groups[0].id }),
    ],
  });

  const result = await assignYouthGroupsForNewTeam({ supabase, team: { id: "new-team-1" }, loadStartable: startableEverywhere });

  assert.equal(result.assigned.u23.leagueDivisionId, u23Groups[0].id);
  assert.equal(result.assigned.junior.leagueDivisionId, juniorGroups[0].id);
  const stored = supabase.state.teams.find((t) => t.id === "new-team-1");
  assert.equal(stored.u23_league_division_id, u23Groups[0].id);
  assert.equal(stored.junior_league_division_id, juniorGroups[0].id);
});

test("#6667 assignYouthGroupsForNewTeam: en lukket (retired) ungdomsgruppe vælges aldrig", async () => {
  // Uden filteret ville den tomme, lukkede gruppe vinde (færrest hold, ingen AI i nogen af dem).
  const [retired, active] = seedYouthGroups({ squad: "u23", count: 2 });
  retired.retired_at = "2026-10-23T15:00:00Z";
  const supabase = createSupabaseDouble({
    leagueDivisions: [retired, active],
    teams: [
      { id: "new-team-1", division: MANAGER_ENTRY_DIVISION },
      seedYouthOccupant({ id: "manager-u23-1", squad: "u23", poolId: active.id, isAi: false }),
    ],
  });

  const result = await assignYouthGroupsForNewTeam({ supabase, team: { id: "new-team-1" }, loadStartable: startableEverywhere });

  assert.equal(result.assigned.u23.leagueDivisionId, active.id);
  const stored = supabase.state.teams.find((t) => t.id === "new-team-1");
  assert.equal(stored.u23_league_division_id, active.id);
});

test("#5676 assignYouthGroupsForNewTeam: rører ALDRIG et hold der allerede har en gruppe (idempotent)", async () => {
  const u23Groups = seedYouthGroups({ squad: "u23", count: 2 });
  const supabase = createSupabaseDouble({
    leagueDivisions: u23Groups,
    teams: [{ id: "already-placed", division: MANAGER_ENTRY_DIVISION, u23_league_division_id: u23Groups[1].id }],
  });

  const result = await assignYouthGroupsForNewTeam({
    supabase,
    team: { id: "already-placed", u23_league_division_id: u23Groups[1].id },
    loadStartable: startableEverywhere,
  });

  assert.equal(result.assigned.u23.skipped, "already_assigned");
  assert.equal(supabase.state.updates.filter((u) => u.table === "teams").length, 0, "ingen skrivning for en allerede placeret trup");
  const stored = supabase.state.teams.find((t) => t.id === "already-placed");
  assert.equal(stored.u23_league_division_id, u23Groups[1].id, "uændret");
});

test("#5676 assignYouthGroupsForNewTeam (CodeRabbit-fund): fuld gruppe MED en AI-plads → AI-holdet viger, gruppen forbliver 24", async () => {
  const fullGroupWithAi = seedYouthGroups({ squad: "u23", count: 1 })[0];
  const managers = Array.from({ length: 23 }, (_, i) => seedYouthOccupant({ id: `m${i}`, squad: "u23", poolId: fullGroupWithAi.id, isAi: false }));
  const ai = seedYouthOccupant({ id: "ai-to-evict", squad: "u23", poolId: fullGroupWithAi.id, isAi: true });
  const supabase = createSupabaseDouble({
    leagueDivisions: [fullGroupWithAi],
    teams: [{ id: "new-team-evict", division: MANAGER_ENTRY_DIVISION }, ...managers, ai],
  });

  const result = await assignYouthGroupsForNewTeam({ supabase, team: { id: "new-team-evict" }, loadStartable: startableEverywhere });

  assert.equal(result.assigned.u23.leagueDivisionId, fullGroupWithAi.id);
  assert.equal(result.assigned.u23.evictedAiTeamId, "ai-to-evict");
  const evictedAi = supabase.state.teams.find((t) => t.id === "ai-to-evict");
  assert.equal(evictedAi.u23_league_division_id, null, "AI-holdet er veget ud af gruppen");
  const inGroup = supabase.state.teams.filter((t) => t.u23_league_division_id === fullGroupWithAi.id);
  assert.equal(inGroup.length, 24, "gruppen forbliver 24 (23 managers + det nye hold), ikke 25");
});

test("#5676 assignYouthGroupsForNewTeam: fuld gruppe uden AI → næste mindste med reel plads", async () => {
  const fullGroup = seedYouthGroups({ squad: "junior", count: 1, poolIndexStart: 0 })[0];
  const roomyGroup = seedYouthGroups({ squad: "junior", count: 1, poolIndexStart: 1 })[0];
  const fullManagers = Array.from({ length: 24 }, (_, i) => seedYouthOccupant({ id: `m${i}`, squad: "junior", poolId: fullGroup.id, isAi: false }));
  const supabase = createSupabaseDouble({
    leagueDivisions: [fullGroup, roomyGroup],
    teams: [{ id: "new-team-2", division: MANAGER_ENTRY_DIVISION }, ...fullManagers],
  });

  const result = await assignYouthGroupsForNewTeam({ supabase, team: { id: "new-team-2" }, loadStartable: startableEverywhere });

  assert.equal(result.assigned.junior.leagueDivisionId, roomyGroup.id, "fuld gruppe (ingen AI at overtage) udelades");
});

test("#5676 assignYouthGroupsForNewTeam: ingen grupper seedet endnu → springes stille over, kaster ikke", async () => {
  const supabase = createSupabaseDouble({ teams: [{ id: "new-team-3", division: MANAGER_ENTRY_DIVISION }] });

  const result = await assignYouthGroupsForNewTeam({ supabase, team: { id: "new-team-3" }, loadStartable: startableEverywhere });

  assert.equal(result.assigned.u23.skipped, "no_group_available");
  assert.equal(result.assigned.junior.skipped, "no_group_available");
});

// #8931 (ejer 30/11): plads først ved startbar trup; et nyt hold skubber aldrig et AI-hold ud for en ikke-starter.
test("#8931 assignYouthGroupsForNewTeam: ingen plads uden startbar trup, intet AI-hold viger", async () => {
  const fullGroupWithAi = seedYouthGroups({ squad: "u23", count: 1 })[0];
  const juniorGroup = seedYouthGroups({ squad: "junior", count: 1 })[0];
  const managers = Array.from({ length: 23 }, (_, i) => seedYouthOccupant({ id: `m${i}`, squad: "u23", poolId: fullGroupWithAi.id, isAi: false }));
  const ai = seedYouthOccupant({ id: "ai-starter", squad: "u23", poolId: fullGroupWithAi.id, isAi: true });
  const supabase = createSupabaseDouble({
    leagueDivisions: [fullGroupWithAi, juniorGroup],
    teams: [{ id: "new-team-weak", division: MANAGER_ENTRY_DIVISION }, ...managers, ai],
  });

  const result = await assignYouthGroupsForNewTeam({
    supabase, team: { id: "new-team-weak" }, loadStartable: async () => ({ u23: 0, junior: 6 }),
  });

  assert.equal(result.assigned.u23.skipped, "not_startable");
  assert.equal(result.assigned.u23.missing, 6);
  assert.equal(result.assigned.junior.leagueDivisionId, juniorGroup.id, "den startbare trup får sin plads");
  assert.equal(supabase.state.teams.find((t) => t.id === "ai-starter").u23_league_division_id, fullGroupWithAi.id, "AI-holdet bliver");
  assert.equal(supabase.state.teams.find((t) => t.id === "new-team-weak").u23_league_division_id ?? null, null);
});

test("#5676 upsertOwnTeamProfile: kobler ungdomsgruppe-placeringen ind for et NYT hold", async () => {
  const u23Groups = seedYouthGroups({ squad: "u23", count: 1 });
  const juniorGroups = seedYouthGroups({ squad: "junior", count: 1 });
  const supabase = createSupabaseDouble({ leagueDivisions: [...u23Groups, ...juniorGroups] });

  const result = await upsert({
    supabase,
    userId: "user-youth-wiring",
    name: "Youth Wiring Team",
    managerName: "Manager",
    assignYouthGroups: (args) => assignYouthGroupsForNewTeam({ ...args, loadStartable: startableEverywhere }),
  });

  assert.equal(result.created, true);
  const stored = supabase.state.teams.find((t) => t.id === result.team.id);
  assert.equal(stored.u23_league_division_id, u23Groups[0].id);
  assert.equal(stored.junior_league_division_id, juniorGroups[0].id);
});

// #6130 · Holddannelsen skal selv give holdet sit bestyrelsesmandat. Foer fixet
// kom mandatet foerst ved DNA-valget, saa hold der endnu ikke havde valgt DNA
// (eller aldrig fik et identitets-grundlag) stod uden mandat.
test("#6130 nyt hold (created===true) faar mandat ved holddannelsen", async () => {
  const supabase = createSupabaseDouble();
  const calls = [];
  const recordingMandate = async (_sb, args) => { calls.push(args); return { mandate_id: "m-1" }; };

  const result = await upsert({
    supabase,
    userId: "user-1",
    name: "Fresh Squad",
    managerName: "Manager",
    ensureFormationMandate: recordingMandate,
  });

  assert.equal(result.created, true);
  assert.equal(calls.length, 1, "mandat-hooket kaldt praecis een gang");
  assert.equal(calls[0].teamId, result.team.id, "mandat for det nye holds id");
});

test("#6130 rename (created===false) kalder IKKE mandat-hooket", async () => {
  const supabase = createSupabaseDouble({
    teams: [{
      id: "team-1", user_id: "user-1", name: "Old Name", manager_name: "Old Manager",
      balance: INITIAL_BALANCE, sponsor_income: SPONSOR_INCOME_BASE,
    }],
    boardProfiles: [{ id: "board-1", team_id: "team-1" }],
  });
  const calls = [];
  const recordingMandate = async (_sb, args) => { calls.push(args); return null; };

  const result = await upsert({
    supabase,
    userId: "user-1",
    existingTeam: clone(supabase.state.teams[0]),
    name: "New Name",
    managerName: "New Manager",
    ensureFormationMandate: recordingMandate,
  });

  assert.equal(result.created, false);
  assert.equal(calls.length, 0);
});

test("#6130 default-hooket er den aegte ensureMandateForTeamFormation og vaelter aldrig signup", async () => {
  // Ingen DI for mandatet: den aegte funktion koerer mod double'en og returnerer
  // et skip i stedet for at kaste, saa signup lykkes.
  const supabase = createSupabaseDouble();
  const result = await upsertOwnTeamProfile({
    supabase,
    userId: "user-1",
    name: "Fresh Squad",
    managerName: "Manager",
    allocateStarterSquad: noopAllocate,
    runAcademyCohort: noopRunAcademyCohort,
    academyEnabled: academyDisabled,
    reconcileAiTeams: noopReconcileAiTeams,
    reconcilePoolCalendar: noopReconcileCalendar,
    assignYouthGroups: noopAssignYouthGroups,
  });
  assert.equal(result.created, true);
});

test("#6130 et kastende mandat-hook vaelter ikke signup", async () => {
  const supabase = createSupabaseDouble();
  const result = await upsert({
    supabase,
    userId: "user-1",
    name: "Fresh Squad",
    managerName: "Manager",
    ensureFormationMandate: async () => { throw new Error("boom"); },
  });
  assert.equal(result.created, true);
});

test("#9307 a signup replay cannot bootstrap a second starter squad", async () => {
  const supabase = createSupabaseDouble({
    teams: [{ id: "placed-team", user_id: "user-9307", name: "Placed", manager_name: "Manager",
      league_division_id: 8, division: 4, starter_squad_allocated_at: null }],
  });
  const calls = [];
  const result = await upsert({
    supabase,
    userId: "user-9307",
    name: "Placed",
    managerName: "Manager",
    smartSignupEnabled: async () => true,
    signupNow: new Date("2026-12-08T12:00:00Z"),
    allocateStarterSquad: async (_supabase, teamId) => calls.push(teamId),
  });
  assert.equal(result.created, false);
  assert.equal(result.team.league_division_id, 8);
  assert.deepEqual(calls, []);
});

// #9920: to samtidige kald fra samme nye manager. Reservationen efterligner
// smart_signup_bootstrap (claim/complete/release); den rigtige SQL prøves i
// smartSignupPlacement.integration.test.js.
function pendingSignup9920() {
  const supabase = createSupabaseDouble({
    teams: [{ id: "placed-team", user_id: "user-9920", name: "Hemmeligt Hold", manager_name: "Hemmelig Manager",
      league_division_id: 8, division: 4, smart_signup_bootstrap_pending: true }],
  });
  const row = supabase.state.teams[0];
  let owner = null;
  supabase.rpc = async (name, { p_token, p_action }) => {
    assert.equal(name, "smart_signup_bootstrap");
    if (!row.smart_signup_bootstrap_pending) return { data: "complete", error: null };
    if (p_action === "claim" && (owner === null || owner === p_token)) {
      owner = p_token;
      return { data: "acquired", error: null };
    }
    if (p_action !== "claim" && owner === p_token) {
      owner = null;
      if (p_action === "complete") row.smart_signup_bootstrap_pending = false;
      return { data: p_action, error: null };
    }
    return { data: "busy", error: null };
  };
  let time = 0, onWait = () => {};
  const waits = [];
  const request = (extra = {}) => upsert({
    supabase, userId: "user-9920", name: "Hemmeligt Hold", managerName: "Hemmelig Manager",
    smartSignupEnabled: async () => true, signupNow: new Date("2026-12-28T10:00:00Z"),
    bootstrapClock: () => time,
    bootstrapWait: async (ms) => { waits.push(ms); time += ms; await onWait(waits.length); },
    ...extra,
  });
  return { supabase, row, waits, request, onWait: (fn) => { onWait = fn; } };
}

test("#9920 det andet samtidige kald venter på det første i stedet for at fejle med 503", async () => {
  const signup = pendingSignup9920();
  let release, reserved;
  const held = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { reserved = resolve; });
  const allocations = [];
  const allocateStarterSquad = async (_supabase, teamId) => {
    allocations.push(teamId);
    reserved();
    await held;
    signup.row.balance = 4242; // sat af opstarten, efter det andet kald læste holdet
  };
  const first = signup.request({ allocateStarterSquad });
  await started;
  signup.onWait(async (n) => { if (n === 3) { release(); await first; } });
  const second = await signup.request({ allocateStarterSquad });

  assert.equal((await first).created, true);
  assert.equal(second.created, false, "velkomst og måling hører kun til det første kald");
  assert.equal(second.team.id, "placed-team");
  assert.equal(second.team.balance, 4242, "svaret viser det færdige hold");
  assert.equal(second.team.smart_signup_bootstrap_pending, false);
  assert.deepEqual(allocations, ["placed-team"], "startholdet tildeles én gang");
  assert.equal(signup.waits.length, 3);
});

test("#9920 fejler genlæsningen efter ventetiden, svares der stadig med holdet", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const signup = pendingSignup9920();
  await signup.supabase.rpc("smart_signup_bootstrap", { p_token: "anden-server", p_action: "claim" });
  const from = signup.supabase.from;
  signup.onWait(async () => {
    await signup.supabase.rpc("smart_signup_bootstrap", { p_token: "anden-server", p_action: "complete" });
    const failed = { select: () => failed, eq: () => failed, limit: async () => ({ data: null, error: { message: "read failed" } }) };
    signup.supabase.from = (table) => (table === "teams" ? failed : from(table));
  });
  const result = await signup.request();
  assert.deepEqual([result.created, result.team.id, result.team.smart_signup_bootstrap_pending], [false, "placed-team", false]);
  assert.equal(log.mock.calls.length, 1, "læsefejlen er ikke tavs");
});

test("#9920 fejler det første kald, gør det ventende kald holdet færdigt", async () => {
  const signup = pendingSignup9920();
  let fail, reserved;
  const held = new Promise((_resolve, reject) => { fail = reject; });
  const started = new Promise((resolve) => { reserved = resolve; });
  const first = signup.request({ allocateStarterSquad: () => { reserved(); return held; } });
  const firstFails = assert.rejects(first, { statusCode: 500 });
  await started;
  signup.onWait(async (n) => { if (n === 1) { fail(new Error("afbrudt")); await firstFails; } });
  const second = await signup.request();
  assert.equal(second.created, true);
  assert.equal(signup.row.smart_signup_bootstrap_pending, false);
});

test("#9920 ventetiden har et loft under klar-skærmens 45 sekunder, og årsagen logges uden persondata", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const signup = pendingSignup9920();
  await signup.supabase.rpc("smart_signup_bootstrap", { p_token: "anden-server", p_action: "claim" });
  await assert.rejects(signup.request(), { statusCode: 503, message: "Kunne ikke gemme holdprofil" });
  const waited = signup.waits.reduce((sum, ms) => sum + ms, 0);
  assert.ok(waited >= 20_000 && waited <= 35_000, String(waited));
  const lines = log.mock.calls.map((call) => call.arguments.join(" "));
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0], /reason=bootstrap_busy waited_ms=\d+/);
  assert.doesNotMatch(lines[0], /Hemmelig|user-9920|placed-team/);
});

test("#9920 afvist, fordi sæsonen lukker: 503 med årsagen i loggen", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const supabase = createSupabaseDouble({ leagueDivisions: seedDiv4Pools() });
  supabase.rpc = async () => ({ data: { status: "season_closing" }, error: null });
  await assert.rejects(upsert({
    supabase, userId: "user-9920", name: "Hemmeligt Hold", managerName: "Hemmelig Manager",
    smartSignupEnabled: async () => true, signupNow: new Date("2026-12-28T10:00:00Z"),
  }), { statusCode: 503 });
  const lines = log.mock.calls.map((call) => call.arguments.join(" "));
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0], /reason=season_closing/);
  assert.doesNotMatch(lines[0], /Hemmelig|user-9920/);
});
