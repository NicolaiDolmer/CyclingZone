import { test } from "node:test";
import assert from "node:assert/strict";
import { compareRidersByFilter, applyRiderColumnSort, mergeRoleSortedIds, riderNameSortKey } from "./riderColumnSort.js";
import { riderBestRole } from "./riderRating.js";

// ── riderNameSortKey (#5805) ────────────────────────────────────────────────
// Delt navne-nøgle for My Team og U23/junior-truppen: efternavn, så fornavn.
test("riderNameSortKey: efternavn før fornavn, små bogstaver", () => {
  assert.equal(riderNameSortKey({ firstname: "Anna", lastname: "Zeller" }), "zeller anna");
});

test("riderNameSortKey: manglende navnedele giver ingen 'undefined' og ingen kant-mellemrum", () => {
  assert.equal(riderNameSortKey({ lastname: "Berg" }), "berg");
  assert.equal(riderNameSortKey({ firstname: "Carl" }), "carl");
  assert.equal(riderNameSortKey(null), "");
});

test("compareRidersByFilter: navne-sortering følger efternavnet, ikke fornavnet", () => {
  const a = { firstname: "Anna", lastname: "Zeller" };
  const b = { firstname: "Zoe", lastname: "Berg" };
  const filters = { sort: "firstname", sort_dir: "asc" };
  assert.ok(compareRidersByFilter(b, a, filters) < 0);
  assert.ok(compareRidersByFilter(a, b, filters) > 0);
});

// ── compareRidersByFilter: _scoutMid (#3787) ────────────────────────────────
// Klient-side potentiale-sortering (Mit Hold, Ønskeliste, Auktioner) driver
// via denne komparator på den dekorerede `_scoutMid`-nøgle (scoutSortValue,
// scouting.js). Efter #3787 er `_scoutMid` `null` for ryttere uden synligt
// estimat i stedet for 0 — komparatoren skal placere dem sidst, UANSET
// sorteringsretning, i stedet for at kollidere null med 0 på skalaen.

test("compareRidersByFilter: _scoutMid sorterer numerisk stigende (asc)", () => {
  const a = { _scoutMid: 70 };
  const b = { _scoutMid: 81 };
  const filters = { sort: "_scoutMid", sort_dir: "asc" };
  assert.ok(compareRidersByFilter(a, b, filters) < 0);
  assert.ok(compareRidersByFilter(b, a, filters) > 0);
});

test("compareRidersByFilter: _scoutMid sorterer numerisk faldende (desc)", () => {
  const a = { _scoutMid: 70 };
  const b = { _scoutMid: 81 };
  const filters = { sort: "_scoutMid", sort_dir: "desc" };
  assert.ok(compareRidersByFilter(a, b, filters) > 0);
  assert.ok(compareRidersByFilter(b, a, filters) < 0);
});

test("compareRidersByFilter: _scoutMid=null (intet synligt estimat) sorterer ALTID sidst — asc", () => {
  const scouted = { _scoutMid: 70 };
  const unscouted = { _scoutMid: null };
  const filters = { sort: "_scoutMid", sort_dir: "asc" };
  // unscouted efter scouted, uanset at 70 > 0 ville have placeret den først
  // hvis null var faldet tilbage til 0.
  assert.ok(compareRidersByFilter(unscouted, scouted, filters) > 0);
  assert.ok(compareRidersByFilter(scouted, unscouted, filters) < 0);
});

test("compareRidersByFilter: _scoutMid=null sorterer ALTID sidst — desc (ikke bare toppen fordi 0 var 'lavest')", () => {
  const scouted = { _scoutMid: 70 };
  const unscouted = { _scoutMid: null };
  const filters = { sort: "_scoutMid", sort_dir: "desc" };
  assert.ok(compareRidersByFilter(unscouted, scouted, filters) > 0);
  assert.ok(compareRidersByFilter(scouted, unscouted, filters) < 0);
});

test("compareRidersByFilter: to null _scoutMid er lige", () => {
  const filters = { sort: "_scoutMid", sort_dir: "asc" };
  assert.equal(compareRidersByFilter({ _scoutMid: null }, { _scoutMid: null }, filters), 0);
});

// ── applyRiderColumnSort: server-side rytter-DB (#3787) ─────────────────────
// Fake supabase-query-builder: fanger .order()-kaldene i stedet for at ramme
// databasen. Rytter-DB'en (RidersPage) har hverken en potentiale-kolonne
// (#1537) eller adgang til den rå potentiale (#1162) — en stale "potentiale"/
// "_scoutMid" sort-nøgle må derfor ikke stille blive tolket som "sortér efter
// værdi" (den invertérbare sidekanal #2798 advarer imod).
function fakeQuery() {
  const calls = [];
  const q = {
    order(column, opts) {
      calls.push({ column, opts });
      return q;
    },
  };
  q.calls = calls;
  return q;
}

test("applyRiderColumnSort: 'value' sorterer eksplicit på market_value (uændret, intentionelt)", () => {
  const q = fakeQuery();
  applyRiderColumnSort(q, { sort: "value", sort_dir: "desc" });
  assert.equal(q.calls[0].column, "market_value");
});

test("applyRiderColumnSort: stale 'potentiale'-nøgle falder IKKE tavst til market_value", () => {
  const q = fakeQuery();
  applyRiderColumnSort(q, { sort: "potentiale", sort_dir: "desc" });
  assert.notEqual(q.calls[0].column, "market_value");
  assert.equal(q.calls[0].column, "lastname");
});

test("applyRiderColumnSort: stale '_scoutMid'-nøgle falder IKKE tavst til market_value", () => {
  const q = fakeQuery();
  applyRiderColumnSort(q, { sort: "_scoutMid", sort_dir: "asc" });
  assert.notEqual(q.calls[0].column, "market_value");
  assert.equal(q.calls[0].column, "lastname");
});

// ── mergeRoleSortedIds (#9329) ──────────────────────────────────────────────
test("mergeRoleSortedIds: Bedste rolle sorteres efter det viste ord, ikke efter nøglen", () => {
  const strong = { climber: ["climbing", "endurance"], sprinter: ["sprint", "acceleration"], rouleur: ["flat", "tempo"] };
  const keys = ["climbing", "time_trial", "prolog", "flat", "tempo", "sprint", "acceleration", "punch", "endurance", "recovery", "durability", "descending", "cobblestone", "positioning", "aggression"];
  const rider = (id, primary_type) => ({ id, primary_type, ...Object.fromEntries(keys.map((k) => [k, strong[primary_type].includes(k) ? 95 : 10])) });
  const rows = [rider("a", "climber"), rider("b", "sprinter"), rider("c", "rouleur"), { id: "d" }];
  const roles = new Map(rows.map((r) => [r.id, riderBestRole(r).role]));
  assert.equal(roles.get("d") ?? null, null);
  assert.equal(new Set([roles.get("a"), roles.get("b"), roles.get("c")]).size, 3);
  // Ordene vender nøglernes orden om, og det danske Å står sidst, ikke som A.
  const words = { [roles.get("a")]: "Ås", [roles.get("b")]: "Bjerg", [roles.get("c")]: "Midt" };
  const order = { language: "da", label: (role) => words[role] };
  assert.deepEqual(mergeRoleSortedIds(rows, order, true), ["b", "c", "a", "d"]);
  assert.deepEqual(mergeRoleSortedIds(rows, order, false), ["a", "c", "b", "d"], "uden rolle står sidst i begge retninger");
});
