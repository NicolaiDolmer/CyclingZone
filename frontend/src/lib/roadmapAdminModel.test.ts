import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SPLIT_SD, IDEA_TARGET, rankPlan, rankIdeas, rankIssues, isSplit, nextSortOrder, statusPatch,
  issueStatusPatch, ownOrder, movePatches, ideaPool, visibleIdeaCount, mergeItemRows,
  latestUpdateByIssue, validateTitles, fmtScore, ADMIN_TABS, HORIZONS, HORIZON_LABELS, horizonChoices, horizonLabel, DEFAULT_SORT, isAdminTab,
  tabRows, filterItems, filterIssueRows, sortRows, nextSort, tabCounts, dontKnowTotal,
  parseVotePayload, voterDivisions, filterVotes, itemPoints, categoryPoints, plottable, chartRows, categoryOf,
  ROADMAP_CATEGORIES, categoryLabel, isCategoryKey, totalScore, patchRows,
  mergeCategories, bubbleRadius, withMinVotes, CHART_MIN_VOTES, coincidentIndex, votesForItems, distinctVoters, CHART_SCOPES, SCORE_MIN, SCORE_MAX, UNKNOWN_DIVISION,
} from "./roadmapAdminModel.ts";

const row = (over = {}) => ({ item_id: "a", status: "planned", title_en: "A", title_da: "A", votes: 10,
  avg_idea: 5, avg_importance: 4, steering_score: 14, sort_order: 10, horizon: "next_week", sd_importance: 1, ...over });

test("Ved ikke (#7788): Stemmer-fanen viser punktet, totalen lægges sammen, og kolonnen kan sorteres", () => {
  const rows = [
    row({ item_id: "a", votes: 0, dont_know: 2 }),
    row({ item_id: "b", votes: 4, dont_know: "1" }),
    row({ item_id: "c", votes: 0, dont_know: 0 }),
    // Før migrationen er applied, har viewet ikke kolonnen.
    row({ item_id: "d", votes: 0 }),
  ];
  assert.deepEqual(tabRows(rows, "votes").map((r) => r.item_id), ["a", "b"]);
  assert.equal(dontKnowTotal(rows), 3);
  assert.equal(dontKnowTotal([]), 0);
  assert.deepEqual(sortRows(rows, { key: "dontKnow", dir: "desc" }).map((r) => r.item_id), ["a", "b", "c", "d"]);
});

