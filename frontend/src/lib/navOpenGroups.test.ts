// #8816 · Menuens grupper: aktiv gruppe altid åben, de andre husker valget.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isGroupOpen, parseOpenGroups, readOpenGroups, writeOpenGroups, NAV_OPEN_GROUPS_KEY } from "./navOpenGroups.ts";

test("aktiv gruppe er altid åben, når låsen er slået til", () => {
  assert.equal(isGroupOpen("marked", { marked: false }, "marked", true), true);
  assert.equal(isGroupOpen("marked", {}, "marked", true), true);
});

test("uden lås (kontakten slukket) gælder kun den gemte tilstand", () => {
  assert.equal(isGroupOpen("marked", { marked: false }, "marked", false), false);
  assert.equal(isGroupOpen("marked", { marked: true }, "marked", false), true);
});

test("de andre grupper følger spillerens valg", () => {
  const open = { klubhus: true, resultater: false };
  assert.equal(isGroupOpen("klubhus", open, "marked", true), true);
  assert.equal(isGroupOpen("resultater", open, "marked", true), false);
  assert.equal(isGroupOpen("planlaegning", open, "marked", true), false);
  assert.equal(isGroupOpen("klubhus", open, null, true), true);
});

test("parseOpenGroups er defensiv over for skrald i lageret", () => {
  assert.deepEqual(parseOpenGroups(null), {});
  assert.deepEqual(parseOpenGroups(""), {});
  assert.deepEqual(parseOpenGroups("{ikke json"), {});
  assert.deepEqual(parseOpenGroups("[true]"), {});
  assert.deepEqual(parseOpenGroups("null"), {});
  assert.deepEqual(parseOpenGroups('{"klubhus":true,"marked":"ja","resultater":false}'), { klubhus: true, resultater: false });
});

test("read/write går gennem samme nøgle og tåler et lager der kaster", () => {
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
  };
  writeOpenGroups({ klubhus: false, marked: true }, storage);
  assert.equal(mem.has(NAV_OPEN_GROUPS_KEY), true);
  assert.deepEqual(readOpenGroups(storage), { klubhus: false, marked: true });

  const broken = {
    getItem: () => { throw new Error("blokeret"); },
    setItem: () => { throw new Error("blokeret"); },
  };
  assert.deepEqual(readOpenGroups(broken), {});
  assert.doesNotThrow(() => writeOpenGroups({ klubhus: true }, broken));
  assert.deepEqual(readOpenGroups(null), {});
});

test("et lager hvis selve opslaget kaster (SecurityError) vælter ikke menuen", (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() { throw new Error("SecurityError: adgang nægtet"); },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete (globalThis as { localStorage?: Storage }).localStorage;
  });
  assert.deepEqual(readOpenGroups(), {});
  assert.doesNotThrow(() => writeOpenGroups({ marked: true }));
});

// #9007: Planlægning flyttes ind i Klubhus under Juniorhold (ejer 3/12).
test("Planlægning står i Klubhus lige under Juniorhold og har tæller", async () => {
  const { movePlanningIntoClubhouse } = await import("./navOpenGroups.ts");
  const groups = [
    { key: "klubhus", items: [{ to: "/dashboard" }, { to: "/team" }, { to: "/squads/u23" }, { to: "/squads/junior" }, { to: "/training" }] },
    { key: "planlaegning", items: [{ to: "/planning", dot: true }] },
    { key: "marked", items: [{ to: "/riders" }] },
  ];
  const out = movePlanningIntoClubhouse(groups);
  assert.deepEqual(out.map((g) => g.key), ["klubhus", "marked"]);
  assert.deepEqual(out[0].items.map((i) => i.to), ["/dashboard", "/team", "/squads/u23", "/squads/junior", "/planning", "/training"]);
  assert.equal((out[0].items[4] as { badge?: boolean }).badge, true);
  assert.equal(groups.length, 3, "input ændres ikke");
});

test("uden ungdomshold står Planlægning under Mit hold", async () => {
  const { movePlanningIntoClubhouse } = await import("./navOpenGroups.ts");
  const out = movePlanningIntoClubhouse([
    { key: "klubhus", items: [{ to: "/dashboard" }, { to: "/team" }, { to: "/training" }] },
    { key: "planlaegning", items: [{ to: "/planning" }] },
  ]);
  assert.deepEqual(out[0].items.map((i) => i.to), ["/dashboard", "/team", "/planning", "/training"]);
});
