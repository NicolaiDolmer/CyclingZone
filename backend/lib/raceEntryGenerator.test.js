import test from "node:test";
import assert from "node:assert/strict";
import { assignTeamAcrossRaces, runRaceEntryGenerator, unitsFeedingDroppedUnits } from "./raceEntryGenerator.js";
import { raceTerrainBucket } from "./raceTerrain.js";
import { raceBindingWindow, windowsOverlap } from "./raceBinding.js";
import { runRaceEntryGeneratorSweep } from "./raceEntryGeneratorSweep.js";

const ab = (v) => ({
  climbing: v, time_trial: v, sprint: v, punch: v, endurance: v,
  cobblestone: v, acceleration: v, recovery: v, tactics: v, positioning: v,
});
const flat = { profile_type: "flat", demand_vector: { sprint: 0.8, endurance: 0.2, randomness: 0.5 } };
// 10 ryttere
const riders = Array.from({ length: 10 }, (_, i) => ({ rider_id: `r${i}`, abilities: ab(80 - i * 3), fatigue: 0 }));

test("assignTeamAcrossRaces: to ikke-overlappende løb kan dele samme ryttere", () => {
  const races = [
    { race_id: "A", window: { start: 100, end: 200 }, stages: [flat], sizeRule: { min: 6, max: 6 } },
    { race_id: "B", window: { start: 300, end: 400 }, stages: [flat], sizeRule: { min: 6, max: 6 } },
  ];
  const out = assignTeamAcrossRaces({ riders, races });
  assert.equal(out.A.length, 6);
  assert.equal(out.B.length, 6);
  // Ikke-overlappende → samme stærke ryttere kan gå igen
  assert.ok(out.A.some((e) => out.B.find((b) => b.rider_id === e.rider_id)), "delt rytter tilladt");
});

test("assignTeamAcrossRaces: overlappende løb deler ALDRIG en rytter", () => {
  const races = [
    { race_id: "A", window: { start: 100, end: 250 }, stages: [flat], sizeRule: { min: 6, max: 6 } },
    { race_id: "B", window: { start: 200, end: 400 }, stages: [flat], sizeRule: { min: 6, max: 6 } }, // overlapper A
  ];
  const out = assignTeamAcrossRaces({ riders, races });
  const aIds = new Set(out.A.map((e) => e.rider_id));
  for (const e of out.B) assert.ok(!aIds.has(e.rider_id), `${e.rider_id} dobbeltbooket`);
});

test("assignTeamAcrossRaces: for få ledige ryttere → mindre felt (ingen crash)", () => {
  const fewRiders = riders.slice(0, 8); // kun 8
  const races = [
    { race_id: "A", window: { start: 100, end: 250 }, stages: [flat], sizeRule: { min: 6, max: 6 } },
    { race_id: "B", window: { start: 200, end: 400 }, stages: [flat], sizeRule: { min: 6, max: 6 } },
  ];
  const out = assignTeamAcrossRaces({ riders: fewRiders, races });
  assert.equal(out.A.length, 6);          // A får sine 6 først (tidligst vindue)
  // #7339: de 2 tilbageværende kan ikke få B over gulvet, så B står tomt i stedet for at
  // binde 2 ryttere i et løb der alligevel ikke starter.
  assert.equal(out.B.length, 0);
});

test("assignTeamAcrossRaces: hvert pick har en kaptajn-rolle", () => {
  const races = [{ race_id: "A", window: { start: 100, end: 200 }, stages: [flat], sizeRule: { min: 6, max: 6 } }];
  const out = assignTeamAcrossRaces({ riders, races });
  assert.equal(out.A.filter((e) => e.race_role === "captain").length, 1);
});

// ── runRaceEntryGenerator (DB-orkestrator) ────────────────────────────────────
// Minimal thenable per-tabel query-builder over et `state`-objekt. Udvidet med
// .delete()/.update()/.upsert(). __calls logger alle writes så testen kan assertere
// diff-skrivning vs. dry-run. race_entries-writes HÅNDHÆVER PK (race_id, rider_id)
// OG uq_race_entries_captain/_sprint_captain/_hunter (maks én pr. (race, hold), på
// tværs af manuel/auto) som Postgres — regressioner til rå insert med dublet ELLER
// dobbelt special-rolle (CYCLINGZONE-2D) fejler testen (#2375).
// opts.failUpsert(ctx) → injicér upsert-fejl (never-emptier-/isolations-tests).
// opts.enforceDayInvariant → simulér #3420's DB-backstop (no_rider_double_booking,
// EXCLUDE USING gist rider_id/binding_span) OVEN PÅ PK/uq'en ovenfor: afviser (23P01)
// ethvert insert/upsert der ville give SAMME rider_id to race_entries-rækker i
// FORSKELLIGE løb med overlappende binding-vindue (raceBindingWindow, samme afledning
// som appen bruger). Slået FRA som default så eksisterende tests (der ikke øver
// binding-scenarier) er upåvirkede; #3906-testene nedenfor slår den til for at bevise
// at retry-stien reelt aldrig FORSØGER en dobbeltbooking, ikke kun at den ikke crasher.
// opts.batchRpc → simulér #3934's apply_race_entry_unit_batch-RPC (én transaktion pr.
// hold, no_rider_double_booking DEFERRED: day-invarianten checkes først når HELE
// batchen er applied — uq_race_entries_* er som i Postgres altid immediate). Slået
// FRA som default: rpc() svarer da "function does not exist" (som en prod-DB FØR
// migrationen er applied), så alle eksisterende tests kører den per-enheds
// fallback-vej de altid har testet.
const MOCK_SPECIAL_ROLES = ["captain", "sprint_captain", "hunter"];
function makeSupabase(state, { failUpsert = null, enforceDayInvariant = false, batchRpc = false } = {}) {
  const calls = [];
  const rejectedRpcs = [];
  const batchSeenTeams = new Set(); // #9504 (kontrol 5): se rpc() nedenfor
  const entryKey = (r) => `${r.race_id}|${r.rider_id}`;
  // uq_race_entries_*: returnér den krænkede rolle hvis `rows` (samlet tabel-billede)
  // indeholder >1 special-rolle-række pr. (race_id, team_id, race_role).
  const violatedRoleUq = (rows) => {
    const counts = new Map();
    for (const r of rows) {
      if (!MOCK_SPECIAL_ROLES.includes(r.race_role)) continue;
      const k = `${r.race_id}|${r.team_id}|${r.race_role}`;
      counts.set(k, (counts.get(k) || 0) + 1);
      if (counts.get(k) > 1) return r.race_role;
    }
    return null;
  };
  const roleUqError = (role) => ({
    error: { message: `duplicate key value violates unique constraint "uq_race_entries_${role}"` },
  });
  const windowCache = new Map();
  const windowForRace = (raceId) => {
    if (!windowCache.has(raceId)) {
      windowCache.set(raceId, raceBindingWindow((state.race_stage_schedule || []).filter((r) => r.race_id === raceId)));
    }
    return windowCache.get(raceId);
  };
  // #3906: rider_id genbrugt på tværs af to forskellige løb med overlappende vindue.
  const violatesDayInvariant = (existingRows, candidateRows) => {
    windowCache.clear();
    // Immutable participation survives completion, transfers and entry deletion.
    for (const row of [...existingRows, ...candidateRows]) {
      const race = state.races.find((r) => r.id === row.race_id);
      const window = windowForRace(row.race_id);
      if ((state.race_day_participation || []).some((p) =>
        p.rider_id === row.rider_id && p.race_id !== row.race_id &&
        p.season_id === race?.season_id && window &&
        p.game_day >= window.start && p.game_day <= window.end
      )) return true;
    }
    const byRider = new Map();
    for (const r of [...existingRows, ...candidateRows]) {
      if (!byRider.has(r.rider_id)) byRider.set(r.rider_id, new Set());
      byRider.get(r.rider_id).add(r.race_id);
    }
    for (const raceIds of byRider.values()) {
      const ids = [...raceIds];
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const wa = windowForRace(ids[i]);
          const wb = windowForRace(ids[j]);
          if (wa && wb && windowsOverlap(wa, wb)) return true;
        }
      }
    }
    return false;
  };
  const dayInvariantError = () => ({
    error: { code: "23P01", message: 'conflicting key value violates exclusion constraint "no_rider_double_booking"' },
  });
  function builder(table) {
    const q = { table, filters: [], op: "select", values: null };
    const api = {
      select() { return api; },
      eq(col, val) { q.filters.push(["eq", col, val]); return api; },
      neq(col, val) { q.filters.push(["neq", col, val]); return api; },
      in(col, vals) { q.filters.push(["in", col, vals]); return api; },
      or() { return api; },
      is(col, val) { q.filters.push(["is", col, val]); return api; },
      gte(col, val) { q.filters.push(["gte", col, val]); return api; },
      gt(col, val) { q.filters.push(["gt", col, val]); return api; },
      lte(col, val) { q.filters.push(["lte", col, val]); return api; },
      not(col, op, val) { q.filters.push(["not", col, val]); return api; },
      range() { return api; }, // mock ignorer paginering (test-data < 1000 rækker)
      order() { return api; },
      limit() { return api; },
      maybeSingle() { return api.then(r => ({...r,data:r.data?.[0] ?? null})); },
      // #4759: notifyTeamOwner (notificationService.js) slår hold-ejerens user_id
      // op via .single() — mocken manglede den (kun .maybeSingle() fandtes).
      single() { return api.then(r => ({...r,data:r.data?.[0] ?? null})); },
      delete() { q.op = "delete"; return api; },
      update(values) { q.op = "update"; q.values = values; return api; },
      insert(rowsArg) {
        // #4759: notifyUser (notificationService.js) insertér ÉT objekt, ikke et
        // array — normalisér, samme mønster som Postgrest selv accepterer begge.
        const rows = Array.isArray(rowsArg) ? rowsArg : [rowsArg];
        // PK-håndhævelse som Postgres: dublet (race_id, rider_id) → duplicate key-fejl.
        if (table === "race_entries") {
          const seen = new Set((state[table] || []).map(entryKey));
          for (const r of rows) {
            if (seen.has(entryKey(r))) {
              return Promise.resolve({ error: { message: 'duplicate key value violates unique constraint "race_entries_pkey"' } });
            }
            seen.add(entryKey(r));
          }
          const violated = violatedRoleUq([...(state[table] || []), ...rows]);
          if (violated) return Promise.resolve(roleUqError(violated));
          if (enforceDayInvariant && violatesDayInvariant(state[table] || [], rows)) return Promise.resolve(dayInvariantError());
        }
        calls.push({ table, insert: rows });
        state[table] = [...(state[table] || []), ...rows];
        return Promise.resolve({ error: null });
      },
      upsert(rows, opts = {}) {
        // #2436: failUpsert kan returnere `true` (generisk injiceret fejl, som hidtil)
        // ELLER en streng (custom fejlbesked, fx en uq_race_entries_*-krænkelse-simulering).
        const failResult = failUpsert && failUpsert({ table, rows });
        if (failResult) {
          const message = typeof failResult === "string" ? failResult : "injected upsert failure";
          return Promise.resolve({ error: { message } });
        }
        calls.push({ table, insert: rows, upsert: true, opts });
        if (table === "race_entries" && opts.ignoreDuplicates) {
          // ON CONFLICT DO NOTHING-semantik: eksisterende (race,rytter) — uanset team —
          // og intra-batch-dubletter springes stille over. NB: ON CONFLICT dækker KUN
          // PK'en (onConflict-target) — uq_race_entries_*-brud fejler stadig hele
          // statementet, præcis som i Postgres (CYCLINGZONE-2D-mekanismen).
          const seen = new Set((state[table] || []).map(entryKey));
          const accepted = [];
          for (const r of rows) {
            if (seen.has(entryKey(r))) continue;
            seen.add(entryKey(r));
            accepted.push(r);
          }
          const violated = violatedRoleUq([...(state[table] || []), ...accepted]);
          if (violated) return Promise.resolve(roleUqError(violated));
          if (enforceDayInvariant && violatesDayInvariant(state[table] || [], accepted)) return Promise.resolve(dayInvariantError());
          state[table] = [...(state[table] || []), ...accepted];
          return Promise.resolve({ error: null });
        }
        if (table === "race_entries") {
          const violated = violatedRoleUq([...(state[table] || []), ...rows]);
          if (violated) return Promise.resolve(roleUqError(violated));
          if (enforceDayInvariant && violatesDayInvariant(state[table] || [], rows)) return Promise.resolve(dayInvariantError());
        }
        state[table] = [...(state[table] || []), ...rows];
        return Promise.resolve({ error: null });
      },
      then(resolve) {
        let rows = [...(state[table] || [])];
        // #4619: riders.squad er NOT NULL DEFAULT 'senior'
        // (database/2026-09-15-4619-riders-squad.sql), og udtagelses-filteret
        // spoerger nu paa den. En fixture uden feltet ER en seniorrytter — uden
        // dette default ville hver eneste rytter falde ud (undefined !== 'senior').
        if (table === "riders") rows = rows.map((r) => (r.squad === undefined ? { ...r, squad: "senior" } : r));
        for (const [op, col, val] of q.filters) {
          if (col === "races.season_id") { rows = rows.filter((r) => state.races.some((race) => race.id === r.race_id && race.season_id === val)); continue; }
          if (op === "eq") rows = rows.filter((r) => r[col] === val);
          if (op === "neq") rows = rows.filter((r) => r[col] !== val);
          if (op === "in") rows = rows.filter((r) => val.includes(r[col]));
          if (op === "gte") rows = rows.filter((r) => r[col] != null && r[col] >= val);
          if (op === "gt") rows = rows.filter((r) => r[col] != null && r[col] > val);
          if (op === "lte") rows = rows.filter((r) => r[col] != null && r[col] <= val);
          if (op === "not") rows = rows.filter((r) => (r[col] ?? null) !== val);
          if (op === "is") rows = rows.filter((r) => (r[col] ?? null) === val);
        }
        if (q.op === "delete") {
          calls.push({ table, delete: true, filters: q.filters });
          state[table] = (state[table] || []).filter((r) => !rows.includes(r));
          return resolve({ error: null });
        }
        if (q.op === "update") {
          // uq_race_entries_*-håndhævelse: simulér opdateringen på et prospekt-billede
          // FØR den anvendes — brud → fejl uden at røre state (som Postgres).
          if (table === "race_entries") {
            const prospective = (state[table] || []).map((r) =>
              rows.includes(r) ? { ...r, ...q.values } : r
            );
            const violated = violatedRoleUq(prospective);
            if (violated) {
              calls.push({ table, update: q.values, filters: q.filters, rejected: true });
              return resolve(roleUqError(violated));
            }
          }
          calls.push({ table, update: q.values, filters: q.filters });
          for (const r of rows) Object.assign(r, q.values);
          return resolve({ error: null });
        }
        return resolve({ data: rows, error: null });
      },
    };
    return api;
  }
  // #3934: apply_race_entry_unit_batch-simulering. Transaktions-semantik: alle
  // skrivninger sker på en KOPI af race_entries og committes kun samlet (fejl →
  // urørt state = rollback). uq_race_entries_* håndhæves pr. enhed (immediate,
  // som Postgres' unique-indexes), day-invarianten (#3420) først EFTER hele
  // batchen (DEFERRED) — det er præcis dét der gør cross-enheds-swaps lovlige.
  function rpc(name, params = {}) {
    // #4163: batchRpc: "not_deferrable" = prod-tilstanden 24/8 — RPC'en FINDES, men
    // dens `set constraints ... deferred` afvises fordi #4155-reparationen genskabte
    // no_rider_double_booking uden `deferrable`. Postgres svarer 42809.
    if (name === "apply_race_entry_unit_batch" && batchRpc === "not_deferrable") {
      return Promise.resolve({
        data: null,
        error: { code: "42809", message: 'constraint "no_rider_double_booking" is not deferrable' },
      });
    }
    if (name !== "apply_race_entry_unit_batch" || batchRpc === "missing") {
      return Promise.resolve({ data: null, error: { message: `function ${name} does not exist` } });
    }
    // #9504: default (batchRpc falsk): batchen afvises af en generisk grund, saa testene koerer
    // per-enheds-vejen som hidtil. Per-enheds-vejens indsaetning (EEN enhed, kun inserts) gaar
    // gennem RPC'en under holdlaasen; mocken tjekker frysning og ryddet-maerket som RPC'en og
    // skriver via mockens upsert (failUpsert, day-invarianten og __calls virker som foer).
    // #9504 (kontrol 5): #5693's flytninger skrives i fallbacken som EEN batch pr. gruppe. Mocken afviser
    // derfor kun holdets FOERSTE batch; senere batches (flytningsgrupper) koerer den fulde simulering
    // nedenfor, med failUpsert paa deres inserts og ryddet-tjekket.
    // #9504 (kontrol 6): generatorens versionstjek (tom batch). Den nye RPC svarer med begge noegler.
    if (!(params.p_units || []).length) {
      return Promise.resolve({ data: { inserted: 0, removed: 0, role_updated: 0, skipped_cleared: [], skipped_moves: [] }, error: null });
    }
    const firstForTeam = !batchSeenTeams.has(params.p_team_id);
    batchSeenTeams.add(params.p_team_id);
    if (!batchRpc) {
      const units = params.p_units || [];
      const u = units[0] || {};
      const insertOnly = units.length === 1 && !(u.vacate || []).length && !(u.deletes || []).length && !(u.promotions || []).length;
      if (!insertOnly && firstForTeam) return Promise.resolve({ data: null, error: { message: "batch rejected (mock default: per-unit path)" } });
      if (!insertOnly) return simulateBatch(params, { honorFailUpsert: true });
      const race = (state.races || []).find((r) => r.id === u.race_id);
      if (race && ((race.stages_completed ?? 0) > 0 || (race.status ?? "scheduled") !== "scheduled")) {
        return Promise.resolve({ data: null, error: { message: "sweep_race_lineup_frozen" } });
      }
      const teamId = params.p_team_id;
      const cleared = (state.race_entry_clears || []).some((c) => c.race_id === u.race_id && c.team_id === teamId)
        && !(state.race_entries || []).some((e) => e.race_id === u.race_id && e.team_id === teamId && e.is_auto_filled === false);
      if (cleared) {
        return Promise.resolve({ data: { inserted: 0, removed: 0, role_updated: 0, skipped_cleared: [u.race_id], skipped_moves: [] }, error: null });
      }
      const rows = (u.inserts || []).map((i) => ({
        race_id: u.race_id, rider_id: i.rider_id, team_id: teamId, race_role: i.race_role, is_auto_filled: true,
        ...(i.auto_filled_source !== undefined ? { auto_filled_source: i.auto_filled_source } : {}),
      }));
      return builder("race_entries").upsert(rows, { onConflict: "race_id,rider_id", ignoreDuplicates: true })
        .then((res) => (res?.error
          ? { data: null, error: res.error }
          : { data: { inserted: rows.length, removed: 0, role_updated: 0, skipped_cleared: [], skipped_moves: [] }, error: null }));
    }
    return simulateBatch(params, { honorFailUpsert: false });
  }
  function simulateBatch(params, { honorFailUpsert }) {
    const name = "apply_race_entry_unit_batch";
    const { p_team_id, p_units } = params;
    // #9504: ryddet-tjekket og afvisningen af flytninger til et oversprunget loeb (som RPC'en).
    const isCleared = (raceId) => (state.race_entry_clears || []).some((c) => c.race_id === raceId && c.team_id === p_team_id)
      && !(state.race_entries || []).some((e) => e.race_id === raceId && e.team_id === p_team_id && e.is_auto_filled === false);
    const skippedCleared = (p_units || []).filter((u) => isCleared(u.race_id)).map((u) => u.race_id);
    const skippedMoves = [...unitsFeedingDroppedUnits(
      (p_units || []).map((u) => ({ race_id: u.race_id, toInsert: (u.inserts || []).map((i) => i.rider_id), toDelete: u.deletes || [] })),
      skippedCleared,
    )];
    const skip = new Set([...skippedCleared, ...skippedMoves]);
    // Afviste batches logges for sig (ikke i __calls, som kun er lykkede writes), så en
    // test kan se at sweepet FORSØGTE noget, selv om et senere forsøg reddede forløbet.
    const reject = (res) => { rejectedRpcs.push({ rpc: name, args: params, error: res.error }); return Promise.resolve(res); };
    const work = (state.race_entries || []).map((r) => ({ ...r }));
    let inserted = 0;
    let removed = 0;
    let roleUpdated = 0;
    for (const unit of p_units || []) {
      const raceId = unit.race_id;
      const race = (state.races || []).find((r) => r.id === raceId);
      if (race && ((race.stages_completed ?? 0) > 0 || (race.status ?? "scheduled") !== "scheduled")) {
        return reject({ data: null, error: { message: "sweep_race_lineup_frozen" } });
      }
      if (skip.has(raceId)) continue;
      if (honorFailUpsert && failUpsert && (unit.inserts || []).length) {
        const rows = unit.inserts.map((i) => ({ race_id: raceId, rider_id: i.rider_id, team_id: p_team_id, race_role: i.race_role, is_auto_filled: true }));
        const failResult = failUpsert({ table: "race_entries", rows });
        if (failResult) {
          const error = typeof failResult === "object" ? failResult.error ?? failResult : { message: typeof failResult === "string" ? failResult : "injected upsert failure" };
          return reject({ data: null, error });
        }
      }
      const mineAuto = (r) => r.race_id === raceId && r.team_id === p_team_id && r.is_auto_filled === true;
      for (const rid of unit.vacate || []) {
        const row = work.find((r) => mineAuto(r) && r.rider_id === rid);
        if (row) row.race_role = "helper";
      }
      const delSet = new Set(unit.deletes || []);
      if (delSet.size) {
        for (let i = work.length - 1; i >= 0; i--) {
          if (mineAuto(work[i]) && delSet.has(work[i].rider_id)) { work.splice(i, 1); removed += 1; }
        }
      }
      const seen = new Set(work.map(entryKey));
      for (const ins of unit.inserts || []) {
        const row = { race_id: raceId, rider_id: ins.rider_id, team_id: p_team_id, race_role: ins.race_role, is_auto_filled: true };
        if (seen.has(entryKey(row))) continue; // ON CONFLICT (PK) DO NOTHING
        seen.add(entryKey(row));
        work.push(row);
        inserted += 1;
      }
      for (const p of unit.promotions || []) {
        const row = work.find((r) => mineAuto(r) && r.rider_id === p.rider_id);
        if (row) { row.race_role = p.race_role; roleUpdated += 1; }
      }
      const violated = violatedRoleUq(work);
      if (violated) return reject(roleUqError(violated));
    }
    if (enforceDayInvariant && violatesDayInvariant(work, [])) {
      return reject({ data: null, error: { message: "sweep_rider_bound" } });
    }
    calls.push({ rpc: name, args: params });
    state.race_entries = work;
    return Promise.resolve({ data: { inserted, removed, role_updated: roleUpdated, skipped_cleared: skippedCleared, skipped_moves: skippedMoves }, error: null });
  }
  return { from: (t) => builder(t), rpc, __calls: calls, __rejectedRpcs: rejectedRpcs };
}

const flatProfile = (n) => ({ stage_number: n, profile_type: "flat", finale_type: null, demand_vector: { sprint: 0.8, endurance: 0.2, randomness: 0.5 } });

function transferredRiderScenario({ spent = false, targetDay = 29 } = {}) {
  const state = emptyState();
  state.races = [
    { id: "OLD", season_id: "season1", race_class: "Class2", league_division_id: 1,
      status: spent ? "completed" : "scheduled", stages_completed: 1 },
    { id: "NEW", season_id: "season1", race_class: "Class2", league_division_id: 2 },
  ];
  state.race_stage_schedule = [
    { race_id: "OLD", stage_number: 1, game_day: 27, scheduled_at: "2026-10-01T08:00:00Z" },
    { race_id: "OLD", stage_number: 2, game_day: 31, scheduled_at: "2026-10-02T16:00:00Z" },
    { race_id: "NEW", stage_number: 1, game_day: targetDay, scheduled_at: "2026-10-02T08:00:00Z" },
  ];
  state.race_stage_profiles = [{ race_id: "NEW", ...flatProfile(1) }];
  state.teams = [{ id: "buyer", user_id: null, is_test_account: false, is_frozen: false, league_division_id: 2 }];
  seedTeamRiders(state, "buyer", 7); // #7339 B: 6 ledige, så løbet når gulvet
  const riderId = "buyer-r0";
  if (spent) {
    state.race_day_participation = [{ season_id: "season1", race_id: "OLD", rider_id: riderId, game_day: 29 }];
  } else {
    state.race_entries = [{ race_id: "OLD", team_id: "seller", rider_id: riderId, race_role: "captain", is_auto_filled: true, binding_span: "[27,32)" }];
  }
  return state;
}

for (const batchRpc of [false, true]) {
  for (const spent of [false, true]) {
    test(`#5860: ${spent ? "spent participation" : "frozen stage-race span"} binds a transferred rider across pools (batch=${batchRpc})`, async () => {
      const state = transferredRiderScenario({ spent });
      const supabase = makeSupabase(state, { enforceDayInvariant: true, batchRpc });
      const result = await runRaceEntryGenerator({ supabase, seasonId: "season1", dryRun: false, now: new Date("2026-10-02T06:00:00Z") });
      assert.equal(result.failed_units, 0, result.errors.join("; "));
      const entries = state.race_entries.filter((e) => e.race_id === "NEW");
      assert.equal(entries.length, 6, "only the six free riders can be selected");
      assert.ok(entries.every((e) => e.rider_id !== "buyer-r0"), "the rider remains bound by identity, independent of owner");
    });
  }
}

test("#5860: a spent day in another season leaves this season free", async () => {
  const state = transferredRiderScenario({ spent: true });
  state.race_day_participation[0].season_id = "season0";
  const result = await runRaceEntryGenerator({ supabase: makeSupabase(state, { enforceDayInvariant: true }), seasonId: "season1", dryRun: false, now: new Date("2026-10-02T06:00:00Z") });
  assert.equal(result.failed_units, 0);
  assert.equal(state.race_entries.filter((e) => e.race_id === "NEW").length, 6);
});

test("#5860: the next race day is free after completed participation", async () => {
  const state = transferredRiderScenario({ spent: true, targetDay: 30 });
  const result = await runRaceEntryGenerator({ supabase: makeSupabase(state, { enforceDayInvariant: true }), seasonId: "season1", dryRun: false, now: new Date("2026-10-02T06:00:00Z") });
  assert.equal(result.failed_units, 0);
  assert.equal(state.race_entries.filter((e) => e.race_id === "NEW").length, 6);
});

