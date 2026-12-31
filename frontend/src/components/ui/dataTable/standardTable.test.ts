// #9329 · Den færdige tabels regler: standardrækkefølge, faste kolonner, telefonens
// kolonner, træk, rækkehøjde og den slukkede kontakt.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  STANDARD_COLUMN_ORDER,
  choiceColumns,
  columnProblems,
  inStandardOrder,
  phoneKeys,
  phoneOrder,
  pinnedColumns,
  sortChoices,
  type StandardColumnShape,
  viewColumnsHidden,
  viewColumnsShown,
} from "./standardColumns.ts";
import { dropTarget, edgeScroll } from "./reorderModel.ts";
import { bodyCellClass, headCellClass, pinStyle } from "./standardStyles.ts";
import { readStandardOn, writeStandardOn } from "../../../lib/tanstackTableEngine.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const col = (key: string, slot?: StandardColumnShape["slot"], extra = {}): StandardColumnShape & { sheetLabel: string } => ({
  key,
  slot,
  sheetLabel: key,
  ...extra,
});

test("ejerens låste rækkefølge (17/12)", () => {
  assert.deepEqual(
    [...STANDARD_COLUMN_ORDER],
    ["rank", "rank_change", "nation", "name", "watch", "compare", "rating", "best_role", "potential", "type", "age", "team", "value", "salary", "contract", "form", "fatigue", "status", "abilities"],
  );
});

test("en side kan udelade kolonner, men ikke bytte om på standarden", () => {
  const page = [col("sprint", "abilities"), col("climb", "abilities"), col("age", "age"), col("fame"), col("status", "status"), col("name", "name"), col("rating", "rating")];
  assert.deepEqual(inStandardOrder(page).map((c) => c.key), ["name", "rating", "age", "status", "fame", "sprint", "climb"]);
});

test("flag og navn er fastgjort sammen; rækkehandlingen til sidst", () => {
  const page = [col("nation", "nation"), col("name", "name"), col("rating", "rating"), col("bid", undefined, { stickyEnd: true, locked: true })];
  assert.deepEqual(pinnedColumns(page), { start: ["nation", "name"], end: ["bid"] });
  const choice = choiceColumns(page);
  assert.deepEqual(choice.filter((c) => c.fixed).map((c) => c.key), ["nation", "name", "bid"]);
  assert.deepEqual(choice.filter((c) => c.locked).map((c) => c.key), ["name", "bid"]);
});

test("ranglister: placeringen står fast allerførst, ændringen lige efter (ejer 23/12)", () => {
  const page = inStandardOrder([col("points"), col("change", "rank_change"), col("team", "name"), col("place", "rank")]);
  assert.deepEqual(page.map((c) => c.key), ["place", "change", "team", "points"]);
  assert.deepEqual(pinnedColumns(page).start, ["place", "change", "team"]);
  assert.deepEqual(choiceColumns(page).filter((c) => c.fixed).map((c) => c.key), ["place", "change", "team"]);
  // Kun navnet er låst; placeringen må skjules som flaget.
  assert.deepEqual(choiceColumns(page).filter((c) => c.locked).map((c) => c.key), ["team"]);
});

test("ønskestjerne og Sammenlign står lige efter navnet, Hold efter Alder", () => {
  const page = [col("team", "team"), col("value", "value"), col("compare", "compare"), col("star", "watch"), col("age", "age"), col("rating", "rating"), col("name", "name")];
  assert.deepEqual(inStandardOrder(page).map((c) => c.key), ["name", "star", "compare", "rating", "age", "team", "value"]);
});

test("telefonens standard: sidens tre kolonner først, resten som på computeren", () => {
  const order = ["rating", "potential", "type", "age", "value"];
  assert.deepEqual(phoneOrder(order, ["rating", "potential", "age"]), ["rating", "potential", "age", "type", "value"]);
  assert.deepEqual(phoneOrder(order, ["findes_ikke"]), order);
  assert.deepEqual(phoneOrder(order, null), order);
  assert.deepEqual(phoneKeys(phoneOrder(order, ["rating", "potential", "age"]), new Set(["rating"])), ["potential", "age", "type"]);
});

test("navnet forkortes aldrig: ingen linjeloft og ingen ellipse i navnefeltet", () => {
  const source = read("./StandardDataTable.tsx");
  assert.doesNotMatch(source.replace(/^\s*\/\/.*$/gm, ""), /line-clamp|truncate|text-ellipsis/);
});

test("fejl i et kolonnesæt fanges under udvikling", () => {
  assert.deepEqual(columnProblems([col("name", "name"), col("age", "age")]), []);
  assert.equal(columnProblems([col("age"), col("age")]).length, 2);
  assert.equal(columnProblems([col("name", "name"), col("a,b")]).length, 1);
  assert.equal(columnProblems([col("name", "name"), { key: "x" }]).length, 1);
});

test("træk: kolonnen lander efter midten af sin nabo, og samme plads er intet træk", () => {
  const slots = [
    { key: "a", start: 0, end: 100 },
    { key: "b", start: 100, end: 200 },
    { key: "c", start: 200, end: 300 },
  ];
  assert.deepEqual(dropTarget(slots, "a", 160), { before: "c", at: 200 });
  assert.deepEqual(dropTarget(slots, "a", 290), { before: null, at: 300 });
  assert.deepEqual(dropTarget(slots, "c", 20), { before: "a", at: 0 });
  // En dækket kolonne er ikke et mål, men den, der trækkes hen til kanten, lander foran den.
  const edge = [...slots.slice(0, 2), { ...slots[2], covered: true }, { key: "d", start: 300, end: 400, covered: true }];
  assert.deepEqual(dropTarget(edge, "a", 290), { before: "c", at: 200 });
  assert.deepEqual(dropTarget(edge, "d", 290), { before: "c", at: 200 });
  assert.equal(dropTarget(edge, "b", 290), null);
  assert.equal(dropTarget(slots, "b", 120), null);
  assert.equal(dropTarget(slots, "ukendt", 120), null);
  assert.equal(edgeScroll(150, 0, 300), 0);
  assert.ok(edgeScroll(5, 0, 300) < 0 && edgeScroll(298, 0, 300) > 0);
});

