// #9258: ingen systemvej fjerner en rytter fra et etapeloeb, der er i gang.
// Hele forloebet mod PGlite (AGENTS regel 43) med de rigtige migrationer, vagten paa
// riders og de rigtige kodeveje: foer loeb, midt i loeb, nedbrud, genkoersel, loebet
// slutter, frigivelse. Fast ur (regel 16). Alle ryttere, hold og tal er syntetiske.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { prepareBetaDatabase2176 } from "./__fixtures__/marketBeta2176Db.js";
import { clearFlagStageCache } from "./featureStage.js";
import { developRidersForSeason, loadRetiringRiderIds } from "./riderProgressionEngine.js";
import { releaseRetiredRiders } from "./retirementRelease.js";
import { releaseExpiredContractRiders } from "./contractExpiryRelease.js";
import { executePendingReleasesForRace, runDeferredTransferHealSweep, runPendingReleaseHealSweep } from "./deferredTransferHealSweep.js";
import { completeStuckPromotion, defaultResolveGraduate, releaseUnsoldGraduate, resolveGraduation, resolveNeverGraduated, resolveUnsoldGraduate } from "./academyGraduation.js";
import { findStuckAcademyGraduates } from "./stuckAcademyGraduates.js";
import { flushDeferredTransfersForRace, loadRiderIdsWaitingForRelease } from "./stageRaceTransferDefer.js";
import { promoteSeasonSquads } from "./seasonSquadPromotion.js";
import { isEligibleRider } from "./riderEligibility.js";
import { SALE_ESCROW_FLAG_KEY } from "./saleEscrowFlow6181.js";

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const BUYER = id(2), WITHDRAWN = id(3), TEAM = id(4);
const VETERAN = id(201), EXPIRED = id(202), FREE_VETERAN = id(203), FREE_EXPIRED = id(204);
const WITHDRAWN_VETERAN = id(205), WITHDRAWN_EXPIRED = id(206), YOUTH = id(207), SWAPPED = id(208), GRADUATE = id(209);
const TOUR = id(5001), NOT_STARTED = id(5002), OTHER_TOUR = id(5003);
const SEASON = id(7007), DEAL = id(8001);
const SEASON_NUMBER = 7;
const CUTOVER = new Date("2026-12-27T09:00:00.000Z");
const FINISHED = new Date("2026-12-28T18:00:00.000Z");
const RACE = { id: TOUR, race_type: "stage_race", name: "Test Tour" };

const file = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");
const ABILITIES = ["climbing", "time_trial", "flat", "tempo", "sprint", "acceleration", "punch", "endurance", "recovery",
  "durability", "descending", "cobblestone", "positioning", "aggression", "tactics"];