test("#5860: special-role retry does not resurrect a pre-deleted sibling binding", async () => {
  const { state, seasonId } = seedSwapScenario();
  for (const row of state.race_stage_schedule) row.game_day = 29;
  const now = Date.parse("2026-07-01T06:00:00Z");
  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false, now });
  const desiredA = state.race_entries.filter((row) => row.race_id === "A");
  const desiredB = state.race_entries.filter((row) => row.race_id === "B");
  state.race_entries = [
    ...desiredA.map((row) => ({ ...row, race_id: "B", binding_span: "[29,30)" })),
    ...desiredB.map((row) => ({ ...row, race_id: "A", binding_span: "[29,30)" })),
  ];
  let rejected = false;
  const supabase = makeSupabase(state, { enforceDayInvariant: true, failUpsert: ({ rows }) => {
    if (!rejected && rows.some((row) => row.race_id === "A")) {
      rejected = true;
      return 'duplicate key value violates unique constraint "uq_race_entries_captain"';
    }
    return false;
  } });
  const crossedRows = state.race_entries.map((row) => `${row.race_id}|${row.rider_id}|${row.race_role}`).sort();
  const result = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now });
  // #9504 (kontrol 5): flytningen skrives som EEN transaktion. Afvises den, er intet skrevet:
  // ingen rytter er forudslettet, saa ingen kan genopstaa eller forsvinde.
  assert.equal(result.failed_units, 2, result.errors.join("; "));
  assert.deepEqual(state.race_entries.map((row) => `${row.race_id}|${row.rider_id}|${row.race_role}`).sort(), crossedRows);
  // Naeste tick (kollisionen var forbigaaende) gennemfoerer flytningen.
  const again = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now });
  assert.equal(again.failed_units, 0, again.errors.join("; "));
  // #9504 (kontrol 6): ikke kun antal: samme ryttere med samme roller pr. loeb som den oenskede trup.
  const lineup = (rows, race) => rows.filter((row) => row.race_id === race).map((row) => `${row.rider_id}|${row.race_role}`).sort();
  assert.deepEqual(lineup(state.race_entries, "A"), lineup(desiredA, "A"));
  assert.deepEqual(lineup(state.race_entries, "B"), lineup(desiredB, "B"));
});

// Byg en rytter-population for ét hold: id-prefix → 8 ryttere + abilities + (frisk) condition.
function seedTeamRiders(state, teamId, count = 8) {
  for (let i = 0; i < count; i++) {
    const id = `${teamId}-r${i}`;
    state.riders.push({ id, team_id: teamId, is_retired: false, is_academy: false });
    state.rider_derived_abilities.push({ rider_id: id, ...ab(80 - i * 3) });
    state.rider_condition.push({ rider_id: id, fatigue: 0 });
  }
}

function emptyState() {
  return {
    races: [], race_stage_schedule: [], race_stage_profiles: [],
    teams: [], riders: [], rider_derived_abilities: [], rider_condition: [],
    race_entries: [], race_withdrawals: [], race_entry_clears: [],
    team_race_strategy: [], team_rider_role_rules: [],
  };
}

test("runRaceEntryGenerator: idempotent — manuelle entries bevares, auto-filled regenereres", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
  ];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "A", stage_number: 2, scheduled_at: "2026-07-02T10:00:00Z" },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "B", stage_number: 2, scheduled_at: "2026-07-02T10:00:00Z" },
  ];
  state.race_stage_profiles = [
    { race_id: "A", ...flatProfile(1) }, { race_id: "A", ...flatProfile(2) },
    { race_id: "B", ...flatProfile(1) }, { race_id: "B", ...flatProfile(2) },
  ];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 12); // #7339: 2 manuelle + 4 top-up i A, 6 i B (begge over gulvet)
  const manualA = [
    { race_id: "A", rider_id: "t1-r0", team_id: "t1", race_role: "captain", is_auto_filled: false },
    { race_id: "A", rider_id: "t1-r1", team_id: "t1", race_role: "helper", is_auto_filled: false },
  ];
  state.race_entries = [...manualA];

  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  // Manuelle entries på A er uændret.
  for (const m of manualA) {
    assert.ok(state.race_entries.find((e) => e.race_id === "A" && e.rider_id === m.rider_id && e.is_auto_filled === false),
      `manuel entry ${m.rider_id} på A bevaret`);
  }
  // Ejer 28/6: delvis manuel trup på A (2/6) → TOP-FYLDT til fuld (4 auto-fill), manuelle bevaret.
  const aRiders = new Set(manualA.map((m) => m.rider_id));
  const aAuto = state.race_entries.filter((e) => e.race_id === "A" && e.is_auto_filled === true);
  assert.equal(aAuto.length, 4, "A top-fyldt med 4 auto-entries (2 manuelle + 4 = fuld 6)");
  for (const e of aAuto) assert.ok(!aRiders.has(e.rider_id), `top-up ${e.rider_id} genbruger en manuel rytter`);
  const aAll = new Set(state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id));
  assert.equal(aAll.size, 6, "A er fuld (6) efter top-fyld");
  // CodeRabbit (Major): top-up må IKKE udpege en 2. kaptajn/sprint-kaptajn — den manuelle
  // trup ejer special-rollerne. Auto-fyldte top-up-ryttere skal alle være "helper".
  for (const e of aAuto) assert.equal(e.race_role, "helper", `top-up ${e.rider_id} fik special-rolle ${e.race_role}`);
  const aCaptains = state.race_entries.filter((e) => e.race_id === "A" && e.race_role === "captain");
  assert.equal(aCaptains.length, 1, "præcis én kaptajn på A efter top-fyld");
  assert.equal(aCaptains[0].rider_id, "t1-r0", "den manuelle kaptajn bevares");
  // B har fået auto-filled entries (A+B overlapper → B får de resterende ledige).
  const bAuto = state.race_entries.filter((e) => e.race_id === "B" && e.is_auto_filled === true);
  assert.ok(bAuto.length > 0, "B autofyldt");
  assert.ok(bAuto.every((e) => e.is_auto_filled === true));
  // B's ryttere overlapper IKKE A's ryttere (manuelle ELLER top-up) — binding håndhævet.
  for (const e of bAuto) assert.ok(!aAll.has(e.rider_id), `${e.rider_id} dobbeltbooket A↔B`);
  assert.equal(res.dryRun, false);
  assert.ok(res.generated > 0);

  // Idempotent genkørsel: samme resultat, manuelle stadig intakte, INGEN duplikering.
  const before = state.race_entries.filter((e) => e.race_id === "B" && e.is_auto_filled === true).map((e) => e.rider_id).sort();
  const callsBefore = supabase.__calls.length;
  const res2 = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });
  const after = state.race_entries.filter((e) => e.race_id === "B" && e.is_auto_filled === true).map((e) => e.rider_id).sort();
  assert.deepEqual(after, before, "deterministisk: samme B-ryttere efter genkørsel");
  assert.equal(after.length, before.length, "ingen duplikering — delete-then-insert holder antallet stabilt");
  assert.equal(state.race_entries.filter((e) => e.race_id === "A" && e.is_auto_filled === false).length, manualA.length,
    "manuelle entries uberørt efter genkørsel");
  assert.equal(res2.generated, res.generated, "generated-count stabil");
  // #2375: diff-baseret idempotens — en genkørsel med uændret input skriver INTET
  // (ingen upsert-rækker, ingen delete, ingen update). Det gamle wholesale
  // delete-then-insert-mønster kunne efterlade et løb tømt hvis insert fejlede
  // efter delete (prod 12/7) og er bevidst afskaffet.
  const writesOn2nd = supabase.__calls.slice(callsBefore).filter(
    (c) => c.table === "race_entries" && (c.insert || c.delete || c.update)
  );
  assert.equal(writesOn2nd.length, 0, "2. kørsel er en ren no-op på race_entries (tom diff)");
  assert.equal(res2.inserted, 0, "intet indsat ved uændret genkørsel");
  assert.equal(res2.removed, 0, "intet fjernet ved uændret genkørsel");
  assert.equal(res2.role_updated, 0, "ingen rolle-opdatering ved uændret genkørsel");
  assert.equal(res2.failed_units, 0, "ingen fejlede enheder");
});

test("runRaceEntryGenerator: FULD manuel trup (6/6) top-fyldes IKKE", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  state.race_entries = ["t1-r0", "t1-r1", "t1-r2", "t1-r3", "t1-r4", "t1-r5"].map((rid, i) => (
    { race_id: "A", rider_id: rid, team_id: "t1", race_role: i === 0 ? "captain" : "helper", is_auto_filled: false }
  ));
  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });
  assert.equal(state.race_entries.filter((e) => e.race_id === "A" && e.is_auto_filled === true).length, 0, "fuld manuel → ingen top-up");
  assert.equal(state.race_entries.filter((e) => e.race_id === "A").length, 6, "stadig præcis de 6 manuelle");
});

test("runRaceEntryGenerator: afmeldte hold får ingen entries", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 2 }];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "A", stage_number: 2, scheduled_at: "2026-07-02T10:00:00Z" },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "A", ...flatProfile(2) }];
  state.teams = [
    { id: "t1", is_test_account: false, is_frozen: false, league_division_id: 2 },
    { id: "t2", is_test_account: false, is_frozen: false, league_division_id: 2 },
  ];
  seedTeamRiders(state, "t1", 8);
  seedTeamRiders(state, "t2", 8);
  // t2 har trukket sig fra A.
  state.race_withdrawals = [{ race_id: "A", team_id: "t2" }];

  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(state.race_entries.filter((e) => e.race_id === "A" && e.team_id === "t2").length, 0,
    "afmeldt hold t2 har ingen entries");
  assert.ok(state.race_entries.filter((e) => e.race_id === "A" && e.team_id === "t1").length > 0,
    "t1 deltager stadig");
  assert.ok(res.skipped >= 1, "afmeldingen tæller som skipped (race,team)-par");
});

// #2599: rod-årsagen for "manuelt ryddede trupper kommer tilbage" — et race_entry_clears-
// markering (skrevet af det nye "Ryd dag/alt"-endpoint) må ALDRIG blive fyldt ud igen af
// den periodiske sweep, PRÆCIS som en afmelding. I modsætning til afmelding deltager
// holdet stadig (kun auto-udtagelsen er sat på pause) og markeringen er pr. (race,team),
// ikke global for løbet — t1's clear på A påvirker ikke t2.
test("runRaceEntryGenerator: ryddet (race,team) uden manuel udtagelse regenereres IKKE (#2599)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 3 }];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "A", stage_number: 2, scheduled_at: "2026-07-02T10:00:00Z" },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "A", ...flatProfile(2) }];
  state.teams = [
    { id: "t1", is_test_account: false, is_frozen: false, league_division_id: 3 },
    { id: "t2", is_test_account: false, is_frozen: false, league_division_id: 3 },
  ];
  seedTeamRiders(state, "t1", 8);
  seedTeamRiders(state, "t2", 8);
  // t1 har trykket "Ryd dag" på A og bekræftet — ingen manuelle entries tilbage.
  state.race_entry_clears = [{ race_id: "A", team_id: "t1" }];

  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(state.race_entries.filter((e) => e.race_id === "A" && e.team_id === "t1").length, 0,
    "ryddet hold t1 forbliver tomt — sweepet fylder IKKE ud igen");
  assert.ok(state.race_entries.filter((e) => e.race_id === "A" && e.team_id === "t2").length > 0,
    "t2 (uden clear-markering) auto-udtages normalt");
  assert.ok(res.skipped >= 1, "clear-markeringen tæller som skipped (race,team)-par");
});

test("runRaceEntryGenerator: manuel udtagelse OVERSTYRER en gammel clear-markering (#2599)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 3 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 3 }];
  seedTeamRiders(state, "t1", 8);
  // Stale clear-markering der (defensivt) IKKE er blevet ryddet af raceSelection.js —
  // en manuel entry skal vinde uanset (hasManual tjekkes FØR isCleared i generatoren).
  state.race_entry_clears = [{ race_id: "A", team_id: "t1" }];
  state.race_entries = [
    { race_id: "A", rider_id: "t1-r0", team_id: "t1", race_role: "captain", is_auto_filled: false },
  ];

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.ok(state.race_entries.find((e) => e.race_id === "A" && e.rider_id === "t1-r0" && e.is_auto_filled === false),
    "den manuelle entry er bevaret");
  assert.ok(state.race_entries.some((e) => e.race_id === "A" && e.is_auto_filled === true),
    "truppen top-fyldes normalt trods den stale clear-markering — manuel udtagelse vinder");
});

// #2637 (Discord-bug, opfølgning på #2599): spec 6.5 (#1306) lukkede allerede dette hul
// for raceRunner.fillMissingTeamEntries (race-tids-autofyld) — denne proaktive sweep
// (Race Hub Fase 0b) manglede den samme injured-guard, så en etapeløbs-trup kunne blive
// auto-udtaget MED en skadet rytter, og ingen efterfølgende sweep fjernede ham igen.
test("runRaceEntryGenerator: skadet rytter vælges ALDRIG af auto-udtagelsen (#2637)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 4 }];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "A", stage_number: 2, scheduled_at: "2026-07-02T10:00:00Z" },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "A", ...flatProfile(2) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 4 }];
  seedTeamRiders(state, "t1", 8);
  // t1-r0 er skadet langt ude i fremtiden (robust mod test-kørslens faktiske dato).
  state.rider_condition.find((c) => c.rider_id === "t1-r0").injured_until = "2099-01-01";

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.ok(
    !state.race_entries.some((e) => e.race_id === "A" && e.rider_id === "t1-r0"),
    "skadet rytter t1-r0 må ALDRIG auto-udtages"
  );
  assert.ok(
    state.race_entries.some((e) => e.race_id === "A" && e.team_id === "t1"),
    "de øvrige raske ryttere autofyldes stadig normalt"
  );
});

test("runRaceEntryGenerator: en rytter der bliver skadet EFTER auto-udtagelse fjernes af næste sweep (#2637)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 5 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 5 }];
  seedTeamRiders(state, "t1", 8);

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });
  const pickedIds = state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id);
  assert.ok(pickedIds.length > 0, "løbet blev auto-fyldt ved 1. kørsel");
  const injuredNow = pickedIds[0];

  // Rytteren bliver skadet EFTER 1. kørsel (fx et styrt i et andet løb).
  state.rider_condition.find((c) => c.rider_id === injuredNow).injured_until = "2099-01-01";
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.ok(
    !state.race_entries.some((e) => e.race_id === "A" && e.rider_id === injuredNow),
    "rytteren fjernes af næste sweep-kørsel efter at være blevet skadet"
  );
});

test("runRaceEntryGenerator: to løb samme CET-dag deler ALDRIG en rytter (#1823 regression)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  // Endagsløb H kl. 22:00 CEST + etapeløb L (etape 1 kl. 23:00 CEST samme aften, etape 2 dagen efter).
  // Med det gamle instant-vindue overlappede de IKKE (H slutter 22:00 før L starter 23:00),
  // så generatoren dobbeltbookede de stærkeste ryttere i begge — præcis prod-bug'en.
  state.races = [
    { id: "H", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
    { id: "L", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
  ];
  state.race_stage_schedule = [
    { race_id: "H", stage_number: 1, scheduled_at: "2026-06-23T20:00:00Z" }, // 22:00 CEST 23/6
    { race_id: "L", stage_number: 1, scheduled_at: "2026-06-23T21:00:00Z" }, // 23:00 CEST 23/6
    { race_id: "L", stage_number: 2, scheduled_at: "2026-06-24T13:00:00Z" }, // 24/6
  ];
  state.race_stage_profiles = [
    { race_id: "H", ...flatProfile(1) },
    { race_id: "L", ...flatProfile(1) }, { race_id: "L", ...flatProfile(2) },
  ];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 12); // stor nok trup til 6+6 distinkte

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  const hRiders = new Set(state.race_entries.filter((e) => e.race_id === "H").map((e) => e.rider_id));
  const lRiders = state.race_entries.filter((e) => e.race_id === "L").map((e) => e.rider_id);
  assert.ok(hRiders.size > 0 && lRiders.length > 0, "begge løb fik et hold");
  for (const rid of lRiders) assert.ok(!hRiders.has(rid), `${rid} dobbeltbooket H↔L (samme CET-dag)`);
});

test("runRaceEntryGenerator: igangværende løb (stages_completed>0) regenereres IKKE + dets ryttere låses (#1825)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  // L = igangværende etapeløb (3 etaper kørt), B = ikke-startet, samme dag → overlap.
  state.races = [
    { id: "L", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 3 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 0 },
  ];
  state.race_stage_schedule = [
    { race_id: "L", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-07-01T14:00:00Z" }, // samme dag → binder
  ];
  state.race_stage_profiles = [{ race_id: "L", ...flatProfile(1) }, { race_id: "B", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  // L har allerede en (auto-filled) igangværende lineup.
  state.race_entries = [
    { race_id: "L", rider_id: "t1-r0", team_id: "t1", race_role: "captain", is_auto_filled: true },
    { race_id: "L", rider_id: "t1-r1", team_id: "t1", race_role: "helper", is_auto_filled: true },
  ];

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  // L's igangværende lineup er URØRT — præcis de oprindelige ryttere, ikke regenereret.
  const lEntries = state.race_entries.filter((e) => e.race_id === "L");
  assert.deepEqual(lEntries.map((e) => e.rider_id).sort(), ["t1-r0", "t1-r1"], "L's lineup uændret");
  // B er genereret, men deler ALDRIG en rytter med det frosne L (binding-lås).
  const lRiders = new Set(lEntries.map((e) => e.rider_id));
  const bRiders = state.race_entries.filter((e) => e.race_id === "B" && e.is_auto_filled === true);
  assert.ok(bRiders.length > 0, "B genereret");
  for (const e of bRiders) assert.ok(!lRiders.has(e.rider_id), `${e.rider_id} dobbeltbooket med igangværende L`);
});

// #3113 læk 1 (P0, prod 27/7): et IGANGVÆRENDE løb med en DELVIS manuel trup låste kun de
// MANUELLE ryttere. Skip-grenen var `if (hasManual) ... else if (isStarted) ...` — de to
// tilfælde udelukkede hinanden, så et startet løb hvor manageren havde udtaget bare ÉN
// rytter manuelt tabte låsen på sine auto-fyldte. Præcis Team Brutalistes form: Hauts
// Plateaux var startet, havde 1 manuel (Lie) + 4 auto — og de 4 blev genudtaget til det
// overlappende Tour de Malaisie i næste sweep-kørsel og kørte BEGGE løb på game_day 0-1.
test("runRaceEntryGenerator: igangværende løb med DELVIS manuel trup låser OGSÅ sine auto-ryttere (#3113)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  // L = igangværende (stages_completed>0) med 1 manuel + 2 auto. B = ikke-startet, samme dag.
  state.races = [
    { id: "L", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 2 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 0 },
  ];
  state.race_stage_schedule = [
    { race_id: "L", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-07-01T14:00:00Z" }, // samme CET-dag → overlap
  ];
  state.race_stage_profiles = [{ race_id: "L", ...flatProfile(1) }, { race_id: "B", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 10); // #7339 B: B skal kunne nå gulvet uden L's ryttere
  state.race_entries = [
    // Manageren har selv udtaget r0 (manuel) — det er DENNE række der fik hasManual-grenen
    // til at vinde og efterlade r1/r2 ulåste.
    { race_id: "L", rider_id: "t1-r0", team_id: "t1", race_role: "captain", is_auto_filled: false },
    { race_id: "L", rider_id: "t1-r1", team_id: "t1", race_role: "helper", is_auto_filled: true },
    { race_id: "L", rider_id: "t1-r2", team_id: "t1", race_role: "helper", is_auto_filled: true },
  ];

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  // L er frosset → urørt.
  const lRiders = new Set(state.race_entries.filter((e) => e.race_id === "L").map((e) => e.rider_id));
  assert.deepEqual([...lRiders].sort(), ["t1-r0", "t1-r1", "t1-r2"], "L's igangværende lineup uændret");
  // B må ALDRIG genbruge en rytter fra L — hverken den manuelle ELLER de auto-fyldte.
  const bRiders = state.race_entries.filter((e) => e.race_id === "B");
  assert.ok(bRiders.length > 0, "B genereret");
  for (const e of bRiders) {
    assert.ok(!lRiders.has(e.rider_id), `${e.rider_id} dobbeltbooket med igangværende L (#3113)`);
  }
});

// #3113 læk 2 (prod 27/7, Aquila–L3gatus): en (race,team)-enhed hvis nye tildeling giver NUL
// picks blev sprunget helt over i staging (`if (!picks.length) continue`) — så enhedens
// FORÆLDEDE auto-rækker fra en tidligere kørsel aldrig blev diffet væk. Rytteren stod dermed
// stadig i løb A i databasen, mens tildelingen troede han var fri og gav ham løb B.
// Symptom i prod: Tour du Danube havde præcis ÉN entry tilbage (en residual), og samme
// rytter blev udtaget til det overlappende Københavns Klassiker i en senere kørsel.
test("runRaceEntryGenerator: enhed med NUL nye picks får sine forældede auto-rækker fjernet (#3113)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  // A og B overlapper (samme CET-dag). Truppen er kun lige stor nok til ÉT fuldt felt,
  // så B ender med 0 picks — og A's stale række skal så ikke overleve som dobbeltbooking.
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 0 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 0 },
  ];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-07-01T14:00:00Z" },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "B", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 6);
  // Residual fra en tidligere kørsel: r0 står i B. Han er også den stærkeste og bliver
  // valgt til A i denne kørsel → uden diff af B er han dobbeltbooket.
  state.race_entries = [
    { race_id: "B", rider_id: "t1-r0", team_id: "t1", race_role: "captain", is_auto_filled: true },
  ];

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  const byRider = new Map();
  for (const e of state.race_entries) {
    if (!byRider.has(e.rider_id)) byRider.set(e.rider_id, new Set());
    byRider.get(e.rider_id).add(e.race_id);
  }
  for (const [riderId, races] of byRider) {
    assert.ok(races.size <= 1, `${riderId} står i flere overlappende løb: ${[...races].join("+")} (#3113)`);
  }
});

// Rod B (#1742/#1800): assistenten må KUN vælge løbs-berettigede ryttere. Generatoren
// manglede is_academy-filteret (kun is_retired), så en akademirytter med stærke evner
// blev auto-valgt (264 ghosts i prod 2026-06-25). Repro: stærkeste rytter er akademi.
test("runRaceEntryGenerator: akademiryttere auto-vælges ALDRIG (Rod B)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "A", stage_number: 2, scheduled_at: "2026-07-02T10:00:00Z" },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "A", ...flatProfile(2) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  // Stærkeste rytter på holdet er akademi → autopick ville vælge ham hvis ufiltreret.
  state.riders.push({ id: "t1-academy", team_id: "t1", is_retired: false, is_academy: true });
  state.rider_derived_abilities.push({ rider_id: "t1-academy", ...ab(99) });
  state.rider_condition.push({ rider_id: "t1-academy", fatigue: 0 });

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  const picked = state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id);
  assert.ok(picked.length > 0, "A blev autofyldt");
  assert.ok(!picked.includes("t1-academy"), "akademirytter må ALDRIG auto-vælges");
});

// #2579: en rytter der er SOLGT, men hvis holdskifte er parkeret (pending_team_id)
// pga. et aktivt etapeløb hos sælger (#1995), må ikke auto-udtages til et NYT løb hos
// sælgeren — team_id peger stadig på sælger i den periode. Repro: stærkeste rytter er
// solgt-men-parkeret; generatoren skal springe ham over ligesom en akademirytter.
test("runRaceEntryGenerator: solgt-men-parkeret rytter (pending_team_id) auto-vælges ALDRIG (#2579)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "A", stage_number: 2, scheduled_at: "2026-07-02T10:00:00Z" },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "A", ...flatProfile(2) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  // Stærkeste rytter på holdet er solgt (afventer flush) → autopick ville vælge ham
  // til dette HELT ANDET løb hvis ufiltreret, selvom handlen allerede er gennemført.
  state.riders.push({ id: "t1-sold-pending", team_id: "t1", is_retired: false, is_academy: false, pending_team_id: "buyer" });
  state.rider_derived_abilities.push({ rider_id: "t1-sold-pending", ...ab(99) });
  state.rider_condition.push({ rider_id: "t1-sold-pending", fatigue: 0 });

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  const picked = state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id);
  assert.ok(picked.length > 0, "A blev autofyldt");
  assert.ok(!picked.includes("t1-sold-pending"), "solgt-men-parkeret rytter må ALDRIG auto-vælges til et nyt løb");
});

// #6006/#6139: et "Train now"-tryk afgoer dagen for de ryttere der traenede (I3, #5267:
// en loebsdag = loeb ELLER traening). Sweepen maa aldrig tilfoeje eller fjerne en saadan
// rytter i et loeb med en etape paa den dato. Holdets oevrige ryttere, andre hold og
// andre datoer er uaendrede.
test("runRaceEntryGenerator: en rytter der traenede (Train now) udtages ALDRIG paa datoen (#6006/#6139)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 0 },
    { id: "C", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 0 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 0 },
  ];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-10-01T13:00:00Z", game_day: 33 },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-10-01T15:00:00Z", game_day: 34 },
    { race_id: "C", stage_number: 1, scheduled_at: "2026-10-02T13:00:00Z", game_day: 36 },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "B", ...flatProfile(1) }, { race_id: "C", ...flatProfile(1) }];
  state.teams = [
    { id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 },
    { id: "t2", is_test_account: false, is_frozen: false, league_division_id: 1 },
  ];
  seedTeamRiders(state, "t1", 10); // #7339 B: B skal kunne nå gulvet uden de trænede
  seedTeamRiders(state, "t2", 8);
  state.race_entries = [
    { race_id: "A", rider_id: "t1-r0", team_id: "t1", race_role: "captain", is_auto_filled: true },
    { race_id: "A", rider_id: "t1-r1", team_id: "t1", race_role: "helper", is_auto_filled: true },
  ];
  state.training_train_now_locks = ["t1-r0", "t1-r1", "t1-r2"].map((rider_id) => ({
    rider_id, tick_date: "2026-10-01", team_id: "t1", season_id: seasonId,
  }));

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: new Date("2026-10-01T06:00:00Z") });

  const ids = (raceId, teamId) => state.race_entries
    .filter((e) => e.race_id === raceId && e.team_id === teamId).map((e) => e.rider_id).sort();
  assert.deepEqual(ids("A", "t1"), ["t1-r0", "t1-r1"], "en enhed med en traenet rytter er frosset: ingen top-up, ingen regenerering");
  const b = ids("B", "t1");
  assert.ok(b.length > 0, "#6139: holdets tomme loeb samme dag udtages med de ryttere der ikke traenede");
  assert.ok(!["t1-r0", "t1-r1", "t1-r2"].some((id) => b.includes(id)), "#6139: ingen traenet rytter saettes ind");
  assert.ok(ids("A", "t2").length > 0, "et ulaast hold samme dag udtages som foer");
  assert.ok(ids("C", "t1").length > 0, "holdets ulaaste dato i morgen udtages som foer");
});

