import test from "node:test";
import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";
import {
  BUYER, EXPIRED, FINISHED, FREE_EXPIRED, NOT_STARTED, OTHER_TOUR, RACE as PG_TOUR, TEAM, client, prepareSystemRelease9258,
} from "./__fixtures__/systemRelease9258Db.js";
import { executePendingReleasesForRace, runDeferredTransferHealSweep } from "./deferredTransferHealSweep.js";
import { flushDeferredTransfersForRace } from "./stageRaceTransferDefer.js";
import { getPendingReleaseTradeIssue, getPendingReleaseSquadIssue, loadPendingReleasesForTeam, releaseDeferContext8153 } from "./riderReleaseDefer8153.js";

// Chainable Supabase-mock — samme opskrift som stageRaceTransferDefer.test.js's
// makeSupabase (delt afhængighedsgraf: riders/races/race_entries), da sweep'en
// genbruger getRidersInActiveStageRace + flushParkedRider fra samme modul.
function makeSupabase(cfg = {}) {
  const spy = { updates: [], notifies: [] };
  function builder() {
    const st = { table: null, ops: [] };
    const b = {
      from(t) { st.table = t; return b; },
      select(...a) { st.ops.push(["select", a]); return b; },
      eq(...a) { st.ops.push(["eq", a]); return b; },
      neq(...a) { st.ops.push(["neq", a]); return b; },
      gt(...a) { st.ops.push(["gt", a]); return b; },
      in(...a) { st.ops.push(["in", a]); return b; },
      not(...a) { st.ops.push(["not", a]); return b; },
      order(...a) { st.ops.push(["order", a]); return b; },
      delete(...a) { st.ops.push(["delete", a]); return b; },
      update(...a) { st.ops.push(["update", a]); return b; },
      range(...a) { st.ops.push(["range", a]); return Promise.resolve(resolve(st)); },
      then(f, r) { return Promise.resolve(resolve(st)).then(f, r); },
    };
    return b;
  }
  const has = (st, op) => st.ops.some((o) => o[0] === op);
  const argOf = (st, op) => { const o = st.ops.find((x) => x[0] === op); return o ? o[1] : null; };
  function resolve(st) {
    const { table } = st;
    if (table === "races") return { data: cfg.activeRaces ?? [], error: cfg.racesError ?? null };
    if (table === "race_entries") {
      if (has(st, "delete")) return { error: null }; // clearFutureRaceEntries delete
      if (has(st, "in")) return { data: cfg.overlapEntries ?? [], error: null }; // getRidersInActiveStageRace step 2
      return { data: [], error: null }; // clearFutureRaceEntries select
    }
    if (table === "riders") {
      if (has(st, "update")) {
        const payload = argOf(st, "update")[0];
        const guard = st.ops.filter((o) => o[0] === "eq").map((o) => o[1]);
        spy.updates.push({ payload, guard });
        const riderId = guard[0]?.[1];
        const alreadyFlushed = (cfg.alreadyFlushedIds || []).includes(riderId);
        return { data: alreadyFlushed ? [] : [{ id: riderId }], error: null };
      }
      if (has(st, "not")) return { data: cfg.parkedRiders ?? [], error: cfg.parkedError ?? null }; // hoved-kandidat-query
      return { data: [], error: null };
    }
    return { data: [], error: null };
  }
  return {
    from(t) { return builder().from(t); },
    _spy: spy,
    _notify: async (...args) => { spy.notifies.push(args); },
  };
}

test("kræver supabase-klient", async () => {
  await assert.rejects(() => runDeferredTransferHealSweep({ supabase: null }), /Supabase client required/);
});

test("ingen parkerede ryttere → no-op", async () => {
  const supa = makeSupabase({ parkedRiders: [] });
  const res = await runDeferredTransferHealSweep({ supabase: supa });
  assert.deepEqual(res, { candidates: 0, healed: 0, failed: 0, stillRacing: 0, errors: [] });
  assert.equal(supa._spy.updates.length, 0);
});

