// #8024: købets virkning bevist mod en rigtig Postgres (PGlite i hukommelsen), ikke kun fakes.
//
// De rigtige migrationer køres: 2026-11-04-6110 (rider_potential_estimates) og
// 2026-12-17-8024 (acquired_basis + kontaktens række), den sidste to gange for at
// vise, at den er idempotent. Skønstabellen, ejerskabsloggen, kiggene, rytterne og
// app_config ligger i Postgres; træning og stab, som #8024 ikke rører, i den delte fake.
//
// Intet her rører en delt database: alt lever og dør i testens egen PGlite.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

import {
  POTENTIAL_ESTIMATE_PARAMS_KEY, POTENTIAL_ESTIMATES_TABLE, loadEstimateWriteConfig, writeTeamEstimates,
} from "./potentialEstimateWriter.js";
import { BOUGHT_KNOWLEDGE_FLAG_KEY, refuseOwnRiderScout } from "./boughtRiderKnowledge8024.js";
import { createFakeSupabase } from "./testUtils/fakeSupabase.js";

const ESTIMATES_SQL = readFileSync(new URL("../../database/2026-11-04-6110-potential-estimates.sql", import.meta.url), "utf8");
const BOUGHT_SQL = readFileSync(new URL("../../database/2026-12-17-8024-acquired-basis.sql", import.meta.url), "utf8");

// Samme form som potentialEstimateWriter.test.js; kun en testkalibrering.
const PARAMS = Object.freeze({
  salt: "test",
  weights: { shared: 0.6, pair: 0.6, level: 0.53 },
  clip: 2,
  minU: 1,
  words: { sureAtOrBelow: 3, fairAtOrBelow: 6 },
  scout: { maxLooks: 3, defaultTier: 1, uByLooks: [8, 5, 3], tierFactor: [1, 0.9, 0.8, 0.7, 0.6] },
  own: { firstEstimateDates: 5, staffSpeedWeight: 0.5, steps: [{ fromDates: 0, u: 7 }, { fromDates: 12, u: 4 }, { fromDates: 20, u: 2 }] },
});
const NOW = new Date("2026-12-10T13:30:00.000Z");
const SWITCH_FROM = "2026-12-01T00:00:00.000Z";

const TEAM = "00000000-0000-4000-8000-0000000000a1";
const SELLER = "00000000-0000-4000-8000-0000000000b2";
const SEASON = "00000000-0000-4000-8000-0000000000c3";
const BOUGHT = "00000000-0000-4000-8000-000000000011"; // købt uden kig
const SCOUTED = "00000000-0000-4000-8000-000000000022"; // scoutet 3 gange før købet
const HOMEGROWN = "00000000-0000-4000-8000-000000000033"; // egen rytter, aldrig købt

// Tabellerne #8024 læser eller skriver; resten svarer den delte fake på.
const PG_TABLES = new Set(["app_config", "riders", "scout_actions", "rider_ownership_events", POTENTIAL_ESTIMATES_TABLE]);

