import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { runLeagueSizeAudit } from "../scripts/audit-league-size-invariant.js";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

const NOW = "2026-12-08T12:00:00Z";
const POOL_A = 11;
const POOL_B = 12;
const POOL_SIZE = 24;
const MIGRATION = "2026-12-08-9307-smart-signup-placement.sql";
const existingMigrations = [
  "2026-05-26-backend-message-codes.sql",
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
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer NOT NULL, status text NOT NULL,
      start_date date, race_days_total integer DEFAULT 0, race_days_completed integer DEFAULT 0);
    ALTER TABLE teams ADD COLUMN season_1_identity_basis jsonb, ADD COLUMN starter_squad_allocated_at timestamptz,
      ADD COLUMN created_at timestamptz;
    ALTER TABLE riders ADD COLUMN reputation integer;
    CREATE TABLE board_profiles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid REFERENCES teams ON DELETE CASCADE,
      plan_type text, focus text, satisfaction integer, budget_modifier numeric, season_id uuid,
      current_goals jsonb, negotiation_status text, is_baseline boolean, plan_start_balance bigint,
      plan_start_sponsor_income bigint, seasons_completed integer, cumulative_stage_wins integer,
      cumulative_gc_wins integer, UNIQUE (team_id, plan_type)
    );
    CREATE TABLE sponsor_contracts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid REFERENCES teams ON DELETE CASCADE,
      status text, sponsor_name text, guaranteed_base bigint, per_race_day_rate bigint,
      length_seasons integer, start_season integer, expires_after_season integer, variant text,
      guaranteed_fraction numeric, race_day_share numeric, bonus_clauses jsonb, signed_division integer
    );
    CREATE TABLE finance_transactions (
      team_id uuid REFERENCES teams ON DELETE CASCADE, type text, amount bigint, description text,
      season_id uuid, race_id uuid, related_loan_id uuid, actor_type text, actor_id uuid,
      source_path text, reason_code text, before_balance bigint, after_balance bigint,
      related_entity_type text, related_entity_id uuid, idempotency_key text UNIQUE
    );
    CREATE TABLE season_end_claims (season_id uuid PRIMARY KEY REFERENCES seasons);
    CREATE TABLE private_config (key text PRIMARY KEY, value jsonb NOT NULL);
    CREATE TABLE ops_alert_state (alert_key text PRIMARY KEY, signature text NOT NULL,
      last_alerted_at timestamptz, updated_at timestamptz NOT NULL);
    CREATE SEQUENCE overflow_pool_ids START 100;
    ALTER TABLE league_divisions ALTER COLUMN id SET DEFAULT nextval('overflow_pool_ids');
    ALTER TABLE races ADD COLUMN season_id uuid REFERENCES seasons, ADD COLUMN league_division_id bigint REFERENCES league_divisions,
      ADD COLUMN pool_race_id uuid, ADD COLUMN name text, ADD COLUMN race_type text, ADD COLUMN race_class text,
      ADD COLUMN stages integer, ADD COLUMN edition_year integer, ADD COLUMN scheduled_for timestamptz, ADD COLUMN game_day_start integer;
    CREATE TABLE race_stage_schedule (race_id uuid REFERENCES races, stage_number integer, scheduled_at timestamptz,
      game_day integer, PRIMARY KEY (race_id, stage_number));
    CREATE TABLE race_stage_profiles (race_id uuid REFERENCES races, stage_number integer, profile_type text, finale_type text,
      demand_vector jsonb, distance_km numeric, elevation_gain_m numeric, climbs jsonb, sprints jsonb, sectors jsonb,
      segments jsonb, weather jsonb, elevation_profile jsonb, generator_version integer, is_manual boolean,
      PRIMARY KEY (race_id, stage_number));
    ALTER TABLE riders ADD COLUMN pcm_id integer, ADD COLUMN nationality_code text, ADD COLUMN birthdate date,
      ADD COLUMN height integer, ADD COLUMN weight integer, ADD COLUMN popularity integer, ADD COLUMN uci_points integer,
      ADD COLUMN is_u25 boolean, ADD COLUMN potentiale decimal(3,1), ADD COLUMN archetype_draw jsonb, ADD COLUMN generation_tag text,
      ADD COLUMN stat_fl integer, ADD COLUMN stat_bj integer, ADD COLUMN stat_kb integer, ADD COLUMN stat_bk integer,
      ADD COLUMN stat_tt integer, ADD COLUMN stat_prl integer, ADD COLUMN stat_bro integer, ADD COLUMN stat_sp integer,
      ADD COLUMN stat_acc integer, ADD COLUMN stat_ned integer, ADD COLUMN stat_udh integer, ADD COLUMN stat_mod integer,
      ADD COLUMN stat_res integer, ADD COLUMN stat_ftr integer, ADD COLUMN primary_type text, ADD COLUMN secondary_type text,
      ADD COLUMN valuation_type text, ADD COLUMN base_value integer, ADD COLUMN current_production_value integer,
      ADD COLUMN best_role text, ADD COLUMN best_role_rating integer, ADD COLUMN salary integer,
      ADD COLUMN contract_length integer, ADD COLUMN contract_end_season integer;
    ALTER TABLE riders ADD COLUMN market_value integer GENERATED ALWAYS AS (COALESCE(base_value, 1000)) STORED;
    CREATE TABLE rider_physiology_profiles (rider_id uuid PRIMARY KEY REFERENCES riders, ftp_wkg numeric, ftp_watts integer,
      vo2max_power_wkg numeric, zone2_power_wkg numeric, pmax_watts integer, power_5s_wkg numeric, power_15s_wkg numeric,
      power_1m_wkg numeric, power_2m_wkg numeric, power_5m_wkg numeric, power_10m_wkg numeric,
      high_intensity_energy_kj numeric, time_to_exhaustion_ftp_min integer, fatigue_resistance numeric, recovery_rate numeric,
      height_cm numeric, weight_kg numeric, source text, version integer, updated_at timestamptz, aero numeric);
    CREATE TABLE rider_derived_abilities (rider_id uuid PRIMARY KEY REFERENCES riders, formula_version integer, climbing integer,
      time_trial integer, sprint integer, punch integer, endurance integer, cobblestone integer, acceleration integer,
      recovery integer, tactics integer, positioning integer, aggression integer, generated_at timestamptz, prolog integer, flat integer,
      tempo integer, durability integer, descending integer, hidden_potential jsonb, ability_caps jsonb,
      ability_progress jsonb, teamwork integer, leadership integer);
  `);
  for (const migration of existingMigrations) {
    await execute(await readFile(new URL(`../../database/${migration}`, import.meta.url), "utf8"));
  }
  if (!baseline) {
    const sql = await readFile(new URL(`../../database/${MIGRATION}`, import.meta.url), "utf8");
    await execute(sql);
    await execute(sql);
    const overflow = await readFile(new URL("../../database/2026-12-08-9307-smart-signup-z-overflow.sql", import.meta.url), "utf8")
      + await readFile(new URL("../../database/2026-12-22-9700-extra-pool-race-day-axis.sql", import.meta.url), "utf8")
      + await readFile(new URL("../../database/2026-12-23-9302-ai-retirement-entry-lookup.sql", import.meta.url), "utf8")
      + await readFile(new URL("../../database/2026-12-31-10021-extra-pool-calendar-day.sql", import.meta.url), "utf8");
    await execute(overflow);
    await execute(overflow);
  }
});

after(async () => {
  if (db?.close) await db.close();
  else if (db) await db.end();
});

beforeEach(async () => {
  await execute(`TRUNCATE seasons, league_divisions CASCADE;
    TRUNCATE races, rider_watchlist, auctions, swap_offers, transfer_listings, transfer_offers, notifications CASCADE;
    INSERT INTO league_divisions (id, tier, pool_index, label)
    VALUES (${POOL_A}, 3, 0, 'Fixture A'), (${POOL_B}, 3, 1, 'Fixture B')`);
});

async function seedPool(poolId, aiCount, size = POOL_SIZE) {
  await db.query(`INSERT INTO teams (name, league_division_id, is_ai)
    SELECT 'Fixture ' || $1::text || '-' || i, $1::bigint, i <= $2
    FROM generate_series(1, $3::integer) i`, [poolId, aiCount, size]);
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

test("signup fills a vacant seat without retiring AI or preparing overflow", { skip: baseline }, async () => {
  await seedPool(POOL_A, 0, POOL_SIZE - 1);
  await seedPool(POOL_B, 2);
  const { rows: eligible } = await db.query(`
    SELECT id FROM teams WHERE league_division_id = $1 AND is_ai
      AND ai_team_retirement_reason(id) IS NULL ORDER BY id
  `, [POOL_B]);
  assert.ok(eligible.length > 0);
  const result = await requestOverflow(db, "Vacant seat");
  assert.equal(result.status, "placed");
  assert.equal(Number(result.team.league_division_id), POOL_A);
  assert.equal(result.retired_team_id, null);
  const { rows: preserved } = await db.query(`
    SELECT id FROM teams WHERE league_division_id = $1 AND retired_at IS NULL
      AND id = ANY($2::uuid[]) ORDER BY id
  `, [POOL_B, eligible.map(({ id }) => id)]);
  assert.deepEqual(preserved, eligible);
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

function bootstrapQuery({ p_team_id, p_token, p_action }) {
  return ["SELECT public.smart_signup_bootstrap($1, $2, $3) AS result", [p_team_id, p_token, p_action]];
}

async function requestOverflow(client, name, userId = randomUUID(), overflow = null) {
  const { rows } = await client.query(
    "SELECT public.smart_signup($1, $2, $3, $4, $5, $6, $7, $8) AS result",
    [userId, name, "Manager", 3, 100, 100, NOW, overflow],
  );
  return rows[0].result;
}

test("team profile creates and reuses an overflow pool through the real JS preparation and SQL", { skip: baseline }, async (t) => {
  const isolatedEnv = {
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_KEY: "test-service-key",
    DISCORD_OPS_WEBHOOK_URL: "http://127.0.0.1:1",
    DISCORD_LIVE_MESSAGING: "deny",
  };
  const priorEnv = Object.keys(isolatedEnv).map((key) => [key, process.env[key]]);
  Object.assign(process.env, isolatedEnv);
  t.after(() => {
    for (const [key, value] of priorEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const { upsertOwnTeamProfile } = await import("./teamProfileEngine.js");
  const seasonId = randomUUID();
  await db.query("INSERT INTO seasons(id, number, status, start_date) VALUES ($1, 6, 'active', '2026-11-01')", [seasonId]);
  await db.query("INSERT INTO app_config(key,value) VALUES ('smart_signup_placement_enabled', $1)", ["\"on\""]);
  t.after(() => db.query("DELETE FROM app_config WHERE key = 'smart_signup_placement_enabled'"));

  for (const poolId of [POOL_A, POOL_B]) {
    await seedPool(poolId, 3);
    const { rows: [past] } = await db.query(`
      INSERT INTO races(season_id, league_division_id, pool_race_id, stages, stages_completed)
      VALUES ($1,$2,gen_random_uuid(),2,1) RETURNING id
    `, [seasonId, poolId]);
    await db.query(`
      INSERT INTO race_stage_schedule VALUES ($1, 1, '2026-12-08T09:00:00Z', 0)
    `, [past.id]);
    await db.query(`
      WITH assigned AS (INSERT INTO riders(team_id) SELECT id FROM teams WHERE is_ai AND league_division_id = $2
        RETURNING id, team_id)
      INSERT INTO race_entries(race_id, rider_id, team_id)
      SELECT $1, id, team_id FROM assigned
    `, [past.id, poolId]);
    const { rows: [future] } = await db.query(`
      INSERT INTO races(season_id, league_division_id, pool_race_id, stages, name, race_class, race_type, edition_year, game_day_start)
      VALUES ($1,$2,gen_random_uuid(),1,'Fixture calendar classic','C1','single',2031,39) RETURNING id
    `, [seasonId, poolId]);
    await db.query(`
      INSERT INTO race_stage_schedule VALUES ($1, 1, '2026-12-10T09:00:00Z', 1)
    `, [future.id]);
    await db.query(`
      INSERT INTO race_stage_profiles (race_id, stage_number, profile_type, distance_km, generator_version)
      VALUES ($1, 1, 'flat', 120, 1)
    `, [future.id]);
  }

  const rpcResults = [];
  const errors = [];
  const supabase = createPgFixtureClient(db, {
    errors,
    rpcQueries: {
      smart_signup_bootstrap: bootstrapQuery,
      smart_signup: ({ p_user_id, p_name, p_manager_name, p_division, p_balance, p_sponsor_income, p_now, p_overflow }) => {
        rpcResults.push(p_overflow === null ? "placement" : "prepared overflow");
        return ["SELECT public.smart_signup($1, $2, $3, $4, $5, $6, $7, $8) AS result",
          [p_user_id, p_name, p_manager_name, p_division, p_balance, p_sponsor_income, p_now, p_overflow]];
      },
    },
  });

  // Exercise all overflow work. The separate manager-starter generator and
  // optional onboarding follow-ups are outside the overflow transaction.
  const userId = randomUUID();
  const starterAllocations = [];
  const profile = {
    supabase, userId, name: "Fixture new manager", managerName: "Fixture Manager", signupNow: new Date(NOW),
    allocateStarterSquad: async (_supabase, teamId) => { starterAllocations.push(teamId); },
    academyEnabled: async () => false,
    ensureFormationMandate: async () => {},
    assignYouthGroups: async () => {},
  };
  const result = await upsertOwnTeamProfile(profile);
  assert.equal(result.created, true);
  assert.equal(result.team.user_id, userId);
  assert.equal(result.boardProfileCreated, true);
  assert.deepEqual(errors, []);
  assert.deepEqual(starterAllocations, [result.team.id]);
  assert.deepEqual(rpcResults, ["placement", "prepared overflow"]);
  const poolId = result.team.league_division_id;
  assert.ok(![POOL_A, POOL_B].includes(Number(poolId)));
  assert.deepEqual((await db.query("SELECT overflow_season_id FROM league_divisions WHERE id = $1", [poolId])).rows,
    [{ overflow_season_id: seasonId }]);
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE, POOL_SIZE]);

  const { rows: ai } = await db.query(`
    SELECT t.id, count(r.id)::int AS riders, count(p.rider_id)::int AS profiles, count(a.rider_id)::int AS abilities
    FROM teams t LEFT JOIN riders r ON r.team_id = t.id
    LEFT JOIN rider_physiology_profiles p ON p.rider_id = r.id
    LEFT JOIN rider_derived_abilities a ON a.rider_id = r.id
    WHERE t.league_division_id = $1 AND t.is_ai GROUP BY t.id
  `, [poolId]);
  assert.equal(ai.length, POOL_SIZE - 1);
  assert.ok(ai.every(({ riders, profiles, abilities }) => riders >= 8 && profiles === riders && abilities === riders));
  const { rows: calendar } = await db.query(`
    SELECT r.name, r.game_day_start, s.game_day, p.profile_type, s.scheduled_at = '2026-12-10T09:00:00Z' AS same_time
    FROM races r JOIN race_stage_schedule s ON s.race_id = r.id
    JOIN race_stage_profiles p ON p.race_id = s.race_id AND p.stage_number = s.stage_number
    WHERE r.league_division_id = $1 AND r.season_id = $2
  `, [poolId, seasonId]);
  assert.deepEqual(calendar, [{ name: "Fixture calendar classic", game_day_start: 39, game_day: 1, profile_type: "flat", same_time: true }]);

  const retry = await upsertOwnTeamProfile(profile);
  assert.equal(retry.created, false);
  assert.equal(retry.team.id, result.team.id);
  assert.deepEqual(starterAllocations, [result.team.id]);
  assert.deepEqual(rpcResults, ["placement", "prepared overflow"]);
});

test("a lost smart signup response after commit resumes bootstrap on the same team", { skip: baseline }, async () => {
  process.env.SUPABASE_URL ??= "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
  const { upsertOwnTeamProfile } = await import("./teamProfileEngine.js");
  const { allocateStarterSquadForTeam, STARTER_SQUAD } = await import("./starterSquadAllocator.js");
  const { ensureMidSeasonSponsor } = await import("./midSeasonSponsor.js");
  await db.query("INSERT INTO seasons(id, number, status, race_days_total, race_days_completed) VALUES (gen_random_uuid(), 6, 'active', 20, 10)");
  await seedPool(POOL_A, 0, POOL_SIZE - 1);
  const receipts = [];
  const userId = randomUUID();
  const supabase = createPgFixtureClient(db, {
    rpcQueries: {
      smart_signup_bootstrap: bootstrapQuery,
      increment_balance_with_audit: ({ p_team_id, p_delta, p_finance_payload }) => [
        "SELECT public.increment_balance_with_audit($1, $2, $3) AS result",
        [p_team_id, p_delta, p_finance_payload],
      ],
    },
  });
  const sqlRpc = supabase.rpc;
  supabase.rpc = async (name, args) => {
    if (name !== "smart_signup") return sqlRpc(name, args);
    const result = await requestOverflow(db, args.p_name, args.p_user_id, args.p_overflow);
    receipts.push(result);
    if (receipts.length === 1) {
      const { rows } = await db.query("SELECT id FROM teams WHERE user_id = $1", [userId]);
      assert.deepEqual(rows, [{ id: result.team.id }], "placement transaction already committed");
      return { data: null, error: { message: "socket hang up" } };
    }
    return { data: result, error: null };
  };
  let failDeriveOnce = true;
  let waitingRequest;
  const profile = {
    supabase, userId, name: "Retry Manager Team", managerName: "Manager", signupNow: new Date(NOW),
    smartSignupEnabled: async () => true,
    allocateStarterSquad: async (client, teamId) => {
      // A second request reaches PostgreSQL while the first worker holds the claim.
      // #9920: it waits for the first; only a claim that outlives the wait gives 503.
      const concurrent = { ...profile, signupNow: new Date('2026-12-09T12:00:00Z') };
      let time = 0;
      await assert.rejects(upsertOwnTeamProfile({
        ...concurrent, bootstrapClock: () => time, bootstrapWait: async (ms) => { time += ms; },
      }), { statusCode: 503 });
      if (!failDeriveOnce) {
        waitingRequest = upsertOwnTeamProfile({
          ...concurrent, bootstrapClock: () => 0, bootstrapWait: () => new Promise((resolve) => { setTimeout(resolve, 5); }),
        });
      }
      return allocateStarterSquadForTeam(client, teamId, {
        now: () => new Date(NOW),
        // Synthetic valuation. The normal allocator inserts and marks the roster.
        derive: async (_client, riderIds) => {
          if (failDeriveOnce) {
            failDeriveOnce = false;
            throw new Error("fixture valuation stopped after roster insert");
          }
          await db.query("UPDATE riders SET current_production_value = 1000 WHERE id = ANY($1::uuid[])", [riderIds]);
        },
      });
    },
    ensureSignupSponsor: (args) => ensureMidSeasonSponsor({
      ...args,
      getOffersFn: async () => [{
        variant: "safe", sponsorName: "Fixture", guaranteedBase: 100, guaranteedFraction: 0.5,
        raceDayShare: 0.2, lengthSeasons: 1, clauses: [],
      }],
      loadSeasonStageCountsFn: async () => null,
    }),
    academyEnabled: async () => false,
    ensureFormationMandate: async () => {},
    assignYouthGroups: async () => {},
  };

  await assert.rejects(upsertOwnTeamProfile(profile), /fixture valuation stopped/);
  assert.deepEqual(receipts.map(({ created }) => created), [true, false]);
  const { rows: [existingTeam] } = await db.query("SELECT * FROM teams WHERE user_id = $1", [userId]);
  assert.equal(existingTeam.smart_signup_bootstrap_pending, true);
  assert.equal(existingTeam.smart_signup_bootstrap_token, null, "failed bootstrap released the claim");
  const { rows: before } = await db.query("SELECT id FROM riders WHERE team_id = $1 ORDER BY id", [existingTeam.id]);
  assert.equal(before.length, STARTER_SQUAD.TOTAL_SIZE);
  const result = await upsertOwnTeamProfile({ ...profile, existingTeam, smartSignupEnabled: async () => false });
  assert.equal(result.created, true);
  assert.equal(result.team.id, receipts[0].team.id);
  const waited = await waitingRequest;
  assert.equal(waited.created, false, "the waiting request reuses the finished team");
  assert.equal(waited.team.id, result.team.id);
  assert.equal(waited.team.smart_signup_bootstrap_pending, false);
  const snapshot = () => db.query(`
    SELECT t.id, t.starter_squad_allocated_at IS NOT NULL AS started,
      t.smart_signup_bootstrap_pending AS pending, count(r.id)::int AS riders,
      count(r.salary)::int AS contracted,
      (SELECT count(*)::int FROM sponsor_contracts c WHERE c.team_id = t.id) AS sponsors,
      (SELECT count(*)::int FROM finance_transactions f WHERE f.team_id = t.id) AS credits
    FROM teams t LEFT JOIN riders r ON r.team_id = t.id WHERE t.user_id = $1 GROUP BY t.id
  `, [userId]);
  const expected = [{ id: result.team.id, started: true, pending: false,
    riders: STARTER_SQUAD.TOTAL_SIZE, contracted: STARTER_SQUAD.TOTAL_SIZE, sponsors: 1, credits: 1 }];
  assert.deepEqual((await snapshot()).rows, expected);
  assert.equal((await upsertOwnTeamProfile({ ...profile, existingTeam: result.team })).created, false);
  assert.deepEqual((await snapshot()).rows, expected);
  assert.deepEqual((await db.query("SELECT id FROM riders WHERE team_id = $1 ORDER BY id", [existingTeam.id])).rows, before);
});

test("the heal sweep ages the reservation and rate-limits each team's alerts", { skip: baseline }, async () => {
  const { runStarterSquadHealSweep } = await import("./starterSquadHealSweep.js");
  const oldTeam = randomUUID();
  const recentClaimTeam = randomUUID();
  const noWebhookTeam = randomUUID();
  const token = randomUUID();
  const addTeam = (id, name, claimedAt) => db.query(`
    INSERT INTO teams(id, name, created_at, starter_squad_allocated_at,
      smart_signup_bootstrap_pending, smart_signup_bootstrap_token, smart_signup_bootstrap_claimed_at)
    VALUES ($1, $2, '2026-12-01T10:00:00Z', '2026-12-01T10:01:00Z', TRUE, $3, $4)
  `, [id, name, token, claimedAt]);
  await addTeam(oldTeam, "Old signup claim", "2026-12-08T11:50:00Z");
  await addTeam(recentClaimTeam, "Fresh signup claim", "2026-12-08T11:59:00Z");

  const supabase = createPgFixtureClient(db, {
    rpcQueries: {
      smart_signup_bootstrap: bootstrapQuery,
      claim_smart_signup_bootstrap_alert: ({ p_team_id, p_token, p_cutoff, p_now }) => [
        "SELECT public.claim_smart_signup_bootstrap_alert($1,$2,$3,$4) AS result",
        [p_team_id, p_token, p_cutoff, p_now],
      ],
    },
  });
  const captured = [];
  const alerts = [];
  const sweep = (when, url = "fixture-webhook") => runStarterSquadHealSweep({
    supabase, now: new Date(when),
    allocate: async () => assert.fail("busy signup must not be allocated again"),
    captureExceptionFn: (_error, context) => captured.push(context.extra.teamId),
    getOpsWebhookFn: async () => url,
    sendWebhookFn: async (_url, payload) => alerts.push(payload),
  });
  const expected = { candidates: 1, healed: 0, busy: 1, failed: 0, errors: [] };
  await db.query("SELECT public.smart_signup_bootstrap($1, $2, 'claim')", [oldTeam, token]);
  const firstSweeps = await Promise.all([sweep(NOW), sweep(NOW)]);
  assert.deepEqual(firstSweeps, [expected, expected], "an old team with a fresh claim is outside the cutoff");
  assert.deepEqual(captured, [oldTeam], "competing sweeps reserve only one notification");
  assert.equal(alerts.length, 1);
  assert.ok(alerts[0].embeds[0].description.includes(oldTeam));
  assert.ok(!JSON.stringify(alerts).includes(token));

  await db.query("SELECT public.smart_signup_bootstrap($1, $2, 'release')", [recentClaimTeam, token]);
  assert.deepEqual(await sweep("2026-12-09T11:59:59Z"), expected);
  assert.equal(alerts.length, 1, "less than 24 hours since the first alert");
  assert.deepEqual(await sweep("2026-12-09T12:00:00Z"), expected);
  assert.deepEqual(captured, [oldTeam, oldTeam]);
  assert.equal(alerts.length, 2);

  await db.query("SELECT public.smart_signup_bootstrap($1, $2, 'release')", [oldTeam, token]);
  await addTeam(noWebhookTeam, "Old claim without webhook", "2026-12-09T11:50:00Z");
  assert.deepEqual(await sweep("2026-12-09T12:00:00Z", null), expected, "missing webhook is not a heal failure");
  assert.deepEqual(captured, [oldTeam, oldTeam, noWebhookTeam]);
  assert.equal(alerts.length, 2);
  const { rows } = await db.query("SELECT smart_signup_bootstrap_token AS token FROM teams WHERE id=$1", [noWebhookTeam]);
  assert.deepEqual(rows, [{ token }], "the sweep does not release another worker's claim");
});

test("P2: callers share one extra pool when no ordinary AI can leave", { skip: baseline }, async () => {
  await seedPool(POOL_A, 4);
  await seedPool(POOL_B, 2);
  await execute(`
    WITH race AS (INSERT INTO races(stages_completed) VALUES (1) RETURNING id),
    assigned AS (INSERT INTO riders(team_id) SELECT id FROM teams WHERE is_ai RETURNING id, team_id)
    INSERT INTO race_entries(race_id, rider_id, team_id)
    SELECT race.id, assigned.id, assigned.team_id FROM race CROSS JOIN assigned
  `);
  const request = await requestOverflow(db, "Overflow planning");
  assert.equal(request.status, "needs_overflow");
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE]);
  assert.equal((await db.query("SELECT count(*)::int AS teams FROM teams WHERE user_id IS NOT NULL")).rows[0].teams, 0);
  const seasonId = randomUUID();
  await db.query("INSERT INTO seasons(id, number, status) VALUES ($1, 6, 'active')", [seasonId]);
  for (const poolId of [POOL_A, POOL_B]) {
    const { rows } = await db.query(`INSERT INTO races(season_id, league_division_id, pool_race_id, stages)
      VALUES ($1, $2, gen_random_uuid(), 2) RETURNING id`, [seasonId, poolId]);
    await db.query(`INSERT INTO race_stage_schedule(race_id, stage_number, scheduled_at, game_day)
      VALUES ($1, 1, '2026-12-08T09:00:00Z', 4), ($1, 2, '2026-12-10T09:00:00Z', 5)`, [rows[0].id]);
  }
  const raceId = randomUUID();
  const when = "2026-12-10T09:00:00.000Z";
  const overflow = {
    seasonId,
    horizon: { from: "2026-12-09T00:00:00.000Z", lastStageAt: when, remainingRaceDays: 1 },
    races: [{
      race: { id: raceId, pool_race_id: randomUUID(), name: "Fixture race", stages: 1, scheduled_for: when, game_day_start: 2 },
      profiles: [{ race_id: raceId, stage_number: 1, profile_type: "flat", generator_version: 1 }],
      schedule: [{ race_id: raceId, stage_number: 1, game_day: 5, scheduled_at: when }],
    }],
    aiTeams: Array.from({ length: POOL_SIZE - 1 }, (_, index) => ({
      id: randomUUID(), name: `Extra AI ${index}`, balance: 100,
      births: Array.from({ length: 8 }, (_, riderIndex) => {
        const id = randomUUID();
        return {
          rider: { id, firstname: "Fixture", lastname: `${index}-${riderIndex}`, base_value: 100, current_production_value: 100 },
          profile: { rider_id: id }, abilities: { rider_id: id },
        };
      }),
    })),
  };
  // #9700: a pool that counts from 0 again is refused, and nothing of it is left behind.
  const [entry] = overflow.races;
  await assert.rejects(() => requestOverflow(db, "Counted from zero", randomUUID(), { ...overflow, races: [{
    ...entry, race: { ...entry.race, game_day_start: 0 }, schedule: entry.schedule.map(stage => ({ ...stage, game_day: 0 })),
  }] }), /Extra-pool calendar changed the remaining race days/);
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE]);
  // #10021: a race needs its own calendar day; it is not the stage's race-day number.
  await assert.rejects(() => requestOverflow(db, "No calendar day", randomUUID(), { ...overflow, races: [{
    ...entry, race: { ...entry.race, game_day_start: null },
  }] }), /Invalid prepared extra-pool race/);
  const receipts = await parallel(20, (client, index) => requestOverflow(client, `Shared overflow ${index}`, randomUUID(), overflow));
  assert.ok(receipts.every(result => result.status === "placed" && result.created));
  assert.equal(receipts.filter(result => result.overflow_created).length, 1);
  assert.equal(new Set(receipts.map(result => result.team.league_division_id)).size, 1);
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE, POOL_SIZE]);
  const { rows: created } = await db.query(`
    SELECT d.overflow_season_id, max(s.game_day) AS last_race_day
    FROM league_divisions d JOIN races r ON r.league_division_id = d.id
    JOIN race_stage_schedule s ON s.race_id = r.id
    WHERE d.overflow_season_id IS NOT NULL GROUP BY d.id`);
  assert.deepEqual(created, [{ overflow_season_id: seasonId, last_race_day: 5 }]);
  assert.equal((await runLeagueSizeAudit({ supabase: leagueAuditClient(), now: new Date(NOW) })).total_findings, 0);
});

async function seedSeasonOverflow() {
  const season = randomUUID();
  await db.query("INSERT INTO seasons(id, number, status) VALUES ($1, 6, 'active')", [season]);
  const { rows } = await db.query(`INSERT INTO league_divisions(tier,pool_index,label,overflow_season_id)
    VALUES (3, 5, 'Fixture extra', $1) RETURNING id::int`, [season]);
  const extraPoolId = rows[0].id;
  const { rows: history } = await db.query(`INSERT INTO races(season_id, league_division_id, status)
    VALUES ($1, $2, 'completed') RETURNING id`, [season, extraPoolId]);
  const { rows: members } = await db.query(`INSERT INTO teams(name, league_division_id, user_id, division)
    VALUES ('Extra manager', $1, gen_random_uuid(), 3) RETURNING id`, [extraPoolId]);
  await db.query("INSERT INTO teams(name, league_division_id, is_ai) VALUES ('Extra AI conservation', $1, true)", [extraPoolId]);
  return { season, extraPoolId, raceId: history[0].id, teamId: members[0].id };
}

async function commitSeasonOverflow({ season, teamId, extraPoolId }) {
  const { rows: members } = await db.query(`SELECT id AS "teamId",league_division_id::int AS "poolId"
    FROM teams WHERE is_ai IS NOT TRUE AND is_bank IS NOT TRUE AND league_division_id IS NOT NULL`);
  const changes = [{ teamId, fromPoolId: extraPoolId, toPoolId: POOL_A, division: 3 }];
  const { rows } = await db.query("SELECT public.consolidate_signup_overflow($1,$2,$3,$4) AS result",
    [season, JSON.stringify(members), JSON.stringify(changes), NOW]);
  return rows[0].result;
}

test("#9307 season switch consolidates overflow, trims AI and preserves the old races", { skip: baseline }, async () => {
  await seedPool(POOL_A, 2);
  await seedPool(POOL_B, 1);
  const fixture = await seedSeasonOverflow();
  assert.equal((await commitSeasonOverflow(fixture)).applied, true);
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE]);
  assert.equal(Number((await db.query("SELECT league_division_id FROM teams WHERE id=$1", [fixture.teamId])).rows[0].league_division_id), POOL_A);
  assert.equal(Number((await db.query("SELECT league_division_id FROM races WHERE id=$1", [fixture.raceId])).rows[0].league_division_id), fixture.extraPoolId);
  assert.ok((await db.query("SELECT retired_at FROM league_divisions WHERE id=$1", [fixture.extraPoolId])).rows[0].retired_at);
});

test("#9307 season switch with insufficient capacity preserves every membership", { skip: baseline }, async () => {
  await seedPool(POOL_A, 0);
  await seedPool(POOL_B, 0);
  const fixture = await seedSeasonOverflow();
  const before = (await db.query("SELECT id,league_division_id,retired_at FROM teams ORDER BY id")).rows;
  await assert.rejects(commitSeasonOverflow(fixture), /season overflow capacity/);
  assert.deepEqual((await db.query("SELECT id,league_division_id,retired_at FROM teams ORDER BY id")).rows, before);
});

test("#9307 capacity warning is emitted before an extra pool and once per crossing", { skip: baseline }, async () => {
  await seedPool(POOL_A, 3);
  await seedPool(POOL_B, 1);
  await db.query("INSERT INTO private_config(key,value) VALUES ('smart_signup_capacity_alert_threshold',$1)", [2]);
  const first = await requestOverflow(db, "Capacity first");
  const second = await requestOverflow(db, "Capacity threshold");
  const third = await requestOverflow(db, "Capacity below threshold");
  assert.equal(first.low_capacity_alert, false);
  assert.equal(second.low_capacity_alert, true);
  assert.equal(third.low_capacity_alert, false);
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE]);
});

test("#9307 an active season-end claim cannot be followed by a new pool in the closing season", { skip: baseline }, async () => {
  await seedPool(POOL_A, 0);
  await seedPool(POOL_B, 0);
  const season = randomUUID();
  await db.query("INSERT INTO seasons(id,number,status) VALUES ($1,6,'active')", [season]);
  await db.query("INSERT INTO season_end_claims(season_id) VALUES ($1)", [season]);
  const result = await requestOverflow(db, "Closing season signup", randomUUID(), { seasonId: season });
  assert.equal(result.status, "season_closing");
  assert.deepEqual(await poolCounts(), [POOL_SIZE, POOL_SIZE]);
});