test("flusher en parkeret rytter der IKKE er i et aktivt etapeløb (#3330)", async () => {
  const supa = makeSupabase({
    parkedRiders: [{ id: "vasco", firstname: "Vasco", lastname: "Fernandes", pending_team_id: "team-hansen" }],
    activeRaces: [], // ingen aktive stage races overhovedet
  });
  const res = await runDeferredTransferHealSweep({
    supabase: supa,
    notifyTeamOwner: supa._notify,
    now: new Date("2026-08-04T12:00:00Z"),
  });
  assert.equal(res.candidates, 1);
  assert.equal(res.healed, 1);
  assert.equal(res.failed, 0);
  assert.equal(res.stillRacing, 0);
  assert.equal(supa._spy.updates.length, 1);
  assert.equal(supa._spy.updates[0].payload.team_id, "team-hansen");
  assert.equal(supa._spy.updates[0].payload.pending_team_id, null);
  assert.equal(supa._spy.updates[0].payload.acquired_at, "2026-08-04T12:00:00.000Z");
  assert.equal(supa._spy.notifies.length, 1);
  assert.equal(supa._spy.notifies[0][0], "team-hansen", "notificér den nye ejer");
});

test("IKKE flusher en rytter der er midt i et aktivt etapeløb", async () => {
  const supa = makeSupabase({
    parkedRiders: [{ id: "mid-race", firstname: "Mid", lastname: "Race", pending_team_id: "buyer-team" }],
    activeRaces: [{ id: "R1" }],
    overlapEntries: [{ rider_id: "mid-race" }],
  });
  const res = await runDeferredTransferHealSweep({ supabase: supa, notifyTeamOwner: supa._notify });
  assert.equal(res.candidates, 1);
  assert.equal(res.healed, 0);
  assert.equal(res.stillRacing, 1);
  assert.equal(supa._spy.updates.length, 0, "rytteren er midt i et løb — INGEN update-kald");
  assert.equal(supa._spy.notifies.length, 0);
});

test("blandet population: kun den ikke-racende rytter flushes", async () => {
  const supa = makeSupabase({
    parkedRiders: [
      { id: "stuck", firstname: "Stuck", lastname: "Rider", pending_team_id: "team-a" },
      { id: "racing", firstname: "Racing", lastname: "Rider", pending_team_id: "team-b" },
    ],
    activeRaces: [{ id: "R1" }],
    overlapEntries: [{ rider_id: "racing" }],
  });
  const res = await runDeferredTransferHealSweep({ supabase: supa, notifyTeamOwner: supa._notify });
  assert.equal(res.candidates, 2);
  assert.equal(res.healed, 1);
  assert.equal(res.stillRacing, 1);
  assert.equal(supa._spy.updates.length, 1);
  assert.equal(supa._spy.updates[0].guard[0][1], "stuck");
});

test("idempotent — genkørsel efter flush finder pending_team_id=null → 0 candidates → 0 healed", async () => {
  // Første kørsel: rytteren er stadig parkeret i cfg.parkedRiders (mock-fixturen
  // ændrer sig ikke af sig selv), men update-guarden simulerer at han ALLEREDE
  // blev flushet af et tidligere tick (0 rows tilbage).
  const supa = makeSupabase({
    parkedRiders: [{ id: "vasco", firstname: "Vasco", lastname: "Fernandes", pending_team_id: "team-hansen" }],
    activeRaces: [],
    alreadyFlushedIds: ["vasco"],
  });
  const res = await runDeferredTransferHealSweep({ supabase: supa, notifyTeamOwner: supa._notify });
  assert.equal(res.candidates, 1, "kandidat-queryen fandt stadig rækken (mock er statisk)");
  assert.equal(res.healed, 0, "men update-guarden (0 rows) gør flush'et til et no-op");
  assert.equal(supa._spy.notifies.length, 0, "ingen notifikation når intet blev flushet");
});

