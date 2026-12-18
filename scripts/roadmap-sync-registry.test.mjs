import { test } from "node:test";
import assert from "node:assert/strict";

import { AREAS } from "./generate-feature-status.mjs";
import { AREA_ENGINE, itemFromEntry, planSync, handmadeIssueRefs, formatPlan, parseArgs } from "./roadmap-sync-registry.mjs";

const ENGINES = ["races", "training", "youth", "market", "club"];
const entry = (o) => ({
  id: "stage-page",
  area: "race-day",
  state: "beta",
  flag: "stage_page_v2",
  roadmap_en: "New stage page",
  roadmap_da: "Ny etapeside",
  ...o,
});

test("AREA_ENGINE daekker alle registrets areas med et lovligt engine", () => {
  for (const area of AREAS) {
    assert.ok(ENGINES.includes(AREA_ENGINE[area]), `area ${area} mangler et lovligt engine`);
  }
});

test("itemFromEntry: skjult idé med kategori, publish_on_beta og epic -> issue_ref", () => {
  assert.deepEqual(itemFromEntry(entry({ epic: "6100" }), 70), {
    engine: "races",
    category: "races",
    sort_order: 70,
    title_en: "New stage page",
    title_da: "Ny etapeside",
    approved: false,
    publish_on_beta: true,
    status: "active",
    horizon: "unscheduled",
    issue_ref: 6100,
    flag_key: "stage_page_v2",
  });
  const later = itemFromEntry(entry({ roadmap_horizon: "q1_2027" }));
  assert.equal(later.horizon, "q1_2027");
  assert.equal(later.status, "active");
  assert.equal(itemFromEntry(entry({ roadmap_horizon: "2027-01" })).horizon, "2027-01");
  assert.equal(itemFromEntry(entry({ roadmap_horizon: "next_week" })).horizon, "unscheduled");
  assert.equal(later.issue_ref, null);
});

test("planSync: opretter kun poster med tekst og flag, som ikke allerede har et punkt", () => {
  const entries = [
    entry({ id: "a", flag: "flag_a" }),
    entry({ id: "b", flag: "flag_b" }),
    entry({ id: "c", flag: "flag_c", roadmap_en: undefined, roadmap_da: undefined }),
    entry({ id: "d", flag: undefined }),
    entry({ id: "e", flag: "flag_e", state: "retired" }),
    entry({ id: "f", flag: "flag_f", state: "live" }),
  ];
  const plan = planSync({ entries, existingFlagKeys: ["flag_b"] });
  assert.deepEqual(plan.inserts.map((p) => p.id), ["a"]);
  assert.deepEqual(plan.skipped.map((s) => s.id), ["d", "e", "f"]);
});

test("planSync: kun spillervendte pre-live poster (ikke spec/idea/ops) (#6694)", () => {
  const entries = [
    entry({ id: "b", flag: "fb", state: "building" }),
    entry({ id: "s", flag: "fs", state: "spec" }),
    entry({ id: "i", flag: "fi", state: "idea" }),
    entry({ id: "o", flag: "fo", state: "beta", area: "ops" }),
  ];
  const plan = planSync({ entries, existingFlagKeys: [] });
  assert.deepEqual(plan.inserts.map((p) => p.id), ["b"]);
  assert.deepEqual(plan.skipped.map((s) => s.id), ["s", "i", "o"]);
});

test("planSync: sync saetter aldrig approved = true, uanset registrets state", () => {
  const plan = planSync({
    entries: [entry({ id: "a", flag: "fa", state: "beta" }), entry({ id: "b", flag: "fb", state: "building" })],
    existingFlagKeys: [],
  });
  for (const p of plan.inserts) {
    assert.equal(p.row.approved, false, p.id);
    assert.equal(p.row.publish_on_beta, true, p.id);
  }
});

test("planSync: nye punkter laegges sidst i planen med 10 i afstand, i registrets raekkefoelge", () => {
  const plan = planSync({
    entries: [entry({ id: "a", flag: "fa" }), entry({ id: "b", flag: "fb" }), entry({ id: "c", flag: "fc" })],
    existingFlagKeys: ["fb"],
    maxSortOrder: 996,
  });
  assert.deepEqual(plan.inserts.map((p) => [p.id, p.row.sort_order]), [["a", 1006], ["c", 1016]]);
  const empty = planSync({ entries: [entry({ id: "a", flag: "fa" })], existingFlagKeys: [] });
  assert.equal(empty.inserts[0].row.sort_order, 10);
});