test("rankPlan: kun planned, højeste vigtighed først, null sidst", () => {
  const r = rankPlan([row({ item_id: "a", avg_importance: 4 }), row({ item_id: "b", avg_importance: 5.1 }),
    row({ item_id: "c", avg_importance: null }), row({ item_id: "d", status: "active" })]);
  assert.deepEqual(r.map((x) => x.item_id), ["b", "a", "c"]);
});
test("rankIdeas: kun active, højeste styringsscore først", () => {
  const r = rankIdeas([row({ item_id: "a", status: "active", steering_score: 9 }),
    row({ item_id: "b", status: "active", steering_score: 21 }), row({ item_id: "c" })]);
  assert.deepEqual(r.map((x) => x.item_id), ["b", "a"]);
});
test("rankIdeas: skjulte idéer står i puljen, ikke i idé-tabellen", () => {
  const rows = [row({ item_id: "a", status: "active", approved: true }),
    row({ item_id: "b", status: "active", approved: false, votes: 2 }),
    row({ item_id: "c", status: "active", approved: false, votes: 7 }),
    row({ item_id: "d", status: "planned", approved: false })];
  assert.deepEqual(rankIdeas(rows).map((x) => x.item_id), ["a"]);
  assert.deepEqual(ideaPool(rows).map((x) => x.item_id), ["c", "b"]);
  assert.equal(visibleIdeaCount(rows), 1);
  assert.equal(IDEA_TARGET, 30);
});
test("isSplit bruger tærsklen 1,75", () => {
  assert.equal(SPLIT_SD, 1.75);
  assert.equal(isSplit(1.75), true); assert.equal(isSplit(1.74), false); assert.equal(isSplit(null), false);
});
test("rankIssues: bekræftede og indmeldte hver for sig, flest ramte først, lukkede udeladt", () => {
  const r = rankIssues([{ issue_id: "x", status: "fixing", reports: 3 }, { issue_id: "y", status: "confirmed", reports: 11 },
    { issue_id: "c", status: "checking", reports: 7 }, { issue_id: "z", status: "fixed", reports: 40 },
    { issue_id: "d", status: "dismissed", reports: 9 }]);
  assert.deepEqual(r.confirmed.map((x) => x.issue_id), ["y", "x"]);
  assert.deepEqual(r.checking.map((x) => x.issue_id), ["c"]);
});
test("nextSortOrder lægger et punkt sidst i planen med 10 i afstand", () => {
  assert.equal(nextSortOrder([row({ sort_order: 10 }), row({ sort_order: 30 })]), 40);
  assert.equal(nextSortOrder([]), 10);
});
test("statusPatch sætter og nulstiller shipped_at", () => {
  const now = "2026-10-06T10:00:00.000Z";
  assert.deepEqual(statusPatch("shipped", now), { status: "shipped", shipped_at: now });
  assert.deepEqual(statusPatch("planned", now), { status: "planned", shipped_at: null });
});
test("issueStatusPatch: rettet og lukket uden fund sætter closed_at, andre trin nulstiller", () => {
  const now = "2026-10-06T10:00:00.000Z";
  assert.deepEqual(issueStatusPatch("fixed", now), { status: "fixed", closed_at: now, updated_at: now });
  assert.deepEqual(issueStatusPatch("dismissed", now), { status: "dismissed", closed_at: now, updated_at: now });
  assert.deepEqual(issueStatusPatch("fixing", now), { status: "fixing", closed_at: null, updated_at: now });
});
test("ownOrder nummererer planlagte punkter efter ejerens sort_order", () => {
  const order = ownOrder([row({ item_id: "a", sort_order: 30 }), row({ item_id: "b", sort_order: 10 }),
    row({ item_id: "x", status: "active", sort_order: 1 })]);
  assert.deepEqual([...order.entries()], [["b", 1], ["a", 2]]);
});
test("movePatches bytter med naboen og skriver kun ændrede rækker", () => {
  const plan = [row({ item_id: "a", sort_order: 10 }), row({ item_id: "b", sort_order: 20 }), row({ item_id: "c", sort_order: 30 })];
  assert.deepEqual(movePatches(plan, "b", -1), [{ item_id: "b", sort_order: 10 }, { item_id: "a", sort_order: 20 }]);
  assert.deepEqual(movePatches(plan, "a", -1), []);
  assert.deepEqual(movePatches(plan, "c", 1), []);
});
test("movePatches nummererer om, når naboerne har samme sort_order", () => {
  const plan = [row({ item_id: "a", sort_order: 0 }), row({ item_id: "b", title_en: "B", sort_order: 0 })];
  assert.deepEqual(movePatches(plan, "b", -1), [{ item_id: "b", sort_order: 10 }, { item_id: "a", sort_order: 20 }]);
});
test("mergeItemRows lægger kontakt-felterne fra roadmap_items på view-rækkerne", () => {
  const merged = mergeItemRows([row({ item_id: "a" }), row({ item_id: "b" })],
    [{ id: "a", flag_key: "training_groups", beta_since: "2026-10-01T00:00:00Z", beta_soon: false, live_soon: true }]);
  assert.equal(merged[0].flag_key, "training_groups");
  assert.equal(merged[0].live_soon, true);
  assert.equal(merged[1].flag_key, null);
  assert.equal(merged[1].beta_soon, false);
});
test("latestUpdateByIssue giver den nyeste opdatering pr. fejl", () => {
  const m = latestUpdateByIssue([
    { issue_id: "k", body_da: "gammel", created_at: "2026-10-01T00:00:00Z" },
    { issue_id: "k", body_da: "ny", created_at: "2026-10-03T00:00:00Z" },
    { issue_id: "j", body_da: "eneste", created_at: "2026-09-01T00:00:00Z" },
  ]);
  assert.equal(m.get("k")?.body_da, "ny");
  assert.equal(m.get("j")?.body_da, "eneste");
});
test("validateTitles kræver begge titler", () => {
  assert.equal(validateTitles("A", "B"), true);
  assert.equal(validateTitles(" ", "B"), false);
  assert.equal(validateTitles("A", null), false);
});
test("fmtScore bruger dansk komma og tankestreg for tomt", () => {
  assert.equal(fmtScore(5.1), "5,10");
  assert.equal(fmtScore(21.37, 1), "21,4");
  assert.equal(fmtScore(null), "–");
  assert.equal(fmtScore("4.5"), "4,50");
});