test("per-rytter isolation: én fejl stopper ikke resten af sweep'en", async () => {
  const supa = makeSupabase({
    parkedRiders: [
      { id: "fails", firstname: "Fail", lastname: "Rider", pending_team_id: "team-a" },
      { id: "ok", firstname: "Ok", lastname: "Rider", pending_team_id: "team-b" },
    ],
    activeRaces: [],
  });
  // Simpelt fejl-scenarie: notifyTeamOwner kaster for den ene rytter.
  let calls = 0;
  const notifyTeamOwner = async (teamId) => {
    calls += 1;
    if (teamId === "team-a") throw new Error("notify boomed");
  };
  const res = await runDeferredTransferHealSweep({ supabase: supa, notifyTeamOwner });
  assert.equal(res.candidates, 2);
  assert.equal(res.healed, 1, "kun 'ok'-rytteren tælles som healed");
  assert.equal(res.failed, 1);
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0].riderId, "fails");
  assert.equal(calls, 2, "begge ryttere blev forsøgt, fejlen isolerede ikke resten af loopet");
});

test("query-fejl på riders-kandidat-lookup kaster (så cron/monitorCron kan se DB-fejlen)", async () => {
  const supa = makeSupabase({ parkedError: { message: "permission denied for table riders" } });
  await assert.rejects(() => runDeferredTransferHealSweep({ supabase: supa }));
});

// ── #9499: låst af "Træn nu" med en plads i et løb, der ikke er startet ───────
// Etapeløbet TOUR er slut; rytteren står også i dagens løb SPRINT, og holdet har trykket
// "Træn nu". Holdskiftet og fyringen må først ske, når SPRINT er kørt.

const LOCK_NOW = new Date("2026-12-17T12:00:00Z");
const TOUR = { id: "tour", race_type: "stage_race", name: "Tour", squad: "senior", status: "completed", stages_completed: 3 };
const SPRINT = { id: "sprint", race_type: "single", name: "Sprint", squad: "senior", status: "scheduled", stages_completed: 0 };
const LOCKED = { id: "r1", firstname: "Test", lastname: "Rytter", team_id: "seller", pending_team_id: null, squad: "senior", is_academy: false, is_retired: false, birthdate: "2000-01-01" };
const ORDERED = { id: "rel1", rider_id: "r1", team_id: "seller", race_id: "tour", ordered_by: "manager", status: "pending" };

// Tabel-mock, der filtrerer og skriver rigtigt; races foldes ud på race_entries.
function lockDb({ rider = {}, race = {}, locked = true, releases = [], broken = null } = {}) {
  const tables = {
    riders: [{ ...LOCKED, ...rider }],
    races: [{ ...TOUR }, { ...SPRINT, ...race }],
    race_entries: ["tour", "sprint"].map((raceId) => ({ race_id: raceId, rider_id: "r1", team_id: "seller" })),
    race_stage_schedule: [{ race_id: "sprint", stage_number: 1, scheduled_at: "2026-12-17T17:00:00Z" }],
    training_train_now_locks: locked ? [{ rider_id: "r1", team_id: "seller", tick_date: "2026-12-17", pressed_at: "2026-12-17T08:00:00Z" }] : [],
    seasons: [{ id: "s", number: 6, status: "active" }],
    pending_rider_releases: releases.map((r) => ({ ...r })),
  };
  const get = (row, col) => col.split(".").reduce((value, key) => value?.[key], row);
  const db = {
    tables,
    from(table) {
      const filters = [];
      let write = null;
      let single = false;
      const run = () => {
        if (broken === table) return { data: null, error: { message: "timeout" } };
        const source = tables[table] ?? [];
        const view = (row) => (table === "race_entries" ? { ...row, races: tables.races.find((r) => r.id === row.race_id) } : row);
        const hit = source.filter((row) => filters.every((f) => f(view(row))));
        if (write === "delete") tables[table] = source.filter((row) => !hit.includes(row));
        else if (write) for (const row of hit) Object.assign(row, write);
        const data = hit.map((row) => ({ ...view(row) }));
        return { data: single ? data[0] ?? null : data, error: null };
      };
      const filter = (fn) => (col, val) => { filters.push((row) => fn(get(row, col), val)); return api; };
      const api = {
        select: () => api, order: () => api, limit: () => api,
        eq: filter((a, b) => a === b), neq: filter((a, b) => a !== b), gt: filter((a, b) => a > b),
        in: filter((a, b) => b.includes(a)),
        not: (col) => { filters.push((row) => get(row, col) != null); return api; },
        update: (patch) => { write = patch; return api; },
        delete: () => { write = "delete"; return api; },
        insert: () => Promise.resolve({ data: null, error: null }),
        range: (from, to) => { const res = run(); return Promise.resolve(res.data ? { ...res, data: res.data.slice(from, to + 1) } : res); },
        maybeSingle: () => { single = true; return Promise.resolve(run()); },
        then: (resolve, reject) => Promise.resolve(run()).then(resolve, reject),
      };
      return api;
    },
    async rpc(name, args) {
      assert.equal(name, "execute_pending_rider_release_8153");
      const row = tables.pending_rider_releases.find((r) => r.id === args.p_release_id);
      if (row.status !== "pending") return { data: { status: "already_done" }, error: null };
      row.status = "executed";
      tables.riders[0].team_id = null;
      return { data: { status: "executed" }, error: null };
    },
  };
  return db;
}
const placeInSprint = (db) => db.tables.race_entries.some((e) => e.race_id === "sprint" && e.rider_id === "r1");
const runSprint = (db) => Object.assign(db.tables.races[1], { status: "completed", stages_completed: 1 });
const sweep = (db) => runDeferredTransferHealSweep({ supabase: db, now: LOCK_NOW });

