// #9431: kalenderen spørger sæsonskiftet, hvilke seniorgrupper der findes bagefter.
//
// Alt kører på en lokal kopi (PGlite) med repoets egne migrationer og prods FORM: 1/2/5/4 med
// en ekstrapulje i Division 3 og fire pensionerede D4-puljer. Alle hold er syntetiske.
// Hver prøve kører i en transaktion der rulles tilbage, så de ikke påvirker hinanden.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";
import { loadIdentityCatalogFixture } from "../scripts/dev/lib/identityCatalogFixture.mjs";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
const { processSeasonEnd, SeasonOverflowPreflightError } = await import("./economyEngine.js");
const { poolIdsClosedByCutover, projectCutoverSeniorPools } = await import("./cutoverSeniorPools9431.ts");
const { materializeTierCalendars } = await import("./tierCalendarMaterializer.js");
const { reconcileAiTeamsForPool } = await import("./aiTeamGenerator.js");
const { gatePlan } = await import("./seasonCalendarGate.js");
const { detectSeniorPoolStructureViolations, resolveCalendarCutover, sameCutoverPools, seasonUuid, postVerify } = await import("../scripts/buildSeasonCalendar.js");

const S6 = seasonUuid(6);
const S7 = seasonUuid(7);
const NOW = new Date("2026-12-26T16:00:00Z");
const EXTRA = 100;
const ORDINARY = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const CATALOG = loadIdentityCatalogFixture().catalog;
// Managerhold pr. pulje; resten op til 24 er AI. Ekstrapuljen har få managere.
const MANAGERS = { 1: 17, 2: 14, 3: 13, 4: 14, 5: 14, 6: 13, 7: 13, 8: 5, 9: 5, 10: 5, 11: 5, [EXTRA]: 4 };

/** @type {any} */
let db;

