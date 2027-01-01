import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { betaDatabase2176 } from "./__fixtures__/marketBeta2176Db.js";
import { demote, promote, resolveDemoteSalary } from "./academyTransfer.js";
import { claimTransferUnderTeamLock } from "./autoAccept2176.js";
import { runBaseValueBackfill } from "./backfillCores.js";
import { CONSEQUENCE_LAYERS } from "./boardConsequences.js";
import { applyBatchExtension, quoteBatchExtension } from "./contractBatchExtension.js";
import { computeContractExtension, computeFrozenSalary, contractOnAcquirePatch } from "./contractSeed.js";
import { FIXTURE_LEVEL_SALARY_MODEL } from "./__fixtures__/salaryLevel9003.js";
import { LEVEL_SALARY_CONFIG_KEY } from "./salaryLevelModel.ts";
import { refreshChangedRiderValues } from "./riderValueRefresh.js";
import { VALUATION_ABILITY_COLUMNS } from "./riderValuation.js";
import { runSundayValueSweep } from "./sundayValueSweep.js";
import { pgSupabase } from "./testdb/pgSupabase.ts";

const uuid = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const SELLER = uuid(4), BUYER = uuid(2), FIRST = uuid(201), SECOND = uuid(202), NO_ABILITIES = uuid(203);
const SUNDAY = "2026-06-21T18:00:00Z";
const migration = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");
const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];
const noNotify = async () => {};

async function setup(t) {
  const db = await betaDatabase2176(t);
  await db.exec(`
    ALTER TABLE app_config ADD COLUMN updated_at timestamptz;
    ALTER TABLE seasons ADD COLUMN number integer, ADD COLUMN status text;
    INSERT INTO seasons VALUES ('${uuid(30)}', 3, 'active');
    CREATE TABLE races (id uuid PRIMARY KEY, season_id uuid, scheduled_for timestamptz, status text, stages_completed integer, squad text);
    CREATE TABLE race_entries (rider_id uuid, race_id uuid REFERENCES races(id));
    CREATE TABLE admin_log (created_at timestamptz, meta jsonb, action_type text);
    CREATE TABLE pending_rider_releases (id uuid PRIMARY KEY, rider_id uuid, status text, team_id uuid, race_id uuid);
    CREATE TABLE board_consequences (team_id uuid, status text, layer integer, severity integer);
    CREATE TABLE academy_graduation (id uuid PRIMARY KEY, rider_id uuid, team_id uuid, status text,
      season_id uuid, from_squad text, to_squad text, created_at timestamptz);
    ALTER TABLE riders ADD COLUMN firstname text, ADD COLUMN lastname text, ADD COLUMN birthdate date,
      ADD COLUMN potentiale numeric, ADD COLUMN primary_type text, ADD COLUMN secondary_type text,
      ADD COLUMN valuation_type text, ADD COLUMN archetype_draw jsonb, ADD COLUMN best_role text,
      ADD COLUMN best_role_rating integer, ADD COLUMN current_production_value integer, ADD COLUMN retirement_announced boolean;
    CREATE TABLE rider_derived_abilities (
      rider_id uuid PRIMARY KEY, ability_caps jsonb, ${VALUATION_ABILITY_COLUMNS.map((key) => `${key} numeric`).join(", ")}
    );
    INSERT INTO riders (id, team_id, firstname, lastname, birthdate, potentiale, valuation_type,
      salary, contract_length, contract_end_season, current_production_value)
    VALUES ('${FIRST}', '${SELLER}', 'Fixture', 'One', '2008-05-01', 4.5, 'tt', 417, 2, 4, 1),
           ('${SECOND}', '${SELLER}', 'Fixture', 'Two', '2007-05-01', 4.5, 'gc', 501, 2, 4, 1),
           ('${NO_ABILITIES}', '${SELLER}', 'Fixture', 'Missing', '2008-05-01', 4.5, 'gc', 630, 2, 4, 1234);
    INSERT INTO riders (id, team_id, contract_end_season)
    SELECT ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, '${SELLER}', 5 FROM generate_series(204, 218) n;
    UPDATE riders SET contract_end_season = 5 WHERE id = '${uuid(101)}';
    INSERT INTO rider_derived_abilities (rider_id, ${VALUATION_ABILITY_COLUMNS.join(", ")})
      VALUES ('${FIRST}', ${VALUATION_ABILITY_COLUMNS.map(() => 41).join(", ")}),
             ('${SECOND}', ${VALUATION_ABILITY_COLUMNS.map(() => 65).join(", ")});
  `);
  await db.exec(await migration("2026-09-20-5443-rider-production-value-model.sql"));
  await db.exec(await migration("2026-10-30-7390-private-config.sql"));
  const squads = await migration("2026-09-24-5432-squad-caps-rpc.sql");
  await db.exec(squads.slice(squads.indexOf("CREATE OR REPLACE FUNCTION public.count_team_squad_members"),
    squads.indexOf("-- ─── 2. demote_rider_to_academy")));
  await db.exec(await migration("2026-10-10-5917-demote-allow-listed.sql"));
  await db.exec(await migration("2026-08-30-4419-rider-value-sunday-log.sql"));
  const publication = await migration("2026-12-31-9003-sunday-value-publication.sql");
  await db.exec(publication);
  await db.exec(publication);
  return db;
}

