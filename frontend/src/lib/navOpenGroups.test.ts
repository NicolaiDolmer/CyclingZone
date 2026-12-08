// #8816/#9153 · Menuens grupper: lukket som standard, den aktive foldes ud ved
// navigation og kan lukkes, en lukket gruppe viser samlet om der er nyt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  isGroupOpen, openActiveGroup, summarizeGroupSignals, withoutQuickNavItems, MOBILE_QUICK_NAV_ROUTES,
} from "./navOpenGroups.ts";

test("alle grupper er lukket, indtil spilleren eller autoåbningen folder dem ud", () => {
  assert.equal(isGroupOpen("klubhus", {}), false);
  assert.equal(isGroupOpen("marked", { marked: true }), true);
  assert.equal(isGroupOpen("marked", { marked: false }), false);
});

test("den aktive gruppe foldes ud, men kan lukkes igen (ingen lås)", () => {
  const opened = openActiveGroup({}, "klubhus");
  assert.deepEqual(opened, { klubhus: true });
  const closed = { ...opened, klubhus: false };
  assert.equal(isGroupOpen("klubhus", closed), false, "spilleren kan lukke den gruppe, man står i");
});

test("openActiveGroup returnerer samme objekt, når intet ændres", () => {
  const open = { klubhus: true };
  assert.equal(openActiveGroup(open, "klubhus"), open);
  assert.equal(openActiveGroup(open, null), open);
  assert.equal(openActiveGroup(open, undefined), open);
});

test("en lukket gruppe samler tal og prikker, og rød vinder over gul og guld", () => {
  assert.deepEqual(summarizeGroupSignals([]), { count: 0, dot: false, tone: "none" });
  assert.deepEqual(
    summarizeGroupSignals([
      { count: 3, dot: false, tone: "none" },
      { count: 0, dot: true, tone: "none" },
      { count: 2, dot: true, tone: "warning" },
    ]),
    { count: 5, dot: true, tone: "warning" },
  );
  assert.deepEqual(
    summarizeGroupSignals([
      { count: 0, dot: true, tone: "urgent" },
      { count: 0, dot: true, tone: "warning" },
    ]),
    { count: 0, dot: true, tone: "urgent" },
  );
});

test("telefonens skuffe gentager ikke bundbjælkens punkter, og tomme grupper falder væk", () => {
  const groups = [
    { key: "klubhus", items: [{ to: "/dashboard" }, { to: "/notifications" }, { to: "/forum" }, { to: "/team" }, { to: "/training" }] },
    { key: "kun-bundbjaelke", items: [{ to: "/riders" }, { to: "/auctions" }] },
    { key: "marked", items: [{ to: "/riders" }, { to: "/transfers" }] },
  ];
  const out = withoutQuickNavItems(groups);
  assert.deepEqual(out.map((g) => g.key), ["klubhus", "marked"]);
  assert.deepEqual(out[0].items.map((i) => i.to), ["/forum", "/training"]);
  assert.deepEqual(out[1].items.map((i) => i.to), ["/transfers"]);
  assert.equal(groups[0].items.length, 5, "input ændres ikke");
});

test("listen over bundbjælkens punkter følger MobileQuickNav.jsx", () => {
  const source = readFileSync(new URL("../components/MobileQuickNav.jsx", import.meta.url), "utf8");
  const routes = [...source.matchAll(/^\s+to: "([^"]+)",/gm)].map((m) => m[1]).sort();
  assert.deepEqual(routes, [...MOBILE_QUICK_NAV_ROUTES].sort());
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
