import test from "node:test";
import assert from "node:assert/strict";
import { planningDefaultTarget } from "./planningDefaultRoute.ts";

const target = (tab: string, qs = "") => planningDefaultTarget(tab, new URLSearchParams(qs));

test("Holdudtagelse aabner Uge og beholder loeb og dag", () => {
  assert.equal(target("selection"), "/planning/workbench");
  assert.equal(target("selection", "race=r1"), "/planning/workbench?race=r1");
  assert.equal(target("selection", "day=4"), "/planning/workbench?day=4");
});

test("den gamle saesonvisning aabner Saeson", () => {
  assert.equal(target("selection", "view=season"), "/planning/workbench?mode=season");
});

test("Kalender aabner Maaned, og tabelvisningen foelger med", () => {
  assert.equal(target("calendar", "tab=calendar"), "/planning/workbench?mode=month");
  assert.equal(target("calendar", "tab=calendar&view=table"), "/planning/workbench?view=table&mode=month");
});

test("Formplan og Strategi bliver paa den gamle side", () => {
  assert.equal(target("form", "tab=form"), null);
  assert.equal(target("strategy", "tab=strategy"), null);
});