test("planSync er idempotent: anden koersel efter oprettelse planlaegger intet", () => {
  const entries = [entry({ id: "a", flag: "flag_a" }), entry({ id: "b", flag: "flag_b" })];
  const first = planSync({ entries, existingFlagKeys: [] });
  assert.equal(first.inserts.length, 2);
  const second = planSync({ entries, existingFlagKeys: first.inserts.map((p) => p.row.flag_key) });
  assert.equal(second.inserts.length, 0);
});

test("planSync: to poster med samme flag giver kun eet punkt", () => {
  const plan = planSync({
    entries: [entry({ id: "a", flag: "same" }), entry({ id: "b", flag: "same" })],
    existingFlagKeys: [],
  });
  assert.deepEqual(plan.inserts.map((p) => p.id), ["a"]);
});

test("planSync: et ukoblet punkt for samme opgave (issue_ref = epic) faar ingen dublet (#8129)", () => {
  const entries = [
    entry({ id: "tactics", flag: "tactics_ready", epic: "7864" }),
    entry({ id: "other", flag: "other_flag", epic: "9001" }),
    entry({ id: "no-epic", flag: "no_epic_flag" }),
  ];
  const plan = planSync({ entries, existingFlagKeys: [], existingIssueRefs: [7864] });
  assert.deepEqual(plan.inserts.map((p) => p.id), ["other", "no-epic"]);
  assert.deepEqual(plan.skipped.map((s) => s.id), ["tactics"]);
  assert.match(plan.skipped[0].reason, /#7864.*tactics_ready/);
  // Er kontakten allerede koblet, springes posten tavst over som foer.
  const linked = planSync({ entries, existingFlagKeys: ["tactics_ready"], existingIssueRefs: [7864] });
  assert.deepEqual(linked.skipped, []);
  // Uden existingIssueRefs er adfaerden uaendret.
  assert.equal(planSync({ entries, existingFlagKeys: [] }).inserts.length, 3);
});

test("12/11-forloebet (#8065): stemt punkt uden flag_key giver 0 nye raekker, ogsaa ved flere kandidater", () => {
  const rows = [
    { flag_key: null, status: "planned", issue_ref: 8058, sort_order: 10 }, // det stemte punkt
    { flag_key: null, status: "planned", issue_ref: 8058, sort_order: 20 }, // endnu en kandidat
    { flag_key: null, status: "archived", issue_ref: 9001, sort_order: 30 }, // arkiveret blokerer ikke
    { flag_key: "other_flag", status: "planned", issue_ref: 9002, sort_order: 40 }, // koblet blokerer ikke
    { flag_key: null, status: "planned", issue_ref: null, sort_order: 50 },
  ];
  assert.deepEqual(handmadeIssueRefs(rows), [8058, 8058]);
  const entries = [
    entry({ id: "auto-accept", flag: "market_auto_accept", epic: "8058", state: "building" }),
    entry({ id: "archived-epic", flag: "archived_epic_flag", epic: "9001" }),
  ];
  const plan = planSync({ entries, existingFlagKeys: ["other_flag"], existingIssueRefs: handmadeIssueRefs(rows) });
  assert.deepEqual(plan.inserts.map((p) => p.id), ["archived-epic"]);
  assert.deepEqual(plan.skipped.map((s) => s.id), ["auto-accept"]);
});

test("formatPlan skelner dry-run fra apply", () => {
  const plan = planSync({ entries: [entry({})], existingFlagKeys: [] });
  assert.match(formatPlan(plan, { apply: false }), /dry-run/);
  assert.match(formatPlan(plan, { apply: false }), /--apply/);
  assert.match(formatPlan(plan, { apply: true }), /^Opretter 1/);
  assert.match(formatPlan({ inserts: [], skipped: [] }, { apply: false }), /ingen/);
});

test("parseArgs: dry-run er default, ukendte argumenter fejler", () => {
  assert.deepEqual(parseArgs([]), { apply: false });
  assert.deepEqual(parseArgs(["--apply"]), { apply: true });
  assert.throws(() => parseArgs(["--force"]), /Ukendt argument/);
});
