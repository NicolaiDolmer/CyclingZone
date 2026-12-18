import { test } from "node:test";
import assert from "node:assert/strict";
import { divisionLabel } from "./divisionLabel.ts";

test("#6514 divisionLabel: uden lang tankestreg, resten af navnet er uændret", () => {
  assert.equal(divisionLabel("Division 4 — B"), "Division 4 B");
  assert.equal(divisionLabel("Division 1"), "Division 1");
  assert.equal(divisionLabel("U23 Group A"), "U23 Group A");
  assert.equal(divisionLabel(null), null);
  assert.equal(divisionLabel(undefined), null);
});