test("#9499: en låst rytters holdskifte venter, til dagens løb er kørt", async () => {
  const db = lockDb({ rider: { pending_team_id: "buyer" } });
  const waiting = await sweep(db);
  assert.equal(db.tables.riders[0].team_id, "seller");
  assert.equal(db.tables.riders[0].pending_team_id, "buyer", "skiftet er stadig planlagt");
  assert.equal(placeInSprint(db), true, "pladsen i dagens løb er bevaret");
  assert.deepEqual(waiting, { candidates: 1, healed: 0, failed: 0, stillRacing: 0, errors: [], waitingForLockedRace: 1 });

  runSprint(db);
  assert.equal((await sweep(db)).healed, 1);
  assert.equal(db.tables.riders[0].team_id, "buyer");
});

test("#9499: en låst rytters fyring venter, til dagens løb er kørt, og sker så én gang", async () => {
  const db = lockDb({ releases: [ORDERED] });
  const waiting = await sweep(db);
  assert.equal(db.tables.riders[0].team_id, "seller");
  assert.equal(db.tables.pending_rider_releases[0].status, "pending");
  assert.equal(placeInSprint(db), true, "pladsen i dagens løb er bevaret");
  assert.deepEqual(waiting.pendingReleases, { checked: 1, executed: 0, failed: 0, errors: [], waitingForLockedRace: 1 });

  runSprint(db);
  assert.equal((await sweep(db)).pendingReleases.executed, 1);
  assert.equal(db.tables.riders[0].team_id, null);
  assert.equal((await sweep(db)).pendingReleases, undefined);
});

test("#9499: fyringen venter også, når etapeløbet afsluttes før dagens andet løb", async () => {
  const db = lockDb({ releases: [ORDERED] });
  const res = await executePendingReleasesForRace(db, TOUR, { now: LOCK_NOW });
  assert.deepEqual(res, { executed: 0, failed: 0, errors: [], waitingForLockedRace: 1 });
  assert.equal(db.tables.riders[0].team_id, "seller");
  assert.equal(placeInSprint(db), true);
});

test("#9499: uden lås sker holdskifte og fyring straks som før", async () => {
  const moved = lockDb({ locked: false, rider: { pending_team_id: "buyer" } });
  assert.deepEqual(await sweep(moved), { candidates: 1, healed: 1, failed: 0, stillRacing: 0, errors: [] });
  assert.equal(moved.tables.riders[0].team_id, "buyer");
  const released = lockDb({ locked: false, releases: [ORDERED] });
  assert.deepEqual((await sweep(released)).pendingReleases, { checked: 1, executed: 1, failed: 0, errors: [] });
  assert.equal(released.tables.riders[0].team_id, null);
});

