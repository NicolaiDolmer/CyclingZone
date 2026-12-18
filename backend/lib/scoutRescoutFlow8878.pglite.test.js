// #8878 · Hele forløbet mod rigtig Postgres (pglite): start, betaling, modning og nyt kig.
// Den rigtige service, den rigtige modning, de rigtige SQL-funktioner og migrationen.
// Beviser "ét kig og én betaling", også i vinduet hvor modningen har meldt opgaven
// færdig, men endnu ikke skrevet kigget.
// Grænse: pglite har én forbindelse, så SQL-kaldene flettes mellem hinanden, men to
// transaktioner er aldrig åbne samtidig. Selve låsen og indekset er Postgres' egne.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { prepareBetaDatabase2176, MARKET_ATOMIC_2176, PATCHED_AFTER_BETA_2176 } from "./__fixtures__/marketBeta2176Db.js";
import { transport } from "./__fixtures__/trainingEngineTransport.js";
import { startTargetAssignment } from "./scoutAssignmentService.js";
import { lazyCompleteDueTargetAssignments } from "./scoutTargetMaturation.js";
import { SCOUT_JOB_CONFIG } from "./scoutEngine.js";
import { REGISTRY_ABILITY_KEYS } from "./abilityRegistry.js";

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const TEAM = id(1); // ejeren er beta-tester
const PLAIN_TEAM = id(2); // ejeren er ikke
const RIDER = id(101); // står på et tredje hold
const SEASON = id(9002);
const START_BALANCE = 1_000_000;
const PRICE = SCOUT_JOB_CONFIG.target.costPerLevel;
const LAST_SEASON = "2026-05-10T12:00:00Z";
const NOW = new Date("2026-07-10T12:00:00Z");
const LATER = new Date(NOW.getTime() + (SCOUT_JOB_CONFIG.target.etaMinutes + 1) * 60_000);
const quiet = async () => {};

const source = async (name) => (await readFile(new URL(`../../database/${name}`, import.meta.url), "utf8"))
  .replaceAll("INDEX CONCURRENTLY", "INDEX"); // pglite kører filen som én transaktion

async function setup(t, { display = "on", market = "off", balance = START_BALANCE } = {}) {
  const db = new PGlite();
  t.after(() => db.close());
  await prepareBetaDatabase2176(db);
  for (const name of PATCHED_AFTER_BETA_2176) await db.exec(await source(name));
  await db.exec(await source(MARKET_ATOMIC_2176));
  await db.exec(`
    ALTER TABLE teams ADD COLUMN IF NOT EXISTS is_ai boolean DEFAULT false;
    ALTER TABLE riders ADD COLUMN IF NOT EXISTS birthdate date, ADD COLUMN IF NOT EXISTS primary_type text,
      ADD COLUMN IF NOT EXISTS secondary_type text, ADD COLUMN IF NOT EXISTS best_role_rating int;
    ALTER TABLE seasons ADD COLUMN number int, ADD COLUMN start_date date, ADD COLUMN end_date date;
    ALTER TABLE team_staff ADD COLUMN team_id uuid, ADD COLUMN name text, ADD COLUMN role text, ADD COLUMN tier int,
      ADD COLUMN salary int, ADD COLUMN status text, ADD COLUMN created_at timestamptz;
    CREATE TABLE scout_actions (id bigserial PRIMARY KEY, team_id uuid NOT NULL, rider_id uuid NOT NULL,
      season_id uuid, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE rider_ownership_events (id bigserial PRIMARY KEY, rider_id uuid, from_team_id uuid, to_team_id uuid, occurred_at timestamptz);
    CREATE TABLE rider_potential_estimates (rider_id uuid, team_id uuid, value smallint, certainty text,
      previous_value smallint, previous_certainty text, changed_at timestamptz);
    CREATE TABLE rider_derived_abilities (rider_id uuid, ${REGISTRY_ABILITY_KEYS.map((key) => `"${key}" int`).join(", ")});
    INSERT INTO seasons(id, number, start_date, end_date) VALUES
      ('${id(9001)}', 1, '2026-04-01', '2026-05-31'), ('${SEASON}', 2, '2026-06-01', NULL);
  `);
  await db.exec(await source("2026-12-04-3854-scout-capacity-per-staff.sql"));
  await db.exec(await source("2026-12-16-8878-one-active-look-per-rider.sql"));
  await db.exec(await source("2026-12-18-8878-one-look-per-assignment.sql"));
  await db.query("INSERT INTO app_config(key, value) VALUES ('potential_estimate_display', $1::jsonb)", [JSON.stringify(display)]);
  await db.query("UPDATE app_config SET value = $1::jsonb WHERE key IN ('market_commitment_6181', 'auto_accept_enabled')", [JSON.stringify(market)]);
  await db.query("UPDATE teams SET balance = $1 WHERE id = $2", [balance, TEAM]);
  for (const team of [TEAM, PLAIN_TEAM]) {
    await db.query("INSERT INTO rider_potential_estimates(rider_id, team_id, value, certainty) VALUES ($1, $2, 70, 'sure')", [RIDER, team]);
    for (let i = 0; i < 3; i++) {
      await db.query("INSERT INTO scout_actions(team_id, rider_id, created_at) VALUES ($1, $2, $3)", [team, RIDER, LAST_SEASON]);
    }
  }
  return db;
}

