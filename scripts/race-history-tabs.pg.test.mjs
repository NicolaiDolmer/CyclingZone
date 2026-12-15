// #6514 trin 3 · race_history_tabs i et isoleret PostgreSQL (PGlite, i processen,
// intet netvaerk, ingen produktionsdata). Daekker fanernes data og de samme
// kanoniske regler som race_history_summary:
//   * navnet er lighed, aldrig moenster ('%' og '_' laeser ikke alle loeb)
//   * raekker uden baade rider_id og rider_name springes over
//   * udgaver taelles pr. race_id (to udgaver i samme saeson er to)
//   * #7031: ungdomstroejen i U23/junior taeller ikke for holdet
//   * etapesejre kun i etapeloeb, holdnavn fra teams.name med reserve
//   * kun authenticated/service_role maa kalde den
// Koer:
//   node --test scripts/race-history-tabs.pg.test.mjs
// CZ_PGLITE17=<sti til @electric-sql/pglite dist/index.js> vaelger en anden PGlite.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const pgliteUrl = process.env.CZ_PGLITE17
  ? pathToFileURL(process.env.CZ_PGLITE17).href
  : new URL("../backend/node_modules/@electric-sql/pglite/dist/index.js", import.meta.url).href;
const { PGlite } = await import(pgliteUrl);

const MIGRATION = readFileSync(new URL("../database/2026-12-09-6514-race-history-tabs.sql", import.meta.url), "utf8")
  .replace(/^\s*NOTIFY .*$/m, "");

const SCHEMA = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE TABLE public.seasons(id uuid PRIMARY KEY, number int NOT NULL);
CREATE TABLE public.races(id uuid PRIMARY KEY, name text NOT NULL, race_type text, league_division_id int,
  status text, season_id uuid REFERENCES public.seasons, squad text);
