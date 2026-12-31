import { test } from "node:test";
import assert from "node:assert/strict";
import { ABILITY_KEYS } from "../../lib/abilities.js";
import { publicUiPrefs, sanitizeUiPrefsPatch } from "../../../../backend/lib/userUiPrefs.js";
import { createUiPrefsStore, type UiPrefs } from "../../lib/userUiPrefs.ts";
import { changeHidden, deviceHiddenText, changeOrder, hiddenUpdate, orderUpdate, markStandard, parseHidden, serializeHidden, standardFor, usesOldStandard } from "../../lib/tableColumnChoice.ts";
import { tableFlagKey, tableHiddenPrefKey, tableOrderPrefKey } from "../../lib/tableRegistry.ts";
import { UI_PREF_SCHEMA, UI_PREF_STRING_MAX } from "../../lib/userUiPrefs.ts";
import { choiceColumns, columnProblems, inStandardOrder, pinnedColumns } from "../ui/dataTable/standardColumns.ts";
import { legacyMarketHidden, standardMarketColumns } from "./marketColumnChoice.ts";

const keys = [
  "select", "nation", "name", "seller", "age", "listed", "rating", "bestRole", "potential",
  "value", "salary", "price", "autoPrice", ...ABILITY_KEYS, "action",
];
const market = keys.map((key) => ({ key, header: key, stickyEnd: key === "action" }));
const standard = standardMarketColumns(market);
const choices = choiceColumns(standard);

test("Transfers har egen kontakt og egne kontonøgler til valg og rækkefølge", () => {
  assert.equal(tableFlagKey("transfers"), "table_transfers_9329");
  assert.equal(UI_PREF_SCHEMA[tableHiddenPrefKey("transfers")], "string");
  assert.equal(UI_PREF_SCHEMA[tableOrderPrefKey("transfers")], "string");
});

test("alle computerkolonner følger den gamle tabel, også uden egne opslag og auto-pris", () => {
  for (const select of [false, true]) {
    for (const autoPrice of [false, true]) {
      const current = market.filter(({ key }) => (select || key !== "select") && (autoPrice || key !== "autoPrice"));
      const columns = inStandardOrder(standardMarketColumns([...current, { key: "ratingPotential", mobileOnly: true }]));
      assert.deepEqual(columnProblems(columns), []);
      assert.deepEqual(columns.map(c => c.key), current.map(c => c.key));
      assert.deepEqual([...parseHidden("", choiceColumns(columns))], []);
    }
  }
});

test("markering, nation, navn og handling står fast og kan ikke skjules", () => {
  assert.deepEqual(pinnedColumns(standard), { start: ["select", "nation", "name"], end: ["action"] });
  assert.deepEqual(choices.filter(c => c.locked).map(c => c.key), ["select", "nation", "name", "action"]);
  const hidden = serializeHidden(new Set(keys), choices);
  assert.ok(hidden.length > 0 && hidden.length <= UI_PREF_STRING_MAX);
  assert.deepEqual([...parseHidden(hidden, choices)], keys.slice(3, -1));
});

test("arket bruger hele evnenavnet, alle evner kan slås fra samlet", () => {
  assert.deepEqual(standard.filter(c => c.group === "abilities").map(c => c.key), ABILITY_KEYS);
  const [col] = standardMarketColumns([{ key: "climbing", header: "CLM", mobileLabel: "Klatring" }]);
  assert.equal(col.sheetLabel, "Klatring");
});

test("et gammelt valg skjuler kun fravalgte evner og rører aldrig telefonens nøgle", () => {
  const storage = (value: string | null) => ({ getItem(key: string) {
    assert.equal(key, "cz-market-visible-stats");
    return value;
  } });
  assert.equal(legacyMarketHidden(storage(null), choices), null);
  assert.equal(legacyMarketHidden(storage("ikke json"), choices), null);
  assert.deepEqual(legacyMarketHidden(storage(JSON.stringify(ABILITY_KEYS)), choices), new Set());
  assert.deepEqual(legacyMarketHidden(storage(JSON.stringify(ABILITY_KEYS.slice(2))), choices), new Set(ABILITY_KEYS.slice(0, 2)));
  assert.deepEqual(legacyMarketHidden(storage("[]"), choices), new Set(ABILITY_KEYS));
});