test("#9499: truppen afgøres som i flyt og fyr: en akademirytter uden ungdomstrup efter sæsonalder", async () => {
  const academy = { is_academy: true, squad: "senior", birthdate: "2006-01-01", pending_team_id: "buyer" };
  const youthRace = lockDb({ rider: academy, race: { squad: "u23" } });
  assert.equal((await sweep(youthRace)).waitingForLockedRace, 1);
  // En gammel plads i en anden trups løb køres ikke og holder ham ikke.
  const otherSquad = lockDb({ rider: { pending_team_id: "buyer" }, race: { squad: "u23" } });
  assert.equal((await sweep(otherSquad)).healed, 1);
});

test("#9499: kan låsen ikke læses, sker intet, og fejlen tælles", async (t) => {
  t.mock.method(console, "error", () => {});
  const moved = lockDb({ rider: { pending_team_id: "buyer" }, broken: "training_train_now_locks" });
  const res = await sweep(moved);
  assert.equal(res.healed, 0);
  assert.equal(res.failed, 1);
  assert.equal(moved.tables.riders[0].team_id, "seller");
  const released = lockDb({ releases: [ORDERED], broken: "training_train_now_locks" });
  assert.equal((await sweep(released)).failed, 1);
  assert.equal(released.tables.riders[0].team_id, "seller");
});

test("#9499: holdskiftet venter også, når etapeløbet afsluttes før dagens andet løb, og sker så i oprydningen", async () => {
  const db = lockDb({ rider: { pending_team_id: "buyer" } });
  const sent = [];
  const notifyTeamOwner = async (...args) => { sent.push(args); };
  assert.deepEqual(await flushDeferredTransfersForRace(db, TOUR, { now: LOCK_NOW, notifyTeamOwner }), { ridersFlushed: 0, riderIds: [] });
  assert.deepEqual([db.tables.riders[0].team_id, db.tables.riders[0].pending_team_id], ["seller", "buyer"]);
  assert.equal(placeInSprint(db), true, "pladsen i dagens løb er bevaret");
  assert.equal(sent.length, 0, "køberen får ikke besked, før rytteren er kommet");

  runSprint(db);
  assert.equal((await runDeferredTransferHealSweep({ supabase: db, now: LOCK_NOW, notifyTeamOwner })).healed, 1);
  assert.equal(db.tables.riders[0].team_id, "buyer");
  assert.equal(sent.length, 1);
});

test("#9499: uden lås flytter etapeløbets afslutning rytteren straks som før", async () => {
  const db = lockDb({ locked: false, rider: { pending_team_id: "buyer" } });
  assert.deepEqual(await flushDeferredTransfersForRace(db, TOUR, { now: LOCK_NOW }), { ridersFlushed: 1, riderIds: ["r1"] });
  assert.equal(db.tables.riders[0].team_id, "buyer");
});

test("#9499: kan låsen ikke læses ved etapeløbets afslutning, venter kun den rytter", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const db = lockDb({ rider: { pending_team_id: "buyer" }, broken: "training_train_now_locks" });
  // Holdkammeraten har ingen plads i et kommende løb og er derfor ikke berørt af læsefejlen.
  db.tables.riders.push({ ...LOCKED, id: "r2", pending_team_id: "buyer" });
  db.tables.race_entries.push({ race_id: "tour", rider_id: "r2", team_id: "seller" });
  assert.deepEqual(await flushDeferredTransfersForRace(db, TOUR, { now: LOCK_NOW }), { ridersFlushed: 1, riderIds: ["r2"] });
  assert.deepEqual([db.tables.riders[0].team_id, placeInSprint(db)], ["seller", true]);
  assert.equal(logged.mock.callCount(), 1);
});