const setModel = (db, id) => db.query("UPDATE app_config SET value = to_jsonb($1::text) WHERE key = 'rider_production_value_model'", [id]);
const seedLevel1 = (db, model = FIXTURE_LEVEL_SALARY_MODEL) => db.query(
  "INSERT INTO private_config(key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
  [LEVEL_SALARY_CONFIG_KEY, JSON.stringify(model)],
);
const swept = (db, stamp, overrides = {}) => runSundayValueSweep({
  supabase: pgSupabase(db), now: new Date(stamp), captureExceptionFn: noNotify, ...overrides,
});
const backfill = (db) => runBaseValueBackfill(pgSupabase(db), { dryRun: false });

test("#9003: PG settles a transfer and extension, keeps academy contracts frozen, and restores the v4 basis", async (t) => {
  const db = await setup(t);
  const rows = async () => (await db.query(`
    SELECT id, team_id, squad, salary, contract_length, contract_end_season, base_value, current_production_value
    FROM riders WHERE id IN ($1, $2, $3) ORDER BY id
  `, [FIRST, SECOND, NO_ABILITIES])).rows;
  const contract = ({ salary, contract_length, contract_end_season }) => ({ salary, contract_length, contract_end_season });
  assert.equal((await one(db, "SELECT value FROM app_config WHERE key = 'rider_production_value_model'")).value, "v4");
  assert.equal((await swept(db, "2026-06-14T18:00:00Z")).ran, true);
  const v4 = await rows();

  await seedLevel1(db);
  await setModel(db, "level1");
  await db.exec(`
    CREATE FUNCTION interrupt_value_refresh() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture interruption'; END; $$;
    CREATE TRIGGER interrupt_value_refresh BEFORE UPDATE OF current_production_value ON riders
     FOR EACH ROW WHEN (NEW.id = '${SECOND}') EXECUTE FUNCTION interrupt_value_refresh();
  `);
  const interrupted = await swept(db, SUNDAY);
  assert.equal(interrupted.skipped, "value_refresh_failed");
  assert.equal(interrupted.claimReleased, true);
  assert.equal(await one(db, "SELECT run_date FROM rider_value_sunday_log WHERE run_date = '2026-06-21'"), undefined);
  assert.deepEqual(await rows(), v4, "failed publication rolls back all rider writes");

  await db.exec("DROP TRIGGER interrupt_value_refresh ON riders");
  const resumed = await swept(db, "2026-06-21T19:00:00Z");
  assert.equal(resumed.ran, true);
  assert.equal(resumed.valueRefresh.written, 2);
  assert.equal((await one(db, "SELECT completed_at IS NOT NULL AS completed FROM rider_value_sunday_log WHERE run_date = '2026-06-21'")).completed, true);
  const level1 = await rows();
  assert.notEqual(level1[1].current_production_value, v4[1].current_production_value);
  assert.deepEqual(level1[2], v4[2]);
  assert.deepEqual(level1.map(contract), v4.map(contract));
  assert.deepEqual(level1.map((row) => row.base_value), v4.map((row) => row.base_value));

  const supabase = pgSupabase(db);
  const movement = { teamId: SELLER, riderId: FIRST, seasonNumber: 3, now: new Date(SUNDAY), notify: noNotify };
  const down = await demote(supabase, movement);
  assert.equal(down.newSalary, resolveDemoteSalary(level1[0]));
  assert.equal((await rows())[0].squad, "u23");
  assert.ok((await backfill(db)).written > 0);
  assert.deepEqual(contract((await rows())[0]), contract(v4[0]));
  assert.equal((await promote(supabase, { ...movement, getMarketState: async () => ({ future_count: 18 }) })).salary, v4[0].salary);
  assert.equal((await rows())[0].squad, "senior");

  const price = 100_000, dealId = uuid(900);
  const payment = (buyer, deal) => ({
    type: buyer ? "transfer_out" : "transfer_in", amount: buyer ? -price : price,
    actor_type: "api", source_path: "transferExecution.executeTransferOffer",
    reason_code: buyer ? "transfer_purchase" : "transfer_sale", related_entity_type: "transfer",
    related_entity_id: deal, idempotency_key: `transfer_${buyer ? "buyer" : "seller"}:${deal}`,
  });
  const acquire = (rider, deal) => claimTransferUnderTeamLock(supabase, {
    riderId: rider.id, sellerTeamId: SELLER, buyerTeamId: BUYER, marketBeta: true, deferRegistration: false,
    acquirePatch: contractOnAcquirePatch(rider, 3), now: new Date(SUNDAY), activeSeasonNumber: 3,
    maxRiders: 30, price, dealId: deal, buyerPayload: payment(true, deal), sellerPayload: payment(false, deal), riderRestore: {},
  });
  const transfer = await acquire((await rows())[0], dealId);
  assert.equal(transfer.data?.id, FIRST);
  assert.equal((await rows())[0].team_id, BUYER);
  assert.deepEqual(contract((await rows())[0]), contract(v4[0]));
  const balances = (await db.query("SELECT id, balance FROM teams WHERE id IN ($1, $2) ORDER BY id", [BUYER, SELLER])).rows;
  assert.deepEqual(balances.map((row) => Number(row.balance)), [1_000_000 - price, 1_000_000 + price]);

  await db.query("UPDATE riders SET salary = NULL, contract_length = NULL, contract_end_season = NULL WHERE id = $1", [SECOND]);
  const unsigned = (await rows())[1];
  assert.equal((await acquire(unsigned, uuid(901))).data?.id, SECOND);
  const newlySigned = (await rows())[1];
  assert.equal(newlySigned.salary, computeFrozenSalary(level1[1]));
  assert.notEqual(newlySigned.salary, computeFrozenSalary(v4[1]));

  const args = { supabase, teamId: BUYER, body: { items: [{ riderId: FIRST, seasons: 1 }] } };
  const quote = await quoteBatchExtension(args);
  assert.equal(quote.status, 200);
  const expected = computeFrozenSalary(level1[0]);
  assert.notEqual(expected, v4[0].salary);
  assert.equal(quote.body.riders[0].newSalary, expected);
  assert.equal(computeContractExtension({ ...level1[0], currentSeason: 3 }).salary, expected);
  await db.query("INSERT INTO board_consequences VALUES ($1, 'active', $2, $3)", [BUYER, CONSEQUENCE_LAYERS.SALARY_CAP, v4[0].salary]);
  assert.equal((await applyBatchExtension(args)).status, 403);
  assert.deepEqual(contract((await rows())[0]), contract(v4[0]));
  await db.query("DELETE FROM board_consequences WHERE team_id = $1", [BUYER]);
  const signed = await applyBatchExtension(args);
  assert.equal(signed.status, 200);
  assert.equal(signed.body.riders[0].newSalary, expected);
  const beforeRollback = await rows();
  assert.equal(beforeRollback[0].salary, expected);

  await setModel(db, "v4");
  assert.equal((await swept(db, "2026-06-21T20:00:00Z")).skipped, "already_ran_today");
  assert.deepEqual(await rows(), beforeRollback);
  assert.equal((await swept(db, "2026-06-28T18:00:00Z")).ran, true);
  const restored = await rows();
  assert.deepEqual(restored.map((r) => r.current_production_value), v4.map((r) => r.current_production_value));
  assert.deepEqual(restored.map(contract), beforeRollback.map(contract));
  assert.equal((await swept(db, "2026-06-28T19:00:00Z")).skipped, "already_ran_today");
  assert.deepEqual(await rows(), restored);
});