// Ejer 24/12: "valg, spilleren selv har gemt om kolonner, må ikke ændres".
// Hvad en spiller med de to gemte tekster ser nu, og hvad samme tekster betød før ændringen.
const before = choices.filter((c) => c.key !== "bestRole").map((c) => ({ key: c.key, locked: c.locked, fixed: c.fixed, defaultHidden: false }));
const now = (hidden: string, order = "") => [...parseHidden(hidden, standardFor(usesOldStandard(hidden, order, choices), choices))].filter((key) => key !== "bestRole");
const roleShown = (hidden: string, order = "") => !parseHidden(hidden, standardFor(usesOldStandard(hidden, order, choices), choices)).has("bestRole");

test("alle valg gemt før ændringen viser præcis de samme kolonner som før", () => {
  const optional = keys.filter((key) => !["select", "nation", "name", "action", "bestRole"].includes(key));
  const saved = [...optional, "seller,listed", "age,salary", optional.join(","), "ukendt", ...ABILITY_KEYS.map((key: string) => `seller,${key}`)];
  for (const text of saved) {
    assert.deepEqual(now(text), [...parseHidden(text, before)], text);
    assert.equal(roleShown(text), false, "en ny kolonne kommer ikke ind i et gemt valg");
  }
  // Kun rækkefølgen var ændret: Sælger og Til salg bliver stående.
  assert.deepEqual(now("", "price,seller,age"), []);
});

test("uden et gemt valg gælder den nye standard", () => {
  assert.deepEqual(now(""), []);
  assert.equal(roleShown(""), true);
});

test("et klik i et gammelt valg ændrer kun den ene kolonne, også når alt slås til igen", () => {
  const click = (text: string, key: string, hide: boolean) => {
    const old = usesOldStandard(text, "", choices);
    return markStandard(changeHidden([key], hide, standardFor(old, choices))(text), old, choices);
  };
  const back = click("age", "age", false);
  assert.notEqual(back, "");
  assert.deepEqual(now(back), []);
  assert.deepEqual(now(click("age", "seller", true)).sort(), ["age", "seller"]);
  assert.equal(roleShown(click("age", "bestRole", false)), true);
  // I den nye standard: Sælger slås fra, Alder også, og begge dele holder.
  const seller = click("", "seller", true);
  assert.deepEqual(now(seller), ["seller"]);
  assert.deepEqual(now(click(seller, "age", true)).sort(), ["age", "seller"]);
  assert.deepEqual(now(click(seller, "bestRole", true)), ["seller"]);
});

test("et valg fra 24-26/12, hvor Sælger og Til salg var skjult fra start, viser dem nu", () => {
  for (const [text, hidden] of [["age,std.2", ["age"]], ["+seller,std.2", []], ["+seller,+listed,salary,std.2", ["salary"]]] as const) {
    assert.deepEqual(now(text), hidden, text);
    assert.equal(roleShown(text), true);
  }
});

test("et flyt i den nye standard skjuler ingen kolonner", () => {
  const order = markStandard("price,age", false, choices);
  assert.deepEqual(now("", order), []);
  assert.deepEqual(now("", markStandard("", true, choices)), []);
  assert.ok(serializeHidden(new Set(keys), choices).length + 3 <= UI_PREF_STRING_MAX);
});

test("serveren tager imod de mærkede tekster", () => {
  const list = [...ABILITY_KEYS].join(",");
  for (const text of ["", "age", `+seller,${list}`]) {
    for (const old of [true, false]) {
      const value = markStandard(text, old, choices);
      const body = { prefs: { table_hidden_columns_transfers: value, table_column_order_transfers: value } };
      const checked = sanitizeUiPrefsPatch(body);
      assert.ok(checked.ok, value);
      assert.deepEqual(publicUiPrefs(checked.patch), body.prefs, value);
    }
  }
});