// Samme bro som motor-testene, plus de tre former spejder-koden bruger. `beforeLook`
// kører lige før et kig skrives: dér, hvor modningen kan blive overhalet. Databasens
// created_at sættes til testens ur, så prøven aldrig afhænger af dags dato.
function clientFor(db, clock, { beforeLook } = {}) {
  const base = transport(db);
  return {
    async rpc(name, args) {
      const result = await base.rpc(name, args);
      const started = result.data?.status === "created" ? result.data.assignment : null;
      if (started) {
        await db.query("UPDATE scout_assignments SET created_at = $1 WHERE id = $2", [clock.toISOString(), started.id]);
        started.created_at = clock.toISOString();
      }
      return result;
    },
    from(table) {
      // Holdet har ingen bud i prøven; PostgREST-embedden i den forespørgsel kan broen ikke.
      if (table === "auction_proxy_bids") return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
      const query = base.from(table);
      query.single = query.maybeSingle;
      query.or = () => { assert.equal(table, "rider_ownership_events"); return query; }; // tabellen er tom her
      query.insert = async (row) => {
        assert.equal(table, "scout_actions");
        await beforeLook?.();
        try {
          // Kun de kolonner, koden sender: uden nøglen (før migrationen) nævnes den ikke.
          const keyed = "assignment_id" in row;
          await db.query(`INSERT INTO scout_actions(team_id, rider_id, season_id, created_at${keyed ? ", assignment_id, look_no" : ""}) VALUES ($1, $2, $3, $4${keyed ? ", $5, $6" : ""})`,
            [row.team_id, row.rider_id, row.season_id, clock.toISOString(), ...(keyed ? [row.assignment_id, row.look_no] : [])]);
        } catch (err) {
          return { error: { code: err.code, message: err.message } };
        }
        return { error: null };
      };
      return query;
    },
  };
}

const start = (db, clock, teamId = TEAM) => startTargetAssignment({ teamId, riderId: RIDER, seasonId: SEASON }, clientFor(db, clock), clock);
const mature = (db, clock, hooks) => lazyCompleteDueTargetAssignments({ supabase: clientFor(db, clock, hooks), teamId: TEAM, now: clock, notify: quiet });

async function books(db) {
  const { rows: [row] } = await db.query(`SELECT
    (SELECT balance FROM teams WHERE id = $1)::int AS balance,
    (SELECT count(*) FROM finance_transactions WHERE team_id = $1 AND type = 'scout_travel')::int AS payments,
    (SELECT count(*) FROM scout_assignments WHERE team_id = $1)::int AS jobs,
    (SELECT count(*) FROM scout_actions WHERE team_id = $1)::int AS looks`, [TEAM]);
  return row;
}

for (const market of ["off", "on"]) {
  test(`#8878: samtidige kald, modning og nyt kig giver ét kig og én betaling (betalingssti ${market})`, async (t) => {
    const db = await setup(t, { market });
    const results = await Promise.all([1, 2, 3].map(() => start(db, NOW)));
    assert.ok(results.every((r) => r.ok), JSON.stringify(results));
    assert.equal(new Set(results.map((r) => r.assignment.id)).size, 1);
    assert.equal(results.filter((r) => !r.alreadyActive).length, 1);
    assert.deepEqual(await books(db), { balance: START_BALANCE - PRICE, payments: 1, jobs: 1, looks: 3 });

    assert.equal((await mature(db, LATER)).completed, 1);
    assert.equal((await mature(db, LATER)).completed, 0, "genoptagelse skriver ikke kigget igen");
    assert.deepEqual(await books(db), { balance: START_BALANCE - PRICE, payments: 1, jobs: 1, looks: 4 });
    assert.deepEqual(await start(db, LATER), { ok: false, error: "max_level" }, "kigget har nulstillet faldet");
  });
}