before(async () => {
  db = new PGlite();
  const sql = (/** @type {string} */ path) => readFile(new URL(path, import.meta.url), "utf8");
  await db.exec(await sql("./testFixtures/aiPoolRetirement.sql"));
  await db.exec(`
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer UNIQUE NOT NULL, status text NOT NULL,
      start_date date, end_date date, race_days_total integer DEFAULT 0, race_days_completed integer DEFAULT 0);
    ALTER TABLE league_divisions ADD COLUMN squad text DEFAULT 'senior';
    ALTER TABLE teams ADD COLUMN division integer, ADD COLUMN manager_name text, ADD COLUMN balance bigint DEFAULT 0,
      ADD COLUMN sponsor_income integer, ADD COLUMN season_1_identity_basis jsonb,
      ADD COLUMN starter_squad_allocated_at timestamptz, ADD COLUMN created_at timestamptz DEFAULT now();
    ALTER TABLE riders ADD COLUMN reputation integer;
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
    CREATE TABLE board_profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid REFERENCES teams ON DELETE CASCADE,
      plan_type text, focus text, satisfaction integer, budget_modifier numeric, season_id uuid, current_goals jsonb,
      negotiation_status text, is_baseline boolean, plan_start_balance bigint, plan_start_sponsor_income bigint,
      seasons_completed integer, cumulative_stage_wins integer, cumulative_gc_wins integer, UNIQUE (team_id, plan_type));
    CREATE TABLE team_board_members (team_id uuid, archetype_key text, is_chairman boolean);
    CREATE TABLE board_mandates (id integer PRIMARY KEY, status text, season_number integer, updated_at timestamptz);
    CREATE TABLE transfer_windows (created_at timestamptz, board_test_mode boolean);
    CREATE TABLE sponsor_contracts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid REFERENCES teams ON DELETE CASCADE,
      status text, sponsor_name text, guaranteed_base bigint, per_race_day_rate bigint, length_seasons integer,
      start_season integer, expires_after_season integer, variant text);
    CREATE TABLE season_standings (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, season_id uuid REFERENCES seasons,
      team_id uuid REFERENCES teams ON DELETE CASCADE, division integer, league_division_id integer,
      rank_in_division integer, total_points integer);
    CREATE TABLE finance_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid REFERENCES teams ON DELETE CASCADE,
      type text, amount bigint, description text, season_id uuid, race_id uuid, related_loan_id uuid, actor_type text,
      actor_id uuid, source_path text, reason_code text, before_balance bigint, after_balance bigint,
      related_entity_type text, related_entity_id uuid, idempotency_key text UNIQUE);
    CREATE TABLE season_end_claims (season_id uuid PRIMARY KEY REFERENCES seasons);
    CREATE TABLE private_config (key text PRIMARY KEY, value jsonb NOT NULL);
    CREATE TABLE ops_alert_state (alert_key text PRIMARY KEY, signature text NOT NULL, last_alerted_at timestamptz,
      updated_at timestamptz NOT NULL);
    CREATE SEQUENCE extra_pool_ids START 200;
    ALTER TABLE league_divisions ALTER COLUMN id SET DEFAULT nextval('extra_pool_ids');
    ALTER TABLE races ADD COLUMN season_id uuid REFERENCES seasons, ADD COLUMN league_division_id bigint REFERENCES league_divisions,
      ADD COLUMN pool_race_id uuid, ADD COLUMN name text, ADD COLUMN race_type text, ADD COLUMN race_class text,
      ADD COLUMN stages integer, ADD COLUMN edition_year integer, ADD COLUMN scheduled_for timestamptz, ADD COLUMN game_day_start integer;
    CREATE TABLE race_stage_schedule (race_id uuid REFERENCES races, stage_number integer, scheduled_at timestamptz,
      game_day integer, PRIMARY KEY (race_id, stage_number));
    CREATE TABLE race_stage_profiles (race_id uuid REFERENCES races, stage_number integer, profile_type text, finale_type text,
      demand_vector jsonb, distance_km numeric, elevation_gain_m numeric, climbs jsonb, sprints jsonb, sectors jsonb,
      segments jsonb, weather jsonb, elevation_profile jsonb, generator_version integer, is_manual boolean,
      PRIMARY KEY (race_id, stage_number));
    CREATE TABLE race_pool (id uuid PRIMARY KEY, external_id text, terrain_archetype text, name text, race_class text,
      race_type text, stages integer, date_text text, race_identity_type text, signature jsonb, authored_route jsonb,
      squad text, retired_at timestamptz);
  `);
  for (const migration of [
    "2026-05-26-backend-message-codes.sql", "2026-06-11-teams-unique-user-and-name.sql",
    "2026-09-09-4753-ai-pool-retirement.sql", "2026-09-25-4592-d4-retire-pools.sql",
    "2026-09-28-4753-youth-pool-retirement-replacement.sql", "2026-10-22-7039-youth-retire-vacate-fallback.sql",
    "2026-12-08-9307-smart-signup-placement.sql", "2026-12-08-9307-smart-signup-z-overflow.sql",
  ]) await db.exec(await sql(`../../database/${migration}`));

  await db.query("INSERT INTO race_pool SELECT * FROM jsonb_populate_recordset(NULL::race_pool, $1)", [JSON.stringify(CATALOG)]);
  await db.exec(`
    TRUNCATE league_divisions CASCADE;
    INSERT INTO seasons (id, number, status, start_date) VALUES ('${S6}', 6, 'active', '2026-11-29'), ('${S7}', 7, 'upcoming', '2026-12-27');
    INSERT INTO app_config (key, value) VALUES ('smart_signup_placement_enabled', '"on"'), ('season_end_skip_division_movement', '"off"')
      ON CONFLICT (key) DO UPDATE SET value = excluded.value;
    INSERT INTO league_divisions (id, tier, pool_index, label) VALUES (1, 1, 0, 'Division 1'), (2, 2, 0, 'Division 2 A'), (3, 2, 1, 'Division 2 B');
    INSERT INTO league_divisions (id, tier, pool_index, label) SELECT 4 + i, 3, i, 'Division 3 ' || chr(65 + i) FROM generate_series(0, 3) i;
    INSERT INTO league_divisions (id, tier, pool_index, label, retired_at)
      SELECT 8 + i, 4, i, 'Division 4 ' || chr(65 + i), CASE WHEN i > 3 THEN timestamptz '2026-09-27' END FROM generate_series(0, 7) i;
    INSERT INTO league_divisions (id, tier, pool_index, label, overflow_season_id) VALUES (${EXTRA}, 3, 4, 'Ekstra', '${S6}');
  `);
  await db.query(`
    INSERT INTO teams (name, user_id, is_ai, division, league_division_id, balance)
    SELECT CASE WHEN n <= m.count::int THEN 'Hold ' ELSE 'AI ' END || d.id || '-' || n,
      CASE WHEN n <= m.count::int THEN gen_random_uuid() END, n > m.count::int, d.tier, d.id, 0
    FROM jsonb_each_text($1) m(pool, count) JOIN league_divisions d ON d.id = m.pool::int CROSS JOIN generate_series(1, 24) n`,
  [JSON.stringify(MANAGERS)]);
  // Stillingen blander managere og AI, så begge ender på op- og nedrykningspladser.
  await db.exec(`
    INSERT INTO season_standings (season_id, team_id, division, league_division_id, rank_in_division, total_points)
      SELECT '${S6}', id, division, league_division_id, rank, 100 - rank FROM (
        SELECT *, row_number() OVER (PARTITION BY league_division_id ORDER BY md5(name)) AS rank FROM teams) t;
    INSERT INTO races (season_id, league_division_id, status, name)
      SELECT '${S6}', id, 'completed', 'Kørt løb ' || id FROM league_divisions WHERE retired_at IS NULL;
  `);
});
after(() => db.close());

