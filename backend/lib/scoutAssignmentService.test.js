// Talentspejder Fase 3 (#2244) — scoutAssignmentService: start/cancel + travel-debit.
// Mock-mønster spejler facilityService.test.js (in-memory state + rpc-mock af
// increment_balance_with_audit, som debitTeam rammer via balanceRpc).
import test from "node:test";
import assert from "node:assert/strict";
import { isAuctionCommitmentTable, auctionCommitmentTable } from "./availableBalanceMock.js";

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "http://localhost";
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "test-service-key";

const {
  getScoutState, startTargetAssignment, startMission, cancelAssignment, loadScoutHistory, loadTeamScoutHistory,
  loadReportScoutsForRiders,
} = await import("./scoutAssignmentService.js");
const { DEFAULT_SCOUT, SCOUT_JOB_CONFIG } = await import("./scoutEngine.js");

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createScoutSupabase({
  team, staff = [], abilities = [], assignments = [], scoutActions = [],
  riders = [], academyIntake = [], leadingAuctions = [], proxies = [],
  marketStage = 'off', marketRPCError = null, scoutPerStaff = 'off', guardedRpcMissing = false,
  estimateStage = 'off', tables = {},
}) {
  const state = {
    leadingAuctions,
    proxies,
    team: clone(team),
    staff: clone(staff),
    abilities: clone(abilities),
    assignments: clone(assignments),
    scoutActions: clone(scoutActions),
    riders: clone(riders),
    academyIntake: clone(academyIntake),
    finance_transactions: [],
    updates: [],
  };

  return {
    state,
    rpc(name, params) {
      if (name === 'market_scout_assignment_2176') return Promise.resolve({data:null,error:marketRPCError});
      // #3854: låst kapacitetstjek + INSERT (samme regel som SQL-funktionen).
      if (name === 'scout_assignment_insert_guarded_3854') {
        if (guardedRpcMissing) return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'not found' } });
        state.guardedCalls = [...(state.guardedCalls ?? []), clone(params)];
        const active = state.assignments.filter((r) => r.team_id === params.p_team_id && r.status === 'active');
        const staffId = params.p_assignment.staff_id ?? null;
        // #8878: det unikke indeks (selve SQL'en prøves i scoutOneActiveLook8878.pglite.test.js).
        if (params.p_assignment.kind === 'target' && active.some((r) => r.kind === 'target' && r.rider_id === params.p_assignment.rider_id)) {
          return Promise.resolve({ data: null, error: { code: '23505',
            message: 'duplicate key value violates unique constraint "scout_assignments_one_active_look_uq"' } });
        }
        if (params.p_team_capacity != null && active.length >= params.p_team_capacity) {
          return Promise.resolve({ data: { status: 'refused', error: 'capacity' }, error: null });
        }
        if (params.p_staff_capacity != null && active.filter((r) => (r.staff_id ?? null) === staffId).length >= params.p_staff_capacity) {
          return Promise.resolve({ data: { status: 'refused', error: 'capacity' }, error: null });
        }
        // Fast DB-tidsstempel (AGENTS regel 16): samme tidslinje som NOW-fixturen.
        const row = { id: `assign-${state.assignments.length + 1}`, status: 'active', created_at: NOW.toISOString(), ...clone(params.p_assignment) };
        state.assignments.push(row);
        return Promise.resolve({ data: { status: 'created', assignment: { id: row.id, created_at: row.created_at } }, error: null });
      }
      assert.equal(name, "increment_balance_with_audit");
      assert.equal(params.p_team_id, state.team.id);
      state.team.balance = (state.team.balance ?? 0) + params.p_delta;
      state.finance_transactions.push({ team_id: params.p_team_id, ...params.p_finance_payload });
      return Promise.resolve({ data: state.team.balance, error: null });
    },
    from(table) {
      if (table === 'app_config') {
        let key = null;
        return { select() { return this; }, eq(_col, value) { key = value; return this; },
          maybeSingle: async () => ({ data: { value: key === 'scout_per_staff_3854' ? scoutPerStaff
            : key === 'potential_estimate_display' ? estimateStage : marketStage }, error: null }) };
      }
      if (isAuctionCommitmentTable(table)) {
        return auctionCommitmentTable(table, { leading: state.leadingAuctions, proxies: state.proxies });
      }
      if (table === "teams") {
        return {
          select(columns) {
            assert.equal(columns, "balance");
            return {
              eq(column, value) {
                assert.equal(column, "id");
                assert.equal(value, state.team.id);
                return { single: () => Promise.resolve({ data: { balance: state.team.balance }, error: null }) };
              },
            };
          },
        };
      }

      if (table === "team_staff") {
        return {
          select() {
            const filters = {};
            const inFilters = {};
            const matching = () => state.staff.filter((r) =>
              Object.entries(filters).every(([k, v]) => r[k] === v) &&
              Object.entries(inFilters).every(([k, values]) => values.includes(r[k])));
            const chain = {
              eq(column, value) { filters[column] = value; return chain; },
              in(column, values) { inFilters[column] = values; return chain; },
              maybeSingle() {
                return Promise.resolve({ data: matching()[0] ? clone(matching()[0]) : null, error: null });
              },
              // #3489: loadScout awaiter kæden direkte (listeforespørgsel over op til
              // MAX_STAFF_SLOTS_PER_ROLE aktive rækker) i stedet for .maybeSingle().
              then(resolve, reject) {
                return Promise.resolve({ data: matching().map(clone), error: null }).then(resolve, reject);
              },
            };
            return chain;
          },
        };
      }

      if (table === "staff_derived_abilities") {
        return {
          select() {
            const filters = {};
            const inFilters = {};
            const matching = () => state.abilities.filter((r) =>
              Object.entries(filters).every(([k, v]) => r[k] === v) &&
              Object.entries(inFilters).every(([k, values]) => values.includes(r[k])));
            const chain = {
              eq(column, value) { filters[column] = value; return chain; },
              in(column, values) { inFilters[column] = values; return chain; },
              maybeSingle() {
                return Promise.resolve({ data: matching()[0] ? clone(matching()[0]) : null, error: null });
              },
              // #3489: loadScout henter alle ability-rækker for de aktive scouting-
              // staff-id'er via .in(...) og awaiter direkte (listeforespørgsel).
              then(resolve, reject) {
                return Promise.resolve({ data: matching().map(clone), error: null }).then(resolve, reject);
              },
            };
            return chain;
          },
        };
      }

      if (table === "scout_actions") {
        return {
          select() {
            const filters = {};
            const inFilters = {};
            let newestFirst = false;
            const chain = {
              eq(column, value) { filters[column] = value; return chain; },
              // #3854: loadReportScoutsForRiders læser kig for mange ryttere, nyeste først.
              in(column, values) { inFilters[column] = values; return chain; },
              order(column, opts) { if (column === "created_at") newestFirst = opts?.ascending === false; return chain; },
              range() { return chain; },
              limit() { return chain; }, // #8878: kun den nyeste række læses af kalderen
              then(resolve) {
                const rows = state.scoutActions.filter((r) =>
                  Object.entries(filters).every(([k, v]) => r[k] === v) &&
                  Object.entries(inFilters).every(([k, values]) => values.includes(r[k])));
                if (newestFirst) rows.sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)));
                return Promise.resolve({ data: clone(rows), error: null }).then(resolve);
              },
            };
            return chain;
          },
        };
      }

      if (table === "scout_assignments") {
        return {
          select(_columns) {
            const filters = {};
            const lteFilters = {};
            let order = null;
            let limitN = null;
            const chain = {
              eq(column, value) { filters[column] = value; return chain; },
              // #2644: lazyCompleteDueTargetAssignments filtrerer på created_at <=
              // due-grænsen. Rækker uden created_at (ældre tests) er aldrig due.
              lte(column, value) { lteFilters[column] = value; return chain; },
              order(column, opts) { order = { column, ...opts }; return chain; },
              limit(n) { limitN = n; return chain; },
              maybeSingle() {
                const row = state.assignments.find((r) => Object.entries(filters).every(([k, v]) => r[k] === v)) || null;
                return Promise.resolve({ data: row ? clone(row) : null, error: null });
              },
              then(resolve) {
                let rows = state.assignments.filter((r) =>
                  Object.entries(filters).every(([k, v]) => r[k] === v) &&
                  Object.entries(lteFilters).every(([k, v]) => r[k] != null && r[k] <= v));
                if (order) {
                  rows = [...rows].sort((a, b) => {
                    const av = a[order.column], bv = b[order.column];
                    return order.ascending === false ? (av < bv ? 1 : -1) : (av > bv ? 1 : -1);
                  });
                }
                if (limitN != null) rows = rows.slice(0, limitN);
                return Promise.resolve({ data: clone(rows), error: null }).then(resolve);
              },
            };
            return chain;
          },
          insert(payload) {
            // created_at spejler Postgres' default (#3548: startTargetAssignment
            // læser den tilbage og udleder klar-tidspunktet af den).
            const row = {
              id: `assign-${state.assignments.length + 1}`,
              status: "active",
              created_at: new Date().toISOString(),
              ...clone(payload),
            };
            state.assignments.push(row);
            return {
              error: null,
              then(resolve) { return resolve({ error: null }); },
              select() {
                return { single: () => Promise.resolve({ data: { id: row.id, created_at: row.created_at }, error: null }) };
              },
            };
          },
          update(payload) {
            // #2644: skal både bære den gamle kæde (.eq("id") → await) og
            // lazy-claimens status-conditional (.eq("id").eq("status").select("id")).
            const filters = {};
            let wantSelect = false;
            const chain = {
              eq(column, value) { filters[column] = value; return chain; },
              select() { wantSelect = true; return chain; },
              then(resolve) {
                const rows = state.assignments.filter((r) => Object.entries(filters).every(([k, v]) => r[k] === v));
                for (const row of rows) {
                  Object.assign(row, payload);
                  state.updates.push({ id: row.id, payload: clone(payload) });
                }
                return resolve({ data: wantSelect ? rows.map((r) => ({ id: r.id })) : null, error: null });
              },
            };
            return chain;
          },
        };
      }

      // #2644: riders/academy_intake — kun brugt af hydrateCompletedVisibility
      // (scoutReportVisibility.js) når completed-assignments faktisk refererer
      // rider-id'er. Minimal chainable mock: select().eq()?.in().
      if (table === "riders") {
        return {
          select() {
            const filters = [];
            const chain = {
              eq(col, val) { filters.push([col, val]); return chain; },
              in(col, vals) {
                const rows = state.riders
                  .filter((r) => vals.includes(r[col]))
                  .filter((r) => filters.every(([c, v]) => r[c] === v));
                const result = Promise.resolve({ data: clone(rows), error: null });
                // #8878: skønnet læses sideinddelt (order + range).
                result.order = () => result;
                result.range = () => result;
                return result;
              },
              maybeSingle() {
                const row = state.riders.find((r) => filters.every(([c, v]) => r[c] === v)) ?? null;
                return Promise.resolve({ data: row ? clone(row) : null, error: null });
              },
            };
            return chain;
          },
        };
      }
      if (table === "academy_intake") {
        return {
          select() {
            const filters = [];
            const chain = {
              eq(col, val) { filters.push([col, val]); return chain; },
              in(col, vals) {
                const rows = state.academyIntake
                  .filter((r) => vals.includes(r[col]))
                  .filter((r) => filters.every(([c, v]) => r[c] === v));
                return Promise.resolve({ data: clone(rows), error: null });
              },
            };
            return chain;
          },
        };
      }

      // #8878: skønnet og faldet læser deres egne tabeller; hver test giver rækkerne.
      if (tables[table]) {
        let rows = tables[table];
        const chain = {
          select() { return chain; }, or() { return chain; }, order() { return chain; }, range() { return chain; },
          eq(col, val) { rows = rows.filter((r) => r[col] === val); return chain; },
          in(col, vals) { rows = rows.filter((r) => vals.includes(r[col])); return chain; },
          then(resolve) { return Promise.resolve({ data: clone(rows), error: null }).then(resolve); },
        };
        return chain;
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  };
}

