// #5115 / #3984: the migration, the service and the routes against a real Postgres.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import express from "express";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createTeamIdentityRouter } from "../routes/teamIdentityRoutes.ts";
import { clearFlagStageCache } from "./featureStage.js";
import { listTeamIdentities, saveOwnTeamIdentity } from "./teamIdentityService.ts";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

const MIGRATION = new URL("../../database/2026-12-22-5115-team-identity.sql", import.meta.url);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ME, OTHER, AI] = [id(1), id(2), id(3)];
const [MY_TEAM, OTHER_TEAM, AI_TEAM] = [id(11), id(12), id(13)];
const LOOK = { main: "navy", name: "white", accent: "yellow", wordmark: "italic", mark: "split", letters: null, kit: "diagonal", kit_order: 0, glasses: "shield", lens: "smoke" };

// The parts of prod this touches: table grants and the only policy on teams (read 22/12).
const SCHEMA = `
  CREATE ROLE anon; CREATE ROLE authenticated;
  CREATE TABLE countries (iso2 text PRIMARY KEY, is_active boolean NOT NULL DEFAULT true);
  CREATE TABLE seasons (number integer PRIMARY KEY, status text NOT NULL);
  CREATE TABLE app_config (key text PRIMARY KEY, value jsonb, description text);
  CREATE TABLE teams (id uuid PRIMARY KEY, user_id uuid UNIQUE, name text NOT NULL, is_ai boolean, balance bigint);
  CREATE TABLE sponsor_contracts (id integer PRIMARY KEY, team_id uuid NOT NULL, sponsor_name text NOT NULL, status text NOT NULL);
  ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "Public read teams" ON teams FOR SELECT USING (true);
  GRANT SELECT, INSERT, UPDATE, DELETE ON teams TO anon, authenticated;
  INSERT INTO countries VALUES ('DK', true), ('NO', true), ('FR', true), ('XX', false);
  INSERT INTO seasons VALUES (5, 'completed'), (6, 'active'), (7, 'upcoming');
  INSERT INTO teams VALUES ('${MY_TEAM}', '${ME}', 'Bad At Names', false, 100), ('${OTHER_TEAM}', '${OTHER}', 'Liska', false, 100),
    ('${AI_TEAM}', NULL, 'Apex Cycling', true, 100);`;

// exec() runs a multi-statement string as one implicit transaction, where CREATE INDEX
// CONCURRENTLY is refused. auto-migrate runs `psql -f` (autocommit), so each index runs alone here too.
const CONCURRENT_INDEX = /^CREATE INDEX CONCURRENTLY[^;]*;/gm;
async function applyMigration(db: PGlite) {
  const sql = await readFile(MIGRATION, "utf8");
  const parts = sql.split(CONCURRENT_INDEX);
  const indexes = sql.match(CONCURRENT_INDEX) ?? [];
  assert.equal(indexes.length, 3);
  for (const [i, part] of parts.entries()) {
    if (part.trim()) await db.exec(part);
    if (indexes[i]) await db.query(indexes[i]);
  }
}

async function setup(t: TestContext) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(SCHEMA);
  await applyMigration(db);
  await applyMigration(db); // a second run changes nothing and does not fail
  const calls: { operation: string; table: string }[] = [];
  const supabase = createPgFixtureClient(db, { calls }) as unknown as SupabaseClient;
  const save = (input: unknown, userId = ME) => saveOwnTeamIdentity(supabase, { userId, input });
  const saved = async (input: unknown, userId = ME) => {
    const result = await save(input, userId);
    assert.ok(result.ok, JSON.stringify(result));
    return result.identity;
  };
  const row = async (team = MY_TEAM) => (await db.query<Record<string, unknown>>("SELECT * FROM teams WHERE id = $1", [team])).rows[0];
  return { db, supabase, calls, save, saved, row };
}

test("the migration changes no team, seeds the switch off and never overwrites the owner's choice", async (t) => {
  const { db, row } = await setup(t);
  const team = await row();
  assert.deepEqual([team.livery, team.livery_version, team.team_nationality_code, team.balance], [null, 0, null, 100]);
  assert.deepEqual((await db.query("SELECT value FROM app_config")).rows, [{ value: "off" }]);
  await db.exec(`UPDATE app_config SET value = '"on"'`);
  await applyMigration(db);
  assert.deepEqual((await db.query("SELECT value FROM app_config")).rows, [{ value: "on" }]);
});

test("a player's browser can read the columns but not write them", async (t) => {
  const { db, row } = await setup(t);
  await db.exec("SET ROLE authenticated");
  assert.equal((await db.query("SELECT livery, team_nationality_code FROM teams")).rows.length, 3);
  await db.query(`UPDATE teams SET livery = '{"main":"red"}', livery_version = 9`);
  await db.exec("RESET ROLE");
  assert.deepEqual([(await row()).livery, (await row()).livery_version], [null, 0]);
});

