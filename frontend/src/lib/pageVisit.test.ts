import assert from "node:assert/strict";
import { test } from "node:test";

import { startPageVisit } from "./pageVisit.ts";

function fakeWindow() {
  return Object.assign(new EventTarget(), { location: { pathname: "/pro" } });
}

test("man er på siden, indtil den forlades", () => {
  const visit = startPageVisit(fakeWindow());
  assert.equal(visit.isHere(), true);
  visit.leave();
  assert.equal(visit.isHere(), false);
  assert.equal(visit.signal.aborted, true);
});

for (const type of ["beforeunload", "pagehide"]) {
  test(`et nyt dokument afbryder besøget, også når adressen er den samme (${type})`, () => {
    const win = fakeWindow();
    const visit = startPageVisit(win);
    win.dispatchEvent(new Event(type));
    assert.equal(visit.isHere(), false);
    assert.equal(visit.signal.aborted, true);
  });
}

test("er adressen skiftet, er man ikke på siden længere", () => {
  const win = fakeWindow();
  const visit = startPageVisit(win);
  win.location.pathname = "/help";
  assert.equal(visit.isHere(), false);
});
