// #9465: prikken på telefonens Menu-knap (ejer 22/12).
import { test } from "node:test";
import assert from "node:assert/strict";
import { menuHasNews } from "./phoneMenuNews.ts";
import { PHONE_NAV_ROUTES, groupsOpenAtStart } from "./phoneNav.ts";

const groups = [
  { items: [{ to: "/dashboard" }, { to: "/notifications", badge: true }, { to: "/planning", dot: true, badge: true }, { to: "/forum", dot: true }] },
  { items: [{ to: "/transfers", badge: true }, { to: "/transfers?tab=market" }] },
];
const bottom = [{ to: "/roadmap", dot: true }, { to: "/patch-notes", dot: true }];

test("intet nyt giver ingen prik", () => {
  assert.equal(menuHasNews(groups, bottom, {}, {}), false);
});

test("det, en anden bundknap allerede viser, giver ingen prik", () => {
  assert.deepEqual([...PHONE_NAV_ROUTES], ["/dashboard", "/notifications", "/team", "/planning"]);
  assert.equal(menuHasNews(groups, bottom, { "/notifications": 4, "/planning": 2 }, { "/planning": true }), false);
});

test("tal eller prik ved ét af menuens egne punkter giver en prik, også under Konto og hjælp", () => {
  assert.equal(menuHasNews(groups, bottom, { "/transfers": 1 }, {}), true);
  assert.equal(menuHasNews(groups, bottom, {}, { "/forum": true }), true);
  assert.equal(menuHasNews(groups, bottom, {}, { "/patch-notes": true }), true);
});

test("et svar for et punkt, menuen ikke viser med tal eller prik, tæller ikke", () => {
  assert.equal(menuHasNews(groups, bottom, { "/transfers?tab=market": 3 }, { "/dashboard": true }), false);
});

test("menuen åbner med Klubhus og Marked, plus den gruppe man er i", () => {
  assert.deepEqual(groupsOpenAtStart(undefined), { klubhus: true, marked: true });
  assert.deepEqual(groupsOpenAtStart("marked"), { klubhus: true, marked: true });
  assert.deepEqual(groupsOpenAtStart("resultater"), { klubhus: true, marked: true, resultater: true });
});
