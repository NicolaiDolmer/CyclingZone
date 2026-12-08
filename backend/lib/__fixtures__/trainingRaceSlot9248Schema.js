import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import pg from "pg";

// Build the touched relations, functions and triggers from checked-in SQL. The
// order follows their dependencies. #6470 supplies the current commit RPC.
const migrations = [
  'schema.sql',
  '2026-05-08-teams-is-test-account.sql',
  '2026-05-15-founder-supporter-waitlist.sql',
  '2026-05-16-app-config.sql',
  '2026-06-04-race-engine-physiology-schema.sql',
  '2026-06-06-race-stage-profiles.sql',
  '2026-06-06-rider-types.sql',
  '2026-06-07-race-engine-slice2.sql',
  '2026-06-07-ability-system-v2.sql',
  '2026-06-07-rider-progression-l0.sql',
  '2026-06-08-training-l2-teaser.sql',
  '2026-06-12-daily-training.sql',
  '2026-06-20-races-stage-progress.sql',
  '2026-06-22-races-league-division.sql',
  '2026-06-23-race-withdrawals.sql',
  '2026-06-29-rider-derived-ability-history.sql',
  '2026-07-05-facilities-staff-foundation.sql',
  '2026-07-11-training-week-plans.sql',
  '2026-07-12-race-v3-s4-incidents.sql',
  '2026-08-18-3420-race-entries-rider-day-invariant.sql',
  '2026-08-24-4173-rider-binding-per-game-day.sql',
  '2026-08-25-4217-spaend-binding.sql',
  '2026-09-04-4147-race-finalize-state.sql',
  '2026-09-14-4846-training-tick-game-day.sql',
  '2026-09-15-4847-training-day-close-trigger.sql',
  '2026-09-15-4851-rider-training-scores.sql',
  '2026-09-21-5462-injury-race-days.sql',
  '2026-09-23-5246-late-fill-log.sql',
  '2026-09-24-5517-squad-leagues-races-teams.sql',
  '2026-09-29-5928-training-condition-date.sql',
  '2026-09-29-5928-training-condition-partial.sql',
  '2026-09-29-5928-training-condition-recovery.sql',
  '2026-09-29-5928-training-condition-initialization.sql',
  '2026-09-30-5860-shared-race-day-recovery.sql',
  '2026-09-30-5860-spent-race-days.sql',
  '2026-10-01-traen-nu-locks.sql',
  '2026-10-01-training-fatigue-rules.sql',
  '2026-10-01-training-groups.sql',
  '2026-10-10-6439-training-follows-rider.sql',
  '2026-10-12-6490-rider-training-seen.sql',
  '2026-10-19-6504-departed-training-riders.sql',
  '2026-10-19-6827-training-date-try-lock.sql',
  '2026-10-25-6461-train-now-whole-day.sql',
  '2026-11-04-6110-potential-estimates.sql',
  '2026-11-09-7737-train-now-instant.sql',
  '2026-11-10-7737-train-now-bonus.sql',
  '2026-11-10-7737-train-now-instant-beta.sql',
  '2026-11-13-8089-ny-rytter-starttilstand.sql',
  '2026-11-15-7982-settle-race-session.sql',
  '2026-11-21-7947-effort-executed-level.sql',
  '2026-11-22-8548-training-rotation.sql',
  '2026-12-05-9205-race-cancelled-no-field.sql',
  '2026-12-06-9231-race-cancelled-missed-date.sql',
  '2026-12-06-9231-start-list-owns-date.sql',
  '2026-12-07-9231-frozen-slot-skip-cancelled.sql',
  '2026-12-08-6470-training-chain-rebaseline.sql',
  '2026-12-08-9248-start-list-owns-game-day.sql',
  '2026-12-08-9248-training-race-slot-alarm.sql',
];

const source = (name) => readFile(new URL("../../../database/" + name, import.meta.url), "utf8");