const NOW = new Date("2026-07-10T12:00:00Z");

test('beta scouting final money refusal creates no legacy assignment or debit',async()=>{
  const db=createScoutSupabase({team:{id:'team-1',balance:1000000},marketStage:'beta',
    marketRPCError:{code:'P0001',message:'market_gate_6181:insufficient_available_balance',details:'{"available":0,"locked":1000000}'}});
  const result=await startMission({teamId:'team-1',criteria:{scope:'country',value:'DK'},seasonId:'season-1'},db,NOW);
  assert.equal(result.ok,false);assert.equal(result.error,'insufficient_available_balance');
  assert.equal(db.state.assignments.length,0);assert.equal(db.state.finance_transactions.length,0);assert.equal(db.state.team.balance,1000000);
});

// ─── getScoutState ────────────────────────────────────────────────────────────

test("getScoutState: no hired scout → DEFAULT_SCOUT + capacity 1", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 } });
  const result = await getScoutState("team-1", supabase);
  assert.deepEqual(result.scout, DEFAULT_SCOUT);
  assert.equal(result.capacity, 1);
  assert.deepEqual(result.active, []);
  assert.deepEqual(result.completed, []);
});

test("getScoutState: exposes jobConfig (priser/varigheder) fra SCOUT_JOB_CONFIG", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 } });
  const result = await getScoutState("team-1", supabase);
  assert.deepEqual(result.jobConfig, {
    targetEtaMinutes: SCOUT_JOB_CONFIG.target.etaMinutes,
    targetCostPerLevel: SCOUT_JOB_CONFIG.target.costPerLevel,
    missionDays: SCOUT_JOB_CONFIG.mission.days,
    missionCost: SCOUT_JOB_CONFIG.mission.cost,
  });
});

test("getScoutState: hired scouting-staff → real overall/roleSkills, capacity reflects overall", async () => {
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    staff: [{
      id: "staff-1", team_id: "team-1", role: "scouting", status: "active", name: "Kim Andersen",
      tier: 4, created_at: "2026-06-20T09:00:00Z",
    }],
    abilities: [{ staff_id: "staff-1", overall: 85, role_skills: { evaluation: 80, reach: 90 } }],
  });
  const result = await getScoutState("team-1", supabase);
  assert.deepEqual(result.scout, {
    id: "staff-1", name: "Kim Andersen", tier: 4, hiredAt: "2026-06-20T09:00:00Z",
    overall: 85, roleSkills: { evaluation: 80, reach: 90 }, isDefault: false,
  });
  assert.equal(result.capacity, 2); // overall >= 80
});

// #3489: op til 2 samtidige aktive scouting-staff nu — loadScout skal vælge
// den stærkeste (højeste overall) som "den handlende spejder", uanset slot-
// rækkefølge (denne fixture sætter den svageste i slot 1, den stærkeste i slot 2).
test("getScoutState: 2 active scouting-staff → picks the strongest (highest overall), not slot order", async () => {
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    staff: [
      { id: "staff-weak", team_id: "team-1", role: "scouting", status: "active", name: "Weak Scout", tier: 2, slot: 1, created_at: "2026-06-01T00:00:00Z" },
      { id: "staff-strong", team_id: "team-1", role: "scouting", status: "active", name: "Strong Scout", tier: 5, slot: 2, created_at: "2026-06-20T09:00:00Z" },
    ],
    abilities: [
      { staff_id: "staff-weak", overall: 45, role_skills: { evaluation: 40, reach: 50 } },
      { staff_id: "staff-strong", overall: 90, role_skills: { evaluation: 88, reach: 92 } },
    ],
  });
  const result = await getScoutState("team-1", supabase);
  assert.deepEqual(result.scout, {
    id: "staff-strong", name: "Strong Scout", tier: 5, hiredAt: "2026-06-20T09:00:00Z",
    overall: 90, roleSkills: { evaluation: 88, reach: 92 }, isDefault: false,
  });
});

