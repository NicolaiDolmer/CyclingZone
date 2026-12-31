import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

import { acceptBonusOffer } from "./boardBonusOfferAccept.js";
import {
  declineBonusOffer,
  evaluateAndApplyConsequences,
  expireSeasonScopedConsequences,
  stampUnscopedBonusOffers,
} from "./boardConsequences.js";
import { BOARD_IDENTITY_RIDER_SELECT } from "./boardConstants.js";
import { calculateBoardPerformance } from "./boardEvaluation.js";
import { parseBoardGoals } from "./boardGoals.js";
import { signMandate } from "./boardMandateMeeting.js";
import { buildBoardRoomPayload } from "./boardRoom.js";
import { createPgFixtureClient } from "./testdb/createPgFixtureClient.js";

// #9702 · Hele accept-forløbet og årsmødets underskrift mod en ægte Postgres
// (PGlite) med den rigtige SQL for sæsonslut, saldo, tilbud og mandater.
// Ejer 22/12: et bonusmål må ikke kunne tælle uden at kunne ses, og et tilbud
// afvises uden udbetaling, når dets sæson er dømt.

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TEAM = id(101);
const BOARD = id(201);
const S6 = id(6);
const S7 = id(7);
const ACTOR = id(900);
const MANDATE_6 = id(306);
const MANDATE_7 = id(307);
const BEFORE = "2026-01-01T12:00:00.000Z";
const NOW = new Date("2026-01-02T12:00:00Z");
const START_BALANCE = 500_000;
const GOALS = [{ type: "top_n_finish", target: 6 }, { type: "min_riders", target: 9 }];

const sql = (name) => readFile(new URL(`../../database/${name}`, import.meta.url), "utf8");

// Den rigtige saldofunktion og de to opslag, den altid laver. Resten af
// migrationen handler om auktioner og bruges kun ved udgifter.
async function balanceFunction() {
  const source = await sql("2026-12-20-9390-auction-no-fall.sql");
  return [
    ["is_deferrable_charge_9390", "$$;"],
    ["auction_no_fall_9390_on", "$$;"],
    ["increment_balance_with_audit", "$function$;"],
  ].map(([name, end]) => {
    const start = source.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf(end, start) + end.length);
  }).join("\n");
}

// Skiftets egen kvittering og den funktion, serveren læser den med.
async function cutoverReceipt() {
  const source = await sql("2026-12-08-9302-season-cutover.sql");
  const start = source.indexOf("CREATE TABLE IF NOT EXISTS public.season_cutover_readiness");
  const end = source.indexOf("-- Condition changes and the completion receipt");
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}

let shared;
test.after(async () => (await shared)?.close());