test("the database refuses unknown countries, broken looks and half a waiting change", async (t) => {
  const { db } = await setup(t);
  for (const change of ["team_nationality_code = 'ZZ'", "manager_nationality_code = 'ZZ'", "livery = '[]'", "livery = '\"red\"'",
    "team_nationality_pending_code = 'DK'", "team_nationality_pending_from_season = 7",
    "team_nationality_pending_code = 'DK', team_nationality_pending_from_season = 7"]) {
    await assert.rejects(db.exec(`UPDATE teams SET ${change} WHERE id = '${MY_TEAM}'`), change);
  }
});

test("saving a look changes only the caller's own team and only the look", async (t) => {
  const { row, save, saved } = await setup(t);
  const identity = await saved({ livery: LOOK, id: OTHER_TEAM, team_id: OTHER_TEAM, user_id: OTHER, balance: 999999, name: "Hacked" });
  assert.deepEqual([identity.team_id, identity.livery, identity.version], [MY_TEAM, LOOK, 1]);
  const mine = await row();
  assert.deepEqual([mine.name, mine.balance, mine.user_id], ["Bad At Names", 100, ME]);
  assert.deepEqual([(await row(OTHER_TEAM)).livery, (await row(OTHER_TEAM)).livery_version], [null, 0]);
  assert.deepEqual(await save({ livery: LOOK }, AI), { ok: false, reason: "no_team" });
});

test("a refused choice saves nothing, not even the valid half", async (t) => {
  const { row, save } = await setup(t);
  const refused = async (input: unknown, field: string) => assert.deepEqual(await save(input), { ok: false, reason: "invalid", field });
  await refused({ livery: { ...LOOK, main: "gold" } }, "livery.main");
  await refused({ livery: { ...LOOK, name: "burgundy" } }, "livery.name");
  await refused({ livery: { ...LOOK, letters: "XYZ" } }, "livery.letters");
  await refused({ livery: null }, "livery.main");
  for (const code of ["ZZ", "XX", "dk", "", null, 4, ["DK"]]) {
    await refused({ livery: LOOK, team_country: code }, "team_country");
    await refused({ livery: LOOK, manager_country: code }, "manager_country");
  }
  assert.equal((await row()).livery_version, 0);
});

test("letters the player chose survive a new team name", async (t) => {
  const { db, save, saved } = await setup(t);
  await saved({ livery: { ...LOOK, letters: "BAN" } });
  await db.exec(`UPDATE teams SET name = 'Liska Pro' WHERE id = '${MY_TEAM}'`);
  assert.equal((await saved({ livery: { ...LOOK, main: "black", letters: "BAN" } })).livery?.letters, "BAN");
  await saved({ livery: { ...LOOK, letters: "L" } });
  assert.deepEqual(await save({ livery: { ...LOOK, letters: "BAN" } }), { ok: false, reason: "invalid", field: "livery.letters" });
});

test("team country: the first choice at once, a change next season, and it can be taken back", async (t) => {
  const { db, saved } = await setup(t);
  const country = async (team_country: string) => {
    const i = await saved({ team_country });
    return [i.team_country, i.team_country_next, i.team_country_next_season, i.version];
  };
  assert.deepEqual(await country("DK"), ["DK", null, null, 1]);
  assert.deepEqual(await country("DK"), ["DK", null, null, 2]);
  assert.deepEqual(await country("NO"), ["DK", "NO", 7, 3]);
  assert.deepEqual(await country("NO"), ["DK", "NO", 7, 3]); // nothing to save
  assert.deepEqual(await country("FR"), ["DK", "FR", 7, 4]);
  assert.deepEqual(await country("DK"), ["DK", null, null, 5]);
  // Between two seasons none is active: the change belongs to the one about to begin.
  await db.exec("UPDATE seasons SET status = 'completed' WHERE number = 6");
  assert.deepEqual(await country("NO"), ["DK", "NO", 7, 6]);
});

test("manager country can always be changed, on its own", async (t) => {
  const { saved } = await setup(t);
  assert.equal((await saved({ manager_country: "DK" })).manager_country, "DK");
  const identity = await saved({ manager_country: "NO" });
  assert.deepEqual([identity.manager_country, identity.team_country, identity.livery], ["NO", null, null]);
});

test("two saves at once: the slower one is refused, not mixed in", async (t) => {
  const { db, supabase, row } = await setup(t);
  let raced = false;
  const slow = new Proxy(supabase, {
    get(target, key) {
      if (key !== "from") return Reflect.get(target, key);
      return (table: string) => {
        const query = target.from(table) as unknown as { update: (values: unknown) => { then: unknown } };
        const update = query.update.bind(query);
        query.update = (values) => {
          const builder = update(values) as { then: (...args: unknown[]) => unknown };
          const run = builder.then.bind(builder);
          builder.then = async (...args) => {
            raced = true;
            await db.exec(`UPDATE teams SET livery_version = livery_version + 1, manager_nationality_code = 'FR' WHERE id = '${MY_TEAM}'`);
            return run(...args);
          };
          return builder;
        };
        return query;
      };
    },
  });
  assert.deepEqual(await saveOwnTeamIdentity(slow, { userId: ME, input: { livery: LOOK } }), { ok: false, reason: "conflict" });
  assert.ok(raced);
  assert.deepEqual([(await row()).livery, (await row()).manager_nationality_code], [null, "FR"]);
});

