// #9950 · Hele årsmødets forløb mod en ægte Postgres (PGlite) med de rigtige migrationer:
// sæsonskiftet foreslår planen, skiftet sker, planen læses igen, fokus skiftes frem og
// tilbage, og planen underskrives. Målene skal være første forslags. Alle tal er opdigtede.
import assert from "node:assert/strict";
import test from "node:test";

import { advanceMandateAtSeasonEnd } from "./boardMandateEngine.js";
import { buildBoardMeetingPayload, regenerateMandateFocus, signMandate } from "./boardMandateMeeting.js";
import { createTestDb, RACE_HUB_SCHEMA_FILES } from "./testdb/createTestDb.js";
import { pgSupabase } from "./testdb/pgSupabase.ts";
import { addProdShape } from "./testdb/prodShape.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const S7 = id(7);
const S8 = id(8);
const TEAM = id(101);
// To hold magen til, som var på et andet fokus i sæson 7. Deres første forslag er facit
// for, hvad sæsonskiftet selv foreslår for det fokus.
const REFERENCE = { youth_development: id(102), star_signing: id(103) };
const TEAMS = { [TEAM]: "balanced", ...Object.fromEntries(Object.entries(REFERENCE).map(([focus, team]) => [team, focus])) };
const SEASON_END = new Date("2026-12-26T20:00:00Z");
const MEETING = new Date("2026-12-27T12:00:00Z");
const MIGRATIONS = [
  "2026-05-05-board-members.sql",
  "2026-06-18-board-satisfaction-events.sql",
  "2026-08-18-3514-mandate-model.sql",
  "2026-09-02-4578-board-satisfaction-events-goal-states.sql",
  "2026-09-03-4557-board-mandates-proposed.sql",
];

let shared;
test.after(async () => (await shared)?.close());