async function database(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await prepareBetaDatabase2176(db);
  await db.exec(await file("2026-11-15-8153-pending-rider-releases.sql"));
  await db.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role' $$;
    ALTER TABLE teams ADD COLUMN is_ai boolean DEFAULT false, ADD COLUMN is_bank boolean DEFAULT false,
      ADD COLUMN is_frozen boolean DEFAULT false, ADD COLUMN is_test_account boolean DEFAULT false;
    ALTER TABLE riders ADD COLUMN firstname text, ADD COLUMN lastname text, ADD COLUMN birthdate text,
      ADD COLUMN primary_type text DEFAULT 'climber', ADD COLUMN secondary_type text, ADD COLUMN potentiale integer DEFAULT 3,
      ADD COLUMN is_u25 boolean DEFAULT false, ADD COLUMN current_production_value integer,
      ADD COLUMN retirement_notice_season integer, ADD COLUMN retirement_notice_after_season integer,
      ADD COLUMN retirement_notice_given_at timestamptz;
    CREATE TABLE rider_derived_abilities (rider_id uuid PRIMARY KEY, ability_caps jsonb,
      ${ABILITIES.map((a) => `${a} smallint DEFAULT 55`).join(", ")});
    CREATE TABLE rider_development_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rider_id uuid NOT NULL, season_id uuid NOT NULL,
      season_number integer, age integer, abilities jsonb, base_value integer, retired_this_season boolean NOT NULL DEFAULT false,
      UNIQUE (rider_id, season_id));
    CREATE TABLE races (id uuid PRIMARY KEY, race_type text NOT NULL, status text NOT NULL DEFAULT 'scheduled', stages_completed integer NOT NULL DEFAULT 0, name text);
    CREATE TABLE race_entries (race_id uuid NOT NULL, rider_id uuid NOT NULL, team_id uuid NOT NULL, PRIMARY KEY (race_id, rider_id));
    CREATE TABLE race_withdrawals (race_id uuid NOT NULL, team_id uuid NOT NULL, PRIMARY KEY (race_id, team_id));
    CREATE TABLE academy_graduation (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid, rider_id uuid, season_id uuid, status text DEFAULT 'pending',
      deadline timestamptz, created_at timestamptz DEFAULT now(), resolved_at timestamptz, from_squad text, to_squad text);
    ALTER TABLE riders ADD COLUMN ai_team_id uuid, ADD COLUMN promotion_pending_to text, ADD COLUMN promotion_pending_since timestamptz;
    INSERT INTO seasons(id) VALUES ('${SEASON}');`);
  await db.exec(await file("2026-11-20-6110-rider-wear.sql"));
  // Den foraeldede alder giver garanteret pension; de unge fortsaetter deres karriere.
  const rider = (r, team, birthdate, contractEnd) => `('${r}', '${team}', '${birthdate}', ${contractEnd}, 'Test', 'R${r.slice(-3)}')`;
  await db.exec(`
    INSERT INTO riders(id, team_id, birthdate, contract_end_season, firstname, lastname) VALUES
      ${rider(VETERAN, TEAM, "1988-03-01", 9)}, ${rider(FREE_VETERAN, TEAM, "1988-03-01", 9)},
      ${rider(WITHDRAWN_VETERAN, WITHDRAWN, "1988-03-01", 9)},
      ${rider(EXPIRED, TEAM, "2004-03-01", 6)}, ${rider(FREE_EXPIRED, TEAM, "2004-03-01", 6)},
      ${rider(WITHDRAWN_EXPIRED, WITHDRAWN, "2004-03-01", 6)};
    INSERT INTO rider_derived_abilities(rider_id) SELECT id FROM riders WHERE birthdate IS NOT NULL;
    INSERT INTO races(id, race_type, stages_completed) VALUES ('${TOUR}', 'stage_race', 3), ('${NOT_STARTED}', 'stage_race', 0), ('${OTHER_TOUR}', 'stage_race', 0);
    INSERT INTO race_entries(race_id, rider_id, team_id) VALUES
      ('${TOUR}', '${VETERAN}', '${TEAM}'), ('${TOUR}', '${EXPIRED}', '${TEAM}'),
      ('${TOUR}', '${WITHDRAWN_VETERAN}', '${WITHDRAWN}'), ('${TOUR}', '${WITHDRAWN_EXPIRED}', '${WITHDRAWN}'),
      ('${NOT_STARTED}', '${FREE_VETERAN}', '${TEAM}'), ('${NOT_STARTED}', '${FREE_EXPIRED}', '${TEAM}');
    INSERT INTO race_withdrawals VALUES ('${TOUR}', '${WITHDRAWN}');
    INSERT INTO transfer_listings(rider_id, seller_team_id, asking_price) VALUES ('${EXPIRED}', '${TEAM}', 1000), ('${VETERAN}', '${TEAM}', 1000);`);
  return db;
}

// ── supabase-klient over PGlite ───────────────────────────────────────────────
const RPC_TYPES = {
  apply_rider_development: { p_rider_id: "uuid", p_season_id: "uuid", p_season_number: "integer", p_ability_patch: "jsonb", p_rider_patch: "jsonb", p_log: "jsonb" },
  execute_pending_rider_release_8153: { p_release_id: "uuid", p_now: "timestamptz" },
  hold_sale_escrow: {
    p_deal_type: "text", p_deal_id: "uuid", p_payer_team_id: "uuid", p_payee_team_id: "uuid", p_amount: "bigint",
    p_rider_ids: "uuid[]", p_target_team_ids: "uuid[]", p_payer_payload: "jsonb", p_payee_payload: "jsonb", p_rider_restore: "jsonb",
  },
  settle_sale_escrow: { p_escrow_id: "uuid", p_outcome: "text", p_refund_payload: "jsonb", p_settled_at: "timestamptz" },
};
const OPERATORS = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };
const pgError = (e) => ({ data: null, error: { code: e.code, message: e.message } });

/** `fail(op)` returnerer true for det kald, der skal doe (nedbrud eller laesefejl). */
function client(db, { fail = () => false } = {}) {
  const crash = (op) => (fail(op) ? { data: null, error: { code: "XX000", message: `simulated crash: ${op.action} ${op.table ?? op.rpc}` } } : null);
  function query(table, action, payload = null) {
    const params = [];
    const where = [];
    let columns = "*", returning = null, order = [], limit = "", single = false;
    const param = (v) => { params.push(v); return `$${params.length}`; };
    async function run() {
      const crashed = crash({ table, action, payload, params });
      if (crashed) return crashed;
      const filter = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      let sql;
      if (action === "select") {
        // Eneste indlejrede opslag her: rytterens kommende loeb (raceEntryCleanup.js).
        const joined = columns.includes("races!inner");
        sql = joined
          ? `SELECT race_entries.race_id FROM race_entries JOIN races ON races.id = race_entries.race_id${filter}`
          : `SELECT ${columns} FROM ${table}${filter}`;
        if (order.length) sql += ` ORDER BY ${order.join(", ")}`;
        sql += limit;
      } else if (action === "update") {
        sql = `UPDATE ${table} SET ${Object.entries(payload).map(([k, v]) => `${k} = ${param(v)}`).join(", ")}${filter}`;
      } else {
        sql = `DELETE FROM ${table}${filter}`;
      }
      if (returning) sql += ` RETURNING ${returning}`;
      try {
        const { rows } = await db.query(sql, params);
        if (single) return { data: rows[0] ?? null, error: null };
        return { data: action === "select" || returning ? rows : null, error: null };
      } catch (e) {
        return pgError(e);
      }
    }
    const chain = {
      select(cols = "*") { if (action === "select") columns = cols; else returning = cols; return chain; },
      in(col, vs) { where.push(vs.length ? `${col}::text = ANY(${param(`{${vs.join(",")}}`)}::text[])` : "false"); return chain; },
      is(col, v) { assert.equal(v, null); where.push(`${col} IS NULL`); return chain; },
      not(col, op, v) { assert.deepEqual([op, v], ["is", null]); where.push(`${col} IS NOT NULL`); return chain; },
      or(expr) {
        // "a.in.(x,y),b.in.(x,y)" (swap_offers).
        const parts = [...expr.matchAll(/(\w+)\.in\.\(([^)]*)\)/g)].map(([, col, vs]) => `${col}::text = ANY(${param(`{${vs}}`)}::text[])`);
        assert.ok(parts.length, `ukendt or(): ${expr}`);
        where.push(`(${parts.join(" OR ")})`);
        return chain;
      },
      order(col, { ascending = true } = {}) { order.push(`${col} ${ascending ? "ASC" : "DESC"}`); return chain; },
      limit(n) { limit = ` LIMIT ${n}`; return chain; },
      range(from, to) { limit = ` LIMIT ${to - from + 1} OFFSET ${from}`; return run(); },
      single() { single = true; return run(); },
      maybeSingle() { single = true; return run(); },
      then(resolve, reject) { return run().then(resolve, reject); },
    };
    for (const [name, op] of Object.entries(OPERATORS)) {
      chain[name] = (col, v) => { where.push(`${col} ${op} ${param(v)}`); return chain; };
    }
    return chain;
  }
  return {
    from: (table) => ({
      select: (cols) => query(table, "select").select(cols),
      update: (patch) => query(table, "update", patch),
      delete: () => query(table, "delete"),
      upsert: async () => ({ data: null, error: null }), // evne-historikken (best-effort i motoren)
      async insert(row) {
        const crashed = crash({ table, action: "insert", payload: row });
        if (crashed) return crashed;
        const cols = Object.keys(row);
        try {
          await db.query(`INSERT INTO ${table}(${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(row));
          return { data: null, error: null };
        } catch (e) {
          return pgError(e);
        }
      },
    }),
    async rpc(name, args) {
      const crashed = crash({ rpc: name, action: "rpc", payload: args });
      if (crashed) return crashed;
      const types = RPC_TYPES[name];
      assert.ok(types, `ukendt rpc ${name}`);
      const keys = Object.keys(types).filter((k) => k in args);
      const value = (v, type) => (v == null ? null : type === "jsonb" ? JSON.stringify(v) : type.endsWith("[]") ? `{${v.join(",")}}` : v);
      try {
        const res = await db.query(`SELECT public.${name}(${keys.map((k, i) => `${k} => $${i + 1}::${types[k]}`).join(", ")}) AS r`, keys.map((k) => value(args[k], types[k])));
        return { data: res.rows[0].r, error: null };
      } catch (e) {
        return pgError(e);
      }
    },
  };
}