/**
 * En prøve på kopien, som rulles tilbage bagefter. `broken` = tabeller hvis læsning fejler.
 * @param {string} name
 * @param {(ctx: { client: any, calls: any[], broken: Set<string>, project: () => Promise<any> }) => Promise<void>} run
 */
function copyTest(name, run) {
  test(name, { timeout: 300000 }, async () => {
    await db.exec("BEGIN");
    try {
      /** @type {any[]} */
      const calls = [];
      const broken = new Set();
      const pg = createPgFixtureClient(db, { calls, rpcQueries: {
        increment_balance_with_audit: (/** @type {any} */ p) =>
          ["SELECT increment_balance_with_audit($1, $2, $3) AS result", [p.p_team_id, p.p_delta, p.p_finance_payload]],
        consolidate_signup_overflow: (/** @type {any} */ p) => ["SELECT consolidate_signup_overflow($1, $2, $3, $4) AS result",
          [p.p_season_id, JSON.stringify(p.p_members), JSON.stringify(p.p_moves), p.p_now]],
        ai_pool_retirement_enabled: () => ["SELECT ai_pool_retirement_enabled() AS result", []],
        // Kopiens hold har ingen bestyrelsesplaner, så der er ingen kvitteringer at læse.
        read_cutover_board_replay: () => ["SELECT '[]'::jsonb AS result", []],
        reserve_ai_pool_retirements: (/** @type {any} */ p) => ["SELECT reserve_ai_pool_retirements($1, $2) AS result", [p.p_pool_id, p.p_now]],
        plan_ai_pool_retirements: (/** @type {any} */ p) => ["SELECT coalesce(jsonb_agg(plan), '[]') AS result FROM plan_ai_pool_retirements($1, $2) plan", [p.p_pool_id, p.p_now]],
        retire_ai_pool_team: (/** @type {any} */ p) => ["SELECT retire_ai_pool_team($1, $2) AS result", [p.p_team_id, p.p_now]],
      } });
      const client = { ...pg, from: (/** @type {string} */ table) => {
        const query = /** @type {any} */ (pg.from(table));
        if (broken.has(table)) query.then = (/** @type {any} */ ok) => ok({ data: null, error: { message: `${table} unavailable` } });
        return query;
      } };
      await run({ client, calls, broken, project: () => projectCutoverSeniorPools({ supabase: client, seasonId: S6, seasonNumber: 6 }) });
    } finally {
      await db.exec("ROLLBACK");
    }
  });
}

const rows = async (/** @type {string} */ sql, /** @type {any[]} */ params = []) => (await db.query(sql, params)).rows;
const activePools = async () => (await rows("SELECT id::int FROM league_divisions WHERE retired_at IS NULL ORDER BY id")).map((/** @type {any} */ r) => r.id);
const managerPools = async () => new Map((await rows("SELECT id, league_division_id::int AS pool FROM teams WHERE NOT is_ai ORDER BY id"))
  .map((/** @type {any} */ r) => [r.id, r.pool]));