test("#9003: academy backfill preserves the live contract before, during and after level1", async (t) => {
  const db = await setup(t);
  await seedLevel1(db);
  await db.query("UPDATE riders SET is_academy = true, squad = 'u23' WHERE id = $1", [FIRST]);
  const rider = () => one(db, "SELECT salary, contract_length, contract_end_season, current_production_value FROM riders WHERE id = $1", [FIRST]);
  const before = await rider();
  await backfill(db);
  const v4 = await rider();
  assert.notEqual(v4.current_production_value, before.current_production_value);
  assert.deepEqual(v4, { ...before, current_production_value: v4.current_production_value });
  await setModel(db, "level1");
  await backfill(db);
  const level1 = await rider();
  assert.notEqual(level1.current_production_value, v4.current_production_value);
  assert.deepEqual(level1, { ...before, current_production_value: level1.current_production_value });
  await setModel(db, "v4");
  await backfill(db);
  assert.deepEqual(await rider(), v4);
});

test("#9003: fresh claim blocks, two stale-claim contenders elect one owner, and an old publisher is fenced", async (t) => {
  const db = await setup(t);
  await seedLevel1(db);
  await setModel(db, "level1");
  await db.exec(`
    INSERT INTO app_config(key, value) VALUES ('rider_valuation_model', '"v6"');
    CREATE TABLE value_writes (id uuid);
    CREATE FUNCTION count_value_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO value_writes VALUES (NEW.id); RETURN NEW; END; $$;
    CREATE TRIGGER count_value_write AFTER UPDATE OF current_production_value ON riders
    FOR EACH ROW EXECUTE FUNCTION count_value_write();
  `);
  const { promise: beforePublish, resolve: pauseReached } = Promise.withResolvers();
  const { promise: resume, resolve: resumeOld } = Promise.withResolvers();
  const original = pgSupabase(db);
  const errors = [];
  const observed = { ...original, async rpc(name, args) {
    const result = await original.rpc(name, args);
    if (result.error) errors.push(result.error.message);
    return result;
  } };
  const previousDate = "2026-06-14";
  const previousToken = uuid(990);
  assert.equal((await original.rpc("claim_sunday_value_run", {
    p_run_date: previousDate, p_token: previousToken, p_now: `${previousDate}T18:00:00Z`,
  })).data, true);
  const paused = swept(db, SUNDAY, { supabase: {
    ...original,
    async rpc(name, args) {
      if (name === "publish_sunday_values") {
        pauseReached();
        await resume;
      }
      return original.rpc(name, args);
    },
  } });
  let oldResult;
  try {
    await Promise.race([beforePublish, paused.then(() => assert.fail("attempt finished before publication"))]);
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM value_writes")).n, 0);
    assert.equal((await swept(db, "2026-06-21T18:29:59Z")).skipped, "already_ran_today");
    const contenders = await Promise.all([
      swept(db, "2026-06-21T18:30:00Z", { supabase: observed }),
      swept(db, "2026-06-21T18:30:00Z", { supabase: observed }),
    ]);
    assert.deepEqual(contenders.map((result) => result.ran).sort(), [false, true], JSON.stringify({ contenders, errors }));
    assert.deepEqual(contenders.find((result) => result.ran).phase, { step: 1, advanced: true });
  } finally {
    resumeOld();
    oldResult = await paused;
  }
  assert.equal(oldResult.skipped, "claim_lost");
  assert.equal((await swept(db, "2026-06-21T19:00:00Z")).skipped, "already_ran_today");
  assert.deepEqual(await original.rpc("publish_sunday_values", {
    p_run_date: previousDate, p_token: previousToken, p_now: `${previousDate}T18:00:00Z`,
    p_updates: [], p_scanned: 0, p_price_model: "v6", p_wage_model: "v4", p_phase_step: 2,
  }), { data: null, error: null });
  assert.equal((await one(db, "SELECT value FROM app_config WHERE key = 'rider_value_phase_step'")).value, 1);
  const writes = (await db.query("SELECT id, count(*)::int AS n FROM value_writes GROUP BY id ORDER BY id")).rows;
  assert.deepEqual(writes, [{ id: FIRST, n: 1 }, { id: SECOND, n: 1 }]);
});