test("getScoutState: fired scouting-staff does NOT count as hired", async () => {
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    staff: [{ id: "staff-1", team_id: "team-1", role: "scouting", status: "fired", name: "Kim" }],
  });
  const result = await getScoutState("team-1", supabase);
  assert.deepEqual(result.scout, DEFAULT_SCOUT);
});

test("getScoutState: returns active + completed missions (#9119: kun missioner)", async () => {
  const assignments = [
    { id: "a1", team_id: "team-1", status: "active", kind: "target" },
    { id: "a2", team_id: "team-1", status: "completed", kind: "target", completed_at: "2026-07-01T00:00:00Z" },
    { id: "a3", team_id: "team-1", status: "completed", kind: "mission", completed_at: "2026-07-05T00:00:00Z" },
    { id: "a4", team_id: "team-2", status: "active", kind: "target" }, // andet hold
  ];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments });
  const result = await getScoutState("team-1", supabase);
  assert.equal(result.active.length, 1);
  assert.equal(result.active[0].id, "a1");
  // #9119: completed er kun missioner; enkelt-rapporter ligger i teamHistory.
  assert.deepEqual(result.completed.map((r) => r.id), ["a3"]);
});

// #9119/#9160 (ejer 6/12): "Den skal gemme flere end 6 talentspejder missioner".
// Missioner deler ikke længere loft med enkelt-rytter-undersøgelser.
test("getScoutState: mange enkelt-rapporter skubber ikke missioner ud (#9119)", async () => {
  const oldMissions = Array.from({ length: 8 }, (_, i) => ({
    id: `m${i}`, team_id: "team-1", status: "completed", kind: "mission",
    completed_at: `2026-01-0${i + 1}T00:00:00Z`, result: { shortlist: [] },
  }));
  const laterTargets = Array.from({ length: 25 }, (_, i) => ({
    id: `t${i}`, team_id: "team-1", status: "completed", kind: "target", target_level: 1,
    completed_at: `2026-02-${String(i + 1).padStart(2, "0")}T00:00:00Z`,
  }));
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments: [...oldMissions, ...laterTargets] });
  const result = await getScoutState("team-1", supabase);
  assert.equal(result.completed.length, 8);
  assert.ok(result.completed.every((r) => r.kind === "mission"));
});

// #2721 — det REELLE gap efter #3369: `teamHistory` skal IKKE forsvinde bare
// fordi mission-completions fylder completed's blandede 20-cap op. Simulerer
// præcis symptomet issuet blev genåbnet for (audit 2026-08-15): en target-
// undersøgelse fra før 20 senere mission-fund er stadig synlig i teamHistory,
// selvom den er røget ud af `completed`.
test("getScoutState: teamHistory er afkoblet fra completed (#2721)", async () => {
  const oldTarget = {
    id: "t-old", team_id: "team-1", status: "completed", kind: "target",
    rider_id: "rider-old", target_level: 1, completed_at: "2026-01-01T00:00:00Z",
  };
  const laterMissions = Array.from({ length: 20 }, (_, i) => ({
    id: `m${i}`, team_id: "team-1", status: "completed", kind: "mission",
    completed_at: `2026-02-${String(i + 1).padStart(2, "0")}T00:00:00Z`,
    result: { shortlist: [] },
  }));
  const riders = [{ id: "rider-old", team_id: null, pending_team_id: null, is_academy: false, owner_is_ai: false, team: null }];
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    assignments: [oldTarget, ...laterMissions],
    riders,
  });
  const result = await getScoutState("team-1", supabase);
  // completed er kun missioner (#9119), så target-undersøgelsen står aldrig dér.
  assert.equal(result.completed.length, 20);
  assert.ok(!result.completed.some((r) => r.id === "t-old"));
  // ...men teamHistory (egen target-only forespørgsel) har den stadig.
  assert.deepEqual(result.teamHistory.map((r) => r.id), ["t-old"]);
  assert.equal(result.teamHistory[0].rider_id, "rider-old");
});

// #3548: nedtællingen i frontend må ikke udlede klar-tidspunktet selv — serveren
// leverer det på aktive målrettede opgaver, udledt af PRÆCIS den regel
// lazyCompleteDueTargetAssignments håndhæver (created_at + targetEtaMinutes).
test("getScoutState: aktiv målrettet opgave bærer ready_at = created_at + targetEtaMinutes", async () => {
  // Startet for 5 min siden mod ægte ur: opgaven er stadig aktiv (ikke due), så
  // lazyCompleteDueTargetAssignments lader den ligge og vi kan se ready_at.
  const createdAt = new Date(Date.now() - 5 * 60_000).toISOString();
  const assignments = [
    { id: "a1", team_id: "team-1", status: "active", kind: "target", created_at: createdAt },
  ];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments });
  const result = await getScoutState("team-1", supabase);
  assert.equal(result.active.length, 1);
  assert.equal(
    result.active[0].ready_at,
    new Date(Date.parse(createdAt) + SCOUT_JOB_CONFIG.target.etaMinutes * 60_000).toISOString(),
  );
});

// #3997: missioner bærer nu ready_at = created_at + mission.days×24t — samme
// "server ejer reglen"-kontrakt som target allerede havde (#3548). FØR modnede
// missioner udelukkende via den dags-granulære ready_on-kolonne + den natlige
// 22-sweep (en "1-dags" mission sendt kl. 09 tog derfor reelt 23-46 timer).
test("getScoutState: aktiv mission bærer ready_at = created_at + mission.days×24t", async () => {
  const createdAt = "2026-07-10T09:00:00.000Z";
  const assignments = [
    { id: "m1", team_id: "team-1", status: "active", kind: "mission", created_at: createdAt, ready_on: "2026-07-12" },
  ];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments });
  const result = await getScoutState("team-1", supabase);
  assert.equal(
    result.active[0].ready_at,
    new Date(Date.parse(createdAt) + SCOUT_JOB_CONFIG.mission.days * 24 * 60 * 60 * 1000).toISOString(),
  );
  assert.equal(result.active[0].ready_on, "2026-07-12"); // bevaret til visning/bagudkompatibilitet
});

test("getScoutState: mission uden created_at får intet ready_at (defensivt)", async () => {
  const assignments = [{ id: "m1", team_id: "team-1", status: "active", kind: "mission", ready_on: "2026-07-12" }];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments });
  // createScoutSupabase-mocken stemplet et created_at ved insert, men denne
  // fixture er sat direkte i state — simulerer en (utænkelig men defensivt
  // dækket) række uden feltet.
  supabase.state.assignments[0].created_at = null;
  const result = await getScoutState("team-1", supabase);
  assert.equal(result.active[0].ready_at, undefined);
});

test("getScoutState: målrettet opgave uden created_at får intet ready_at (UI falder tilbage til flad ETA)", async () => {
  const assignments = [{ id: "a1", team_id: "team-1", status: "active", kind: "target" }];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments });
  const result = await getScoutState("team-1", supabase);
  assert.equal(result.active[0].ready_at, undefined);
});

// ─── getScoutState: #2644 synligheds-guard (scoutReportVisibility.js) ────────
// Test der låser klassen (#2623/#2644): en rapport må ALDRIG afsløre en rytter
// der lige nu er skjult/utilgængelig — hverken via et åbent akademi-intake-
// tilbud eller et sat pending_team_id — uanset hvad han var på genererings-
// tidspunktet.

