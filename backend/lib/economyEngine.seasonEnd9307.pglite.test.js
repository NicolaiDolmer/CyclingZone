import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_KEY ??= "test-service-key";
const { processSeasonEnd, SeasonOverflowPreflightError } = await import("./economyEngine.js");

const NOW = new Date("2026-12-08T12:00:00Z");
const SEASON = "00000000-0000-4000-8000-000000000001";
const MOVEMENT_FLAG = "season_end_skip_division_movement";

// Translate the PostgREST operations used by this fixture into actual SQL.
// Unsupported shapes fail rather than returning synthetic data.
function pgClient(db, calls) {
  function from(table) {
    const where = [];
    const order = [];
    const params = [];
    let columns = "*";
    let operation = "select";
    let payload;
    let limit;
    let offset = 0;
    let cardinality;
    const param = (value) => {
      params.push(value);
      return "$" + params.length;
    };
    const identifier = (name) => {
      assert.match(name, /^[a-z_][a-z_0-9]*$/u);
      return '"' + name + '"';
    };
    const filter = (key, op, value) => {
      where.push("t." + identifier(key) + op + param(value));
      return query;
    };
    function projection() {
      if (columns === "*, team:team_id(*)") {
        assert.equal(table, "season_standings");
        return "t.*, (SELECT to_jsonb(team) FROM teams team WHERE team.id = t.team_id) AS team";
      }
      const embed = columns.match(/, rider_derived_abilities\(([^()]*)\)$/u);
      const fields = (embed ? columns.slice(0, embed.index) : columns)
        .split(",").map((name) => name.trim()).map((name) => name === "*" ? "t.*" : "t." + identifier(name));
      if (embed) {
        assert.equal(table, "riders");
        const abilities = embed[1].split(",").map((name) => "a." + identifier(name.trim())).join(", ");
        fields.push("(SELECT to_jsonb(d) FROM (SELECT " + abilities
          + " FROM rider_derived_abilities a WHERE a.rider_id = t.id) d) AS rider_derived_abilities");
      }
      return fields.join(", ");
    }
    const query = {
      select(value = "*") { columns = value; return this; },
      eq(key, value) { return filter(key, " = ", value); },
      gte(key, value) { return filter(key, " >= ", value); },
      lte(key, value) { return filter(key, " <= ", value); },
      is(key, value) { assert.equal(value, null); where.push("t." + identifier(key) + " IS NULL"); return this; },
      in(key, values) { where.push("t." + identifier(key) + " = ANY(" + param(values) + ")"); return this; },
      or(value) {
        assert.equal(value, "squad.is.null,squad.eq.senior");
        where.push("(t.squad IS NULL OR t.squad = 'senior')");
        return this;
      },
      order(key, { ascending = true } = {}) { order.push("t." + identifier(key) + (ascending ? " ASC" : " DESC")); return this; },
      limit(size) { limit = size; return this; },
      range(first, last) { offset = first; limit = last - first + 1; return this; },
      maybeSingle() { cardinality = "optional"; return this; },
      single() { cardinality = "one"; return this; },
      update(values) { operation = "update"; payload = values; return this; },
      insert(values) { operation = "insert"; payload = values; return this; },
      async then(resolve, reject) {
        calls.push({ operation, table, columns, params: [...params] });
        try {
          const tableSql = identifier(table) + " AS t";
          const filters = where.length ? " WHERE " + where.join(" AND ") : "";
          let sql;
          switch (operation) {
            case "insert": {
              const fields = Object.keys(payload);
              sql = "INSERT INTO " + tableSql + " (" + fields.map(identifier).join(", ")
                + ") VALUES (" + fields.map((key) => param(payload[key])).join(", ") + ")";
              break;
            }
            case "update":
              sql = "UPDATE " + tableSql + " SET "
                + Object.entries(payload).map(([key, value]) => identifier(key) + " = " + param(value)).join(", ")
                + filters + " RETURNING " + projection();
              break;
            case "select":
              sql = "SELECT " + projection() + " FROM " + tableSql + filters
                + (order.length ? " ORDER BY " + order.join(", ") : "")
                + (limit == null ? "" : " LIMIT " + param(limit)) + (offset ? " OFFSET " + param(offset) : "");
              break;
            default:
              assert.fail("Unsupported PostgREST operation " + operation);
          }
          const { rows } = await db.query(sql, params);
          if (cardinality === "one") assert.equal(rows.length, 1, table);
          if (cardinality === "optional") assert.ok(rows.length <= 1, table);
          return resolve({ data: cardinality ? rows[0] ?? null : rows, error: null });
        } catch (error) {
          if (error instanceof assert.AssertionError) return reject(error);
          return resolve({ data: null, error });
        }
      },
    };
    return query;
  }
  return {
    from,
    async rpc(name, { p_team_id, p_delta, p_finance_payload }) {
      assert.equal(name, "increment_balance_with_audit");
      calls.push({ operation: "rpc", table: name });
      try {
        const { rows } = await db.query("SELECT increment_balance_with_audit($1, $2, $3) AS balance",
          [p_team_id, p_delta, p_finance_payload]);
        return { data: rows[0].balance, error: null };
      } catch (error) {
        return { data: null, error };
      }
    },
  };
}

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
  return { db, calls, run: () => processSeasonEnd(SEASON, { supabase: pgClient(db, calls), now: NOW }) };
}

async function verifyCompleted(db) {
  const { rows: members } = await db.query("SELECT name, division, league_division_id FROM teams WHERE NOT is_ai ORDER BY division");
  assert.deepEqual(members, [
    { name: "Promoted", division: 2, league_division_id: 20 },
    { name: "Stays", division: 3, league_division_id: 30 },
    { name: "Relegated", division: 4, league_division_id: 40 },
  ]);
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
  const { db, calls, run } = await fixture(t);
  await db.exec(`
    CREATE FUNCTION fixture_block_move() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture interrupts relegation'; END $$;
    CREATE TRIGGER block_move BEFORE UPDATE OF league_division_id ON teams
      FOR EACH ROW WHEN (OLD.name = 'Relegated') EXECUTE FUNCTION fixture_block_move();
  `);
  await assert.rejects(run, /fixture interrupts relegation/);
  const flagRead = calls.findIndex(({ table, params }) => table === "app_config" && params[0] === MOVEMENT_FLAG);
  const poolRead = calls.findIndex(({ table, columns }) => table === "league_divisions" && columns === "*");
  const bonus = calls.findIndex(({ operation }) => operation === "rpc");
  assert.ok(flagRead >= 0 && flagRead < poolRead && poolRead < bonus, JSON.stringify(calls));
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
    INSERT INTO teams (name, division, league_division_id, user_id)
    SELECT 'Overflow manager ' || n, 3, 31, gen_random_uuid() FROM generate_series(1, 25) n
  `);
  await assert.rejects(run, (error) => {
    assert.ok(error instanceof SeasonOverflowPreflightError);
    assert.match(error.cause.message, /overflow capacity/);
    return true;
  });
  assert.equal(calls.some(({ operation }) => operation !== "select"), false);
  assert.deepEqual((await db.query("SELECT kind FROM events")).rows, []);
  assert.deepEqual((await db.query("SELECT status FROM board_mandates ORDER BY id")).rows,
    [{ status: "active" }, { status: "proposed" }]);
  assert.equal((await db.query("SELECT status FROM seasons WHERE id = $1", [SEASON])).rows[0].status, "active");

  await db.exec("DELETE FROM teams WHERE league_division_id = 31; DELETE FROM league_divisions WHERE id = 31;");
  await run();
  await verifyCompleted(db);
});