test("runRaceEntryGenerator: dryRun=true skriver intet", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 3 }];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "A", stage_number: 2, scheduled_at: "2026-07-02T10:00:00Z" },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "A", ...flatProfile(2) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 3 }];
  seedTeamRiders(state, "t1", 8);

  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: true });

  assert.equal(supabase.__calls.filter((c) => c.insert).length, 0, "ingen insert i dry-run");
  assert.equal(supabase.__calls.filter((c) => c.delete).length, 0, "ingen delete i dry-run");
  assert.equal(state.race_entries.length, 0, "race_entries uændret i dry-run");
  assert.equal(res.dryRun, true);
  assert.ok(res.generated > 0, "preview-count > 0");
});

// ── S3 strategi-lag (assignTeamAcrossRaces) ───────────────────────────────────

test("assignTeamAcrossRaces: strategy=null ≡ ingen strategy (idempotens)", () => {
  const races = [
    { race_id: "A", window: { start: 100, end: 200 }, stages: [flat], sizeRule: { min: 6, max: 6 } },
    { race_id: "B", window: { start: 300, end: 400 }, stages: [flat], sizeRule: { min: 6, max: 6 } },
  ];
  const a = assignTeamAcrossRaces({ riders, races });
  const b = assignTeamAcrossRaces({ riders, races, strategy: null });
  assert.deepEqual(a, b);
});

test("assignTeamAcrossRaces: tom strategi ≡ null-adfærd", () => {
  const races = [{ race_id: "A", window: { start: 100, end: 200 }, stages: [flat], sizeRule: { min: 6, max: 6 } }];
  const empty = { aChain: [], captainPriorities: {}, roleRules: {}, targetRaceIds: new Set() };
  assert.deepEqual(assignTeamAcrossRaces({ riders, races, strategy: empty }), assignTeamAcrossRaces({ riders, races }));
});

test("assignTeamAcrossRaces: mål-løb får A-kæde-ryttere (selv svage)", () => {
  // r9 er svagest af de 10; A-kæde-rang 0 + mål-løb → med på A.
  const races = [{ race_id: "A", window: { start: 100, end: 200 }, stages: [flat], sizeRule: { min: 6, max: 6 } }];
  const strategy = { aChain: ["r9", "r8"], captainPriorities: {}, roleRules: {}, targetRaceIds: new Set(["A"]) };
  const out = assignTeamAcrossRaces({ riders, races, strategy });
  const ids = out.A.map((e) => e.rider_id);
  assert.ok(ids.includes("r9") && ids.includes("r8"), "A-kæde på mål-løb");
});

test("assignTeamAcrossRaces: kaptajn-prioritet bruger løbets terræn-bucket", () => {
  const mtn = { profile_type: "mountain", demand_vector: { climbing: 0.9, randomness: 0.5 } };
  const races = [{ race_id: "A", window: { start: 100, end: 200 }, stages: [mtn], sizeRule: { min: 6, max: 6 } }];
  // captainPriorities pr. bucket: mountain → r3 først.
  const strategy = { aChain: [], captainPriorities: { mountain: ["r3"] }, roleRules: {}, targetRaceIds: new Set() };
  const out = assignTeamAcrossRaces({ riders, races, strategy });
  assert.equal(out.A.find((e) => e.race_role === "captain")?.rider_id, "r3");
  assert.equal(raceTerrainBucket(races[0].stages), "mountain"); // sanity
});

// ── S3 strategi-loading (runRaceEntryGenerator) ───────────────────────────────

test("runRaceEntryGenerator: holdets A-kæde-mål-løb prioriterer kerne-ryttere", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8); // t1-r0 stærkest … t1-r7 svagest
  // A-kæde: svageste rytter som rang 0 + A er mål-løb → han SKAL udtages.
  state.team_race_strategy = [{ team_id: "t1", a_chain: ["t1-r7"], captain_priorities: {}, target_race_ids: ["A"] }];
  state.team_rider_role_rules = [];

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });
  const aIds = state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id);
  assert.ok(aIds.includes("t1-r7"), "A-kæde-rytter på mål-løb trods lav score");
});

// ── #2375-hotfix (12/7): PK-kollisioner, per-enhed-isolation + aldrig-tommere ──
// Prod-crash: "duplicate key value violates unique constraint race_entries_pkey" ved
// mid-sæson-kørsel. PK er (race_id, rider_id) UDEN team_id — wholesale delete(team-
// scoped)+insert væltede på dublet-/ghost-rækker og efterlod løbet tømt for holdets
// entries. Mockens insert håndhæver nu PK'en, så testene her ér repro-klassen.

test("#2375: dubleret rytter-række i populationen (ustabil paginering) crasher ALDRIG og skriver ingen dublet", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  // Simulér paginerings-dublet: samme rytter-række to gange i riders-resultatet.
  // Autopick deduper ikke input → picks kan indeholde t1-r0 to gange → med den gamle
  // rå insert = race_entries_pkey-crash (præcis prod-fejlen 12/7).
  state.riders.push({ id: "t1-r0", team_id: "t1", is_retired: false, is_academy: false });

  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 0, "ingen enhed fejlede");
  const aEntries = state.race_entries.filter((e) => e.race_id === "A");
  const uniqueKeys = new Set(aEntries.map((e) => `${e.race_id}|${e.rider_id}`));
  assert.equal(uniqueKeys.size, aEntries.length, "ingen dublet (race_id, rider_id) skrevet");
  assert.ok(aEntries.length > 0, "A blev autofyldt trods dublet-input");
});

test("#2375: residual (race,rytter)-række under et ANDET hold (ghost) vælter ikke kørslen", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  // Ghost: t1-r0 (nu på t1 efter transfer) har en gammel auto-række under sit EX-hold.
  // Team-scoped delete for (A,t1) kan aldrig fjerne den → gammel rå insert = PK-crash.
  state.race_entries = [
    { race_id: "A", rider_id: "t1-r0", team_id: "t-old", race_role: "helper", is_auto_filled: true },
  ];

  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 0, "ghost-kollision håndteres uden fejl (ignoreDuplicates)");
  const r0Rows = state.race_entries.filter((e) => e.race_id === "A" && e.rider_id === "t1-r0");
  assert.equal(r0Rows.length, 1, "præcis én række pr. (race, rytter) — PK respekteret");
  assert.ok(
    state.race_entries.filter((e) => e.race_id === "A" && e.team_id === "t1").length > 0,
    "resten af t1's trup blev indsat trods ghosten"
  );
});

test("#2375: insert-fejl efterlader ALDRIG løbet tommere end før (aldrig-tommere-garanti)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  // Eksisterende (delvis) auto-lineup: to af de ryttere generatoren også vil vælge igen.
  state.race_entries = [
    { race_id: "A", rider_id: "t1-r0", team_id: "t1", race_role: "captain", is_auto_filled: true },
    { race_id: "A", rider_id: "t1-r1", team_id: "t1", race_role: "helper", is_auto_filled: true },
  ];

  // Injicér upsert-fejl (fx netværk/FK) — den gamle kode havde på dette tidspunkt
  // allerede slettet ALLE holdets auto-entries → løbet stod tømt (prod 12/7).
  const supabase = makeSupabase(state, { failUpsert: ({ table }) => table === "race_entries" });
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 1, "enheden rapporteres som fejlet");
  assert.ok(res.errors.length >= 1 && /injected upsert failure/.test(res.errors[0]), "fejlen er i rapporten");
  const aEntries = state.race_entries.filter((e) => e.race_id === "A");
  assert.ok(aEntries.length >= 2, `løbet er IKKE tommere end før (${aEntries.length} >= 2)`);
  assert.ok(aEntries.some((e) => e.rider_id === "t1-r0"), "eksisterende entry t1-r0 overlevede fejlen");
  assert.ok(aEntries.some((e) => e.rider_id === "t1-r1"), "eksisterende entry t1-r1 overlevede fejlen");
});

test("#2375: én enheds fejl aborterer IKKE de andre løb (per-enhed-isolation)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  // To ikke-overlappende løb — fejl injiceres KUN på A's upsert.
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
  ];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-07-05T10:00:00Z" },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "B", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);

  const supabase = makeSupabase(state, {
    failUpsert: ({ table, rows }) => table === "race_entries" && rows.some((r) => r.race_id === "A"),
  });
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 1, "kun A-enheden fejlede");
  assert.equal(state.race_entries.filter((e) => e.race_id === "A").length, 0, "A fik intet (fejlet)");
  assert.ok(state.race_entries.filter((e) => e.race_id === "B").length > 0, "B blev stadig autofyldt");
});

test("#2375: rolle-ændring på eksisterende auto-række opdateres via update (ikke delete+insert)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 6); // Class2 = præcis 6 → alle 6 vælges igen
  // Samme 6 ryttere ligger allerede som auto-entries, men ALLE som helper —
  // A prior interrupted start left the temporary role on a helper.
  state.race_entries = ["t1-r0", "t1-r1", "t1-r2", "t1-r3", "t1-r4", "t1-r5"].map((rid) => (
    { race_id: "A", rider_id: rid, team_id: "t1", race_role: "helper", is_auto_filled: true,
      auto_filled_source: "start_rescue", start_rescue_role: rid === "t1-r0" ? "captain" : null }
  ));

  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 0);
  assert.equal(res.inserted, 0, "ingen inserts — samme 6 ryttere");
  assert.equal(res.removed, 0, "ingen deletes — samme 6 ryttere");
  assert.ok(res.role_updated >= 1, "mindst én rolle opdateret (captain)");
  const captains = state.race_entries.filter((e) => e.race_id === "A" && e.race_role === "captain");
  assert.equal(captains.length, 1, "præcis én kaptajn efter rolle-refresh");
  assert.equal(captains[0].start_rescue_role, null);
  assert.equal(state.race_entries.filter((e) => e.race_id === "A").length, 6, "stadig præcis 6 entries");
});

// ── #2375 hotfix 2 (CYCLINGZONE-2D): rolle-bevidst supplement ─────────────────
// Prod: 31 enheder fejlede med uq_race_entries_captain/_sprint_captain (Team UKYO,
// Division 3 A) — supplement-batchen tildelte en special-rolle som en bevaret
// eksisterende række allerede holdt. Mocken håndhæver nu uq-indexene som Postgres,
// så disse tests ér repro-klassen.

test("CYCLINGZONE-2D: manuel captain + supplement-batch → ingen uq-fejl, nye ryttere er helpers, manager-captain urørt", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  // Manageren har selv udtaget 2 ryttere inkl. KAPTAJN (bevarede, manuelle entries).
  state.race_entries = [
    { race_id: "A", rider_id: "t1-r6", team_id: "t1", race_role: "captain", is_auto_filled: false },
    { race_id: "A", rider_id: "t1-r7", team_id: "t1", race_role: "sprint_captain", is_auto_filled: false },
  ];

  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 0, `ingen uq-kollision (fejl: ${res.errors.join("; ")})`);
  const autoRows = state.race_entries.filter((e) => e.race_id === "A" && e.is_auto_filled === true);
  assert.equal(autoRows.length, 4, "top-fyldt til fuld trup (2 manuelle + 4 auto = 6)");
  for (const e of autoRows) assert.equal(e.race_role, "helper", `supplement ${e.rider_id} fik special-rolle ${e.race_role}`);
  const captains = state.race_entries.filter((e) => e.race_id === "A" && e.race_role === "captain");
  assert.equal(captains.length, 1, "præcis én kaptajn");
  assert.equal(captains[0].rider_id, "t1-r6", "managerens kaptajn er urørt");
  assert.equal(captains[0].is_auto_filled, false, "kaptajnen er stadig den manuelle række");
  const sprintCaptains = state.race_entries.filter((e) => e.race_id === "A" && e.race_role === "sprint_captain");
  assert.equal(sprintCaptains.length, 1, "præcis én sprint-kaptajn (managerens)");
  assert.equal(sprintCaptains[0].rider_id, "t1-r7");
});

test("CYCLINGZONE-2D: ny auto-kaptajn indsættes uden uq-kollision — gammel holder vacates FØR insert", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 6); // r0 stærkest → ny ønsket captain
  // Bevaret auto-lineup FØR r0 kom til (fx købt på auktion): r1 er captain, r0 mangler.
  // Gammel skriverækkefølge (insert af ny captain FØR demote af r1) = præcis prod-fejlen.
  state.race_entries = [
    { race_id: "A", rider_id: "t1-r1", team_id: "t1", race_role: "captain", is_auto_filled: true },
    { race_id: "A", rider_id: "t1-r2", team_id: "t1", race_role: "helper", is_auto_filled: true },
    { race_id: "A", rider_id: "t1-r3", team_id: "t1", race_role: "helper", is_auto_filled: true },
    { race_id: "A", rider_id: "t1-r4", team_id: "t1", race_role: "helper", is_auto_filled: true },
    { race_id: "A", rider_id: "t1-r5", team_id: "t1", race_role: "helper", is_auto_filled: true },
  ];

  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 0, `ingen uq-kollision (fejl: ${res.errors.join("; ")})`);
  const aEntries = state.race_entries.filter((e) => e.race_id === "A");
  assert.equal(aEntries.length, 6, "fuld trup efter supplement");
  const captains = aEntries.filter((e) => e.race_role === "captain");
  assert.equal(captains.length, 1, "præcis én kaptajn");
  assert.equal(captains[0].rider_id, "t1-r0", "stærkeste rytter er ny kaptajn");
  assert.equal(
    aEntries.find((e) => e.rider_id === "t1-r1")?.race_role, "helper",
    "gammel kaptajn er nedgraderet til helper (vacate)"
  );
  // Uniforme test-abilities → bedste sprinter == kaptajnen → autopick sætter ingen
  // sprint_captain. Det afgørende her er at uq aldrig brydes: maks én af hver.
  assert.ok(aEntries.filter((e) => e.race_role === "sprint_captain").length <= 1, "maks én sprint-kaptajn");
});

test("CYCLINGZONE-2D: stale auto-kaptajn (rytter forladt holdet) blokerer ikke ny kaptajn", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 6);
  // "gone" er solgt/væk (ikke i riders-state) men hans captain-række under t1 hænger ved.
  state.race_entries = [
    { race_id: "A", rider_id: "gone", team_id: "t1", race_role: "captain", is_auto_filled: true },
  ];

  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 0, `ingen uq-kollision (fejl: ${res.errors.join("; ")})`);
  const aEntries = state.race_entries.filter((e) => e.race_id === "A");
  assert.ok(!aEntries.some((e) => e.rider_id === "gone"), "stale kaptajn-række fjernet");
  const captains = aEntries.filter((e) => e.race_role === "captain");
  assert.equal(captains.length, 1, "præcis én kaptajn");
  assert.equal(captains[0].rider_id, "t1-r0", "ny kaptajn indsat trods stale holder");
});

// ── #2436 (CYCLINGZONE-32): TOCTOU-retry på manual-scan vs. skrivning ─────────
// Manager gemmer sin udtagelse (replace_race_selection) i vinduet mellem generatorens
// manual-scan (trin 6) og selve skrivningen af enheden → uq_race_entries_captain-
// kollision. Fix: fang PRÆCIS denne constraint, genlæs enhedens manuelle rækker
// friskt, kør enheden om ÉN gang. Mocken simulerer TOCTOU'en via failUpsert, som her
// (a) injicerer den konkurrerende manuelle række direkte i state ved FØRSTE
// upsert-forsøg (ligesom en RPC der lige er landet), og returnerer den PRÆCISE
// uq-fejlbesked Postgres ville give.

test("#2436: uq_race_entries_captain ved 1. forsøg → re-scan → retry lykkes → INGEN capture", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8); // ingen manuelle entries ved generatorens scan (trin 6)

  let injected = false;
  const supabase = makeSupabase(state, {
    failUpsert: ({ table }) => {
      if (table !== "race_entries" || injected) return false;
      injected = true;
      // Simulér manager-gem der lander PRÆCIS her: en manuel kaptajn (t1-r7, ikke i
      // generatorens auto-udvalg) skrives til DB, efter vores manual-scan men FØR
      // vores eget insert af auto-kaptajnen (t1-r0) — Postgres ville afvise med
      // uq_race_entries_captain.
      state.race_entries.push({
        race_id: "A", team_id: "t1", rider_id: "t1-r7", race_role: "captain", is_auto_filled: false,
      });
      return 'duplicate key value violates unique constraint "uq_race_entries_captain"';
    },
  });

  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 0, `retry burde have reddet enheden (fejl: ${res.errors.join("; ")})`);
  assert.equal(res.errors.length, 0, "ingen Sentry-capture ved en lykkedes retry");
  assert.ok(injected, "sanity: TOCTOU-injektionen udløste rent faktisk");

  const aEntries = state.race_entries.filter((e) => e.race_id === "A");
  const captains = aEntries.filter((e) => e.race_role === "captain");
  assert.equal(captains.length, 1, "præcis én kaptajn efter retry");
  assert.equal(captains[0].rider_id, "t1-r7", "managerens (konkurrerende) manuelle kaptajn vandt");
  assert.equal(captains[0].is_auto_filled, false, "kaptajn-rækken er stadig manuel");
  // Genereret auto-lineup rundt om den manuelle kaptajn — INGEN auto-række må have
  // fået special-rollen (den er allerede manager-ejet efter retry-neutraliseringen).
  const autoRows = aEntries.filter((e) => e.is_auto_filled === true);
  assert.ok(autoRows.length > 0, "enheden blev top-fyldt efter retry (ikke stående tom)");
  for (const e of autoRows) assert.equal(e.race_role, "helper", `auto-række ${e.rider_id} fik special-rolle ${e.race_role} efter retry`);
});

test("#2436: uq_race_entries_captain kolliderer BEGGE forsøg → ægte bug, fejl captures", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);

  // Konstant uq-krænkelse (hverken 1. forsøg eller retry'et løser noget) — repræsenterer
  // en ÆGTE bug (samme signatur var symptom på reelle bugs 25/6+12/7). Signalet må
  // ALDRIG slugges: retry'en prøver PRÆCIS én gang, så begge forsøg skal fejle synligt.
  const supabase = makeSupabase(state, {
    failUpsert: ({ table }) => (table === "race_entries"
      ? 'duplicate key value violates unique constraint "uq_race_entries_captain"'
      : false),
  });

  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 1, "enheden rapporteres som fejlet efter udtømt retry");
  assert.equal(res.errors.length, 1, "præcis én fejl captured (ikke slugget)");
  assert.match(res.errors[0], /uq_race_entries_captain/, "fejlbeskeden bærer den oprindelige constraint-signatur videre");
  assert.equal(state.race_entries.filter((e) => e.race_id === "A").length, 0, "intet skrevet — enheden fejlede rent");
});

// ── #3482 (CYCLINGZONE-32): FK-retry når en rytter slettes under kørslen ─────
// Samme TOCTOU-klasse som #2436, anden constraint. AI-trim/removeAiTeams sletter et
// holds ryttere i vinduet mellem trup-læsningen og skrivningen → insert-batchen peger
// på rider_id'er der ikke findes længere → race_entries_rider_id_fkey afviser HELE
// enheden (prod 15/7 + 5/8: 28 enheder = ét slettet hold × 28 løb). Mocken simulerer
// racet via failUpsert, der fjerner rytteren fra state og returnerer Postgres' FK-fejl.
const RIDER_FK_ERROR =
  'insert or update on table "race_entries" violates foreign key constraint "race_entries_rider_id_fkey"';

test("#3482: rytter slettet i skrive-vinduet → enheden køres om uden ham → INGEN capture", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);

  const deleted = ["t1-r0", "t1-r1"];
  let injected = false;
  const supabase = makeSupabase(state, {
    failUpsert: ({ table, rows }) => {
      if (table !== "race_entries") return false;
      if (!rows.some((r) => deleted.includes(r.rider_id))) return false;
      injected = true;
      // Holdets to bedste ryttere slettes PRÆCIS her. FK'en er ON DELETE CASCADE, så
      // de forsvinder fra riders — næste insert-forsøg må ikke referere dem.
      // #9504: FK'en afviser hvert forsøg med dem (ogsaa batchen, der nu kan vaere foerste skrivning).
      state.riders = state.riders.filter((r) => !deleted.includes(r.id));
      return RIDER_FK_ERROR;
    },
  });

  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.ok(injected, "sanity: sletningen udløste rent faktisk");
  assert.equal(res.failed_units, 0, `retry burde have reddet enheden (fejl: ${res.errors.join("; ")})`);
  assert.equal(res.errors.length, 0, "ingen Sentry-capture ved en lykkedes retry");

  const aEntries = state.race_entries.filter((e) => e.race_id === "A");
  assert.ok(aEntries.length > 0, "enheden blev fyldt med de overlevende (ikke stående tom)");
  for (const e of aEntries) {
    assert.ok(!deleted.includes(e.rider_id), `slettet rytter ${e.rider_id} blev indsat alligevel`);
  }
});

test("#3482: FK-brud men alle ryttere findes stadig → ægte bug, fejl captures", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);

  // FK-brud UDEN at nogen rytter er væk — så er årsagen ikke et sletnings-race, men en
  // ægte bug (fx et rider_id fra en fremmed sæson). Guarden må ikke sluge det signal.
  const supabase = makeSupabase(state, {
    failUpsert: ({ table }) => (table === "race_entries" ? RIDER_FK_ERROR : false),
  });

  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 1, "enheden rapporteres som fejlet");
  assert.equal(res.errors.length, 1, "præcis én fejl captured (ikke slugget)");
  assert.match(res.errors[0], /every desired rider still exists/, "fejlen forklarer hvorfor retry'en gav op");
  assert.equal(state.race_entries.filter((e) => e.race_id === "A").length, 0, "intet skrevet — enheden fejlede rent");
});

test("#3482: retry'en må ALDRIG rive en eksisterende trup ned (aldrig-tommere)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);

  // 1. kørsel fylder truppen normalt.
  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false });
  const before = state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id);
  assert.ok(before.length > 0, "sanity: 1. kørsel fyldte truppen");

  // En ny stjerne-rytter ankommer (bedre end alle → autopick vil have ham) og bliver
  // slettet i skrive-vinduet. Retry'en må ikke efterlade truppen tom.
  state.riders.push({ id: "t1-new", team_id: "t1", is_retired: false, is_academy: false });
  state.rider_derived_abilities.push({ rider_id: "t1-new", ...ab(99) });
  state.rider_condition.push({ rider_id: "t1-new", fatigue: 0 });

  let injected = false;
  const supabase = makeSupabase(state, {
    failUpsert: ({ table, rows }) => {
      if (table !== "race_entries" || injected) return false;
      if (!rows.some((r) => r.rider_id === "t1-new")) return false;
      injected = true;
      state.riders = state.riders.filter((r) => r.id !== "t1-new");
      return RIDER_FK_ERROR;
    },
  });

  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.ok(injected, "sanity: den nye rytter blev forsøgt indsat og derefter slettet");
  assert.equal(res.failed_units, 0, `retry burde have reddet enheden (fejl: ${res.errors.join("; ")})`);
  const after = state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id);
  assert.ok(!after.includes("t1-new"), "den slettede rytter blev ikke indsat");
  // Truppen må højst miste den plads stjernen skulle have haft (næste tick fylder den
  // op igen) — den må ALDRIG kollapse, hvilket var status quo før guarden (0 skrevet).
  assert.ok(
    after.length >= before.length - 1,
    `truppen skrumpede fra ${before.length} til ${after.length} — retry'en rev den ned`
  );
});

test("runRaceEntryGenerator: hold UDEN strategi-row → uændret (strategy=null)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  state.team_race_strategy = [];
  state.team_rider_role_rules = [];

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });
  const aIds = state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id).sort();
  // Class2 = 6 ryttere; uden strategi = top-6 på score = t1-r0..t1-r5.
  assert.deepEqual(aIds, ["t1-r0", "t1-r1", "t1-r2", "t1-r3", "t1-r4", "t1-r5"]);
});

// ── #3119: sweep'en binder i game_day-rummet, ikke på CET-datoer ──────────────
// Rod-årsag: trin 2-selecten manglede game_day, så raceBindingWindow faldt altid
// tilbage til CET-kalenderdage. I en komprimeret sæson deler flere in-game-dage
// samme danske dato → 156 falske konflikter i prod (28/7) → underfyldte trupper.

test("#3119: to løb samme CET-dato men FORSKELLIGE game_day deler gerne en rytter", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
  ];
  // Samme danske eftermiddag, men forskellige in-game-dage (komprimeret kalender).
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-29T10:00:00Z", game_day: 3 },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-07-29T15:00:00Z", game_day: 4 },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "B", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);

  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false });

  const aRiders = state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id);
  const bRiders = state.race_entries.filter((e) => e.race_id === "B").map((e) => e.rider_id);
  assert.equal(aRiders.length, 6, "A fyldt til 6");
  assert.equal(bRiders.length, 6, "B fyldt til 6 — CET-datoen binder IKKE længere");
  assert.ok(bRiders.some((r) => aRiders.includes(r)), "8 ryttere til 2x6 pladser kræver deling — game_day-rummet tillader det");
});

test("#3119: to løb med SAMME game_day deler ALDRIG en rytter", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
  ];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-29T10:00:00Z", game_day: 3 },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-07-29T15:00:00Z", game_day: 3 },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "B", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);

  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false });

  const aRiders = new Set(state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id));
  const bRiders = state.race_entries.filter((e) => e.race_id === "B").map((e) => e.rider_id);
  assert.ok(bRiders.length > 0 || aRiders.size > 0, "mindst ét løb fyldt");
  for (const r of bRiders) assert.ok(!aRiders.has(r), `${r} dobbeltbooket på samme game_day`);
});

// ── #3122 (Rod A, #1823): afmeldte løb låser ikke rytter-tid ──────────────────