test("getScoutState: mission-shortlist skjuler rytter med åbent ('offered') akademi-intake-tilbud", async () => {
  const assignments = [{
    id: "m1", team_id: "team-1", status: "completed", kind: "mission",
    completed_at: "2026-07-18T00:00:00Z",
    result: { shortlist: ["rider-hidden", "rider-visible"], top_rider_id: "rider-hidden" },
  }];
  const riders = [
    { id: "rider-hidden", team_id: null, pending_team_id: null, is_academy: false, team: null },
    { id: "rider-visible", team_id: null, pending_team_id: null, is_academy: false, team: null },
  ];
  const academyIntake = [{ rider_id: "rider-hidden", status: "offered" }];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments, riders, academyIntake });
  const result = await getScoutState("team-1", supabase);
  const mission = result.completed.find((a) => a.id === "m1");
  assert.deepEqual(mission.result.shortlist, ["rider-visible"]);
  assert.equal(mission.result.top_rider_id, null); // topfundet VAR den skjulte rytter
  assert.deepEqual(mission.riderStatus, { "rider-visible": { status: "free_agent" } });
});

test("getScoutState: mission-shortlist skjuler rytter med pending_team_id (midt i handelsflow)", async () => {
  const assignments = [{
    id: "m1", team_id: "team-1", status: "completed", kind: "mission",
    completed_at: "2026-07-18T00:00:00Z",
    result: { shortlist: ["rider-pending", "rider-free"], top_rider_id: "rider-free" },
  }];
  const riders = [
    { id: "rider-pending", team_id: null, pending_team_id: "team-9", is_academy: false, team: null },
    { id: "rider-free", team_id: null, pending_team_id: null, is_academy: false, team: null },
  ];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments, riders });
  const result = await getScoutState("team-1", supabase);
  const mission = result.completed.find((a) => a.id === "m1");
  assert.deepEqual(mission.result.shortlist, ["rider-free"]);
  assert.equal(mission.result.top_rider_id, "rider-free");
});

test("getScoutState: rytter der har fået et hold siden rapporten blev genereret forbliver synlig med holdnavn (#2644 beslutning 4)", async () => {
  const assignments = [{
    id: "m1", team_id: "team-1", status: "completed", kind: "mission",
    completed_at: "2026-07-18T00:00:00Z",
    result: { shortlist: ["rider-signed"], top_rider_id: "rider-signed" },
  }];
  const riders = [
    { id: "rider-signed", team_id: "team-42", pending_team_id: null, is_academy: false, team: { name: "FC Nordkyst" } },
  ];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments, riders });
  const result = await getScoutState("team-1", supabase);
  const mission = result.completed.find((a) => a.id === "m1");
  assert.deepEqual(mission.result.shortlist, ["rider-signed"]); // IKKE skjult — bare ikke længere fri agent
  assert.deepEqual(mission.riderStatus, { "rider-signed": { status: "team", teamId: "team-42", teamName: "FC Nordkyst" } });
});

// #2644 del 2: en mission startet med targetPool "other_teams" finder pr.
// definition ryttere PÅ et hold — rapporten skal vise holdnavnet fra start,
// ikke kun når en oprindeligt fri agent senere bliver hentet (testen ovenfor).
test("getScoutState: other_teams-mission viser fundne ryttere med korrekt holdnavn", async () => {
  const assignments = [{
    id: "m1", team_id: "team-1", status: "completed", kind: "mission",
    mission_criteria: { scope: "u23", targetPool: "other_teams" },
    completed_at: "2026-07-18T00:00:00Z",
    result: { shortlist: ["rider-rival"], top_rider_id: "rider-rival" },
  }];
  const riders = [
    { id: "rider-rival", team_id: "team-77", pending_team_id: null, is_academy: false, team: { name: "Team Rival" } },
  ];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments, riders });
  const result = await getScoutState("team-1", supabase);
  const mission = result.completed.find((a) => a.id === "m1");
  assert.deepEqual(mission.result.shortlist, ["rider-rival"]);
  assert.deepEqual(mission.riderStatus, { "rider-rival": { status: "team", teamId: "team-77", teamName: "Team Rival" } });
});

test("getScoutState: target-rapport skjuler rider_id hvis rytteren er blevet usøgbar siden opgaven modnede", async () => {
  const assignments = [{
    id: "t1", team_id: "team-1", status: "completed", kind: "target",
    rider_id: "rider-hidden", completed_at: "2026-07-18T00:00:00Z", result: { level: 2 },
  }];
  const riders = [{ id: "rider-hidden", team_id: null, pending_team_id: "team-9", is_academy: false, team: null }];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments, riders });
  const result = await getScoutState("team-1", supabase);
  // #9119: enkelt-rapporter står i teamHistory, ikke i completed.
  const target = result.teamHistory.find((a) => a.id === "t1");
  assert.equal(target.rider_id, null);
  assert.deepEqual(target.riderStatus, {});
});

// ─── startTargetAssignment ────────────────────────────────────────────────────

test("startTargetAssignment: happy path (level 0→1) inserts + debits travel cost", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 } });
  const result = await startTargetAssignment(
    { teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW
  );
  assert.equal(result.ok, true);
  assert.equal(result.assignment.targetLevel, 1);
  assert.equal(result.assignment.travelCost, SCOUT_JOB_CONFIG.target.costPerLevel);
  assert.equal(result.assignment.startedOn, "2026-07-10");
  // #2644: target daysPerLevel=0 (~30 min svartid, uanset niveau) — modner
  // samme kalenderdag ved nattens sweep, ikke i morgen.
  assert.equal(result.assignment.readyOn, "2026-07-10");
  assert.equal(supabase.state.team.balance, 100_000 - SCOUT_JOB_CONFIG.target.costPerLevel);
  assert.equal(supabase.state.finance_transactions.length, 1);
  const tx = supabase.state.finance_transactions[0];
  assert.equal(tx.type, "scout_travel");
  assert.equal(tx.idempotency_key, `scout_travel:team-1:${result.assignment.id}`);
  // #3198-fund-8: reason_code manglede før denne fix.
  assert.equal(tx.reason_code, "scout_travel");
  assert.equal(supabase.state.assignments[0].staff_id, null); // default-spejder
});

// #3548: POST-svaret bærer klar-tidspunktet, så nedtællingen kan starte med det
// samme i stedet for først ved næste GET /scouting/me.
test("startTargetAssignment: svaret bærer readyAt udledt af rækkens EGEN created_at", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 } });
  const result = await startTargetAssignment(
    { teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW
  );
  assert.equal(result.ok, true);
  const inserted = supabase.state.assignments[0];
  assert.ok(inserted.created_at, "insert-rækken mangler created_at");
  assert.equal(
    result.assignment.readyAt,
    new Date(Date.parse(inserted.created_at) + SCOUT_JOB_CONFIG.target.etaMinutes * 60_000).toISOString(),
  );
});

test("startTargetAssignment: existing scout_actions level advances fromLevel/toLevel + cost", async () => {
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    scoutActions: [
      { team_id: "team-1", rider_id: "rider-1" },
      { team_id: "team-1", rider_id: "rider-1" },
    ],
  });
  const result = await startTargetAssignment(
    { teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW
  );
  assert.equal(result.ok, true);
  assert.equal(result.assignment.targetLevel, 3);
  assert.equal(result.assignment.travelCost, SCOUT_JOB_CONFIG.target.costPerLevel); // 1 step
  assert.equal(result.assignment.readyOn, "2026-07-10"); // #2644: daysPerLevel=0 → samme dag
});

test("startTargetAssignment: already at maxLevel (3) → max_level, no insert/debit", async () => {
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    scoutActions: [
      { team_id: "team-1", rider_id: "rider-1" },
      { team_id: "team-1", rider_id: "rider-1" },
      { team_id: "team-1", rider_id: "rider-1" },
    ],
  });
  const result = await startTargetAssignment(
    { teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW
  );
  assert.deepEqual(result, { ok: false, error: "max_level" });
  assert.equal(supabase.state.assignments.length, 0);
  assert.equal(supabase.state.finance_transactions.length, 0);
});

test("startTargetAssignment: at capacity (1 active, default scout) → capacity", async () => {
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    assignments: [{ id: "a1", team_id: "team-1", status: "active", kind: "target" }],
  });
  const result = await startTargetAssignment(
    { teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW
  );
  assert.deepEqual(result, { ok: false, error: "capacity" });
  assert.equal(supabase.state.finance_transactions.length, 0);
});