// ── skiftets faser i den rigtige raekkefoelge (seasonTransition.js) ────────────
const expiredContracts = async ({ supabase, seasonNumber }) => {
  const { data, error } = await supabase.from("riders")
    .select("id, firstname, lastname, team_id, pending_team_id, squad, is_academy, contract_end_season, market_value")
    .lte("contract_end_season", seasonNumber).eq("is_retired", false).not("birthdate", "is", null).not("team_id", "is", null).order("id").limit(50);
  if (error) throw new Error(error.message);
  return data.map((r) => ({ ...r, team: { user_id: r.team_id, is_ai: false, is_frozen: false } }));
};
function mailbox() {
  const sent = [];
  return {
    sent,
    byKeys: async (args) => { sent.push({ type: args.type, riderId: args.relatedId ?? null, code: args.metadata?.titleCode }); return { delivered: true }; },
    toOwner: async (teamId, type, _title, _message, riderId, metadata) => { sent.push({ type, riderId, code: metadata?.titleCode }); },
    about: (riderId) => sent.filter((m) => m.riderId === riderId).map((m) => m.code),
  };
}
const expiry = (supabase, mail) => releaseExpiredContractRiders({
  supabase, seasonNumber: SEASON_NUMBER - 1, notify: mail.byKeys, fetchExpiredContractRiders: expiredContracts, now: CUTOVER,
});
const develop = (supabase, mail) => developRidersForSeason({
  supabase, seasonId: SEASON, seasonNumber: SEASON_NUMBER, now: CUTOVER, seasonLoadByRider: new Map(),
  loadAgingCfgFn: async () => null, notifyTeamOwnerFn: mail.byKeys,
});
const retire = (supabase, mail) => releaseRetiredRiders({ supabase, seasonId: SEASON, notify: mail.byKeys, now: CUTOVER });
async function transition(supabase, mail) {
  return { expiry: await expiry(supabase, mail), develop: await develop(supabase, mail), retire: await retire(supabase, mail) };
}

const riderRow = async (db, r) => (await db.query(
  "SELECT id, team_id, pending_team_id, is_retired, squad, is_academy, salary, contract_end_season FROM riders WHERE id = $1", [r])).rows[0];
const releases = async (db, r) => (await db.query(
  "SELECT status, race_id, fee::int AS fee, ordered_by, executed_at FROM pending_rider_releases WHERE rider_id = $1 ORDER BY ordered_at", [r])).rows;
/** Er han stadig i loebets startfelt for sit hold? Samme regel som loebsindlaesningen. */
const stillRides = async (db, r) => {
  const row = await riderRow(db, r);
  const entry = (await db.query("SELECT 1 FROM race_entries WHERE race_id = $1 AND rider_id = $2", [TOUR, r])).rows.length;
  // Graduaten koerer et U23-loeb; de andre koerer som seniorer.
  return entry === 1 && isEligibleRider(row, { teamId: TEAM, squad: r === GRADUATE ? "u23" : "senior" });
};
const finishRace = (db, race = TOUR) => db.query("UPDATE races SET status = 'completed', stages_completed = 4 WHERE id = $1", [race]);
const quiet = (t) => { t.mock.method(console, "error", () => {}); t.mock.method(console, "log", () => {}); };

// ── proever ───────────────────────────────────────────────────────────────────

test("midt i loebet: begge bliver paa holdet og i startfeltet; naar loebet er slut, frigives de praecis een gang", async (t) => {
  const db = await database(t);
  const supabase = client(db);
  const mail = mailbox();

  // Foer skiftet: begge koerer.
  assert.equal(await stillRides(db, VETERAN), true);
  assert.equal(await stillRides(db, EXPIRED), true);

  const result = await transition(supabase, mail);
  assert.equal(result.expiry.deferredByRacing, 1);
  assert.equal(result.expiry.failed, 0);
  assert.equal(result.develop.retired, 3);
  assert.equal(result.develop.retirement_held_by_race, 1);
  assert.deepEqual(result.retire, { candidates: 3, released: 2, deferredByRacing: 1, failed: 0 });

  // Midt i loebet: stadig i startfeltet for holdet, med en ventende frigivelse uden gebyr.
  for (const r of [VETERAN, EXPIRED]) {
    assert.equal(await stillRides(db, r), true, r);
    assert.deepEqual(await releases(db, r), [{ status: "pending", race_id: TOUR, fee: 0, ordered_by: null, executed_at: null }]);
    assert.deepEqual(mail.about(r), [], "ingen besked, foer han faktisk forlader holdet");
  }
  assert.equal((await db.query("SELECT count(*)::int AS n FROM transfer_listings WHERE status = 'open' AND rider_id IN ($1, $2)", [VETERAN, EXPIRED])).rows[0].n, 0,
    "han kan ikke handles, mens han venter");
  // Loebet er ikke slut: hverken loebets afslutning af et andet loeb eller sweepet frigiver ham.
  assert.equal((await runPendingReleaseHealSweep(supabase, { now: FINISHED, notifyTeamOwner: mail.toOwner })).executed, 0);
  assert.equal(await stillRides(db, VETERAN), true);

  // Loebet slutter: praecis een frigivelse hver, ogsaa naar afslutningen og sweepet koerer igen.
  await finishRace(db);
  const done = await executePendingReleasesForRace(supabase, RACE, { now: FINISHED, notifyTeamOwner: mail.toOwner });
  assert.deepEqual([done.executed, done.failed], [2, 0]);
  assert.equal((await executePendingReleasesForRace(supabase, RACE, { now: FINISHED, notifyTeamOwner: mail.toOwner })).executed, 0);
  assert.equal((await runPendingReleaseHealSweep(supabase, { now: FINISHED, notifyTeamOwner: mail.toOwner })).executed, 0);
  for (const r of [VETERAN, EXPIRED]) {
    const row = await riderRow(db, r);
    assert.deepEqual([row.team_id, row.salary, row.contract_end_season], [null, null, null]);
    assert.deepEqual((await releases(db, r)).map((p) => p.status), ["executed"]);
  }
  assert.equal((await riderRow(db, VETERAN)).is_retired, true);
  assert.equal((await riderRow(db, EXPIRED)).is_retired, false);
  assert.deepEqual(mail.about(VETERAN), ["notif.riderRetired.title"], "een besked: karrieren er slut");
  assert.deepEqual(mail.about(EXPIRED), ["notif.riderReleaseExecuted.title"], "een besked: han har forladt holdet");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM finance_transactions")).rows[0].n, 0, "ingen penge flyttes");

  // Skiftet koeres igen efter det hele: intet sker.
  const again = await transition(supabase, mail);
  assert.deepEqual([again.expiry.candidates, again.develop.developed, again.retire.candidates], [0, 0, 0]);
});