test("#9003: missing or invalid level1 leaves wages intact, alarms and still publishes prices", async (t) => {
  const db = await setup(t);
  await setModel(db, "level1");
  for (const [stamp, reason] of [[SUNDAY, "missing"], ["2026-06-28T18:00:00Z", "invalid"]]) {
    if (reason === "invalid") await seedLevel1(db, { ...FIXTURE_LEVEL_SALARY_MODEL, salaries: [] });
    await db.query("UPDATE riders SET base_value = 1 WHERE id = $1", [FIRST]);
    await assert.rejects(refreshChangedRiderValues(pgSupabase(db)), new RegExp(`level1 salary model.*${reason}`));
    const lines = [], alarms = [];
    const result = await swept(db, stamp, {
      log: (line) => lines.push(line),
      captureExceptionFn: (_error, context) => alarms.push(context.tags.stage),
    });
    assert.equal(result.ran, true);
    assert.equal(result.valueRefresh.productionSkipped, true);
    assert.equal(result.valueRefresh.productionChanged, 0);
    assert.equal(result.valueRefresh.modelId, "v4");
    assert.deepEqual(alarms, ["wage-model"]);
    assert.ok(lines.some((line) => line.includes("ALARM") && line.includes(reason)));
    assert.ok(lines.some((line) => line.includes("price model v4") && line.includes("wage model skipped")));
    const after = await one(db, "SELECT base_value, current_production_value, salary FROM riders WHERE id = $1", [FIRST]);
    assert.ok(after.base_value > 1);
    assert.equal(after.current_production_value, 1);
    assert.equal(after.salary, 417);
  }
});