// --- Faner, filtre og sortering (#6204) ---
const mix = [
  row({ item_id: "i1", status: "active", engine: "races", votes: 3, steering_score: 9, issue_ref: 120 }),
  row({ item_id: "i2", status: "active", engine: "market", votes: 8, steering_score: 20, approved: false }),
  row({ item_id: "p1", status: "planned", engine: "races", horizon: "this_week", avg_importance: 5, sort_order: 20, issue_ref: 1205 }),
  row({ item_id: "p2", status: "planned", engine: "training", horizon: "y2027", avg_importance: 4, sort_order: 10 }),
  row({ item_id: "g1", status: "in_progress", engine: "club", votes: 0 }),
  row({ item_id: "s1", status: "shipped", engine: "races", votes: 5, shipped_at: "2026-10-01T00:00:00Z" }),
  row({ item_id: "s2", status: "shipped", engine: "races", votes: 0, shipped_at: "2026-10-09T00:00:00Z" }),
  row({ item_id: "a1", status: "archived", horizon: "y2027", votes: 2 }),
];
const ids = (rs: { item_id: string }[]) => rs.map((r) => r.item_id);

test("fanerne er de syv aftalte, og isAdminTab afviser andet", () => {
  assert.deepEqual(ADMIN_TABS.map((t) => t.label), ["Idéer", "Planlagt", "I gang", "Færdigt", "Kendte fejl", "2027", "Stemmer"]);
  assert.equal(isAdminTab("y2027"), true);
  assert.equal(isAdminTab("roadmap"), false);
  assert.equal(isAdminTab(null), false);
});
test("horisont-vælgeren tilbyder faste milepæle og uden tid", () => {
  assert.equal(HORIZON_LABELS.season_6_start, "Starten af sæson 6");
  assert.equal(HORIZON_LABELS.q1_2027, "Q1 2027");
  assert.ok(!(HORIZONS as readonly string[]).includes("later"));
  for (const h of ["season_6_start", "season_6", "q1_2027", "unscheduled"]) {
    assert.ok((HORIZONS as readonly string[]).includes(h), h);
    assert.ok(HORIZON_LABELS[h], h);
  }
});
test("horisont-vælgeren tilbyder de kommende måneder først, også over et årsskift (#9136)", () => {
  assert.deepEqual(horizonChoices(new Date("2026-12-31T12:00:00Z")).slice(0, 5), ["2026-12", "2027-01", "2027-02", "2027-03", "season_6_start"]);
  assert.equal(horizonLabel("2027-01"), "Januar 2027");
  // En måned i 2027 er et nært løfte og står under Planlagt, ikke under 2027-fanen.
  const jan = [{ item_id: "m", status: "planned", title_en: "M", horizon: "2027-01" }];
  assert.deepEqual([ids(tabRows(jan, "planned")), ids(tabRows(jan, "y2027"))], [["m"], []]);
});
test("tabRows: hver fane får sine rækker, 2027 på tværs af status uden færdige", () => {
  assert.deepEqual(ids(tabRows(mix, "ideas")), ["i1", "i2"]);
  assert.deepEqual(ids(tabRows(mix, "planned")), ["p1"]);
  assert.deepEqual(ids(tabRows(mix, "in_progress")), ["g1"]);
  assert.deepEqual(ids(tabRows(mix, "shipped")), ["s1", "s2"]);
  assert.deepEqual(ids(tabRows(mix, "y2027")), ["p2"]);
  assert.deepEqual(ids(tabRows(mix, "votes")).sort(), ["a1", "i1", "i2", "p1", "p2", "s1"].sort());
});
test("filterItems: område, status, horisont og issue kombineres; tomt filter slipper alt igennem", () => {
  assert.equal(filterItems(mix, {}).length, mix.length);
  assert.deepEqual(ids(filterItems(mix, { area: "races" })), ["i1", "p1", "s1", "s2"]);
  assert.deepEqual(ids(filterItems(mix, { area: "races", status: "shipped" })), ["s1", "s2"]);
  assert.deepEqual(ids(filterItems(mix, { horizon: "y2027" })), ["p2", "a1"]);
  assert.deepEqual(ids(filterItems(mix, { issue: "#12" })), ["i1", "p1"]);
  assert.deepEqual(ids(filterItems(mix, { issue: "1205" })), ["p1"]);
  assert.deepEqual(filterItems(mix, { issue: "999" }), []);
});
test("filterIssueRows filtrerer på område, trin og issue-nummer", () => {
  const issues = [
    { issue_id: "x", status: "confirmed", area: "races", issue_ref: 77 },
    { issue_id: "y", status: "checking", area: "market", issue_ref: null },
  ];
  assert.deepEqual(filterIssueRows(issues, { area: "races" }).map((i) => i.issue_id), ["x"]);
  assert.deepEqual(filterIssueRows(issues, { status: "checking" }).map((i) => i.issue_id), ["y"]);
  assert.deepEqual(filterIssueRows(issues, { issue: "7" }).map((i) => i.issue_id), ["x"]);
});
test("sortRows: tal begge veje, tomme værdier altid sidst", () => {
  const rs = [row({ item_id: "a", votes: 5 }), row({ item_id: "b", votes: null }), row({ item_id: "c", votes: 9 })];
  assert.deepEqual(ids(sortRows(rs, { key: "votes", dir: "desc" })), ["c", "a", "b"]);
  assert.deepEqual(ids(sortRows(rs, { key: "votes", dir: "asc" })), ["a", "c", "b"]);
});
test("sortRows: tomme værdier følger ejerens rækkefølge indbyrdes, efter de bedømte (Codex P2)", () => {
  const rs = [row({ item_id: "u2", avg_importance: null, sort_order: 2 }), row({ item_id: "r", avg_importance: 4, sort_order: 9 }),
    row({ item_id: "u1", avg_importance: null, sort_order: 1 })];
  assert.deepEqual(ids(sortRows(rs, { key: "importance", dir: "desc" })), ["r", "u1", "u2"]);
  assert.deepEqual(ids(sortRows(rs, { key: "importance", dir: "asc" })), ["r", "u1", "u2"]);
});
test("sortRows: tekst efter dansk rækkefølge og stabil ved lighed", () => {
  const rs = [row({ item_id: "a", title_da: "Zebra" }), row({ item_id: "b", title_da: "Ægir" }),
    row({ item_id: "c", title_da: "Bue" }), row({ item_id: "d", title_da: "Bue" })];
  assert.deepEqual(ids(sortRows(rs, { key: "title", dir: "asc" })), ["c", "d", "a", "b"]);
});
test("sortRows dækker styringsscore, vigtighed, rækkefølge og dato", () => {
  assert.deepEqual(ids(sortRows(mix.filter((r) => r.status === "active"), { key: "score", dir: "desc" })), ["i2", "i1"]);
  assert.deepEqual(ids(sortRows(tabRows(mix, "planned").concat(tabRows(mix, "y2027")), { key: "importance", dir: "desc" })), ["p1", "p2"]);
  assert.deepEqual(ids(sortRows(tabRows(mix, "planned").concat(tabRows(mix, "y2027")), { key: "own", dir: "asc" })), ["p2", "p1"]);
  assert.deepEqual(ids(sortRows(tabRows(mix, "shipped"), { key: "date", dir: "desc" })), ["s2", "s1"]);
});
test("sortRows: ved lighed gælder ejerens rækkefølge og så titlen", () => {
  const rs = [row({ item_id: "a", avg_importance: 4, sort_order: 30, title_en: "A" }),
    row({ item_id: "b", avg_importance: 4, sort_order: 10, title_en: "B" }),
    row({ item_id: "c", avg_importance: 4, sort_order: 10, title_en: "A2" })];
  assert.deepEqual(ids(sortRows(rs, { key: "importance", dir: "desc" })), ["c", "b", "a"]);
  assert.deepEqual(ids(sortRows(rs, { key: "own", dir: "asc" })), ["c", "b", "a"]);
});
test("sortRows med ukendt nøgle ændrer ikke rækkefølgen", () => {
  assert.deepEqual(ids(sortRows(mix, { key: "findes-ikke", dir: "asc" })), ids(mix));
});
test("sortRows sorterer fejl på ramte og dage åben", () => {
  const issues = [{ issue_id: "x", reports: 2, days_open: 9 }, { issue_id: "y", reports: 7, days_open: 1 }];
  assert.deepEqual(sortRows(issues, { key: "reports", dir: "desc" }).map((i) => i.issue_id), ["y", "x"]);
  assert.deepEqual(sortRows(issues, { key: "days", dir: "desc" }).map((i) => i.issue_id), ["x", "y"]);
});
test("nextSort vender retningen på samme nøgle og vælger fornuftig start på ny", () => {
  assert.deepEqual(nextSort({ key: "votes", dir: "desc" }, "votes"), { key: "votes", dir: "asc" });
  assert.deepEqual(nextSort({ key: "votes", dir: "desc" }, "title"), { key: "title", dir: "asc" });
  assert.deepEqual(nextSort({ key: "title", dir: "asc" }, "score"), { key: "score", dir: "desc" });
});
test("DEFAULT_SORT har en sortering til hver fane", () => {
  for (const t of ADMIN_TABS) assert.ok(DEFAULT_SORT[t.key], t.key);
});
test("tabCounts tæller åbne fejl og rækker pr. fane", () => {
  const c = tabCounts(mix, [{ issue_id: "x", status: "confirmed" }, { issue_id: "y", status: "fixed" }]);
  assert.equal(c.ideas, 2); assert.equal(c.planned, 1); assert.equal(c.shipped, 2); assert.equal(c.issues, 1); assert.equal(c.y2027, 1);
});
test("mergeItemRows tager datoerne med fra roadmap_items", () => {
  const m = mergeItemRows([row({ item_id: "a" })],
    [{ id: "a", flag_key: null, beta_since: null, beta_soon: false, live_soon: false, shipped_at: "2026-10-09T00:00:00Z" }]);
  assert.equal(m[0].shipped_at, "2026-10-09T00:00:00Z");
  assert.equal(m[0].created_at, null);
});

