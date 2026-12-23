// #8931 (ejer 23/12): alarm til os, når en ungdomstrup har få pladser tilbage til managere.
import test from "node:test";
import assert from "node:assert/strict";
import { placesLeft, runYouthPlacesWatch } from "./youthPlacesWatch.ts";
import { isOwnerAlert, digestLogLine } from "./ownerAlertRouting.js";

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
const watch = async (db: any) => {
  const sent: any[] = [];
  const result = await runYouthPlacesWatch({ supabase: db, sendWebhookFn: async (_url: unknown, payload: any) => { sent.push(payload); return true; } });
  return { result, sent, text: sent.map((p) => digestLogLine(p)).join("\n") };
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

test("25 pladser er stille, 24 giver en alarm", async () => {
  assert.equal((await watch(juniorDb(23))).sent.length, 0);
  const { sent, text } = await watch(juniorDb(24));
  assert.equal(sent.length, 1);
  assert.match(text, /junior/i);
  assert.match(text, /24 eller færre/);
});

test("samme tilstand giver kun én alarm, og ved 10 kommer den næste", async () => {
  const db = juniorDb(30);
  assert.equal((await watch(db)).sent.length, 1);
  assert.equal((await watch(db)).sent.length, 0);
  db.tables.teams = juniorDb(37).tables.teams;
  assert.equal((await watch(db)).sent.length, 0, "11 pladser er stadig samme trin");
  db.tables.teams = juniorDb(38).tables.teams;
  assert.match((await watch(db)).text, /10 eller færre/);
});

test("trupperne har hver sin alarm: U23 kan ringe, selv om junior allerede har gjort det", async () => {
  const db = juniorDb(30);
  await watch(db);
  db.tables.league_divisions.push(group(3, "u23"));
  const { sent, text } = await watch(db);
  assert.equal(sent.length, 1);
  assert.match(text, /U23/);
  assert.doesNotMatch(text, /junior/i);
});

test("bliver der plads igen, kan alarmen ringe næste gang, der er få", async () => {
  const db = juniorDb(30);
  await watch(db);
  db.tables.teams = juniorDb(5).tables.teams;
  assert.equal((await watch(db)).sent.length, 0);
  db.tables.teams = juniorDb(30).tables.teams;
  assert.equal((await watch(db)).sent.length, 1);
});

test("alarmen pinger ikke på Discord og nævner ikke det faktiske antal (den ender på et offentligt issue)", async () => {
  const { sent, result, text } = await watch(juniorDb(31));
  assert.equal(isOwnerAlert(sent[0]), false);
  assert.equal(result.squads[0].left, 17);
  assert.doesNotMatch(text, /\b(17|31)\b/);
});

test("kan holdene ikke læses, fejler vagten højt i stedet for at melde alt frit", async () => {
  const db = fakeDb({ league_divisions: [group(1, "junior")], teams: [] }, "teams");
  await assert.rejects(watch(db));
});
