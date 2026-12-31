// #9684: the stage claim with its own lease, on the real SQL and the real client builder.
// PGlite by default. With CZ_TEST_PG_BIN (the folder with initdb and pg_ctl) the same tests run on
// PostgreSQL 17, and the tests with two workers at the same time run too.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { NATIVE } from "./testdb/openTestDb.ts";
import { STAGE_CLAIM_LEASE_MS, STAGE_WRITE_TABLES, stageClaimProtocol, tryClaimStage } from "./stageClaim.js";
import { file, id, MIGRATION, NO_DEADLOCK, openClaimDb, REST_IMAGE, restClient, sqlClient, WAY_BACK } from "./__fixtures__/stageClaim9684Db.js";

const RACE = id(1);
const NOW = new Date("2026-12-24T12:00:00Z"); // the moment the game says it is; leases use the database's own clock
const LOST = { status: 409, benign: true, stageClaimLost: true };
const one = async (db, sql, params) => Object.values((await db.query(sql, params)).rows[0] ?? {})[0];
const addRace = (db, raceId = RACE, { stages = 1, done = 0 } = {}) =>
  db.query("INSERT INTO races(id,stages,stages_completed) VALUES($1,$2,$3)", [raceId, stages, done]);
const claimStage = (db, raceId = RACE, stageIndex = 0) => tryClaimStage(sqlClient(db), { raceId, stageIndex });
const leaseOf = (db, raceId = RACE) => one(db, "SELECT lease_id FROM race_stage_claims WHERE race_id=$1", [raceId]);
// The owner went silent. Set as the new functions would, so the lease itself is untouched.
const expire = (db, raceId = RACE) => db.exec(`BEGIN; SELECT set_config('cz.stage_claim_9684','on',true);
  UPDATE race_stage_claims SET claimed_at=now()-interval '16 minutes' WHERE race_id='${raceId}'; COMMIT;`);
const resultArgs = (raceId, stageNumber = 1, total = 1) => ({ p_race_id: raceId, p_stage_index: stageNumber - 1, p_stage_number: stageNumber,
  p_total_stages: total, p_result_rows: [{ rider_id: id(3), rank: 1, result_type: "stage" }] });
// The statements of the old protocol (adminSimulateRace.js, and every worker before #9684).
const oldSteal = db => db.query("UPDATE race_stage_claims SET claimed_at=now(), claimed_by='old' WHERE race_id=$1 AND stage_index=0 RETURNING race_id", [RACE]);
const oldRelease = db => db.query("DELETE FROM race_stage_claims WHERE race_id=$1 AND stage_index=0", [RACE]);

test("#9684: the migration and the code have the same list of tables", async () => {
  const sql = await file(MIGRATION);
  const list = sql.match(/tables text\[\] := ARRAY\[([\s\S]*?)\]/)[1].match(/'(\w+)'/g).map(name => name.slice(1, -1));
  assert.deepEqual(list, [...STAGE_WRITE_TABLES]);
});

async function ownership(db, client) {
  const claim = raceId => tryClaimStage(client, { raceId, stageIndex: 0 });
  for (const [n, resume] of [[1, false], [2, true]]) {
    const raceId = id(n);
    await addRace(db, raceId);
    const state = async () => (await db.query(`SELECT c.lease_id, r.status, r.stages_completed, r.finalize_state,
      (SELECT count(*)::int FROM race_results WHERE race_id=r.id) AS results FROM races r JOIN race_stage_claims c ON c.race_id=r.id WHERE r.id=$1`, [raceId])).rows[0];
    const a = await claim(raceId);
    assert.equal(a.claimed, true);
    if (resume) {
      assert.equal((await a.resultClient.rpc("apply_stage_result", resultArgs(raceId))).data.lock_won, true);
      await a.checkpoint({ done: ["write"] });
    }
    await expire(db, raceId);
    const attempts = await Promise.all([claim(raceId), claim(raceId)]);
    assert.equal(attempts.filter(x => x.claimed).length, 1, "one takeover wins");
    const b = attempts.find(x => x.claimed);
    const before = await state();
    // Every table of the list refuses the old owner and accepts the new one, for all three statements.
    for (const table of STAGE_WRITE_TABLES.filter(name => name !== "races")) {
      for (const [attempt, code] of [[a, "P9684"], [b, undefined]]) {
        const write = [attempt.client.from(table).insert({ race_id: raceId, note: "x" }), attempt.client.from(table).update({ note: "y" }).eq("race_id", raceId),
          attempt.client.from(table).delete().eq("race_id", raceId)];
        for (const request of write) assert.equal((await request).error?.code, code, `${table} ${code ?? "accepted"}`);
      }
    }
    assert.equal((await a.client.from("races").update({ status: "completed" }).eq("id", raceId)).error.code, "P9684");
    await assert.rejects(a.guardCallback(() => assert.fail("sent by the old owner"))(), LOST);
    for (const attempt of [() => a.renew(), () => a.checkpoint(null), () => a.checkpoint({ done: ["stale"] }), () => a.complete(1),
      () => a.resultClient.rpc("apply_stage_result", resultArgs(raceId)), () => a.cancel("cancel_race_without_field")({ now: NOW })]) {
      await assert.rejects(attempt(), LOST);
    }
    await a.release();
    assert.deepEqual(await state(), before, "the old owner changed nothing");
    assert.equal((await claim(raceId)).claimed, false);
    if (!resume) assert.equal((await b.resultClient.rpc("apply_stage_result_with_finalize_9615", resultArgs(raceId))).data.lock_won, true);
    assert.equal(await b.checkpoint({ done: ["write", "standings"] }), true);
    assert.deepEqual((await state()).finalize_state, { done: ["write", "standings"] });
    await b.complete(1);
    await b.checkpoint(null);
    const { lease_id: lease, ...rest } = await state();
    assert.ok(lease);
    assert.deepEqual(rest, { status: "completed", stages_completed: 1, finalize_state: null, results: 1 });
  }
}