// ── Grafen (#7789) ───────────────────────────────────────────────────────────
// Tre stemmere: 0 = div 1 aktiv, 1 = div 2 inaktiv, 2 = uden hold (ukendt) aktiv.
const payload = {
  voters: [[1, true], [2, false], [null, true]],
  votes: [
    ["a", 0, 6, 5], ["a", 1, 2, 1], ["a", 2, null, null],
    ["b", 0, 4, null], ["b", 2, 5, 3],
  ],
};

test("parseVotePayload godtager RPC-formen og afviser alt andet", () => {
  const p = parseVotePayload(payload);
  assert.ok(p);
  assert.equal(p.votes.length, 5);
  for (const bad of [null, [], {}, { voters: [], votes: {} }, { voters: [[1, "ja"]], votes: [] },
    { voters: [[1, true]], votes: [["a", 3, 4, 4]] }, { voters: [[1, true]], votes: [["a", 0, "4", 4]] }]) {
    assert.equal(parseVotePayload(bad), null, JSON.stringify(bad));
  }
});

test("voterDivisions sorterer tal og lægger ukendt sidst", () => {
  assert.deepEqual(voterDivisions(parseVotePayload(payload)), ["1", "2", UNKNOWN_DIVISION]);
  assert.deepEqual(voterDivisions(null), []);
});