test("startTargetAssignment: insufficient balance → insufficient_funds, no insert/debit", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100 } });
  const result = await startTargetAssignment(
    { teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW
  );
  assert.deepEqual(result, { ok: false, error: "insufficient_funds" });
  assert.equal(supabase.state.assignments.length, 0);
});

test("startTargetAssignment: hired scout overall>=80 → capacity 2 allows second active job", async () => {
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    staff: [{ id: "staff-1", team_id: "team-1", role: "scouting", status: "active", name: "Top Scout" }],
    abilities: [{ staff_id: "staff-1", overall: 85, role_skills: { evaluation: 80, reach: 90 } }],
    assignments: [{ id: "a1", team_id: "team-1", status: "active", kind: "target" }],
  });
  const result = await startTargetAssignment(
    { teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW
  );
  assert.equal(result.ok, true);
  assert.equal(supabase.state.assignments[1].staff_id, "staff-1");
});

// ─── #8878: nyt kig, når den viste sikkerhed er faldet ───────────────────────

const LOOK_SEASONS = [
  { number: 1, start_date: "2026-04-01", end_date: "2026-05-31" },
  { number: 2, start_date: "2026-06-01", end_date: null },
];
const IN_LAST_SEASON = "2026-05-10T12:00:00Z";
const IN_THIS_SEASON = "2026-06-10T12:00:00Z";

function fullyScouted({ lastLook = IN_LAST_SEASON, certainty = "sure", riderTeam = "team-2", ...over } = {}) {
  return createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    // Plads til to, så kun reglen om samme rytter kan stoppe et dobbelt kig.
    staff: [{ id: "staff-1", team_id: "team-1", role: "scouting", status: "active", name: "Scout A" }],
    abilities: [{ staff_id: "staff-1", overall: 85, role_skills: {} }],
    scoutActions: [IN_LAST_SEASON, IN_LAST_SEASON, lastLook].map((created_at, i) => ({
      id: i + 1, team_id: "team-1", rider_id: "rider-1", created_at,
    })),
    riders: [{ id: "rider-1", team_id: riderTeam, best_role_rating: 50 }],
    estimateStage: "on",
    tables: {
      rider_potential_estimates: [{ rider_id: "rider-1", team_id: "team-1", value: 70, certainty }],
      rider_derived_abilities: [], rider_ownership_events: [], seasons: LOOK_SEASONS,
    },
    ...over,
  });
}
const START = { teamId: "team-1", riderId: "rider-1", seasonId: "season-2" };
const PRICE = SCOUT_JOB_CONFIG.target.costPerLevel;

test("#8878: fuldt scoutet og sikkerheden er faldet → nyt kig til samme pris og varighed", async () => {
  const supabase = fullyScouted();
  const result = await startTargetAssignment(START, supabase, NOW);
  assert.equal(result.ok, true);
  assert.equal(result.assignment.targetLevel, 3);
  assert.equal(result.assignment.travelCost, PRICE);
  const normal = await startTargetAssignment(START, createScoutSupabase({ team: { id: "team-1", balance: 100_000 } }), NOW);
  assert.equal(result.assignment.travelCost, normal.assignment.travelCost);
  assert.equal(result.assignment.readyOn, normal.assignment.readyOn);
  assert.equal(result.assignment.readyAt, normal.assignment.readyAt);
  assert.equal(supabase.state.team.balance, 100_000 - PRICE);
});

test("#8878: ikke faldet → max_level som før, intet trækkes", async () => {
  const cases = {
    "kig i denne sæson": { lastLook: IN_THIS_SEASON },
    "ordet kan ikke falde længere": { certainty: "unsure" },
    "spilleren ser ikke skønnet": { estimateStage: "off" },
  };
  for (const [name, over] of Object.entries(cases)) {
    const supabase = fullyScouted(over);
    assert.deepEqual(await startTargetAssignment(START, supabase, NOW), { ok: false, error: "max_level" }, name);
    assert.equal(supabase.state.assignments.length, 0, name);
    assert.equal(supabase.state.finance_transactions.length, 0, name);
  }
});

test("#8878: egne ryttere kan ikke scoutes, hverken faldet eller uscoutet", async () => {
  for (const supabase of [fullyScouted({ riderTeam: "team-1" }), fullyScouted({ riderTeam: "team-1", scoutActions: [] })]) {
    assert.deepEqual(await startTargetAssignment(START, supabase, NOW), { ok: false, error: "own_rider" });
    assert.equal(supabase.state.finance_transactions.length, 0);
  }
});

test("#8878: max_level vinder over optaget spejder, så et dødt kig aldrig lægges i kø", async () => {
  const busy = [1, 2].map((n) => ({ id: `m${n}`, team_id: "team-1", status: "active", kind: "mission", staff_id: "staff-1" }));
  assert.equal((await startTargetAssignment(START, fullyScouted({ lastLook: IN_THIS_SEASON, scoutPerStaff: "on", assignments: busy }), NOW)).error, "max_level");
  assert.equal((await startTargetAssignment(START, fullyScouted({ scoutPerStaff: "on", assignments: busy }), NOW)).error, "capacity");
});

test("#8878: dobbelttryk og samtidige kald → ét kig og én betaling, også ved et normalt kig", async () => {
  for (const make of [() => fullyScouted(), () => fullyScouted({ scoutActions: [] }), () => fullyScouted({ scoutPerStaff: "on" })]) {
    const supabase = make();
    const results = await Promise.all([1, 2, 3].map(() => startTargetAssignment(START, supabase, NOW)));
    const late = await startTargetAssignment(START, supabase, NOW);
    assert.equal(supabase.state.assignments.length, 1);
    assert.equal(supabase.state.finance_transactions.length, 1);
    assert.equal(supabase.state.team.balance, 100_000 - PRICE);
    const id = supabase.state.assignments[0].id;
    for (const r of [...results, late]) {
      assert.equal(r.ok, true);
      assert.equal(r.assignment.id, id);
      assert.ok(r.assignment.readyAt);
    }
    assert.equal(results.filter((r) => !r.alreadyActive).length, 1);
    assert.equal(late.alreadyActive, true);
  }
});

test("#8878: beta-betalingsstien rammer indekset → den aktive opgave er svaret, intet trækkes", async () => {
  const supabase = fullyScouted({
    marketStage: "beta",
    marketRPCError: { code: "23505", message: 'duplicate key value violates unique constraint "scout_assignments_one_active_look_uq"' },
  });
  const rpc = supabase.rpc;
  supabase.rpc = (name, params) => {
    supabase.state.assignments = [{ id: "first", team_id: "team-1", status: "active", kind: "target", rider_id: "rider-1", created_at: NOW.toISOString() }];
    return rpc(name, params);
  };
  const result = await startTargetAssignment(START, supabase, NOW);
  assert.equal(result.alreadyActive, true);
  assert.equal(result.assignment.id, "first");
  assert.equal(supabase.state.finance_transactions.length, 0);
});

// ─── startMission ─────────────────────────────────────────────────────────────

test("startMission: happy path inserts flat-cost mission + debits, defaults targetPool to free_agents", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 } });
  const criteria = { scope: "division", value: "div-1" };
  const result = await startMission({ teamId: "team-1", criteria, seasonId: "season-1" }, supabase, NOW);
  assert.equal(result.ok, true);
  assert.equal(result.assignment.travelCost, SCOUT_JOB_CONFIG.mission.cost);
  assert.equal(result.assignment.readyOn, "2026-07-11"); // +1 dag (mission.days, #3652)
  // #3997: readyAt er den PRÆCISE modnings-deadline (created_at + mission.days×24t)
  // — samme "server ejer reglen"-kontrakt som startTargetAssignment.readyAt (#3548).
  assert.ok(result.assignment.readyAt, "startMission-svaret mangler readyAt");
  const createdAt = Date.parse(supabase.state.assignments[0].created_at);
  assert.equal(
    result.assignment.readyAt,
    new Date(createdAt + SCOUT_JOB_CONFIG.mission.days * 24 * 60 * 60 * 1000).toISOString(),
  );
  // #2644 del 2: ingen targetPool i input-criteria → normaliseret til "free_agents"
  // (bagudkompatibel default, ikke en kontraktændring for eksisterende kaldere).
  assert.deepEqual(supabase.state.assignments[0].mission_criteria, { ...criteria, targetPool: "free_agents" });
  assert.deepEqual(result.assignment.criteria, { ...criteria, targetPool: "free_agents" });
  assert.equal(supabase.state.team.balance, 100_000 - SCOUT_JOB_CONFIG.mission.cost);
  // #3198-fund-8: reason_code manglede før denne fix (også på mission-varianten
  // af scout_travel, separat write-site fra startTargetAssignment ovenfor).
  const tx = supabase.state.finance_transactions[0];
  assert.equal(tx.type, "scout_travel");
  assert.equal(tx.reason_code, "scout_travel");
});

