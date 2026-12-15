// #6514 · race_history_summary i et isoleret PostgreSQL 17 (PGlite, i processen,
// intet netvaerk, ingen produktionsdata). Daekker review-fundene 9/12:
//   1. p_name er lighed, aldrig moenster ('%' og '_' laeser ikke alle loeb)
//   2. raekker uden baade rider_id og rider_name giver ingen NULL-noegle/dublet
//   3. to udgaver i samme saeson (hver sin division, p_pool NULL) taeller som to
// SQL'en bruger kun PG17-syntaks; backendens PGlite (17+) er nok.
// Koer:
//   node --test scripts/race-history-summary.pg.test.mjs
// CZ_PGLITE17=<sti til @electric-sql/pglite dist/index.js> vaelger en anden PGlite.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";

const pgliteUrl = process.env.CZ_PGLITE17
  ? pathToFileURL(process.env.CZ_PGLITE17).href
  : new URL("../backend/node_modules/@electric-sql/pglite/dist/index.js", import.meta.url).href;
const { PGlite } = await import(pgliteUrl);

const dbDir = new URL("../database/", import.meta.url);
// Alle migrationer for funktionen, i navnerækkefølge (trin 3 erstatter trin 2).
const MIGRATIONS = readdirSync(dbDir)
  .filter((f) => /^2026-12-\d\d-6514-race-history-summary.*\.sql$/.test(f))
  .sort()
  .map((f) => readFileSync(new URL(f, dbDir), "utf8").replace(/^\s*NOTIFY .*$/m, ""));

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
const GIRO_D1 = id(11), GIRO_D2 = id(12), GIRO_S2 = id(13), OTHER = id(14), GIRO_U23 = id(15), GIRO_PLANNED = id(16);
const ANA = id(21), BO = id(22), CY = id(23), GONE = id(29);

async function setup() {
  const db = new PGlite();
  const v = (await db.query("SHOW server_version")).rows[0].server_version;
  assert.ok(Number.parseInt(v, 10) >= 17, `PGlite skal vaere PostgreSQL 17+, fik ${v}`);
  await db.exec(SCHEMA);
  for (const m of MIGRATIONS) await db.exec(m);
  await db.exec(`
    INSERT INTO public.seasons VALUES ('${S1}', 1), ('${S2}', 2);
    INSERT INTO public.races VALUES
      ('${GIRO_D1}', 'Giro della Penisola', 'stage_race', 1, 'completed', '${S1}', 'senior'),
      ('${GIRO_D2}', 'Giro della Penisola', 'stage_race', 2, 'completed', '${S1}', 'senior'),
      ('${GIRO_S2}', 'Giro della Penisola', 'stage_race', 1, 'completed', '${S2}', 'senior'),
      ('${OTHER}', 'Tour of Somewhere', 'stage_race', 1, 'completed', '${S1}', 'senior'),
      ('${GIRO_U23}', 'Giro della Penisola', 'stage_race', 3, 'completed', '${S2}', 'u23'),
      ('${GIRO_PLANNED}', 'Giro della Penisola', 'stage_race', 1, 'scheduled', '${S2}', 'senior');
    INSERT INTO public.riders VALUES ('${ANA}', 'Ana', 'Alto', 'CO'), ('${BO}', 'Bo', 'Berg', 'DK'), ('${CY}', 'Cy', 'Col', 'FR');
    -- Ana vinder begge udgaver i saeson 1 (division 1 og 2) og saeson 2.
    INSERT INTO public.race_results(race_id, result_type, rank, rider_id, rider_name, points_earned) VALUES
      ('${GIRO_D1}', 'gc', 1, '${ANA}', NULL, 100), ('${GIRO_D1}', 'gc', 2, '${BO}', NULL, 50),
      ('${GIRO_D1}', 'gc', 3, NULL, NULL, 30),
      ('${GIRO_D1}', 'points', 1, NULL, NULL, 10),
      ('${GIRO_D2}', 'gc', 1, '${ANA}', NULL, 100), ('${GIRO_D2}', 'gc', 2, '${CY}', NULL, 50),
      ('${GIRO_S2}', 'gc', 1, '${ANA}', NULL, 100), ('${GIRO_S2}', 'gc', 2, NULL, 'Old Rider', 50),
      ('${OTHER}', 'gc', 1, '${BO}', NULL, 100),
      -- U23 (#7031): ungdomstroeje og -point taeller ikke; Cy vinder samlet.
      ('${GIRO_U23}', 'gc', 1, '${CY}', NULL, 100), ('${GIRO_U23}', 'young', 1, '${BO}', NULL, 999),
      -- Planlagt udgave taeller ikke.
      ('${GIRO_PLANNED}', 'gc', 1, '${BO}', NULL, 100),
      -- Slettet rytter uden rider_name: intet navn, springes over.
      ('${GIRO_S2}', 'gc', 3, '${GONE}', NULL, 30);
    INSERT INTO public.race_results(race_id, stage_number, result_type, rank, rider_id, rider_name) VALUES
      ('${GIRO_D1}', 1, 'stage', 1, '${BO}', NULL), ('${GIRO_D2}', 1, 'stage', 1, '${BO}', NULL),
      ('${GIRO_D1}', 2, 'stage', 1, NULL, NULL);
  `);
  return db;
}