const idsOf = (/** @type {any[]} */ pools) => pools.map((p) => Number(p.id)).sort((a, b) => a - b);
const setFlag = (/** @type {string} */ key, /** @type {string} */ value) => db.query("UPDATE app_config SET value = $2 WHERE key = $1", [key, JSON.stringify(value)]);
const byTeam = (/** @type {Map<string, any>} */ map) => [...map].map(([id, pool]) => [id, Number(pool)]).sort(([a], [b]) => (a < b ? -1 : 1));

/** Forventet stop: samme fejlklasse som sæsonskiftet, med sin egen kode. */
const stops = (/** @type {string} */ code, /** @type {RegExp} */ message) => (/** @type {any} */ error) => {
  assert.ok(error instanceof SeasonOverflowPreflightError, String(error));
  assert.equal(/** @type {any} */ (error).code, code);
  assert.match(error.message, message);
  return true;
};

const seasonEnd = (/** @type {any} */ client, deps = {}) => processSeasonEnd(S6, /** @type {any} */ ({
  supabase: client, now: NOW, atomicCutover: true,
  reconcileAiTeamsForPool: (/** @type {any} */ args) =>
    reconcileAiTeamsForPool({ ...args, now: NOW, deps: { allocateSquadForTeam: async () => {} } }),
  ...deps,
}));

const calendarArgs = (/** @type {any} */ client, /** @type {Set<number>} */ retireIds) => ({
  supabase: client, seasonId: S7, seasonNumber: 7, seasonStartDate: "2026-12-27", from: new Date("2026-12-27T00:00:00Z"),
  realDays: 27, raceDayTarget: 135, seasonTransitionAt: "2026-12-26T16:00:00Z", seasonLastRaceDay: "2027-01-23",
  cutoverRetiredPoolIds: /** @type {any} */ ([...retireIds]),
});

// ── Prøven på kopien ─────────────────────────────────────────────────────────