test("uden for et loeb i gang, og paa et afmeldt hold (#5636): frigives straks som foer", async (t) => {
  const db = await database(t);
  const mail = mailbox();
  await transition(client(db), mail);
  for (const r of [FREE_VETERAN, FREE_EXPIRED, WITHDRAWN_VETERAN, WITHDRAWN_EXPIRED]) {
    assert.equal((await riderRow(db, r)).team_id, null, r);
    assert.deepEqual(await releases(db, r), []);
  }
  assert.deepEqual(mail.about(FREE_VETERAN), ["notif.riderRetired.title"], "motorens egen besked, een gang");
  assert.deepEqual(mail.about(WITHDRAWN_VETERAN), ["notif.riderRetired.title"]);
});

test("nedbrud i hvert skridt og genkoersel: stadig een raekke, een frigivelse og een besked", async (t) => {
  quiet(t);
  const db = await database(t);
  const mail = mailbox();
  const supabase = client(db);

  // 1. Doer foer den ventende raekke findes: han er uroert, og genkoerslen bestiller.
  const noInsert = client(db, { fail: (op) => op.action === "insert" && op.table === "pending_rider_releases" });
  assert.deepEqual((({ failed, deferredByRacing }) => [failed, deferredByRacing])(await expiry(noInsert, mail)), [1, 0]);
  assert.equal(await stillRides(db, EXPIRED), true);
  // 2. Doer mellem raekken og oprydningen: genkoerslen rydder faerdigt uden en ny raekke.
  const noCleanup = client(db, { fail: (op) => op.action === "update" && op.table === "transfer_listings" });
  assert.equal((await expiry(noCleanup, mail)).failed, 1);
  assert.equal((await expiry(supabase, mail)).deferredByRacing, 1);
  assert.equal((await releases(db, EXPIRED)).length, 1);

  // 3. Saesonmotoren doer midt i rytterne og koeres igen.
  let calls = 0;
  const dying = client(db, { fail: (op) => op.rpc === "apply_rider_development" && (calls += 1) === 2 });
  await assert.rejects(develop(dying, mail), /simulated crash/);
  await develop(supabase, mail);
  assert.equal(await stillRides(db, VETERAN), true, "pensionen holdes tilbage, ogsaa efter et nedbrud");
  // 4. Pensionsfasen doer og koeres to gange igen.
  assert.equal((await retire(client(db, { fail: (op) => op.action === "insert" && op.table === "pending_rider_releases" }), mail)).failed, 1);
  await retire(supabase, mail);
  await retire(supabase, mail);
  assert.equal((await releases(db, VETERAN)).length, 1);
  assert.equal(await stillRides(db, VETERAN), true);

  // 5. Loebet slutter, men udfoerelsen doer, efter is_retired er sat. Sweepet goer det faerdigt.
  await finishRace(db);
  const noExecute = client(db, { fail: (op) => op.rpc === "execute_pending_rider_release_8153" });
  assert.equal((await executePendingReleasesForRace(noExecute, RACE, { now: FINISHED, notifyTeamOwner: mail.toOwner })).failed, 2);
  const halfway = await riderRow(db, VETERAN);
  assert.deepEqual([halfway.team_id, halfway.is_retired], [TEAM, true]);
  // Skiftet genkoeres i netop det vindue: vagten afviser, og det er ikke en fejl.
  assert.deepEqual(await retire(supabase, mail), { candidates: 1, released: 0, deferredByRacing: 1, failed: 0 });
  assert.equal((await runPendingReleaseHealSweep(supabase, { now: FINISHED, notifyTeamOwner: mail.toOwner })).executed, 2);
  assert.equal((await runPendingReleaseHealSweep(supabase, { now: FINISHED, notifyTeamOwner: mail.toOwner })).executed, 0);
  for (const r of [VETERAN, EXPIRED]) {
    assert.equal((await riderRow(db, r)).team_id, null);
    assert.equal(mail.about(r).length, 1, r);
  }
});

test("loebet slutter, foer pensionsfasen naar ham: han frigives straks med een besked", async (t) => {
  const db = await database(t);
  const supabase = client(db);
  const mail = mailbox();
  await develop(supabase, mail);
  assert.equal((await riderRow(db, VETERAN)).is_retired, false);
  await finishRace(db);
  await retire(supabase, mail);
  const row = await riderRow(db, VETERAN);
  assert.deepEqual([row.team_id, row.is_retired], [null, true]);
  assert.deepEqual(mail.about(VETERAN), ["notif.riderRetired.title"]);
  assert.deepEqual(await releases(db, VETERAN), []);
});