test("filterVotes: aktive managere og division, hver for sig og sammen", () => {
  const p = parseVotePayload(payload)!;
  assert.equal(filterVotes(p, {}).length, 5);
  assert.deepEqual(filterVotes(p, { activeOnly: true }).map((v) => v[1]), [0, 2, 0, 2]);
  assert.deepEqual(filterVotes(p, { division: "2" }).map((v) => v[1]), [1]);
  assert.deepEqual(filterVotes(p, { division: UNKNOWN_DIVISION }).map((v) => v[1]), [2, 2]);
  assert.equal(filterVotes(p, { activeOnly: true, division: "2" }).length, 0);
});

test("itemPoints regner snit, stemmere, Ved ikke og uenighed på de filtrerede stemmer", () => {
  const rows = [row({ item_id: "a", engine: "races" }), row({ item_id: "b", engine: "training", category: "training" }),
    row({ item_id: "c", engine: "races" })];
  const pts = itemPoints(rows, parseVotePayload(payload)!.votes);
  const a = pts.find((p) => p.key === "a")!;
  assert.deepEqual([a.x, a.y, a.voters, a.dontKnow], [3, 4, 2, 1]);
  assert.equal(a.sd, 2.83);
  assert.equal(a.split, true);
  const b = pts.find((p) => p.key === "b")!;
  assert.deepEqual([b.x, b.y, b.voters, b.category], [3, 4.5, 2, "Træning"]);
  // Uden stemmer kan punktet ikke tegnes, men listen beholder det.
  const c = pts.find((p) => p.key === "c")!;
  assert.deepEqual([c.x, c.y, c.voters, c.sd], [null, null, 0, null]);
  assert.deepEqual(plottable(pts).map((p) => p.key), ["a", "b"]);
  // Kun aktive: stemmer 1 (2/1) falder ud.
  const active = itemPoints(rows, filterVotes(parseVotePayload(payload)!, { activeOnly: true }));
  assert.deepEqual([active[0].x, active[0].y, active[0].voters, active[0].sd], [5, 6, 1, null]);
});