for (const [table, failingKey] of [["app_config", "rider_production_value_model"], ["private_config", null]]) {
  test(`#9003: a failed wage read in ${table} releases the day, and the next hour writes the wage basis`, async (t) => {
    const db = await setup(t);
    if (table === "private_config") {
      await seedLevel1(db);
      await setModel(db, "level1");
    }
    const original = pgSupabase(db);
    const failing = { ...original, from(name) {
      const query = original.from(name);
      if (name !== table) return query;
      return { ...query, select: (...columns) => ({ eq: (column, key) => !failingKey || key === failingKey
        ? { maybeSingle: async () => ({ data: null, error: { message: "timeout" } }) }
        : original.from(name).select(...columns).eq(column, key) }) };
    } };
    const first = await swept(db, SUNDAY, { supabase: failing, log() {}, captureExceptionFn() {} });
    assert.deepEqual([first.ran, first.skipped, first.claimReleased], [false, "value_refresh_failed", true]);
    const basis = async () => (await one(db, "SELECT current_production_value FROM riders WHERE id = $1", [FIRST])).current_production_value;
    assert.equal(await basis(), 1);
    assert.equal((await swept(db, "2026-06-21T19:00:00Z")).ran, true);
    assert.ok(await basis() > 1);
  });
}

test("#9003: a rider created between two pages cannot make the publication fail", async (t) => {
  const db = await setup(t);
  await db.exec(`INSERT INTO riders (id, team_id) SELECT ('00000000-0000-0000-0001-' || lpad(n::text, 12, '0'))::uuid, '${SELLER}' FROM generate_series(1, 1000) n`);
  // Den sidste rytter på første side skal have evner: så kommer netop han med to gange, når en ny id lander foran ham.
  const last = (await one(db, "SELECT id FROM riders ORDER BY id OFFSET 999 LIMIT 1")).id;
  await db.query(`INSERT INTO rider_derived_abilities (rider_id, ${VALUATION_ABILITY_COLUMNS.join(", ")})
    VALUES ($1, ${VALUATION_ABILITY_COLUMNS.map(() => 50).join(", ")})`, [last]);
  await db.query("UPDATE riders SET birthdate = '2007-05-01', potentiale = 4, valuation_type = 'gc' WHERE id = $1", [last]);
  const original = pgSupabase(db);
  let pages = 0;
  const growing = { ...original, from(name) {
    const query = original.from(name);
    if (name !== "riders") return query;
    const then = query.then.bind(query);
    query.then = (ok, fail) => then(async (result) => {
      pages += 1;
      if (pages === 1) await db.query("INSERT INTO riders (id, team_id) VALUES ($1, $2)", [uuid(1), SELLER]);
      return result;
    }).then(ok, fail);
    return query;
  } };
  const lines = [];
  const result = await swept(db, SUNDAY, { supabase: growing, log: (line) => lines.push(line) });
  assert.equal(result.ran, true, lines.join("\n"));
  assert.ok(pages > 1);
  assert.equal(result.valueRefresh.written, 3);
  assert.ok((await one(db, "SELECT base_value FROM riders WHERE id = $1", [last])).base_value > 0);
});

for (const committed of [true, false]) {
  test(`#9003: a lost publication answer is reported as ${committed ? "published when the values are written" : "failed when nothing is written"}`, async (t) => {
    const db = await setup(t);
    const original = pgSupabase(db);
    const lossy = { ...original, async rpc(name, args) {
      if (name !== "publish_sunday_values") return original.rpc(name, args);
      if (committed) await original.rpc(name, args);
      return { data: null, error: { message: "fetch failed" } };
    } };
    const alarms = [];
    const result = await swept(db, SUNDAY, { supabase: lossy, captureExceptionFn: (error) => alarms.push(error.message) });
    assert.equal(result.ran, committed);
    if (committed) {
      assert.equal(result.valueRefresh.written, 2);
      assert.deepEqual(alarms, []);
      assert.equal((await swept(db, "2026-06-21T19:00:00Z")).skipped, "already_ran_today");
    } else {
      assert.deepEqual([result.skipped, result.claimReleased, alarms.length], ["value_refresh_failed", true, 1]);
      assert.equal((await swept(db, "2026-06-21T19:00:00Z")).ran, true);
    }
  });
}