test("#9684: a lost claim can write nothing, and the next owner finishes the stage", async t => {
  const { db } = await openClaimDb(t);
  await ownership(db, sqlClient(db));
});

test("#9684: the same through a real PostgREST, so the header reaches the database", {
  skip: !(NATIVE && REST_IMAGE) && "CZ_TEST_PG_BIN and CZ9684_REST_IMAGE are not set", timeout: 240_000,
}, async t => {
  const { db } = await openClaimDb(t);
  await ownership(db, await restClient(t, db));
});

test("#9684: a release lets the next attempt start at once", async t => {
  const { db } = await openClaimDb(t);
  await addRace(db);
  const a = await claimStage(db);
  assert.deepEqual(await claimStage(db), { claimed: false, heldBy: (await db.query("SELECT claimed_by FROM race_stage_claims")).rows[0].claimed_by });
  await a.release();
  assert.equal((await claimStage(db)).claimed, true);
});

test("#9684: an old worker's takeover ends the new worker's lease at once", async t => {
  const { db } = await openClaimDb(t);
  await addRace(db);
  const owner = await claimStage(db);
  await expire(db);
  assert.equal((await oldSteal(db)).rows.length, 1);
  assert.equal(await leaseOf(db), null);
  await assert.rejects(owner.renew(), LOST);
  assert.equal((await owner.client.from("race_stage_moments").insert({ race_id: RACE })).error.code, "P9684");
  // The old worker releases its own claim as it always has.
  await oldRelease(db);
  assert.equal(await one(db, "SELECT count(*)::int FROM race_stage_claims"), 0);
});

test("#9684: an old worker's late release leaves a new worker's live claim alone", async t => {
  const { db } = await openClaimDb(t);
  await addRace(db);
  await db.query("INSERT INTO race_stage_claims(race_id,stage_index,claimed_at,claimed_by) VALUES($1,0,now()-interval '16 minutes','old')", [RACE]);
  const owner = await claimStage(db);
  assert.equal(owner.claimed, true, "a silent old worker is taken over");
  await oldRelease(db);
  await owner.renew();
  assert.equal((await claimStage(db)).claimed, false);
  // A lease nobody renews is not protected for ever, and neither is a race that is deleted.
  await expire(db);
  await oldRelease(db);
  assert.equal(await one(db, "SELECT count(*)::int FROM race_stage_claims"), 0);
  assert.equal((await claimStage(db)).claimed, true);
  await db.query("DELETE FROM races WHERE id=$1", [RACE]);
  assert.equal(await one(db, "SELECT count(*)::int FROM race_stage_claims"), 0);
});

test("#9684: the old protocol gives the same rows with and without the migration", async t => {
  const seenWith = {};
  // Each its own subtest, so one database and its roles are gone before the next.
  const run = (name, migration) => t.test(name, async t => {
    const { db } = await openClaimDb(t, { migration });
    await addRace(db);
    const insert = () => db.query("INSERT INTO race_stage_claims(race_id,stage_index,claimed_at,claimed_by) VALUES($1,0,'2026-01-01','a') ON CONFLICT DO NOTHING RETURNING race_id", [RACE]);
    const seen = [(await insert()).rows, (await insert()).rows];
    seen.push((await db.query("UPDATE race_stage_claims SET claimed_at='2026-01-02', claimed_by='b' WHERE race_id=$1 AND claimed_at='2026-01-01' RETURNING race_id", [RACE])).rows);
    seen.push((await db.query("UPDATE race_stage_claims SET claimed_at='2026-01-03' WHERE race_id=$1 AND claimed_at='2026-01-01' RETURNING race_id", [RACE])).rows);
    seen.push((await db.query("SELECT race_id,stage_index,claimed_at,claimed_by FROM race_stage_claims")).rows);
    for (const table of STAGE_WRITE_TABLES.filter(name => name !== "races")) {
      seen.push((await db.query(`INSERT INTO ${table}(race_id,note) VALUES($1,'x') RETURNING *`, [RACE])).rows,
        (await db.query(`UPDATE ${table} SET note='y' RETURNING *`)).rows, (await db.query(`DELETE FROM ${table} RETURNING *`)).rows);
    }
    seen.push((await db.query("DELETE FROM race_stage_claims RETURNING race_id")).rows);
    seenWith[name] = seen;
  });
  await run("with", undefined);
  await run("without", "");
  assert.ok(seenWith.with.length > 50);
  assert.deepEqual(seenWith.with, seenWith.without);
});

test("#9684: a marker never overwrites a later stage, and progress that does not fit is an alarm", async t => {
  const { db } = await openClaimDb(t);
  await addRace(db, RACE, { stages: 3, done: 1 });
  const owner = await claimStage(db);
  await db.exec(`UPDATE races SET stages_completed=2, finalize_state='{"stage_number":2}'`);
  assert.equal(await owner.checkpoint({ done: ["write"] }), false);
  assert.equal(await owner.checkpoint(null), false);
  assert.deepEqual(await one(db, "SELECT finalize_state FROM races"), { stage_number: 2 });
  const last = await tryClaimStage(sqlClient(db), { raceId: RACE, stageIndex: 2 });
  for (const attempt of [() => last.complete(3), () => last.complete(2)]) await assert.rejects(attempt(), err => err.code === "P9686" && !err.benign);
  const early = await tryClaimStage(sqlClient(db), { raceId: RACE, stageIndex: 3 });
  await assert.rejects(early.checkpoint(null), err => err.code === "P9686");
  // A race whose counter ran past its stages is finished, as today, instead of failing every minute.
  await db.exec("UPDATE races SET stages_completed=4");
  await last.complete(3);
  assert.deepEqual((await db.query("SELECT status, stages_completed FROM races")).rows, [{ status: "completed", stages_completed: 3 }]);
});

