// #9667: exercise the standalone schema against the existing selection indexes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migration = name => readFile(new URL("../../database/" + name, import.meta.url), "utf8");

async function selectionDatabase(t) {
  const db = new PGlite();
  t.after(() => db.close());
  const roles = await migration("2026-06-12-race-entries-roles.sql");
  const stamp = await migration("2026-09-23-5246-late-fill-log.sql");
  const change = await migration("2026-12-21-9667-start-rescue-role.sql");
  const before = "SELECT * FROM race_entries ORDER BY rider_id";
  const rows = async () => (await db.query(before)).rows;
  await db.exec(`CREATE TABLE race_entries(
    race_id int, team_id int, rider_id int, is_auto_filled boolean,
    PRIMARY KEY (race_id, rider_id));
    ${roles}
    ${stamp.slice(stamp.indexOf("ALTER TABLE public.race_entries ADD COLUMN IF NOT EXISTS auto_filled_at"),
      stamp.indexOf("COMMENT ON COLUMN public.race_entries.auto_filled_at"))}
    INSERT INTO race_entries(race_id,team_id,rider_id,race_role,is_auto_filled) VALUES
      (1,1,1,'captain',false), (1,1,2,'sprint_captain',false), (1,2,3,'helper',true);`);
  return { db, rows, change };
}

test("retry after COMMIT validates the pending start rescue check without changing selections", async t => {
  const { db, rows, change } = await selectionDatabase(t);
  const original = await rows();
  const expected = original.map(row => ({ ...row, start_rescue_role: null }));
  const committed = change.match(/^[\s\S]*?^COMMIT;\s*$/m);
  assert.ok(committed, "expected a transaction boundary before validation");
  const validation = async () => (await db.query(`SELECT convalidated FROM pg_constraint
    WHERE conrelid='public.race_entries'::regclass
      AND conname='race_entries_start_rescue_role_check'`)).rows;

  await db.exec(committed[0]);
  assert.deepEqual(await validation(), [{ convalidated: false }]);
  assert.deepEqual(await rows(), expected);
  // NOT VALID still protects new writes before the historical scan.
  await assert.rejects(db.exec("UPDATE race_entries SET start_rescue_role='captain' WHERE rider_id=3"),
    /race_entries_start_rescue_role_check/);

  await db.exec(change);
  assert.deepEqual(await validation(), [{ convalidated: true }]);
  assert.deepEqual(await rows(), expected);
});

test("start rescue roles preserve old selections and survive interruption and replay", async t => {
  const { db, rows, change } = await selectionDatabase(t);
  const original = await rows();
  await db.exec(change);
  const migrated = await rows();
  assert.deepEqual(migrated, original.map(r => ({ ...r, start_rescue_role: null })));
  const insert = "INSERT INTO race_entries(race_id,team_id,rider_id,race_role,is_auto_filled,auto_filled_source,start_rescue_role) VALUES ";
  for (const role of ["captain", "sprint_captain"]) {
    await assert.rejects(db.exec(insert + `(1,1,4,'${role}',true,'start_rescue',null)`),
      new RegExp("uq_race_entries_" + role));
  }
  for (const values of [
    "'helper',false,null,'captain'", "'helper',true,null,'captain'",
    "'helper',true,'late_fill','captain'", "'hunter',true,'start_rescue','captain'",
    "'helper',true,'start_rescue','hunter'", "'helper',null,'start_rescue','sprint_captain'",
  ]) {
    await assert.rejects(db.exec(insert + "(1,1,4," + values + ")"), /race_entries_start_rescue_role_check/);
  }
  const fill = insert + "(1,1,4,'helper',true,'start_rescue','captain')," +
    "(1,1,5,'helper',true,'start_rescue','sprint_captain')";
  await db.exec("BEGIN; " + fill + "; ROLLBACK;");
  assert.deepEqual(await rows(), migrated);
  await db.exec(fill);
  const rescued = await rows();
  assert.deepEqual(rescued.slice(0, 3), migrated);
  assert.deepEqual(rescued.slice(3).map(r => r.start_rescue_role), ["captain", "sprint_captain"]);
  // After another injury a later rescue and a different team's selection
  // must still fit in a single insert, without rewriting either earlier role.
  await db.exec(insert + "(1,1,6,'helper',true,'start_rescue','captain')," +
    "(1,2,7,'captain',true,'start_rescue',null)");
  const retried = await rows();
  assert.deepEqual(retried.slice(0, 5), rescued);
  assert.equal(retried[5].start_rescue_role, "captain");
  assert.equal(retried[6].race_role, "captain");
  await db.exec(change);
  assert.deepEqual(await rows(), retried);
  assert.deepEqual((await db.query(`SELECT convalidated FROM pg_constraint
    WHERE conrelid='public.race_entries'::regclass AND conname='race_entries_start_rescue_role_check'`)).rows,
  [{ convalidated: true }]);
});