test("#9499: afvisningerne nævner det løb, rytteren faktisk forlader holdet efter", async (t) => {
  const texts = async (db) => [
    (await getPendingReleaseTradeIssue(db, "r1")).body,
    (await getPendingReleaseSquadIssue(db, "r1")).body,
    (await releaseDeferContext8153(db, "r1")).issue.body,
  ].map((body) => [body.errorParams.race, body.error.includes(`after ${body.errorParams.race}`)]);
  const badge = async (db) => (await loadPendingReleasesForTeam(db, "seller")).map((r) => [r.raceId, r.raceName]);

  const held = lockDb({ releases: [ORDERED] });
  assert.deepEqual(await texts(held), [["Sprint", true], ["Sprint", true], ["Sprint", true]]);
  assert.deepEqual(await badge(held), [["tour", "Sprint"]]);
  const free = lockDb({ locked: false, releases: [ORDERED] });
  assert.deepEqual(await texts(free), [["Tour", true], ["Tour", true], ["Tour", true]]);
  assert.deepEqual(await badge(free), [["tour", "Tour"]]);

  // Kan låsen ikke læses, afvises handlen stadig, med løbet fra bestillingen.
  t.mock.method(console, "error", () => {});
  assert.deepEqual((await texts(lockDb({ releases: [ORDERED], broken: "training_train_now_locks" })))[0], ["Tour", true]);
});

// Samme forløb mod en rigtig database (AGENTS regel 43): vagten på riders, funktionen for den
// ventende frigivelse og oprydningen i pladserne er de rigtige. Fast ur, syntetiske data.
async function lockedPg(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await prepareSystemRelease9258(db);
  await db.exec(`
    ALTER TABLE races ADD COLUMN squad text NOT NULL DEFAULT 'senior';
    CREATE TABLE race_stage_schedule (race_id uuid, stage_number integer, scheduled_at timestamptz);
    CREATE TABLE training_train_now_locks (rider_id uuid, team_id uuid, tick_date text, pressed_at timestamptz);
    INSERT INTO race_entries(race_id, rider_id, team_id) VALUES ('${OTHER_TOUR}', '${EXPIRED}', '${TEAM}');
    INSERT INTO race_stage_schedule VALUES
      ('${OTHER_TOUR}', 1, '2026-12-28T19:00:00Z'), ('${NOT_STARTED}', 1, '2026-12-28T19:00:00Z');
    INSERT INTO training_train_now_locks VALUES
      ('${EXPIRED}', '${TEAM}', '2026-12-28', '2026-12-28T08:00:00Z'),
      ('${FREE_EXPIRED}', '${TEAM}', '2026-12-28', '2026-12-28T08:00:00Z');`);
  const base = client(db);
  // Fixturens klient folder ikke races ud; det ene opslag, låsen bruger, gøres her.
  const entriesWithRace = async (riderId) => ({
    error: null,
    data: (await db.query(`SELECT e.race_id, e.team_id, to_jsonb(r) AS races FROM race_entries e
      JOIN races r ON r.id = e.race_id WHERE e.rider_id = $1`, [riderId])).rows,
  });
  const supabase = {
    ...base,
    from(table) {
      const real = base.from(table);
      if (table !== "race_entries") return real;
      const select = (cols) => (cols.includes("races!inner(id") ? { eq: (_col, riderId) => entriesWithRace(riderId) } : real.select(cols));
      return { ...real, select };
    },
  };
  const first = async (sql, params) => (await db.query(sql, params)).rows[0];
  return {
    db,
    supabase,
    team: async (riderId) => (await first("SELECT team_id FROM riders WHERE id = $1", [riderId])).team_id,
    places: async (riderId, raceId) => (await first("SELECT count(*)::int AS n FROM race_entries WHERE rider_id = $1 AND race_id = $2", [riderId, raceId])).n,
    setRace: (raceId, status, stages) => db.query("UPDATE races SET status = $2, stages_completed = $3 WHERE id = $1", [raceId, status, stages]),
  };
}