test("#3122: hold afmeldt fra løb A med manuelle entries dér → rytterne er frie til overlappende løb B", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
  ];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-29T10:00:00Z", game_day: 3 },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-07-29T15:00:00Z", game_day: 3 },
  ];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }, { race_id: "B", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  // Manuel trup på A (r0 = holdets bedste), derefter afmeldt A.
  state.race_entries = [
    { race_id: "A", rider_id: "t1-r0", team_id: "t1", race_role: "captain", is_auto_filled: false },
    { race_id: "A", rider_id: "t1-r1", team_id: "t1", race_role: "helper", is_auto_filled: false },
  ];
  state.race_withdrawals = [{ race_id: "A", team_id: "t1" }];

  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false });

  const bRiders = new Set(state.race_entries.filter((e) => e.race_id === "B").map((e) => e.rider_id));
  assert.equal(bRiders.size, 6, "B fyldt til 6");
  assert.ok(bRiders.has("t1-r0"), "afmeldt løb låser IKKE r0 — han er fri til B (Rod A)");
  assert.ok(bRiders.has("t1-r1"), "afmeldt løb låser IKKE r1");
  // A's manuelle entries er bevaret (gen-tilmelding giver samme trup).
  assert.equal(state.race_entries.filter((e) => e.race_id === "A" && e.is_auto_filled === false).length, 2);
});

// ── B2 (#4075): monumenter har normal game_day og binder direkte ────

test("#4075: monument og normalt løb på SAMME game_day deler aldrig en rytter (direkte vindue)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "MON", season_id: seasonId, race_class: "Monument", league_division_id: 1 },
    { id: "NORM", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
  ];
  state.race_stage_schedule = [
    { race_id: "MON", stage_number: 1, scheduled_at: "2026-07-29T15:00:00Z", game_day: 3 },
    { race_id: "NORM", stage_number: 1, scheduled_at: "2026-07-29T10:00:00Z", game_day: 3 },
  ];
  state.race_stage_profiles = [{ race_id: "MON", ...flatProfile(1) }, { race_id: "NORM", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);

  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false });

  const monRiders = new Set(state.race_entries.filter((e) => e.race_id === "MON").map((e) => e.rider_id));
  const normRiders = state.race_entries.filter((e) => e.race_id === "NORM").map((e) => e.rider_id);
  assert.ok(monRiders.size > 0, "monumentet fyldes (normalt vindue)");
  for (const r of normRiders) assert.ok(!monRiders.has(r), `${r} dobbeltbooket monument+normalt løb samme løbsdag`);
});

test("#4075: monument på EGEN eksklusiv game_day binder ikke ryttere fra andre løbsdage", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "MON", season_id: seasonId, race_class: "Monument", league_division_id: 1 },
    { id: "NORM", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
  ];
  state.race_stage_schedule = [
    { race_id: "MON", stage_number: 1, scheduled_at: "2026-07-29T15:00:00Z", game_day: 4 },
    { race_id: "NORM", stage_number: 1, scheduled_at: "2026-07-29T10:00:00Z", game_day: 3 },
  ];
  state.race_stage_profiles = [{ race_id: "MON", ...flatProfile(1) }, { race_id: "NORM", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);

  const res = await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false });

  assert.ok(state.race_entries.filter((e) => e.race_id === "MON").length > 0, "monumentet fyldes");
  assert.ok(state.race_entries.filter((e) => e.race_id === "NORM").length > 0, "det normale løb fyldes");
  assert.equal(res.races, 2, "begge løb har brugbart vindue");
});

// ── CYCLINGZONE-44 (prod 5/8): fuld manuel trup prunes, så residual-auto ikke lækker ──
// Rod-årsag: en (race,team)-enhed med FULD manuel trup blev sprunget helt over — den nåede
// aldrig `staged`, så en forældet is_auto_filled=true-række fra en tidligere kørsel overlevede
// for evigt. Dobbelt skade: truppen stod med max+1 ryttere, OG den residuale rytter blev regnet
// som fri af assignTeamAcrossRaces (skip-grenen låser kun `manualRiders`) → han blev udtaget til
// et tidsoverlappende søsterløb. Prod: Team Fakta, O Gran Camiño Menor (game_day 10-13, 6 manuelle
// + 1 residual auto) → samme rytter blev kaptajn i Settimana di Coppi e Bartali Minore (11-14).

test("CYCLINGZONE-44: fuld manuel trup (6/6) med residual auto-række → auto-rækken prunes", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [{ id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 }];
  state.race_stage_schedule = [{ race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z", game_day: 3 }];
  state.race_stage_profiles = [{ race_id: "A", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  state.race_entries = ["t1-r0", "t1-r1", "t1-r2", "t1-r3", "t1-r4", "t1-r5"].map((rid, i) => (
    { race_id: "A", rider_id: rid, team_id: "t1", race_role: i === 0 ? "captain" : "helper", is_auto_filled: false }
  ));
  // Residual fra en tidligere kørsel: 7. rytter, auto-fyldt, i et løb med hård cap på 6.
  state.race_entries.push({ race_id: "A", rider_id: "t1-r6", team_id: "t1", race_role: "helper", is_auto_filled: true });

  const res = await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false });

  assert.equal(state.race_entries.filter((e) => e.race_id === "A" && e.is_auto_filled === true).length, 0,
    "residual auto-række er fjernet");
  assert.equal(state.race_entries.filter((e) => e.race_id === "A").length, 6,
    "truppen er tilbage på selection-cap'en (6), kun de manuelle");
  assert.equal(res.removed, 1, "prunet præcis én række");
});

test("CYCLINGZONE-44: residual auto-række i fuld-manuel løb dobbeltbooker IKKE et overlappende løb", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
  ];
  // Prod-formen: A og B DELER en faktisk løbsdag (13). #4173: spænd-overlap alene
  // (fx {10,13} vs {11,14}) binder ikke længere — kun delte faktiske dage gør.
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-08-06T16:00:00Z", game_day: 10 },
    { race_id: "A", stage_number: 2, scheduled_at: "2026-08-09T16:00:00Z", game_day: 13 },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-08-09T10:00:00Z", game_day: 13 },
    { race_id: "B", stage_number: 2, scheduled_at: "2026-08-10T10:00:00Z", game_day: 14 },
  ];
  state.race_stage_profiles = [
    { race_id: "A", ...flatProfile(1) }, { race_id: "A", ...flatProfile(2) },
    { race_id: "B", ...flatProfile(1) }, { race_id: "B", ...flatProfile(2) },
  ];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  // A: fuld manuel trup (6/6) + én residual auto-række for r6.
  state.race_entries = ["t1-r0", "t1-r1", "t1-r2", "t1-r3", "t1-r4", "t1-r5"].map((rid, i) => (
    { race_id: "A", rider_id: rid, team_id: "t1", race_role: i === 0 ? "captain" : "helper", is_auto_filled: false }
  ));
  state.race_entries.push({ race_id: "A", rider_id: "t1-r6", team_id: "t1", race_role: "helper", is_auto_filled: true });

  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false });

  const aRiders = new Set(state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id));
  const bRiders = state.race_entries.filter((e) => e.race_id === "B").map((e) => e.rider_id);
  for (const r of bRiders) {
    assert.ok(!aRiders.has(r), `${r} står i BEGGE overlappende løb (binding-invariant-brud)`);
  }
  assert.equal(aRiders.size, 6, "A står tilbage med præcis den manuelle trup");
});

// ── #3906 (CYCLINGZONE-2D, prod 18/8 — Koben Racing) ──────────────────────────
// Rod-årsag: regenerateUnitAfterConcurrentManualSave (uq_race_entries_*-retry-stien)
// kaldte assignTeamAcrossRaces med KUN det ENE ramte løb i `races` — ingen hukommelse
// om holdets ANDRE, tidsoverlappende løb i samme pulje/batch. Ramte uq-kollisionen ét
// af to overlappende løb for SAMME hold (Koben Racing var tilmeldt to instanser af
// "Famenne-Ardenne"/"Vuelta a Cantabria" i samme pulje), kunne retry'en derfor
// (uvidende) genvælge en rytter der allerede kørte søsterløbet — fanget af DB'ens
// no_rider_double_booking (#3420) som et SENERE insert-forsøg der selv fejlede, og
// enheden stod stuck (sweepen "heler ikke selv", jf. issuets egen beskrivelse).
//
// Testen replikerer PRÆCIS Koben-formen: ét hold, to Class2-løb i samme pulje med
// overlappende game_day-vindue (A: [23,23], B: [23,25]). enforceDayInvariant: true
// får mocken til at simulere #3420's DB-backstop oven på PK/uq'en, så testen beviser
// at sweepen nu EKSKLUDERER kandidat-ryttere bundet i søsterløbet FØR insert — ikke
// bare at den ikke crasher.
test("#3906: Koben-scenario — retry på det SENERE overlappende løb ekskluderer allerede committede søsterløbs-ryttere", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 5 }, // Famenne-Ardenne
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 5 }, // Vuelta a Cantabria Menor
  ];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-08-19T10:00:00Z", game_day: 23 },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-08-19T10:00:00Z", game_day: 23 },
    { race_id: "B", stage_number: 2, scheduled_at: "2026-08-20T10:00:00Z", game_day: 24 },
    { race_id: "B", stage_number: 3, scheduled_at: "2026-08-21T10:00:00Z", game_day: 25 },
  ];
  state.race_stage_profiles = [
    { race_id: "A", ...flatProfile(1) },
    { race_id: "B", ...flatProfile(1) }, { race_id: "B", ...flatProfile(2) }, { race_id: "B", ...flatProfile(3) },
  ];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 5 }];
  seedTeamRiders(state, "t1", 10); // kun 10 ryttere → 2 Class2-hold (6+6) kan IKKE begge fyldes helt

  // Simulér en konkurrerende uq_race_entries_captain-kollision PRÆCIS på løb B's
  // FØRSTE insert-forsøg (mirror #2436's TOCTOU-mønster) — udløser
  // regenerateUnitAfterConcurrentManualSave for B, EFTER A allerede er committet.
  let bAttempts = 0;
  const supabase = makeSupabase(state, {
    enforceDayInvariant: true,
    failUpsert: ({ table, rows }) => {
      if (table !== "race_entries" || !rows.length || rows[0].race_id !== "B") return false;
      bAttempts += 1;
      if (bAttempts > 1) return false; // kun 1. forsøg kolliderer, som #2436
      return 'duplicate key value violates unique constraint "uq_race_entries_captain"';
    },
  });

  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 0, `retry burde have reddet enheden uden dobbeltbooking (fejl: ${res.errors.join("; ")})`);
  assert.equal(res.errors.length, 0, "ingen Sentry-capture — no_rider_double_booking blev aldrig forsøgt");

  const aRiders = state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id);
  const bRiders = state.race_entries.filter((e) => e.race_id === "B").map((e) => e.rider_id);
  assert.equal(aRiders.length, 6, "A (tidligst i vindue) fik sin fulde trup");
  const aSet = new Set(aRiders);
  for (const r of bRiders) assert.ok(!aSet.has(r), `${r} står i BEGGE overlappende løb efter retry (dobbeltbooking)`);
  // Kun 4 ryttere tilbage (10 - 6) → B fyldes PARTIELT, ikke crasher, ikke tomt. #7339: B er et
  // etapeløb, og 4 er nok til at starte efter regel A (#6739), så de 4 bindes stadig.
  assert.equal(bRiders.length, 4, "B splittes til de resterende 4 ledige ryttere (partiel fyldning)");
  assert.equal(bAttempts, 2, "sanity: uq-injektionen udløste rent faktisk retry'en (2 forsøg for B)");
});

// Samme form, men roster stor nok til at BEGGE løb kan fyldes HELT (12 ledige pladser,
// 14 ryttere) — beviser at splitningen ikke bare er en nødløsning ved for lille roster,
// men den forventede adfærd også ved fuld kapacitet: ingen delt rytter, begge 6/6.
test("#3906: Koben-scenario — retry med roster stor nok til at fylde BEGGE overlappende løb helt", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 5 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 5 },
  ];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-08-19T10:00:00Z", game_day: 23 },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-08-19T10:00:00Z", game_day: 23 },
    { race_id: "B", stage_number: 2, scheduled_at: "2026-08-20T10:00:00Z", game_day: 24 },
    { race_id: "B", stage_number: 3, scheduled_at: "2026-08-21T10:00:00Z", game_day: 25 },
  ];
  state.race_stage_profiles = [
    { race_id: "A", ...flatProfile(1) },
    { race_id: "B", ...flatProfile(1) }, { race_id: "B", ...flatProfile(2) }, { race_id: "B", ...flatProfile(3) },
  ];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 5 }];
  seedTeamRiders(state, "t1", 14); // 14 ryttere → nok til 6+6 uden partiel fyldning

  let bAttempts = 0;
  const supabase = makeSupabase(state, {
    enforceDayInvariant: true,
    failUpsert: ({ table, rows }) => {
      if (table !== "race_entries" || !rows.length || rows[0].race_id !== "B") return false;
      bAttempts += 1;
      if (bAttempts > 1) return false;
      return 'duplicate key value violates unique constraint "uq_race_entries_captain"';
    },
  });

  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.failed_units, 0, `retry burde have reddet enheden (fejl: ${res.errors.join("; ")})`);
  assert.equal(res.errors.length, 0, "ingen Sentry-capture");

  const aRiders = state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id);
  const bRiders = state.race_entries.filter((e) => e.race_id === "B").map((e) => e.rider_id);
  assert.equal(aRiders.length, 6, "A fyldt helt");
  assert.equal(bRiders.length, 6, "B fyldt helt EFTER split — nok ryttere til begge");
  const aSet = new Set(aRiders);
  for (const r of bRiders) assert.ok(!aSet.has(r), `${r} står i BEGGE overlappende løb efter retry (dobbeltbooking)`);
  assert.equal(
    state.race_entries.filter((e) => e.race_role === "captain" && e.race_id === "B").length, 1,
    "B fik sin egen kaptajn efter split (ikke tom rolle-tildeling)"
  );
});

// ── #3934: cross-enheds rytter-swaps under #3420-constrainten ─────────────────
// Prod 18/8: constrainten checker immediate pr. statement, sweepens diff-writer
// kører insert-FØR-delete pr. enhed via PostgREST (hver skrivning sin egen
// transaktion) — en swap mellem to overlappende løb er derfor et deterministisk
// 23P01-dødvande (~350 enheder/tick, CYCLINGZONE-32/-2D). Batch-RPC'en applier
// hele holdets batch i ÉN transaktion med DEFERRED check og gør swappen lovlig.
// Scenariet bygges selv-afledt: kør generatoren på tom state for at fange dens
// ønskede tildeling, seed så entries KRYDSET (A har B's ryttere og omvendt) —
// diffen bliver da en ren swap af begge enheder.

function seedSwapScenario() {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
    { id: "B", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
  ];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "A", stage_number: 2, scheduled_at: "2026-07-02T10:00:00Z" },
    { race_id: "B", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z" },
    { race_id: "B", stage_number: 2, scheduled_at: "2026-07-02T10:00:00Z" },
  ];
  state.race_stage_profiles = [
    { race_id: "A", ...flatProfile(1) }, { race_id: "A", ...flatProfile(2) },
    { race_id: "B", ...flatProfile(1) }, { race_id: "B", ...flatProfile(2) },
  ];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 12); // #7339: 6+6, saa begge loeb stilles op og swappen er reel
  return { state, seasonId };
}

// Fang generatorens ønskede tildeling pr. løb, og returnér den KRYDSEDE seeding.
const SWAP_SCENARIO_NOW = new Date("2026-06-30T10:00:00Z");
async function crossedSeedFromDesired() {
  const { state, seasonId } = seedSwapScenario();
  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false, now: SWAP_SCENARIO_NOW });
  const pick = (raceId) => state.race_entries
    .filter((e) => e.race_id === raceId)
    .map((e) => ({ rider_id: e.rider_id, race_role: e.race_role }));
  const desiredA = pick("A");
  const desiredB = pick("B");
  assert.ok(desiredA.length > 0 && desiredB.length > 0, "scenariet giver picks i begge løb");
  const crossed = [
    ...desiredB.map((p) => ({ race_id: "A", rider_id: p.rider_id, team_id: "t1", race_role: p.race_role, is_auto_filled: true })),
    ...desiredA.map((p) => ({ race_id: "B", rider_id: p.rider_id, team_id: "t1", race_role: p.race_role, is_auto_filled: true })),
  ];
  return { desiredA, desiredB, crossed };
}

// #5693 (Sentry CYCLINGZONE-32, regression 24/9): uden batch-RPC'en var dette
// FØR et deterministisk 23P01-dødvande (se historikken i git-blame/#3934) — hver
// enheds insert-før-delete kolliderede med søster-enhedens endnu-ikke-slettede
// række. Fallback-loopet (raceEntryGenerator.js, trin 10b) forud-sletter nu de
// rytter-rækker der er en ÆGTE cross-enheds-flytning, FØR den normale insert-
// før-delete-skrivning kører pr. enhed, så swappen lykkes uden batch-RPC'en.
test("#3934/#5693: uden batch-RPC gennemfører fallback-loopet nu samme swap uden dødvande", async () => {
  const { desiredA, desiredB, crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  state.race_entries = crossed.map((r) => ({ ...r }));
  // Default-mock: rpc() svarer "does not exist" (prod FØR #3934-migrationen, eller
  // en batch-RPC afvist af en ANDEN, ukendt årsag end #4163's skema-drift) → per-
  // enheds fallback, og day-invarianten håndhæves som DB-backstop.
  const supabase = makeSupabase(state, { enforceDayInvariant: true });
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });
  assert.equal(res.failed_units, 0, `#5693: fallback-loopet burde have redet swappen (fejl: ${res.errors.join("; ")})`);
  assert.equal(res.errors.length, 0, "ingen Sentry-capture — no_rider_double_booking blev aldrig forsøgt");
  const ids = (raceId) => state.race_entries.filter((e) => e.race_id === raceId).map((e) => e.rider_id).sort();
  assert.deepEqual(ids("A"), desiredA.map((p) => p.rider_id).sort(), "A endte med den ønskede trup");
  assert.deepEqual(ids("B"), desiredB.map((p) => p.rider_id).sort(), "B endte med den ønskede trup");
  const aSet = new Set(ids("A"));
  for (const rid of ids("B")) assert.ok(!aSet.has(rid), `${rid} dobbeltbooket A↔B efter fallback-swap`);
});

// CodeRabbit-fund (#5693, samme review-runde): pre-sletningen ovenfor kan efterlade
// en rytter i INGEN af løbene, hvis MÅL-enhedens insert bagefter fejler af en HELT
// urelateret grund (uq-kollision der ikke reddes, FK-brud, en injiceret DB-fejl —
// her: en simpel injiceret skrivefejl). Testen flytter PRÆCIS ÉN rytter (ikke hele
// truppen, mirror Sentry-formen "én rytter" snarere end #3934-testenes fulde
// mutual swap) og lader MÅL-løbets insert fejle vedvarende — beviser at rytteren
// GENSKABES i sit gamle løb i stedet for at forsvinde fra begge.
test("#5693 (CodeRabbit): fejler mål-enhedens insert efter pre-sletning, genskabes rytteren i kilde-løbet", async () => {
  const { desiredA, desiredB } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  const movingRider = desiredA[0]; // findes i A's ønskede trup denne kørsel
  // Eksisterende (FØR denne kørsel): A mangler PRÆCIS movingRider, B har ham
  // ekstra (i stedet for en fuld mutual swap af HELE begge trupper).
  state.race_entries = [
    ...desiredA.filter((p) => p.rider_id !== movingRider.rider_id)
      .map((p) => ({ race_id: "A", rider_id: p.rider_id, team_id: "t1", race_role: p.race_role, is_auto_filled: true })),
    ...desiredB.map((p) => ({ race_id: "B", rider_id: p.rider_id, team_id: "t1", race_role: p.race_role, is_auto_filled: true })),
    { race_id: "B", rider_id: movingRider.rider_id, team_id: "t1", race_role: "helper", is_auto_filled: true },
  ];
  // A's insert (movingRider ind i A) fejler VEDVARENDE — urelateret til dagens
  // invariant, blot en generisk skrivefejl (fx en netvaerksfejl eller en uq-
  // kollision retry'en ikke reddede).
  const supabase = makeSupabase(state, {
    failUpsert: ({ table, rows }) => table === "race_entries" && rows.some((r) => r.race_id === "A" && r.rider_id === movingRider.rider_id),
  });
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.ok(res.failed_units >= 1, "A's enhed rapporteres som fejlet (den ægte, urelaterede skrivefejl skal IKKE sluges)");
  const aRiders = state.race_entries.filter((e) => e.race_id === "A").map((e) => e.rider_id);
  const bRiders = state.race_entries.filter((e) => e.race_id === "B").map((e) => e.rider_id);
  assert.ok(!aRiders.includes(movingRider.rider_id), "movingRider landede IKKE i A (insertet fejlede reelt)");
  assert.ok(bRiders.includes(movingRider.rider_id), "movingRider er GENSKABT i B — forsvandt ikke fra begge løb");
  assert.equal(
    bRiders.filter((r) => r === movingRider.rider_id).length, 1,
    "movingRider optræder præcis ÉN gang i B efter genskabelse (ingen dublet)"
  );
});

// #9506 (kontrol 6, punkt 1): en rytter med flytninger paa TO loebsdage (A->B dag 1, C->D dag 2).
// Grupperingen skal kende alle rytterens maal; ellers skrives A+C+D uden B, og afvises B, mister A
// rytteren. Alle fire enheder er een flytningsgruppe: afvises B, skrives intet.
function seedTwoDayCrossScenario() {
  const state = emptyState();
  const seasonId = "season1";
  const ids = ["A", "B", "C", "D"];
  state.races = ids.map((id) => ({ id, season_id: seasonId, race_class: "Class2", league_division_id: 1 }));
  state.race_stage_schedule = ids.map((id) => ({
    race_id: id, stage_number: 1, scheduled_at: id === "A" || id === "B" ? "2026-07-01T10:00:00Z" : "2026-07-03T10:00:00Z",
  }));
  state.race_stage_profiles = ids.map((id) => ({ race_id: id, ...flatProfile(1) }));
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 12);
  return { state, seasonId };
}

test("#9506: flytninger paa to loebsdage er een gruppe; afvises et maal, roeres ingen kilde", async () => {
  const seed = seedTwoDayCrossScenario();
  await runRaceEntryGenerator({ supabase: makeSupabase(seed.state), seasonId: seed.seasonId, dryRun: false, now: SWAP_SCENARIO_NOW });
  const desired = seed.state.race_entries.map((e) => ({ ...e }));
  const inB = new Set(desired.filter((e) => e.race_id === "B").map((e) => e.rider_id));
  const mover = desired.find((e) => e.race_id === "D" && inB.has(e.rider_id) && e.race_role === "helper")?.rider_id;
  assert.ok(mover, "sanity: en hjaelper koerer baade B og D");
  // Kun mover flytter: han staar i A (dag 1) og C (dag 2), men skal i B og D. Ingen anden rytter
  // forbinder loebene, saa kun alle hans maal binder A, B, C og D sammen.
  const seeded = desired.map((e) => (e.rider_id === mover ? { ...e, race_id: e.race_id === "B" ? "A" : "C" } : { ...e }));
  const { state, seasonId } = seedTwoDayCrossScenario();
  state.race_entries = seeded.map((r) => ({ ...r }));
  const rowsOf = (rows) => rows.map((e) => `${e.race_id}|${e.rider_id}|${e.race_role}`).sort();
  const supabase = makeSupabase(state, {
    failUpsert: ({ table, rows }) => table === "race_entries" && rows.some((r) => r.race_id === "B"),
  });
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: SWAP_SCENARIO_NOW });
  const where = (rows) => rows.filter((e) => e.rider_id === mover).map((e) => e.race_id).sort();
  assert.deepEqual(where(state.race_entries), ["A", "C"], "mover mister ikke sin plads paa dag 1, naar B afvises");
  assert.deepEqual(rowsOf(state.race_entries), rowsOf(seeded), "intet i flytningsgruppen skrives");
  assert.ok(res.failed_units >= 1, "den afviste flytning rapporteres");
});

// #9506 (kontrol 6, punkt 3): backend deployer ca. 3 min. foer auto-migrate. Svarer RPC'en i den
// gamle form (uden skipped_cleared/skipped_moves), skrives ingen nye ryttere det tick.
test("#9506: med den gamle RPC (migration afventer) skriver sweepet ingen nye ryttere", async () => {
  const { crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  state.race_entries = crossed.map((r) => ({ ...r }));
  const rowsOf = (rows) => rows.map((e) => `${e.race_id}|${e.rider_id}|${e.race_role}`).sort();
  const supabase = makeSupabase(state, { batchRpc: true });
  const realRpc = supabase.rpc.bind(supabase);
  supabase.rpc = async (name, params) => {
    const res = await realRpc(name, params);
    if (res?.data) { // den gamle krop svarer uden de nye noegler og kender ikke ryddet-maerket
      const { skipped_cleared: _c, skipped_moves: _m, ...old } = res.data;
      return { ...res, data: old };
    }
    return res;
  };
  const before = rowsOf(state.race_entries);
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: SWAP_SCENARIO_NOW });
  assert.deepEqual(rowsOf(state.race_entries), before, "intet skrives, foer den nye RPC svarer");
  assert.equal(res.failed_units, 2, "begge enheder i krydsflytningen venter til naeste tick");
  assert.ok(res.errors.some((e) => /migration pending/.test(e)), `fejlen naevner den ventende migration: ${res.errors.join("; ")}`);
});

test("#3934: batch-RPC'en (deferred constraint) gennemfører samme swap uden fejl", async () => {
  const { desiredA, desiredB, crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  state.race_entries = crossed.map((r) => ({ ...r }));
  const supabase = makeSupabase(state, { enforceDayInvariant: true, batchRpc: true });
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });
  assert.equal(res.failed_units, 0, "ingen fejlede enheder — swappen er lovlig som helhed");
  assert.ok(supabase.__calls.some((c) => c.rpc === "apply_race_entry_unit_batch"), "batch-RPC'en blev brugt");
  const ids = (raceId) => state.race_entries.filter((e) => e.race_id === raceId).map((e) => e.rider_id).sort();
  assert.deepEqual(ids("A"), desiredA.map((p) => p.rider_id).sort(), "A endte med den ønskede trup");
  assert.deepEqual(ids("B"), desiredB.map((p) => p.rider_id).sort(), "B endte med den ønskede trup");
  // Ingen rytter står i begge overlappende løb bagefter (invarianten holder committet).
  const aSet = new Set(ids("A"));
  for (const rid of ids("B")) assert.ok(!aSet.has(rid), `${rid} dobbeltbooket A↔B efter swap`);
  assert.equal(res.inserted, desiredA.length + desiredB.length, "swappen indsatte begge enheders nye rækker");
  assert.equal(res.removed, desiredA.length + desiredB.length, "…og fjernede begge enheders gamle rækker");
});