test("startMission: insufficient balance → insufficient_funds", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100 } });
  const result = await startMission(
    { teamId: "team-1", criteria: { scope: "u23" }, seasonId: "season-1" }, supabase, NOW
  );
  assert.deepEqual(result, { ok: false, error: "insufficient_funds" });
});

// #2644 del 2 (ejer-go 18/7): targeting-valg — spilleren vælger free_agents
// (default/bagudkompatibel) eller other_teams pr. mission.

test("startMission: targetPool: 'other_teams' accepteres og gemmes på mission_criteria", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 } });
  const criteria = { scope: "u23", targetPool: "other_teams" };
  const result = await startMission({ teamId: "team-1", criteria, seasonId: "season-1" }, supabase, NOW);
  assert.equal(result.ok, true);
  assert.deepEqual(supabase.state.assignments[0].mission_criteria, { scope: "u23", targetPool: "other_teams" });
});

test("startMission: ugyldig targetPool → invalid_target_pool, ingen insert/debit", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 } });
  const criteria = { scope: "u23", targetPool: "rival_managers" };
  const result = await startMission({ teamId: "team-1", criteria, seasonId: "season-1" }, supabase, NOW);
  assert.deepEqual(result, { ok: false, error: "invalid_target_pool" });
  assert.equal(supabase.state.assignments.length, 0);
  assert.equal(supabase.state.finance_transactions.length, 0);
});

// ─── idempotent-skip propagation ────────────────────────────────────────────

function makeRpcDuplicate(supabase) {
  const original = supabase.rpc.bind(supabase);
  // #3854: kun debiteringen er en dublet; den låste INSERT kører som normalt.
  supabase.rpc = (name, params) => (name === "increment_balance_with_audit"
    ? Promise.resolve({ data: null, error: { code: "23505", message: "duplicate key" } })
    : original(name, params));
}

test("startTargetAssignment: idempotent debit-skip → ok med skipped:true, assignment still inserted", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 } });
  makeRpcDuplicate(supabase);
  const result = await startTargetAssignment(
    { teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW
  );
  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.equal(supabase.state.assignments.length, 1);
});

// ─── cancelAssignment ─────────────────────────────────────────────────────────

test("cancelAssignment: active assignment → cancelled, no refund", async () => {
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    assignments: [{ id: "a1", team_id: "team-1", status: "active", kind: "target" }],
  });
  const result = await cancelAssignment({ teamId: "team-1", assignmentId: "a1" }, supabase);
  assert.deepEqual(result, { ok: true });
  assert.equal(supabase.state.assignments[0].status, "cancelled");
  assert.equal(supabase.state.finance_transactions.length, 0); // ingen refusion v1
});

test("cancelAssignment: unknown id → not_found", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 } });
  const result = await cancelAssignment({ teamId: "team-1", assignmentId: "nope" }, supabase);
  assert.deepEqual(result, { ok: false, error: "not_found" });
});

test("cancelAssignment: other team's assignment → not_found (no cross-team cancel)", async () => {
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    assignments: [{ id: "a1", team_id: "team-2", status: "active", kind: "target" }],
  });
  const result = await cancelAssignment({ teamId: "team-1", assignmentId: "a1" }, supabase);
  assert.deepEqual(result, { ok: false, error: "not_found" });
});

test("cancelAssignment: already completed → not_found (can't cancel a finished job)", async () => {
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    assignments: [{ id: "a1", team_id: "team-1", status: "completed", kind: "target" }],
  });
  const result = await cancelAssignment({ teamId: "team-1", assignmentId: "a1" }, supabase);
  assert.deepEqual(result, { ok: false, error: "not_found" });
});

// ─── loadScoutHistory (#3203) ─────────────────────────────────────────────────

test("loadScoutHistory: returns only this staff's completed target jobs, newest first", async () => {
  const assignments = [
    { id: "t1", team_id: "team-1", staff_id: "staff-1", status: "completed", kind: "target", rider_id: "rider-1", target_level: 1, completed_at: "2026-07-01T00:00:00Z" },
    { id: "t2", team_id: "team-1", staff_id: "staff-1", status: "completed", kind: "target", rider_id: "rider-2", target_level: 2, completed_at: "2026-07-15T00:00:00Z" },
    // andre kind/status/staff/team — skal alle ekskluderes
    { id: "t3", team_id: "team-1", staff_id: "staff-1", status: "active", kind: "target", rider_id: "rider-3", completed_at: null },
    { id: "m1", team_id: "team-1", staff_id: "staff-1", status: "completed", kind: "mission", completed_at: "2026-07-20T00:00:00Z", result: { shortlist: [] } },
    { id: "t4", team_id: "team-1", staff_id: "staff-2", status: "completed", kind: "target", rider_id: "rider-4", completed_at: "2026-07-18T00:00:00Z" },
    { id: "t5", team_id: "team-2", staff_id: "staff-1", status: "completed", kind: "target", rider_id: "rider-5", completed_at: "2026-07-19T00:00:00Z" },
  ];
  // hydrateCompletedVisibility behandler en rider_id UDEN kendt riders-række
  // som skjult (defensivt) — de to forventede synlige ryttere skal derfor
  // have en visning-fixture, ligesom getScoutState-testene ovenfor.
  const riders = [
    { id: "rider-1", team_id: null, pending_team_id: null, is_academy: false, owner_is_ai: false, team: null },
    { id: "rider-2", team_id: null, pending_team_id: null, is_academy: false, owner_is_ai: false, team: null },
  ];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments, riders });
  const history = await loadScoutHistory({ teamId: "team-1", staffId: "staff-1" }, supabase);
  assert.deepEqual(history.map((r) => r.id), ["t2", "t1"]); // nyeste først
  assert.equal(history[0].rider_id, "rider-2");
  assert.equal(history[0].target_level, 2);
});

test("loadScoutHistory: unknown/foreign staffId → empty list, no error (no cross-team leak)", async () => {
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    assignments: [{ id: "t1", team_id: "team-1", staff_id: "staff-other", status: "completed", kind: "target", rider_id: "rider-1", completed_at: "2026-07-01T00:00:00Z" }],
  });
  const history = await loadScoutHistory({ teamId: "team-1", staffId: "staff-1" }, supabase);
  assert.deepEqual(history, []);
});

test("loadScoutHistory: no staffId → empty list without querying", async () => {
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 } });
  const history = await loadScoutHistory({ teamId: "team-1", staffId: null }, supabase);
  assert.deepEqual(history, []);
});

test("loadScoutHistory: hides rider_id if the rider has become unavailable since the report matured (#2644 guard)", async () => {
  const assignments = [{
    id: "t1", team_id: "team-1", staff_id: "staff-1", status: "completed", kind: "target",
    rider_id: "rider-hidden", target_level: 2, completed_at: "2026-07-18T00:00:00Z",
  }];
  const riders = [{ id: "rider-hidden", team_id: null, pending_team_id: "team-9", is_academy: false, team: null }];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments, riders });
  const history = await loadScoutHistory({ teamId: "team-1", staffId: "staff-1" }, supabase);
  assert.equal(history[0].rider_id, null);
  assert.deepEqual(history[0].riderStatus, {});
});