async function freshDb(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE TABLE public.teams (id uuid PRIMARY KEY);
    CREATE TABLE public.seasons (id uuid PRIMARY KEY);
    CREATE TABLE public.riders (id uuid PRIMARY KEY, team_id uuid REFERENCES public.teams(id), is_retired boolean NOT NULL DEFAULT false);
    CREATE TABLE public.app_config (key text PRIMARY KEY, value jsonb, description text);
    -- Kolonnerne fra 2026-06-08-scouting-l1.sql og 2026-08-18-3582-rider-ownership-audit.sql, som #8024 læser.
    CREATE TABLE public.scout_actions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      team_id uuid NOT NULL REFERENCES public.teams(id), rider_id uuid NOT NULL REFERENCES public.riders(id),
      season_id uuid NOT NULL REFERENCES public.seasons(id), created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.rider_ownership_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rider_id uuid NOT NULL,
      from_team_id uuid REFERENCES public.teams(id), to_team_id uuid REFERENCES public.teams(id),
      reason text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now());
  `);
  await db.exec(ESTIMATES_SQL);
  await db.exec(BOUGHT_SQL);
  await db.exec(BOUGHT_SQL); // idempotent: anden kørsel ændrer intet og fejler ikke
  await db.query(`INSERT INTO public.app_config(key, value) VALUES ('potential_estimate_writes', '"on"'::jsonb)`);
  await db.query(`INSERT INTO public.teams(id) VALUES ($1), ($2)`, [TEAM, SELLER]);
  await db.query(`INSERT INTO public.seasons(id) VALUES ($1)`, [SEASON]);
  for (const id of [BOUGHT, SCOUTED, HOMEGROWN]) {
    await db.query(`INSERT INTO public.riders(id, team_id, talent_ceiling) VALUES ($1, $2, 70)`, [id, TEAM]);
  }
  return db;
}

const pgError = (error) => ({ message: error.message, code: error.code ?? null });
const ident = (name) => {
  assert.match(name, /^[a-z_][a-z0-9_]*$/, `ukendt kolonne ${name}`);
  return `"${name}"`;
};
const columnList = (cols) => (!cols || cols === "*" ? "*" : cols.split(",").map((c) => ident(c.trim())).join(", "));

// PostgREST-agtig kæde over PGlite. to_jsonb giver samme JSON-typer som PostgREST
// (numeric som tal, timestamptz som ISO-tekst).
function pgQuery(db, table) {
  const where = [];
  const params = [];
  const orders = [];
  let mode = "select";
  let columns = "*";
  let returning = null;
  let payload = null;
  let upsertOpts = null;
  let page = null;
  let single = false;
  const param = (value) => { params.push(value); return `$${params.length}`; };
  const q = {
    select(cols = "*") { if (mode === "select") columns = cols; else returning = cols; return q; },
    // Kolonnerne kvalificeres med tabellen, så UPDATE ... FROM ikke bliver tvetydig.
    eq(col, value) { where.push(`t.${ident(col)} = ${param(value)}`); return q; },
    gte(col, value) { where.push(`t.${ident(col)} >= ${param(value)}`); return q; },
    in(col, values) { where.push(`t.${ident(col)}::text = ANY(${param(values.map(String))}::text[])`); return q; },
    is(col, value) { assert.equal(value, null); where.push(`t.${ident(col)} IS NULL`); return q; },
    order(col) { orders.push(`t.${ident(col)}`); return q; },
    range(from, to) { page = { from, to }; return q; },
    upsert(rows, opts) { mode = "upsert"; payload = rows; upsertOpts = opts; return q; },
    update(values) { mode = "update"; payload = values; return q; },
    maybeSingle() { single = true; return q.run(); },
    async run() {
      const tbl = `public.${ident(table)}`;
      const cond = where.length ? `WHERE ${where.join(" AND ")}` : "";
      try {
        let sql;
        if (mode === "select") {
          const tail = `${orders.length ? `ORDER BY ${orders.join(", ")}` : ""} ${page ? `LIMIT ${page.to - page.from + 1} OFFSET ${page.from}` : ""}`;
          sql = `SELECT to_jsonb(s) AS j FROM (SELECT ${columnList(columns)} FROM ${tbl} t ${cond} ${tail}) s`;
        } else if (mode === "upsert") {
          assert.equal(upsertOpts?.onConflict, "rider_id,team_id");
          const cols = [...new Set(payload.flatMap((row) => Object.keys(row)))].map(ident).join(", ");
          assert.equal(upsertOpts.ignoreDuplicates, true, "writeren indsætter kun nye rækker");
          sql = `WITH ins AS (INSERT INTO ${tbl} (${cols}) SELECT ${cols} FROM jsonb_populate_recordset(null::${tbl}, ${param(JSON.stringify(payload))}::jsonb)
                 ON CONFLICT (rider_id, team_id) DO NOTHING RETURNING *)
                 SELECT to_jsonb(s) AS j FROM (SELECT ${columnList(returning)} FROM ins) s`;
        } else {
          const sets = Object.keys(payload).map((c) => `${ident(c)} = r.${ident(c)}`).join(", ");
          const rec = param(JSON.stringify(payload));
          sql = `WITH upd AS (UPDATE ${tbl} t SET ${sets} FROM jsonb_populate_record(null::${tbl}, ${rec}::jsonb) r ${cond} RETURNING t.*)
                 SELECT to_jsonb(s) AS j FROM (SELECT ${columnList(returning)} FROM upd) s`;
        }
        const rows = (await db.query(sql, params)).rows.map((row) => row.j);
        if (single) return { data: rows[0] ?? null, error: rows.length > 1 ? { message: "multiple rows" } : null };
        return { data: rows, error: null };
      } catch (error) {
        return { data: null, error: pgError(error) };
      }
    },
    then(resolve, reject) { return q.run().then(resolve, reject); },
  };
  return q;
}

// Fem afregnede træningsdatoer for hver egen rytter (over grænsen for første eget skøn),
// og holdets bedste scout på niveau 5.
const trainingTicks = [BOUGHT, SCOUTED, HOMEGROWN].flatMap((riderId) => Array.from({ length: 6 }, (_, i) => ({
  team_id: TEAM, rider_id: riderId, tick_date: `2026-12-0${i + 2}`, season_id: SEASON, game_day: i + 1,
})));

function hybrid(db) {
  const fake = createFakeSupabase({
    private_config: [{ key: POTENTIAL_ESTIMATE_PARAMS_KEY, value: PARAMS }],
    team_staff: [{ team_id: TEAM, role: "scouting", status: "active", tier: 5 }],
    team_facilities: [],
    training_rider_ticks: trainingTicks,
    rider_training_scores: [],
    training_day_runs: [],
  });
  return { from: (table) => (PG_TABLES.has(table) ? pgQuery(db, table) : fake.from(table)) };
}

async function seedPurchases(db) {
  // Tre kig fra holdet FØR købet af SCOUTED; ét kig fra et andet hold på BOUGHT (tæller ikke).
  for (const day of ["2026-11-20", "2026-11-21", "2026-11-22"]) {
    await db.query(`INSERT INTO public.scout_actions(team_id, rider_id, season_id, created_at) VALUES ($1, $2, $3, $4)`, [TEAM, SCOUTED, SEASON, `${day}T09:00:00Z`]);
  }
  await db.query(`INSERT INTO public.scout_actions(team_id, rider_id, season_id, created_at) VALUES ($1, $2, $3, '2026-11-20T09:00:00Z')`, [SELLER, BOUGHT, SEASON]);
  await db.query(
    `INSERT INTO public.rider_ownership_events(rider_id, from_team_id, to_team_id, reason, occurred_at)
     VALUES ($1, $3, $4, 'auction_win', '2026-12-05T10:00:00Z'), ($2, NULL, $4, 'free_agent_signing', '2026-12-05T11:00:00Z')`,
    [BOUGHT, SCOUTED, SELLER, TEAM],
  );
}

const riderRows = () => [BOUGHT, SCOUTED, HOMEGROWN].map((id) => ({ id, team_id: TEAM, talent_ceiling: 70, is_retired: false }));
const stored = async (db) => Object.fromEntries((await db.query(
  `SELECT rider_id::text, knowledge_key, certainty, acquired_basis FROM public.rider_potential_estimates WHERE team_id = $1 ORDER BY rider_id`, [TEAM],
)).rows.map((row) => [row.rider_id, { key: row.knowledge_key, basis: row.acquired_basis }]));

async function runSweep(db) {
  const supabase = hybrid(db); // ny klient pr. kørsel: kontaktens 60-s-cache er pr. klient
  const config = await loadEstimateWriteConfig(supabase, { now: NOW });
  assert.equal(config.enabled, true);
  const counts = await writeTeamEstimates({ supabase, teamId: TEAM, riders: riderRows(), trigger: "sunday", config, now: NOW });
  return { config, counts };
}

test("#8024 PGlite: migrationen er additiv og idempotent, kontakten lander slukket, og tjekket afviser ukendte værdier", async (t) => {
  const db = await freshDb(t);
  const col = await db.query(`SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name = 'rider_potential_estimates' AND column_name = 'acquired_basis'`);
  assert.deepEqual(col.rows, [{ data_type: "text", is_nullable: "YES" }]);
  const check = await db.query(`SELECT count(*)::int AS n, bool_and(NOT convalidated) AS not_valid FROM pg_constraint WHERE conname = 'rider_potential_estimates_acquired_basis_check'`);
  assert.deepEqual(check.rows, [{ n: 1, not_valid: true }], "ét tjek, NOT VALID: ingen gennemskanning af tabellen");
  const flag = await db.query(`SELECT value FROM public.app_config WHERE key = $1`, [BOUGHT_KNOWLEDGE_FLAG_KEY]);
  assert.deepEqual(flag.rows, [{ value: { mode: "off", from: null } }]);
  await db.query(
    `INSERT INTO public.rider_potential_estimates(rider_id, team_id, value, certainty, uncertainty, knowledge_key, ceiling_at_write, params_version, write_reason)
     VALUES ($1, $2, 70, 'fair', 5, 's1t1', 70, 'v', 'sunday')`, [HOMEGROWN, TEAM],
  );
  await assert.rejects(db.query(`UPDATE public.rider_potential_estimates SET acquired_basis = 'gift' WHERE rider_id = $1`, [HOMEGROWN]), /acquired_basis_check/);
});

test("#8024 PGlite: slukket kontakt skriver som før; tændt giver den købte rytter ét kigs viden og mærker købene", async (t) => {
  // Samme database, samme køb, samme træning: kun kontakten er forskellig.
  const off = await freshDb(t);
  await seedPurchases(off);
  const offRun = await runSweep(off);
  assert.equal("boughtKnowledge" in offRun.config, false);
  const offRows = await stored(off);

  const on = await freshDb(t);
  await seedPurchases(on);
  await on.query(`UPDATE public.app_config SET value = $2::jsonb WHERE key = $1`, [BOUGHT_KNOWLEDGE_FLAG_KEY, JSON.stringify({ mode: "on", from: SWITCH_FROM })]);
  const onRun = await runSweep(on);
  assert.deepEqual(onRun.config.boughtKnowledge, { from: SWITCH_FROM });
  const onRows = await stored(on);

  // Slukket: den købte rytter har kun sin egen træning (own0), og intet mærkes.
  assert.deepEqual(offRows[BOUGHT], { key: "own0", basis: null });
  assert.deepEqual(offRows[SCOUTED], { key: "s3t5", basis: null }, "kig fra før købet tæller allerede i dag");
  assert.deepEqual(offRows[HOMEGROWN], { key: "own0", basis: null });

  // Tændt: købet giver ét kig med holdets scout; højere viden fra før købet står; egne ryttere uændret.
  assert.deepEqual(onRows[BOUGHT], { key: "s1t5", basis: "bought_unscouted" }, "et andet holds kig tæller ikke som holdets egen viden");
  assert.deepEqual(onRows[SCOUTED], { key: "s3t5", basis: "bought_scouted" });
  assert.deepEqual(onRows[HOMEGROWN], offRows[HOMEGROWN], "en rytter, holdet ikke har købt, er bit-for-bit som før");

  // Anden kørsel: ingen nye mærker, ingen overskrivning af et mærke, intet flytter sig.
  await on.query(`UPDATE public.rider_potential_estimates SET acquired_basis = 'bought_scouted' WHERE rider_id = $1`, [BOUGHT]);
  await runSweep(on);
  const again = await stored(on);
  assert.equal(again[BOUGHT].basis, "bought_scouted", "et mærke skrives kun én gang (IS NULL-vagten)");
  assert.equal(again[BOUGHT].key, "s1t5");
});

test("#8024 PGlite: køb før tændingen har ingen bagudvirkning", async (t) => {
  const db = await freshDb(t);
  await seedPurchases(db);
  await db.query(`UPDATE public.app_config SET value = $2::jsonb WHERE key = $1`, [BOUGHT_KNOWLEDGE_FLAG_KEY, JSON.stringify({ mode: "on", from: "2026-12-06T00:00:00.000Z" })]);
  await runSweep(db);
  const rows = await stored(db);
  assert.deepEqual(rows[BOUGHT], { key: "own0", basis: null });
  assert.deepEqual(rows[SCOUTED], { key: "s3t5", basis: null });
});

test("#8024 PGlite: egne ryttere afvises før betaling, andres ryttere slippes igennem", async (t) => {
  const db = await freshDb(t);
  const supabaseOff = hybrid(db);
  assert.equal(await refuseOwnRiderScout(supabaseOff, { teamId: TEAM, riderId: BOUGHT }), null, "slukket: som før");
  await db.query(`UPDATE public.app_config SET value = $2::jsonb WHERE key = $1`, [BOUGHT_KNOWLEDGE_FLAG_KEY, JSON.stringify({ mode: "on", from: SWITCH_FROM })]);
  const supabaseOn = hybrid(db);
  assert.deepEqual(await refuseOwnRiderScout(supabaseOn, { teamId: TEAM, riderId: BOUGHT }), { ok: false, error: "own_rider" });
  assert.equal(await refuseOwnRiderScout(supabaseOn, { teamId: SELLER, riderId: BOUGHT }), null);
});