test("itemPoints uden stemme-rækker bruger viewets tal (før migrationen er applied)", () => {
  const [p] = itemPoints([row({ item_id: "a", avg_idea: "4.5", avg_importance: 3, votes: 7, sd_importance: 2, dont_know: 1 })], null);
  assert.deepEqual([p.x, p.y, p.voters, p.dontKnow, p.split], [4.5, 3, 7, 1, true]);
});

test("categoryPoints: faste kategorier, stemmere tælles én gang pr. kategori, tidligere motor giver standardkategori", () => {
  const rows = [row({ item_id: "a", category: "race_film" }), row({ item_id: "b", category: "race_film" }),
    row({ item_id: "c", category: "  ", engine: "club" })];
  const cats = categoryPoints(rows, parseVotePayload(payload)!.votes);
  const film = cats.find((c) => c.key === "Løb")!;
  // a: 6, 2 (+ Ved ikke); b: 4, 5. Stemmer 0 og 2 stemte på begge.
  assert.deepEqual([film.y, film.x, film.voters, film.dontKnow, film.items], [4.25, 3, 3, 1, 2]);
  const none = cats.find((c) => c.key === "Klubben")!;
  assert.deepEqual([none.voters, none.items, none.x], [0, 1, null]);
});

test("categoryPoints uden stemme-rækker vægter viewets snit med antal stemmer", () => {
  const rows = [row({ item_id: "a", category: "training", avg_importance: 6, avg_idea: 6, votes: 3, idea_votes: 1 }),
    row({ item_id: "b", category: "training", avg_importance: 2, avg_idea: 2, votes: 1, idea_votes: 1 })];
  const [c] = categoryPoints(rows, null);
  assert.deepEqual([c.y, c.x, c.voters], [5, 4, 4]);
});