test("#8878: et klik, mens modningen er ved at skrive kigget, betaler ikke igen", async (t) => {
  const db = await setup(t);
  const first = await start(db, NOW);
  let during;
  await mature(db, LATER, { beforeLook: async () => { during = await start(db, LATER); } });
  assert.equal(during.alreadyActive, true);
  assert.equal(during.assignment.id, first.assignment.id);
  assert.deepEqual(await books(db), { balance: START_BALANCE - PRICE, payments: 1, jobs: 1, looks: 4 });
});

test("#8878: fejler skrivningen af kigget, er opgaven stadig i gang, og spilleren betaler ikke igen", async (t) => {
  const db = await setup(t);
  const first = await start(db, NOW);
  await assert.rejects(mature(db, LATER, { beforeLook: async () => { throw new Error("afbrudt"); } }), /afbrudt/);
  const { rows: [job] } = await db.query("SELECT status, completed_at FROM scout_assignments WHERE id = $1", [first.assignment.id]);
  assert.deepEqual({ status: job.status, completed_at: job.completed_at }, { status: "active", completed_at: null }, "claim'en er givet tilbage");
  const muchLater = new Date(LATER.getTime() + 60 * 60_000);
  for (const clock of [LATER, muchLater]) {
    const again = await start(db, clock);
    assert.equal(again.alreadyActive, true, "samme kig, ikke et nyt");
    assert.equal(again.assignment.id, first.assignment.id);
  }
  assert.deepEqual(await books(db), { balance: START_BALANCE - PRICE, payments: 1, jobs: 1, looks: 3 });
  assert.equal((await mature(db, muchLater)).completed, 1, "næste modning skriver kigget");
  assert.deepEqual(await books(db), { balance: START_BALANCE - PRICE, payments: 1, jobs: 1, looks: 4 });
  assert.deepEqual(await start(db, muchLater), { ok: false, error: "max_level" }, "kigget har nulstillet faldet");
});

test("#8878: det første kald tog de sidste penge → det næste får samme kig, ikke et afslag", async (t) => {
  const db = await setup(t, { balance: PRICE });
  const results = await Promise.all([start(db, NOW), start(db, NOW)]);
  assert.ok(results.every((r) => r.ok), JSON.stringify(results));
  assert.deepEqual(await books(db), { balance: 0, payments: 1, jobs: 1, looks: 3 });
});

test("#8878: på stadie beta følger serveren holdets ejer, som skærmen gør", async (t) => {
  const db = await setup(t, { display: "beta" });
  assert.equal((await start(db, NOW)).ok, true);
  assert.deepEqual(await start(db, NOW, PLAIN_TEAM), { ok: false, error: "max_level" });
});

test("#8878 (genkontrol 18/12): fejler både kigget og tilbagesætningen, betaler spilleren aldrig igen", async (t) => {
  const db = await setup(t);
  const first = await start(db, NOW);
  await assert.rejects(mature(db, LATER, { beforeLook: async () => { throw new Error("afbrudt"); } }), /afbrudt/);
  // Tilbagesætningen fejlede også: opgaven står som færdig uden kig.
  await db.query("UPDATE scout_assignments SET status = 'completed', completed_at = $1 WHERE id = $2", [LATER.toISOString(), first.assignment.id]);
  assert.equal((await start(db, new Date(LATER.getTime() + 60_000))).alreadyActive, true, "inden for vinduet: i gang");
  const muchLater = new Date(LATER.getTime() + 60 * 60_000);
  assert.deepEqual(await start(db, muchLater), { ok: false, error: "max_level" }, "efter vinduet skrives det betalte kig, og faldet er nulstillet");
  assert.deepEqual(await books(db), { balance: START_BALANCE - PRICE, payments: 1, jobs: 1, looks: 4 });
});

test("#8878 (genkontrol 18/12): kontakten slukket, et dubletkald, mens kigget skrives, betaler ikke for samme niveau", async (t) => {
  const db = await setup(t, { display: "off" });
  // To kig i stedet for tre, så et normalt kig kan starte med kontakten slukket.
  await db.query("DELETE FROM scout_actions WHERE id = (SELECT max(id) FROM scout_actions WHERE team_id = $1)", [TEAM]);
  const first = await start(db, NOW);
  assert.equal(first.ok, true);
  let during;
  await mature(db, LATER, { beforeLook: async () => { during = await start(db, LATER); } });
  assert.deepEqual(during, { ok: false, error: "failed" });
  assert.deepEqual(await books(db), { balance: START_BALANCE - PRICE, payments: 1, jobs: 1, looks: 3 });
});