test("#9684: a missing migration gives the old claim, another error does not", async t => {
  const { db } = await openClaimDb(t, { migration: "" });
  await addRace(db);
  t.mock.method(console, "warn", () => {});
  assert.equal(await claimStage(db), null);
  await assert.rejects(tryClaimStage({ rpc: async () => ({ error: new Error("no answer") }) }, { raceId: RACE, stageIndex: 0 }), /no answer/);
});

test("#9684: a network error on a renewal does not stop the stage, a lost claim does", async t => {
  t.mock.method(console, "error", () => {});
  let failure = new Error("fetch failed");
  const claim = await tryClaimStage({ rpc: async name => name === "try_stage_claim_9684" ? { data: { lease_id: id(9) } } : { error: failure } }, { raceId: RACE, stageIndex: 0 });
  await claim.renew();
  assert.equal(await claim.guardCallback(async x => x)("sent"), "sent");
  await assert.rejects(claim.checkpoint(null), /fetch failed/);
  await claim.release();
  failure = { code: "P9684", message: "Stage ownership changed" };
  await assert.rejects(claim.renew(), LOST);
  await claim.release();
});

test("#9684: a race without a field is cancelled through the claim", async t => {
  const { db } = await openClaimDb(t);
  await addRace(db);
  await db.query("INSERT INTO race_stage_schedule VALUES($1,1,$2::timestamptz-interval '1 minute')", [RACE, NOW.toISOString()]);
  const owner = await claimStage(db);
  assert.equal(await owner.cancel("cancel_race_without_field")({ now: NOW }), "cancelled");
  assert.equal(await owner.cancel("cancel_race_missed_date")({ now: NOW }), "already_cancelled");
});

test("#9684: only \"on\" turns the claim on, and a typing error is said out loud once", t => {
  const warn = t.mock.method(console, "warn", () => {});
  for (const value of [undefined, "", " ", "off", " off "]) assert.equal(stageClaimProtocol(value), "off");
  assert.equal(warn.mock.callCount(), 0);
  for (const value of ["ON", "true", "1"]) assert.equal(stageClaimProtocol(value), "off");
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(stageClaimProtocol("on"), "on");
});

test("#9684: a write outside the list still goes through, with a warning", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const { db } = await openClaimDb(t);
  await addRace(db);
  const owner = await claimStage(db);
  assert.equal((await owner.client.from("app_config").insert({ key: "x" })).error, null);
  assert.match(warn.mock.calls.at(-1).arguments[0], /app_config is not covered/);
});