test("withMinVotes: kun punkter med mindst 10 stemmer (#8969)", () => {
  const rows = [row({ item_id: "a", votes: 9 }), row({ item_id: "b", votes: 10 }),
    row({ item_id: "c", votes: "25" }), row({ item_id: "d", votes: null })];
  assert.deepEqual(withMinVotes(rows, CHART_MIN_VOTES).map((r) => r.item_id), ["b", "c"]);
  assert.equal(withMinVotes(rows, 0).length, 4);
});

test("chartRows og categoryOf", () => {
  const rows = [row({ item_id: "a", status: "active" }), row({ item_id: "b", status: "planned" }),
    row({ item_id: "c", status: "shipped" }), row({ item_id: "d", status: "in_progress" })];
  assert.deepEqual(chartRows(rows, "open").map((r) => r.item_id), ["a", "b", "d"]);
  assert.deepEqual(chartRows(rows, "ideas").map((r) => r.item_id), ["a"]);
  assert.deepEqual(chartRows(rows, "planned").map((r) => r.item_id), ["b"]);
  assert.equal(CHART_SCOPES.length, 3);
  assert.equal(categoryOf(row({ category: "race_engine" })), "Løb");
  assert.equal(categoryOf(row({ category: null })), "Klubben");
  // Gammel fritekst er ikke en fast kategori.
  assert.equal(categoryOf(row({ category: " Live " })), "Klubben");
});

test("de 19 faste kategorier har unikke nøgler og navne og passer i kolonnen (1-40 tegn)", () => {
  assert.equal(ROADMAP_CATEGORIES.length, 19);
  assert.equal(new Set(ROADMAP_CATEGORIES.map((c) => c.key)).size, 19);
  assert.equal(new Set(ROADMAP_CATEGORIES.map((c) => c.label)).size, 19);
  for (const c of ROADMAP_CATEGORIES) assert.ok(c.key.length >= 1 && c.key.length <= 40, c.key);
  assert.equal(categoryLabel("rider_profile"), "Rytterprofil & historik");
  assert.equal(categoryLabel("tech"), "Teknik og udseende");
  assert.equal(isCategoryKey("app"), false);
  assert.equal(isCategoryKey("social"), true);
  assert.equal(isCategoryKey("Socialt & forum"), false);
  assert.equal(isCategoryKey(null), false);
});

test("mergeCategories henter kategorien fra roadmap_items", () => {
  const m = mergeCategories([row({ item_id: "a" }), row({ item_id: "b" })], [{ id: "a", category: "market" }]);
  assert.deepEqual(m.map((r) => r.category), ["market", null]);
});

test("totalScore: God idé x Vigtighed på 1 decimal, mangler den ene er der ingen samlet", () => {
  assert.equal(totalScore(4.5, 3), 13.5);
  assert.equal(totalScore("4.33", "3.67"), 15.9);
  assert.equal(totalScore(5, 5), 25);
  assert.equal(totalScore(null, 4), null);
  assert.equal(totalScore(4, undefined), null);
  assert.equal(totalScore("", 4), null);
});