async function schema() {
  const db = await createTestDb({ files: [...RACE_HUB_SCHEMA_FILES, ...MIGRATIONS] });
  await addProdShape(db);
  await db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS board_mandates_one_active_per_team ON board_mandates (team_id) WHERE status = 'active';
    CREATE UNIQUE INDEX IF NOT EXISTS board_profiles_team_plan_test ON board_profiles (team_id, plan_type);
    INSERT INTO app_config (key, value) VALUES ('board_mandate_model_enabled', '"on"')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  `);
  return db;
}

/** Sæson 7 er kørt færdig, og holdene har en underskrevet plan for den. */
async function finishedSeason({ rank, division }) {
  const db = await (shared ??= schema());
  await db.exec(`
    TRUNCATE seasons, teams CASCADE;
    INSERT INTO seasons (id, number, status) VALUES ('${id(6)}', 6, 'completed'), ('${S7}', 7, 'active'), ('${S8}', 8, 'upcoming');
  `);
  for (const [team, focus] of Object.entries(TEAMS)) {
    await db.query("INSERT INTO teams (id, name, division, balance, sponsor_income) VALUES ($1, $2, $3, 0, 100)", [team, `Hold ${team.slice(-3)}`, division]);
    await db.query("INSERT INTO board_relations (team_id, confidence) VALUES ($1, 60)", [team]);
    await db.query(
      `INSERT INTO season_standings (season_id, team_id, division, rank_in_division, races_completed, updated_at)
       VALUES ($1, $3, $4, 1, 20, '2026-11-28'), ($2, $3, $4, $5, 20, '2026-12-25')`,
      [id(6), S7, team, division, rank],
    );
    await db.query("INSERT INTO board_mandates (team_id, season_id, season_number, status, focus) VALUES ($1, $2, 7, 'active', $3)", [team, S7, focus]);
  }
  return db;
}

/** Første forslag: sæsonslut med holdets række og slutstilling, som de står i databasen. */
async function proposeAtSeasonEnd(db) {
  const supabase = pgSupabase(db);
  for (const teamId of Object.keys(TEAMS)) {
    const { data: team } = await supabase.from("teams").select("*").eq("id", teamId).single();
    const { data: standing } = await supabase.from("season_standings").select("*").eq("team_id", teamId).eq("season_id", S7).single();
    const result = await advanceMandateAtSeasonEnd(supabase, {
      teamId, seasonId: S7, currentSeasonNumber: 7, team, riders: [], standing, now: SEASON_END,
    });
    assert.ok(result.proposal.mandate_id);
  }
}

/** Skiftet: holdene flyttes, sæson 8 går i gang, og dens stilling er den nyeste. */
async function openSeasonEight(db, { division, rank }) {
  await db.exec(`UPDATE seasons SET status = CASE number WHEN 8 THEN 'active' ELSE 'completed' END; UPDATE teams SET division = ${division};`);
  await db.query(
    `INSERT INTO season_standings (season_id, team_id, division, rank_in_division, races_completed, updated_at)
     SELECT $1, id, $2, $3, 0, '2026-12-27' FROM teams`,
    [S8, division, rank],
  );
}

const plan = async (db, team = TEAM) => (await db.query(
  "SELECT * FROM board_mandates WHERE team_id = $1 AND season_id = $2", [team, S8],
)).rows[0];

for (const [name, { rank, from, to, newRank = null }] of Object.entries({
  "samme division, tom ny stilling": { rank: 13, from: 3, to: 3 },
  "samme division, placeret i den nye sæson": { rank: 2, from: 3, to: 3, newRank: 9 },
  oprykker: { rank: 4, from: 2, to: 1 },
  nedrykker: { rank: 4, from: 1, to: 2 },
})) {
  for (const oldPlan of [false, true]) {
    const label = `${name}, ${oldPlan ? "gammel plan uden goal_basis" : "ny plan"}`;

    /** Frem til årsmødet er åbent i sæson 8. */
    const openMeeting = async () => {
      const db = await finishedSeason({ rank, division: from });
      await proposeAtSeasonEnd(db);
      if (oldPlan) await db.exec("UPDATE board_mandates SET source = source - 'goal_basis'");
      const first = await plan(db);
      assert.equal(first.status, "proposed");
      assert.ok(first.goals.some((goal) => goal.type === "top_n_finish"));
      await openSeasonEight(db, { division: to, rank: newRank });
      return { db, first };
    };
    const assertBasis = (row) => assert.deepEqual(
      row.source.goal_basis,
      oldPlan ? undefined : { season_id: S7, division: from, rank_in_division: rank },
    );

    test(`${label}: genlæst, fokus frem og tilbage og underskrevet giver første forslags mål`, async () => {
      const { db, first } = await openMeeting();
      // Hvert skridt har sin egen klient: kun det, databasen har gemt, følger med videre.
      const reopened = await buildBoardMeetingPayload({ supabase: pgSupabase(db), teamId: TEAM });
      assert.equal(reopened.mandate.id, first.id);

      for (const [focus, reference] of Object.entries(REFERENCE)) {
        await regenerateMandateFocus(pgSupabase(db), { teamId: TEAM, focus });
        const changed = await plan(db);
        assert.equal(changed.focus, focus);
        assert.deepEqual(changed.goals, (await plan(db, reference)).goals, focus);
      }
      await regenerateMandateFocus(pgSupabase(db), { teamId: TEAM, focus: "balanced" });
      assert.deepEqual((await plan(db)).goals, first.goals);

      await signMandate(pgSupabase(db), { teamId: TEAM, mandateId: first.id, now: MEETING });
      const signed = await plan(db);
      assert.equal(signed.status, "active");
      assert.deepEqual(signed.goals, first.goals);
      assertBasis(signed);
      // Den plan, motoren dømmer på, har de samme mål.
      const { rows } = await db.query("SELECT current_goals FROM board_profiles WHERE team_id = $1 AND plan_type = '1yr'", [TEAM]);
      assert.deepEqual(rows.map((row) => row.current_goals), [first.goals]);
    });

    test(`${label}: nyt fokus direkte i underskriften giver sæsonskiftets mål for det fokus`, async () => {
      const { db, first } = await openMeeting();
      await signMandate(pgSupabase(db), { teamId: TEAM, mandateId: first.id, focus: "star_signing", now: MEETING });
      const signed = await plan(db);
      assert.equal(signed.status, "active");
      assert.deepEqual(signed.goals, (await plan(db, REFERENCE.star_signing)).goals);
      assertBasis(signed);
    });
  }
}
