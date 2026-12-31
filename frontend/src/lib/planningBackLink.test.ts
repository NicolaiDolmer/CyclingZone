import test from "node:test";
import assert from "node:assert/strict";
import { planningLinkState, planningPath } from "./planningBackLink.ts";

test("tilbage fra løbssiden rammer samme løb og samme visning", () => {
  assert.equal(planningPath(planningLinkState("?mode=season&race=a", "b").search), "/planning/workbench?mode=season&race=b");
  assert.equal(planningPath(planningLinkState("", "b").search), "/planning/workbench?race=b");
});

test("uden en adresse går tilbage til planlægningens forside", () => {
  for (const value of [undefined, null, 7, "//example.com"]) assert.equal(planningPath(value), "/planning/workbench");
});