test("#9499 database: fyringen venter gennem afslutning, genkørsel og selve løbet, og sker én gang", async (t) => {
  const { db, supabase, team, places, setRace } = await lockedPg(t);
  const sent = [];
  const opts = { now: FINISHED, notifyTeamOwner: async (...args) => { sent.push(args); } };
  const sweepPg = () => runDeferredTransferHealSweep({ supabase, ...opts });
  const ordered = await supabase.rpc("defer_system_release_9258", {
    p_rider_id: EXPIRED, p_team_id: TEAM, p_race_id: PG_TOUR.id, p_keep_agreed_deal: false, p_now: FINISHED.toISOString(),
  });
  assert.equal(ordered.data?.status, "pending", ordered.error?.message);
  await setRace(PG_TOUR.id, "completed", 4);

  assert.deepEqual(await executePendingReleasesForRace(supabase, PG_TOUR, opts), { executed: 0, failed: 0, errors: [], waitingForLockedRace: 1 });
  for (let i = 0; i < 2; i += 1) {
    const res = await sweepPg();
    assert.deepEqual([res.failed, res.pendingReleases.waitingForLockedRace], [0, 1]);
  }
  assert.deepEqual([await team(EXPIRED), await places(EXPIRED, OTHER_TOUR)], [TEAM, 1]);

  // Det låste løb går i gang: han kører det færdigt.
  await setRace(OTHER_TOUR, "scheduled", 1);
  assert.equal((await sweepPg()).pendingReleases.executed, 0);
  assert.equal(await team(EXPIRED), TEAM);

  await setRace(OTHER_TOUR, "completed", 4);
  assert.equal((await sweepPg()).pendingReleases.executed, 1);
  assert.equal((await sweepPg()).pendingReleases, undefined);
  assert.equal(await team(EXPIRED), null);
  assert.equal(sent.length, 1, "én besked");
  assert.deepEqual((await db.query("SELECT status FROM pending_rider_releases")).rows, [{ status: "executed" }]);
});

test("#9499 database: et parkeret holdskifte venter i oprydningen, til løbet er kørt", async (t) => {
  const { db, supabase, team, places, setRace } = await lockedPg(t);
  await db.query("UPDATE riders SET pending_team_id = $2 WHERE id = $1", [FREE_EXPIRED, BUYER]);
  const sweepPg = () => runDeferredTransferHealSweep({ supabase, now: FINISHED });
  const waiting = await sweepPg();
  assert.deepEqual([waiting.healed, waiting.failed, waiting.waitingForLockedRace], [0, 0, 1]);
  assert.deepEqual([await team(FREE_EXPIRED), await places(FREE_EXPIRED, NOT_STARTED)], [TEAM, 1]);

  await setRace(NOT_STARTED, "completed", 1);
  assert.equal((await sweepPg()).healed, 1);
  assert.equal((await sweepPg()).candidates, 0);
  assert.equal(await team(FREE_EXPIRED), BUYER);
});

test("#9499 database: et parkeret holdskifte venter, når etapeløbet afsluttes, og sker én gang i oprydningen", async (t) => {
  const { db, supabase, team, places, setRace } = await lockedPg(t);
  await db.query("INSERT INTO race_entries(race_id, rider_id, team_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [PG_TOUR.id, FREE_EXPIRED, TEAM]);
  await db.query("UPDATE riders SET pending_team_id = $2 WHERE id = $1", [FREE_EXPIRED, BUYER]);
  await setRace(PG_TOUR.id, "completed", 4);
  for (let i = 0; i < 2; i += 1) {
    assert.deepEqual(await flushDeferredTransfersForRace(supabase, PG_TOUR, { now: FINISHED }), { ridersFlushed: 0, riderIds: [] });
  }
  assert.deepEqual([await team(FREE_EXPIRED), await places(FREE_EXPIRED, NOT_STARTED)], [TEAM, 1]);

  await setRace(NOT_STARTED, "completed", 1);
  assert.equal((await runDeferredTransferHealSweep({ supabase, now: FINISHED })).healed, 1);
  assert.equal(await team(FREE_EXPIRED), BUYER);
  assert.deepEqual(await flushDeferredTransfersForRace(supabase, PG_TOUR, { now: FINISHED }), { ridersFlushed: 0, riderIds: [] });
});