// ─── loadTeamScoutHistory (#2721 — team-bred pendant til #3203) ──────────────

test("loadTeamScoutHistory: returns team's completed target jobs across ALL scouts, newest first", async () => {
  const assignments = [
    { id: "t1", team_id: "team-1", staff_id: "staff-1", status: "completed", kind: "target", rider_id: "rider-1", target_level: 1, completed_at: "2026-07-01T00:00:00Z" },
    // en ANDEN scout end t1 — team-historikken skal IKKE filtrere på staff_id,
    // i modsætning til loadScoutHistory (#3203, pr.-scout).
    { id: "t2", team_id: "team-1", staff_id: "staff-2", status: "completed", kind: "target", rider_id: "rider-2", target_level: 2, completed_at: "2026-07-15T00:00:00Z" },
    // andre kind/status/team — skal alle ekskluderes
    { id: "t3", team_id: "team-1", staff_id: "staff-1", status: "active", kind: "target", rider_id: "rider-3", completed_at: null },
    { id: "m1", team_id: "team-1", staff_id: "staff-1", status: "completed", kind: "mission", completed_at: "2026-07-20T00:00:00Z", result: { shortlist: [] } },
    { id: "t4", team_id: "team-2", staff_id: "staff-1", status: "completed", kind: "target", rider_id: "rider-4", completed_at: "2026-07-19T00:00:00Z" },
  ];
  const riders = [
    { id: "rider-1", team_id: null, pending_team_id: null, is_academy: false, owner_is_ai: false, team: null },
    { id: "rider-2", team_id: null, pending_team_id: null, is_academy: false, owner_is_ai: false, team: null },
  ];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments, riders });
  const history = await loadTeamScoutHistory("team-1", supabase);
  assert.deepEqual(history.map((r) => r.id), ["t2", "t1"]); // nyeste først, uafhængigt af scout
  assert.equal(history[0].rider_id, "rider-2");
});

test("loadTeamScoutHistory: hides rider_id if the rider has become unavailable since the report matured (#2644 guard)", async () => {
  const assignments = [{
    id: "t1", team_id: "team-1", staff_id: "staff-1", status: "completed", kind: "target",
    rider_id: "rider-hidden", target_level: 2, completed_at: "2026-07-18T00:00:00Z",
  }];
  const riders = [{ id: "rider-hidden", team_id: null, pending_team_id: "team-9", is_academy: false, team: null }];
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: 100_000 }, assignments, riders });
  const history = await loadTeamScoutHistory("team-1", supabase);
  assert.equal(history[0].rider_id, null);
  assert.deepEqual(history[0].riderStatus, {});
});

// ─── #6237: disponibel saldo (penge låst i auktionsbud) ──────────────────────

test("#6237 startTargetAssignment: rejse kan ikke betales med penge låst i et førende bud", async () => {
  const cost = SCOUT_JOB_CONFIG.target.costPerLevel;
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: cost + 100 },
    leadingAuctions: [{ id: "a1", current_price: 101 }],
  });
  const result = await startTargetAssignment({ teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW);
  assert.deepEqual(result, { ok: false, error: "insufficient_available_balance", locked: 101, available: cost - 1 });
  assert.equal(supabase.state.assignments.length, 0);
  assert.equal(supabase.state.finance_transactions.length, 0);
  assert.equal(supabase.state.team.balance, cost + 100);
});

test("#6237 startTargetAssignment: præcis nok disponibelt (proxy-loft tæller) går igennem", async () => {
  const cost = SCOUT_JOB_CONFIG.target.costPerLevel;
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: cost + 100 },
    proxies: [{ auction_id: "a2", max_amount: 100, auction: { status: "active" } }],
  });
  const result = await startTargetAssignment({ teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW);
  assert.equal(result.ok, true);
});

test("#6237 startTargetAssignment: proxy på afsluttet auktion låser ikke penge", async () => {
  const cost = SCOUT_JOB_CONFIG.target.costPerLevel;
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: cost },
    proxies: [{ auction_id: "a3", max_amount: 5_000, auction: { status: "completed" } }],
  });
  const result = await startTargetAssignment({ teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW);
  assert.equal(result.ok, true);
});

test("#6237 startTargetAssignment: rå saldo for lav giver stadig insufficient_funds", async () => {
  const cost = SCOUT_JOB_CONFIG.target.costPerLevel;
  const supabase = createScoutSupabase({ team: { id: "team-1", balance: cost - 1 } });
  const result = await startTargetAssignment({ teamId: "team-1", riderId: "rider-1", seasonId: "season-1" }, supabase, NOW);
  assert.deepEqual(result, { ok: false, error: "insufficient_funds" });
});

test("#6237 startMission: mission kan ikke betales med penge låst i bud", async () => {
  const cost = SCOUT_JOB_CONFIG.mission.cost;
  const supabase = createScoutSupabase({
    team: { id: "team-1", balance: cost + 50 },
    leadingAuctions: [{ id: "a1", current_price: 51 }],
  });
  const result = await startMission(
    { teamId: "team-1", criteria: { scope: "division", value: "div-1" }, seasonId: "season-1" }, supabase, NOW
  );
  assert.deepEqual(result, { ok: false, error: "insufficient_available_balance", locked: 51, available: cost - 1 });
  assert.equal(supabase.state.assignments.length, 0);
  assert.equal(supabase.state.finance_transactions.length, 0);
});

// ─── #3854: kapacitet pr. spejder (kontakten scout_per_staff_3854) ───────────

function twoScoutDb(extra = {}) {
  return createScoutSupabase({
    team: { id: "team-1", balance: 1_000_000 },
    staff: [
      { id: "s-weak", team_id: "team-1", role: "scouting", status: "active", name: "Weak", tier: 2, created_at: "2026-06-01T00:00:00Z" },
      { id: "s-top", team_id: "team-1", role: "scouting", status: "active", name: "Top", tier: 5, created_at: "2026-06-02T00:00:00Z" },
    ],
    abilities: [
      { staff_id: "s-weak", overall: 50, role_skills: { evaluation: 50, reach: 50 } },
      { staff_id: "s-top", overall: 85, role_skills: { evaluation: 85, reach: 85 } },
    ],
    ...extra,
  });
}

test("#3854 ON: opgaver går til den stærkeste med ledig plads, holdloft = summen (2+1)", async () => {
  const db = twoScoutDb({ scoutPerStaff: "on" });
  const start = (riderId) => startTargetAssignment({ teamId: "team-1", riderId, seasonId: "season-1" }, db, NOW);
  assert.equal((await start("r1")).ok, true);
  assert.equal((await start("r2")).ok, true);
  assert.equal((await start("r3")).ok, true);
  assert.deepEqual(db.state.assignments.map((a) => a.staff_id), ["s-top", "s-top", "s-weak"]);
  assert.deepEqual(await start("r4"), { ok: false, error: "capacity" });
  assert.equal(db.state.guardedCalls[2].p_team_capacity, 3);
  assert.equal(db.state.guardedCalls[2].p_staff_capacity, 1);
});

test("#3854 OFF: uændret, ét fælles loft fra den stærkeste (2)", async () => {
  const db = twoScoutDb();
  const start = (riderId) => startTargetAssignment({ teamId: "team-1", riderId, seasonId: "season-1" }, db, NOW);
  assert.equal((await start("r1")).ok, true);
  assert.equal((await start("r2")).ok, true);
  assert.deepEqual(await start("r3"), { ok: false, error: "capacity" });
  assert.deepEqual(db.state.assignments.map((a) => a.staff_id), ["s-top", "s-top"]);
  assert.equal(db.state.guardedCalls[0].p_staff_capacity, null);
  assert.equal(db.state.guardedCalls[0].p_team_capacity, 2);
});