test("a tab that was opened before the last save cannot write over it", async (t) => {
  const { supabase, row } = await setup(t);
  assert.ok((await saveOwnTeamIdentity(supabase, { userId: ME, input: { version: 0, livery: LOOK } })).ok);
  const old = await saveOwnTeamIdentity(supabase, { userId: ME, input: { version: 0, manager_country: "FR" } });
  assert.deepEqual(old, { ok: false, reason: "conflict" });
  assert.deepEqual([(await row()).livery_version, (await row()).manager_nationality_code], [1, null]);
});

test("a team that only chose the manager's country has no look to show in lists", async (t) => {
  const { supabase, saved } = await setup(t);
  await saved({ manager_country: "DK" });
  assert.deepEqual(await listTeamIdentities(supabase), []);
});

test("the list holds every team that has chosen, also past 1,000, and no others", async (t) => {
  const { db, supabase, calls } = await setup(t);
  await db.exec(`INSERT INTO teams (id, name, livery_version, team_nationality_code)
    SELECT ('10000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'Team ' || n, 1, 'DK' FROM generate_series(1, 2100) n`);
  calls.length = 0;
  const teams = await listTeamIdentities(supabase);
  assert.equal(new Set(teams.map((team) => team.team_id)).size, 2100);
  assert.equal(calls.length, 3, "one request per 1,000 rows");
  assert.deepEqual(teams[0], { team_id: "10000000-0000-4000-8000-000000000001", livery: null, country: "DK" });
});

test("routes: closed while team_identity_5115 is 'off', only testers on 'beta', open when 'on'", async (t) => {
  const { db, supabase } = await setup(t);
  let beta = false;
  let user = ME;
  const errors: unknown[] = [];
  const pass: express.RequestHandler = (_req, _res, next) => next();
  const app = express().use(express.json()).use("/teams", createTeamIdentityRouter({
    supabase,
    requireAuth: (req, _res, next) => { Object.assign(req, { user: { id: user } }); next(); },
    isViewerBetaTester: async () => beta,
    readLimiter: pass,
    writeLimiter: pass,
    reportError: (error) => errors.push(error),
  }));
  const server = app.listen(0);
  t.after(() => server.close());
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/teams${path}`, {
      method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json() as Record<string, any>;
    return { status: res.status, json, code: json.errorCode };
  };
  const flip = async (stage: string) => {
    await db.query("UPDATE app_config SET value = $1 WHERE key = 'team_identity_5115'", [JSON.stringify(stage)]);
    clearFlagStageCache();
  };

  assert.deepEqual((await call("GET", "/identities")).json, { enabled: false, teams: [] });
  assert.equal((await call("GET", "/my/identity")).code, "team_identity_unavailable");
  assert.equal((await call("PUT", "/my/identity", { livery: LOOK })).status, 403);
  await flip("beta");
  assert.equal((await call("PUT", "/my/identity", { livery: LOOK })).status, 403);
  beta = true;
  assert.equal((await call("PUT", "/my/identity", { version: 0, livery: LOOK, team_country: "DK" })).status, 200);
  beta = false;
  await flip("on");
  assert.deepEqual((await call("GET", "/identities")).json, { enabled: true, teams: [{ team_id: MY_TEAM, livery: LOOK, country: "DK" }] });
  const own = (await call("GET", "/my/identity")).json;
  assert.deepEqual([own.identity.version, own.sponsors], [1, { chest: null, sleeve: null }]);
  await db.exec(`INSERT INTO sponsor_contracts VALUES (1, '${MY_TEAM}', 'Old Sponsor', 'expired'), (2, '${MY_TEAM}', 'Alta Cycles', 'active'),
    (3, '${MY_TEAM}', 'Next Sponsor', 'pending'), (4, '${OTHER_TEAM}', 'Meridian Bank', 'active')`);
  assert.deepEqual((await call("GET", "/my/identity")).json.sponsors, { chest: "Alta Cycles", sleeve: "Alta Cycles" });
  const bad = await call("PUT", "/my/identity", { version: 1, livery: { ...LOOK, mark: "shield" } });
  assert.deepEqual([bad.status, bad.code, bad.json.field], [400, "team_identity_invalid", "livery.mark"]);
  for (const version of [undefined, null, "1"]) {
    const old = await call("PUT", "/my/identity", { version, livery: LOOK });
    assert.deepEqual([old.status, old.code, old.json.field], [400, "team_identity_invalid", "version"]);
  }
  user = AI;
  assert.deepEqual([(await call("PUT", "/my/identity", { version: 0, livery: LOOK })).status, (await call("GET", "/my/identity")).status], [404, 404]);
  assert.deepEqual(errors, []);
  await db.exec("ALTER TABLE teams RENAME TO teams_gone");
  assert.equal((await call("PUT", "/my/identity", { version: 1, livery: LOOK })).code, "team_identity_save_failed");
  assert.equal(errors.length, 1);
});