// Vanilla PG and PGlite provide no Supabase Auth schema or API roles. These tests
// never authenticate a browser user. The application tables are all real DDL.
const AUTH_STUB = `
    DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    DO $$ BEGIN CREATE ROLE service_role BYPASSRLS NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT null::uuid';
  `;

async function loadTrainingChain(run, prepare = (ddl) => ddl) {
  await run(AUTH_STUB);
  for (const migration of migrations) {
    let ddl = await source(migration);
    if (migration === "schema.sql") {
      // The reference dump's policies depend on this function just after users exists.
      const adminDdl = await source("2026-05-15-founder-supporter-waitlist.sql");
      const definition = adminDdl.slice(adminDdl.indexOf("CREATE OR REPLACE FUNCTION public.is_admin()"), adminDdl.indexOf("-- 2. Tabel:"));
      assert.ok(definition);
      ddl = ddl.replace("-- league_divisions =", () => definition + "\n-- league_divisions =");
    }
    if (migration === "2026-06-20-races-stage-progress.sql") {
      // The checked-in schema snapshot and generated DB types record this
      // nullable integer from the calendar rollout. Its original ALTER is
      // absent from the older reference dump and dated migration chain.
      const snapshot = JSON.parse(await source("schema-snapshot.json"));
      assert.ok(snapshot.relations.race_stage_schedule.columns.includes("game_day"));
      ddl += "\nALTER TABLE public.race_stage_schedule ADD COLUMN IF NOT EXISTS game_day integer;";
    }
    try { await run(prepare(ddl)); } catch (error) {
      throw new Error(migration + ": " + error.message, { cause: error });
    }
  }
}

// #9339: the same checked-in chain in PGlite, so the engine bridge also runs
// locally and in every backend shard. The sanitizer strips only RLS policies,
// grants, comments and CREATE EXTENSION; the extensions load as PGlite contribs.
// The returned object answers query(text, values) like a pg.Pool.
export async function setupTrainingChainPglite(t) {
  const [{ PGlite }, { uuid_ossp }, { pgcrypto }, { btree_gist }, { sanitizeForPglite }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("@electric-sql/pglite/contrib/uuid_ossp"),
    import("@electric-sql/pglite/contrib/pgcrypto"),
    import("@electric-sql/pglite/contrib/btree_gist"),
    import("../testdb/sanitizeForPglite.js"),
  ]);
  const lite = new PGlite({ extensions: { uuid_ossp, pgcrypto, btree_gist } });
  t.after(() => lite.close());
  await lite.exec('CREATE EXTENSION "uuid-ossp"; CREATE EXTENSION pgcrypto; CREATE EXTENSION btree_gist;');
  const db = {
    async query(text, values = []) {
      if (values.length) return lite.query(text, values);
      const results = await lite.exec(text);
      return results.at(-1) ?? { rows: [] };
    },
  };
  await loadTrainingChain((ddl) => db.query(ddl), sanitizeForPglite);
  return db;
}

export async function setupTrainingRaceSlotPg17(t, port) {
  const local = { host: "127.0.0.1", port: Number(port), user: "postgres" };
  const admin = new pg.Pool({ ...local, database: "postgres" });
  const database = "test_training_9248_" + randomUUID().replaceAll("-", "");
  let db;
  try {
    assert.match((await admin.query("SHOW server_version")).rows[0].server_version, /^17\./);
    await admin.query("CREATE DATABASE " + database);
    db = new pg.Pool({ ...local, database });
  } catch (error) {
    await admin.end();
    throw error;
  }
  t.after(async () => {
    await db.end();
    // Pool shutdown can resolve before the server observes every socket close.
    // Let PostgreSQL wait for normal disconnects before dropping the fixture.
    try { await admin.query("DROP DATABASE " + database); }
    finally { await admin.end(); }
  });

  await loadTrainingChain((ddl) => db.query(ddl));
  return db;
}
