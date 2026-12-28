// #8501 · Top 10, egne ryttere uden for top 10 og "Vis alle" i v6's resultatliste.
import test from "node:test";
import assert from "node:assert/strict";
import { ownRidersPlace, resultListView, splitNameForWrap } from "./resultListView.ts";

const row = (rank: number, team = "x") => ({ rank, team_id: team });
const field = (n: number, own: number[] = []) => Array.from({ length: n }, (_, i) => row(i + 1, own.includes(i + 1) ? "me" : "x"));
const base = { dnfRows: [] as Array<{ id: string; team_id: string }>, ownTeamId: "me", expanded: false, filtering: false };

test("foldet: top 10 og derefter egne ryttere med rigtig placering, aldrig to gange", () => {
  const v = resultListView({ ...base, rows: field(145, [4, 17, 99]) });
  assert.deepEqual(v.rows.map((r) => r.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(v.ownRows.map((r) => r.rank), [17, 99]);
  assert.equal(v.collapsible, true);
});

test("egne udgåede står i blokken, andres kun bag Vis alle", () => {
  const dnfRows = [{ id: "a", team_id: "me" }, { id: "b", team_id: "x" }];
  const v = resultListView({ ...base, rows: field(20), dnfRows });
  assert.deepEqual(v.ownDnfRows.map((d) => d.id), ["a"]);
  assert.deepEqual(v.dnfRows, []);
  const open = resultListView({ ...base, rows: field(20), dnfRows, expanded: true });
  assert.equal(open.rows.length, 20);
  assert.equal(open.dnfRows.length, 2);
  assert.deepEqual([open.ownRows, open.ownDnfRows, open.collapsible], [[], [], true]);
});

test("et filter viser alle fund uden knap", () => {
  const v = resultListView({ ...base, rows: field(40, [30]), filtering: true });
  assert.equal(v.rows.length, 40);
  assert.equal(v.collapsible, false);
});

test("ingen knap, når den ikke ville vise noget nyt", () => {
  assert.equal(resultListView({ ...base, rows: field(10) }).collapsible, false);
  const allMine = resultListView({ ...base, rows: field(12, [11, 12]) });
  assert.equal(allMine.collapsible, false);
  assert.equal(allMine.rows.length, 12);
});

test("uden eget hold er der ingen blok", () => {
  assert.deepEqual(resultListView({ ...base, ownTeamId: null, rows: field(30, [20]) }).ownRows, []);
});

test("Din dag vises kun, når listen ikke selv har egne ryttere samlet", () => {
  const at = (allRows: ReturnType<typeof field>, over: { expanded?: boolean; filtering?: boolean; chosenTeamId?: string | null } = {}) =>
    ownRidersPlace({ allRows, dnfRows: [], ownTeamId: "me", expanded: false, filtering: false, chosenTeamId: null, ...over });
  const rows = field(40, [3, 30]);
  assert.equal(at(rows), "list");
  assert.equal(at(rows, { expanded: true }), "top");
  assert.equal(at(field(40, [3]), { expanded: true }), "list", "alle egne er i top 10");
  assert.equal(at(field(40), { expanded: true }), "top", "linjen om ingen egne ryttere står i kortet");
  assert.equal(at(rows, { filtering: true }), "bottom", "intet andet flytter sig, mens man skriver");
  assert.equal(at(rows, { filtering: true, expanded: true }), "top", "kortet bliver, hvor det stod");
  assert.equal(at(rows, { chosenTeamId: "me" }), "list");
  assert.equal(at(rows, { chosenTeamId: "me", filtering: true }), "bottom");
  assert.equal(at(rows, { chosenTeamId: "x" }), "top");
});

test("et langt navn kan bryde ved mellemrum og bindestreg, og intet tegn forsvinder", () => {
  for (const name of ["Bo", "Ada Lund", "Jean-Luc Petit", "Max van den Hoogenbergh-Fernández de la Cruz"]) {
    const p = splitNameForWrap(name);
    assert.equal(p.first + p.middle + p.last, name);
  }
  assert.equal(splitNameForWrap("Ada Lund").last, "Lund");
});