// Skemaet bygges én gang; hver prøve begynder med tomme tabeller.
async function schema() {
  const riderColumns = BOARD_IDENTITY_RIDER_SELECT.split(",").map((c) => c.trim()).filter((c) => c !== "team_id");
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
    CREATE TABLE seasons (id uuid PRIMARY KEY, number integer UNIQUE NOT NULL, status text NOT NULL, start_date date);
    CREATE TABLE app_config (key text PRIMARY KEY, value jsonb, description text);
    CREATE TABLE teams (
      id uuid PRIMARY KEY, user_id uuid, balance bigint NOT NULL, sponsor_income integer, team_dna_key text,
      season_1_identity_basis jsonb, division integer, created_at timestamptz,
      consecutive_low_satisfaction_expirations integer DEFAULT 0
    );
    CREATE TABLE riders (team_id uuid, ${riderColumns.map((c) => `${c} text`).join(", ")});
    CREATE TABLE loans (id uuid, team_id uuid, status text, amount_remaining bigint);
    CREATE TABLE season_standings (
      id uuid, season_id uuid, team_id uuid, division integer, rank_in_division integer, stage_wins integer,
      gc_wins integer, total_points integer, league_division_id uuid, updated_at timestamptz
    );
    CREATE TABLE team_board_members (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid, archetype_key text,
      selection_kind text, alignment_score integer, is_chairman boolean
    );
    CREATE TABLE board_profiles (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid NOT NULL REFERENCES teams, plan_type text, focus text,
      satisfaction integer CHECK (satisfaction BETWEEN 0 AND 100), budget_modifier double precision,
      current_goals jsonb, season_id uuid, negotiation_status text, negotiated_at timestamptz,
      plan_start_season_number integer, plan_end_season_number integer, seasons_completed integer,
      cumulative_stage_wins integer, cumulative_gc_wins integer, plan_start_balance bigint,
      plan_start_sponsor_income integer, tradeoff_active_until_season_id uuid, tradeoff_payload jsonb,
      major_pivot_used_at timestamptz, updated_at timestamptz NOT NULL, UNIQUE (team_id, plan_type)
    );
    CREATE TABLE board_plan_snapshots (
      team_id uuid, board_id uuid, season_id uuid, season_number integer, season_within_plan integer,
      stage_wins integer, gc_wins integer, division_rank integer, satisfaction_delta integer,
      goals_met integer, goals_total integer, u25_stat_sum integer, u25_count integer, UNIQUE (board_id, season_id)
    );
    CREATE TABLE board_satisfaction_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), board_id uuid NOT NULL REFERENCES board_profiles,
      team_id uuid NOT NULL, season_id uuid NOT NULL REFERENCES seasons, race_name text,
      satisfaction_before integer NOT NULL, satisfaction_after integer NOT NULL, satisfaction_delta integer NOT NULL,
      goals_met integer NOT NULL, goals_total integer NOT NULL, reason_category text, goal_states jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE finance_transactions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid NOT NULL, type text NOT NULL, amount bigint NOT NULL,
      description text, season_id uuid, race_id uuid, related_loan_id uuid, actor_type text, actor_id uuid,
      source_path text, reason_code text, before_balance bigint, after_balance bigint, related_entity_type text,
      related_entity_id uuid, idempotency_key text, metadata jsonb
    );
    CREATE UNIQUE INDEX uniq_finance_idempotency_key ON finance_transactions(idempotency_key) WHERE idempotency_key IS NOT NULL;
  `);
  for (const file of [
    "2026-05-05-board-consequences.sql",
    "2026-08-18-3514-mandate-model.sql",
    "2026-12-08-9302-board-season-end.sql",
  ]) await db.exec(await sql(file));
  await db.exec(await balanceFunction());
  await db.exec(await cutoverReceipt());
  await db.exec(`
    CREATE UNIQUE INDEX board_mandates_one_active_per_team ON board_mandates (team_id) WHERE status = 'active';
    UPDATE app_config SET value = '"on"' WHERE key = 'board_mandate_model_enabled';
  `);
  return db;
}

async function world({ mandates = true } = {}) {
  const db = await (shared ??= schema());
  const { rows } = await db.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'app_config'",
  );
  await db.exec(`
    TRUNCATE ${rows.map((r) => r.tablename).join(", ")} CASCADE;
    INSERT INTO seasons VALUES ('${S6}', 6, 'active'), ('${S7}', 7, 'upcoming');
    INSERT INTO teams (id, balance, sponsor_income, division) VALUES ('${TEAM}', ${START_BALANCE}, 100, 3);
    INSERT INTO team_board_members (team_id, archetype_key, selection_kind, alignment_score, is_chairman)
      VALUES ('${TEAM}', 'pragmatikeren', 'identity', 50, true);
    INSERT INTO board_relations (team_id, confidence) VALUES ('${TEAM}', 80);
  `);
  await db.query(
    `INSERT INTO board_profiles (id, team_id, plan_type, focus, satisfaction, budget_modifier, current_goals,
       negotiation_status, plan_start_season_number, plan_end_season_number, seasons_completed,
       cumulative_stage_wins, cumulative_gc_wins, updated_at)
     VALUES ($1, $2, '1yr', 'balanced', 90, 1, $3, 'completed', 6, 6, 0, 0, 0, $4)`,
    [BOARD, TEAM, JSON.stringify(GOALS), BEFORE],
  );
  if (mandates) await addMandate(db, { mandateId: MANDATE_6, seasonId: S6, number: 6, status: "active" });

  // `before` lader en prøve køre noget præcis før en bestemt læsning/skrivning.
  const hooks = { before: null };
  const client = createPgFixtureClient(db, {
    rpcQueries: {
      increment_balance_with_audit: (p) => [
        "SELECT public.increment_balance_with_audit($1, $2, $3) AS result",
        [p.p_team_id, p.p_delta, JSON.stringify(p.p_finance_payload)],
      ],
      read_season_cutover_preparation: (p) => [
        "SELECT to_jsonb(receipt) AS result FROM public.read_season_cutover_preparation($1, $2) AS receipt",
        [p.p_from_season_id, p.p_to_season_id],
      ],
    },
  });
  const supabase = {
    rpc: client.rpc,
    from(table) {
      const query = client.from(table);
      let operation = "select";
      let payload = null;
      const update = query.update.bind(query);
      query.update = (values) => { operation = "update"; payload = values; return update(values); };
      // Boardrooms filter på kvitteringer; den fælles klient kender det ikke.
      const or = query.or.bind(query);
      query.or = (value) => (value === "mandate_id.not.is.null,milestone_id.not.is.null" ? query : or(value));
      const run = query.then.bind(query);
      query.then = async (resolve, reject) => {
        try {
          await hooks.before?.({ table, operation, payload });
        } catch (error) {
          return reject(error);
        }
        return run(resolve, reject);
      };
      query.upsert = (row, { onConflict }) => ({
        select: () => ({
          single: async () => {
            await hooks.before?.({ table, operation: "upsert", payload: row });
            const keys = Object.keys(row);
            const { rows } = await db.query(
              `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})
               ON CONFLICT (${onConflict}) DO UPDATE SET ${keys.map((k) => `${k} = EXCLUDED.${k}`).join(", ")} RETURNING id`,
              keys.map((k) => (Array.isArray(row[k]) ? JSON.stringify(row[k]) : row[k])),
            );
            return { data: rows[0], error: null };
          },
        }),
      });
      return query;
    },
  };
  return { db, supabase, hooks };
}

async function addMandate(db, { mandateId, seasonId, number, status }) {
  await db.query(
    `INSERT INTO board_mandates (id, team_id, season_id, season_number, status, focus, goals, proposed_at, signed_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'balanced', $6, $7, $8, $7)`,
    [mandateId, TEAM, seasonId, number, status, JSON.stringify(GOALS), BEFORE, status === "active" ? BEFORE : null],
  );
}

async function makeOffer({ db, supabase }, { nextSeason }) {
  await evaluateAndApplyConsequences({
    supabase, team: { id: TEAM, name: "Hold A", division: 3, riders: [] }, board: { id: BOARD, focus: "balanced" },
    newSatisfaction: 95, goalsMet: 2, goalsTotal: 2, planIsComplete: nextSeason,
    seasonId: S6, seasonNumber: 6, bonusOfferRedeemableNextSeason: nextSeason, now: NOW,
  });
  const { rows } = await db.query("SELECT * FROM board_consequences WHERE layer = 6 AND status = 'active'");
  assert.equal(rows.length, 1);
  return rows[0];
}

// Sæsondommen: den rigtige databasefunktion, og forslaget til årsmødet for sæson 7.
async function judgeSeasonSix({ db }) {
  const { rows } = await db.query("SELECT updated_at FROM board_profiles WHERE id = $1", [BOARD]);
  const result = (await db.query(
    "SELECT public.commit_cutover_board_season_end($1, $2, $3, $4) AS result",
    [S6, rows[0].updated_at, JSON.stringify({
      team_id: TEAM, board_id: BOARD, season_id: S6, season_number: 6, season_within_plan: 1,
      stage_wins: 1, gc_wins: 0, division_rank: 1, satisfaction_delta: 5, goals_met: 2, goals_total: 2,
      u25_stat_sum: 0, u25_count: 0,
    }), JSON.stringify({
      satisfaction: 95, budget_modifier: 1, negotiation_status: "pending", seasons_completed: 0,
      cumulative_stage_wins: 0, cumulative_gc_wins: 0, plan_start_season_number: 7, plan_end_season_number: 7,
      updated_at: NOW.toISOString(),
    })],
  )).rows[0].result;
  assert.equal(result, "applied");
  await db.query("UPDATE board_mandates SET status = 'completed' WHERE status = 'active'");
  await addMandate(db, { mandateId: MANDATE_7, seasonId: S7, number: 7, status: "proposed" });
}

async function openSeasonSeven({ db, supabase }) {
  await expireSeasonScopedConsequences(supabase, S6);
  await stampUnscopedBonusOffers(supabase, S7, { fromSeasonId: S6 });
  await db.query("UPDATE seasons SET status = CASE number WHEN 6 THEN 'completed' ELSE 'active' END");
}

const accept = ({ supabase }, offer) => acceptBonusOffer({ supabase, teamId: TEAM, offerId: offer.id, actorId: ACTOR });
const sign = ({ supabase }, options = {}) => signMandate(supabase, { teamId: TEAM, mandateId: MANDATE_7, now: NOW, ...options });

async function snapshot({ db }) {
  const read = async (query) => (await db.query(query)).rows;
  return {
    teams: await read("SELECT id, balance FROM teams"),
    finance: await read("SELECT * FROM finance_transactions ORDER BY id"),
    offers: await read("SELECT * FROM board_consequences ORDER BY id"),
    plans: await read("SELECT * FROM board_profiles ORDER BY id"),
    mandates: await read("SELECT * FROM board_mandates ORDER BY id"),
  };
}

async function paidOnce({ db }, offer) {
  const { rows } = await db.query("SELECT amount::int AS amount, idempotency_key FROM finance_transactions");
  assert.deepEqual(rows, [{ amount: offer.severity, idempotency_key: `board_bonus_offer:${offer.id}` }]);
  const balance = (await db.query("SELECT balance::int AS balance FROM teams")).rows[0].balance;
  assert.equal(balance, START_BALANCE + offer.severity);
}

// Det, der dømmes (planen), og det, spilleren ser (mandatet), for én sæson.
async function judgedAndShown({ db }, number) {
  const board = (await db.query("SELECT * FROM board_profiles WHERE plan_type = '1yr'")).rows[0];
  const judged = calculateBoardPerformance({
    board, standing: { rank_in_division: 1, division: 3, stage_wins: 0, gc_wins: 0 },
    team: { division: 3, riders: [] }, context: { seasonNumber: number },
  }).goals.filter((g) => g.source === "bonus_offer").map((g) => g.bonus_offer_id);
  const mandate = (await db.query("SELECT goals FROM board_mandates WHERE season_number = $1", [number])).rows[0];
  const shown = parseBoardGoals(mandate?.goals ?? []).filter((g) => g.source === "bonus_offer").map((g) => g.bonus_offer_id);
  return { judged, shown };
}

test("#9702 accept før dommen: målet tæller og ses i sæson 6, og følger ikke med til sæson 7", async () => {
  const w = await world();
  const offer = await makeOffer(w, { nextSeason: false });
  assert.equal((await accept(w, offer)).ok, true);
  await paidOnce(w, offer);
  assert.deepEqual(await judgedAndShown(w, 6), { judged: [offer.id], shown: [offer.id] });
  await judgeSeasonSix(w);
  await openSeasonSeven(w);
  await sign(w);
  assert.deepEqual(await judgedAndShown(w, 7), { judged: [], shown: [] });
  await paidOnce(w, offer);
});

for (const [name, options, opened] of [
  ["manageren skriver under", {}, true],
  ["bestyrelsen skriver selv under", { engineWrite: true, signedVia: "auto_accept" }, true],
  ["manageren skifter fokus i underskriften", { focus: "youth_development" }, true],
  ["sæson 6 står stadig som aktiv", {}, false],
]) {
  test(`#9702 accept mellem dom og årsmøde (${name}): målet tæller og ses præcis én gang`, async () => {
    const w = await world();
    await judgeSeasonSix(w);
    const offer = await makeOffer(w, { nextSeason: true });
    if (opened) await openSeasonSeven(w);
    assert.equal((await accept(w, offer)).ok, true);
    const payload = await sign(w, options);
    if (opened) {
      assert.equal(payload.mandate.goals.filter((g) => g.isBonus).length, 1, "målrækken står i Boardroom med Bonus-mærkat");
    }
    assert.deepEqual(await judgedAndShown(w, 7), { judged: [offer.id], shown: [offer.id] });
    await sign(w, options);
    assert.deepEqual(await judgedAndShown(w, 7), { judged: [offer.id], shown: [offer.id] }, "gentaget tryk");
    await paidOnce(w, offer);
  });
}