// #4163 (prod 24/8, CYCLINGZONE-32/-2D regressed): #4155-reparationen droppede
// no_rider_double_booking foer schedule-skrivningen og genskabte den UDEN
// `deferrable`. Batch-RPC'en (#3934) kunne derfor ikke koere, hvert hold faldt
// tilbage i per-enheds-doedvandet, og de 140 enheds-fejl pr. tick pegede paa
// "aegte dobbeltbooking" — den forkerte diagnose. Sweepen skal navngive den
// systemiske aarsag FOERST, saa naeste hændelse kan læses direkte af loggen.
test("#4163: RPC afvist med 42809 → systemisk diagnose foerst i errors + flag paa resultatet", async () => {
  const { crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  state.race_entries = crossed.map((r) => ({ ...r }));
  const supabase = makeSupabase(state, { enforceDayInvariant: true, batchRpc: "not_deferrable" });
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });

  assert.equal(res.constraint_not_deferrable, true, "skema-driften er flaget paa resultatet");
  assert.ok(
    res.errors[0].includes("ikke deferrable") && res.errors[0].includes("#4163"),
    `foerste fejl skal navngive skema-driften, fik: ${res.errors[0]}`
  );
  // #9504 (kontrol 4): uden en brugbar RPC findes ingen skrivning under holdlaasen. Enhederne med
  // nye ryttere fejler, foer noget skrives (ogsaa foer #5693's forudgaaende sletning), saa ingen
  // rytter forsvinder, og ingen skrivning kan lande efter en rydning. Trupperne staar som foer.
  assert.equal(res.failed_units, 2, "begge swap-enheder fejler i stedet for at skrive uden laasen");
  assert.ok(res.errors.some((e) => e.includes("#9504")), res.errors.join("; "));
  const ids = (rows, race) => rows.filter((e) => e.race_id === race).map((e) => e.rider_id).sort();
  for (const race of ["A", "B"]) assert.deepEqual(ids(state.race_entries, race), ids(crossed, race), `${race} er uroert`);
});

test("#4163: en RASK batch-RPC saetter ikke flaget", async () => {
  const { crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  state.race_entries = crossed.map((r) => ({ ...r }));
  const supabase = makeSupabase(state, { enforceDayInvariant: true, batchRpc: true });
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false });
  assert.equal(res.constraint_not_deferrable, false);
  assert.equal(res.failed_units, 0);
});

// ── #5693 (Sentry CYCLINGZONE-32, regression 24/9): to same-day-løb, samme pulje ──
// Prod-formen: et AI-hold i D4 med 19 aktive senior-ryttere (0 skadede) på en
// spilledag med TO senior-løb i SAMME pulje (Circuito del Porto kl. 10 UTC +
// Grand Prix du Morbihan Mineur kl. 16 UTC, begge game_day 29). Rod-årsag:
// batch-RPC'en (#3934) blev afvist (uanset hvorfor — #4163's skema-drift er kun
// ÉN mulig årsag), og fallback-loopets insert-før-delete rammer så #3420's
// rider-day-invariant for en rytter der flyttes mellem de to løb. Testen
// reproducerer EN GENUIN cross-enheds-flytning (begge løbs ønskede trup er byttet
// om, mirror #3934-mønsteret ovenfor) på en 19-rytters trup uden batch-RPC og
// beviser at sweepen nu (a) aldrig dobbeltbooker og (b) fylder BEGGE løb helt op.
test("#5693: to same-day-løb i samme pulje, 19-rytters AI-hold — sweep dobbeltbooker ikke og fylder begge løb", async () => {
  function seedSameDayScenario() {
    const state = emptyState();
    const seasonId = "season1";
    state.races = [
      { id: "CIRCUITO", season_id: seasonId, race_class: "Class2", league_division_id: 13, squad: "senior" },
      { id: "MORBIHAN", season_id: seasonId, race_class: "Class2", league_division_id: 13, squad: "senior" },
    ];
    // Begge løb er ÉN-etapes Class2 og deler PRÆCIS samme game_day (29) — den
    // faktiske prod-form (#5693), ikke blot et overlappende spænd.
    state.race_stage_schedule = [
      { race_id: "CIRCUITO", stage_number: 1, scheduled_at: "2026-09-26T10:00:00Z", game_day: 29 },
      { race_id: "MORBIHAN", stage_number: 1, scheduled_at: "2026-09-26T16:00:00Z", game_day: 29 },
    ];
    state.race_stage_profiles = [
      { race_id: "CIRCUITO", ...flatProfile(1) }, { race_id: "MORBIHAN", ...flatProfile(1) },
    ];
    // AI-hold (ingen bruger) — mirror Senty-enhedens 19 aktive senior-ryttere, 0 skadede.
    state.teams = [{ id: "ai1", is_ai: true, user_id: null, is_test_account: false, is_frozen: false, league_division_id: 13 }];
    seedTeamRiders(state, "ai1", 19);
    return { state, seasonId };
  }

  // Fang generatorens ønskede tildeling for begge løb (batch-RPC intakt), byt så
  // de to løbs trupper om — samme "crossedSeedFromDesired"-mønster som #3934-
  // testene ovenfor, blot med 19 ryttere og en AI-hold-facon i stedet for 8.
  const { state: seedState, seasonId } = seedSameDayScenario();
  await runRaceEntryGenerator({ supabase: makeSupabase(seedState), seasonId, dryRun: false });
  const pick = (raceId) => seedState.race_entries
    .filter((e) => e.race_id === raceId)
    .map((e) => ({ rider_id: e.rider_id, race_role: e.race_role }));
  const desiredCircuito = pick("CIRCUITO");
  const desiredMorbihan = pick("MORBIHAN");
  assert.equal(desiredCircuito.length, 6, "sanity: Circuito fyldes til selection-cap (6/6) fra 19 ledige");
  assert.equal(desiredMorbihan.length, 6, "sanity: Morbihan fyldes til selection-cap (6/6) fra 19 ledige");

  const { state, seasonId: seasonId2 } = seedSameDayScenario();
  state.race_entries = [
    ...desiredMorbihan.map((p) => ({
      race_id: "CIRCUITO", rider_id: p.rider_id, team_id: "ai1", race_role: p.race_role, is_auto_filled: true,
    })),
    ...desiredCircuito.map((p) => ({
      race_id: "MORBIHAN", rider_id: p.rider_id, team_id: "ai1", race_role: p.race_role, is_auto_filled: true,
    })),
  ];
  // Ingen batch-RPC (default) — day-invarianten håndhæves som DB-backstop, mirror
  // Sentry-enhedens rider-day-invariant-afvisning.
  const supabase = makeSupabase(state, { enforceDayInvariant: true });
  const res = await runRaceEntryGenerator({ supabase, seasonId: seasonId2, dryRun: false });

  assert.equal(res.failed_units, 0, `sweep burde have redet begge løb uden dobbeltbooking (fejl: ${res.errors.join("; ")})`);
  assert.equal(res.errors.length, 0, "ingen Sentry-capture — no_rider_double_booking blev aldrig forsøgt");

  const circuitoRiders = state.race_entries.filter((e) => e.race_id === "CIRCUITO").map((e) => e.rider_id);
  const morbihanRiders = state.race_entries.filter((e) => e.race_id === "MORBIHAN").map((e) => e.rider_id);
  assert.equal(circuitoRiders.length, 6, "Circuito fyldt helt (6/6)");
  assert.equal(morbihanRiders.length, 6, "Morbihan fyldt helt (6/6)");
  const circuitoSet = new Set(circuitoRiders);
  for (const rid of morbihanRiders) {
    assert.ok(!circuitoSet.has(rid), `${rid} dobbeltbooket i BEGGE same-day-løb (#5693)`);
  }
});

// ── #4201: assistant_selection_mode ──────────────────────────────────────────
// Fem spillere bad 24/8 om at faa auto-udtagelsen vendt om: assistenten skal
// udfylde det spilleren ikke naaede, ikke fylde alt paa forhaand. Tre tilstande
// (docs/ASSISTANT_RULES.md §1b) — og default SKAL vaere dagens adfaerd.
// Tiden injiceres via `now` (hard rule 16: ingen vaegur i tests).
const NEAR_START = "2026-07-10T12:00:00Z";
const FAR_START = "2026-07-25T12:00:00Z";

function seedModeScenario({ managerOptIn = true } = {}) {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "NEAR", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
    { id: "FAR", season_id: seasonId, race_class: "Class2", league_division_id: 1 },
  ];
  state.race_stage_schedule = [
    { race_id: "NEAR", stage_number: 1, scheduled_at: NEAR_START, game_day: 10 },
    { race_id: "FAR", stage_number: 1, scheduled_at: FAR_START, game_day: 25 },
  ];
  state.race_stage_profiles = [
    { race_id: "NEAR", ...flatProfile(1) }, { race_id: "FAR", ...flatProfile(1) },
  ];
  state.teams = [
    // AI-hold (ingen bruger) — skal fyldes i ALLE tilstande (#2622-bindingen).
    { id: "ai1", is_test_account: false, is_frozen: false, league_division_id: 1, user_id: null, assistant_autopick_enabled: true },
    // Manager-hold — det er DET tilstanden handler om.
    { id: "mgr", is_test_account: false, is_frozen: false, league_division_id: 1, user_id: "u1", assistant_autopick_enabled: managerOptIn },
  ];
  seedTeamRiders(state, "ai1", 8);
  seedTeamRiders(state, "mgr", 8);
  return { state, seasonId };
}

const entriesFor = (state, raceId, teamId) =>
  state.race_entries.filter((e) => e.race_id === raceId && e.team_id === teamId);

test('#4753 draining AI gets no new automatic entries', async () => {
  const { state, seasonId } = seedModeScenario();
  state.app_config = [{key:'ai_team_retire_enabled',value:'on'},{key:'ai_pool_retirement_v2_enabled',value:'on'}];
  Object.assign(state.teams[0], { is_ai:true, pending_removal_at:'2026-07-10T07:00:00Z' });
  await runRaceEntryGenerator({supabase:makeSupabase(state),seasonId,dryRun:false,now:Date.parse('2026-07-10T08:00:00Z')});
  assert.equal(state.race_entries.filter(e=>e.team_id==='ai1').length,0);
});

test('#4753 release gate off leaves automatic entry generation unchanged', async () => {
  const { state, seasonId } = seedModeScenario();
  state.app_config = [{key:'ai_team_retire_enabled',value:'on'}];
  Object.assign(state.teams[0], {is_ai:true,pending_removal_at:'2026-07-10T07:00:00Z'});
  await runRaceEntryGenerator({supabase:makeSupabase(state),seasonId,dryRun:false,now:Date.parse('2026-07-10T08:00:00Z')});
  assert.ok(state.race_entries.some(e=>e.team_id==='ai1'));
});

// #4959: draeningen er kun halvdelen af reglen. Holdet skal ogsaa koere de loeb det
// ALLEREDE er i faerdigt — det er dem der lukker inflight-vinduet og lader
// heal-sweepen nedlaegge holdet. Ville generatoren rydde eller omskrive dem, ville
// holdet aldrig naa at blive frit, og feltet i et koerende loeb ville aendre sig.
const DRAIN_FLAGS = [
  { key: 'ai_team_retire_enabled', value: 'on' },
  { key: 'ai_pool_retirement_v2_enabled', value: 'on' },
];

test('#4959 draining AI: eksisterende entries roeres ikke — holdet koerer sine loeb faerdigt', async () => {
  const { state, seasonId } = seedModeScenario();
  state.app_config = [...DRAIN_FLAGS];
  Object.assign(state.teams[0], { is_ai: true, pending_removal_at: '2026-07-10T07:00:00Z' });
  // NEAR er i gang (etape 1 koert); FAR er endnu ikke startet. Begge har allerede
  // et felt for ai1 — praecis tilstanden et markeret hold staar i.
  state.races[0].stages_completed = 1;
  for (const raceId of ['NEAR', 'FAR']) {
    for (const rider of ['ai1-r0', 'ai1-r1', 'ai1-r2', 'ai1-r3', 'ai1-r4', 'ai1-r5']) {
      state.race_entries.push({ race_id: raceId, rider_id: rider, team_id: 'ai1',
        race_role: 'helper', is_auto_filled: true });
    }
  }
  const before = state.race_entries.length;
  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: Date.parse('2026-07-10T08:00:00Z') });

  assert.equal(entriesFor(state, 'NEAR', 'ai1').length, 6, 'det igangvaerende felt staar uroert');
  assert.equal(entriesFor(state, 'FAR', 'ai1').length, 6, 'generatoren rydder ikke selv fremtidige entries');
  assert.ok(state.race_entries.length >= before, 'ingen af holdets raekker blev fjernet');
  assert.ok(
    !supabase.__calls.some((c) => c.table === 'race_entries' && (c.insert || c.delete || c.update)
      && JSON.stringify(c).includes('ai1')),
    'ingen skrivning mod det draenende hold',
  );
});

// Samme TOCTOU som i loebsstart-autofyldet: holdet var ikke markeret da trin 5 laeste
// holdene, men er det naar raekkerne skrives. DB-guarden afviser dem, og det ER det
// oenskede udfald - enheden skal springes over, ikke rapporteres som en fejlet enhed
// der fyrer en Sentry-alarm hvert tick.
test('#4959 generator: hold markeret midt i koerslen springes over, ikke fejlet', async () => {
  const { state, seasonId } = seedModeScenario();
  state.app_config = [...DRAIN_FLAGS];
  Object.assign(state.teams[0], { is_ai: true }); // endnu ikke markeret ved hold-laesningen
  const supabase = makeSupabase(state, {
    failUpsert: ({ table }) => (table === 'race_entries' ? 'AI team is draining: no new obligations' : null),
  });
  const result = await runRaceEntryGenerator({
    supabase, seasonId, dryRun: false, now: Date.parse('2026-07-10T08:00:00Z'),
  });
  assert.equal(result.failed_units, 0, 'en afvist draenende enhed er ikke en fejl');
  assert.deepEqual(result.errors, []);
  assert.equal(result.inserted, 0);
  assert.equal(state.race_entries.filter((e) => e.team_id === 'ai1').length, 0);
});

test('#4959 generator: andre skrivefejl taeller stadig som fejlede enheder', async () => {
  const { state, seasonId } = seedModeScenario();
  state.app_config = [...DRAIN_FLAGS];
  Object.assign(state.teams[0], { is_ai: true });
  const supabase = makeSupabase(state, {
    failUpsert: ({ table }) => (table === 'race_entries' ? 'some other database failure' : null),
  });
  const result = await runRaceEntryGenerator({
    supabase, seasonId, dryRun: false, now: Date.parse('2026-07-10T08:00:00Z'),
  });
  assert.ok(result.failed_units > 0);
  assert.ok(result.errors.length > 0);
});

// Sweepen er den vej generatoren faktisk koerer i prod (5-min-kadence, cron.js).
// Guarden sidder i generatoren, men den er intet vaerd hvis sweep-stien omgaar den,
// saa den koeres her ende-til-ende med den AEGTE generator og de aegte flag-laesninger.
test('#4959 sweep-stien: draining AI faar ingen nye entries, resten af puljen fyldes', async () => {
  const { state, seasonId } = seedModeScenario();
  state.seasons = [{ id: seasonId, number: 1, status: 'active' }];
  state.app_config = [...DRAIN_FLAGS, { key: 'auto_entry_generator_enabled', value: 'on' }];
  // ai2: kontrolholdet. Uden det kunne testen vaere groen fordi sweepen slet ikke koerte.
  state.teams.push({ id: 'ai2', is_ai: true, is_test_account: false, is_frozen: false,
    league_division_id: 1, user_id: null, assistant_autopick_enabled: true });
  seedTeamRiders(state, 'ai2', 8);
  Object.assign(state.teams[0], { is_ai: true, pending_removal_at: '2026-07-10T07:00:00Z' });

  const result = await runRaceEntryGeneratorSweep({ supabase: makeSupabase(state) });

  assert.equal(result.ran, true);
  assert.equal(result.seasonId, seasonId);
  assert.equal(state.race_entries.filter((e) => e.team_id === 'ai1').length, 0);
  assert.ok(state.race_entries.some((e) => e.team_id === 'ai2'), 'sweepen fyldte faktisk puljen');
});

test("#4201 proactive (default): manager-hold roeres ikke, AI-hold fyldes", async () => {
  const { state, seasonId } = seedModeScenario();
  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({
    supabase, seasonId, dryRun: false, now: Date.parse("2026-07-10T08:00:00Z"),
  });
  assert.equal(res.mode, "proactive", "default-tilstanden er proactive");
  assert.equal(entriesFor(state, "NEAR", "mgr").length, 0, "#4217: manager-hold aldrig proaktivt");
  assert.equal(entriesFor(state, "FAR", "mgr").length, 0);
  assert.ok(entriesFor(state, "NEAR", "ai1").length > 0, "AI-hold fyldt");
  assert.ok(entriesFor(state, "FAR", "ai1").length > 0);
});

test("#4201 late_fill: tom manager-trup fyldes INDEN for horisonten, ikke uden for", async () => {
  const { state, seasonId } = seedModeScenario();
  const supabase = makeSupabase(state);
  const res = await runRaceEntryGenerator({
    supabase, seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), // 4 timer foer NEAR, 15 dage foer FAR
  });
  assert.equal(res.mode, "late_fill");
  const near = entriesFor(state, "NEAR", "mgr");
  assert.equal(near.length, 6, "NEAR (om 4 timer) fyldt op til feltet");
  assert.ok(near.every((e) => e.is_auto_filled === true));
  assert.equal(entriesFor(state, "FAR", "mgr").length, 0, "FAR er uden for horisonten");
  assert.ok(entriesFor(state, "FAR", "ai1").length > 0, "AI-hold fyldes uanset horisont");
});

test("#4201 late_fill: uden for horisonten roeres manager-holdet slet ikke", async () => {
  const { state, seasonId } = seedModeScenario();
  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({
    supabase, seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-07T12:00:00Z"), // 3 doegn foer NEAR
  });
  assert.equal(entriesFor(state, "NEAR", "mgr").length, 0);
  assert.equal(entriesFor(state, "FAR", "mgr").length, 0);
});

test("#4201 late_fill: en trup der ALLEREDE har raekker roeres ikke (heller ikke delvis)", async () => {
  const { state, seasonId } = seedModeScenario();
  // Spilleren har selv sat 2 ryttere — assistenten udfylder kun det HELT tomme.
  state.race_entries = [
    { race_id: "NEAR", rider_id: "mgr-r0", team_id: "mgr", race_role: "captain", is_auto_filled: false },
    { race_id: "NEAR", rider_id: "mgr-r1", team_id: "mgr", race_role: "helper", is_auto_filled: false },
  ];
  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({
    supabase, seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"),
  });
  const near = entriesFor(state, "NEAR", "mgr");
  assert.equal(near.length, 2, "ingen top-up: spillerens 2 raekker staar uroerte");
  assert.equal(near.filter((e) => e.is_auto_filled === true).length, 0, "ingen auto-raekker tilfoejet");
});

test("#4201 late_fill: 'Ryd dag/alt' vinder ogsaa inde i horisonten", async () => {
  const { state, seasonId } = seedModeScenario();
  state.race_entry_clears = [{ race_id: "NEAR", team_id: "mgr" }];
  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({
    supabase, seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"),
  });
  assert.equal(entriesFor(state, "NEAR", "mgr").length, 0, "gate 3: ryddet forbliver ryddet");
});

test("#4201 opt_in: kun hold der selv har slaaet assistenten til", async () => {
  const off = seedModeScenario({ managerOptIn: false });
  await runRaceEntryGenerator({
    supabase: makeSupabase(off.state), seasonId: off.seasonId, dryRun: false,
    mode: "opt_in", now: Date.parse("2026-07-10T08:00:00Z"),
  });
  assert.equal(entriesFor(off.state, "NEAR", "mgr").length, 0, "fravalgt hold roeres ikke");
  assert.ok(entriesFor(off.state, "NEAR", "ai1").length > 0, "AI-hold fyldes stadig");

  const on = seedModeScenario({ managerOptIn: true });
  const res = await runRaceEntryGenerator({
    supabase: makeSupabase(on.state), seasonId: on.seasonId, dryRun: false,
    mode: "opt_in", now: Date.parse("2026-07-10T08:00:00Z"),
  });
  assert.equal(res.mode, "opt_in");
  assert.equal(entriesFor(on.state, "NEAR", "mgr").length, 6, "tilvalgt hold fyldes");
  assert.equal(entriesFor(on.state, "FAR", "mgr").length, 6, "…ogsaa uden for en horisont");
});

test("#4201: ukendt tilstand falder fail-safe tilbage til proactive", async () => {
  const { state, seasonId } = seedModeScenario();
  const res = await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "vend-den-om",
    now: Date.parse("2026-07-10T08:00:00Z"),
  });
  assert.equal(res.mode, "proactive");
  assert.equal(entriesFor(state, "NEAR", "mgr").length, 0);
});

// ── #4759: "assistenten udtog dit hold"-notifikationen ──────────────────────
// Dækker begge stier runRaceEntryGenerator selv kan nå (late_fill + opt_in).
// Sen redningens sti (raceRunner.fillMissingTeamEntries) har sine egne tests
// i raceRunnerAutofill.test.js.
function notifyCalls(calls) {
  return calls.filter((c) => c.raceId && c.teamId);
}

test("#4759 late_fill: notificerer mgr for NEAR (fyldt fra tomt), ikke for FAR (uden for horisont)", async () => {
  const { state, seasonId } = seedModeScenario();
  const calls = [];
  const notify = async ({ teamId, raceId }) => { calls.push({ teamId, raceId }); return { delivered: true }; };
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), notify,
  });
  assert.deepEqual(notifyCalls(calls), [{ teamId: "mgr", raceId: "NEAR" }], "kun NEAR, kun mgr");
});

test("#4759 late_fill: ingen notifikation til AI-hold, selvom det ogsaa fyldes", async () => {
  const { state, seasonId } = seedModeScenario();
  const calls = [];
  const notify = async ({ teamId, raceId }) => { calls.push({ teamId, raceId }); return { delivered: true }; };
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), notify,
  });
  assert.ok(entriesFor(state, "NEAR", "ai1").length > 0, "AI-holdet blev rent faktisk ogsaa fyldt");
  assert.ok(!calls.some((c) => c.teamId === "ai1"), "AI-hold faar aldrig denne notifikation");
});

test("#4759 late_fill: en enhed manageren allerede havde en udtagelse i (manuel) notificerer ALDRIG", async () => {
  const { state, seasonId } = seedModeScenario();
  state.race_entries = [
    { race_id: "NEAR", rider_id: "mgr-r0", team_id: "mgr", race_role: "captain", is_auto_filled: false },
    { race_id: "NEAR", rider_id: "mgr-r1", team_id: "mgr", race_role: "helper", is_auto_filled: false },
  ];
  const calls = [];
  const notify = async ({ teamId, raceId }) => { calls.push({ teamId, raceId }); return { delivered: true }; };
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), notify,
  });
  assert.deepEqual(calls, [], "manageren havde selv 2 raekker inde — assistenten roerer ikke, og der er intet at notificere om");
});

test("#4759 opt_in: notificerer mgr for BÅDE NEAR og FAR (én besked pr. loeb)", async () => {
  const { state, seasonId } = seedModeScenario({ managerOptIn: true });
  const calls = [];
  const notify = async ({ teamId, raceId }) => { calls.push({ teamId, raceId }); return { delivered: true }; };
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "opt_in",
    now: Date.parse("2026-07-10T08:00:00Z"), notify,
  });
  const mgrCalls = notifyCalls(calls).filter((c) => c.teamId === "mgr").map((c) => c.raceId).sort();
  assert.deepEqual(mgrCalls, ["FAR", "NEAR"], "to loeb, to separate beskeder — ikke én pr. hold");
});

test("#4759 opt_in: hold med en DELVIS manuel udtagelse (top-up) notificerer IKKE for det loeb — kun det uroerte", async () => {
  // #4759 punkt 2: "aldrig naar manageren selv havde en udtagelse" gaelder ogsaa
  // top-up-grenen (kun opt_in kan naa den for et menneske-hold — late_fill
  // blokerer hele enheden saa snart der findes NOGEN raekker, se lateFillBlocked).
  const { state, seasonId } = seedModeScenario({ managerOptIn: true });
  state.race_entries = [
    { race_id: "NEAR", rider_id: "mgr-r0", team_id: "mgr", race_role: "captain", is_auto_filled: false },
    { race_id: "NEAR", rider_id: "mgr-r1", team_id: "mgr", race_role: "helper", is_auto_filled: false },
  ];
  const calls = [];
  const notify = async ({ teamId, raceId }) => { calls.push({ teamId, raceId }); return { delivered: true }; };
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "opt_in",
    now: Date.parse("2026-07-10T08:00:00Z"), notify,
  });
  assert.ok(entriesFor(state, "NEAR", "mgr").length > 2, "toppet op — assistenten rørte enheden");
  const mgrCalls = notifyCalls(calls).filter((c) => c.teamId === "mgr").map((c) => c.raceId);
  assert.deepEqual(mgrCalls, ["FAR"], "NEAR havde en manuel udtagelse (top-up) — kun FAR (helt uroert) notificerer");
});

test("#4759 opt_in: fravalgt hold (assistant_autopick_enabled=false) faar ingen notifikation", async () => {
  const { state, seasonId } = seedModeScenario({ managerOptIn: false });
  const calls = [];
  const notify = async (args) => { calls.push(args); return { delivered: true }; };
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "opt_in",
    now: Date.parse("2026-07-10T08:00:00Z"), notify,
  });
  assert.deepEqual(calls, [], "holdet er ikke tilvalgt — roeres slet ikke, saa ingen besked");
});

test("#4759: proactive (default) notificerer aldrig et manager-hold (naar aldrig hertil)", async () => {
  const { state, seasonId } = seedModeScenario();
  const calls = [];
  const notify = async (args) => { calls.push(args); return { delivered: true }; };
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, notify,
    now: Date.parse("2026-07-10T08:00:00Z"),
  });
  assert.deepEqual(calls, [], "#4217: proaktiv sweep roerer aldrig et menneske-hold");
});

test("#4759: dry-run sender aldrig en notifikation", async () => {
  const { state, seasonId } = seedModeScenario();
  const calls = [];
  const notify = async (args) => { calls.push(args); return { delivered: true }; };
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: true, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), notify,
  });
  assert.deepEqual(calls, [], "dry-run skriver intet, saa der er intet at notificere om");
});

test("#4759: idempotent ved genkoersel — anden koersel for samme (loeb,hold) notificerer IKKE igen", async () => {
  const { state, seasonId } = seedModeScenario();
  const calls = [];
  const notify = async ({ teamId, raceId }) => { calls.push({ teamId, raceId }); return { delivered: true }; };
  const args = {
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), notify,
  };
  await runRaceEntryGenerator(args);
  await runRaceEntryGenerator(args); // samme kørsel igen — enheden har nu 6 rækker, ikke længere "helt tom"
  assert.equal(notifyCalls(calls).length, 1, "kun ÉN besked pr. (loeb,hold) på tværs af to kørsler");
});