test("laesefejl: ingen frigives, og naeste koersel goer arbejdet", async (t) => {
  quiet(t);
  const db = await database(t);
  const mail = mailbox();
  for (const table of ["races", "race_entries", "race_withdrawals"]) {
    const blind = client(db, { fail: (op) => op.action === "select" && op.table === table });
    await assert.rejects(expiry(blind, mail), /simulated crash/, table);
  }
  assert.equal((await riderRow(db, FREE_EXPIRED)).team_id, TEAM, "heller ikke ham, der ikke koerer");

  const blind = client(db, { fail: (op) => op.action === "select" && op.table === "races" });
  const developed = await develop(blind, mail);
  assert.equal(developed.retirement_held_by_race, 3, "alle pensioner venter, naar loebene ikke kan laeses");
  await assert.rejects(retire(blind, mail), /simulated crash/);
  assert.equal(await stillRides(db, VETERAN), true);
  assert.equal((await riderRow(db, FREE_VETERAN)).team_id, TEAM);

  await retire(client(db), mail);
  assert.equal((await riderRow(db, FREE_VETERAN)).team_id, null);
  assert.equal((await riderRow(db, FREE_VETERAN)).is_retired, true);
  assert.deepEqual(mail.about(FREE_VETERAN), ["notif.riderRetired.title"], "beskeden, motoren holdt tilbage, sendes een gang");
  assert.equal(await stillRides(db, VETERAN), true);

  // Kan pensionen ikke laeses, naar loebet er slut, frigives han heller ikke.
  await finishRace(db);
  const noLog = client(db, { fail: (op) => op.action === "select" && op.table === "rider_development_log" });
  assert.equal((await executePendingReleasesForRace(noLog, RACE, { now: FINISHED })).executed, 0);
  assert.equal((await riderRow(db, VETERAN)).team_id, TEAM);
});

test("to loeb samtidig: han frigives foerst, naar det sidste er slut", async (t) => {
  const db = await database(t);
  const supabase = client(db);
  await db.query("UPDATE races SET stages_completed = 1 WHERE id = $1", [OTHER_TOUR]);
  await db.query("INSERT INTO race_entries VALUES ($1, $2, $3)", [OTHER_TOUR, EXPIRED, TEAM]);
  await expiry(supabase, mailbox());
  await finishRace(db);
  assert.equal((await executePendingReleasesForRace(supabase, RACE, { now: FINISHED })).executed, 0);
  assert.equal((await riderRow(db, EXPIRED)).team_id, TEAM);
  await finishRace(db, OTHER_TOUR);
  assert.equal((await runPendingReleaseHealSweep(supabase, { now: FINISHED })).executed, 1);
  assert.equal((await riderRow(db, EXPIRED)).team_id, null);
});

test("loen: den nye saesons loen traekkes ikke for en rytter, der kun koerer loebet faerdigt", async (t) => {
  const db = await database(t);
  const supabase = client(db);
  await expiry(supabase, mailbox()); // kontraktudloebet koerer foer loennen
  // processSeasonStart undtager begge maengder (economyEngine.test.js daekker koblingen).
  const unpaid = [...await loadRetiringRiderIds({ supabase, seasonNumber: SEASON_NUMBER }), ...await loadRiderIdsWaitingForRelease(supabase)];
  assert.deepEqual(unpaid.sort(), [VETERAN, EXPIRED, FREE_VETERAN, WITHDRAWN_VETERAN].sort());
  const blind = client(db, { fail: (op) => op.table === "pending_rider_releases" });
  await assert.rejects(loadRiderIdsWaitingForRelease(blind), /simulated crash/);
});

test("udloebet kontrakt og pension i samme skifte: pensionen staar ved magt, selv om kontrakten frigav ham foerst", async (t) => {
  const db = await database(t);
  const supabase = client(db);
  const mail = mailbox();
  await db.query("UPDATE riders SET contract_end_season = 6 WHERE id = $1", [VETERAN]);
  await expiry(supabase, mail);
  // Loebet slutter, efter at motoren har spurgt, hvem der koerer, men foer den skriver.
  let finished = false;
  const racy = client(db);
  const rpc = racy.rpc;
  racy.rpc = async (name, args) => {
    if (!finished) {
      finished = true;
      await finishRace(db);
      assert.ok((await executePendingReleasesForRace(supabase, RACE, { now: FINISHED, notifyTeamOwner: mail.toOwner })).executed >= 1);
    }
    return rpc(name, args);
  };
  await develop(racy, mail);
  assert.deepEqual([(await riderRow(db, VETERAN)).team_id, (await riderRow(db, VETERAN)).is_retired], [null, false]);
  await retire(supabase, mail);
  assert.equal((await riderRow(db, VETERAN)).is_retired, true, "han staar ikke som aktiv fri rytter");
  assert.equal(mail.about(VETERAN).length, 1);
});

// ── en allerede aftalt handel (pending_team_id) ───────────────────────────────