for (const [name, options] of [["manageren", {}], ["bestyrelsen selv", { engineWrite: true, signedVia: "auto_accept" }]]) {
  test(`#10017 ${name} skriver under: gamle bonusmål uden sæson følger ikke med, sæsonens eget gør`, async () => {
    const w = await world();
    const old = await makeOffer(w, { nextSeason: false });
    await judgeSeasonSix(w);
    await openSeasonSeven(w);
    await w.db.query("UPDATE board_consequences SET status = 'expired' WHERE id = $1", [old.id]);
    const offer = { id: "00000000-0000-4000-8000-000000000777" };
    await w.db.query(`INSERT INTO board_consequences SELECT (jsonb_populate_record(c, $2::jsonb)).*
      FROM board_consequences c WHERE c.id = $1`, [old.id, JSON.stringify({ ...offer, status: "accepted", expires_at_season_id: S7 })]);
    const goal = { type: "signature_rider", target: 1, source: "bonus_offer", baseline: 0 };
    const goals = [
      { type: "min_riders", target: 9 },
      goal, { ...goal, bonus_offer_id: old.id }, { ...goal, bonus_offer_id: "00000000-0000-4000-8000-00000000dead" },
      { ...goal, bonus_offer_id: offer.id },
    ];
    await w.db.query("UPDATE board_profiles SET current_goals = $1 WHERE id = $2", [JSON.stringify(goals), BOARD]);
    const payload = await sign(w, options);
    assert.equal(payload.mandate.goals.filter((g) => g.isBonus).length, 1);
    assert.deepEqual(await judgedAndShown(w, 7), { judged: [offer.id], shown: [offer.id] });
  });
}