CREATE TABLE public.riders(id uuid PRIMARY KEY, firstname text, lastname text, nationality_code text);
CREATE TABLE public.teams(id uuid PRIMARY KEY, name text);
CREATE TABLE public.race_results(id bigserial PRIMARY KEY, race_id uuid REFERENCES public.races, stage_number int,
  result_type text, rank int, rider_id uuid, rider_name text, team_id uuid, team_name text, points_earned int DEFAULT 0);
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated, service_role;
`;

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const S1 = id(1), S2 = id(2);
const D1 = id(11), D2 = id(12), U23 = id(13), ONE_DAY = id(14), PLANNED = id(15);
const ANA = id(21), BO = id(22), GONE = id(23);
const T_A = id(31), T_B = id(32), T_GONE = id(33);

async function setup() {
  const db = new PGlite();
  const v = (await db.query("SHOW server_version")).rows[0].server_version;
  assert.ok(Number.parseInt(v, 10) >= 17, `PGlite skal vaere PostgreSQL 17+, fik ${v}`);
  await db.exec(SCHEMA);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // idempotent
  await db.exec(`
    INSERT INTO public.seasons VALUES ('${S1}', 1), ('${S2}', 2);
    INSERT INTO public.races VALUES
      ('${D1}', 'Giro della Penisola', 'stage_race', 1, 'completed', '${S1}', 'senior'),
      ('${D2}', 'Giro della Penisola', 'stage_race', 2, 'completed', '${S1}', 'senior'),
      ('${U23}', 'Giro della Penisola', 'stage_race', 3, 'completed', '${S2}', 'u23'),
      ('${PLANNED}', 'Giro della Penisola', 'stage_race', 1, 'scheduled', '${S2}', 'senior'),
      ('${ONE_DAY}', 'Giro della Penisola', 'single', 1, 'completed', '${S1}', 'senior');
    INSERT INTO public.riders VALUES ('${ANA}', 'Ana', 'Alto', 'CO'), ('${BO}', 'Bo', 'Berg', 'DK');
    INSERT INTO public.teams VALUES ('${T_A}', 'Team A Now'), ('${T_B}', 'Team B');
    INSERT INTO public.race_results(race_id, stage_number, result_type, rank, rider_id, rider_name, team_id, team_name) VALUES
      -- Division 1 og 2 i samme saeson: Team A vinder begge.
      ('${D1}', NULL, 'gc', 1, '${ANA}', NULL, '${T_A}', 'Team A Then'),
      ('${D2}', NULL, 'gc', 1, '${ANA}', NULL, '${T_A}', 'Team A Then'),
      ('${D1}', NULL, 'team', 1, NULL, NULL, '${T_B}', 'Team B'),
      ('${D1}', 1, 'stage', 1, '${BO}', NULL, '${T_B}', 'Team B'),
      ('${D1}', 2, 'stage', 1, NULL, NULL, '${T_B}', 'Team B'),
      ('${D1}', 3, 'stage', 1, NULL, 'Old Rider', '${T_GONE}', 'Gone Team'),
      ('${D2}', 1, 'stage', 1, '${BO}', NULL, '${T_B}', 'Team B'),
      -- AI-hold uden team_id (de første sæsoner): grupperes på resultatets holdnavn.
      ('${D1}', NULL, 'gc', 2, NULL, 'Ai Rider', NULL, 'AI Squad'),
      ('${D1}', NULL, 'young', 1, NULL, 'Ai Rider', NULL, 'AI Squad'),
      -- Slettet rytter uden navn: springes over i etapevinderne.
      ('${D1}', 4, 'stage', 1, '${GONE}', NULL, '${T_B}', 'Team B'),
      -- U23: ungdomstroejen taeller ikke (#7031), bjergtroejen goer.
      ('${U23}', NULL, 'young', 1, '${BO}', NULL, '${T_B}', 'Team B'),
      ('${U23}', NULL, 'mountain', 1, '${BO}', NULL, '${T_B}', 'Team B'),
      -- Planlagt udgave og endagsloeb af samme navn taeller ikke med type stage_race.
      ('${PLANNED}', NULL, 'gc', 1, '${BO}', NULL, '${T_B}', 'Team B'),
      ('${ONE_DAY}', 1, 'stage', 1, '${BO}', NULL, '${T_B}', 'Team B');
  `);
  return db;
}

async function tabs(db, name, type = "stage_race", pool = null, role = "authenticated") {
  await db.exec(`SET ROLE ${role}`);
  try {
    return (await db.query("SELECT public.race_history_tabs($1, $2, $3) AS s", [name, type, pool])).rows[0].s;
  } finally {
    await db.exec("RESET ROLE");
  }
}

test("#6514 race_history_tabs: etapevindere, hold og kanoniske regler", async (t) => {
  const db = await setup();
  t.after(() => db.close());

  for (const pattern of ["%", "_%", "Giro%"]) {
    const s = await tabs(db, pattern, null, null);
    assert.deepEqual(s, { stageWinners: [], teams: [] }, `${pattern} maa ikke matche`);
  }

  const all = await tabs(db, "giro della penisola");
  // Etapevindere: navnloes raekke springes over, saeson udelades, holdnavnet fra loebet.
  assert.equal(all.stageWinners.length, 3);
  assert.ok(all.stageWinners.every((w) => w.name && !("season" in w)));
  const oldRider = all.stageWinners.find((w) => w.name === "Old Rider");
  assert.equal(oldRider.team, "Gone Team", "holdnavn fra resultatet, naar holdet er vaek");
  assert.equal("riderId" in oldRider, false, "tomme felter udelades");
  assert.deepEqual(new Set(all.stageWinners.map((w) => w.raceId)), new Set([D1, D2]));
  // Holdet har skiftet navn: etapevinderen beholder navnet fra loebet, og mangler det, bruges teams.
  const boTeam = async () => (await tabs(db, "giro della penisola", "stage_race", 2)).stageWinners.map((w) => w.team);
  await db.exec(`UPDATE public.race_results SET team_name = 'Team B Then' WHERE race_id = '${D2}' AND result_type = 'stage'`);
  assert.deepEqual(await boTeam(), ["Team B Then"]);
  await db.exec(`UPDATE public.race_results SET team_name = NULL WHERE race_id = '${D2}' AND result_type = 'stage'`);
  assert.deepEqual(await boTeam(), ["Team B"]);
  await db.exec(`UPDATE public.race_results SET team_name = 'Team B' WHERE race_id = '${D2}' AND result_type = 'stage'`);

  const teamA = all.teams.find((m) => m.teamId === T_A);
  assert.equal(teamA.team, "Team A Now", "nuvaerende holdnavn");
  assert.equal(teamA.wins, 2, "to udgaver i samme saeson er to sejre");
  assert.equal(teamA.editions, 2, "udgaver taelles pr. race_id");
  const teamB = all.teams.find((m) => m.teamId === T_B);
  assert.equal(teamB.stageWins, 4, "holdets etapesejre taeller ogsaa uden rytternavn og for slettede ryttere; endagsloebet er ude");
  assert.equal(teamB.jerseys, 1, "#7031: ungdomstroejen i U23 taeller ikke");
  assert.equal(teamB.teamWins, 1);
  assert.equal(teamB.wins, 0, "planlagt udgave taeller ikke");
  assert.equal(all.teams[0].teamId, T_A, "sorteret efter sejre");
  // AI-hold uden id taeller med via navnet, saa summen af podier gaar op.
  const ai = all.teams.find((m) => m.key === "n:AI Squad");
  assert.ok(ai, "AI-hold uden team_id er med");
  assert.equal(ai.teamId, null);
  assert.equal(ai.team, "AI Squad");
  assert.equal(ai.podiums, 1);
  assert.equal(ai.jerseys, 1);
  assert.equal(all.teams.reduce((n, m) => n + m.podiums, 0), 3, "alle podier taelles");
  assert.equal(new Set(all.teams.map((m) => m.key)).size, all.teams.length, "unik noegle pr. hold");
  assert.deepEqual(await tabs(db, "giro della penisola"), all, "samme raekkefoelge ved nyt kald");

  const d1 = await tabs(db, "Giro della Penisola", "stage_race", 1);
  assert.equal(d1.stageWinners.length, 2);
  assert.equal(d1.teams.find((m) => m.teamId === T_A).wins, 1);

  await assert.rejects(tabs(db, "Giro della Penisola", null, null, "anon"), /permission denied/);
});
