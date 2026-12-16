import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import {
  COMPLETED_RACES_SELECT,
  REPORTABLE_RACES_FILTER,
  completedRacesOrFilter,
  poolIdForFilter,
  raceResultCount,
  selectCompletedRaces,
  type PoolId,
} from "./completedRacesQuery.ts";
import { racesForPool } from "./racesByPool.js";
import { raceHasReportableResults } from "./raceResultVisibility.js";
import { sortRacesByDateDesc } from "./raceCalendarSort.js";

// #9395 — listen over afsluttede løb filtreres nu i databasen. Testene beviser,
// at serverfilteret vælger præcis de løb, klientfiltrene ville have valgt, og at
// den endelige liste (hvilke løb og i hvilken rækkefølge) er uændret.

// --- Mini-evaluator for den del af PostgREST's filtergrammatik vi bruger ------
// Understøtter: and(...), or(...), <kol>.eq.<v>, <kol>.gt.<n>, <kol>.is.null.
function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
}

type Row = Record<string, unknown>;

function evalCondition(expr: string, row: Row): boolean {
  const logic = expr.match(/^(and|or)\((.*)\)$/);
  if (logic) {
    const children: boolean[] = splitTopLevel(logic[2]).map((c): boolean => evalCondition(c, row));
    return logic[1] === "and" ? children.every(Boolean) : children.some(Boolean);
  }
  const [col, op, ...rest] = expr.split(".");
  const value = rest.join(".");
  const cell = row[col];
  if (op === "is" && value === "null") return cell == null;
  // SQL: sammenligning med NULL er aldrig sand.
  if (cell == null) return false;
  if (op === "eq") return String(cell) === value;
  if (op === "gt") return Number(cell) > Number(value);
  throw new Error(`Ukendt operator i testfilter: ${expr}`);
}

// supabase-js `.or(x)` sender `or=(x)`.
function serverFilter<T extends Row>(rows: T[], orFilter: string): T[] {
  return rows.filter((row) => evalCondition(`or(${orFilter})`, row));
}

// --- Testdata: alle kombinationer der betyder noget -------------------------
type TestRace = {
  id: number;
  name: string;
  status?: string | null;
  stages?: number | null;
  stages_completed?: number | null;
  league_division_id?: number | null;
  [key: string]: unknown;
};

function race(id: number, overrides: Row = {}): TestRace {
  return {
    id,
    name: `Race ${id}`,
    status: "completed",
    race_type: "single",
    stages: 1,
    stages_completed: 0,
    league_division_id: 1,
    pool_race: { date_text: "01/03" },
    season: { number: 2 },
    results: [{ count: 10 }],
    ...overrides,
  } as TestRace;
}

const CATALOGUE = [
  race(1, { name: "Alpha", pool_race: { date_text: "05/03" } }),
  race(2, { name: "Bravo", league_division_id: 2 }), // anden pulje
  race(3, { name: "Charlie", league_division_id: null, pool_race: { date_text: "10/04" } }), // fælles løb
  race(4, { name: "Delta", status: "scheduled", race_type: "stage_race", stages: 21, stages_completed: 14, pool_race: { date_text: "20/05" } }), // etapeløb i gang
  race(5, { name: "Echo", status: "scheduled", race_type: "stage_race", stages: 7, stages_completed: 7 }), // alle etaper kørt, status ikke flyttet
  race(6, { name: "Foxtrot", status: "scheduled", stages_completed: 0 }), // ikke kørt
  race(7, { name: "Golf", status: "scheduled", stages_completed: null }), // NULL-etaper
  race(8, { name: "Hotel", status: "active" }), // findes i constraint, aldrig vist
  race(9, { name: "India", season: { number: 1 }, pool_race: { date_text: "30/12" } }), // ældre sæson
  race(10, { name: "Juliet", pool_race: null }), // uden dato
  race(11, { name: "Alpha", pool_race: { date_text: "05/03" } }), // samme navn + dato som 1
  race(12, { name: "Kilo", league_division_id: 2, status: "scheduled", race_type: "stage_race", stages: 5, stages_completed: 2 }),
];

// DB-rækkefølgen er (name, id) både før og efter.
const byNameThenId = (a: TestRace, b: TestRace) => a.name.localeCompare(b.name) || a.id - b.id;
const DB_ORDER = [...CATALOGUE].sort(byNameThenId);

function oldPipeline(rows: TestRace[], myPoolId: PoolId): TestRace[] {
  return sortRacesByDateDesc(racesForPool(rows, myPoolId).filter(raceHasReportableResults)) as TestRace[];
}