test("#9744 to aktive sæsoner midt i skiftet: tilbuddet udbetales og bogføres i den nye sæson", async () => {
  const w = await world();
  await judgeSeasonSix(w);
  const offer = await makeOffer(w, { nextSeason: true });
  await w.db.query("UPDATE seasons SET status = 'active'");

  assert.equal((await accept(w, offer)).status, 200);

  await paidOnce(w, offer);
  const { rows } = await w.db.query("SELECT season_id FROM finance_transactions");
  assert.equal(rows[0].season_id, S7);
});

test("#9744 mens sæsonen skifter, vises tilbuddet ikke, og et svar fra en gammel fane ændrer intet", async () => {
  const w = await world();
  const { db, supabase } = w;
  const shown = async () => (await buildBoardRoomPayload({ supabase, teamId: TEAM })).bonusOffer;
  const answer = (action) => action({ supabase, teamId: TEAM, offerId: offer.id });
  await judgeSeasonSix(w);
  const offer = await makeOffer(w, { nextSeason: true });
  assert.equal((await shown())?.id, offer.id, "før skiftet");

  await db.query("INSERT INTO season_cutover_readiness (from_season_id, to_season_id) VALUES ($1, $2)", [S6, S7]);
  const before = await snapshot(w);
  assert.equal(await shown(), null, "under skiftet");
  assert.equal((await answer(acceptBonusOffer)).status, 409);
  assert.deepEqual(await answer(declineBonusOffer), { ok: false, code: "season_switching" });
  assert.deepEqual(await snapshot(w), before);

  await db.query("UPDATE season_cutover_readiness SET opened_at = $1", [NOW.toISOString()]);
  await openSeasonSeven(w);
  assert.equal((await shown())?.id, offer.id, "sæson 7 er åben");
  assert.equal((await answer(acceptBonusOffer)).status, 200);
  await paidOnce(w, offer);
});