test("rækken er 33 px med mus og 45 px med finger, uden lodret luft", () => {
  const cell = bodyCellClass({ form: "table", pin: null });
  assert.match(cell, /(^| )h-\[33px\]/);
  assert.match(cell, /pointer-coarse:h-\[45px\]/);
  assert.match(cell, /(^| )py-0( |$)/);
});

test("navnet låses lige efter flaget, og faste celler er dækkende", () => {
  assert.deepEqual(pinStyle({ form: "table", pin: "name" }), { left: "var(--table-lead, 0px)" });
  assert.equal(pinStyle({ form: "full", pin: "name" }), undefined);
  for (const pin of ["lead", "name", "end"] as const) {
    assert.match(bodyCellClass({ form: "table", pin }), /sticky/);
    assert.match(bodyCellClass({ form: "table", pin }), /bg-cz-card/);
    assert.match(headCellClass({ form: "table", pin }), /z-table-corner/);
  }
});

test("slukket kontakt: den færdige tabel hentes og vælges kun af sin egen kontakt", () => {
  const engine = read("./EngineDataTable.tsx");
  assert.match(engine, /flags\[tableFlagKey\(id\)\] === true/);
  assert.match(engine, /engine\.standard \? LoadedStandardDataTable : null/);
  assert.doesNotMatch(engine, /^import .*StandardDataTable/m);
  const page = read("../../../pages/RidersPage.jsx");
  assert.match(page, /useTableEngine\("rider_database", \{ shared: true \}\)/);
});

test("et slukket svar efterlader intet på enheden", () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  writeStandardOn(storage, "team", false);
  assert.equal(store.size, 0);
  writeStandardOn(storage, "team", true);
  assert.equal(readStandardOn(storage, "team"), true);
  assert.equal(readStandardOn(storage, "auctions"), false);
  writeStandardOn(storage, "team", false);
  assert.equal(store.size, 0);
});

test("teksterne findes på alle fem sprog med de samme pladsholdere", () => {
  const texts = (lang: string) => JSON.parse(read(`../../../../public/locales/${lang}/common.json`)).table.columns as Record<string, string>;
  const holes = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
  const en = texts("en");
  for (const lang of ["da", "es", "fr", "nl"]) {
    const other = texts(lang);
    assert.deepEqual(Object.keys(other), Object.keys(en), lang);
    for (const key of Object.keys(en)) assert.deepEqual(holes(other[key]), holes(en[key]), `${lang}.${key}`);
  }
});

test("#9516: sorteringen har alle sorterbare kolonner, også dem spilleren har skjult", () => {
  const cols = [
    { key: "nation", slot: "nation" as const, sortKey: "nationality_code", sheetLabel: "Nation" },
    { key: "name", slot: "name" as const, sortKey: "firstname", sheetLabel: "Rytter" },
    { key: "watch", slot: "watch" as const, sheetLabel: "Ønskeliste" },
    { key: "rating", slot: "rating" as const, sortKey: "rating", sheetLabel: "Rating" },
    { key: "climbing", slot: "abilities" as const, sortKey: "climbing", sheetLabel: "Klatring" },
    { key: "sprint", slot: "abilities" as const, sortKey: "sprint", sheetLabel: "Sprint" },
  ];
  const choices = sortChoices(cols, ["watch", "rating", "climbing", "sprint"], new Set(["climbing"]));
  assert.deepEqual(choices.map((c) => c.key), ["nationality_code", "firstname", "rating", "sprint", "climbing"]);
  assert.equal(choices.at(-1)?.label, "Klatring");
});

test("en visning skjuler kun kolonner på computeren, når siden selv beder om det", () => {
  const options = [{ value: "overview", label: "Overblik" }, { value: "abilities", label: "Evner", hidden: ["age", "value"] }];
  const hidden = (value: string, narrow: boolean, computer?: boolean) => [...viewColumnsHidden({ value, options, computer }, narrow)];
  assert.deepEqual(hidden("abilities", true), ["age", "value"]);
  assert.deepEqual(hidden("abilities", false), [], "de andre tabeller viser alt på computer");
  assert.deepEqual(hidden("abilities", false, true), ["age", "value"]);
  assert.deepEqual(hidden("overview", false, true), []);
  assert.deepEqual([...viewColumnsHidden(null, true)], []);
});

test("en visning kan altid vise sine egne kolonner; på computer kun, når siden har skiftet dér", () => {
  const views = { value: "abilities", options: [{ value: "overview" }, { value: "abilities", hidden: ["salary"], shown: ["climbing"] }] };
  assert.deepEqual([...viewColumnsShown(views, true)], ["climbing"]);
  assert.deepEqual([...viewColumnsHidden(views, true)], ["salary"]);
  assert.deepEqual([...viewColumnsShown(views, false)], []);
  assert.deepEqual([...viewColumnsShown({ ...views, computer: true }, false)], ["climbing"]);
  assert.deepEqual([...viewColumnsShown({ ...views, computer: true, value: "overview" }, false)], []);
  assert.deepEqual([...viewColumnsShown(null, true)], []);
});
