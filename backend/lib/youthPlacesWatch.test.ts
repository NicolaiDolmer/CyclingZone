// #8931 (ejer 23/12): alarm til os, når en ungdomstrup har få pladser tilbage til managere.
import test from "node:test";
import assert from "node:assert/strict";
import { placesLeft, runYouthPlacesWatch } from "./youthPlacesWatch.ts";

type Row = Record<string, any>;
const COLUMN: Record<string, string> = { u23: "u23_league_division_id", junior: "junior_league_division_id" };
const group = (id: number, squad: string, retired_at: string | null = null): Row => ({ id, squad, retired_at });
const managers = (squad: string, groupId: number, count: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({ id: `m-${squad}-${groupId}-${i}`, is_ai: false, u23_league_division_id: null, junior_league_division_id: null, [COLUMN[squad]]: groupId }));
const computers = (squad: string, groupId: number, count: number) =>
  managers(squad, groupId, count).map((t) => ({ ...t, id: `ai-${t.id}`, is_ai: true }));

/** Lille udgave af supabase-js: kun det, vagten bruger, og siderne afkortes som i PostgREST. */
function fakeDb(tables: Record<string, Row[]>, fail?: string) {
  return {
    tables,
    from(table: string) {
      let rows = [...(tables[table] ?? [])], max = 1000;
      const error = fail === table ? { message: "nede", code: "XX000" } : null;
      const query: any = {
        select: () => query,
        eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return query; },
        in: (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return query; },
        is: (c: string, v: unknown) => { rows = rows.filter((r) => (r[c] ?? null) === v); return query; },
        gt: (c: string, v: any) => { rows = rows.filter((r) => r[c] > v); return query; },
        order: (c: string) => { rows.sort((a, b) => (a[c] < b[c] ? -1 : 1)); return query; },
        limit: (n: number) => { max = n; return query; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error }),
        upsert: async (row: Row) => {
          tables[table] = [...(tables[table] ?? []).filter((r) => r.alert_key !== row.alert_key), row];
          return { error };
        },
        then: (ok: any, no: any) => Promise.resolve({ data: error ? null : rows.slice(0, max), error }).then(ok, no),
      };
      return query;
    },
  };
}
const day = (n: number, hour = 9) => new Date(Date.UTC(2027, 0, n, hour));
const watch = async (db: any, now = day(1)) => {
  const sent: any[] = [];
  const result = await runYouthPlacesWatch({ supabase: db, now, captureExceptionFn: (error: any, context: any) => { sent.push({ text: error.message, ...context }); } });
  return { result, sent, text: sent.map((p) => p.text).join("\n") };
};
const juniorDb = (count: number) => fakeDb({
  league_divisions: [group(1, "junior"), group(2, "junior")],
  teams: [...managers("junior", 1, Math.min(24, count)), ...managers("junior", 2, Math.max(0, count - 24))],
});

test("computerhold optager ikke en plads, lukkede grupper tæller ikke, og trupperne tælles hver for sig", () => {
  const left = placesLeft({
    groups: [group(1, "junior"), group(2, "junior", "2026-12-01"), group(3, "u23"), group(9, "senior")] as any,
    teams: [...managers("junior", 1, 5), ...computers("junior", 1, 19), ...managers("junior", 2, 7), ...managers("u23", 3, 20)] as any,
  });
  assert.deepEqual(left, [{ squad: "u23", groups: 1, left: 4 }, { squad: "junior", groups: 1, left: 19 }]);
});

test("en trup uden åbne grupper har ingen pladser at holde øje med", () => {
  assert.deepEqual(placesLeft({ groups: [], teams: [] }), []);
});

test("25 pladser er stille, 24 giver en besked", async () => {
  assert.equal((await watch(juniorDb(23))).sent.length, 0);
  const { sent, text } = await watch(juniorDb(24));
  assert.equal(sent.length, 1);
  assert.match(text, /Junior: få/);
});

test("samme tilstand siges kun én gang, og ved 10 kommer den næste", async () => {
  const db = juniorDb(30), set = (n: number) => { db.tables.teams = juniorDb(n).tables.teams; };
  assert.equal((await watch(db)).sent.length, 1);
  assert.equal((await watch(db, day(2))).sent.length, 0);
  set(37);
  assert.equal((await watch(db, day(3))).sent.length, 0, "11 pladser er stadig samme trin");
  set(38);
  assert.match((await watch(db, day(4))).text, /Junior: meget få/);
  set(37);
  assert.equal((await watch(db, day(5))).sent.length, 0, "det, at der bliver flere pladser, er ikke en besked");
});

test("højst én samlet besked pr. dansk døgn: begge trupper står i den, og resten venter til næste dag", async () => {
  const both = juniorDb(30);
  both.tables.league_divisions.push(group(3, "u23"));
  const { sent, text } = await watch(both);
  assert.equal(sent.length, 1);
  assert.match(text, /U23: få/);
  assert.match(text, /Junior: få/);

  const db = juniorDb(30);
  assert.equal((await watch(db, day(1, 8))).sent.length, 1);
  for (const [i, n] of [38, 5, 30, 38, 5, 38].entries()) {
    db.tables.teams = juniorDb(n).tables.teams;
    assert.equal((await watch(db, day(1, 9 + i))).sent.length, 0, `time ${9 + i}`);
  }
  assert.equal((await watch(db, day(1, 22))).sent.length, 0, "kl. 23 dansk tid er samme dag");
  assert.match((await watch(db, day(1, 23))).text, /Junior: meget få/, "midnat i Danmark er en ny dag, og det, der ventede, bliver sagt");
});

test("bliver der plads igen, siger vagten til, næste gang der er få", async () => {
  const db = juniorDb(30);
  await watch(db);
  db.tables.teams = juniorDb(5).tables.teams;
  assert.equal((await watch(db, day(2))).sent.length, 0);
  db.tables.teams = juniorDb(30).tables.teams;
  assert.equal((await watch(db, day(3))).sent.length, 1);
});

test("hver dags besked er sin egen gruppe på fejlniveau, så Sentry siger til, og den har ingen tal, tags af personer eller links", async () => {
  const { sent, result, text } = await watch(juniorDb(31));
  assert.deepEqual([sent[0].level, sent[0].fingerprint], ["error", ["youth-places-watch", "2027-01-01"]]);
  assert.equal(result.squads[0].left, 17);
  assert.doesNotMatch(text.replaceAll("U23", ""), /\d|@|http/);
});

test("kan dagens besked ikke gemmes eller læses, bliver den ikke sendt igen og igen", async () => {
  const db = fakeDb(juniorDb(30).tables, "ops_alert_state");
  const { sent } = await watch(db);
  assert.ok(sent.length > 0, "fejlen bliver meldt");
  assert.ok(sent.every((p) => /ops_alert_state/.test(p.text)));
  const readOnly = juniorDb(30), from = readOnly.from.bind(readOnly);
  readOnly.from = (table: string) => Object.assign(from(table), { upsert: async () => ({ error: { message: "nede" } }) });
  assert.ok((await watch(readOnly)).sent.every((p) => /ops_alert_state/.test(p.text)));
});

test("kan holdene ikke læses, fejler vagten højt i stedet for at melde alt frit", async () => {
  const db = fakeDb({ league_divisions: [group(1, "junior")], teams: [] }, "teams");
  await assert.rejects(watch(db));
});