for (const answer of ["accepted", "declined"]) {
  test(`#9744 tilbud ${answer} lige før skiftet: holdet får ikke et tilbud mere i sæson 7`, async () => {
    const w = await world();
    await w.db.query("UPDATE seasons SET start_date = '2026-01-01' WHERE number = 6");
    // Et tilbud fra skiftet før, afgjort uden stempel. Det skal stå urørt.
    const older = id(701);
    await w.db.query(
      `INSERT INTO board_consequences (id, team_id, source_board_id, layer, severity, status, payload, created_at)
       VALUES ($1, $2, $3, 6, 1, 'accepted', '{}', '2025-12-31T18:00:00Z')`,
      [older, TEAM, BOARD],
    );
    await judgeSeasonSix(w);
    const offer = await makeOffer(w, { nextSeason: true });
    await w.db.query("UPDATE board_consequences SET created_at = $2 WHERE id = $1", [offer.id, NOW.toISOString()]);
    if (answer === "accepted") assert.equal((await accept(w, offer)).ok, true);
    else assert.equal((await declineBonusOffer({ supabase: w.supabase, teamId: TEAM, offerId: offer.id })).ok, true);

    await openSeasonSeven(w);
    const later = await evaluateAndApplyConsequences({
      supabase: w.supabase, team: { id: TEAM, name: "Hold A", division: 3, riders: [] }, board: { id: BOARD, focus: "balanced" },
      newSatisfaction: 95, goalsMet: 2, goalsTotal: 2, planIsComplete: false, seasonId: S7, seasonNumber: 7, now: NOW,
    });

    assert.ok(later.skipped.some((row) => row.layer === 6 && row.reason === "already_offered_this_season"));
    const { rows } = await w.db.query("SELECT id, status, expires_at_season_id FROM board_consequences WHERE layer = 6 ORDER BY created_at");
    assert.deepEqual(rows, [
      { id: older, status: "accepted", expires_at_season_id: null },
      { id: offer.id, status: answer, expires_at_season_id: S7 },
    ]);
  });
}

