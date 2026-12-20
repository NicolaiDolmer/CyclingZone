// #9056 · get_season_recap: team_race_prize starter i sæsonens løb, ikke i rytterne.
// Kørt mod en ÆGTE Postgres-motor (PGlite, in-memory) med de ÆGTE committede migrationer.
//
// Hvad filen beviser:
//   1. Paritet: hele recap-svaret (alle fem nøgler) er identisk før og efter
//      migrationen for to sæsoner, med AI-hold, hold-resultater uden rytter,
//      præmie 0 og NULL, en solgt rytter, et ungdomsløb, etapeløb og klassiker.
//   2. Fixturen er ikke tom: team_race_prize har løb, hold med 0 kr., og AI-holdet
//      og ungdomsløbet er udeladt (ellers kunne pariteten være triviel).
//   3. Kroppen er prods (#5390-filen, md5 = prod 19/12) med KUN team_race_prize-
//      filteret ændret: alle nye linjer er mærket #9056, og de eneste fjernede
//      linjer er JOIN races + det gamle sæson/squad-filter.
//   4. Migrationen kan køres to gange (auto-migrate-sikker).
//
// Ydelsen (1,6 mio. -> 27.600 buffere) er målt read-only i prod og står i migrationen;
// PGlite har ikke prods datamængde, så den beviser kun korrekthed.

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { createTestDb, readMigration, RESULT_AGGREGATE_SCHEMA_FILES } from "./testdb/createTestDb.js";
import { sanitizeForPglite } from "./testdb/sanitizeForPglite.js";

const OLD_FILE = "2026-09-26-5390-season-recap-classic-wins.sql";
const NEW_FILE = "2026-12-19-9056-season-recap-race-first.sql";
// md5(pg_proc.prosrc) for get_season_recap i prod, målt read-only 19/12-2026.
const PROD_PROSRC_MD5 = "15ae14a4c5f934ce9b95fd5c8598bd53";

let db;
before(async () => {
  db = await createTestDb({ files: [...RESULT_AGGREGATE_SCHEMA_FILES, OLD_FILE] });
});
after(async () => {
  if (db) await db.close();
});

async function one(sql, params) {
  return (await db.query(sql, params)).rows[0];
}
async function id(sql, params) {
  return (await one(sql, params)).id;
}

async function seed() {
  const s1 = await id("INSERT INTO seasons (number, status) VALUES (1, 'completed') RETURNING id");
  const s2 = await id("INSERT INTO seasons (number, status) VALUES (2, 'active') RETURNING id");
  const pool = await id("INSERT INTO league_divisions (tier, pool_index, label) VALUES (1, 0, 'Pulje 1') RETURNING id");
  const team = (name, ai) =>
    id("INSERT INTO teams (name, is_ai, division, league_division_id) VALUES ($1, $2, 1, $3) RETURNING id", [name, ai, pool]);
  const A = await team("Hold A", false);
  const B = await team("Hold B", false);
  const C = await team("AI-holdet", true);
  const rider = (last, t, squad = "senior") =>
    id(
      "INSERT INTO riders (firstname, lastname, team_id, nationality_code, squad, is_academy) VALUES ('R', $1, $2, 'DK', $3, $4) RETURNING id",
      [last, t, squad, squad !== "senior"],
    );
  const a1 = await rider("Alfa", A);
  const a2 = await rider("Anden", A);
  const b1 = await rider("Bravo", B);
  const sold = await rider("Solgt", B); // kørte for A, står nu på B
  const c1 = await rider("Charlie", C);
  const u1 = await rider("Ung", B, "u23");
  const race = (season, name, type, stages, squad = "senior") =>
    id(
      `INSERT INTO races (season_id, name, race_type, stages, status, squad, league_division_id)
       VALUES ($1, $2, $3, $4, 'completed', $5, $6) RETURNING id`,
      [season, name, type, stages, squad, pool],
    );
  const classic1 = await race(s1, "Klassiker 1", "single", 1);
  const tour1 = await race(s1, "Tour 1", "stage_race", 2);
  const youth1 = await race(s1, "U23-løb", "single", 1, "u23");
  const classic2 = await race(s2, "Klassiker 2", "single", 1);
  const tour2 = await race(s2, "Tour 2", "stage_race", 2);

  const rows = [
    // race, stage, type, rank, rider, team, prize
    [classic1, 1, "gc", 1, a1, A, 1000],
    [classic1, 1, "gc", 2, sold, A, 500],
    [classic1, 1, "gc", 3, b1, B, 0],
    [classic1, 1, "gc", 4, c1, C, 300],
    [classic1, 1, "team", 1, null, A, 200],
    [tour1, 1, "stage", 1, a2, A, 400],
    [tour1, 2, "stage", 1, b1, B, 400],
    [tour1, 2, "stage", 2, a1, A, null],
    [tour1, 2, "gc", 1, a2, A, 2000],
    [tour1, 2, "gc", 2, c1, C, 900],
    [youth1, 1, "gc", 1, u1, B, 5000],
    [classic2, 1, "gc", 1, b1, B, 1200],
    [classic2, 1, "gc", 2, a1, A, 0],
    [tour2, 1, "stage", 1, b1, B, 300],
    [tour2, 2, "stage", 1, b1, B, 300],
    [tour2, 2, "gc", 1, c1, C, 2500],
    [tour2, 2, "gc", 2, sold, B, 700],
  ];
  for (const [r, st, type, rank, rid, t, prize] of rows) {
    await db.query(
      `INSERT INTO race_results (race_id, stage_number, result_type, rank, rider_id, team_id, points_earned, prize_money, imported_at)
       VALUES ($1, $2, $3, $4, $5, $6, 10, $7, '2026-12-19T12:00:00Z')`,
      [r, st, type, rank, rid, t, prize],
    );
  }
  return { s1, s2, A, B, C, classic1, youth1 };
}