test("#8878 (genkontrol 2, 18/12): to samtidige genopretningskald skriver det betalte kig én gang", async (t) => {
  const db = await setup(t);
  const first = await start(db, NOW);
  await assert.rejects(mature(db, LATER, { beforeLook: async () => { throw new Error("afbrudt"); } }), /afbrudt/);
  await db.query("UPDATE scout_assignments SET status = 'completed', completed_at = $1 WHERE id = $2", [LATER.toISOString(), first.assignment.id]);
  const muchLater = new Date(LATER.getTime() + 60 * 60_000);
  const results = await Promise.all([start(db, muchLater), start(db, muchLater)]);
  assert.deepEqual(await books(db), { balance: START_BALANCE - PRICE, payments: 1, jobs: 1, looks: 4 }, "ét kig for én betaling");
  for (const r of results) assert.ok(r.alreadyActive === true || r.error === "max_level", JSON.stringify(r));
  assert.deepEqual(await start(db, muchLater), { ok: false, error: "max_level" });
});

test("#8878 (genkontrol 3, 18/12): en forsinket skrivning, der overhales af genopretningen, gemmer ikke kigget igen", async (t) => {
  const db = await setup(t);
  await start(db, NOW);
  const muchLater = new Date(LATER.getTime() + 60 * 60_000);
  let takeover;
  // Modningen har regnet ud, hvad der mangler, og pauses forbi vinduet. Imens overtager
  // genopretningen og skriver kigget; så genoptages modningen.
  await mature(db, LATER, { beforeLook: async () => { takeover = await start(db, muchLater); } });
  assert.deepEqual(takeover, { ok: false, error: "max_level" }, "genopretningen skrev kigget");
  assert.deepEqual(await books(db), { balance: START_BALANCE - PRICE, payments: 1, jobs: 1, looks: 4 }, "ét kig for én betaling");
});

test("#8878 (genkontrol 3, 18/12): før migrationen er kørt, skrives kigget som før", async (t) => {
  const db = await setup(t);
  await db.exec("DROP FUNCTION scout_look_key_ready(); DROP INDEX scout_actions_one_look_per_assignment_uq; ALTER TABLE scout_actions DROP COLUMN assignment_id, DROP COLUMN look_no;");
  await start(db, NOW);
  await mature(db, LATER);
  assert.deepEqual(await books(db), { balance: START_BALANCE - PRICE, payments: 1, jobs: 1, looks: 4 });
});

test("#8878 (kontrol 4, 18/12): kolonnerne findes, men indekset mangler: kigget skrives uden nøgle", async (t) => {
  const db = await setup(t);
  // Vinduet under migrationen: kolonnerne er tilføjet, det unikke indeks er ikke bygget endnu.
  await db.exec("DROP INDEX scout_actions_one_look_per_assignment_uq;");
  await start(db, NOW);
  await mature(db, LATER);
  const { rows: [keys] } = await db.query("SELECT count(*)::int AS total, count(assignment_id)::int AS keyed FROM scout_actions WHERE team_id = $1", [TEAM]);
  assert.deepEqual(keys, { total: 4, keyed: 0 }, "ingen nøgle at lave dubletter med, før indekset står");
});

test("#8878 (kontrol 4, 18/12): et ugyldigt indeks fra et afbrudt byg giver ingen nøgle og bygges igen ved genkørsel", async (t) => {
  const db = await setup(t);
  const ready = async () => (await db.query("SELECT public.scout_look_key_ready() AS ok")).rows[0].ok;
  assert.equal(await ready(), true);
  await db.exec(`UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'scout_actions_one_look_per_assignment_uq'::regclass;`);
  assert.equal(await ready(), false, "et ugyldigt indeks tæller ikke");
  await start(db, NOW);
  await mature(db, LATER);
  const { rows: [keys] } = await db.query("SELECT count(assignment_id)::int AS keyed FROM scout_actions WHERE team_id = $1", [TEAM]);
  assert.equal(keys.keyed, 0, "ingen nøgle, mens indekset er ugyldigt");
  // Genkørsel: det ugyldige indeks fjernes og bygges igen; derefter igen gyldigt.
  for (let run = 0; run < 2; run++) await db.exec(await source("2026-12-18-8878-one-look-per-assignment.sql"));
  assert.equal(await ready(), true);
  const { rows: [index] } = await db.query(`SELECT i.indisvalid, i.indisunique FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'scout_actions_one_look_per_assignment_uq'`);
  assert.deepEqual(index, { indisvalid: true, indisunique: true });
});