for (const [label, interrupted] of /** @type {Array<[string, any]>} */ ([
  ["uden stop", null],
  ["stoppet lige efter flytningen, før kvitteringen", { recordMovementComplete: async () => { throw new Error("worker stopped"); } }],
])) {
  copyTest(`#9431 kopi: kalenderen skrevet før skiftet passer med det rigtige sæsonskifte (${label})`, async ({ client, calls, project }) => {
    const membersBefore = await managerPools();
    const cutover = await resolveCalendarCutover({ supabase: client, seasonNumber: 7 });
    const projection = await project();
    assert.equal(projection.source, "overflow");
    assert.deepEqual([...projection.retireIds].map(Number), [EXTRA]);
    assert.deepEqual(idsOf(projection.remaining), ORDINARY);
    assert.deepEqual([...cutover.retireIds].map(Number), [EXTRA], "værktøjet bruger samme svar");
    assert.equal(calls.some(({ operation, table }) => operation !== "select" && table !== "ai_pool_retirement_enabled"), false, "beregningen skriver intet");

    // Tørkørsel: pyramiden er 1/2/4/4, og kalenderens egne porte er grønne.
    const plan = await materializeTierCalendars({ ...calendarArgs(client, cutover.retireIds), dryRun: true });
    assert.deepEqual(plan.planTiers.map((/** @type {any} */ t) => t.pools.length), [1, 2, 4, 4]);
    assert.deepEqual(detectSeniorPoolStructureViolations({ planTiers: plan.planTiers, seasonNumber: 7 }), []);
    assert.deepEqual(gatePlan(plan).blocking, []);

    // Skriv kalenderen, FØR sæsonskiftet.
    const written = await materializeTierCalendars({ ...calendarArgs(client, cutover.retireIds), dryRun: false });
    assert.ok(written.racesInserted > 0);
    const verified = await postVerify({ supabase: client, seasonId: S7, now: NOW, planTiers: plan.planTiers });
    assert.deepEqual(verified.pools.map(([id]) => Number(id)), ORDINARY);
    assert.deepEqual(verified.shortfalls, [], "hele seniorkalenderen er skrevet, så kontrollen finder ingen mangler (#9164)");

    // Det rigtige sæsonskifte på samme kopi.
    if (interrupted) {
      await assert.rejects(seasonEnd(client, interrupted), /worker stopped/);
      const afterStop = await managerPools();
      assert.deepEqual(byTeam(afterStop), byTeam(projection.destinations), "flytningen var gemt, da skiftet stoppede");
      const midway = await project();
      assert.equal(midway.source, "consolidated");
      assert.deepEqual(midway.closing, []);
      assert.deepEqual(idsOf(midway.remaining), ORDINARY);
      assert.deepEqual(byTeam(midway.destinations), byTeam(afterStop), "genoptagelsen flytter ingen igen");
    }
    const rpcsBefore = calls.filter(({ table }) => table === "consolidate_signup_overflow").length;
    await seasonEnd(client);
    assert.equal(calls.filter(({ table }) => table === "consolidate_signup_overflow").length - rpcsBefore, interrupted ? 0 : 1);

    // Samme grupper, samme id'er, og hvert managerhold står, hvor beregningen sagde.
    assert.deepEqual(await activePools(), ORDINARY);
    const membersAfter = await managerPools();
    assert.equal(membersAfter.size, membersBefore.size);
    assert.deepEqual(byTeam(membersAfter), byTeam(projection.destinations));
    assert.ok([...membersAfter].some(([id, pool]) => pool !== membersBefore.get(id)), "prøven skal flytte hold");
    assert.deepEqual((await rows("SELECT league_division_id::int AS id, count(*)::int AS n FROM teams WHERE retired_at IS NULL GROUP BY 1 HAVING count(*) <> 24")), [], "hver gruppe har 24 hold");

    // Hvert managerhold har løb, og ingen løb ligger i en lukket gruppe.
    assert.deepEqual(await rows(`SELECT t.name FROM teams t WHERE NOT t.is_ai
      AND NOT EXISTS (SELECT 1 FROM races r WHERE r.season_id = $1 AND r.league_division_id = t.league_division_id)`, [S7]), []);
    assert.deepEqual(await rows(`SELECT r.id FROM races r JOIN league_divisions d ON d.id = r.league_division_id
      WHERE r.season_id = $1 AND d.retired_at IS NOT NULL`, [S7]), []);
    // Alle grupper i en division har samme løb, tider og ruter.
    const signatures = await rows(`SELECT d.tier, d.id::int, md5(string_agg(concat_ws('|', r.pool_race_id, s.stage_number, s.scheduled_at,
        s.game_day, p.profile_type, p.finale_type, p.distance_km, p.demand_vector), ';' ORDER BY r.pool_race_id, s.stage_number)) AS signature,
        min(s.scheduled_at) AS first
      FROM races r JOIN league_divisions d ON d.id = r.league_division_id
      JOIN race_stage_schedule s ON s.race_id = r.id JOIN race_stage_profiles p USING (race_id, stage_number)
      WHERE r.season_id = $1 GROUP BY d.tier, d.id ORDER BY d.id`, [S7]);
    assert.deepEqual(signatures.map((/** @type {any} */ r) => r.id), ORDINARY);
    for (const tier of [1, 2, 3, 4]) {
      assert.equal(new Set(signatures.filter((/** @type {any} */ r) => r.tier === tier).map((/** @type {any} */ r) => r.signature)).size, 1, `D${tier}`);
    }
    // Mindst 24 timer fra skiftet til første etape i hver gruppe.
    for (const row of signatures) assert.ok(new Date(row.first).getTime() - NOW.getTime() >= 24 * 3600_000, `gruppe ${row.id}`);
  });
}

copyTest("#9431 før rettelsen: uden sæsonskiftets svar får ekstragruppen løb, og selve sæsonskiftet stopper", async ({ client }) => {
  const plan = await materializeTierCalendars({ ...calendarArgs(client, new Set()), dryRun: true });
  assert.match(detectSeniorPoolStructureViolations({ planTiers: plan.planTiers, seasonNumber: 7 }).join(), /D3: 5 puljer/);
  await materializeTierCalendars({ ...calendarArgs(client, new Set()), dryRun: false });
  await assert.rejects(seasonEnd(client), /Cannot consolidate overflow while racing/);
});

// ── Stop, hver for sig ───────────────────────────────────────────────────────

for (const table of ["app_config", "league_divisions", "teams", "season_standings", "races"]) {
  copyTest(`#9431 stop: ${table} kan ikke læses`, async ({ client, broken, project }) => {
    broken.add(table);
    await assert.rejects(project(), (/** @type {any} */ e) => e instanceof SeasonOverflowPreflightError);
    await assert.rejects(resolveCalendarCutover({ supabase: client, seasonNumber: 7 }), /kan ikke læses.*IKKE planlagt/);
  });
}