test("#9702 accept efter årsmødet: målet tæller og ses præcis én gang", async () => {
  const w = await world();
  await judgeSeasonSix(w);
  const offer = await makeOffer(w, { nextSeason: true });
  await openSeasonSeven(w);
  await sign(w);
  assert.equal((await accept(w, offer)).ok, true);
  assert.deepEqual(await judgedAndShown(w, 7), { judged: [offer.id], shown: [offer.id] });
  await paidOnce(w, offer);
});

for (const [name, run] of [
  ["efter hinanden", async (w, offer) => [await accept(w, offer), await accept(w, offer)]],
  ["samtidigt", async (w, offer) => Promise.all([accept(w, offer), accept(w, offer)])],
]) {
  test(`#9702 dobbelt accept ${name}: én udbetaling og ét mål`, async () => {
    const w = await world();
    await judgeSeasonSix(w);
    const offer = await makeOffer(w, { nextSeason: true });
    await openSeasonSeven(w);
    const results = await run(w, offer);
    assert.ok(results.some((r) => r.ok));
    await sign(w);
    await paidOnce(w, offer);
    assert.deepEqual(await judgedAndShown(w, 7), { judged: [offer.id], shown: [offer.id] });
  });
}

test("#9702 hold uden aftale: målet venter på planen og ses, når den første aftale underskrives", async () => {
  const w = await world({ mandates: false });
  const offer = await makeOffer(w, { nextSeason: false });
  assert.equal((await accept(w, offer)).ok, true);
  await paidOnce(w, offer);
  await addMandate(w.db, { mandateId: MANDATE_6, seasonId: S6, number: 6, status: "proposed" });
  await sign(w, { mandateId: MANDATE_6 });
  assert.deepEqual(await judgedAndShown(w, 6), { judged: [offer.id], shown: [offer.id] });
});

for (const [name, open] of [
  ["sæsonen står stadig som aktiv", false],
  ["sæson 7 er åbnet, og tilbuddet er ikke udløbet endnu", true],
]) {
  test(`#9702 tilbud for en dømt sæson afvises uden udbetaling og uden skrivninger (${name})`, async () => {
    const w = await world();
    const offer = await makeOffer(w, { nextSeason: false });
    await judgeSeasonSix(w);
    if (open) await w.db.query("UPDATE seasons SET status = CASE number WHEN 6 THEN 'completed' ELSE 'active' END");
    const before = await snapshot(w);
    const result = await accept(w, offer);
    assert.equal(result.status, 409);
    assert.equal(result.body.errorCode, "board_bonus_offer_season_ended");
    assert.deepEqual(await snapshot(w), before);
  });
}

test("#9702 en lukket sæson afvises, også for et hold uden plan-snapshot", async () => {
  const w = await world();
  const offer = await makeOffer(w, { nextSeason: false });
  await w.db.query("UPDATE seasons SET status = 'completed' WHERE number = 6");
  const before = await snapshot(w);
  assert.equal((await accept(w, offer)).status, 409);
  assert.deepEqual(await snapshot(w), before);
});