test("sortering på Samlet: faldende som standard i Idéer, tomme (planlagte uden idé-score) sidst begge veje", () => {
  assert.deepEqual(DEFAULT_SORT.ideas, { key: "total", dir: "desc" });
  const rs = [
    row({ item_id: "lav", avg_idea: 2, avg_importance: 2 }),
    row({ item_id: "tom", avg_idea: null, avg_importance: 6 }),
    row({ item_id: "høj", avg_idea: 5, avg_importance: 5 }),
    row({ item_id: "mid", avg_idea: 4, avg_importance: 3 }),
  ];
  assert.deepEqual(ids(sortRows(rs, DEFAULT_SORT.ideas)), ["høj", "mid", "lav", "tom"]);
  assert.deepEqual(ids(sortRows(rs, { key: "total", dir: "asc" })), ["lav", "mid", "høj", "tom"]);
  assert.deepEqual(nextSort({ key: "title", dir: "asc" }, "total"), { key: "total", dir: "desc" });
  // Vigtighed og God idé kan sorteres hver for sig.
  assert.deepEqual(ids(sortRows(rs, { key: "importance", dir: "desc" })), ["tom", "høj", "mid", "lav"]);
  assert.deepEqual(ids(sortRows(rs, { key: "idea", dir: "desc" })), ["høj", "mid", "lav", "tom"]);
});

test("patchRows lægger ændringen på de nævnte rækker uden at røre resten", () => {
  const rs = [row({ item_id: "a", sort_order: 10 }), row({ item_id: "b", sort_order: 20 })];
  const out = patchRows(rs, [{ item_id: "b", sort_order: 5, horizon: "this_week" }]);
  assert.equal(out[0], rs[0]);
  assert.deepEqual([out[1].sort_order, out[1].horizon, out[1].title_en], [5, "this_week", "A"]);
  assert.equal(patchRows(rs, []), rs);
  // Omrangering på stedet: rækkefølgen følger de nye sort_order med det samme.
  const moved = patchRows(rs, movePatches(rs, "b", -1));
  assert.deepEqual([...ownOrder(moved).entries()], [["b", 1], ["a", 2]]);
});

test("bubbleRadius: mindst klikbar, størst ved flest stemmere, aldrig over loftet", () => {
  assert.equal(bubbleRadius(0, 10), 1.2);
  assert.equal(bubbleRadius(10, 10), 4.2);
  assert.equal(bubbleRadius(40, 10), 4.2);
  assert.ok(bubbleRadius(3, 10) < bubbleRadius(6, 10));
  assert.equal(bubbleRadius(5, 0), 1.2);
  assert.deepEqual([SCORE_MIN, SCORE_MAX], [1, 6]);
});

test("stemmere tælles kun på de punkter, grafen viser", () => {
  const votes = parseVotePayload(payload)!.votes;
  assert.equal(distinctVoters(votes), 3);
  // Kun b: stemmer 0 og 2 (stemmer 1 stemte kun på a).
  assert.equal(distinctVoters(votesForItems(votes, ["b"])), 2);
  // Ved ikke alene gør ingen til stemmer.
  assert.equal(distinctVoters(votesForItems(votes, ["a"])), 2);
  assert.equal(distinctVoters(votesForItems(votes, [])), 0);
});

test("coincidentIndex: bobler på samme sted får hvert sit nummer, andre står stille", () => {
  const p = (key: string, x: number | null, y: number | null) => ({ key, label: key, x, y, voters: 1, dontKnow: 0, sd: null, split: false, category: "c" });
  const m = coincidentIndex([p("b", 4, 4), p("a", 4, 4), p("c", 3, 4), p("d", 4, 4)]);
  assert.deepEqual([m.get("a"), m.get("b"), m.get("d"), m.get("c")], [0, 1, 2, 0]);
});

test("sortering på uenighed (sd)", () => {
  const rows = [row({ item_id: "a", sd_importance: 1 }), row({ item_id: "b", sd_importance: 2.5 }), row({ item_id: "c", sd_importance: null })];
  assert.deepEqual(sortRows(rows, { key: "sd", dir: "desc" }).map((r) => r.item_id), ["b", "a", "c"]);
});