async function summary(db, name, type = "stage_race", pool = null) {
  await db.exec("SET ROLE authenticated");
  try {
    const r = await db.query("SELECT public.race_history_summary($1, $2, $3) AS s", [name, type, pool]);
    return r.rows[0].s;
  } finally {
    await db.exec("RESET ROLE");
  }
}

test("#6514 race_history_summary: review-fund 1-3 og adgang", async (t) => {
  const db = await setup();
  t.after(() => db.close());

  // 1. Moenstre laeser ingenting; navnet matches uden store/smaa bogstaver.
  for (const pattern of ["%", "_%", "Giro%", "Giro della Penisol_"]) {
    const s = await summary(db, pattern, null, null);
    assert.equal(s.editions.length, 0, `${pattern} maa ikke matche`);
    assert.equal(s.riders.length, 0, `${pattern} maa ikke give ryttere`);
  }
  const lower = await summary(db, "giro della penisola", "stage_race", 1);
  assert.equal(lower.editions.length, 2, "division 1: saeson 1 og 2");

  // 2. Ingen NULL-noegle og ingen navnloese dubletter.
  const all = await summary(db, "Giro della Penisola", "stage_race", null);
  for (const r of all.riders) {
    assert.ok(r.key, "hver rytter har en noegle");
    assert.ok(r.name, "hver rytter har et navn");
  }
  const keys = all.riders.map((r) => r.key);
  assert.equal(new Set(keys).size, keys.length, "ingen dobbelte noegler");
  assert.ok(all.finals.every((f) => f.riderId || f.name), "ingen navnloese endelige raekker");
  assert.ok(keys.includes("n:Old Rider"), "rytter uden id, men med navn, er med");
  // Kompakt finals: ingen saeson, hold kun paa vinderen, ingen tomme felter.
  for (const f of all.finals) {
    assert.equal("season" in f, false);
    const winner = f.type === "gc" && f.rank === 1;
    if (!winner) assert.equal("teamId" in f || "team" in f, false, "hold kun paa vinderen");
    for (const v of Object.values(f)) assert.notEqual(v, null);
  }

  // 3. To udgaver i samme saeson (hver sin division) taeller som to.
  const ana = all.riders.find((r) => r.key === ANA);
  assert.equal(ana.wins, 3, "Ana vandt 3 udgaver: to i saeson 1, en i saeson 2");
  assert.equal(ana.podiums, 3);
  assert.equal(ana.seasons.length, 3, "en post pr. udgave");
  const bo = all.riders.find((r) => r.key === BO);
  assert.equal(bo.stageWins, 2, "etapesejre i begge udgaver i saeson 1");
  assert.equal(all.editions.length, 4, "planlagt udgave er ikke med");

  // #7031: ingen ungdomstroeje eller -point i U23.
  assert.equal(all.finals.some((f) => f.type === "young"), false);
  assert.equal(bo.jerseys, 0);
  assert.equal(bo.points, 50, "Bo: kun gc-point fra division 1, ikke U23-ungdom eller planlagt udgave");
  assert.equal(all.riders.find((r) => r.key === CY).wins, 1);
  // Slettet rytter uden navn er ikke med.
  assert.equal(keys.includes(GONE), false);
  // Rekord for etapesejre og stabil sortering (wins, stageWins, ...).
  assert.deepEqual(all.stageWinRecord.map((r) => r.key), [BO]);
  assert.equal(all.riders[0].key, ANA);
  const again = await summary(db, "Giro della Penisola", "stage_race", null);
  assert.deepEqual(again.riders.map((r) => r.key), keys, "samme kald, samme raekkefoelge");

  // Adgang: kun authenticated/service_role, ikke anon.
  await db.exec("SET ROLE anon");
  await assert.rejects(db.query("SELECT public.race_history_summary('Giro della Penisola')"), /permission denied/);
  await db.exec("RESET ROLE");
});

