import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";
import { isSmartSignupPlacementEnabled } from "./smartSignupPlacementFlag.js";
import { BOARD_PROFILE_ABILITIES_FLAG_KEY as BOARD_FLAG } from "./boardProfileAbilities9545.js";
import { deriveTeamIdentityProfile } from "./boardIdentity.js";
import { withSeasonCutoverWorker } from "./seasonCutoverWorker9302.js";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
const { assertSeasonOverflowCapacity, processSeasonEnd, SeasonOverflowPreflightError } = await import("./economyEngine.js");

const NOW = new Date("2026-12-08T12:00:00Z");
const SEASON = "00000000-0000-4000-8000-000000000001";
const MOVEMENT_FLAG = "season_end_skip_division_movement";

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE service_role;
    CREATE ROLE authenticated;
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer UNIQUE, status text, start_date date);
    CREATE TABLE app_config (key text PRIMARY KEY, value jsonb);
    CREATE TABLE transfer_windows (created_at timestamptz, board_test_mode boolean);
    CREATE TABLE league_divisions (
      id integer PRIMARY KEY, tier integer, pool_index integer DEFAULT 0, label text,
      squad text, retired_at timestamptz, overflow_season_id uuid REFERENCES seasons
    );
    CREATE TABLE teams (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, name text, balance bigint DEFAULT 0,
      division integer, league_division_id integer REFERENCES league_divisions,
      is_ai boolean DEFAULT false, is_bank boolean DEFAULT false, is_frozen boolean DEFAULT false,
      is_test_account boolean DEFAULT false, retired_at timestamptz
    );
    CREATE TABLE riders (
      id uuid PRIMARY KEY, team_id uuid, firstname text, lastname text, is_u25 boolean,
      birthdate date, squad text, is_academy boolean, salary integer, market_value integer,
      uci_points integer, nationality_code text, popularity integer, reputation integer,
      stat_fl integer, stat_bj integer, stat_kb integer, stat_bk integer, stat_tt integer,
      stat_prl integer, stat_bro integer, stat_sp integer, stat_acc integer, stat_ned integer,
      stat_udh integer, stat_mod integer, stat_res integer, stat_ftr integer
    );
    CREATE TABLE rider_derived_abilities (
      rider_id uuid PRIMARY KEY, climbing integer, time_trial integer, flat integer,
      tempo integer, sprint integer, acceleration integer, punch integer, endurance integer,
      recovery integer, durability integer, descending integer, cobblestone integer,
      positioning integer, aggression integer
    );
    CREATE TABLE board_profiles (id integer PRIMARY KEY, team_id uuid);
    CREATE TABLE team_board_members (team_id uuid, archetype_key text, is_chairman boolean);
    CREATE TABLE board_mandates (id integer PRIMARY KEY, status text, season_number integer, updated_at timestamptz);
    CREATE TABLE season_standings (
      id integer PRIMARY KEY, season_id uuid REFERENCES seasons, team_id uuid REFERENCES teams,
      division integer, league_division_id integer, rank_in_division integer, total_points integer
    );
    CREATE TABLE finance_transactions (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      team_id uuid, type text, amount bigint, description text, season_id uuid, race_id uuid,
      related_loan_id uuid, actor_type text, actor_id uuid, source_path text, reason_code text,
      before_balance bigint, after_balance bigint, related_entity_type text, related_entity_id uuid,
      idempotency_key text UNIQUE
    );
    CREATE TABLE notifications (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      user_id uuid, type text, title text, message text, related_id uuid,
      created_at timestamptz DEFAULT '2026-12-08T12:00:00Z'
    );
    CREATE TABLE events (id integer GENERATED ALWAYS AS IDENTITY, kind text);
    CREATE FUNCTION record_effect() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO events (kind) VALUES (TG_ARGV[0]);
      RETURN NEW;
    END $$;
    CREATE TRIGGER bonus_recorded AFTER INSERT ON finance_transactions
      FOR EACH ROW EXECUTE FUNCTION record_effect('bonus');
    CREATE TRIGGER team_moved AFTER UPDATE OF league_division_id ON teams
      FOR EACH ROW WHEN (OLD.league_division_id IS DISTINCT FROM NEW.league_division_id)
      EXECUTE FUNCTION record_effect('move');
    CREATE TRIGGER notification_delivered AFTER INSERT ON notifications
      FOR EACH ROW EXECUTE FUNCTION record_effect('notification');
    CREATE TRIGGER season_closed AFTER UPDATE OF status ON seasons
      FOR EACH ROW EXECUTE FUNCTION record_effect('complete');
    INSERT INTO seasons VALUES ('${SEASON}', 4, 'active', '2026-11-01'),
      ('00000000-0000-4000-8000-000000000002', 5, 'upcoming', '2026-12-09');
    INSERT INTO app_config VALUES ('${MOVEMENT_FLAG}', '"off"'), ('smart_signup_placement_enabled', '"off"');
    INSERT INTO league_divisions (id, tier, label, squad) VALUES
      (20, 2, 'Fixture 2', 'senior'), (30, 3, 'Fixture 3', NULL), (40, 4, 'Fixture 4', 'senior');
    INSERT INTO league_divisions (id, tier, label, squad, retired_at) VALUES
      (41, 4, 'Retired fixture', 'senior', '2026-11-01'),
      (42, 4, 'Youth fixture', 'junior', NULL);
    INSERT INTO teams (name, division, league_division_id, is_ai)
      SELECT 'Fixture AI ' || d.id || '-' || n, d.tier, d.id, true
      FROM league_divisions d CROSS JOIN generate_series(1, 23) n
      WHERE d.id IN (20, 30, 40);
    INSERT INTO teams (name, division, league_division_id, user_id)
      SELECT names.name, 3, 30, gen_random_uuid()
      FROM (VALUES ('Promoted'), ('Stays'), ('Relegated')) names(name);
    WITH placed AS (
      SELECT t.id, match.rank FROM teams t JOIN
        (VALUES ('Promoted', 1), ('Fixture AI 30-1', 2), ('Stays', 3), ('Fixture AI 30-2', 4),
          ('Relegated', 5), ('Fixture AI 30-3', 6), ('Fixture AI 30-4', 7), ('Fixture AI 30-5', 8)) match(name, rank)
      USING (name)
    )
    INSERT INTO season_standings SELECT rank, '${SEASON}', id, 3, 30, rank, 100 - rank FROM placed;
    INSERT INTO board_mandates (id, status, season_number) VALUES (1, 'active', 4), (2, 'proposed', 4);
  `);
  await db.exec(await readFile(new URL("../../database/2026-05-26-backend-message-codes.sql", import.meta.url), "utf8"));
  const calls = [];
  const rpcQueries = {
    increment_balance_with_audit: ({ p_team_id, p_delta, p_finance_payload }) => [
      "SELECT increment_balance_with_audit($1, $2, $3) AS result",
      [p_team_id, p_delta, p_finance_payload],
    ],
  };
  const newClient = () => createPgFixtureClient(db, { calls, rpcQueries });
  return { db, calls, newClient, run: () => processSeasonEnd(SEASON, { supabase: newClient(), now: NOW }) };
}

async function verifyCompleted(db) {
  const { rows: members } = await db.query("SELECT name, division, league_division_id FROM teams WHERE NOT is_ai ORDER BY division");
  assert.deepEqual(members, [
    { name: "Promoted", division: 2, league_division_id: 20 },
    { name: "Stays", division: 3, league_division_id: 30 },
    { name: "Relegated", division: 4, league_division_id: 40 },
  ]);
  const { rows: aiCounts } = await db.query(`
    SELECT league_division_id, count(*)::int AS count FROM teams WHERE is_ai GROUP BY league_division_id ORDER BY league_division_id
  `);
  assert.deepEqual(aiCounts, [20, 30, 40].map((id) => ({ league_division_id: id, count: 23 })));
  const { rows: notifications } = await db.query(`
    SELECT t.name, n.type, n.title, n.message, n.metadata
    FROM notifications n JOIN teams t USING (user_id) ORDER BY n.id
  `);
  assert.deepEqual(notifications, [
    { name: "Promoted", type: "board_update", title: "Promoted! 🎉",
      message: "Congratulations! Your team moves up to Division 2.",
      metadata: { titleCode: "notif.divisionPromoted.title", titleParams: {},
        messageCode: "notif.divisionPromoted.message", messageParams: { division: 2 } } },
    { name: "Relegated", type: "board_update", title: "Relegation",
      message: "Your team drops to Division 4.",
      metadata: { titleCode: "notif.divisionRelegated.title", titleParams: {},
        messageCode: "notif.divisionRelegated.message", messageParams: { division: 4 } } },
  ]);
  const { rows: bonuses } = await db.query(`
    SELECT t.name, f.metadata, t.balance = f.after_balance AND f.amount > 0 AS credited
    FROM finance_transactions f JOIN teams t ON t.id = f.team_id ORDER BY f.id
  `);
  assert.deepEqual(bonuses, [
    { name: "Promoted", metadata: { code: "tx.bonus", params: { division: 3, rank: 1 } }, credited: true },
    { name: "Stays", metadata: { code: "tx.bonus", params: { division: 3, rank: 3 } }, credited: true },
  ]);
  const { rows: effects } = await db.query("SELECT kind FROM events ORDER BY id");
  assert.deepEqual(effects.map(({ kind }) => kind), ["bonus", "bonus", "move", "notification", "move", "notification", "complete"]);
  assert.deepEqual((await db.query("SELECT status FROM board_mandates ORDER BY id")).rows,
    [{ status: "completed" }, { status: "lapsed" }]);
  assert.equal((await db.query("SELECT status FROM seasons WHERE id = $1", [SEASON])).rows[0].status, "completed");
}

test("ordinary processSeasonEnd finishes after resuming from a failed relegation on PGlite", async (t) => {
  const { db, calls, newClient, run } = await fixture(t);
  await db.exec(`
    ALTER TABLE league_divisions DROP COLUMN overflow_season_id;
    CREATE FUNCTION fixture_block_move() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture interrupts relegation'; END $$;
    CREATE TRIGGER block_move BEFORE UPDATE OF league_division_id ON teams
      FOR EACH ROW WHEN (OLD.name = 'Relegated') EXECUTE FUNCTION fixture_block_move();
  `);
  await assertSeasonOverflowCapacity(newClient(), SEASON, 4);
  assert.deepEqual(calls.map(({ table }) => table), ["app_config"]);
  calls.length = 0;
  await assert.rejects(run, /fixture interrupts relegation/);
  const flagRead = calls.findIndex(({ table, params }) => table === "app_config" && params[0] === MOVEMENT_FLAG);
  const poolRead = calls.findIndex(({ table, columns }) => table === "league_divisions" && columns === "id, tier, pool_index");
  const bonus = calls.findIndex(({ operation }) => operation === "rpc");
  assert.ok(bonus >= 0 && bonus < flagRead && flagRead < poolRead, JSON.stringify(calls));
  assert.equal(calls.some(({ table, columns }) => table === "league_divisions" && columns === "*"), false);
  assert.deepEqual((await db.query("SELECT kind FROM events ORDER BY id")).rows,
    [{ kind: "bonus" }, { kind: "bonus" }, { kind: "move" }, { kind: "notification" }]);
  assert.equal((await db.query("SELECT status FROM seasons WHERE id = $1", [SEASON])).rows[0].status, "active");
  await db.exec("DROP TRIGGER block_move ON teams");
  await run();
  await verifyCompleted(db);
});

test("overflow preflight aborts before bonus, movements and messages, then ordinary season end resumes", async (t) => {
  const { db, calls, run } = await fixture(t);
  await db.query(`
    INSERT INTO league_divisions (id, tier, pool_index, label, squad, overflow_season_id)
    VALUES (31, 3, 1, 'Extra fixture', 'senior', $1)
  `, [SEASON]);
  await db.exec(`
    UPDATE app_config SET value = '"on"' WHERE key = 'smart_signup_placement_enabled';
    INSERT INTO teams (name, division, league_division_id, user_id)
    SELECT 'Overflow manager ' || n, 3, 31, gen_random_uuid() FROM generate_series(1, 25) n
  `);
  await assert.rejects(run, (error) => {
    assert.ok(error instanceof SeasonOverflowPreflightError);
    assert.match(error.cause.message, /overflow capacity/);
    return true;
  });
  assert.ok(calls.some(({ table, columns }) => table === "league_divisions" && columns === "*"));
  assert.equal(calls.some(({ operation }) => operation !== "select"), false);
  assert.deepEqual((await db.query("SELECT kind FROM events")).rows, []);
  assert.deepEqual((await db.query("SELECT status FROM board_mandates ORDER BY id")).rows,
    [{ status: "active" }, { status: "proposed" }]);
  assert.equal((await db.query("SELECT status FROM seasons WHERE id = $1", [SEASON])).rows[0].status, "active");

  await db.exec("DELETE FROM teams WHERE league_division_id = 31; DELETE FROM league_divisions WHERE id = 31;");
  await run();
  await verifyCompleted(db);
});

test("failed smart signup flag read with an active overflow stops both season paths before writes", async (t) => {
  const { db, calls, newClient } = await fixture(t);
  const supabase = newClient();
  const run = () => processSeasonEnd(SEASON, { supabase, now: NOW });
  assert.equal(await isSmartSignupPlacementEnabled(supabase), false);
  await db.query(`
    INSERT INTO league_divisions (id, tier, pool_index, label, squad, overflow_season_id)
    VALUES (31, 3, 1, 'Extra fixture', 'senior', $1)
  `, [SEASON]);
  await db.exec(`
    UPDATE app_config SET value = '"on"' WHERE key = 'smart_signup_placement_enabled';
    INSERT INTO teams (name, division, league_division_id, user_id)
    SELECT 'Overflow manager ' || n, 3, 31, gen_random_uuid() FROM generate_series(1, 25) n;
    ALTER TABLE app_config RENAME TO app_config_unavailable;
  `);

  const [adminPreflight] = await Promise.allSettled([assertSeasonOverflowCapacity(supabase, SEASON, 4)]);
  const [seasonEnd] = await Promise.allSettled([run()]);
  assert.deepEqual((await db.query("SELECT kind FROM events")).rows, []);
  assert.equal(calls.some(({ operation }) => operation !== "select"), false);
  for (const result of [adminPreflight, seasonEnd]) {
    assert.equal(result.status, "rejected");
    assert.ok(result.reason instanceof SeasonOverflowPreflightError);
    assert.match(result.reason.cause.message, /smart_signup_placement_enabled.*read failed/);
  }
  assert.equal((await db.query("SELECT status FROM seasons WHERE id = $1", [SEASON])).rows[0].status, "active");

  await db.exec("ALTER TABLE app_config_unavailable RENAME TO app_config");
  await assert.rejects(run, (error) => error instanceof SeasonOverflowPreflightError
    && /overflow capacity/.test(error.cause.message));
  assert.deepEqual((await db.query("SELECT kind FROM events")).rows, []);
  await db.exec("DELETE FROM teams WHERE league_division_id = 31; DELETE FROM league_divisions WHERE id = 31;");
  await run();
  await verifyCompleted(db);
});

// ── #9545: kontakten for bestyrelsens holdprofil læses strengt ved skiftet ──

/** Lad de første `times` læsninger af kontakten fejle; alt andet går uændret videre. */
function failBoardFlagReads(client, times) {
  const seen = { reads: 0 };
  const supabase = {
    rpc: (...args) => client.rpc(...args),
    from(table) {
      if (table !== "app_config") return client.from(table);
      return {
        select: (columns) => ({
          eq(column, key) {
            const query = client.from(table).select(columns).eq(column, key);
            if (key !== BOARD_FLAG) return query;
            return {
              maybeSingle: async () => {
                seen.reads += 1;
                return seen.reads <= times ? { data: null, error: { message: "fixture flag outage" } } : query.maybeSingle();
              },
            };
          },
        }),
      };
    },
  };
  return { supabase, seen };
}

/** Kør sæsonafslutningen, og saml de hold, som næste sæsons mål regnes ud fra. */
async function runWithFlagOutage(f, times) {
  const { supabase, seen } = failBoardFlagReads(f.newClient(), times);
  const waits = [];
  const judged = new Map();
  const sweeps = [];
  const run = processSeasonEnd(SEASON, {
    supabase, now: NOW,
    flagRetrySleep: async (ms) => { waits.push(ms); },
    advanceMandateAtSeasonEnd: async (_client, { team, riders }) => {
      assert.ok(!judged.has(team.name), `${team.name} fik mål to gange`);
      judged.set(team.name, { team, riders });
    },
    isSeasonSignupEnabled: async () => true,
    runParkingSweep: async ({ abilitiesOn }) => {
      sweeps.push(abilitiesOn);
      return { alreadySwept: true, park: null, unpark: null, signupsReset: null, signupsResetError: null };
    },
  });
  const [result] = await Promise.allSettled([run]);
  return { result, reads: seen.reads, waits, judged, sweeps };
}

/** Et sprinthold født med de nye evner: ingen gamle stat_*. */
async function addSprinters(db) {
  await db.exec(`
    INSERT INTO riders (id, team_id, firstname, lastname, is_u25, squad)
      SELECT gen_random_uuid(), t.id, 'Fixture', 'Sprinter ' || n, false, 'senior'
      FROM teams t CROSS JOIN generate_series(1, 10) n WHERE t.name = 'Stays';
    INSERT INTO rider_derived_abilities
      SELECT id, 25, 35, 70, 45, 90, 88, 50, 55, 50, 60, 50, 40, 75, 50 FROM riders;
  `);
}
const setBoardFlag = (db, value) => db.query("INSERT INTO app_config VALUES ($1, $2)", [BOARD_FLAG, JSON.stringify(value)]);
const profileOf = ({ team, riders }) => deriveTeamIdentityProfile({ team: { ...team, riders } }).primary_specialization;
const writesIn = (calls) => calls.filter(({ operation }) => operation !== "select");

test("#9545 sæsonskiftet: to fejlede læsninger og så held giver den tændte holdtype", async (t) => {
  const f = await fixture(t);
  await addSprinters(f.db);
  await setBoardFlag(f.db, "on");
  const { result, reads, waits, judged, sweeps } = await runWithFlagOutage(f, 2);
  assert.equal(result.status, "fulfilled", String(result.reason));
  assert.equal(profileOf(judged.get("Stays")), "sprint");
  assert.ok(judged.get("Stays").riders.every((rider) => rider.board_abilities));
  assert.equal(reads, 3);
  assert.equal(waits.length, 2);
  assert.deepEqual(sweeps, [true], "de genindplacerede hold får det samme svar uden et nyt opslag");
  await verifyCompleted(f.db);
});

test("#9545 sæsonskiftet: vedvarende fejl stopper før enhver skrivning, og en ny kørsel fuldfører", async (t) => {
  const f = await fixture(t);
  await addSprinters(f.db);
  await setBoardFlag(f.db, "on");
  const stopped = await runWithFlagOutage(f, Infinity);
  assert.equal(stopped.result.status, "rejected");
  // Admin-ruten frigiver kun sit krav på sæsonen ved netop denne fejltype.
  assert.ok(stopped.result.reason instanceof SeasonOverflowPreflightError);
  assert.match(stopped.result.reason.message, new RegExp(`${BOARD_FLAG}.*4 forsøg \\(fixture flag outage\\).*før den skrev noget`));
  assert.equal(stopped.reads, 4);
  assert.deepEqual(stopped.waits, [500, 1_500, 4_000]);
  assert.deepEqual(writesIn(f.calls), []);
  assert.equal(stopped.judged.size, 0);
  assert.deepEqual(stopped.sweeps, []);
  assert.deepEqual((await f.db.query("SELECT kind FROM events")).rows, []);
  assert.equal((await f.db.query("SELECT status FROM seasons WHERE id = $1", [SEASON])).rows[0].status, "active");

  const resumed = await runWithFlagOutage(f, 0);
  assert.equal(resumed.result.status, "fulfilled", String(resumed.result.reason));
  assert.equal(profileOf(resumed.judged.get("Stays")), "sprint");
  assert.deepEqual([...resumed.judged.keys()].sort(), ["Promoted", "Relegated", "Stays"]);
  await verifyCompleted(f.db);
});

test("#9545 sæsonskiftet: slukket, beta og manglende række regner som før uden genforsøg", async (t) => {
  for (const value of [undefined, "off", "beta"]) {
    const f = await fixture(t);
    await addSprinters(f.db);
    if (value) await setBoardFlag(f.db, value);
    const { result, reads, waits, judged, sweeps } = await runWithFlagOutage(f, 0);
    assert.equal(result.status, "fulfilled", String(result.reason));
    assert.equal(reads, 1);
    assert.deepEqual(sweeps, [false]);
    assert.deepEqual(waits, []);
    const stays = judged.get("Stays");
    assert.notEqual(profileOf(stays), "sprint");
    assert.ok(stays.riders.length === 10 && stays.riders.every((rider) => !("board_abilities" in rider) && rider.rider_derived_abilities));
    await verifyCompleted(f.db);
  }
});

test("#9545 skiftets arbejder: et stop frigiver kravet, og næste forsøg fortsætter samme sted", async (t) => {
  const f = await fixture(t);
  // Arbejderen bruger de rigtige pauser; prøven venter dem ikke ud.
  const delays = [];
  t.mock.method(globalThis, "setTimeout", (callback, ms) => { delays.push(ms); return setImmediate(callback); });
  const marks = [];
  const worker = async (times) => {
    const { supabase } = failBoardFlagReads(f.newClient(), times);
    const progress = { status: "claimed", standings_completed_at: NOW, start_completed_at: NOW };
    const rpcs = {
      read_season_cutover_preparation: () => ({ from_season_id: SEASON, opened_at: NOW }),
      claim_season_cutover: () => progress,
      record_season_cutover_progress: ({ p_phase }) => { marks.push(p_phase); return null; },
      read_cutover_board_replay: () => [],
    };
    const passthrough = supabase.rpc;
    supabase.rpc = async (name, args) => {
      if (name === "move_cutover_team") {
        await f.db.query("UPDATE teams SET division = $1, league_division_id = $2 WHERE id = $3", [args.p_division, args.p_pool_id, args.p_team_id]);
        return { data: null, error: null };
      }
      return rpcs[name] ? { data: rpcs[name](args), error: null } : passthrough(name, args);
    };
    return withSeasonCutoverWorker({
      supabase, fromSeason: { id: SEASON, number: 4 }, toSeason: { id: "00000000-0000-4000-8000-000000000002", number: 5 },
      now: NOW, clock: () => NOW, work: async () => ({ status: "published" }),
    });
  };
  await assert.rejects(worker(Infinity), new RegExp(BOARD_FLAG));
  assert.deepEqual(marks, ["release"]);
  assert.deepEqual(delays.filter((ms) => ms >= 500), [500, 1_500, 4_000]);
  assert.deepEqual(writesIn(f.calls), []);

  marks.length = 0;
  assert.deepEqual(await worker(0), { status: "published" });
  assert.deepEqual(marks, ["movement", "season_end", "finalization"]);
  // Bonus og flytning er sket præcis én gang trods det første stop. Beskeder og sæsonens status
  // hører til udgivelsen.
  const { rows: effects } = await f.db.query("SELECT kind FROM events ORDER BY id");
  assert.deepEqual(effects.map(({ kind }) => kind), ["bonus", "bonus", "move", "move"]);
});
