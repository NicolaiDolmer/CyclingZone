import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { runGrowthSnapshotTick } from "./growthSnapshotLifecycle.js";
import { PGlite } from "@electric-sql/pglite";

test("UTC snapshot SQL finalizes new rows and protects prior data", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const sql = name => readFile(new URL("../../database/" + name, import.meta.url), "utf8");
  const first = await sql("2026-08-03-growth-snapshots-3196.sql");
  const baseline = await sql("2026-09-14-5215-growth-snapshot-ltv-ex-vat.sql");
  const lifecycle = await sql("2026-12-01-8975-growth-snapshot-utc.sql");
  // Freeze only the SQL clock, so the real calculation and lifecycle logic run.
  const freeze = text => text.replace(/\b(?:now|transaction_timestamp)\(\)/g, "current_setting('test.clock')::timestamptz");
  const read = async query => (await db.query(query)).rows;
  const clock = value => db.query("SELECT set_config('test.clock', $1, false)", [value]);
  const snapshot = async date => (await db.query("SELECT * FROM public.growth_metric_snapshots WHERE snapshot_date = $1", [date])).rows[0];

  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS 'SELECT current_setting(''request.jwt.claim.role'',true)';
    SET request.jwt.claim.role = 'service_role';
    CREATE TABLE auth.users(id int, created_at timestamptz);
    CREATE TABLE public.users(id int, last_seen timestamptz);
    CREATE TABLE public.player_events(user_id int, created_at timestamptz);
    CREATE TABLE public.subscriptions(
      created_at timestamptz, current_period_end timestamptz,
      alunta_subscription_id text, status text, plan_interval text
    );
    CREATE TABLE public.nps_responses(created_at timestamptz, score int);
    INSERT INTO public.users VALUES (1,'2026-03-01 20:00Z'), (2,'2026-03-02 00:01Z');
    INSERT INTO public.player_events VALUES (1,'2026-03-01 22:00Z'), (2,'2026-03-02 00:00Z');
  `);
  await db.exec(first.match(/CREATE TABLE IF NOT EXISTS public\.growth_metric_snapshots \([\s\S]*?\n\);/)[0]);
  await db.exec("GRANT SELECT, INSERT, UPDATE ON public.growth_metric_snapshots TO service_role");
  await db.exec(freeze(baseline));
  await db.exec("SET ROLE service_role");
  await clock("2026-02-28T15:00:00Z");
  await db.exec("SELECT public.compute_daily_growth_snapshot(DATE '2026-02-28')");
  await clock("2026-03-01T22:00:00Z");
  await db.exec("SELECT public.compute_daily_growth_snapshot(DATE '2026-03-01')");
  const before = await snapshot("2026-03-01");
  assert.ok(before.generated_at < new Date("2026-03-02T00:00:00Z"));
  await db.exec("RESET ROLE");
  await db.exec(freeze(lifecycle));
  await db.exec(freeze(lifecycle));
  assert.deepEqual(await read("SELECT has_function_privilege('authenticated', 'public.refresh_growth_snapshot_utc(date, boolean)', 'execute') AS exposed"), [{exposed:false}]);
  await db.exec("SET ROLE service_role; SET TIME ZONE 'America/Los_Angeles'");
  const run = async (date, finalize) => db.query("SELECT public.refresh_growth_snapshot_utc($1::date, $2::boolean)", [date, finalize]);
  const legacy = await snapshot("2026-02-28");
  await run("2026-02-28", true);
  assert.deepEqual(await snapshot("2026-02-28"), legacy);
  await run("2026-03-01", false);
  assert.equal((await snapshot("2026-03-01")).managed_utc, true);
  await run("2026-03-01", true);
  assert.equal((await snapshot("2026-03-01")).generated_at.toISOString(), "2026-03-01T22:00:00.000Z");
  await clock("2026-03-02T00:05:00Z");
  // Commit succeeds, but the first response is lost. Retry only the lost date.
  const attempts = [];
  await runGrowthSnapshotTick({
    now: new Date("2026-03-02T00:05:00Z"),
    sleepFn: async () => {},
    supabase: { async rpc(name, args) {
      assert.equal(name, "refresh_growth_snapshot_utc");
      attempts.push(args.p_snapshot_date);
      await run(args.p_snapshot_date, args.p_finalize);
      if (args.p_finalize && attempts.filter(date => date === args.p_snapshot_date).length === 1) {
        await clock("2026-03-02T00:05:05Z");
        return { status: 522, error: { message: "connection timed out" } };
      }
      return { error: null };
    } },
  });
  assert.deepEqual(attempts, ["2026-03-01", "2026-03-02", "2026-03-01"]);
  const closed = await snapshot("2026-03-01");
  assert.equal(closed.generated_at.toISOString(), "2026-03-02T00:05:00.000Z");
  assert.equal(closed.dau, 1);
  await clock("2026-03-02T00:06:00Z");
  await run("2026-03-01", true);
  await run("2026-03-01", false);
  assert.deepEqual(await snapshot("2026-03-01"), closed);
  // Simulate an earlier transaction reaching the locked row after finalization.
  await clock("2026-03-01T23:59:59Z");
  await run("2026-03-01", false);
  assert.deepEqual(await snapshot("2026-03-01"), closed);
  await clock("2026-03-02T00:06:00Z");
  await db.exec("RESET ROLE; DELETE FROM public.growth_metric_snapshots WHERE snapshot_date = '2026-03-01'; SET ROLE service_role");
  await run("2026-03-01", true);
  assert.equal((await snapshot("2026-03-01")).generated_at.toISOString(), "2026-03-02T00:06:00.000Z");
  await run("2026-03-02", false);
  assert.equal((await snapshot("2026-03-02")).generated_at.toISOString(), "2026-03-02T00:06:00.000Z");
});