for (const myPoolId of [1, 2, "1", null, undefined, 99]) {
  test(`#9395: samme løb i samme rækkefølge som før (pulje ${String(myPoolId)})`, () => {
    const before = oldPipeline(DB_ORDER, myPoolId).map((r) => r.id);
    const fromDb = serverFilter(DB_ORDER, completedRacesOrFilter(myPoolId));
    const after = selectCompletedRaces(fromDb, myPoolId).map((r) => r.id);
    assert.deepEqual(after, before);
  });

  test(`#9395: serverfilteret vælger præcis klientfilterets løb (pulje ${String(myPoolId)})`, () => {
    const client = (racesForPool(DB_ORDER, myPoolId) as TestRace[]).filter(raceHasReportableResults).map((r) => r.id);
    const server = serverFilter(DB_ORDER, completedRacesOrFilter(myPoolId)).map((r) => r.id);
    assert.deepEqual(server, client);
  });
}

test("#9395: pulje 1 viser egne + fælles løb, etapeløb i gang, nyeste sæson først", () => {
  const ids = selectCompletedRaces(serverFilter(DB_ORDER, completedRacesOrFilter(1)), 1).map((r) => r.id);
  // S2: Delta 20/05 (i gang), Charlie 10/04, Alpha 05/03 (id 1 før 11), Echo 01/03,
  // Juliet uden dato nederst i S2; derefter S1: India.
  assert.deepEqual(ids, [4, 3, 1, 11, 5, 10, 9]);
});

test("#9395: ikke-kørte, 'active' og andre puljers løb vises ikke", () => {
  const ids = selectCompletedRaces(serverFilter(DB_ORDER, completedRacesOrFilter(1)), 1).map((r) => r.id);
  for (const hidden of [2, 6, 7, 8, 12]) assert.ok(!ids.includes(hidden), `løb ${hidden} må ikke vises`);
});

test("#9395: spiller uden pulje ser alle puljers løb (intet puljefilter)", () => {
  assert.equal(completedRacesOrFilter(null), REPORTABLE_RACES_FILTER);
  const ids = selectCompletedRaces(serverFilter(DB_ORDER, completedRacesOrFilter(null)), null).map((r) => r.id);
  assert.ok(ids.includes(2) && ids.includes(12));
});

test("#9395: pulje-id indsættes kun som heltal i filteret", () => {
  assert.equal(poolIdForFilter(3), 3);
  assert.equal(poolIdForFilter("3"), 3);
  assert.equal(poolIdForFilter(null), null);
  assert.equal(poolIdForFilter(""), null);
  assert.equal(poolIdForFilter("1),or(id.gt.0"), null);
  assert.equal(completedRacesOrFilter("1),or(id.gt.0"), REPORTABLE_RACES_FILTER);
});

test("#9395: resultatantal læses fra tælling og fra den gamle id-liste", () => {
  assert.equal(raceResultCount({ results: [{ count: 1143 }] }), 1143);
  assert.equal(raceResultCount({ results: [{ count: 0 }] }), 0);
  assert.equal(raceResultCount({ results: [{ id: 1 }, { id: 2 }, { id: 3 }] }), 3);
  assert.equal(raceResultCount({ results: [{ id: 1 }] }), 1);
  assert.equal(raceResultCount({ results: [] }), 0);
  assert.equal(raceResultCount({ results: null }), 0);
  assert.equal(raceResultCount({}), 0);
});

test("#9395: forespørgslen henter tælling, ikke resultat-id'er", () => {
  assert.match(COMPLETED_RACES_SELECT, /results:race_results\(count\)/);
  assert.doesNotMatch(COMPLETED_RACES_SELECT, /race_results\(id\)/);
});

test("#9395: supabase-js sender filteret som én or-parameter med (name, id)-orden", () => {
  const client = createClient("http://localhost:54321", "test-key", { auth: { persistSession: false } });
  // pagination-safe: bygger kun URL-en, forespørgslen sendes aldrig
  const query = client.from("races").select(COMPLETED_RACES_SELECT).or(completedRacesOrFilter(4)).order("name").order("id");
  const url = new URL((query as unknown as { url: URL }).url.toString());
  assert.equal(url.searchParams.getAll("or").length, 1);
  assert.equal(
    url.searchParams.get("or"),
    "(and(or(league_division_id.is.null,league_division_id.eq.4),or(status.eq.completed,and(status.eq.scheduled,stages_completed.gt.0))))",
  );
  assert.equal(url.searchParams.get("order"), "name.asc,id.asc");
});