// Verificerer den FAKTISKE notifikations-payload (ikke en injiceret stub) mod
// den regenererede backendMessages-bundle, inkl. et rigtigt insert i "notifications".
test("#4759: notifyAssistantFilledSquad (default) skriver en rigtig assistant_filled_squad-raekke", async () => {
  const { state, seasonId } = seedModeScenario();
  state.races[0].name = "Testløbet Rundt om Fjeldet";
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"),
  });
  const rows = state.notifications || [];
  assert.equal(rows.length, 1, "netop én notifikation blev skrevet");
  assert.equal(rows[0].type, "assistant_filled_squad");
  assert.equal(rows[0].user_id, "u1", "mgr's ejer (user_id) modtager beskeden, ikke team_id");
  assert.equal(rows[0].related_id, "NEAR");
  assert.match(rows[0].message, /Testløbet Rundt om Fjeldet/);
  assert.match(rows[0].message, /no selection in/i);
});

// CodeRabbit-fund (denne PR): applyUnitDiff's upsert bruger ignoreDuplicates
// (ON CONFLICT (race_id, rider_id) DO NOTHING) — en GHOST-residual under et
// ANDET hold kan stille springe et pick over. Uden et verificeret genlæs FØR
// notifikationen kunne "assistenten udtog dit hold" fyres for en enhed der
// reelt endte tom.
test("#4759 CodeRabbit-fund: ghost-residual under et ANDET hold optager PK'en for HVER ønsket rytter -> enheden ender reelt tom -> INGEN notifikation", async () => {
  const { state, seasonId } = seedModeScenario();
  // Alle 8 af mgr's egne kandidat-ryttere har allerede en race_entries-række i
  // NEAR under et fremmed hold ("ghost") — uanset hvilke 6 autopick vælger,
  // rammer upsertens PK-kollision (race_id, rider_id) dem alle.
  state.race_entries = Array.from({ length: 8 }, (_, i) => ({
    race_id: "NEAR", rider_id: `mgr-r${i}`, team_id: "ghost-team", race_role: "helper", is_auto_filled: true,
  }));
  const calls = [];
  const notify = async (args) => { calls.push(args); return { delivered: true }; };
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), notify,
  });
  const mgrRows = state.race_entries.filter((e) => e.race_id === "NEAR" && e.team_id === "mgr");
  assert.equal(mgrRows.length, 0, "sanity: mgr's enhed endte rent faktisk tom (alle picks ghost-kolliderede)");
  assert.deepEqual(calls, [], "ingen besked om en trup der i virkeligheden aldrig blev fyldt");
});

// ── #5246 rettelse 23/9 (c): eksplicit kilde pr. skrevet raekke ─────────────────────
// AI-holdenes raekker maa ikke ende som late_fill (det var triggerens default foer
// rettelsen). Menneskehold faar den EFFEKTIVE tilstand som kilde.

const noNotify = async () => ({ delivered: true });

test("#5246 (c) late_fill: menneskeholdets raekker faar kilden late_fill, AI-holdets ai_generator", async () => {
  const { state, seasonId } = seedModeScenario();
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), notify: noNotify,
  });
  const mgr = entriesFor(state, "NEAR", "mgr");
  const ai = state.race_entries.filter((e) => e.team_id === "ai1");
  assert.ok(mgr.length > 0 && ai.length > 0, "sanity: begge hold fyldt");
  assert.ok(mgr.every((e) => e.auto_filled_source === "late_fill"));
  assert.ok(ai.every((e) => e.auto_filled_source === "ai_generator"), "AI-hold er ALDRIG late_fill");
});

test("#5246 (c) proactive (saesonskifte/admin/sweep-default): AI-holdets raekker er ai_generator", async () => {
  const { state, seasonId } = seedModeScenario();
  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false, now: Date.parse("2026-07-10T08:00:00Z") });
  const ai = state.race_entries.filter((e) => e.team_id === "ai1");
  assert.ok(ai.length > 0);
  assert.ok(ai.every((e) => e.auto_filled_source === "ai_generator"));
});

test("#5246 (c) opt_in: et menneskehold der har sagt ja faar kilden opt_in (ikke late_fill)", async () => {
  const { state, seasonId } = seedModeScenario({ managerOptIn: true });
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "opt_in",
    now: Date.parse("2026-07-10T08:00:00Z"), notify: noNotify,
  });
  const mgr = state.race_entries.filter((e) => e.team_id === "mgr");
  assert.ok(mgr.length > 0, "sanity: opt_in fyldte menneskeholdet");
  assert.ok(mgr.every((e) => e.auto_filled_source === "opt_in"));
});

test("#5246 (c) batch-RPC-vejen: hver ny raekke i p_units.inserts baerer holdets kilde", async () => {
  const { state, seasonId } = seedModeScenario();
  const supabase = makeSupabase(state, { batchRpc: true });
  await runRaceEntryGenerator({
    supabase, seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), notify: noNotify,
  });
  const rpcCalls = supabase.__calls.filter((c) => c.rpc === "apply_race_entry_unit_batch");
  assert.ok(rpcCalls.length >= 2, "sanity: en batch pr. hold");
  for (const call of rpcCalls) {
    const expected = call.args.p_team_id === "mgr" ? "late_fill" : "ai_generator";
    const inserts = call.args.p_units.flatMap((u) => u.inserts);
    assert.ok(inserts.length > 0);
    assert.ok(inserts.every((i) => i.auto_filled_source === expected), `hold ${call.args.p_team_id}: ${expected}`);
  }
});

// ── #5246 rettelse 23/9 (d): teams_written = hold der FAKTISK fik nye raekker ────────

test("#5246 (d) teams_written taeller kun hold med nye raekker; en gentaget koersel skriver intet → 0", async () => {
  const { state, seasonId } = seedModeScenario();
  const supabase = makeSupabase(state);
  const args = {
    supabase, seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), notify: noNotify,
  };
  const first = await runRaceEntryGenerator(args);
  assert.equal(first.teams_written, 2, "mgr (NEAR) + ai1 fik nye raekker");
  const second = await runRaceEntryGenerator(args);
  assert.ok(second.teams > 0, "sanity: holdene behandles stadig");
  assert.equal(second.inserted, 0, "sanity: idempotent, intet nyt at skrive");
  assert.equal(second.teams_written, 0, "behandlet men intet skrevet taeller ikke som fyldt");
});

test("#5246 (d) teams_written via batch-RPC-vejen", async () => {
  const { state, seasonId } = seedModeScenario();
  const res = await runRaceEntryGenerator({
    supabase: makeSupabase(state, { batchRpc: true }), seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), notify: noNotify,
  });
  assert.equal(res.teams_written, 2);
});

test("#5246 (d) ingen loeb i saesonen → teams_written 0 og inserted 0 i det tidlige svar", async () => {
  const state = emptyState();
  const res = await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId: "none", dryRun: false });
  assert.equal(res.teams_written, 0);
  assert.equal(res.inserted, 0);
});

// ── #5246 rettelse 23/9 (a): deploy-vinduet foer migrationen ─────────────────────────
// Backend deployes ca. 3 min foer auto-migrate.yml tilfoejer kolonnen. PostgREST svarer
// PGRST204 paa et ukendt felt; per-enheds-upserten skal da skrive uden kilden.

function withMissingSourceColumn(supabase) {
  let rejected = 0;
  return {
    ...supabase,
    get rejected() { return rejected; },
    // #9504: per-enheds-indsaetningen gaar nu gennem RPC'en; uden kolonnen afvises den ogsaa (42703).
    rpc(name, params) {
      const withSource = (params?.p_units || []).some((u) => (u.inserts || []).some((i) => "auto_filled_source" in i));
      if (name === "apply_race_entry_unit_batch" && withSource) {
        rejected += 1;
        return Promise.resolve({
          data: null, error: { code: "42703", message: 'column "auto_filled_source" of relation "race_entries" does not exist' },
        });
      }
      return supabase.rpc(name, params);
    },
    from(table) {
      const b = supabase.from(table);
      if (table !== "race_entries") return b;
      const origUpsert = b.upsert.bind(b);
      b.upsert = (rows, opts) => {
        if (rows.some((r) => "auto_filled_source" in r)) {
          rejected += 1;
          return Promise.resolve({
            error: { code: "PGRST204", message: "Could not find the 'auto_filled_source' column of 'race_entries' in the schema cache" },
          });
        }
        return origUpsert(rows, opts);
      };
      return b;
    },
  };
}

test("#5246 (a) kolonnen findes ikke endnu (PGRST204) → raekkerne skrives uden kilde, ingen fejlet enhed", async () => {
  const { state, seasonId } = seedModeScenario();
  const supabase = withMissingSourceColumn(makeSupabase(state));
  const res = await runRaceEntryGenerator({
    supabase, seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T08:00:00Z"), notify: noNotify,
  });
  assert.ok(supabase.rejected > 0, "sanity: foerste forsoeg ramte den manglende kolonne");
  assert.equal(res.failed_units, 0);
  assert.ok(res.inserted > 0);
  assert.ok(entriesFor(state, "NEAR", "mgr").length > 0, "late-fill skete alligevel");
  assert.ok(state.race_entries.every((e) => !("auto_filled_source" in e)), "skrevet uden feltet");
});

// ── #5645 (Y4): trup-bevidst generator ─────────────────────────────────────────
// Et hold har én pulje pr. trup. Et U23-løb (races.squad = 'u23') skal fyldes med
// holdets U23-ryttere fra holdets U23-pulje, aldrig seniorer, og et hold uden U23-
// pulje er ikke i feltet. Juniorløb: kun sæsonalder >= 17.
function seedSquadRiders(state, teamId, squad, count, { birthdate = null } = {}) {
  for (let i = 0; i < count; i++) {
    const id = `${teamId}-${squad}${i}`;
    state.riders.push({ id, team_id: teamId, squad, is_academy: true, is_retired: false, birthdate });
    state.rider_derived_abilities.push({ rider_id: id, ...ab(90 - i * 3) });
    state.rider_condition.push({ rider_id: id, fatigue: 0 });
  }
}

function youthGeneratorState() {
  const state = emptyState();
  state.seasons = [{ id: "season1", number: 4 }];
  state.races = [
    { id: "S", season_id: "season1", race_class: "Class2", league_division_id: 1, squad: "senior" },
    { id: "U", season_id: "season1", race_class: "Class2", league_division_id: 10, squad: "u23" },
  ];
  state.race_stage_schedule = [
    { race_id: "S", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z", game_day: 5 },
    { race_id: "U", stage_number: 1, scheduled_at: "2026-07-01T12:00:00Z", game_day: 5 },
  ];
  state.race_stage_profiles = [{ race_id: "S", ...flatProfile(1) }, { race_id: "U", ...flatProfile(1) }];
  state.teams = [
    { id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1, u23_league_division_id: 10 },
    // t2 har ingen U23-pulje (null) → aldrig i et U23-felt.
    { id: "t2", is_test_account: false, is_frozen: false, league_division_id: 1, u23_league_division_id: null },
  ];
  for (const t of ["t1", "t2"]) {
    seedTeamRiders(state, t, 8);
    // #6964: sæsonalder 21 i S4 (referenceår 2029) — inden for U23-grænsen.
    seedSquadRiders(state, t, "u23", 7, { birthdate: "2008-05-01" });
  }
  return state;
}

test("#5645 generator: U23-løb får kun U23-ryttere fra hold i løbets U23-pulje, aldrig seniorer", async () => {
  const state = youthGeneratorState();
  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId: "season1", dryRun: false });

  const riderById = new Map(state.riders.map((r) => [r.id, r]));
  const uEntries = state.race_entries.filter((e) => e.race_id === "U");
  assert.ok(uEntries.length > 0, "U23-løbet fik et felt");
  for (const e of uEntries) {
    assert.equal(e.team_id, "t1", "kun holdet med U23-pulje 10 er i feltet");
    assert.equal(riderById.get(e.rider_id).squad, "u23", `${e.rider_id} er ikke en U23-rytter`);
  }
  const sEntries = state.race_entries.filter((e) => e.race_id === "S");
  assert.ok(sEntries.length > 0, "seniorløbet fik stadig sit felt");
  for (const e of sEntries) {
    assert.equal(riderById.get(e.rider_id).squad ?? "senior", "senior", `${e.rider_id} (ungdom) kom i seniorløbet`);
  }
  assert.deepEqual([...new Set(sEntries.map((e) => e.team_id))].sort(), ["t1", "t2"]);
});

test("#5645 (ejer 24/9): juniorløb udtager 16-årige — ingen separat aldersgate ud over trup-medlemskab", async () => {
  const state = emptyState();
  state.seasons = [{ id: "season1", number: 4 }];
  state.races = [{ id: "J", season_id: "season1", race_class: "Class2", league_division_id: 20, squad: "junior" }];
  state.race_stage_schedule = [{ race_id: "J", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z", game_day: 5 }];
  state.race_stage_profiles = [{ race_id: "J", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1, junior_league_division_id: 20 }];
  seedTeamRiders(state, "t1", 8);
  // De 16-årige er de STÆRKESTE (seedes først med højeste evner) — de skal derfor
  // være dem udtagelsen vælger nu, hvor der ikke er nogen aldersgate.
  for (let i = 0; i < 3; i++) {
    const id = `t1-j16-${i}`;
    state.riders.push({ id, team_id: "t1", squad: "junior", is_academy: true, is_retired: false, birthdate: "2013-05-01" });
    state.rider_derived_abilities.push({ rider_id: id, ...ab(99) });
    state.rider_condition.push({ rider_id: id, fatigue: 0 });
  }
  seedSquadRiders(state, "t1", "junior", 7, { birthdate: "2012-05-01" });

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId: "season1", dryRun: false });

  const jEntries = state.race_entries.filter((e) => e.race_id === "J");
  assert.ok(jEntries.length > 0, "juniorløbet fik et felt");
  assert.ok(jEntries.some((e) => e.rider_id.startsWith("t1-j16-")), "16-årig blev udtaget (ejer 24/9)");
});

// #6964 (ejer 20/10): alder afgør ungdomsløb. S4 = referenceår 2029: junior ≤ 18.
test("#6964 generator: en for gammel rytter i juniortruppen auto-udtages aldrig; 18-årig (grænsen) gør", async () => {
  const state = emptyState();
  state.seasons = [{ id: "season1", number: 4 }];
  state.races = [{ id: "J", season_id: "season1", race_class: "Class2", league_division_id: 20, squad: "junior" }];
  state.race_stage_schedule = [{ race_id: "J", stage_number: 1, scheduled_at: "2026-07-01T10:00:00Z", game_day: 5 }];
  state.race_stage_profiles = [{ race_id: "J", ...flatProfile(1) }];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1, junior_league_division_id: 20 }];
  seedTeamRiders(state, "t1", 8);
  // De 19-årige (afventer oprykning) er de stærkeste — en alders-blind udtagelse ville vælge dem.
  for (let i = 0; i < 3; i++) {
    const id = `t1-j19-${i}`;
    state.riders.push({ id, team_id: "t1", squad: "junior", is_academy: true, is_retired: false, birthdate: "2010-05-01" });
    state.rider_derived_abilities.push({ rider_id: id, ...ab(99) });
    state.rider_condition.push({ rider_id: id, fatigue: 0 });
  }
  seedSquadRiders(state, "t1", "junior", 7, { birthdate: "2011-12-31" });

  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId: "season1", dryRun: false });

  const jRiders = state.race_entries.filter((e) => e.race_id === "J").map((e) => e.rider_id);
  assert.ok(jRiders.length > 0, "juniorløbet fik et felt");
  assert.ok(!jRiders.some((id) => id.startsWith("t1-j19-")), "19-årig auto-udtaget til juniorløb");
  assert.ok(jRiders.every((id) => id.startsWith("t1-junior")), "kun 18-årige (grænsen) i feltet");
});

test("#6964 generator: en eksisterende auto-række for en for gammel rytter diffes ud", async () => {
  const state = youthGeneratorState();
  state.riders.push({ id: "t1-u23old", team_id: "t1", squad: "u23", is_academy: true, is_retired: false, birthdate: "2006-05-01" });
  state.rider_derived_abilities.push({ rider_id: "t1-u23old", ...ab(99) });
  state.rider_condition.push({ rider_id: "t1-u23old", fatigue: 0 });
  state.race_entries = [{ race_id: "U", rider_id: "t1-u23old", team_id: "t1", race_role: "captain", is_auto_filled: true }];

  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId: "season1", dryRun: false });

  const uRiders = state.race_entries.filter((e) => e.race_id === "U").map((e) => e.rider_id);
  assert.ok(uRiders.length > 0, "U23-løbet fik et felt");
  assert.ok(!uRiders.includes("t1-u23old"), "23-årig står stadig i U23-løbet");
});

test("#5645 generator (risiko 7): en rytter med en manuel seniorentry samme løbsdag udtages ikke til U23-løbet", async () => {
  const state = youthGeneratorState();
  // t1-u23x0 blev udtaget manuelt til seniorløbet S og derefter flyttet til U23-truppen.
  state.race_entries = [
    { race_id: "S", rider_id: "t1-u23x0", team_id: "t1", race_role: "helper", is_auto_filled: false },
  ];
  state.riders.push({ id: "t1-u23x0", team_id: "t1", squad: "u23", is_academy: true, is_retired: false, birthdate: "2008-05-01" });
  state.rider_derived_abilities.push({ rider_id: "t1-u23x0", ...ab(99) });
  state.rider_condition.push({ rider_id: "t1-u23x0", fatigue: 0 });

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({ supabase, seasonId: "season1", dryRun: false });

  const uRiders = state.race_entries.filter((e) => e.race_id === "U").map((e) => e.rider_id);
  assert.ok(uRiders.length > 0, "U23-løbet fik et felt");
  assert.ok(!uRiders.includes("t1-u23x0"), "rytteren er bundet af seniorløbet samme løbsdag");
});

// #5843 (ejer-regel 28/9): et løb bruger KUN ryttere fra løbets trup. Late-fill
// (assistenten fylder et menneskeholds tomme trup kort før start) må aldrig lægge
// en seniorrytter i et U23-løb, heller ikke når holdet ingen U23-ryttere har.
test("#5843 late_fill: managerhold uden U23-ryttere får ingen U23-entries, og seniorer havner aldrig i U23-løbet", async () => {
  const state = youthGeneratorState();
  state.teams = state.teams.map((t) => ({ ...t, user_id: `user-${t.id}` }));
  // t1 har KUN seniorer (U23-truppen tømt), t2 har begge trupper men ingen U23-pulje.
  state.riders = state.riders.filter((r) => !(r.team_id === "t1" && r.squad === "u23"));

  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({
    supabase, seasonId: "season1", dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-01T06:00:00Z"),
  });

  const riderById = new Map(state.riders.map((r) => [r.id, r]));
  const uEntries = state.race_entries.filter((e) => e.race_id === "U");
  assert.equal(uEntries.length, 0, "ingen U23-ryttere i puljen → U23-løbet får ingen late-fill");
  for (const e of state.race_entries) {
    const race = state.races.find((r) => r.id === e.race_id);
    assert.equal(riderById.get(e.rider_id).squad ?? "senior", race.squad, `${e.rider_id} står i et ${race.squad}-løb`);
  }
});

test("#5843 late_fill: managerhold med U23-trup får kun U23-ryttere i U23-løbet", async () => {
  const state = youthGeneratorState();
  state.teams = state.teams.map((t) => ({ ...t, user_id: `user-${t.id}` }));
  const supabase = makeSupabase(state);
  await runRaceEntryGenerator({
    supabase, seasonId: "season1", dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-01T06:00:00Z"),
  });
  const riderById = new Map(state.riders.map((r) => [r.id, r]));
  const uEntries = state.race_entries.filter((e) => e.race_id === "U");
  assert.ok(uEntries.length > 0, "late-fill udtog U23-truppen");
  for (const e of state.race_entries) {
    const race = state.races.find((r) => r.id === e.race_id);
    assert.equal(riderById.get(e.rider_id).squad ?? "senior", race.squad, `${e.rider_id} står i et ${race.squad}-løb`);
  }
});

// #5944: en U23-trup sat til "Train only" udtages aldrig af sweepen; seniorløbet og
// andre hold er uændrede.
test("#5944 generator: Train only-trup udtages ikke til U23-løbet, seniorløbet er uændret", async () => {
  const state = youthGeneratorState();
  state.team_youth_race_opt_outs = [{ team_id: "t1", squad: "u23" }];
  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId: "season1", dryRun: false });
  assert.equal(state.race_entries.filter((e) => e.race_id === "U").length, 0, "U23-truppen er sat til Train only");
  const sTeams = [...new Set(state.race_entries.filter((e) => e.race_id === "S").map((e) => e.team_id))].sort();
  assert.deepEqual(sTeams, ["t1", "t2"], "seniorer er upåvirkede");
});

// #8931: et parkeret hold med en hængende U23-FK må ikke late-fyldes ind i U23-løbet;
// seniorsiden og de aktive hold er uændrede.
test("#8931 generator: parkeret hold med gammel U23-FK får ingen U23-entries (late_fill)", async () => {
  const state = youthGeneratorState();
  state.teams = state.teams.map((t) => ({ ...t, user_id: `user-${t.id}`, u23_league_division_id: 10 }));
  state.teams.find((t) => t.id === "t2").parked_at = "2026-06-01T00:00:00Z";
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId: "season1", dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-01T06:00:00Z"),
  });
  const uTeams = [...new Set(state.race_entries.filter((e) => e.race_id === "U").map((e) => e.team_id))];
  assert.deepEqual(uTeams, ["t1"], "kun det aktive hold står i U23-løbet");
});

test("#6680 (Codex P2): a live run clears the calendar cache, a dry run does not", async () => {
  const { getCacheStats, __testing__ } = await import("./responseCache.js");
  __testing__.setMaxEntries("calendar", 100); // the bucket exists once the calendar route has served
  const before = getCacheStats().invalidations;
  await runRaceEntryGenerator({ supabase: makeSupabase(transferredRiderScenario({ spent: false })), seasonId: "season1", dryRun: true, now: new Date("2026-10-02T06:00:00Z") });
  assert.equal(getCacheStats().invalidations, before, "dry run leaves the cache");
  await runRaceEntryGenerator({ supabase: makeSupabase(transferredRiderScenario({ spent: false })), seasonId: "season1", dryRun: false, now: new Date("2026-10-02T06:00:00Z") });
  assert.equal(getCacheStats().invalidations, before + 1, "live run invalidates the calendar namespace");
});

// #7389 (Volta Algarvia 30/10, CYCLINGZONE-55): løbet startede MIDT i tick'et — efter
// generatorens startedRaceIds var læst. Batch-RPC'en afviste korrekt med
// sweep_race_lineup_frozen, men per-enheds-fallbacken skrev alligevel og udskiftede
// 102 ryttere i et igangværende etapeløb. Fallbacken skal genlæse løbene og lade
// de frosne enheder være.
test("#7389/#8115: løb der starter midt i tick'et røres ikke af per-enheds-fallbacken", async () => {
  const { desiredA, desiredB, crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  for (const r of state.races) Object.assign(r, { status: "scheduled", stages_completed: 0 });
  state.race_entries = crossed.map((r) => ({ ...r }));
  const before = (raceId) => crossed.filter((e) => e.race_id === raceId).map((e) => e.rider_id).sort();
  const supabase = makeSupabase(state, { batchRpc: true });
  const realRpc = supabase.rpc.bind(supabase);
  supabase.rpc = (name, params) => {
    // Løb A går i gang lige før batchen skrives (TOCTOU mod tick-starten).
    const raceA = state.races.find((r) => r.id === "A");
    raceA.stages_completed = 1;
    raceA.status = "active";
    return realRpc(name, params);
  };
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: SWAP_SCENARIO_NOW });
  const ids = (raceId) => state.race_entries.filter((e) => e.race_id === raceId).map((e) => e.rider_id).sort();
  assert.deepEqual(ids("A"), before("A"), "det startede løbs felt er uændret");
  assert.equal(res.failed_units, 0, "a confirmed frozen unit is not an alarm-worthy failure");
  // #9506 kontrol 6: B fodrer det frosne A (krydsflytning), så B springes også over og røres ikke.
  assert.deepEqual(ids("B"), before("B"), "kilden til det frosne løb er uændret");
  assert.equal(res.skipped, 2, "the frozen unit and the unit feeding it are counted as skipped");
  assert.deepEqual(res.errors, [], "the frozen unit does not occupy the error sample");
  assert.ok(desiredA.length && desiredB.length);
});

// #9504: manageren rydder løb A efter tick-starten. Afvises batchen, skriver fallbacken uden
// RPC'ens holdlås og mærke-tjek; den skal genlæse mærkerne og lade det ryddede løb være.
test("#9504: et løb, der ryddes midt i tick'et, røres ikke af per-enheds-fallbacken", async () => {
  const { crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  state.race_entries = crossed.map((r) => ({ ...r }));
  const before = (raceId) => crossed.filter((e) => e.race_id === raceId).map((e) => e.rider_id).sort();
  const supabase = makeSupabase(state, { batchRpc: true });
  const realRpc = supabase.rpc.bind(supabase);
  supabase.rpc = async (name, params) => {
    if (!params?.p_units?.length) return realRpc(name, params); // versionsprøven (#9506 kontrol 6)
    state.race_entry_clears.push({ race_id: "A", team_id: "t1" }); // ryddet efter læsningen
    return { data: null, error: { message: "sweep_rider_bound" } };
  };
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: SWAP_SCENARIO_NOW });
  const ids = (raceId) => state.race_entries.filter((e) => e.race_id === raceId).map((e) => e.rider_id).sort();
  assert.deepEqual(ids("A"), before("A"), "det ryddede løb får ingen nye ryttere");
  assert.ok(res.skipped >= 1, "det ryddede løb tælles som sprunget over");
});