copyTest("#9431 stop: ingen stilling for den afgående sæson", async ({ project }) => {
  await db.exec("DELETE FROM season_standings");
  await assert.rejects(project(), stops("state_unreadable", /No season standings/));
});

copyTest("#9431 stop: manglende plads giver samme besked som sæsonskiftet", async ({ client, project }) => {
  // Division 3 fyldes med managere, så ekstragruppens hold ikke kan være der.
  await db.exec("UPDATE teams SET is_ai = false, user_id = gen_random_uuid() WHERE division = 3");
  await assert.rejects(project(), stops("switch_blocked", /Season overflow capacity needs an owner decision/));
  await assert.rejects(resolveCalendarCutover({ supabase: client, seasonNumber: 7 }), /kræver ejerens beslutning/);
  await assert.rejects(seasonEnd(client), /Season overflow capacity needs an owner decision/);
});

copyTest("#9431 B: en næsten fuld Division 1 passer, fordi de sikre nedrykkere giver plads", async ({ client, project }) => {
  // 22 managere og 2 AI-hold: fire rykker ned, så mindst to af dem er managere. 22 + 4 - 2 = 24.
  await db.exec(`UPDATE teams SET is_ai = false, user_id = gen_random_uuid() WHERE id IN (
    SELECT id FROM teams WHERE league_division_id = 1 AND is_ai ORDER BY name LIMIT 5)`);
  await db.exec(`UPDATE races SET status = 'scheduled' WHERE season_id = '${S6}'`);
  const top = async () => (await project()).worstCase.find((/** @type {any} */ t) => t.tier === 1);
  assert.deepEqual(await top(), { tier: 1, seats: 24, members: 22, arrivals: 4, certainDepartures: 2, worst: 24 });
  // Beregningen skal holde i det rigtige skifte, også når stillingen vendes helt om.
  await db.exec("UPDATE season_standings SET rank_in_division = 25 - rank_in_division, total_points = 200 - total_points");
  assert.deepEqual((await top()).worst, 24);
  await db.exec("UPDATE races SET status = 'completed'");
  await seasonEnd(client);
  const [{ n }] = await rows("SELECT count(*)::int AS n FROM teams WHERE league_division_id = 1 AND NOT is_ai");
  assert.ok(n <= 24, `${n} managerhold i Division 1`);
});

copyTest("#9431 B: en række for et hold, der har forladt gruppen, tæller ikke som en sikker afgang", async ({ project }) => {
  await db.exec(`UPDATE teams SET is_ai = false, user_id = gen_random_uuid() WHERE id IN (
    SELECT id FROM teams WHERE league_division_id = 1 AND is_ai ORDER BY name LIMIT 5)`);
  await db.exec(`UPDATE teams SET league_division_id = NULL WHERE id = (
    SELECT id FROM teams WHERE league_division_id = 1 AND NOT is_ai ORDER BY name LIMIT 1)`);
  await db.exec(`UPDATE races SET status = 'scheduled' WHERE season_id = '${S6}'`);
  const top = (await project()).worstCase.find((/** @type {any} */ t) => t.tier === 1);
  assert.deepEqual([top.members, top.certainDepartures, top.worst], [21, 1, 24]);
});

copyTest("#9431 B: et AI-hold uden række kan også tage en nedrykningsplads", async ({ project }) => {
  // 22 managere og 2 AI-hold; det ene AI-hold er nyt og har ingen række endnu.
  await db.exec(`UPDATE teams SET is_ai = false, user_id = gen_random_uuid() WHERE id IN (
    SELECT id FROM teams WHERE league_division_id = 1 AND is_ai ORDER BY name LIMIT 5)`);
  await db.exec(`DELETE FROM season_standings WHERE season_id = '${S6}' AND team_id = (
    SELECT id FROM teams WHERE league_division_id = 1 AND is_ai ORDER BY name LIMIT 1)`);
  await db.exec(`UPDATE races SET status = 'scheduled' WHERE season_id = '${S6}'`);
  const top = (await project()).worstCase.find((/** @type {any} */ t) => t.tier === 1);
  assert.deepEqual([top.members, top.certainDepartures, top.worst], [22, 2, 24]);
});

