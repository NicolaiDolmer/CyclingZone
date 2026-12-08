import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { runLeagueSizeAudit } from "../scripts/audit-league-size-invariant.js";

const NOW = "2026-12-08T12:00:00Z";
const POOL_A = 11;
const POOL_B = 12;
const POOL_SIZE = 24;
const MIGRATION = "2026-12-08-9307-smart-signup-placement.sql";
const existingMigrations = [
  "2026-06-11-teams-unique-user-and-name.sql",
  "2026-09-09-4753-ai-pool-retirement.sql",
  "2026-09-25-4592-d4-retire-pools.sql",
  "2026-09-28-4753-youth-pool-retirement-replacement.sql",
  "2026-10-22-7039-youth-retire-vacate-fallback.sql",
];
const baseline = process.env.CZ_9307_LEGACY_BASELINE === "1";
let db;

async function execute(sql) {
  if (db.exec) return db.exec(sql);
  return db.query(sql);
}

before(async () => {
  // Native mode is restricted to the dedicated local fixture role/database.
  // PGlite exercises the same SQL in the regular test suite.
  if (process.env.CZ_9307_LOCAL_PG_PORT) {
    const { default: pg } = await import("pg");
    const port = Number(process.env.CZ_9307_LOCAL_PG_PORT);
    assert.ok(Number.isInteger(port) && port > 1024 && port < 65536);
    db = new pg.Pool({
      host: "127.0.0.1",
      port,
      database: "cz9307_smart_signup_fixture",
      user: "cz9307",
      password: process.env.CZ_9307_LOCAL_PG_PASSWORD,
      max: 21,
    });
    const details = await db.query("SELECT current_database() AS database, current_user AS role, version()");
    assert.equal(details.rows[0].database, "cz9307_smart_signup_fixture");
    assert.equal(details.rows[0].role, "cz9307");
    assert.match(details.rows[0].version, /PostgreSQL 17\./);
    assert.equal((await db.query("SELECT to_regclass('public.teams') AS teams")).rows[0].teams, null);
  } else {
    db = new PGlite();
  }
  const fixture = await readFile(new URL("./testFixtures/aiPoolRetirement.sql", import.meta.url), "utf8");
  // Native PostgreSQL has shared roles, but the dedicated empty database owns all fixture tables.
  await execute(db.exec ? fixture : fixture.replace(
    /CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;/,
    "DO $fixture$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $fixture$;"
      + "DO $fixture$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $fixture$;"
      + "DO $fixture$ BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $fixture$;",
  ));
  await execute(`
    ALTER TABLE league_divisions ADD COLUMN squad text DEFAULT 'senior';
    ALTER TABLE teams ADD COLUMN division integer, ADD COLUMN manager_name text,
      ADD COLUMN balance integer, ADD COLUMN sponsor_income integer;
  `);
  for (const migration of existingMigrations) {
    await execute(await readFile(new URL(`../../database/${migration}`, import.meta.url), "utf8"));
  }
  if (!baseline) {
    const sql = await readFile(new URL(`../../database/${MIGRATION}`, import.meta.url), "utf8");
    await execute(sql);
    await execute(sql);
  }
});

after(async () => {
  if (db?.close) await db.close();
  else if (db) await db.end();
});

beforeEach(async () => {
  await execute(`TRUNCATE league_divisions CASCADE;
    TRUNCATE races, rider_watchlist, auctions, swap_offers, transfer_listings, transfer_offers, notifications CASCADE;
    INSERT INTO league_divisions (id, tier, pool_index, label)
    VALUES (${POOL_A}, 3, 0, 'Fixture A'), (${POOL_B}, 3, 1, 'Fixture B')`);
});

async function seedPool(poolId, aiCount) {
  await db.query(`INSERT INTO teams (name, league_division_id, is_ai)
    SELECT 'Fixture ' || $1::text || '-' || i, $1::bigint, i <= $2
    FROM generate_series(1, $3::integer) i`, [poolId, aiCount, POOL_SIZE]);
}

async function place(client, name, userId = randomUUID()) {
  if (baseline) {
    const { rows } = await client.query(`INSERT INTO teams(user_id, name, league_division_id)
      VALUES ($1, $2, $3) RETURNING league_division_id`, [userId, name, POOL_A]);
    return { status: "placed", created: true, team: rows[0], retired_team_id: null };
  }
  const { rows } = await client.query(
    "SELECT public.smart_place_signup($1, $2, $3, $4, $5, $6, $7) AS result",
    [userId, name, "Manager", 3, 100, 100, NOW],
  );
  return rows[0].result;
}