// #9504 (kontrol 2/5): rydningen lander EFTER fallbackens genlæsning af mærkerne, lige før
// skrivningen. Krydsflytningen A<->B skrives som EEN batch under holdlåsen; RPC'en springer det
// ryddede A over og afviser hele flytningen, så kilden B ikke røres (heller ikke kaptajnen).
// Før: B blev forudslettet, og genskabelsen kunne blokeres af kaptajnindekset.
test("#9504: ryddes målet lige før flytningens skrivning, røres kilden ikke (heller ikke kaptajnen)", async () => {
  const { crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  state.race_entries = crossed.map((r) => ({ ...r }));
  const rowsOf = (rows) => rows.map((e) => `${e.race_id}|${e.rider_id}|${e.race_role}`).sort();
  assert.ok(crossed.some((e) => e.race_id === "B" && e.race_role === "captain"), "sanity: B har en kaptajn");
  const supabase = makeSupabase(state, { batchRpc: true });
  const realRpc = supabase.rpc.bind(supabase);
  let call = 0;
  const writes = [];
  supabase.rpc = async (name, params) => {
    if (!params.p_units.length) return realRpc(name, params); // versionstjekket (#9504, kontrol 6)
    call += 1;
    if (call === 1) return { data: null, error: { message: "sweep_rider_bound" } }; // batchen afvises
    writes.push(params.p_units.map((u) => u.race_id).sort());
    if (!state.race_entry_clears.some((c) => c.race_id === "A")) {
      state.race_entry_clears.push({ race_id: "A", team_id: params.p_team_id }); // ryddet før låsen
    }
    return realRpc(name, params);
  };
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: SWAP_SCENARIO_NOW });
  assert.deepEqual(writes, [["A", "B"]], "flytningen skrives som én batch, ingen enkeltskrivning eller genskabelse");
  assert.deepEqual(rowsOf(state.race_entries), rowsOf(crossed), "A og B er urørte, roller inklusive");
  assert.ok(res.skipped >= 2, `A (ryddet) og B (flytning til A) springes over (skipped ${res.skipped})`);
  assert.equal(res.failed_units, 0, res.errors.join("; "));
});

// #9504 (kontrol 4): uden RPC'en findes ingen skrivning under holdlaasen, og der skrives ikke direkte.
// Enhederne med nye ryttere fejler foer nogen skrivning, ogsaa foer #5693's forudgaaende sletning.
test("#9504: uden RPC skrives intet nyt, og ingen rytter forsvinder fra sit loeb", async () => {
  const { crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  state.race_entries = crossed.map((r) => ({ ...r }));
  const supabase = makeSupabase(state, { batchRpc: "missing" });
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: SWAP_SCENARIO_NOW });
  const ids = (rows, race) => rows.filter((e) => e.race_id === race).map((e) => e.rider_id).sort();
  for (const race of ["A", "B"]) assert.deepEqual(ids(state.race_entries, race), ids(crossed, race), `${race} er uroert`);
  assert.equal(res.failed_units, 2);
  assert.ok(res.errors.some((e) => e.includes("#9504")), res.errors.join("; "));
  assert.ok(!supabase.__calls.some((c) => c.table === "race_entries" && (c.upsert || c.insert || c.delete)), "ingen skrivning i race_entries");
});

// #9504 (kontrol 4): ryddes et maalloeb, inden fallbacken skriver, maa kildeloebet ikke miste
// rytteren, der skulle flyttes dertil. Hele flytningen afvises: kildeenheden springes ogsaa over.
test("#9504: en flytning til et loeb, der ryddes midt i tick'et, afvises helt; kilden beholder rytteren", async () => {
  const { crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  state.race_entries = crossed.map((r) => ({ ...r }));
  const supabase = makeSupabase(state); // batchen afvises af en generisk grund -> per-enheds-vejen
  const realRpc = supabase.rpc;
  supabase.rpc = (name, params) => {
    // Manageren rydder A, mens batchen koerer (efter tick'ets egen laesning af maerkerne).
    if (!state.race_entry_clears.some((c) => c.race_id === "A")) state.race_entry_clears.push({ race_id: "A", team_id: "t1" });
    return realRpc(name, params);
  };
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: SWAP_SCENARIO_NOW });
  const ids = (rows, race) => rows.filter((e) => e.race_id === race).map((e) => e.rider_id).sort();
  assert.deepEqual(ids(state.race_entries, "B"), ids(crossed, "B"), "B beholder sine ryttere (ingen forsvinder)");
  assert.deepEqual(ids(state.race_entries, "A"), ids(crossed, "A"), "det ryddede A faar ingen nye ryttere");
  assert.ok(res.skipped >= 2, `A og B tælles som sprunget over (skipped ${res.skipped})`);
  assert.equal(res.failed_units, 0, res.errors.join("; "));
});

test("#9504: unitsFeedingDroppedUnits afviser hele kaeder af flytninger til et oversprunget loeb", () => {
  const units = [
    { race_id: "A", toInsert: ["r1"], toDelete: [] },
    { race_id: "B", toInsert: ["r2"], toDelete: ["r1"] }, // flytter r1 til A
    { race_id: "C", toInsert: [], toDelete: ["r2"] }, // flytter r2 til B
    { race_id: "D", toInsert: ["r9"], toDelete: ["r8"] }, // uafhaengig
  ];
  assert.deepEqual([...unitsFeedingDroppedUnits(units, ["A"])].sort(), ["B", "C"]);
  assert.deepEqual([...unitsFeedingDroppedUnits(units, [])], []);
  assert.deepEqual([...unitsFeedingDroppedUnits(units, ["D"])], []);
});

// #9504 (kontrol 4): RPC'ens skipped_moves (flytninger til et ryddet loeb) taeller ogsaa som sprunget over.
test("#9504: enheder, RPC'en afviser som flytning til et ryddet loeb, taelles som sprunget over", async () => {
  const { crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  state.race_entries = crossed.map((r) => ({ ...r }));
  const supabase = makeSupabase(state, { batchRpc: true });
  supabase.rpc = async () => ({ data: { inserted: 0, removed: 0, role_updated: 0, skipped_cleared: ["A"], skipped_moves: ["B"] }, error: null });
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: SWAP_SCENARIO_NOW });
  assert.equal(res.skipped, 2);
});

// #9504: batchen lykkes, men RPC'en sprang ryddede løb over: de tælles som sprunget over, ikke som skrevet.
test("#9504: et løb, RPC'en springer over som ryddet, tælles som sprunget over", async () => {
  const { crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  state.race_entries = crossed.map((r) => ({ ...r }));
  const supabase = makeSupabase(state, { batchRpc: true });
  supabase.rpc = async () => ({ data: { inserted: 0, removed: 0, role_updated: 0, skipped_cleared: ["A", "B"], skipped_moves: [] }, error: null });
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: SWAP_SCENARIO_NOW });
  assert.equal(res.skipped, 2);
});

// ── #7339: gulv-bevidst fordeling over løb samme løbsdag ─────────────────────
// Ejer-beslutning 1/11: hele løb fyldes til gulvet først. En rytter kan kun køre ét
// løb pr. løbsdag, og et løb under gulvet starter ikke; de tal i testene er fixtures.
const sameDay = { start: 10, end: 10, days: [10] };
const ridersN = (n, prefix = "f") => Array.from({ length: n }, (_, i) => ({ rider_id: `${prefix}${String(i).padStart(2, "0")}`, abilities: ab(90 - i), fatigue: 0 }));
const dayRace = (id, max, extra = {}) => ({ race_id: id, window: sameDay, stages: [flat], sizeRule: { min: max, max }, ...extra });
const sizes = (out, ids) => ids.map((id) => out[id].length);

test("#7339: 16 ryttere over 3 løb samme dag (max 8) → 8+8+0, ikke spredt", () => {
  const out = assignTeamAcrossRaces({ riders: ridersN(16), races: [dayRace("A", 8), dayRace("B", 8), dayRace("C", 8)] });
  assert.deepEqual(sizes(out, ["A", "B", "C"]), [8, 8, 0]);
});

test("#7339: 21 ryttere over 3 løb samme dag (max 7) → 7+7+7", () => {
  const out = assignTeamAcrossRaces({ riders: ridersN(21), races: [dayRace("A", 7), dayRace("B", 7), dayRace("C", 7)] });
  assert.deepEqual(sizes(out, ["A", "B", "C"]), [7, 7, 7]);
});

test("#7339: 18 ryttere over 3 løb (max 8) → 6+6+6 i stedet for 8+8+2", () => {
  const out = assignTeamAcrossRaces({ riders: ridersN(18), races: [dayRace("A", 8), dayRace("B", 8), dayRace("C", 8)] });
  assert.deepEqual(sizes(out, ["A", "B", "C"]), [6, 6, 6]);
  const all = Object.values(out).flat().map((p) => p.rider_id);
  assert.equal(new Set(all).size, all.length, "ingen rytter i to løb samme dag");
});

test("#7339: rigeligt med ryttere → bit-identisk med den grådige fordeling", () => {
  const races = [dayRace("A", 8), dayRace("B", 8), dayRace("C", 8)];
  const out = assignTeamAcrossRaces({ riders: ridersN(30), races });
  assert.deepEqual(sizes(out, ["A", "B", "C"]), [8, 8, 8]);
  assert.deepEqual(out.A.map((p) => p.rider_id), ridersN(8).map((r) => r.rider_id), "A får stadig de 8 bedste");
});

test("#7339 review: én Train now-lås i et senere løb tager ikke det første løbs bedste ryttere", () => {
  // 30 ryttere, bedste SIDST i listen (som prod's id-orden kan give). B kan ikke bruge én af A's.
  const riders = ridersN(30).reverse();
  const plain = assignTeamAcrossRaces({ riders, races: [dayRace("A", 8), dayRace("B", 8)] });
  const locked = assignTeamAcrossRaces({ riders, races: [dayRace("A", 8), dayRace("B", 8, { excludedRiderIds: new Set(["f29"]) })] });
  assert.deepEqual(locked.A.map((p) => p.rider_id), plain.A.map((p) => p.rider_id), "A beholder sine bedste ryttere");
  assert.equal(locked.B.length, 8);
});

test("#7339 review: ved reelt underskud reserveres de ryttere der passer dårligst til det første løb", () => {
  // 14 ryttere, max 7 i begge. B kan ikke bruge f00 (Train now). A må ikke tage så mange
  // af de fælles, at B ikke kan nå 7; det reserverede skal være A's svageste, ikke tilfældige.
  const riders = ridersN(14);
  const out = assignTeamAcrossRaces({ riders, races: [dayRace("A", 7), dayRace("B", 7, { excludedRiderIds: new Set(["f00"]) })] });
  assert.deepEqual(sizes(out, ["A", "B"]), [7, 7]);
  assert.ok(out.A.some((p) => p.rider_id === "f00"), "A tager f00, som B ikke kan bruge");
  assert.ok(out.A.some((p) => p.rider_id === "f01"), "A beholder sin næstbedste");
});

test("#7339 Codex: et begrænset senere løb får hele sit gulv reserveret, ikke kun underskuddet", () => {
  // 14 ryttere, A og B samme dag (max 8); B kan ikke bruge de 4 svageste. 8/6 er muligt.
  const riders = ridersN(14);
  const out = assignTeamAcrossRaces({ riders, races: [dayRace("A", 8), dayRace("B", 8, { excludedRiderIds: new Set(["f10", "f11", "f12", "f13"]) })] });
  assert.deepEqual(sizes(out, ["A", "B"]), [8, 6]);
});

test("#7339 Codex: ryttere uden for det første løbs pulje tælles kun én gang på tværs af senere løb", () => {
  // 18 ryttere. A (dag 1-2) kan ikke bruge 6 ryttere; B og C (dag 2) kan bruge alle. 6/6/6 er muligt.
  const riders = ridersN(18);
  const excl = new Set(riders.slice(12).map((r) => r.rider_id));
  const A = { race_id: "A", window: { start: 1, end: 2, days: [1, 2] }, stages: [flat, flat], sizeRule: { min: 8, max: 8 }, excludedRiderIds: excl };
  const d2 = { start: 2, end: 2, days: [2] };
  const B = { race_id: "B", window: d2, stages: [flat], sizeRule: { min: 8, max: 8 } };
  const C = { race_id: "C", window: d2, stages: [flat], sizeRule: { min: 8, max: 8 } };
  const out = assignTeamAcrossRaces({ riders, races: [A, B, C] });
  assert.ok(sizes(out, ["A", "B", "C"]).every((n) => n >= 6), JSON.stringify(sizes(out, ["A", "B", "C"])));
});

test("#7339 Codex: reservationer til løb på hver sin dag presser ikke det første løb under gulvet", () => {
  // 16 ryttere. A dag 1/3/5; B dag 3-4 kun ryttere 0-5; C dag 5-6 kun ryttere 6-11.
  const riders = ridersN(16);
  const ids = riders.map((r) => r.rider_id);
  const only = (keep) => new Set(ids.filter((id) => !keep.includes(id)));
  const A = { race_id: "A", window: { start: 1, end: 5, days: [1, 3, 5] }, stages: [flat, flat, flat], sizeRule: { min: 8, max: 8 } };
  const B = { race_id: "B", window: { start: 3, end: 4, days: [3, 4] }, stages: [flat, flat], sizeRule: { min: 8, max: 8 }, excludedRiderIds: only(ids.slice(0, 6)) };
  const C = { race_id: "C", window: { start: 5, end: 6, days: [5, 6] }, stages: [flat, flat], sizeRule: { min: 8, max: 8 }, excludedRiderIds: only(ids.slice(6, 12)) };
  const out = assignTeamAcrossRaces({ riders, races: [A, B, C] });
  assert.ok(out.A.length >= 6, `A fik ${out.A.length}`);
});

test("#7339 Codex: to mål-løb ofres ikke for et lavere rangeret løb", () => {
  const riders = ridersN(16);
  const ids = riders.map((r) => r.rider_id);
  const only = (keep) => new Set(ids.filter((id) => !keep.includes(id)));
  const A = { race_id: "A", window: { start: 1, end: 5, days: [1, 3, 5] }, stages: [flat, flat, flat], sizeRule: { min: 8, max: 8 } };
  const B = { race_id: "B", window: { start: 3, end: 4, days: [3, 4] }, stages: [flat, flat], sizeRule: { min: 8, max: 8 }, excludedRiderIds: only(ids.slice(0, 6)) };
  const C = { race_id: "C", window: { start: 5, end: 6, days: [5, 6] }, stages: [flat, flat], sizeRule: { min: 8, max: 8 }, excludedRiderIds: only(ids.slice(6, 12)) };
  const strategy = { aChain: [], captainPriorities: {}, roleRules: {}, targetRaceIds: new Set(["B", "C"]) };
  const out = assignTeamAcrossRaces({ riders, races: [A, B, C], strategy });
  assert.ok(out.B.length >= 6 && out.C.length >= 6, JSON.stringify(sizes(out, ["A", "B", "C"])));
});

test("#7339: et løb uden konkurrent fyldes som før under gulvet, når kalderen ikke beder om andet", () => {
  const out = assignTeamAcrossRaces({ riders: ridersN(4), races: [dayRace("A", 6)] });
  assert.equal(out.A.length, 4, "managerens knapper (Race Hub, indbakken) er uændrede");
});

// #7339 B (3/11): sweepen skrev 1-5 ryttere ind i et løb der aldrig kunne nå gulvet.
// Live-formen: 16 seniorer, 8 bundet i et igangværende etapeløb og 7 i et andet, så 1 er
// ledig til dagens endagsløb. Det løb skal stå med 0, ikke med 1.
test("#7339 B: 16 seniorer, 8 + 7 bundet i to etapeløb → endagsløbet får 0, ikke 1", () => {
  const riders = ridersN(16);
  const ids = riders.map((r) => r.rider_id);
  const lockedWindows = [
    { window: { start: 22, end: 49 }, riderIds: ids.slice(0, 8) },
    { window: { start: 30, end: 36 }, riderIds: ids.slice(8, 15) },
  ];
  const oneDay = { race_id: "O", window: { start: 33, end: 33 }, stages: [flat], sizeRule: { min: 6, max: 8 } };
  const sweep = assignTeamAcrossRaces({ riders, races: [oneDay], lockedWindows, dropBelowFloor: true });
  assert.deepEqual(sweep.O, []);
  const manual = assignTeamAcrossRaces({ riders, races: [oneDay], lockedWindows });
  assert.equal(manual.O.length, 1, "uden dropBelowFloor: uændret adfærd");
});

test("#7339 B: gulvet tæller manuelle ryttere med; et etapeløb følger regel A (4)", () => {
  // 3 manuelle (floor 3): 3 ledige rækker, 2 gør ikke.
  const topUp = (n) => assignTeamAcrossRaces({
    riders: ridersN(n), races: [dayRace("A", 5, { floor: 3 })], dropBelowFloor: true,
  }).A.length;
  assert.equal(topUp(3), 3);
  assert.equal(topUp(2), 0);
  // #7339 (12/11): et etapeløb under gulvet må kun stå, når #6739 regel A lader holdet
  // starte: ryttere optaget af et andet løb på startdagen. Uden overlap gælder gulvet.
  const stageRace = { race_id: "S", window: { start: 1, end: 3 }, stages: [flat, flat, flat], sizeRule: { min: 8, max: 8 } };
  const stage = (n, lockedWindows = []) => {
    const riders = [...ridersN(n), ...ridersN(lockedWindows.length ? 2 : 0, "busy")];
    return assignTeamAcrossRaces({ riders, races: [stageRace], lockedWindows, dropBelowFloor: true }).S.length;
  };
  const busyIds = ["busy00", "busy01"];
  assert.equal(stage(4), 0, "4 ledige uden overlap: holdet tages ud ved start, så 0");
  assert.equal(stage(4, [{ window: { start: 1, end: 1 }, riderIds: busyIds }]), 4, "4 ledige + 2 optaget på startdagen: regel A");
  assert.equal(stage(3, [{ window: { start: 1, end: 1 }, riderIds: busyIds }]), 0, "3 er under regel A's minimum");
  assert.equal(stage(3), 0);
  // Managerens egne knapper (dropBelowFloor=false) er uændrede.
  assert.equal(assignTeamAcrossRaces({ riders: ridersN(4), races: [stageRace] }).S.length, 4);
});

test("#7339 (12/11): ryttere optaget kun på en SENERE dag i etapeløbets vindue er ikke regel A-overlap", () => {
  const riders = [...ridersN(4), ...ridersN(2, "busy")];
  const out = assignTeamAcrossRaces({
    riders, dropBelowFloor: true,
    races: [{ race_id: "S", window: { start: 1, end: 3, days: [1, 2, 3] }, stages: [flat, flat, flat], sizeRule: { min: 8, max: 8 } }],
    lockedWindows: [{ window: { start: 2, end: 2, days: [2] }, riderIds: ["busy00", "busy01"] }],
  });
  assert.deepEqual(out.S, [], "start-reglen godtager heller ikke det overlap");
});

test("#7339 (12/11): løbets egne manuelle ryttere tæller ikke som overlap på startdagen", () => {
  // 2 manuelle (låst i løbets eget vindue) + 3 ledige: 5 i alt, intet andet løb → 0 auto.
  const riders = [...ridersN(3), ...ridersN(2, "man")];
  const window = { start: 1, end: 3, days: [1, 2, 3] };
  const out = assignTeamAcrossRaces({
    riders, dropBelowFloor: true,
    races: [{ race_id: "S", window, stages: [flat, flat, flat], sizeRule: { min: 6, max: 6 }, floor: 4, manualRiderIds: ["man00", "man01"] }],
    lockedWindows: [{ window, riderIds: ["man00", "man01"] }],
  });
  assert.deepEqual(out.S, []);
});

test("#7339 (12/11): et etapeløb efter et mål-løb samme startdag beholder regel A-fyldet", () => {
  // B (etapeløb) behandles før A (endagsløb, mål-løb) samme startdag. A binder 6 på
  // startdagen, så B kan starte med 4 efter regel A.
  const strategy = { aChain: [], captainPriorities: {}, roleRules: {}, targetRaceIds: new Set(["B"]) };
  const stageRace = { race_id: "A", window: { start: 10, end: 12, days: [10, 11, 12] }, stages: [flat, flat, flat], sizeRule: { min: 6, max: 6 } };
  const out = assignTeamAcrossRaces({ riders: ridersN(10), races: [stageRace, dayRace("B", 6)], strategy, dropBelowFloor: true });
  assert.deepEqual(sizes(out, ["B", "A"]), [6, 4]);
});

test("#7339 B: sweepen (runRaceEntryGenerator) skriver ingen 1-5 ryttere ind i et løb under gulvet", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "GT", season_id: seasonId, race_class: "Class2", league_division_id: 1, status: "running", stages_completed: 3 },
    { id: "O", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 0 },
  ];
  state.race_stage_schedule = [
    { race_id: "GT", stage_number: 1, game_day: 30, scheduled_at: "2026-10-01T08:00:00Z" },
    { race_id: "GT", stage_number: 2, game_day: 36, scheduled_at: "2026-10-03T08:00:00Z" },
    { race_id: "O", stage_number: 1, game_day: 33, scheduled_at: "2026-10-02T08:00:00Z" },
  ];
  state.race_stage_profiles = [{ race_id: "GT", ...flatProfile(1) }, { race_id: "O", ...flatProfile(1) }];
  state.teams = [{ id: "t1", user_id: null, is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 8);
  // 5 af 8 kører det igangværende etapeløb: 3 ledige til endagsløbet.
  state.race_entries = [0, 1, 2, 3, 4].map((i) => ({
    race_id: "GT", rider_id: `t1-r${i}`, team_id: "t1", race_role: i ? "helper" : "captain", is_auto_filled: true, binding_span: "[30,37)",
  }));
  const result = await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false, now: new Date("2026-10-02T06:00:00Z") });
  assert.equal(result.failed_units, 0, result.errors.join("; "));
  assert.deepEqual(state.race_entries.filter((e) => e.race_id === "O"), []);
  assert.equal(state.race_entries.filter((e) => e.race_id === "GT").length, 5, "etapeløbet er urørt");
});

// #7339 (12/11): late_fill satte 4-5 ryttere på et etapeløb hos hold med kun 4-5 egnede
// ryttere og intet overlap. Holdet blev taget ud ved start, efter beskeden "assistenten
// udtog dit hold". Nu skrives 0 rækker og sendes ingen besked.
function nearStageRaceState({ squad = null, seniors = 4, juniors = 0 } = {}) {
  const state = emptyState();
  const seasonId = "season1";
  state.seasons = [{ id: seasonId, number: 4 }];
  const division = squad === "junior" ? 20 : 1;
  state.races = [{ id: "ST", season_id: seasonId, race_class: "Class2", league_division_id: division, ...(squad ? { squad } : {}) }];
  state.race_stage_schedule = [1, 2, 3].map((n) => ({
    race_id: "ST", stage_number: n, game_day: 9 + n, scheduled_at: `2026-07-${String(9 + n).padStart(2, "0")}T12:00:00Z`,
  }));
  state.race_stage_profiles = [1, 2, 3].map((n) => ({ race_id: "ST", ...flatProfile(n) }));
  state.teams = [{
    id: "mgr", is_test_account: false, is_frozen: false, league_division_id: 1, user_id: "u1",
    ...(squad === "junior" ? { junior_league_division_id: 20 } : {}),
  }];
  seedTeamRiders(state, "mgr", seniors);
  if (juniors) seedSquadRiders(state, "mgr", "junior", juniors, { birthdate: "2012-05-01" });
  return { state, seasonId };
}

test("#7339 (12/11) late_fill: menneskehold med 4 seniorer og intet overlap får 0 rækker i etapeløbet og ingen besked", async () => {
  const { state, seasonId } = nearStageRaceState({ seniors: 4 });
  const calls = [];
  const notify = async ({ teamId, raceId }) => { calls.push({ teamId, raceId }); return { delivered: true }; };
  const res = await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T02:00:00Z"), notify,
  });
  assert.equal(res.failed_units ?? 0, 0, (res.errors || []).join("; "));
  assert.deepEqual(state.race_entries.filter((e) => e.race_id === "ST"), []);
  assert.deepEqual(notifyCalls(calls), [], "ingen falsk 'assistenten udtog dit hold'");
});

test("#7339 (12/11) late_fill: junior-etapeløb med 4 juniorer uden overlap får 0 rækker og ingen assistant_filled_squad", async () => {
  const { state, seasonId } = nearStageRaceState({ squad: "junior", seniors: 8, juniors: 4 });
  const res = await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T02:00:00Z"),
  });
  assert.equal(res.failed_units ?? 0, 0, (res.errors || []).join("; "));
  assert.deepEqual(state.race_entries.filter((e) => e.race_id === "ST"), []);
  assert.deepEqual((state.notifications || []).filter((n) => n.type === "assistant_filled_squad"), []);
});

test("#7339 (12/11) late_fill kontrol: 6 juniorer fyldes stadig, og holdet får beskeden", async () => {
  const { state, seasonId } = nearStageRaceState({ squad: "junior", seniors: 8, juniors: 6 });
  await runRaceEntryGenerator({
    supabase: makeSupabase(state), seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24,
    now: Date.parse("2026-07-10T02:00:00Z"),
  });
  const rows = state.race_entries.filter((e) => e.race_id === "ST");
  assert.equal(rows.length, 6);
  assert.ok(rows.every((e) => e.rider_id.startsWith("mgr-junior")), "kun juniorer i juniorløbet");
  assert.equal((state.notifications || []).filter((n) => n.type === "assistant_filled_squad").length, 1);
});

test("#7339: mål-løb fra strategien vinder pladsen når ikke alle kan stilles op", () => {
  const strategy = { aChain: [], captainPriorities: {}, roleRules: {}, targetRaceIds: new Set(["C"]) };
  const out = assignTeamAcrossRaces({ riders: ridersN(16), races: [dayRace("A", 8), dayRace("B", 8), dayRace("C", 8)], strategy });
  assert.deepEqual(sizes(out, ["A", "B", "C"]), [8, 0, 8]);
});

test("#7339: løb på hver sin dag reserverer ikke for hinanden (etapeløb + to endagsløb)", () => {
  const stage = { race_id: "S", window: { start: 1, end: 5, days: [1, 2, 3, 4, 5] }, stages: [flat, flat, flat], sizeRule: { min: 8, max: 8 } };
  const d2 = { race_id: "D2", window: { start: 2, end: 2, days: [2] }, stages: [flat], sizeRule: { min: 6, max: 6 } };
  const d4 = { race_id: "D4", window: { start: 4, end: 4, days: [4] }, stages: [flat], sizeRule: { min: 6, max: 6 } };
  // 14 ryttere: etapeløbet tager 8, og de samme 6 andre kan køre BEGGE endagsløb.
  const out = assignTeamAcrossRaces({ riders: ridersN(14), races: [stage, d2, d4] });
  assert.deepEqual(sizes(out, ["S", "D2", "D4"]), [8, 6, 6]);
});