async function recap(season) {
  return (await one("SELECT public.get_season_recap($1) AS r", [season])).r;
}

function body(sql) {
  const m = /CREATE OR REPLACE FUNCTION public\.get_season_recap\(p_season_id[\s\S]*?AS \$function\$([\s\S]*?)\$function\$;/.exec(
    sql.replace(/\r\n/g, "\n"),
  );
  assert.ok(m, "get_season_recap findes i filen");
  return m[1];
}

test("#9056: recap er identisk før og efter, og fixturen dækker de svære tilfælde", async () => {
  const f = await seed();
  const before1 = await recap(f.s1);
  const before2 = await recap(f.s2);

  await db.exec(sanitizeForPglite(readMigration(NEW_FILE)));
  const src = (await one("SELECT prosrc FROM pg_proc WHERE oid = 'public.get_season_recap(uuid)'::regprocedure")).prosrc;
  assert.match(src, /#9056/, "den nye krop er indlæst");

  assert.deepEqual(await recap(f.s1), before1);
  assert.deepEqual(await recap(f.s2), before2);

  // Ikke-triviel paritet.
  const prize1 = before1.team_race_prize;
  assert.equal(Object.keys(prize1).length, 2, "to seniorløb i sæson 1; ungdomsløbet er ude");
  assert.ok(!(f.youth1 in prize1));
  // Hold A i klassikeren: Alfa 1000 + Solgt 500 (Solgt står nu på B -> tæller på B).
  assert.deepEqual(prize1[f.classic1], { [f.A]: 1000, [f.B]: 500 });
  assert.ok(!(f.C in prize1[f.classic1]), "AI-holdet er ude");
  assert.ok(Object.values(before2.team_race_prize).some((t) => Object.values(t).includes(0)), "hold med 0 kr. er med");
  assert.equal(before1.stage_kings.length, 2);
  assert.equal(before2.classic_kings.length, 1);
});

test("#9056: kroppen er prods med kun team_race_prize-filteret ændret", () => {
  const oldBody = body(readMigration(OLD_FILE));
  const newBody = body(readMigration(NEW_FILE));
  assert.equal(createHash("md5").update(oldBody).digest("hex"), PROD_PROSRC_MD5, "#5390-filen er prods krop");

  const oldLines = oldBody.split("\n");
  const newLines = newBody.split("\n");
  // Multiset-diff: samme linje kan stå i flere CTE'er.
  const minus = (a, b) => {
    const left = [...b];
    return a.filter((l) => {
      const i = left.indexOf(l);
      if (i === -1) return true;
      left.splice(i, 1);
      return false;
    });
  };
  const added = minus(newLines, oldLines);
  const removed = minus(oldLines, newLines);
  for (const l of added) assert.match(l, /#9056/, `ny linje uden #9056-mærke: ${l}`);
  assert.deepEqual(
    removed.map((l) => l.trim()).sort(),
    [
      "JOIN races  r  ON r.id  = rr.race_id",
      "WHERE r.season_id = p_season_id",
      "AND r.squad = 'senior'  -- #5535: kun seniorløb i sæson-recap",
    ].sort(),
  );
  // De fjernede linjer findes stadig i de andre CTE'er; kontrollér at team_race_prize mistede dem.
  const prizeCte = newBody.slice(0, newBody.indexOf("stage_kings AS"));
  assert.doesNotMatch(prizeCte, /JOIN races/);
  assert.match(prizeCte, /rr\.race_id = ANY \(ARRAY\(/);
});

test("#9056: migrationen kan køres to gange", async () => {
  await db.exec(sanitizeForPglite(readMigration(NEW_FILE)));
  await db.exec(sanitizeForPglite(readMigration(NEW_FILE)));
  const n = await one(
    "SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'get_season_recap'",
  );
  assert.equal(n.n, 1);
});