copyTest("#9431 admin-knappen springer over de samme grupper som sæsonskiftet lukker", async ({ client }) => {
  assert.deepEqual((await poolIdsClosedByCutover({ supabase: client, seasonNumber: 7 })).map(Number), [EXTRA]);
  await db.exec(`UPDATE seasons SET status = 'completed' WHERE id = '${S6}'`);
  assert.deepEqual(await poolIdsClosedByCutover({ supabase: client, seasonNumber: 7 }), [], "skiftet er sket");
  await db.exec(`UPDATE seasons SET status = 'upcoming' WHERE id = '${S6}'`);
  await assert.rejects(poolIdsClosedByCutover({ supabase: client, seasonNumber: 7 }), stops("state_unreadable", /cutover cannot be projected/));
  assert.deepEqual(await poolIdsClosedByCutover({ supabase: /** @type {any} */ ({ from: () => { throw new Error("må ikke læse"); } }), seasonNumber: 6 }), []);
});

test("#9431 sameCutoverPools: en gruppe, der er lukket eller kommet til siden tørkørslen, ses", () => {
  const pools = (/** @type {number[]} */ retire, /** @type {number[]} */ remaining) => ({ retireIds: new Set(retire), remainingIds: new Set(remaining) });
  assert.equal(sameCutoverPools(pools([100], [1, 2]), pools([100], [2, 1])), true);
  assert.equal(sameCutoverPools(pools([100], [1, 2]), pools([100], [1])), false);
  assert.equal(sameCutoverPools(pools([100], [1]), pools([100, 101], [1])), false);
});

copyTest("#9431 stop: det værste udfald passer ikke, før stillingen er endelig; bagefter afgør den rigtige stilling", async ({ client, project }) => {
  // D2 har 22 og 21 managere. Fem D3-grupper kan sende ti hold op og D1 fire ned, men kun syv
  // managerhold forlader D2 med sikkerhed: 43 + 14 - 7 = 50.
  await db.exec(`UPDATE teams SET is_ai = false, user_id = gen_random_uuid() WHERE id IN (
    SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY league_division_id ORDER BY name) AS n
      FROM teams WHERE division = 2 AND is_ai) t WHERE n <= 8)`);
  assert.equal((await project()).standingsFinal, true, "alle løb er kørt: stillingen gælder");
  await db.exec(`UPDATE races SET status = 'scheduled' WHERE season_id = '${S6}' AND league_division_id = 11`);
  await assert.rejects(project(), stops("uncertain_moves", /D2: \d+ managers \+ 14 possible arrivals - \d+ certain departures = \d+, 48 seats/));
  await assert.rejects(resolveCalendarCutover({ supabase: client, seasonNumber: 7 }), /Kør igen efter sidste etape/);
});

copyTest("#9431 stop: AI-pensionering er slukket, så sæsonskiftet ikke kan lukke ekstragruppen", async ({ client, project }) => {
  await setFlag("ai_pool_retirement_v2_enabled", "off");
  await assert.rejects(project(), stops("switch_blocked", /AI team retirement is off/));
  await assert.rejects(seasonEnd(client), /retirement is paused/);
});

copyTest("#9431 stop: en D3-gruppe kan nå at miste sine sidste managere, før stillingen er endelig", async ({ project }) => {
  // To managere midt i stillingen: i den nuværende stilling bliver de, men begge kan nå at flytte.
  await db.exec(`UPDATE teams SET is_ai = true, user_id = NULL WHERE league_division_id = 6;
    UPDATE teams SET is_ai = false, user_id = gen_random_uuid() WHERE id IN (
      SELECT team_id FROM season_standings WHERE league_division_id = 6 AND rank_in_division IN (10, 11))`);
  assert.equal((await project()).standingsFinal, true);
  await db.exec(`UPDATE races SET status = 'scheduled' WHERE season_id = '${S6}'`);
  await assert.rejects(project(), stops("uncertain_moves", /Division 3 C.*Run again after the last stage/));
});

copyTest("#9431 stop: --target-structure kan ikke lukke en gruppe, som sæsonskiftet lader stå", async ({ client }) => {
  await setFlag("smart_signup_placement_enabled", "off");
  const structure = { key: "test", tier: 3, activePools: 4, source: "prøve" };
  await assert.rejects(resolveCalendarCutover({ supabase: client, seasonNumber: 7, structure }), /lader stå: D3 pool 4/);
});