test("#7339: delvis manuel trup (floor) tæller mod gulvet; top-up tager kun resten", () => {
  // B har 3 manuelle ryttere (låst i vinduet) → B's auto-gulv er 3, max 3.
  const riders = ridersN(14);
  const manual = riders.slice(0, 3).map((r) => r.rider_id);
  const out = assignTeamAcrossRaces({
    riders,
    races: [dayRace("A", 6), dayRace("B", 6, { sizeRule: { min: 3, max: 3 }, floor: 3 }), dayRace("C", 6)],
    lockedWindows: [{ window: sameDay, riderIds: manual }],
  });
  assert.deepEqual(sizes(out, ["A", "B", "C"]), [6, 3, 0]);
  for (const p of Object.values(out).flat()) assert.ok(!manual.includes(p.rider_id), `${p.rider_id} er manuel og må ikke auto-udtages`);
});

test("#7339: låst løb (igangværende) er ikke med i fordelingen; dets ryttere er optaget", () => {
  const riders = ridersN(16);
  const locked = riders.slice(0, 4).map((r) => r.rider_id);
  const out = assignTeamAcrossRaces({
    riders, races: [dayRace("A", 6), dayRace("B", 6)],
    lockedWindows: [{ window: sameDay, riderIds: locked }],
  });
  assert.deepEqual(Object.keys(out).sort(), ["A", "B"]);
  assert.deepEqual(sizes(out, ["A", "B"]), [6, 6]);
  for (const p of Object.values(out).flat()) assert.ok(!locked.includes(p.rider_id), `${p.rider_id} kører allerede det låste løb`);
});

test("#7339: etapeløb med ryttere nok til regel A (#6739) tømmes ikke", () => {
  const stageRace = { race_id: "B", window: { start: 10, end: 12, days: [10, 11, 12] }, stages: [flat, flat, flat], sizeRule: { min: 6, max: 6 } };
  const out = assignTeamAcrossRaces({ riders: ridersN(10), races: [dayRace("A", 6), stageRace] });
  assert.deepEqual(sizes(out, ["A", "B"]), [6, 4]);
  // #7339 (12/11): sweepen giver samme resultat, fordi A binder 6 på B's startdag.
  const sweep = assignTeamAcrossRaces({ riders: ridersN(10), races: [dayRace("A", 6), stageRace], dropBelowFloor: true });
  assert.deepEqual(sizes(sweep, ["A", "B"]), [6, 4]);
});

function sameDayGeneratorState({ riders = 14, started = false } = {}) {
  const state = emptyState();
  const seasonId = "season1";
  const ids = started ? ["S", "A", "B"] : ["A", "B", "C"];
  state.races = ids.map((id) => ({
    id, season_id: seasonId, race_class: "Class2", league_division_id: 5, stages_completed: started && id === "S" ? 1 : 0,
  }));
  state.race_stage_schedule = ids.map((id) => ({ race_id: id, stage_number: 1, scheduled_at: "2026-11-02T10:00:00Z", game_day: 40 }));
  state.race_stage_profiles = ids.map((id) => ({ race_id: id, ...flatProfile(1) }));
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 5 }];
  seedTeamRiders(state, "t1", riders);
  return { state, seasonId };
}

test("#7339 (generator): manuelle rækker urørte, top-up til gulvet, tredje løb står tomt", async () => {
  const { state, seasonId } = sameDayGeneratorState({ riders: 14 });
  const manualB = ["t1-r0", "t1-r1", "t1-r2"].map((rider_id, i) => ({
    race_id: "B", rider_id, team_id: "t1", race_role: i === 0 ? "captain" : "helper", is_auto_filled: false,
  }));
  state.race_entries = manualB.map((r) => ({ ...r }));
  const res = await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false });
  assert.equal(res.failed_units ?? 0, 0);
  const inRace = (id) => state.race_entries.filter((e) => e.race_id === id);
  assert.equal(inRace("A").length, 6, "A stilles op med 6");
  assert.equal(inRace("B").length, 6, "B: 3 manuelle + 3 auto = gulvet");
  assert.equal(inRace("C").length, 0, "C kan ikke nå gulvet og står tomt");
  for (const m of manualB) {
    const row = state.race_entries.find((e) => e.race_id === "B" && e.rider_id === m.rider_id);
    assert.ok(row && row.is_auto_filled === false && row.race_role === m.race_role, `manuel ${m.rider_id} urørt`);
  }
  const all = state.race_entries.map((e) => e.rider_id);
  assert.equal(new Set(all).size, all.length, "ingen dobbeltbooking samme dag");
});

test("#7339 (generator): igangværende løb springes over og låser sine ryttere", async () => {
  const { state, seasonId } = sameDayGeneratorState({ riders: 16, started: true });
  const startedRows = Array.from({ length: 8 }, (_, i) => ({
    race_id: "S", rider_id: `t1-r${i}`, team_id: "t1", race_role: i === 0 ? "captain" : "helper", is_auto_filled: true,
  }));
  state.race_entries = startedRows.map((r) => ({ ...r }));
  await runRaceEntryGenerator({ supabase: makeSupabase(state), seasonId, dryRun: false });
  const inRace = (id) => state.race_entries.filter((e) => e.race_id === id).map((e) => e.rider_id).sort();
  assert.deepEqual(inRace("S"), startedRows.map((r) => r.rider_id).sort(), "det startede løbs felt er uændret");
  assert.equal(inRace("A").length, 6, "A får 6 af de 8 frie");
  assert.equal(inRace("B").length, 0, "B kan ikke nå gulvet med 2 og står tomt");
  const startedSet = new Set(inRace("S"));
  for (const id of [...inRace("A"), ...inRace("B")]) assert.ok(!startedSet.has(id), `${id} kører allerede S`);
});

test("#7339 (Codex): et senere løb der kun kan bruge nogle ryttere får netop dem reserveret", () => {
  // B kan kun bruge de 6 bedste (de 6 svageste er låst til B, fx Train now). Uden
  // reservation tog A de 6 bedste, og B stod tomt.
  const riders = ridersN(12);
  const excluded = new Set(riders.slice(6).map((r) => r.rider_id));
  const out = assignTeamAcrossRaces({ riders, races: [dayRace("A", 6), dayRace("B", 6, { excludedRiderIds: excluded })] });
  assert.deepEqual(sizes(out, ["A", "B"]), [6, 6]);
  for (const p of out.B) assert.ok(!excluded.has(p.rider_id));
  const aIds = new Set(out.A.map((p) => p.rider_id));
  for (const p of out.B) assert.ok(!aIds.has(p.rider_id), "ingen dobbeltbooking");
});

// #9231 (dirigent 6/12): en rytter hvis dag paa en af loebets datoer allerede er afregnet,
// sattes aldrig ind af sweepen. Andre datoer og andre ryttere er uaendrede. Kun et forsinket
// loeb kan ramme reglen; afsluttede og kommende loeb faar ingen afregningslaesning (dommer H1).
test("runRaceEntryGenerator: en rytter med afregnet dato udtages ALDRIG til et loeb paa datoen (#9231)", async () => {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    { id: "A", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 0, status: "scheduled" },
    { id: "C", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 0, status: "scheduled" },
    { id: "D", season_id: seasonId, race_class: "Class2", league_division_id: 1, stages_completed: 0, status: "completed" },
  ];
  state.race_stage_schedule = [
    { race_id: "A", stage_number: 1, scheduled_at: "2026-10-01T13:00:00Z", game_day: 33 },
    { race_id: "C", stage_number: 1, scheduled_at: "2026-10-03T13:00:00Z", game_day: 39 },
    { race_id: "D", stage_number: 1, scheduled_at: "2026-09-30T13:00:00Z", game_day: 30 },
  ];
  state.race_stage_profiles = ["A", "C", "D"].map((race_id) => ({ race_id, ...flatProfile(1) }));
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", 10);
  const closed = ["t1-r0", "t1-r1", "t1-r2"];
  // Datoen 1/10 er afregnet kl. 02 den 2/10; loeb A er forsinket og fyldes stadig.
  state.training_condition_settlements = closed.map((rider_id) => ({ rider_id, season_id: seasonId, tick_date: "2026-10-01", status: "complete" }));

  const supabase = makeSupabase(state);
  const askedDates = [];
  const from = supabase.from.bind(supabase);
  supabase.from = (table) => {
    const api = from(table);
    if (table !== "training_condition_settlements") return api;
    const eq = api.eq.bind(api);
    api.eq = (col, val) => { if (col === "tick_date") askedDates.push(val); return eq(col, val); };
    return api;
  };
  await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: new Date("2026-10-02T06:00:00Z") });

  const ids = (raceId) => state.race_entries.filter((e) => e.race_id === raceId && e.team_id === "t1").map((e) => e.rider_id);
  assert.ok(ids("A").length > 0, "loebet udtages med ryttere med aaben dato");
  assert.ok(!closed.some((id) => ids("A").includes(id)), "ingen rytter med afregnet dato saettes ind");
  assert.ok(ids("C").length > 0, "et kommende loeb udtages som foer");
  assert.deepEqual(askedDates, ["2026-10-01"], "kun det forsinkede loebs dato laeses, ikke det afsluttede eller det kommende");
});

// ── #9283: planlæggeren bruger databasens frys-regel ─────────────────────────
// Et aflyst løb er 'completed' uden kørte etaper. Planlæggeren så kun på kørte etaper,
// så løbet blev planlagt hver time, og batch-RPC'en afviste hele holdets batch
// (sweep_race_lineup_frozen) med en advarsel hver gang.
const FROZEN_NOW = new Date("2026-06-30T10:00:00Z");
async function captureWarnings(fn) {
  const original = console.warn;
  const warnings = [];
  console.warn = (...args) => { warnings.push(args.join(" ")); };
  try {
    return { result: await fn(), rejected: warnings.filter((w) => w.includes("batch-RPC afvist")) };
  } finally {
    console.warn = original;
  }
}
// X = det frosne løb, N = et åbent løb. Samme hold og samme pulje.
function seedFrozenScenario({ frozen = { status: "completed", stages_completed: 0 }, sameDay: overlap = false, withFrozen = true, riderCount = 10 } = {}) {
  const state = emptyState();
  const seasonId = "season1";
  const base = { season_id: seasonId, race_class: "Class2", league_division_id: 1 };
  state.races = [{ id: "N", ...base, status: "scheduled", stages_completed: 0 }];
  state.race_stage_schedule = [{ race_id: "N", stage_number: 1, game_day: 12, scheduled_at: "2026-07-02T10:00:00Z" }];
  state.race_stage_profiles = [{ race_id: "N", ...flatProfile(1) }];
  if (withFrozen) {
    state.races.unshift({ id: "X", ...base, ...frozen });
    state.race_stage_schedule.unshift({
      race_id: "X", stage_number: 1, game_day: overlap ? 12 : 10,
      scheduled_at: overlap ? "2026-07-02T09:00:00Z" : "2026-07-01T10:00:00Z",
    });
    state.race_stage_profiles.unshift({ race_id: "X", ...flatProfile(1) });
    // En efterladt auto-række, som en ny planlægning ville bygge videre på.
    state.race_entries = [{ race_id: "X", rider_id: "t1-r9", team_id: "t1", race_role: "helper", is_auto_filled: true }];
  }
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 1 }];
  seedTeamRiders(state, "t1", riderCount);
  return { state, seasonId };
}
const rowsOf = (state, raceId) => state.race_entries.filter((e) => e.race_id === raceId)
  .map((e) => `${e.rider_id}:${e.race_role}`).sort();

for (const [label, frozen] of [
  ["aflyst løb (completed uden kørte etaper)", { status: "completed", stages_completed: 0 }],
  ["anden status end scheduled uden kørte etaper", { status: "active", stages_completed: 0 }],
]) {
  test(`#9283: ${label} planlægges aldrig, og det åbne løb skrives via batch-RPC'en uden advarsel`, async () => {
    const control = seedFrozenScenario({ withFrozen: false });
    await runRaceEntryGenerator({ supabase: makeSupabase(control.state, { batchRpc: true }), seasonId: control.seasonId, dryRun: false, now: FROZEN_NOW });

    const { state, seasonId } = seedFrozenScenario({ frozen });
    const supabase = makeSupabase(state, { batchRpc: true });
    const requested = [];
    const realRpc = supabase.rpc.bind(supabase);
    supabase.rpc = (name, params) => { requested.push(...(params.p_units || []).map((u) => u.race_id)); return realRpc(name, params); };
    const { result, rejected } = await captureWarnings(() => runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: FROZEN_NOW }));

    assert.deepEqual(requested, ["N"], "kun det åbne løb sendes til databasen");
    assert.deepEqual(rejected, [], "ingen afvist batch og dermed ingen advarsel");
    assert.equal(result.failed_units, 0);
    assert.deepEqual(rowsOf(state, "X"), ["t1-r9:helper"], "det frosne løbs rækker er urørte");
    assert.ok(rowsOf(state, "N").length > 0, "det åbne løb fyldes");
    assert.deepEqual(rowsOf(state, "N"), rowsOf(control.state, "N"), "det åbne løb får samme udtagelse som uden det frosne løb");
  });
}

test("#9283: et aflyst løb tager ikke ryttere fra et åbent løb samme løbsdag", async () => {
  // Databasen binder ikke ryttere i et afsluttet løb, så de er frie til det åbne løb.
  const { state, seasonId } = seedFrozenScenario({ sameDay: true, riderCount: 6 });
  state.race_entries = [{ race_id: "X", rider_id: "t1-r0", team_id: "t1", race_role: "captain", is_auto_filled: true }];
  const supabase = makeSupabase(state, { batchRpc: true });
  const { rejected } = await captureWarnings(() => runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: FROZEN_NOW }));
  assert.deepEqual(rejected, []);
  assert.deepEqual(rowsOf(state, "X"), ["t1-r0:captain"], "det aflyste løb er urørt");
  assert.equal(rowsOf(state, "N").length, 6, "det åbne løb får hele truppen");
});

test("#9283: en allerede gemt udtagelse i det åbne løb ændres ikke af et aflyst løb samme løbsdag", async () => {
  const { state, seasonId } = seedFrozenScenario({ withFrozen: false });
  await runRaceEntryGenerator({ supabase: makeSupabase(state, { batchRpc: true }), seasonId, dryRun: false, now: FROZEN_NOW });
  const saved = rowsOf(state, "N");
  const next = seedFrozenScenario({ sameDay: true });
  // Det aflyste løbs efterladte rytter står også i det åbne løb (lovligt i databasen).
  const shared = state.race_entries.find((e) => e.race_id === "N").rider_id;
  next.state.race_entries = [...state.race_entries, { race_id: "X", rider_id: shared, team_id: "t1", race_role: "helper", is_auto_filled: true }];
  const result = await runRaceEntryGenerator({ supabase: makeSupabase(next.state, { batchRpc: true }), seasonId, dryRun: false, now: FROZEN_NOW });
  assert.deepEqual(rowsOf(next.state, "N"), saved);
  assert.equal(result.inserted + result.removed + result.role_updated, 0, "intet at skrive");
});

// Løbet fryser mellem tick-start og skrivning: genlæsningen viser, hvad der er frosset.
async function runWithRaceFrozenMidTick(frozenIds, rpcError = null) {
  const { crossed } = await crossedSeedFromDesired();
  const { state, seasonId } = seedSwapScenario();
  for (const r of state.races) Object.assign(r, { status: "scheduled", stages_completed: 0 });
  state.race_entries = crossed.map((r) => ({ ...r }));
  const before = state.race_entries.map((e) => `${e.race_id}:${e.rider_id}`).sort();
  const supabase = makeSupabase(state, { batchRpc: true });
  const realRpc = supabase.rpc.bind(supabase);
  supabase.rpc = (name, params) => {
    for (const r of state.races) if (frozenIds.includes(r.id)) r.stages_completed = 1;
    return rpcError ? Promise.resolve({ data: null, error: rpcError }) : realRpc(name, params);
  };
  const captured = await captureWarnings(() => runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: SWAP_SCENARIO_NOW }));
  return { ...captured, before, after: state.race_entries.map((e) => `${e.race_id}:${e.rider_id}`).sort() };
}

test("#9283: er alle holdets enheder frosset ved genlæsningen, er afvisningen stille", async () => {
  const { result, rejected, before, after } = await runWithRaceFrozenMidTick(["A", "B"]);
  assert.deepEqual(rejected, [], "en forventet afvisning logges ikke som advarsel");
  assert.equal(result.skipped, 2);
  assert.equal(result.failed_units, 0);
  assert.deepEqual(after, before, "intet skrives i de frosne løb");
});

test("#9283: en anden fejl end frysning logges altid, også når alle enheder er frosset imens", async () => {
  const { rejected, before, after } = await runWithRaceFrozenMidTick(["A", "B"], { message: "fetch failed" });
  assert.equal(rejected.length, 1);
  assert.match(rejected[0], /fetch failed/);
  assert.deepEqual(after, before, "intet skrives i de frosne løb");
});

test("#9283 + #9504: fryses kun A, springes B også over (flytter en rytter til A), og afvisningen er stille", async () => {
  // Byttet her er krydset: B giver en rytter til A. #9504 (kontrol 6) springer B over, så
  // kilden ikke mister rytteren. Intet skrives, så den forventede afvisning logges ikke.
  const { result, rejected, before, after } = await runWithRaceFrozenMidTick(["A"]);
  assert.deepEqual(rejected, []);
  assert.equal(result.skipped, 2);
  assert.equal(result.failed_units, 0);
  assert.deepEqual(after, before, "hverken det frosne løb eller kilden røres");
});

test("#9283 late_fill: et managerhold uden trup i et aflyst løb planlægges ikke og får ingen besked", async () => {
  // Formen fra prod: et aflyst løb ligger i fortiden og tæller derfor som nært, og enheden er tom.
  const { state, seasonId } = seedFrozenScenario();
  state.race_entries = [];
  state.teams[0].user_id = "u1";
  const supabase = makeSupabase(state, { batchRpc: true });
  const notified = [];
  const { result, rejected } = await captureWarnings(() => runRaceEntryGenerator({
    supabase, seasonId, dryRun: false, mode: "late_fill", lateFillHours: 24, now: new Date("2026-07-01T20:00:00Z"),
    notify: async ({ raceId }) => { notified.push(raceId); },
  }));
  assert.deepEqual(rejected, []);
  assert.equal(rowsOf(state, "X").length, 0, "det aflyste løb forbliver tomt");
  assert.ok(rowsOf(state, "N").length > 0, "det nære åbne løb fyldes som før");
  assert.deepEqual(notified, ["N"], "kun det åbne løb giver en besked");
  assert.equal(result.failed_units, 0);
});

// ── CYCLINGZONE-32, prod 10/12 og 13/12: sweepet starter lige efter et etapeløbs start ──
// Prod 13/12: Tour de l'Hexagone U23 (løbsdag 71-99) kørte etape 1 kl. 10:10:00 UTC, og
// sweepet startede 10:10:59. Det læste `races` FØR etapen var bogført (stages_completed 0)
// og `race_day_participation` EFTER (rytterne har kørt løbsdag 71). Deltagelsen låste så
// rytterne ude af deres EGET løb, sweepet troede holdet ikke kunne stille op i etapeløbet
// og gav rytterne til endagsløbet på løbsdag 72. Batchen blev afvist (løbet var frosset),
// fallbacken tog etapeløbet ud og forsøgte stadig at sætte rytterne ind i endagsløbet:
// 19 fejlede enheder på no_rider_double_booking_day.
function staleStartScenario({ riders = 7, tourRiders = [0, 1, 2, 3, 4, 5], participation = true } = {}) {
  const state = emptyState();
  const seasonId = "season1";
  state.races = [
    // DB-sandheden: etape 1 ER kørt. Sweepets første læsning ser den som ikke startet.
    { id: "TOUR", season_id: seasonId, race_class: "Class2", league_division_id: 5, stages_completed: 1, status: "scheduled" },
    { id: "ONEDAY", season_id: seasonId, race_class: "Class2", league_division_id: 5, stages_completed: 0, status: "scheduled" },
  ];
  state.race_stage_schedule = [
    { race_id: "TOUR", stage_number: 1, scheduled_at: "2027-01-10T10:10:00Z", game_day: 71 },
    { race_id: "TOUR", stage_number: 2, scheduled_at: "2027-01-10T18:10:00Z", game_day: 74 },
    { race_id: "TOUR", stage_number: 3, scheduled_at: "2027-01-11T16:10:00Z", game_day: 79 },
    { race_id: "ONEDAY", stage_number: 1, scheduled_at: "2027-01-10T14:10:00Z", game_day: 72 },
  ];
  state.race_stage_profiles = [
    { race_id: "TOUR", ...flatProfile(1) }, { race_id: "TOUR", ...flatProfile(2) }, { race_id: "TOUR", ...flatProfile(3) },
    { race_id: "ONEDAY", ...flatProfile(1) },
  ];
  state.teams = [{ id: "t1", is_test_account: false, is_frozen: false, league_division_id: 5 }];
  seedTeamRiders(state, "t1", riders);
  state.race_entries = tourRiders.map((i, n) => ({
    race_id: "TOUR", rider_id: `t1-r${i}`, team_id: "t1", race_role: n === 0 ? "captain" : "helper", is_auto_filled: true, binding_span: "[71,80)",
  }));
  state.race_day_participation = participation
    ? tourRiders.map((i) => ({ season_id: seasonId, race_id: "TOUR", rider_id: `t1-r${i}`, game_day: 71, stage_number: 1 }))
    : [];
  return { state, seasonId };
}

// Fast tidspunkt (hard rule 16): 59 sekunder efter etape 1's start, som i prod 13/12.
// Uden det læste sweepet maskinens ur, og "nær løbsstart"-reglerne flyttede sig med datoen.
const STALE_START_NOW = new Date("2027-01-10T10:10:59Z");

// Sweepets FØRSTE læsning af `races` er fra før etapen blev bogført; alle senere
// læsninger (og batch-RPC'ens frysnings-vagt) ser sandheden.
function withStaleFirstRaceRead(supabase, raceId) {
  const from = supabase.from.bind(supabase);
  let stale = true;
  supabase.from = (table) => {
    const api = from(table);
    if (table !== "races" || !stale) return api;
    stale = false;
    const then = api.then.bind(api);
    api.then = (resolve) => then((res) => resolve({
      ...res, data: (res.data || []).map((r) => (r.id === raceId ? { ...r, stages_completed: 0 } : r)),
    }));
    return api;
  };
  return supabase;
}

test("CYCLINGZONE-32: deltagelse i et løb sweepet tror er ustartet låser ikke rytterne ude af deres eget løb", async () => {
  const { state, seasonId } = staleStartScenario();
  const before = state.race_entries.map((e) => `${e.race_id}|${e.rider_id}`).sort();
  const supabase = withStaleFirstRaceRead(makeSupabase(state, { enforceDayInvariant: true, batchRpc: true }), "TOUR");
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: STALE_START_NOW });
  assert.equal(res.failed_units, 0, `ingen fejlet enhed (fejl: ${(res.errors || []).join("; ")})`);
  assert.equal(res.inserted, 0, "intet skrives: rytterne kører etapeløbet");
  assert.deepEqual(state.race_entries.map((e) => `${e.race_id}|${e.rider_id}`).sort(), before, "etapeløbets felt er urørt, endagsløbet står tomt");
  // Uden "kørt løbsdag = startet" redder omplanlægningen forløbet (0 fejl, samme felt), så
  // de tre asserts ovenfor består også med fejlen tilbage. Disse tre gør ikke:
  assert.equal(res.replanned_units, 0, "intet skal planlægges om: løbet er kendt som startet fra begyndelsen");
  assert.equal(supabase.__rejectedRpcs.length, 0, `ingen afvist batch (afvist: ${supabase.__rejectedRpcs.map((c) => c.error.message).join("; ")})`);
  assert.equal(supabase.__calls.length, 0, "sweepet forsøger slet ikke at flytte ryttere ud af det startede løb");
});

// Det resterende vindue: løbet starter EFTER alle sweepets læsninger, men før skrivningen,
// og tildelingen ville flytte ryttere ud af det. Batchen afvises (frosset), det frosne løb
// tages ud, og søster-enheden må ikke fejle: den planlægges om med de optagne ryttere låst.
test("CYCLINGZONE-32: løbet fryser mellem læsning og skrivning — søster-enheden planlægges om uden de optagne ryttere", async () => {
  // 12 ryttere. Etapeløbet står med de 6 SVAGESTE (forældet udtagelse); tildelingen vil
  // give det de 6 bedste og flytte de 6 svageste til endagsløbet.
  const { state, seasonId } = staleStartScenario({ riders: 12, tourRiders: [6, 7, 8, 9, 10, 11], participation: false });
  const tourBefore = state.race_entries.filter((e) => e.race_id === "TOUR").map((e) => e.rider_id).sort();
  const supabase = withStaleFirstRaceRead(makeSupabase(state, { enforceDayInvariant: true, batchRpc: true }), "TOUR");
  const res = await runRaceEntryGenerator({ supabase, seasonId, dryRun: false, now: STALE_START_NOW });
  assert.equal(res.failed_units, 0, `ingen fejlet enhed (fejl: ${(res.errors || []).join("; ")})`);
  assert.equal(res.replanned_units, 1, "enheden tælles som planlagt om, så det kan ses i loggen");
  const inRace = (id) => state.race_entries.filter((e) => e.race_id === id).map((e) => e.rider_id).sort();
  assert.deepEqual(inRace("TOUR"), tourBefore, "det frosne løbs felt er urørt");
  assert.deepEqual(inRace("ONEDAY"), ["t1-r0", "t1-r1", "t1-r2", "t1-r3", "t1-r4", "t1-r5"], "endagsløbet fyldes med de 6 frie ryttere");
});

test("#9283 (Codex 18/12): manuelle rækker i et aflyst løb samme dag låser ikke rytterne fra det åbne løb", async () => {
  const control = seedFrozenScenario({ withFrozen: false });
  await runRaceEntryGenerator({ supabase: makeSupabase(control.state, { batchRpc: true }), seasonId: control.seasonId, dryRun: false, now: FROZEN_NOW });
  const { state, seasonId } = seedFrozenScenario({ sameDay: true });
  // Spilleren havde selv sat 6 ryttere i løbet, før det blev aflyst. Databasen binder dem ikke længere.
  state.race_entries = [0, 1, 2, 3, 4, 5].map((i) => ({ race_id: "X", rider_id: `t1-r${i}`, team_id: "t1", race_role: i ? "helper" : "captain", is_auto_filled: false }));
  const result = await runRaceEntryGenerator({ supabase: makeSupabase(state, { batchRpc: true }), seasonId, dryRun: false, now: FROZEN_NOW });
  assert.equal(result.failed_units, 0);
  assert.equal(rowsOf(state, "X").length, 6, "det aflyste løbs rækker røres ikke");
  assert.deepEqual(rowsOf(state, "N"), rowsOf(control.state, "N"), "det åbne løb får samme udtagelse som uden det aflyste løb");
});
