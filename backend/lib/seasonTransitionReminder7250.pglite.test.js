// #7250: hele jobbet mod en ægte Postgres: migrationen, RPC'en, læserne og
// genkørslerne. Kun HTTP-laget er erstattet af en lille adapter med prod's
// rækkeloft på 1.000, så en upagineret læsning taber ryttere her som i drift.
//
// ÉT STYRET UR (AGENTS.md regel 16): hvert now() i migrationen og i prøvens skema
// læser prøvens ur, og runAt stiller det til samme tidspunkt, som jobbet får.
// Migrationen selv er uændret og bruger databasens now() i drift.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { previewSeasonTransitionReminder, runSeasonTransitionReminder } from "./seasonTransitionReminder7250.js";

const onTestClock = (sql) => sql.replace(/\bnow\(\)/gi, "public.test_now()");
const MIGRATION = onTestClock(readFileSync(new URL("../../database/2026-12-17-7250-season-transition-reminders.sql", import.meta.url), "utf8"));
const SEASON = "00000000-0000-0000-0000-000000000006";
const uuid = (n) => `10000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const DAY_7 = new Date("2026-12-19T09:00:00Z");
const DAY_2 = new Date("2026-12-24T09:00:00Z");
const setClock = (db, at) => db.query("SELECT set_config('test.now', $1, false)", [new Date(at).toISOString()]);
/** Ét tick af jobbet, hvor databasens ur viser det samme som jobbets. */
async function runAt({ supabase, now, ...rest }) {
  await setClock(supabase.db, now);
  return runSeasonTransitionReminder({ supabase, now, ...rest });
}
const EMBED = { team: ["teams", "team_id"], races: ["races", "race_id"] };

function client(db, { onRpc } = {}) {
  const from = (table) => {
    const where = []; const args = []; const order = [];
    let window = "LIMIT 1000"; let head = false;
    const param = (value) => `$${args.push(value)}`;
    const filter = (column, sql) => {
      const [embed, inner] = column.split(".");
      if (!inner) return where.push(`t.${column} ${sql}`);
      const [parent, key] = EMBED[embed];
      return where.push(`EXISTS (SELECT 1 FROM ${parent} p WHERE p.id = t.${key} AND p.${inner} ${sql})`);
    };
    const run = async () => {
      const sql = `FROM ${table} t ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`;
      try {
        if (head) return { count: (await db.query(`SELECT count(*)::int AS n ${sql}`, args)).rows[0].n, error: null };
        const { rows } = await db.query(`SELECT to_jsonb(t) AS row ${sql} ${order.length ? `ORDER BY ${order.join(", ")}` : ""} ${window}`, args);
        return { data: rows.map((r) => r.row), error: null };
      } catch (error) { return { data: null, error }; }
    };
    const q = {
      select(_columns, opts) { head = opts?.head === true; return q; },
      eq(column, value) { filter(column, `= ${param(value)}`); return q; },
      not(column) { filter(column, "IS NOT NULL"); return q; },
      order(column, opts) { order.push(`t.${column} ${opts?.ascending === false ? "DESC" : "ASC"}`); return q; },
      limit(n) { window = `LIMIT ${n}`; return q; },
      range(a, b) { window = `LIMIT ${Math.min(1000, b - a + 1)} OFFSET ${a}`; return q; },
      maybeSingle: async () => { const r = await run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      then: (resolve, reject) => run().then(resolve, reject),
    };
    return q;
  };
  const rpc = async (name, p) => {
    const call = async () => {
      try {
        const { rows } = await db.query(
          `SELECT public.${name}(${Object.keys(p).map((key, i) => `${key} => $${i + 1}`).join(", ")}) AS outcome`,
          Object.entries(p).map(([key, value]) => key === "p_metadata" ? JSON.stringify(value) : value),
        );
        return { data: rows[0].outcome, error: null };
      } catch (error) { return { data: null, error }; }
    };
    return onRpc ? onRpc(call, name) : call();
  };
  return { db, from, rpc };
}

async function setup(t, { flag = "on", plannedAt = "2026-12-26T14:30:00.000Z", teams = 3 } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await setClock(db, DAY_7);
  await db.exec(onTestClock(`
    CREATE FUNCTION public.test_now() RETURNS timestamptz LANGUAGE sql STABLE
      AS $$ SELECT current_setting('test.now')::timestamptz $$;
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE seasons (id uuid PRIMARY KEY, number int, status text);
    CREATE TABLE teams (id uuid PRIMARY KEY, user_id uuid, is_ai boolean DEFAULT false, is_bank boolean DEFAULT false,
      is_frozen boolean DEFAULT false, is_test_account boolean NOT NULL DEFAULT false, parked_at timestamptz);
    CREATE TABLE riders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), firstname text DEFAULT 'Rider', lastname text, team_id uuid,
      pending_team_id uuid, squad text DEFAULT 'senior', is_academy boolean DEFAULT false, is_retired boolean DEFAULT false,
      market_value bigint DEFAULT 1000, birthdate date DEFAULT '2000-01-01', contract_end_season int DEFAULT 6,
      retirement_notice_season int, retirement_notice_after_season int, retirement_notice_given_at timestamptz);
    CREATE TABLE pending_rider_releases (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rider_id uuid, status text);
    CREATE TABLE races (id uuid PRIMARY KEY, season_id uuid);
    CREATE TABLE race_stage_schedule (race_id uuid, scheduled_at timestamptz);
    CREATE TABLE app_config (key text PRIMARY KEY, value jsonb NOT NULL, description text);
    CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, type text NOT NULL,
      title text NOT NULL, message text NOT NULL, metadata jsonb, created_at timestamptz NOT NULL DEFAULT now());
  `));
  await db.query("INSERT INTO seasons VALUES ($1, 6, 'active')", [SEASON]);
  await db.query("INSERT INTO races VALUES ($1, $2)", [uuid(900), SEASON]);
  await db.query("INSERT INTO race_stage_schedule VALUES ($1, '2026-12-26T14:00:00Z')", [uuid(900)]);
  if (plannedAt !== null) await db.query("INSERT INTO app_config VALUES ('season_transition_planned_at', $1)", [JSON.stringify(plannedAt)]);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // idempotent
  if (flag !== "off") await db.query("UPDATE app_config SET value = $1 WHERE key = 'season_transition_reminder_enabled'", [JSON.stringify(flag)]);
  for (let i = 1; i <= teams; i += 1) {
    await db.query("INSERT INTO teams (id, user_id) VALUES ($1, $2)", [uuid(i), uuid(500 + i)]);
    await db.query("INSERT INTO riders (team_id, lastname) VALUES ($1, $2)", [uuid(i), `T${i}`]);
  }
  const perUser = async () => (await db.query("SELECT user_id, count(*)::int AS n FROM notifications GROUP BY 1 ORDER BY 1")).rows.map((r) => r.n);
  const count = async (table) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
  return { db, perUser, count };
}

test("slukket kontakt: intet sendes, og databasen nægter også et direkte kald", async (t) => {
  for (const flag of ["off", "beta"]) {
    const { db, count } = await setup(t, { flag });
    const r = await runAt({ supabase: client(db), now: DAY_7 });
    assert.deepEqual([r.ran, r.reason, r.warning], [false, "switched_off", null]);
    // 6 dage før må det ikke ske i stilhed.
    const later = await runAt({ supabase: client(db), now: new Date("2026-12-20T09:00:00Z") });
    assert.equal(later.warning, "switched_off_close_to_change");
    const forced = await runAt({ supabase: client(db), now: DAY_7, isEnabled: async () => true });
    assert.equal(forced.reason, "switched_off_midway");
    assert.equal(await count("notifications"), 0);
    assert.equal(await count("season_transition_reminders"), 0);
  }
});

test("dobbeltkørsel og begge trin: én besked pr. hold pr. trin, også når spilleren har slettet den", async (t) => {
  const { db, perUser, count } = await setup(t);
  const supabase = client(db);
  const first = await runAt({ supabase, now: DAY_7 });
  assert.deepEqual([first.step, first.delivered, first.duplicate, first.warning], ["7d", 3, 0, null]);
  const again = await runAt({ supabase, now: new Date("2026-12-21T12:00:00Z") });
  assert.deepEqual([again.delivered, again.duplicate], [0, 3]);
  await db.query("DELETE FROM notifications WHERE user_id = $1", [uuid(501)]);
  await runAt({ supabase, now: DAY_7 });
  assert.equal(await count("notifications"), 2);
  const second = await runAt({ supabase, now: DAY_2 });
  assert.deepEqual([second.step, second.delivered], ["48h", 3]);
  assert.deepEqual(await perUser(), [1, 2, 2]);
});

test("aldrig oven i en anden samlet kontraktbesked samme dag; en enkeltadvarsel tæller ikke", async (t) => {
  const { db, count } = await setup(t);
  const add = (n, type, params, at) => db.query(
    "INSERT INTO notifications (user_id, type, title, message, metadata, created_at) VALUES ($1,$2,'t','m',$3,$4)",
    [uuid(500 + n), type, JSON.stringify({ messageParams: params }), at],
  );
  // Samme dag begynder ved dansk midnat, kl. 23 UTC dagen før.
  await add(1, "contract_expired_release", { season: 5, contractRiders: [] }, "2026-12-18T23:00:00Z");
  await add(2, "contract_expiring", { season: 6, rider: "A" }, "2026-12-19T08:00:00Z");
  await add(3, "contract_expiring", { season: 6, contractRiders: [] }, "2026-12-18T22:59:59Z");
  const supabase = client(db);
  const first = await runAt({ supabase, now: DAY_7 });
  assert.deepEqual([first.delivered, first.postponed, first.warning], [2, 1, null]);
  assert.equal(await count("season_transition_reminders"), 2, "udskudt = ingen kvittering");
  const next = await runAt({ supabase, now: new Date("2026-12-20T09:00:00Z") });
  assert.deepEqual([next.delivered, next.duplicate, next.postponed], [1, 2, 0]);
});

const warn = (db, n, riderId, at) => db.query(
  "INSERT INTO notifications (user_id, type, title, message, metadata, created_at) VALUES ($1,'contract_expiring','single','m',$2,$3)",
  [uuid(500 + n), JSON.stringify({ riderId, messageParams: { rider: "X", season: 6 } }), at],
);
const buy = async (db, n, lastname) => (await db.query(
  "INSERT INTO riders (team_id, lastname) VALUES ($1, $2) RETURNING id", [uuid(n), lastname],
)).rows[0].id;
const titles = async (db, n) => (await db.query("SELECT title FROM notifications WHERE user_id = $1 ORDER BY created_at", [uuid(500 + n)])).rows.map((r) => r.title);

test("køb 20/12 og 22/12: indhentningen finder aldrig nye hold, og sidste trin giver én besked", async (t) => {
  const { db } = await setup(t, { teams: 2 });
  const supabase = client(db);
  await db.query("UPDATE riders SET contract_end_season = 7 WHERE team_id = $1", [uuid(2)]);
  assert.equal((await runAt({ supabase, now: DAY_7 })).delivered, 1);

  await warn(db, 2, await buy(db, 2, "Købt 20/12"), "2026-12-20T13:59:00Z");
  const twentieth = await runAt({ supabase, now: new Date("2026-12-20T14:00:00Z") });
  assert.deepEqual([twentieth.delivered, twentieth.duplicate, twentieth.not_first_run], [0, 1, 1]);
  await warn(db, 2, await buy(db, 2, "Købt 22/12"), "2026-12-22T13:59:00Z");
  const twentySecond = await runAt({ supabase, now: new Date("2026-12-22T14:00:00Z") });
  assert.deepEqual([twentySecond.delivered, twentySecond.not_first_run], [0, 1]);
  assert.deepEqual(await titles(db, 2), ["single", "single"]);

  const last = await runAt({ supabase, now: DAY_2 });
  assert.deepEqual([last.step, last.delivered], ["48h", 2]);
  for (const iso of ["2026-12-24T18:00:00Z", "2026-12-25T09:00:00Z"]) await runAt({ supabase, now: new Date(iso) });
  assert.deepEqual(await titles(db, 2), ["single", "single", "Last reminder: you lose riders at the season change"]);
});

test("er alle berørte ryttere allerede varslet det seneste døgn, venter påmindelsen", async (t) => {
  const { db } = await setup(t, { teams: 2 });
  const supabase = client(db);
  const { rows } = await db.query("SELECT id, team_id FROM riders ORDER BY team_id");
  await buy(db, 2, "Uden varsel");
  await warn(db, 1, rows[0].id, "2026-12-18T10:00:00Z");
  await warn(db, 2, rows[1].id, "2026-12-18T10:00:00Z");
  const first = await runAt({ supabase, now: DAY_7 });
  assert.deepEqual([first.delivered, first.postponed], [1, 1], "hold 2 har en rytter uden varsel");
  assert.deepEqual(await titles(db, 1), ["single"]);
  const stillWaiting = await runAt({ supabase, now: new Date("2026-12-19T09:59:00Z") });
  assert.deepEqual([stillWaiting.duplicate, stillWaiting.postponed], [1, 1]);
  const later = await runAt({ supabase, now: new Date("2026-12-19T11:00:00Z") });
  assert.deepEqual([later.delivered, later.duplicate], [1, 1], "udskudt, ikke tabt");
});

test("tredje besked på to døgn undgås kun, når alle berørte ryttere er varslet", async (t) => {
  const { db } = await setup(t, { teams: 1 });
  const supabase = client(db);
  const { rows } = await db.query("SELECT id FROM riders");
  await warn(db, 1, rows[0].id, "2026-12-17T17:00:00Z");
  await warn(db, 1, await buy(db, 1, "B"), "2026-12-18T08:00:00Z");
  assert.equal((await runAt({ supabase, now: DAY_7 })).postponed, 1);
  assert.equal((await runAt({ supabase, now: new Date("2026-12-19T18:00:00Z") })).delivered, 1, "den ældste advarsel er over to døgn");
});

test("advarsler om andre ryttere udskyder aldrig: et aktivt hold med gamle udløb får begge trin", async (t) => {
  const { db } = await setup(t, { teams: 1 });
  const supabase = client(db);
  for (let i = 0; i < 11; i += 1) await buy(db, 1, `Gammel ${i}`);
  await warn(db, 1, await buy(db, 1, "Køb 1"), "2026-12-18T13:00:00Z");
  await warn(db, 1, await buy(db, 1, "Køb 2"), "2026-12-18T23:00:00Z");
  const sent = {};
  for (const day of [19, 20, 21, 22, 23, 24, 25]) {
    for (let hour = 9; hour <= 18; hour += 1) {
      const r = await runAt({ supabase, now: new Date(`2026-12-${day}T${String(hour).padStart(2, "0")}:00:00Z`) });
      assert.equal(r.warning, null, `${day}/12`);
      if (r.delivered) sent[day] = (sent[day] ?? 0) + r.delivered;
    }
    await warn(db, 1, await buy(db, 1, `Køb ${day}/12`), `2026-12-${day}T23:00:00Z`);
  }
  assert.deepEqual(sent, { 19: 1, 24: 1 });
});

test("sidste trin 24/12: to advarsler 23/12 om andre ryttere, eller en samlet besked samme dag, tager den ikke", async (t) => {
  const { db } = await setup(t, { teams: 2 });
  const supabase = client(db);
  await runAt({ supabase, now: DAY_7 });
  for (const name of ["A", "B"]) await warn(db, 1, await buy(db, 1, name), "2026-12-23T13:00:00Z");
  await db.query("INSERT INTO notifications (user_id, type, title, message, metadata, created_at) VALUES ($1,'contract_expiring','t','m',$2,$3)",
    [uuid(502), JSON.stringify({ messageParams: { season: 6, contractRiders: [] } }), "2026-12-24T08:00:00Z"]);
  const r = await runAt({ supabase, now: DAY_2 });
  assert.deepEqual([r.delivered, r.postponed], [2, 0]);
});

test("et slukket trin låser ikke holdlisten", async (t) => {
  const { db, count } = await setup(t, { teams: 1, flag: "off" });
  const supabase = client(db);
  // Jobbet tror, kontakten er tændt (gemt svar), men den er slukket i databasen.
  const stale = await runAt({ supabase, now: DAY_7, isEnabled: async () => true });
  assert.equal(stale.reason, "switched_off_midway");
  assert.equal(await count("season_transition_reminder_steps"), 0);
  await db.query("INSERT INTO teams (id, user_id) VALUES ($1, $2)", [uuid(2), uuid(502)]);
  await buy(db, 2, "Ny");
  await db.exec(`UPDATE app_config SET value = '"on"' WHERE key = 'season_transition_reminder_enabled'`);
  assert.equal((await runAt({ supabase, now: DAY_7, isEnabled: async () => true })).delivered, 2);
});

test("to instanser på samme tid giver én besked pr. hold", async (t) => {
  const { db, perUser } = await setup(t, { teams: 8 });
  const runs = await Promise.all([1, 2].map(() => runAt({ supabase: client(db), now: DAY_7 })));
  assert.equal(runs[0].delivered + runs[1].delivered, 8);
  assert.equal(runs[0].duplicate + runs[1].duplicate, 8);
  assert.deepEqual(await perUser(), Array(8).fill(1));
});

test("genstart midt i udsendelsen: resten får beskeden, ingen får to", async (t) => {
  const { db, perUser, count } = await setup(t, { teams: 5 });
  let calls = 0;
  // Kald 1-2 lykkes. Kald 3 gemmes, men svaret når aldrig frem. Derefter er processen væk.
  const dying = client(db, { onRpc: async (call, name) => {
    if (name === "open_season_transition_reminder_step") return call();
    calls += 1;
    if (calls <= 2) return call();
    if (calls === 3) await call();
    return { data: null, error: new Error("connection lost") };
  } });
  const broken = await runAt({ supabase: dying, now: DAY_7 });
  assert.deepEqual([broken.delivered, broken.errors.length, broken.warning], [2, 3, "delivery_failed"]);
  assert.equal(await count("notifications"), 3);
  const restarted = await runAt({ supabase: client(db), now: DAY_7 });
  assert.deepEqual([restarted.delivered, restarted.duplicate, restarted.warning], [2, 3, null]);
  assert.deepEqual(await perUser(), [1, 1, 1, 1, 1]);
});

test("fejler beskeden, rulles kvitteringen tilbage, så holdet får den næste gang", async (t) => {
  const { db, perUser, count } = await setup(t);
  await db.exec(`ALTER TABLE notifications ADD CONSTRAINT injected CHECK (user_id <> '${uuid(502)}')`);
  const r = await runAt({ supabase: client(db), now: DAY_7 });
  assert.deepEqual([r.delivered, r.errors.length], [2, 1]);
  assert.equal(await count("season_transition_reminders"), 2);
  await db.exec("ALTER TABLE notifications DROP CONSTRAINT injected");
  await runAt({ supabase: client(db), now: DAY_7 });
  assert.deepEqual(await perUser(), [1, 1, 1]);
});

test("over 1.000 ryttere: alle læses, og kun berørte, aktive menneskehold får besked", async (t) => {
  const { db, count } = await setup(t, { teams: 0 });
  const add = (n, extra = {}) => db.query(
    "INSERT INTO teams (id, user_id, is_ai, is_test_account, parked_at) VALUES ($1,$2,$3,$4,$5)",
    [uuid(n), extra.noUser ? null : uuid(500 + n), extra.ai ?? false, extra.test ?? false, extra.parked ?? null],
  );
  for (let n = 1; n <= 40; n += 1) await add(n);
  await add(41); // ikke berørt
  await add(42, { ai: true }); await add(43, { test: true }); await add(44, { parked: "2026-12-01" }); await add(45, { noUser: true });
  await add(46); // kun en solgt rytter og en der allerede er frigivet
  await db.exec(`
    INSERT INTO riders (team_id, lastname, squad)
      SELECT ('10000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'R' || i, (ARRAY['senior','u23','junior'])[1 + i % 3]
      FROM generate_series(1, 40) n, generate_series(1, 31) i;
    INSERT INTO riders (team_id, contract_end_season) VALUES ('${uuid(41)}', 7);
    INSERT INTO riders (team_id) VALUES ('${uuid(42)}'), ('${uuid(43)}'), ('${uuid(44)}'), ('${uuid(45)}');
    INSERT INTO riders (team_id, pending_team_id) VALUES ('${uuid(46)}', '${uuid(1)}');
    INSERT INTO riders (id, team_id) VALUES ('${uuid(999)}', '${uuid(46)}');
    INSERT INTO pending_rider_releases (rider_id, status) VALUES ('${uuid(999)}', 'pending');
  `);
  const r = await runAt({ supabase: client(db), now: DAY_7 });
  assert.deepEqual([r.recipients, r.delivered, r.parkedTeams], [40, 40, 1]);
  const { rows } = await db.query("SELECT DISTINCT (metadata->'messageParams'->>'expiringCount')::int AS n FROM notifications");
  assert.deepEqual(rows, [{ n: 31 }], "hvert hold får hele sit antal, på tværs af trupper");
  assert.equal(await count("notifications"), 40);
});

test("manglende, gammel eller usandsynlig dato: intet sendes, og driften advares", async (t) => {
  for (const [plannedAt, reason] of [
    [null, "date_missing"], ["2026-11-28T14:30:00.000Z", "date_passed"], ["i julen", "date_invalid"],
    ["2026-12-25T14:30:00Z", "date_before_last_stage"],
  ]) {
    const { db, count } = await setup(t, { plannedAt });
    const r = await runAt({ supabase: client(db), now: DAY_7 });
    assert.deepEqual([r.ran, r.reason, r.warning], [false, reason, reason]);
    assert.equal(await count("notifications"), 0);
  }
});

test("slukket kontakt og ubrugelig dato: driften advares fra 6 dage før sidste etape, også uden sæson 7", async (t) => {
  // setup har kun sæson 6: den eksisterende datovagt tier uden en kommende sæson.
  for (const [plannedAt, reason] of [["2026-11-28T14:30:00.000Z", "date_passed"], [null, "date_missing"], ["i julen", "date_invalid"]]) {
    const { db, count } = await setup(t, { flag: "off", plannedAt });
    const at = async (iso) => runAt({ supabase: client(db), now: new Date(iso) });
    assert.equal((await at("2026-12-19T09:00:00Z")).warning, null, "7 dage før");
    for (const iso of ["2026-12-20T09:00:00Z", "2026-12-22T09:00:00Z", "2026-12-27T09:00:00Z"]) {
      const r = await at(iso);
      assert.deepEqual([r.ran, r.reason, r.warning], [false, reason, reason], iso);
    }
    assert.equal(await count("notifications"), 0);
  }
});

test("er 7-dages-trinnet aldrig sendt, advares driften, og en læsefejl sender intet", async (t) => {
  const { db, count } = await setup(t);
  const gap = new Date("2026-12-23T12:00:00Z");
  assert.equal((await runAt({ supabase: client(db), now: gap })).warning, "seven_day_step_not_sent");
  await runAt({ supabase: client(db), now: DAY_7 });
  assert.equal((await runAt({ supabase: client(db), now: gap })).warning, null);
  await db.exec("DELETE FROM notifications; ALTER TABLE race_stage_schedule RENAME TO gone");
  await assert.rejects(runAt({ supabase: client(db), now: DAY_2 }), /race_stage_schedule/);
  assert.equal(await count("notifications"), 0);
});

test("udebliver sidste trin 24/12, advares driften samme aften, også når 7-dages-trinnet er sendt", async (t) => {
  const { db } = await setup(t);
  const at = (iso) => runAt({ supabase: client(db), now: new Date(iso) });
  await at("2026-12-19T09:00:00Z");
  assert.equal((await at("2026-12-23T19:00:00Z")).warning, null);
  for (const iso of ["2026-12-24T19:00:00Z", "2026-12-25T09:00:00Z", "2026-12-26T09:00:00Z"]) {
    const r = await at(iso);
    assert.deepEqual([r.ran, r.seasonNumber, r.warning], [false, 6, "last_step_not_sent"], iso);
  }
  await at("2026-12-24T18:00:00Z");
  for (const iso of ["2026-12-24T19:00:00Z", "2026-12-25T09:00:00Z"]) assert.equal((await at(iso)).warning, null, iso);
});

test("uden berørte hold er et tomt trin ikke udeblevet", async (t) => {
  const { db } = await setup(t, { teams: 0 });
  const at = (iso) => runAt({ supabase: client(db), now: new Date(iso) });
  for (const iso of ["2026-12-19T09:00:00Z", "2026-12-23T09:00:00Z", "2026-12-24T09:00:00Z", "2026-12-25T09:00:00Z"]) {
    assert.equal((await at(iso)).warning, null, iso);
  }
});

test("den første time efter skiftet larmer ikke, men derefter gør den", async (t) => {
  for (const flag of ["on", "off"]) {
    const { db } = await setup(t, { flag }); // planlagt 14:30Z
    const at = async (iso) => (await runAt({ supabase: client(db), now: new Date(iso) })).warning;
    assert.equal(await at("2026-12-26T14:30:00Z"), null);
    assert.equal(await at("2026-12-26T15:29:00Z"), null);
    assert.equal(await at("2026-12-26T15:31:00Z"), "date_passed", "sæson 6 er stadig aktiv");
    // Midt i skiftet er ingen sæson aktiv.
    await db.exec("UPDATE seasons SET status = 'completed'");
    assert.equal(await at("2026-12-26T15:00:00Z"), null);
    assert.equal(await at("2026-12-26T15:31:00Z"), flag === "on" ? "no_single_active_season" : null);
  }
});

test("prøvekørslen viser tal og tekst, også med slukket kontakt, og skriver intet", async (t) => {
  const { db, count } = await setup(t, { flag: "off", plannedAt: "2026-11-28T14:30:00.000Z" });
  const supabase = client(db, { onRpc: () => { throw new Error("preview must never deliver"); } });
  const stale = await previewSeasonTransitionReminder({ supabase, now: DAY_7 });
  assert.deepEqual([stale.date.reason, stale.recipients, stale.messages.length], ["date_passed", 3, 0]);
  const shown = await previewSeasonTransitionReminder({ supabase, now: DAY_7, plannedAtOverride: "2026-12-26T14:30:00Z" });
  assert.deepEqual([shown.enabled, shown.recipients, shown.expiringRiders, shown.messages.length], [false, 3, 3, 3]);
  assert.match(shown.messages[0].da.message, /lørdag 26\. december/);
  assert.equal(await count("notifications"), 0);
});

test("spillere kan hverken kalde leveringen eller læse kvitteringerne", async (t) => {
  const { db } = await setup(t);
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`SET ROLE ${role}`);
    await assert.rejects(db.query("SELECT public.deliver_season_transition_reminder($1,$2,'7d','{}','t','m','{}')", [SEASON, uuid(1)]), { code: "42501" });
    await assert.rejects(db.query("SELECT public.open_season_transition_reminder_step($1,'7d','{}')", [SEASON]), { code: "42501" });
    await assert.rejects(db.query("SELECT * FROM season_transition_reminder_steps"), { code: "42501" });
    await assert.rejects(db.query("SELECT * FROM season_transition_reminders"), { code: "42501" });
    await db.exec("RESET ROLE");
  }
  await db.exec("SET ROLE service_role");
  const deliver = async () => (await db.query("SELECT public.deliver_season_transition_reminder($1,$2,'7d','{}','t','m','{}') AS o", [SEASON, uuid(1)])).rows[0].o;
  assert.equal(await deliver(), "not_first_run", "trinnet er ikke åbnet");
  await db.query("SELECT public.open_season_transition_reminder_step($1,'7d',$2)", [SEASON, [uuid(1)]]);
  assert.equal(await deliver(), "delivered");
  await db.exec("RESET ROLE");
  await assert.rejects(db.query("SELECT public.open_season_transition_reminder_step($1,'1h','{}')", [SEASON]), { code: "23514" });
  // Beta-nulstillingen sletter sæsoner: kvitteringen må ikke spærre.
  await db.query("DELETE FROM seasons WHERE id = $1", [SEASON]);
});