copyTest("#9431 det værste udfald passer: kalenderen må planlægges, før stillingen er endelig", async ({ project }) => {
  await db.exec(`UPDATE races SET status = 'scheduled' WHERE season_id = '${S6}'`);
  const projection = await project();
  assert.equal(projection.standingsFinal, false);
  assert.deepEqual([...projection.retireIds].map(Number), [EXTRA]);
  // Ind: D1 fra to D2-grupper; D2 fra D1 og fem D3-grupper; D3 fra D2 og D4; D4 fra fem D3-grupper.
  assert.deepEqual(projection.worstCase.map((/** @type {any} */ t) => [t.tier, t.members, t.arrivals, t.worst, t.seats]),
    [[1, 17, 4, 21, 24], [2, 27, 14, 41, 48], [3, 58, 16, 74, 96], [4, 20, 20, 40, 96]]);
});

copyTest("#9431 stop: en gruppe uden managere nu, som får managere ved skiftet, nævnes ved navn", async ({ client, project }) => {
  await db.exec("UPDATE teams SET is_ai = true, user_id = NULL WHERE league_division_id = 6");
  await assert.rejects(project(), stops("pool_managers_change", /Division 3 C/));
  await assert.rejects(resolveCalendarCutover({ supabase: client, seasonNumber: 7 }), /første eller mister.*Division 3 C/);
});

copyTest("#9431 stop: en gruppe der mister sine sidste managere ved skiftet, nævnes ved navn", async ({ project }) => {
  await db.exec(`UPDATE teams SET is_ai = true, user_id = NULL WHERE league_division_id IN (${EXTRA}, 2, 6)
      OR (league_division_id IN (10) AND NOT is_ai);
    UPDATE teams SET is_ai = false, user_id = gen_random_uuid() WHERE id = (
      SELECT team_id FROM season_standings WHERE league_division_id = 6 AND rank_in_division = 1);
    UPDATE teams SET is_ai = true, user_id = NULL WHERE id IN (
      SELECT team_id FROM season_standings WHERE (league_division_id = 3 AND rank_in_division > 20) OR league_division_id = 1)`);
  await assert.rejects(project(), stops("pool_managers_change", /Division 3 C/));
});

copyTest("#9431 stop: en ekstragruppe fra en anden sæson lukkes ikke af dette skifte", async ({ project }) => {
  await db.exec(`UPDATE league_divisions SET overflow_season_id = '${S7}' WHERE id = ${EXTRA}`);
  await assert.rejects(project(), stops("foreign_extra_pool", /another season/));
});

for (const [flag, value, source] of [
  ["smart_signup_placement_enabled", "off", "flag_off"],
  ["season_end_skip_division_movement", "on", "movement_skipped"],
]) {
  copyTest(`#9431 ${flag} = ${value}: ekstragruppen bliver, og kalenderen får det at vide`, async ({ client, project }) => {
    await setFlag(flag, value);
    const projection = await project();
    assert.equal(projection.source, source);
    assert.deepEqual([...projection.retireIds], []);
    const cutover = await resolveCalendarCutover({ supabase: client, seasonNumber: 7 });
    assert.deepEqual([...cutover.retireIds], []);
    assert.match(cutover.lines.join("\n"), /⚠.*lukker ingen grupper/);
    // Med fem D3-grupper stopper pyramide-kontrollen kalenderen (se prøven "før rettelsen").
  });
}

copyTest("#9431 ingen ekstragruppe: ingen grupper lukker, og holdene ender som efter en almindelig op- og nedrykning", async ({ client, project }) => {
  await db.exec(`DELETE FROM races WHERE league_division_id = ${EXTRA};
    DELETE FROM teams WHERE league_division_id = ${EXTRA}; DELETE FROM league_divisions WHERE id = ${EXTRA}`);
  const projection = await project();
  assert.equal(projection.source, "ordinary");
  assert.deepEqual([...projection.retireIds], []);
  assert.deepEqual(idsOf(projection.remaining), ORDINARY);
  await seasonEnd(client);
  assert.deepEqual(await activePools(), ORDINARY);
  assert.deepEqual(byTeam(await managerPools()), byTeam(projection.destinations));
});