// Ny enhed og langsomt net: spilleren klikker, før kontoens valg er hentet.
test("et klik, før kontoens valg er hentet, laver ikke et gammelt valg om", async () => {
  const HIDDEN = "table_hidden_columns_transfers", ORDER = "table_column_order_transfers";
  const run = async (server: UiPrefs, act: (store: ReturnType<typeof createUiPrefsStore>) => Promise<unknown>) => {
    let answer!: () => void;
    const ready = new Promise<void>((done) => { answer = done; });
    const account: UiPrefs = { ...server };
    const store = createUiPrefsStore({
      storage: null,
      getUserId: async () => "u",
      fetchPrefs: async () => { await ready; return { ok: true, available: true, prefs: { ...server } }; },
      putPref: async (key, value) => { Object.assign(account, { [key]: value }); return "saved"; },
    }, []);
    const saved = act(store);
    answer();
    await saved;
    return [account[HIDDEN] ?? "", account[ORDER] ?? ""] as const;
  };
  const movable = choices.filter((c) => !c.fixed).map((c) => c.key);
  const hide = (key: string) => (store: ReturnType<typeof createUiPrefsStore>) => store.update(HIDDEN, hiddenUpdate([key], true, choices, ORDER));
  const move = (store: ReturnType<typeof createUiPrefsStore>) => store.update(ORDER, orderUpdate(changeOrder("value", ["value", ...movable.filter((k) => k !== "value")], movable), choices, HIDDEN));

  const one = await run({ [HIDDEN]: "age" }, hide("salary"));
  assert.deepEqual([...now(...one)].sort(), ["age", "salary"]);
  assert.equal(roleShown(...one), false);
  const two = await run({ [ORDER]: "price,seller,age" }, move);
  assert.deepEqual(now(...two), []);
  const three = await run({ [ORDER]: "price,seller,age" }, hide("salary"));
  assert.deepEqual(now(...three), ["salary"]);
  assert.equal(roleShown(...three), false);
  // To klik før svaret: rækkefølgen af dem må ikke betyde noget.
  for (const both of [[hide("salary"), move], [move, hide("salary")]]) {
    const run2 = await run({ [ORDER]: "price,seller,age" }, (store) => Promise.all(both.map((act) => act(store))));
    assert.deepEqual(now(...run2), ["salary"]);
    assert.equal(roleShown(...run2), false);
  }
  // Har kontoen intet valg, gælder den nye standard.
  assert.deepEqual([...now(...(await run({}, hide("salary"))))].sort(), ["salary"]);
});

test("enhedens evnevalg: alle evner er ikke et valg; skjulte evner bevarer det, spilleren så før", () => {
  const device = (visible: readonly string[]) =>
    deviceHiddenText(legacyMarketHidden({ getItem: () => JSON.stringify(visible) }, choices)!, choices);
  // Siden gemmer selv listen med alle evner ved hvert besøg.
  assert.equal(device(ABILITY_KEYS), "");
  const some = device(ABILITY_KEYS.slice(2));
  assert.deepEqual([...now(some)].sort(), [...ABILITY_KEYS.slice(0, 2)].sort());
  assert.equal(roleShown(some), false);
});

test("har et andet faneblad nulstillet, tager dette faneblad ikke det gamle valg med tilbage", async () => {
  const HIDDEN = "table_hidden_columns_transfers", ORDER = "table_column_order_transfers";
  const account: UiPrefs = { [ORDER]: "price,seller,age" };
  const store = createUiPrefsStore({
    storage: null,
    getUserId: async () => "u",
    fetchPrefs: async () => ({ ok: true, available: true, prefs: { ...account } }),
    putPref: async (key, value, expected) => {
      if (expected !== undefined && (account[key] ?? null) !== expected) return { conflict: { ...account } };
      Object.assign(account, { [key]: value });
      return "saved";
    },
  }, []);
  await store.ensureLoaded();
  Object.assign(account, { [HIDDEN]: "", [ORDER]: "" });
  await store.update(HIDDEN, hiddenUpdate(["salary"], true, choices, ORDER));
  assert.deepEqual([...now(account[HIDDEN] ?? "", account[ORDER] ?? "")].sort(), ["salary"]);
});