const PRICE = 250000;
/** Taend escrowen og hold koebesummen, som handlen goer, naar den parkeres midt i loebet. */
async function holdDeal(t, db, supabase, { type = "transfer", riders, targets }) {
  await db.query("INSERT INTO app_config(key, value) VALUES ($1, '\"on\"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [SALE_ESCROW_FLAG_KEY]);
  clearFlagStageCache();
  t.after(() => clearFlagStageCache());
  const [buyerKey, sellerKey] = type === "swap" ? ["swap_payer", "swap_receiver"] : ["transfer_buyer", "transfer_seller"];
  const leg = (kind, amount, key) => ({
    type: kind, amount, reason_code: type === "swap" ? "swap_cash_delta" : kind === "transfer_out" ? "transfer_purchase" : "transfer_sale", source_path: "test",
    related_entity_type: type, related_entity_id: DEAL, idempotency_key: `${key}:${DEAL}`,
  });
  for (const [i, r] of riders.entries()) await db.query("UPDATE riders SET pending_team_id = $2 WHERE id = $1", [r, targets[i]]);
  const held = await supabase.rpc("hold_sale_escrow", {
    p_deal_type: type, p_deal_id: DEAL, p_payer_team_id: BUYER, p_payee_team_id: TEAM, p_amount: PRICE,
    p_rider_ids: riders, p_target_team_ids: targets,
    p_payer_payload: leg("transfer_out", -PRICE, buyerKey), p_payee_payload: leg("transfer_in", PRICE, sellerKey),
    p_rider_restore: Object.fromEntries(riders.map((r) => [r, { is_academy: false, squad: "senior" }])),
  });
  assert.equal(held.data?.status, "held", held.error?.message);
}
const balances = async (db) => (await db.query("SELECT id, balance::int AS balance FROM teams WHERE id IN ($1, $2) ORDER BY id", [BUYER, TEAM])).rows.map((r) => r.balance);
const escrowStatus = async (db) => (await db.query("SELECT status FROM sale_escrows")).rows.map((r) => r.status);
/** Som raceRunner: holdskiftet foerst, derefter de ventende frigivelser. Saa sweepet. To gange. */
async function settleAfterRace(supabase, mail = mailbox()) {
  let flushed = 0;
  for (let i = 0; i < 2; i += 1) {
    flushed += (await flushDeferredTransfersForRace(supabase, RACE, { now: FINISHED, notifyTeamOwner: mail.toOwner })).ridersFlushed;
    await executePendingReleasesForRace(supabase, RACE, { now: FINISHED, notifyTeamOwner: mail.toOwner });
    flushed += (await runDeferredTransferHealSweep({ supabase, now: FINISHED, notifyTeamOwner: mail.toOwner })).healed;
  }
  return flushed;
}

test("salg, parkeret; kontrakten udloeber i skiftet: koeberen faar rytteren efter loebet, saelgeren pengene een gang", async (t) => {
  const db = await database(t);
  const supabase = client(db);
  const mail = mailbox();
  const before = await balances(db);
  await holdDeal(t, db, supabase, { riders: [EXPIRED], targets: [BUYER] });
  assert.deepEqual(await balances(db), [before[0] - PRICE, before[1]]);

  const result = await transition(supabase, mail);
  assert.deepEqual([result.expiry.deferredByTrade, result.expiry.deferredByRacing, result.expiry.failed], [1, 0, 0]);
  assert.equal(await stillRides(db, EXPIRED), true, "han koerer loebet faerdigt for saelgeren");
  assert.deepEqual(await releases(db, EXPIRED), [], "ingen frigivelse staar i vejen for handlen");
  await transition(supabase, mail); // genkoersel
  assert.deepEqual(await releases(db, EXPIRED), []);

  await finishRace(db);
  assert.equal(await settleAfterRace(supabase, mail), 1, "leveret praecis een gang");
  const row = await riderRow(db, EXPIRED);
  assert.deepEqual([row.team_id, row.pending_team_id], [BUYER, null]);
  assert.deepEqual([row.salary, row.contract_end_season], [1000, 6], "kontrakten foelger uaendret med, som foer");
  assert.deepEqual(await balances(db), [before[0] - PRICE, before[1] + PRICE]);
  assert.deepEqual(await escrowStatus(db), ["released"]);
  assert.ok(!mail.about(EXPIRED).includes("notif.riderReleaseExecuted.title"));

  // Foerst naeste skifte frigiver ham, nu hos koeberen.
  assert.equal((await expiry(supabase, mail)).released, 1);
  assert.equal((await riderRow(db, EXPIRED)).team_id, null);
});

test("bytte, parkeret; B er allerede flyttet, A's kontrakt udloeber: den anden manager faar stadig A", async (t) => {
  const db = await database(t);
  const supabase = client(db);
  const before = await balances(db);
  await db.query("INSERT INTO riders(id, team_id, contract_end_season) VALUES ($1, $2, 9)", [SWAPPED, BUYER]);
  await holdDeal(t, db, supabase, { type: "swap", riders: [EXPIRED, SWAPPED], targets: [BUYER, TEAM] });

  // B koerer ikke noget loeb: sweepet flytter ham, mens A koerer videre.
  assert.equal((await runDeferredTransferHealSweep({ supabase, now: CUTOVER })).healed, 1);
  assert.equal((await riderRow(db, SWAPPED)).team_id, TEAM);
  await transition(supabase, mailbox());
  assert.equal(await stillRides(db, EXPIRED), true);

  await finishRace(db);
  assert.equal(await settleAfterRace(supabase), 1);
  assert.deepEqual([(await riderRow(db, EXPIRED)).team_id, (await riderRow(db, SWAPPED)).team_id], [BUYER, TEAM]);
  assert.deepEqual(await balances(db), [before[0] - PRICE, before[1] + PRICE]);
  assert.deepEqual(await escrowStatus(db), ["released"]);
});

test("handlen indgaas, mens skiftet koerer: den laeste raekke er foraeldet, men handlen leveres stadig", async (t) => {
  const db = await database(t);
  const supabase = client(db);
  const stale = async (args) => {
    const rows = (await expiredContracts(args)).filter((r) => r.id === EXPIRED || r.id === FREE_EXPIRED);
    await db.query("UPDATE riders SET pending_team_id = $3 WHERE id IN ($1, $2)", [EXPIRED, FREE_EXPIRED, BUYER]);
    return rows;
  };
  const stats = await releaseExpiredContractRiders({
    supabase, seasonNumber: SEASON_NUMBER - 1, notify: mailbox().byKeys, fetchExpiredContractRiders: stale, now: CUTOVER,
  });
  assert.deepEqual([stats.deferredByTrade, stats.deferredByRacing, stats.released, stats.failed], [1, 0, 0, 0]);
  assert.deepEqual((await releases(db, EXPIRED)).map((r) => r.status), ["cancelled_by_system"]);
  await finishRace(db);
  assert.equal(await settleAfterRace(supabase), 2);
  for (const r of [EXPIRED, FREE_EXPIRED]) assert.equal((await riderRow(db, r)).team_id, BUYER);
});

test("salg, parkeret; rytteren stopper karrieren: han kan ikke leveres, og koeberen faar pengene tilbage praecis een gang", async (t) => {
  quiet(t);
  const db = await database(t);
  const supabase = client(db);
  const before = await balances(db);
  await holdDeal(t, db, supabase, { riders: [VETERAN], targets: [BUYER] });

  await transition(supabase, mailbox());
  assert.equal(await stillRides(db, VETERAN), true);
  await finishRace(db);
  assert.equal(await settleAfterRace(supabase), 0);
  const row = await riderRow(db, VETERAN);
  assert.deepEqual([row.team_id, row.pending_team_id, row.is_retired], [null, null, true]);
  assert.deepEqual(await balances(db), before, "koeberen har sine penge igen, saelgeren fik ingen");
  assert.deepEqual(await escrowStatus(db), ["refunded"]);
});

test("bytte, parkeret; B er flyttet, og A stopper karrieren: samme udfald som en pension uden for loeb (#6181: admin afgoer)", async (t) => {
  quiet(t);
  const outcome = async (racing) => {
    const db = await database(t);
    const supabase = client(db);
    await db.query("INSERT INTO riders(id, team_id, contract_end_season) VALUES ($1, $2, 9)", [SWAPPED, BUYER]);
    await holdDeal(t, db, supabase, { type: "swap", riders: [VETERAN, SWAPPED], targets: [BUYER, TEAM] });
    await runDeferredTransferHealSweep({ supabase, now: CUTOVER });
    await develop(supabase, mailbox());
    if (!racing) await db.query("DELETE FROM race_entries WHERE rider_id = $1", [VETERAN]); // frigives straks, som foer PR'en
    await retire(supabase, mailbox());
    await finishRace(db);
    await settleAfterRace(supabase);
    return [(await riderRow(db, VETERAN)).team_id, (await riderRow(db, SWAPPED)).team_id, await balances(db), await escrowStatus(db)];
  };
  const deferred = await outcome(true);
  assert.deepEqual(deferred, await outcome(false));
  assert.deepEqual([deferred[0], deferred[1], deferred[3]], [null, TEAM, ["held"]], "pengene er hverken udbetalt eller refunderet to gange");
});

// ── akademiets frigivelser ────────────────────────────────────────────────────

/** En udvokset akademirytter midt i loebet, med en graduerings-raekke i `status` (null = ingen). */
async function graduate(db, status) {
  await db.exec(`INSERT INTO riders(id, team_id, birthdate, contract_end_season, squad, is_academy, firstname, lastname)
      VALUES ('${GRADUATE}', '${TEAM}', '2003-03-01', 9, 'u23', true, 'Test', 'Graduate');
    INSERT INTO race_entries VALUES ('${TOUR}', '${GRADUATE}', '${TEAM}');
    INSERT INTO transfer_listings(rider_id, seller_team_id, asking_price) VALUES ('${GRADUATE}', '${TEAM}', 1000);`);
  if (status) await db.query("INSERT INTO academy_graduation(team_id, rider_id, status, deadline, to_squad) VALUES ($1, $2, $3, $4, 'senior')", [TEAM, GRADUATE, status, "2026-12-20T09:00:00Z"]);
}
const gradStatus = async (db) => (await db.query("SELECT status FROM academy_graduation WHERE rider_id = $1", [GRADUATE])).rows[0]?.status ?? null;
const gradArgs = (mail, extra = {}) => ({
  teamId: TEAM, riderId: GRADUATE, seasonNumber: SEASON_NUMBER, now: CUTOVER, notify: mail.byKeys,
  getMarketState: async () => ({ balance: 1000, future_count: 30, squad_limits: { max: 30 } }), isPendingEnabled: async () => false, ...extra,
});
const ACADEMY_EXITS = [
  ["resolveGraduation release", "pending", (s, m) => resolveGraduation(s, gradArgs(m, { action: "release" }))],
  ["releaseUnsoldGraduate", "sold", (s, m) => releaseUnsoldGraduate(s, gradArgs(m))],
  ["resolveUnsoldGraduate (fuld trup)", "sold", (s, m) => resolveUnsoldGraduate(s, gradArgs(m))],
];

for (const [name, status, run] of ACADEMY_EXITS) {
  test(`akademi, ${name}: midt i loebet venter frigivelsen, og efter loebet sker den een gang`, async (t) => {
    quiet(t);
    const db = await database(t);
    const supabase = client(db);
    const mail = mailbox();
    await graduate(db, status);

    // Laesefejl og et nedbrud foer raekken findes: intet er roert.
    for (const blind of [
      client(db, { fail: (op) => op.action === "select" && op.table === "races" }),
      client(db, { fail: (op) => op.action === "insert" && op.table === "pending_rider_releases" }),
    ]) {
      await assert.rejects(run(blind, mail), /simulated crash/);
      assert.equal(await stillRides(db, GRADUATE), true);
      assert.deepEqual([await gradStatus(db), await releases(db, GRADUATE)], [status, []]);
    }
    // Nedbrud mellem raekken og oprydningen; genkoerslen goer det faerdigt.
    await assert.rejects(run(client(db, { fail: (op) => op.action === "update" && op.table === "transfer_listings" }), mail), /simulated crash/);
    await run(supabase, mail);
    if (status === "sold") await run(supabase, mail); // ogsaa en genkoersel efter det hele

    assert.equal(await stillRides(db, GRADUATE), true);
    assert.deepEqual((await releases(db, GRADUATE)).map((r) => [r.status, r.race_id, r.fee, r.ordered_by]), [["pending", TOUR, 0, null]]);
    assert.equal(await gradStatus(db), "released", "sweepet kan ikke siden rykke ham op eller saette ham til salg");
    assert.deepEqual(mail.sent, [], "ingen besked, foer han faktisk forlader holdet");
    const season = { now: new Date("2026-12-27T20:00:00Z"), seasonNumber: SEASON_NUMBER };
    assert.deepEqual((await findStuckAcademyGraduates(supabase, season)).stuck, [], "vagten melder ham ikke som fastlaast");

    await finishRace(db);
    await settleAfterRace(supabase, mail);
    const row = await riderRow(db, GRADUATE);
    assert.deepEqual([row.team_id, row.is_academy, row.squad, row.salary], [null, false, "senior", null]);
    assert.deepEqual((await releases(db, GRADUATE)).map((r) => r.status), ["executed"]);
    assert.deepEqual(mail.about(GRADUATE), ["notif.riderReleaseExecuted.title"], "een besked");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM finance_transactions")).rows[0].n, 0);
  });
}

test("akademi: venter han allerede paa en frigivelse, kan ingen graduerings-vej rykke ham op, saelge ham eller kaste", async (t) => {
  const db = await database(t);
  const supabase = client(db);
  const mail = mailbox();
  await graduate(db, "pending");
  await db.query("UPDATE riders SET contract_end_season = 6 WHERE id = $1", [GRADUATE]);
  assert.equal((await expiry(supabase, mail)).deferredByRacing, 2);
  mail.sent.length = 0; // de andres kontraktudloeb

  const room = { getMarketState: async () => ({ balance: 1000, future_count: 5, squad_limits: { max: 30 } }) };
  for (const extra of [room, {}]) { // plads = oprykning, fuld trup = salg
    await db.query("UPDATE academy_graduation SET status = 'pending' WHERE rider_id = $1", [GRADUATE]);
    assert.equal((await defaultResolveGraduate(supabase, gradArgs(mail, extra))).action, "release_deferred");
    assert.equal(await gradStatus(db), "released");
    assert.equal((await resolveUnsoldGraduate(supabase, gradArgs(mail, extra))).action, "release_deferred");
    assert.equal((await resolveNeverGraduated(supabase, gradArgs(mail, extra))).action, "release_deferred");
  }
  assert.deepEqual(await completeStuckPromotion(supabase, gradArgs(mail, room)), { completed: false, riderId: GRADUATE, reason: "pending_release" });
  assert.equal((await db.query("SELECT count(*)::int AS n FROM auctions WHERE rider_id = $1", [GRADUATE])).rows[0].n, 0);
  assert.equal(await stillRides(db, GRADUATE), true);
  assert.deepEqual(mail.sent, []);
});

test("akademi: uden for et loeb i gang slippes han straks, som foer", async (t) => {
  const db = await database(t);
  const mail = mailbox();
  await graduate(db, "pending");
  await db.query("DELETE FROM race_entries WHERE rider_id = $1", [GRADUATE]);
  assert.deepEqual(await resolveGraduation(client(db), gradArgs(mail, { action: "release" })), { riderId: GRADUATE, action: "released" });
  assert.deepEqual([(await riderRow(db, GRADUATE)).team_id, await releases(db, GRADUATE), mail.sent.length], [null, [], 1]);
});

test("akademi: er han allerede solgt og parkeret, vinder handlen", async (t) => {
  for (const racing of [true, false]) {
    const db = await database(t);
    const supabase = client(db);
    await graduate(db, "pending");
    await db.query("UPDATE riders SET pending_team_id = $2 WHERE id = $1", [GRADUATE, BUYER]);
    if (!racing) await finishRace(db);
    assert.equal((await resolveGraduation(supabase, gradArgs(mailbox(), { action: "release" }))).action, "skipped");
    assert.equal((await releaseUnsoldGraduate(supabase, gradArgs(mailbox()))).released, false);
    assert.deepEqual(await releases(db, GRADUATE), []);
    await finishRace(db);
    assert.equal(await settleAfterRace(supabase), 1);
    assert.equal((await riderRow(db, GRADUATE)).team_id, BUYER);
  }
});

// ── mange ventende frigivelser ────────────────────────────────────────────────

test("mange ventende frigivelser: navnene slaas op i bidder, og et fejlet navneopslag stopper ingen frigivelse", async (t) => {
  quiet(t);
  const db = await database(t);
  const many = Array.from({ length: 120 }, (_, i) => id(9000 + i));
  await db.exec(many.map((r) => `INSERT INTO riders(id, team_id, firstname, lastname) VALUES ('${r}', '${TEAM}', 'Test', 'M${r.slice(-3)}');
    INSERT INTO pending_rider_releases(rider_id, team_id, race_id, fee) VALUES ('${r}', '${TEAM}', '${TOUR}', 0);`).join("\n"));
  await finishRace(db);
  const sizes = [];
  const watched = client(db, {
    fail: (op) => {
      if (op.action === "select" && op.table === "riders") for (const p of op.params) if (String(p).startsWith("{")) sizes.push(String(p).split(",").length);
      return false;
    },
  });
  await db.query("UPDATE races SET stages_completed = 1 WHERE id = $1", [OTHER_TOUR]);
  await db.query("INSERT INTO race_entries SELECT $1, id, team_id FROM riders WHERE id = ANY($2::uuid[])", [OTHER_TOUR, `{${many.slice(0, 1).join(",")}}`]);
  const names = [];
  const notifyTeamOwner = async (_team, _type, _title, _message, _rider, metadata) => { names.push(metadata.messageParams.rider); };
  const first = await executePendingReleasesForRace(watched, RACE, { now: FINISHED, notifyTeamOwner });
  assert.deepEqual([first.executed, first.failed], [119, 0]);
  assert.ok(sizes.length >= 2 && Math.max(...sizes) <= 100, `bidder: ${sizes}`);
  assert.ok(names.every((n) => /^Test M\d+$/.test(n)), "alle beskeder har rytterens navn");

  // En forbigaaende fejl: genopslaget redder navnet. En varig fejl: frigivet uden navn.
  await db.query("UPDATE pending_rider_releases SET race_id = $1 WHERE status = 'pending'", [OTHER_TOUR]);
  await finishRace(db, OTHER_TOUR);
  const spare = id(9500);
  await db.query("INSERT INTO riders(id, team_id, firstname, lastname) VALUES ($1, $2, 'Test', 'M500')", [spare, TEAM]);
  await db.query("INSERT INTO pending_rider_releases(rider_id, team_id, race_id, fee) VALUES ($1, $2, $3, 0)", [spare, TEAM, TOUR]);
  let lookups = 0;
  const hiccup = client(db, { fail: (op) => op.action === "select" && op.table === "riders" && (lookups += 1) === 1 });
  assert.equal((await executePendingReleasesForRace(hiccup, RACE, { now: FINISHED, notifyTeamOwner })).executed, 1);
  assert.equal(names.at(-1), "Test M500");
  const blind = client(db, { fail: (op) => op.action === "select" && op.table === "riders" });
  const last = await runPendingReleaseHealSweep(blind, { now: FINISHED, notifyTeamOwner });
  assert.deepEqual([last.executed, last.failed], [1, 0], "navnet bruges kun i beskeden");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM riders WHERE id = ANY($1::uuid[]) AND team_id IS NOT NULL", [`{${many.join(",")}}`])).rows[0].n, 0);
});

test("oprykning i skiftet: en ventende rytter springes over, saa vagten ikke standser hele skiftet", async (t) => {
  const db = await database(t);
  const supabase = client(db);
  // Begge er for gamle til U23 i den nye saeson; kun den ene venter paa sin frigivelse.
  await db.exec(`INSERT INTO riders(id, team_id, birthdate, contract_end_season, squad) VALUES ('${YOUTH}', '${TEAM}', '2004-03-01', 9, 'u23');
    UPDATE riders SET squad = 'u23' WHERE id = '${EXPIRED}';`);
  await expiry(supabase, mailbox());
  await assert.rejects(db.query("UPDATE riders SET squad = 'senior' WHERE id = $1", [EXPIRED]), /rider_pending_release_8153/);
  let moves = null;
  const capture = { from: supabase.from, rpc: async (_name, args) => { moves = args.p_moves; return { data: [], error: null }; } };
  await promoteSeasonSquads({ supabase: capture, seasonId: SEASON, seasonNumber: SEASON_NUMBER, transitionAtIso: CUTOVER.toISOString() });
  assert.deepEqual(moves.map((m) => m.rider_id), [YOUTH]);
});