async function parallel(count, op) {
  if (db.exec) return Promise.all(Array.from({ length: count }, (_, index) => op(db, index)));
  const clients = await Promise.all(Array.from({ length: count }, () => db.connect()));
  try {
    assert.equal(new Set(clients.map(client => client.processID)).size, count);
    return await Promise.all(clients.map(op));
  } finally {
    for (const client of clients) client.release();
  }
}

async function poolCounts() {
  const { rows } = await db.query(`SELECT league_division_id::int AS pool_id, count(*)::int AS teams
    FROM teams WHERE league_division_id IS NOT NULL AND is_bank IS NOT TRUE
    GROUP BY league_division_id ORDER BY league_division_id`);
  return rows.map(({ teams }) => teams);
}

test("P1: concurrent signup uses each replaceable AI at most once and preserves every pool size", async () => {
  await seedPool(POOL_A, 20);
  await seedPool(POOL_B, 4);
  const receipts = await parallel(20, (client, index) => place(client, `Signup ${index}`));
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE]);
  assert.ok(receipts.every(result => result.status === "placed" && result.created));
  assert.ok(receipts.every(result => result.retired_team_id));
  assert.equal(new Set(receipts.map(result => result.retired_team_id)).size, receipts.length);
});

test("idempotency: simultaneous requests for one user allocate one seat and return the same team", { skip: baseline }, async () => {
  await seedPool(POOL_A, 4);
  await seedPool(POOL_B, 2);
  const userId = randomUUID();
  const receipts = await parallel(2, (client, index) => place(client, `User retry ${index}`, userId));
  assert.equal(new Set(receipts.map(result => result.team.id)).size, 1);
  assert.equal(receipts.filter(result => result.created).length, 1);
  assert.equal(receipts.filter(result => result.retired_team_id).length, 1);
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE]);
});

test("P3: atomic replacement leaves no deferred trim work for the heal sweep", { skip: baseline }, async () => {
  await seedPool(POOL_A, 2);
  await seedPool(POOL_B, 4);
  const result = await place(db, "Highest AI population");
  assert.equal(Number(result.team.league_division_id), POOL_B);
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE]);
  const { rows } = await db.query("SELECT * FROM public.plan_ai_pool_retirements($1, $2)", [POOL_B, NOW]);
  assert.deepEqual(rows, []);
});

function leagueAuditClient() {
  const sources = {
    league_divisions: "SELECT id::int, tier, pool_index, label, retired_at FROM league_divisions ORDER BY id",
    teams: "SELECT t.*, league_division_id::int FROM teams t ORDER BY id",
    riders: "SELECT team_id FROM riders WHERE team_id IS NOT NULL ORDER BY id",
  };
  return {
    from(table) {
      assert.ok(Object.hasOwn(sources, table), `Unexpected audit relation ${table}`);
      const builder = {
        select: () => builder,
        order: () => builder,
        not: () => builder,
        async range(first, last) {
          const { rows } = await db.query(sources[table]);
          return { data: rows.slice(first, last + 1), error: null };
        },
      };
      return builder;
    },
  };
}

test("P4 (existing capacity): the real league-size audit is clean after replacement", { skip: baseline }, async () => {
  await seedPool(POOL_A, 4);
  await seedPool(POOL_B, 3);
  assert.equal((await place(db, "Audit signup")).status, "placed");
  const report = await runLeagueSizeAudit({ supabase: leagueAuditClient(), now: new Date(NOW) });
  assert.equal(report.groups_checked, 2);
  assert.equal(report.total_findings, 0);
});

test("in-flight candidate is preserved and the next eligible pool is selected", { skip: baseline }, async () => {
  await seedPool(POOL_A, 3);
  await seedPool(POOL_B, 1);
  await execute(`
    WITH race AS (INSERT INTO races(stages_completed) VALUES (1) RETURNING id),
    assigned AS (
      INSERT INTO riders(team_id) SELECT id FROM teams WHERE is_ai AND league_division_id = ${POOL_A}
      RETURNING id, team_id
    )
    INSERT INTO race_entries(race_id, rider_id, team_id)
    SELECT race.id, assigned.id, assigned.team_id FROM race CROSS JOIN assigned
  `);
  const result = await place(db, "Blocked pool signup");
  assert.equal(Number(result.team.league_division_id), POOL_B);
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE]);
  assert.equal((await db.query("SELECT count(*)::int AS entries FROM race_entries")).rows[0].entries, 3);
});

test("a name conflict rolls back the replacement and its watchlist side effects", { skip: baseline }, async () => {
  await seedPool(POOL_A, 4);
  await seedPool(POOL_B, 1);
  await assert.rejects(place(db, "Fixture 11-5"), { code: "23505" });
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE]);
  const { rows } = await db.query("SELECT count(*)::int AS retired FROM teams WHERE retired_at IS NOT NULL");
  assert.equal(rows[0].retired, 0);
});