test("#3854: den låste guard afviser (kapløb) → capacity, ingen debitering", async () => {
  const db = twoScoutDb();
  // Et samtidigt klik nåede ind mellem Node-tjekket og INSERT: guarden ser 2 aktive.
  const original = db.rpc.bind(db);
  db.rpc = (name, params) => {
    if (name === "scout_assignment_insert_guarded_3854") {
      db.state.assignments.push({ id: "race-1", team_id: "team-1", status: "active", staff_id: "s-top" });
      db.state.assignments.push({ id: "race-2", team_id: "team-1", status: "active", staff_id: "s-top" });
    }
    return original(name, params);
  };
  const result = await startMission({ teamId: "team-1", criteria: { scope: "u23" }, seasonId: "season-1" }, db, NOW);
  assert.deepEqual(result, { ok: false, error: "capacity" });
  assert.equal(db.state.finance_transactions.length, 0);
});

test("#3854: mangler DB-funktionen (deploy før migration) → almindelig INSERT som før", async () => {
  const db = twoScoutDb({ guardedRpcMissing: true });
  const result = await startTargetAssignment({ teamId: "team-1", riderId: "r1", seasonId: "season-1" }, db, NOW);
  assert.equal(result.ok, true);
  assert.equal(db.state.assignments.length, 1);
});

test("#3854 ON: getScoutState viser begge spejdere med eget loft og antal i gang", async () => {
  const db = twoScoutDb({
    scoutPerStaff: "on",
    assignments: [
      { id: "a1", team_id: "team-1", status: "active", kind: "target", staff_id: "s-weak" },
      { id: "a2", team_id: "team-1", status: "active", kind: "target", staff_id: null },
    ],
  });
  const state = await getScoutState("team-1", db);
  assert.equal(state.perStaff, true);
  assert.equal(state.capacity, 3);
  assert.deepEqual(state.scouts.map((s) => [s.id, s.capacity, s.activeCount]), [["s-top", 2, 1], ["s-weak", 1, 1]]);
  assert.equal(state.scout.id, "s-top");
});

test("#3854 ON: kapløb om den valgte spejder → næste ledige spejder tager opgaven", async () => {
  const db = twoScoutDb({ scoutPerStaff: "on" });
  db.state.abilities[1].overall = 60; // s-top: kapacitet 1 (under 80)
  const original = db.rpc.bind(db);
  let raced = false;
  db.rpc = (name, params) => {
    if (name === "scout_assignment_insert_guarded_3854" && !raced) {
      raced = true; // et samtidigt klik tog s-top's eneste plads
      db.state.assignments.push({ id: "race-1", team_id: "team-1", status: "active", staff_id: "s-top" });
    }
    return original(name, params);
  };
  const result = await startTargetAssignment({ teamId: "team-1", riderId: "r1", seasonId: "season-1" }, db, NOW);
  assert.equal(result.ok, true);
  assert.equal(db.state.assignments.at(-1).staff_id, "s-weak");
});

// #3854 A2 (Codex P2 på #9127): tabellens skøn og rapporten skal bruge samme
// spejder pr. rytter: den, der lavede det seneste kig. Ellers kunne tabellen vise
// et smallere bånd end rapporten for samme rytter.
function reportScoutFixture(scoutPerStaff) {
  return createScoutSupabase({
    team: { id: "team-1", balance: 100_000 },
    scoutPerStaff,
    staff: [
      { id: "staff-weak", team_id: "team-1", role: "scouting", status: "active", name: "Weak Scout", tier: 2, slot: 1, created_at: "2026-06-01T00:00:00Z" },
      { id: "staff-strong", team_id: "team-1", role: "scouting", status: "active", name: "Strong Scout", tier: 5, slot: 2, created_at: "2026-06-20T09:00:00Z" },
    ],
    abilities: [
      { staff_id: "staff-weak", overall: 45, role_skills: { evaluation: 40, reach: 50 } },
      { staff_id: "staff-strong", overall: 90, role_skills: { evaluation: 88, reach: 92 } },
    ],
    scoutActions: [
      { team_id: "team-1", rider_id: "rider-a", staff_id: "staff-strong", created_at: "2026-07-01T10:00:00Z" },
      { team_id: "team-1", rider_id: "rider-a", staff_id: "staff-weak", created_at: "2026-07-05T10:00:00Z" },
      { team_id: "team-1", rider_id: "rider-b", staff_id: null, created_at: "2026-07-03T10:00:00Z" },
      { team_id: "team-2", rider_id: "rider-c", staff_id: "staff-weak", created_at: "2026-07-04T10:00:00Z" },
    ],
  });
}

test("#3854 loadReportScoutsForRiders: tændt → spejderen bag seneste kig, ellers holdets stærkeste", async () => {
  const { scoutFor, fallback } = await loadReportScoutsForRiders("team-1", ["rider-a", "rider-b", "rider-c"], reportScoutFixture("on"));
  assert.equal(fallback.id, "staff-strong");
  assert.equal(scoutFor("rider-a").id, "staff-weak"); // seneste kig var den svage
  assert.equal(scoutFor("rider-b").id, "staff-strong"); // standardspejderen → stærkeste
  assert.equal(scoutFor("rider-c").id, "staff-strong"); // andet holds kig tæller ikke
});

test("#3854 loadReportScoutsForRiders: egne ryttere → altid holdets stærkeste (ejer 4/12, valg A)", async () => {
  const { scoutFor } = await loadReportScoutsForRiders("team-1", ["rider-a", "rider-b"], reportScoutFixture("on"));
  assert.equal(scoutFor("rider-a", { own: true }).id, "staff-strong"); // seneste kig var den svage, men rytteren er vores
  assert.equal(scoutFor("rider-a", { own: false }).id, "staff-weak"); // andres rytter følger kigget
  assert.equal(scoutFor("rider-b", { own: true }).id, "staff-strong");
});

test("#3854 loadReportScoutsForRiders: slukket → holdets stærkeste for alle (uændret)", async () => {
  const { scoutFor } = await loadReportScoutsForRiders("team-1", ["rider-a", "rider-b"], reportScoutFixture("off"));
  assert.equal(scoutFor("rider-a").id, "staff-strong");
  assert.equal(scoutFor("rider-b").id, "staff-strong");
});

test("#8878 (kontrol 18/12): kontakten slukket → capacity før max_level, dubletkald er et afslag, egne ryttere afvises stadig", async () => {
  // Ejer 18/12: "man skal aldrig kunne spejde egne ryttere", også med kontakten slukket.
  const own = fullyScouted({ riderTeam: "team-1", scoutActions: [], estimateStage: "off" });
  assert.deepEqual(await startTargetAssignment(START, own, NOW), { ok: false, error: "own_rider" });
  assert.equal(own.state.finance_transactions.length, 0);
  // Fuldt scoutet og spejderen optaget: main svarer capacity, ikke max_level.
  const busy = [1, 2].map((n) => ({ id: `m${n}`, team_id: "team-1", status: "active", kind: "mission", staff_id: "staff-1" }));
  assert.equal((await startTargetAssignment(START, fullyScouted({ estimateStage: "off", scoutPerStaff: "on", assignments: busy }), NOW)).error, "capacity");
  // Fuldt scoutet med ledig spejder: max_level, også når ordet er faldet.
  const faded = fullyScouted({ estimateStage: "off" });
  assert.deepEqual(await startTargetAssignment(START, faded, NOW), { ok: false, error: "max_level" });
  assert.equal(faded.state.finance_transactions.length, 0);
  // Dubletkald: det første starter og betaler, de andre får afslag, ingen succes.
  const twice = fullyScouted({ estimateStage: "off", scoutActions: [] });
  const results = await Promise.all([1, 2, 3].map(() => startTargetAssignment(START, twice, NOW)));
  const late = await startTargetAssignment(START, twice, NOW);
  assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
  assert.ok([...results.filter((r) => !r.ok), late].every((r) => r.ok === false && r.alreadyActive === undefined), JSON.stringify(late));
  assert.equal(twice.state.assignments.length, 1);
  assert.equal(twice.state.finance_transactions.length, 1);
});