test("#9702 kan dommen ikke slås op, udbetales intet", async (t) => {
  const w = await world();
  const offer = await makeOffer(w, { nextSeason: false });
  await w.db.exec("ALTER TABLE board_plan_snapshots RENAME TO board_plan_snapshots_gone");
  t.after(() => w.db.exec("ALTER TABLE board_plan_snapshots_gone RENAME TO board_plan_snapshots"));
  const before = await snapshot(w);
  await assert.rejects(accept(w, offer), /season verdict/);
  assert.deepEqual(await snapshot(w), before);
});

for (const [table, column] of [["teams", "id"], ["seasons", "status"]]) {
  test(`#9702 kan ${table} ikke læses før udbetalingen, ændres intet, og tilbuddet kan prøves igen`, async () => {
    const w = await world();
    const offer = await makeOffer(w, { nextSeason: false });
    const before = await snapshot(w);
    let failed = 0;
    const failure = async () => { failed += 1; return { data: null, error: { message: "read failed" } }; };
    const failing = { single: failure, maybeSingle: failure, order: () => failing, limit: () => failing };
    const supabase = {
      ...w.supabase,
      from(name) {
        const query = w.supabase.from(name);
        if (name !== table) return query;
        const eq = query.eq.bind(query);
        query.eq = (key, value) => (key === column && [TEAM, "active"].includes(value)
          ? failing : eq(key, value));
        return query;
      },
    };
    const result = await accept({ supabase }, offer);
    assert.equal(failed, 1, "den prøvede læsning blev ramt");
    assert.deepEqual([result.status, result.body.errorCode], [500, "board_bonus_credit_failed"]);
    assert.deepEqual(await snapshot(w), before);
    assert.equal((await accept(w, offer)).ok, true);
    await paidOnce(w, offer);
  });
}

test("#9702 et tilbud accepteret før dommen beholder pengene, når der trykkes igen bagefter", async () => {
  const w = await world();
  const offer = await makeOffer(w, { nextSeason: false });
  await accept(w, offer);
  await judgeSeasonSix(w);
  assert.equal((await accept(w, offer)).status, 404);
  await paidOnce(w, offer);
});

// ── Accept, mens årsmødet underskrives ──────────────────────────────────────

const isMandateSign = (c) => c.table === "board_mandates" && c.operation === "update" && c.payload?.status === "active";
const isPlanWrite = (c) => c.table === "board_profiles" && c.operation === "upsert";

for (const [name, point] of [
  ["lige før mandatet bliver aktivt", isMandateSign],
  ["lige før planen skrives", isPlanWrite],
]) {
  test(`#9702 accept ${name}: målet tæller og ses præcis én gang`, async () => {
    const w = await world();
    await judgeSeasonSix(w);
    const offer = await makeOffer(w, { nextSeason: true });
    await openSeasonSeven(w);
    w.hooks.before = async (call) => {
      if (!point(call)) return;
      w.hooks.before = null;
      assert.equal((await accept(w, offer)).ok, true);
    };
    await sign(w);
    assert.equal(w.hooks.before, null, "accept kørte midt i underskriften");
    assert.deepEqual(await judgedAndShown(w, 7), { judged: [offer.id], shown: [offer.id] });
    await paidOnce(w, offer);
  });
}

test("#9702 underskriften bliver færdig mellem acceptens to skrivninger: målet kommer tilbage på planen", async () => {
  const w = await world();
  await judgeSeasonSix(w);
  const offer = await makeOffer(w, { nextSeason: true });
  await openSeasonSeven(w);
  const gate = () => { let open; const opened = new Promise((r) => { open = r; }); return { open, opened }; };
  const signAtPlanWrite = gate();
  const goalOnPlan = gate();
  let signing;
  w.hooks.before = async (call) => {
    if (isPlanWrite(call)) {
      signAtPlanWrite.open();
      await goalOnPlan.opened;
    } else if (signing && call.table === "board_mandates" && call.operation === "update" && call.payload?.goals && !call.payload.status) {
      // Acceptens skrivning til mandatet: lad underskriften blive helt færdig først.
      w.hooks.before = null;
      goalOnPlan.open();
      await signing;
    }
  };
  signing = sign(w);
  await signAtPlanWrite.opened;
  assert.equal((await accept(w, offer)).ok, true);
  await signing;
  assert.deepEqual(await judgedAndShown(w, 7), { judged: [offer.id], shown: [offer.id] });
  await paidOnce(w, offer);
});