// Opfoelgning 15/12: pointlisten og vinderens holdnavn.
test("#6514 race_history_summary: top 10 paa point og holdnavn som fallback", async (t) => {
  const db = await setup();
  t.after(() => db.close());
  // Migrationen kan koeres igen uden fejl (idempotent).
  await db.exec(MIGRATIONS.at(-1));

  const RACE = id(50), T1 = id(61);
  const rider = (n) => id(1000 + n);
  await db.exec(`
    INSERT INTO public.teams VALUES ('${T1}', 'Navn i dag');
    INSERT INTO public.races VALUES ('${RACE}', 'Punktloebet', 'stage_race', 1, 'completed', '${S1}', 'senior');
    INSERT INTO public.riders SELECT ('00000000-0000-0000-0000-' || lpad((1000 + n)::text, 12, '0'))::uuid, 'R', n::text, 'DK' FROM generate_series(1, 60) n;
    -- Rytter 1-30 vinder hver en etape (1 point). Rytter 31-45 har ingen sejre, men flest point.
    INSERT INTO public.race_results(race_id, stage_number, result_type, rank, rider_id, points_earned)
      SELECT '${RACE}', n, 'stage', 1, ('00000000-0000-0000-0000-' || lpad((1000 + n)::text, 12, '0'))::uuid, 1 FROM generate_series(1, 30) n;
    INSERT INTO public.race_results(race_id, stage_number, result_type, rank, rider_id, points_earned)
      SELECT '${RACE}', 1, 'stage', n, ('00000000-0000-0000-0000-' || lpad((1000 + n)::text, 12, '0'))::uuid, 1000 - n FROM generate_series(31, 45) n;
    -- Vinderens hold mangler navn paa resultatet.
    INSERT INTO public.race_results(race_id, result_type, rank, rider_id, team_id, team_name, points_earned) VALUES
      ('${RACE}', 'gc', 1, '${rider(1)}', '${T1}', NULL, 0);
  `);
  const s = await summary(db, "Punktloebet", "stage_race", 1);

  // 25 efter sejre + 10 efter point, ingen dubletter, og sejrslisten foerst.
  assert.equal(s.riders.length, 35);
  assert.equal(new Set(s.riders.map((r) => r.key)).size, 35);
  assert.ok(s.riders.slice(0, 25).every((r) => r.stageWins === 1), "de foerste 25 er sejrslisten");
  assert.equal(s.riders[0].key, rider(1));
  const top10 = [...s.riders].sort((a, b) => b.points - a.points).slice(0, 10).map((r) => r.key);
  assert.deepEqual(top10, Array.from({ length: 10 }, (_, i) => rider(31 + i)), "de 10 med flest point er med");
  assert.equal(s.riders.some((r) => r.key === rider(41)), false, "nr. 11 paa point er ikke med");

  // Holdnavnet: fallback til holdet, men navnet fra loebet vinder.
  const winner = () => summary(db, "Punktloebet", "stage_race", 1).then((x) => x.finals.find((f) => f.type === "gc" && f.rank === 1));
  assert.deepEqual([(await winner()).teamId, (await winner()).team], [T1, "Navn i dag"]);
  await db.exec(`UPDATE public.race_results SET team_name = 'Navn i loebet' WHERE race_id = '${RACE}' AND result_type = 'gc'`);
  assert.equal((await winner()).team, "Navn i loebet");
});
