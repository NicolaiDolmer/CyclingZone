// #9329/#9466 · Kolonnevalgets regler: gamle valg overlever nye, ukendte og fjernede kolonner.
import test from "node:test";
import assert from "node:assert/strict";
import {
  changeHidden,
  changeOrder,
  insertMissing,
  legacyShownMap,
  legacyVisibleList,
  moveBefore,
  moveStep,
  parseHidden,
  parseOrder,
  placeLike,
  serializeHidden,
  serializeOrder,
  type ChoiceColumn,
} from "./tableColumnChoice.ts";

const COLUMNS: ChoiceColumn[] = [
  { key: "name", locked: true, fixed: true },
  { key: "rating" },
  { key: "age" },
  { key: "value" },
  { key: "wins", defaultHidden: true },
];
const ORDER = ["rating", "age", "value", "wins"];
const storage = (value: unknown) => ({ getItem: () => (value === undefined ? null : JSON.stringify(value)) });

test("tomt valg er tabellens standard: alt vist undtagen det, der er skjult som standard", () => {
  assert.deepEqual([...parseHidden("", COLUMNS)], ["wins"]);
  assert.deepEqual(parseOrder("", ORDER), ORDER);
  assert.equal(serializeHidden(new Set(["wins"]), COLUMNS), "");
  assert.equal(serializeOrder(ORDER, ORDER), "");
});

test("skjulte og tilvalgte kolonner kommer uændret tilbage", () => {
  const text = serializeHidden(new Set(["age"]), COLUMNS);
  assert.equal(text, "age,+wins");
  assert.deepEqual([...parseHidden(text, COLUMNS)], ["age"]);
});

test("navnet kan aldrig skjules, heller ikke af et gammelt eller ødelagt valg", () => {
  assert.equal(parseHidden("name,age", COLUMNS).has("name"), false);
  assert.equal(serializeHidden(new Set(["name"]), COLUMNS).includes("name"), false);
});

test("en kolonne, tabellen ikke kender nu, bliver stående i det gemte valg", () => {
  const hidden = parseHidden("seasonal,age", COLUMNS);
  assert.deepEqual([...hidden].sort(), ["age", "wins"]);
  assert.match(serializeHidden(hidden, COLUMNS, "seasonal,age"), /seasonal/);
  const order = parseOrder("value,seasonal,rating", ORDER);
  assert.equal(order.includes("seasonal"), false);
  assert.match(serializeOrder(order, ORDER, "value,seasonal,rating"), /value,seasonal/);
  // Også når denne visning er tilbage i standarden: den anden visnings orden slettes ikke.
  assert.match(serializeOrder(ORDER, ORDER, "value,seasonal,rating"), /seasonal/);
});

test("en ny kolonne sættes ind efter sin nabo i standarden, spillerens orden består", () => {
  assert.deepEqual(parseOrder("value,rating,wins", ORDER), ["value", "rating", "age", "wins"]);
  assert.deepEqual(insertMissing(["b"], ["a", "b", "c"]), ["a", "b", "c"]);
});

test("dubletter og mellemrum i det gemte valg gør ingen skade", () => {
  assert.deepEqual(parseOrder(" value ,value,,rating", ORDER).filter((k) => k === "value").length, 1);
});

test("flyt foran en anden kolonne, sidst og til samme plads", () => {
  assert.deepEqual(moveBefore(ORDER, "value", "rating"), ["value", "rating", "age", "wins"]);
  assert.deepEqual(moveBefore(ORDER, "rating", null), ["age", "value", "wins", "rating"]);
  assert.equal(moveBefore(ORDER, "rating", "age"), ORDER);
  assert.equal(moveBefore(ORDER, "ukendt", "age"), ORDER);
});

test("ét trin springer skjulte kolonner over og stopper i enderne", () => {
  assert.deepEqual(moveStep(ORDER, "rating", 1, new Set(["age"])), ["age", "value", "rating", "wins"]);
  assert.deepEqual(moveStep(ORDER, "value", -1, new Set(["age"])), ["value", "rating", "age", "wins"]);
  assert.equal(moveStep(ORDER, "rating", -1), ORDER);
  assert.equal(moveStep(ORDER, "wins", 1), ORDER);
});

test("gamle valg på enheden: listen over synlige og { nøgle: vist }", () => {
  const list = legacyVisibleList("x", ["age", "value"]);
  assert.deepEqual([...(list(storage(["age"]), COLUMNS) ?? [])], ["value"]);
  assert.equal(list(storage(undefined), COLUMNS), null);
  assert.equal(list({ getItem: () => "{ødelagt" }, COLUMNS), null);
  const map = legacyShownMap("x");
  assert.deepEqual([...(map(storage({ age: false, wins: true }), COLUMNS) ?? [])], ["age", "+wins"]);
  // Kolonner fra tabellens anden visning føres med, så et valg dér ikke går tabt.
  assert.deepEqual([...(map(storage({ wins: true, top3: false, jersey: true }), COLUMNS) ?? [])], ["+wins", "top3", "+jersey"]);
  // Valgt til i én visning, og et klik i en anden, der ikke har kolonnen: valget følger med.
  const device = map(storage({ wins: true }), COLUMNS)!;
  const other = COLUMNS.filter((c) => c.key !== "wins");
  assert.match(changeHidden(["age"], true, other, serializeHidden(device, other, [...device].join(",")))(undefined), /\+wins/);
});

test("et klik ændrer kun sin egen kolonne i det, kontoen allerede har", () => {
  const hide = changeHidden(["age"], true, COLUMNS);
  // Enheden kendte ikke «value,+wins»; det består.
  assert.equal(hide("value,+wins"), "age,value,+wins");
  assert.equal(hide(undefined), "age");
  assert.equal(changeHidden(["value"], false, COLUMNS)("age,value,seasonal"), "age,seasonal");
  // Et ældre valg på enheden er startpunktet, men kun når kontoen intet har.
  assert.equal(changeHidden(["age"], true, COLUMNS, "value")(undefined), "age,value");
  assert.equal(changeHidden(["age"], true, COLUMNS, "value")(""), "age");
});

test("et flyt lægges oven på kontoens egen rækkefølge, ikke enhedens", () => {
  // Spilleren ser standarden og flytter Alder forrest; kontoen har Værdi før Rating.
  const move = changeOrder("age", ["age", "rating", "value", "wins"], ORDER);
  assert.equal(move(undefined), "age,rating,value,wins");
  assert.equal(move("value,rating,age,wins"), "value,age,rating,wins");
  // Tilbage til standarden gemmes som intet valg.
  assert.equal(changeOrder("age", ORDER, ORDER)("age,rating,value,wins"), "");
});

test("en kolonne sidst i en delvis liste lander lige efter sin forgænger", () => {
  assert.deepEqual(placeLike(ORDER, "rating", ["age", "rating"]), ["age", "rating", "value", "wins"]);
  assert.deepEqual(placeLike(ORDER, "value", ["value", "age"]), ["rating", "value", "age", "wins"]);
  assert.equal(placeLike(ORDER, "ukendt", ["ukendt"]), ORDER);
});