test("#9684: every table the stage's own modules write to is covered", async () => {
  const runner = await readFile(new URL("./raceRunner.js", import.meta.url), "utf8");
  // Written after the race with the ordinary client, or by other callers of the same modules.
  const other = { race_results: "only inside apply_stage_result, which checks the claim itself", riders: "parked moves, matched on the parked team, and the reputation, worked out from scratch",
    app_config: "switches", race_entry_clears: "the manager's own click", rider_watchlist: "a full sale",
    team_youth_race_opt_outs: "the manager's own choice", user_milestones: "written once per manager, a second time changes nothing" };
  const written = new Map();
  // reputationPersist.js is one step further down: raceRunner calls it through reputationHook.js.
  for (const path of ["./raceRunner.js", "./reputationPersist.js", ...[...runner.matchAll(/from\s+["'](\.\/[^"']+)["']/g)].map(m => m[1])]) {
    const code = path === "./raceRunner.js" ? runner : await readFile(new URL(path, import.meta.url), "utf8");
    for (const m of code.matchAll(/from\(\s*(?:["'](\w+)["']|([A-Z]\w+))\s*\)\s*\.(?:insert|upsert|update|delete)\(/g)) {
      written.set(m[1] ?? code.match(new RegExp(`const ${m[2]}\\s*=\\s*["'](\\w+)["']`))?.[1] ?? m[2], path);
    }
  }
  assert.ok(written.size > 10, "the scan finds the writes");
  // Exactly the exceptions, so a new table has to be put on the list or be explained here.
  assert.deepEqual([...written.keys()].filter(table => !STAGE_WRITE_TABLES.includes(table)).sort(), Object.keys(other).sort());
});

// Everything the migration can change: tables' columns, triggers, functions with their rights, constraints.
const shape = async db => (await db.query(`
  SELECT 'column' AS kind, table_name || '.' || column_name || ' ' || data_type AS what FROM information_schema.columns WHERE table_schema='public'
  UNION ALL SELECT 'trigger', pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'function', pg_get_functiondef(oid) || coalesce(proacl::text,'') FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind='f'
  UNION ALL SELECT 'constraint', conrelid::regclass || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace='public'::regnamespace
  ORDER BY 1,2`)).rows;

test("#9684: the way back leaves the database as it was, and the migration can come again", async t => {
  const { db } = await openClaimDb(t, { migration: "" });
  await addRace(db);
  await db.query("INSERT INTO race_stage_claims(race_id,stage_index,claimed_at,claimed_by) VALUES($1,0,'2026-01-01','a')", [RACE]);
  const rows = async () => (await db.query("SELECT race_id,stage_index,claimed_at,claimed_by FROM race_stage_claims")).rows;
  const [before, claims] = [await shape(db), await rows()];
  await db.exec(await file(MIGRATION));
  await db.exec(await file(NO_DEADLOCK));
  assert.notDeepEqual(await shape(db), before);
  // Twice: the file can be run again after a run that gave up, or by mistake.
  for (let i = 0; i < 2; i += 1) {
    await db.exec(await file(WAY_BACK));
    assert.deepEqual(await shape(db), before);
    assert.deepEqual(await rows(), claims);
  }
  await db.exec(await file(MIGRATION));
  await db.exec(await file(NO_DEADLOCK));
  await db.query("DELETE FROM race_stage_claims");
  assert.equal((await claimStage(db)).claimed, true);
});

test("#9684: the way back refuses while an attempt still has its lease", async t => {
  const { db } = await openClaimDb(t);
  await addRace(db);
  const before = await shape(db);
  assert.equal((await claimStage(db)).claimed, true);
  await assert.rejects(db.exec(await file(WAY_BACK)), /Turn CZ_STAGE_CLAIM_9684 off/);
  await db.exec("ROLLBACK");
  assert.deepEqual(await shape(db), before);
  await expire(db);
  await db.exec(await file(WAY_BACK));
  assert.equal(await one(db, "SELECT count(*)::int FROM race_stage_claims"), 1);
});

const native = { skip: !NATIVE && "CZ_TEST_PG_BIN is not set", timeout: 120_000 };
async function waitsForLock(watcher, pid) {
  for (let i = 0; i < 200; i += 1) {
    if (await one(watcher, "SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1", [pid]) === "Lock") return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail("the statement never waited on a lock");
}
const tagged = async (db, lease, stage = 0) => {
  await db.exec("BEGIN");
  await db.query("SELECT set_config('request.headers',$1,true)", [JSON.stringify({ "x-cz-stage-claim": JSON.stringify({ race: RACE, stage, lease }) })]);
};

test("#9684 PG17: a takeover waits for the owner's write, and a renewed claim is not taken", native, async t => {
  const { db, connect } = await openClaimDb(t);
  await addRace(db);
  await claimStage(db);
  const lease = await leaseOf(db);
  await expire(db);
  const [owner, other] = [await connect(), await connect()];
  const pid = await one(other, "SELECT pg_backend_pid()");
  await owner.exec("BEGIN");
  await owner.query("SELECT stage_claim_write_9684($1,0,$2,'renew','{}')", [RACE, lease]);
  const takeover = claimStage(other);
  await waitsForLock(db, pid);
  await owner.exec("COMMIT");
  assert.equal((await takeover).claimed, false);
  // Halfway through a guarded write the takeover waits too; afterwards the old owner is refused.
  await expire(db);
  await tagged(owner, lease);
  await owner.query("INSERT INTO race_stage_moments(race_id) VALUES($1)", [RACE]);
  const second = claimStage(other);
  await waitsForLock(db, pid);
  await owner.exec("COMMIT");
  assert.equal((await second).claimed, true);
  await tagged(owner, lease);
  await assert.rejects(owner.query("DELETE FROM race_stage_moments"), { code: "P9684" });
  await owner.exec("ROLLBACK");
  assert.equal(await one(db, "SELECT count(*)::int FROM race_stage_moments"), 1);
});

test("#9684 PG17: an old takeover and a new worker never wait for each other", native, async t => {
  const { db, connect } = await openClaimDb(t);
  await addRace(db);
  await claimStage(db);
  const lease = await leaseOf(db);
  const [owner, other] = [await connect(), await connect()];
  // The owner is writing: the old takeover answers "held" at once and changes nothing.
  await owner.exec("BEGIN");
  await owner.query("SELECT stage_claim_write_9684($1,0,$2,'renew','{}')", [RACE, lease]);
  await owner.exec("COMMIT; BEGIN; SELECT 1 FROM races FOR UPDATE");
  await other.exec("SET lock_timeout = '1s'");
  assert.equal((await oldSteal(other)).rows.length, 0);
  await owner.exec("COMMIT");
  assert.equal(await leaseOf(db), lease);
  assert.equal((await oldSteal(other)).rows.length, 1);
  assert.equal(await leaseOf(db), null);
  // An old worker is changing its claim: the new takeover answers "held" at once.
  await db.exec("UPDATE race_stage_claims SET claimed_at=now()-interval '16 minutes'");
  await owner.exec("BEGIN; SELECT 1 FROM race_stage_claims FOR UPDATE");
  assert.equal((await claimStage(other)).claimed, false);
  await owner.exec("COMMIT");
  assert.equal((await claimStage(other)).claimed, true);
});

test("#9684 PG17: an old takeover that is under way stops nobody on another stage", native, async t => {
  const { db, connect } = await openClaimDb(t);
  await addRace(db);
  const [lease, next] = [0, 1].map(stage => db.query("SELECT try_stage_claim_9684($1,$2,'new',900000) AS claim", [RACE, stage]).then(({ rows }) => rows[0].claim.lease_id));
  const [old, writer, stepper, other] = [await connect(), await connect(), await connect(), await connect()];
  await other.exec("SET lock_timeout = '1s'");
  await old.exec("BEGIN");
  await old.query("UPDATE race_stage_claims SET claimed_at=clock_timestamp() WHERE race_id=$1 AND stage_index=0", [RACE]);
  // Its own stage: a write is refused at once, because the transaction could hold the race.
  await tagged(other, await lease);
  await assert.rejects(other.query("INSERT INTO race_stage_moments(race_id) VALUES($1)", [RACE]), { code: "P9684" });
  await other.exec("ROLLBACK");
  // A renewal holds nothing yet, so it waits. So does the write for the next stage.
  const pids = await Promise.all([stepper, writer].map(worker => one(worker, "SELECT pg_backend_pid()")));
  const renewal = one(stepper, "SELECT stage_claim_write_9684($1,0,$2,'renew','{}')", [RACE, await lease]);
  await tagged(writer, await next, 1);
  const write = writer.query("INSERT INTO race_stage_moments(race_id) VALUES($1)", [RACE]);
  for (const pid of pids) await waitsForLock(db, pid);
  // The old takeover gives up, so both owners still have their stage.
  await old.exec("ROLLBACK");
  await write;
  await writer.exec("COMMIT");
  assert.equal(await renewal, true);
});

test("#9684 PG17: one worker's parallel writes do not wait for each other", native, async t => {
  const { db, connect } = await openClaimDb(t);
  await addRace(db);
  await claimStage(db);
  const lease = await leaseOf(db);
  const workers = await Promise.all([connect(), connect(), connect()]);
  for (const [i, worker] of workers.entries()) {
    await worker.exec("SET lock_timeout = '1s'");
    await tagged(worker, lease);
    await worker.query(`INSERT INTO ${["race_incidents", "race_stage_passages", "rider_condition"][i]}(race_id) VALUES($1)`, [RACE]);
  }
  await Promise.all(workers.map(worker => worker.exec("COMMIT")));
});

const GAVE_UP = { code: "55P03" };
test("#9684 PG17: a game transaction that meets the migration always wins", native, async t => {
  for (const [first, then] of [["race_incidents", "races"], ["races", "notifications"], ["race_stage_claims", "races"]]) {
    for (const delay of [50, 600]) await t.test(`${first}, then ${then}, after ${delay} ms`, async t => {
      const { db, connect } = await openClaimDb(t, { migration: "" });
      await addRace(db);
      const game = await connect();
      const write = table => game.exec(table === "races" ? "UPDATE races SET stages=stages"
        : table === "race_stage_claims" ? `INSERT INTO race_stage_claims(race_id,stage_index) VALUES('${RACE}',0)`
          : `INSERT INTO ${table}(race_id) VALUES('${RACE}')`);
      await game.exec("BEGIN");
      await write(first);
      const migration = db.exec(await file(MIGRATION)).then(() => "done", err => err);
      await new Promise(resolve => setTimeout(resolve, delay));
      await write(then);
      await game.exec("COMMIT");
      const outcome = await migration;
      assert.ok(outcome === "done" || outcome.code === GAVE_UP.code, outcome.code);
      t.diagnostic(outcome === "done" ? "both went through" : "the migration gave up");
    });
  }
});

// The dangerous case: a game transaction that already waited when the migration came. PostgreSQL
// looks for a deadlock one second after a wait began, so a time limit alone does not save it.
test("#9684 PG17: two game transactions that wait for each other's rows survive the migration", native, async t => {
  for (const [sql, before] of [[MIGRATION, ""], [WAY_BACK, undefined]]) for (const headStart of [300, 700, 900]) await t.test(`${sql}, ${headStart} ms`, async t => {
    const { db, connect } = await openClaimDb(t, { migration: before });
    await db.exec("INSERT INTO rider_condition(note) VALUES('shared')");
    const [first, second] = [await connect(), await connect()];
    await first.exec("BEGIN; UPDATE rider_condition SET note='first'");
    await second.exec("BEGIN; INSERT INTO notifications(note) VALUES('second')");
    const waiting = second.exec("UPDATE rider_condition SET note='second'").then(() => "done", err => err.code);
    await new Promise(resolve => setTimeout(resolve, headStart));
    const migration = db.exec(await file(sql)).then(() => "done", err => err.code);
    await new Promise(resolve => setTimeout(resolve, 100));
    await first.exec(`INSERT INTO race_incidents(note) VALUES('first'); COMMIT`);
    assert.equal(await waiting, "done");
    await second.exec("COMMIT");
    assert.equal(await migration, "done");
  });
});

test("#9684 PG17: tables that get free one by one never keep the races waiting", native, async t => {
  const { db, connect } = await openClaimDb(t, { migration: "" });
  await addRace(db);
  const writer = await connect();
  const released = await Promise.all(["seasons", "race_entries", "race_withdrawals", "race_incidents"].map(async (table, i) => {
    const busy = await connect();
    await busy.exec(`BEGIN; LOCK TABLE ${table} IN ROW EXCLUSIVE MODE`);
    return () => new Promise(resolve => setTimeout(() => resolve(busy.exec("COMMIT")), 500 * (i + 1)));
  }));
  const work = Promise.all(released.map(release => release()));
  const migration = db.exec(await file(MIGRATION)).then(() => "done", err => err);
  let slowest = 0;
  for (const stop = Date.now() + 2_500; Date.now() < stop;) {
    const start = Date.now();
    await writer.exec("UPDATE races SET stages=stages");
    slowest = Math.max(slowest, Date.now() - start);
  }
  await work;
  await migration;
  t.diagnostic(`the slowest write to races took ${slowest} ms`);
  assert.ok(slowest < 1_500, `${slowest} ms`);
});

test("#9684 PG17: a busy table stops the migration quickly, and nothing of it is left behind", native, async t => {
  const { db, connect } = await openClaimDb(t, { migration: "" });
  const busy = await connect();
  await busy.exec("BEGIN; INSERT INTO rider_condition(note) VALUES('training')");
  await assert.rejects(db.exec(await file(MIGRATION)), GAVE_UP);
  await db.exec("ROLLBACK");
  assert.equal(await one(db, "SELECT count(*)::int FROM pg_proc WHERE proname LIKE '%9684'"), 0);
  assert.equal(await one(db, "SELECT count(*)::int FROM pg_trigger WHERE tgname LIKE '%9684'"), 0);
  await busy.exec("COMMIT");
  await db.exec(await file(MIGRATION));
  assert.equal(await one(db, "SELECT count(*)::int FROM pg_trigger WHERE tgname='guard_stage_write_9684'"), STAGE_WRITE_TABLES.length);
});

// DROP TRIGGER locks readers out too, so the way back must be as careful as the way in.
test("#9684 PG17: the way back never stops the game, and leaves nothing half done", native, async t => {
  await t.test("a game transaction wins, also one that has only read", async t => {
    for (const first of ["SELECT count(*) FROM notifications", `INSERT INTO race_incidents(race_id) VALUES('${RACE}')`]) await t.test(first, async t => {
      const { db, connect } = await openClaimDb(t);
      await addRace(db);
      const game = await connect();
      await game.exec("BEGIN");
      await game.exec(first);
      const back = db.exec(await file(WAY_BACK)).then(() => "done", err => err.code);
      await new Promise(resolve => setTimeout(resolve, 600));
      await game.exec("UPDATE races SET stages=stages; INSERT INTO notifications(note) VALUES('x'); COMMIT");
      assert.equal(await back, "done");
    });
  });
  await t.test("a table that stays busy", async t => {
    const { db, connect } = await openClaimDb(t);
    const before = await shape(db);
    const busy = await connect();
    await busy.exec("BEGIN; INSERT INTO rider_condition(note) VALUES('training')");
    await assert.rejects(db.exec(await file(WAY_BACK)), GAVE_UP);
    await db.exec("ROLLBACK");
    assert.deepEqual(await shape(db), before);
    await busy.exec("COMMIT");
  });
  await t.test("with readers and writers all the time", async t => {
    const { db, connect } = await openClaimDb(t);
    await addRace(db);
    let [stop, count, slowest] = [false, 0, 0];
    const traffic = await Promise.all([0, 1, 2, 3].map(async i => {
      const game = await connect();
      return async () => {
        for (let n = i; !stop; n += 1) {
          const table = STAGE_WRITE_TABLES[n % STAGE_WRITE_TABLES.length];
          const start = Date.now();
          await game.exec(n % 3 ? `SELECT count(*) FROM ${table}` : table === "races" ? "UPDATE races SET stages=stages" : `INSERT INTO ${table}(note) VALUES('x')`);
          [count, slowest] = [count + 1, Math.max(slowest, Date.now() - start)];
          await new Promise(resolve => setTimeout(resolve, 2));
        }
      };
    }));
    const running = Promise.all(traffic.map(run => run()));
    const started = Date.now();
    const outcome = await (async () => {
      for (let round = 0; round < 10; round += 1) {
        await db.exec(await file(WAY_BACK));
        await db.exec(await file(MIGRATION));
      }
      return "done";
    })().catch(err => err.code);
    const took = Date.now() - started;
    stop = true;
    await running;
    t.diagnostic(`${outcome}, ten times back and in again, after ${took} ms, ${count} statements, the slowest ${slowest} ms`);
    assert.equal(outcome, "done");
    assert.ok(slowest < 1_500, `${slowest} ms`);
  });
});

// The owner renews, marks and writes while other instances try to claim with both protocols, a
// withdrawal locks the race and a new race is being claimed. Counts errors by code.
// Runs for ms, and longer on a slow machine until enough has happened: the count is the proof, not the time.
const during = (ms, enough) => {
  const start = Date.now();
  return () => Date.now() < start + ms || (!enough() && Date.now() < start + 60_000);
};
async function crowd(t, migration, ms, enough) {
  const { db, connect } = await openClaimDb(t, { migration });
  await addRace(db);
  const owner = await claimStage(db);
  const lease = await leaseOf(db);
  const codes = {};
  let done = 0;
  const running = during(ms, () => enough(done, codes));
  const loop = async work => {
    const worker = await connect();
    while (running()) {
      try { await work(worker); done += 1; } catch (error) {
        codes[error.code] = (codes[error.code] ?? 0) + 1;
        await worker.exec("ROLLBACK");
      }
    }
  };
  const write = (worker, action, payload) => worker.query("SELECT stage_claim_write_9684($1,0,$2,$3,$4)", [RACE, lease, action, payload]);
  const insert = async (worker, table) => {
    await tagged(worker, lease);
    await worker.query(`INSERT INTO ${table}(race_id) VALUES($1)`, [RACE]);
    await worker.exec("COMMIT");
  };
  await Promise.all([
    loop(worker => write(worker, "renew", {})), loop(worker => write(worker, "renew", {})),
    loop(worker => write(worker, "checkpoint", { state: { done: ["write"] } })),
    loop(worker => insert(worker, "race_stage_moments")), loop(worker => insert(worker, "race_incidents")),
    ...[1, 2].map(() => loop(worker => worker.query("INSERT INTO race_stage_claims(race_id,stage_index,claimed_at,claimed_by) VALUES($1,0,now(),'old') ON CONFLICT DO NOTHING", [RACE]))),
    loop(worker => worker.query("SELECT try_stage_claim_9684($1,0,'other',$2)", [RACE, STAGE_CLAIM_LEASE_MS])),
    loop(async worker => {
      await worker.exec(`BEGIN; SELECT 1 FROM races WHERE id='${RACE}' FOR UPDATE; SELECT count(*) FROM race_stage_claims; COMMIT`);
    }),
  ]);
  return { codes, done, owner, db };
}

test("#9684 PG17: no deadlock with many workers on one race", native, async t => {
  const { codes, done, owner } = await crowd(t, undefined, 12_000, n => n > 2_000);
  t.diagnostic(`${done} transactions, errors ${JSON.stringify(codes)}`);
  assert.ok(done > 2_000);
  assert.deepEqual(codes, {});
  await owner.renew();
});

// Takeovers all the time, by both protocols: each worker takes the stage as if its owner had been
// silent, writes as the new owner and lets go. A lost claim is the expected answer, a deadlock is not.
test("#9684 PG17: no deadlock while old and new workers keep taking the stage from each other", native, async t => {
  const { db, connect } = await openClaimDb(t);
  await addRace(db);
  const codes = {}, count = { taken: 0, stolen: 0, written: 0 };
  const running = during(12_000, () => Object.values(count).every(n => n >= 100) && codes.P9684 > 0);
  const loop = async work => {
    const worker = await connect();
    while (running()) {
      try { await work(worker); } catch (error) {
        codes[error.code] = (codes[error.code] ?? 0) + 1;
        await worker.exec("ROLLBACK");
      }
    }
  };
  const fresh = async worker => {
    const claim = await one(worker, "SELECT try_stage_claim_9684($1,0,'new',1)", [RACE]);
    if (!claim.lease_id) return;
    count.taken += 1;
    await worker.query("SELECT stage_claim_write_9684($1,0,$2,'checkpoint','{}')", [RACE, claim.lease_id]);
    // One write per transaction, as PostgREST does it.
    for (const write of ["INSERT INTO race_stage_moments(race_id) VALUES($1)", "UPDATE races SET finalize_state=NULL WHERE id=$1"]) {
      await tagged(worker, claim.lease_id);
      await worker.query(write, [RACE]);
      // The claim read inside the writing transaction is still this worker's own.
      assert.equal(await leaseOf(worker), claim.lease_id);
      await worker.exec("COMMIT");
    }
    count.written += 1;
    await worker.query("SELECT stage_claim_write_9684($1,0,$2,'release','{}')", [RACE, claim.lease_id]);
  };
  const old = async worker => {
    await worker.query("INSERT INTO race_stage_claims(race_id,stage_index,claimed_at,claimed_by) VALUES($1,0,now(),'old') ON CONFLICT DO NOTHING", [RACE]);
    const seen = await one(worker, "SELECT claimed_at::text FROM race_stage_claims WHERE race_id=$1", [RACE]);
    const stolen = await worker.query("UPDATE race_stage_claims SET claimed_at=clock_timestamp(), claimed_by='old' WHERE race_id=$1 AND claimed_at=$2 RETURNING race_id", [RACE, seen ?? null]);
    count.stolen += stolen.rows.length;
    await worker.query("UPDATE races SET finalize_state=NULL WHERE id=$1", [RACE]);
    await oldRelease(worker);
  };
  await Promise.all([fresh, fresh, fresh, old, old,
    worker => worker.exec(`BEGIN; SELECT 1 FROM races WHERE id='${RACE}' FOR UPDATE; SELECT count(*) FROM race_stage_claims; COMMIT`)].map(loop));
  t.diagnostic(`${JSON.stringify(count)}, errors ${JSON.stringify(codes)}`);
  for (const n of Object.values(count)) assert.ok(n >= 100);
  assert.ok(codes.P9684 > 0, "claims were lost along the way");
  assert.deepEqual(Object.keys(codes), ["P9684"]);
});

// While the race row is being replaced, PostgreSQL can lock an old version of it and wait for the new
// one, even with SKIP LOCKED. That takes a transaction that ends within a few microseconds, so the
// loops run inside the database, thousands of times a second. Whether they meet it is still luck: on the
// first version it took one second on one machine and more than a minute on another. So this only looks
// for a deadlock that must not be there; the controls below show the two causes in a fixed order.
async function hammer(t, ms, enough) {
  const { db, connect } = await openClaimDb(t);
  await addRace(db);
  await claimStage(db);
  const lease = await leaseOf(db);
  await expire(db);
  await db.exec("CREATE TABLE rounds(worker text, n int)");
  const forAWhile = (name, work) => `CREATE PROCEDURE ${name}() LANGUAGE plpgsql AS $$
    DECLARE stop timestamptz := clock_timestamp() + interval '200 milliseconds'; n int := 0;
    BEGIN WHILE clock_timestamp() < stop LOOP n := n + 1; ${work} END LOOP;
    INSERT INTO rounds VALUES('${name}',n); COMMIT; END; $$;`;
  const tag = JSON.stringify({ "x-cz-stage-claim": JSON.stringify({ race: RACE, stage: 0, lease }) });
  await db.exec(forAWhile("other_write", `UPDATE races SET stages=stages WHERE id='${RACE}'; COMMIT;`)
    // Taken back at once, so there is always a lease to take over.
    + forAWhile("old_takeover", `UPDATE race_stage_claims SET claimed_at=clock_timestamp() WHERE race_id='${RACE}'; ROLLBACK;`)
    + forAWhile("owner_write", `PERFORM set_config('request.headers','${tag}',true); INSERT INTO race_stage_moments(race_id) VALUES('${RACE}'); ROLLBACK;`)
    + forAWhile("owner_step", `PERFORM set_config('request.headers','${tag}',true); PERFORM 1 FROM races WHERE id='${RACE}' FOR UPDATE; INSERT INTO race_incidents(race_id) VALUES('${RACE}'); ROLLBACK;`)
    + forAWhile("owner_renew", `PERFORM stage_claim_write_9684('${RACE}',0,'${lease}','renew','{}'); ROLLBACK;`));
  const codes = {}, names = {}, through = new Set();
  const running = during(ms, () => enough(through));
  await Promise.all(["other_write", "other_write", "old_takeover", "owner_write", "owner_step", "owner_renew"].map(async name => {
    const worker = await connect();
    names[await one(worker, "SELECT pg_backend_pid()")] = name;
    while (running()) {
      try { await worker.exec(`CALL ${name}()`); through.add(name); } catch (error) {
        codes[`${name} ${error.code}`] = (codes[`${name} ${error.code}`] ?? 0) + 1;
        if (error.code === "40P01") t.diagnostic(`${name}: ${error.detail.replace(/\b\d+\b/g, n => names[n] ?? n)}\n${error.where}`);
        await worker.exec("ROLLBACK");
      }
    }
  }));
  const { rows } = await db.query("SELECT worker, sum(n)::int AS n FROM rounds GROUP BY 1 ORDER BY 1");
  t.diagnostic(`rounds ${JSON.stringify(Object.fromEntries(rows.map(row => [row.worker, row.n])))}, errors ${JSON.stringify(codes)}`);
  return { rounds: rows, deadlocks: Object.keys(codes).filter(key => key.endsWith("40P01")) };
}

test("#9684 PG17: an old takeover never waits for a worker that waits for it", native, async t => {
  const { deadlocks, rounds } = await hammer(t, 12_000, through => through.size === 5);
  assert.deepEqual(deadlocks, []);
  assert.equal(rounds.length, 5, "every kind of worker got through");
});

// The first cause, without the luck: SKIP LOCKED waits every time here, as PostgreSQL makes it do in the
// rare moment, and each step begins when the step before is known to be waiting.
async function takeoverMeetsOwner(t, sql) {
  const waits = sql.replaceAll("FOR UPDATE SKIP LOCKED", "FOR UPDATE");
  assert.notEqual(waits, sql);
  const { db, connect } = await openClaimDb(t, { migration: waits });
  await addRace(db);
  await claimStage(db);
  const lease = await leaseOf(db);
  await expire(db);
  const [owner, old] = [await connect(), await connect()];
  const pid = await one(old, "SELECT pg_backend_pid()");
  await tagged(owner, lease);
  await owner.exec("SELECT 1 FROM races FOR UPDATE");
  // The old takeover has the claim in its hands and asks for the race.
  const takeover = oldSteal(old).then(({ rows }) => rows.length, error => error.code);
  await waitsForLock(db, pid);
  // The owner has the race and asks for the claim.
  const write = await owner.query("INSERT INTO race_incidents(race_id) VALUES($1)", [RACE]).then(() => "written", error => error.code);
  await owner.exec(write === "written" ? "COMMIT" : "ROLLBACK");
  return { write, takeover: await takeover };
}

test("#9684 PG17: control, the first version deadlocks when SKIP LOCKED waits", native, async t => {
  const outcome = await takeoverMeetsOwner(t, await file(MIGRATION));
  // PostgreSQL chooses which of the two it stops.
  assert.equal(Object.values(outcome).filter(code => code === "40P01").length, 1, JSON.stringify(outcome));
});

test("#9684 PG17: no deadlock even when SKIP LOCKED waits", native, async t => {
  // The owner stops at once instead of waiting, and the takeover goes through.
  assert.deepEqual(await takeoverMeetsOwner(t, await file(MIGRATION) + await file(NO_DEADLOCK)), { write: "P9684", takeover: 1 });
});

// The second cause: a guarded write could lock an old version of the race while it was being replaced.
test("#9684 PG17: nobody replaces the race during a guarded write, as they could in the first version", native, async t => {
  for (const [name, migration, expected] of [["the first version", await file(MIGRATION), "replaced"], ["now", undefined, "55P03"]]) await t.test(name, async t => {
    const { db, connect } = await openClaimDb(t, { migration });
    await addRace(db);
    await claimStage(db);
    const [owner, other] = [await connect(), await connect()];
    await tagged(owner, await leaseOf(db));
    await owner.query("INSERT INTO race_incidents(race_id) VALUES($1)", [RACE]);
    await other.exec("SET lock_timeout = '500ms'");
    assert.equal(await other.exec("UPDATE races SET stages=stages").then(() => "replaced", error => error.code), expected);
    await owner.exec("COMMIT");
  });
});

test("#9684 PG17: control, the same crowd finds the deadlock when the claim is locked before the race", native, async t => {
  const sql = await file(MIGRATION);
  const wrong = sql.replace("SELECT stages_completed INTO progress FROM public.races WHERE id=p_race_id FOR UPDATE;", "SELECT stages_completed INTO progress FROM public.races WHERE id=p_race_id;");
  assert.notEqual(wrong, sql);
  const { codes, done } = await crowd(t, wrong, 12_000, (_, seen) => seen["40P01"] > 0);
  t.diagnostic(`${done} transactions, errors ${JSON.stringify(codes)}`);
  assert.ok(codes["40P01"] > 0, "the crowd is close enough to see it");
});
