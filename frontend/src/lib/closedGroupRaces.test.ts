// #8931: løb i en lukket gruppe vises ikke, før de er kørt; historikken bliver stående.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isClosedGroupRace } from "./closedGroupRaces.ts";

const closed = { retired_at: "2026-12-26T19:00:00Z" };

test("kun ikke-begyndte løb i en lukket gruppe skjules", () => {
  assert.equal(isClosedGroupRace({ status: "scheduled", stages_completed: 0, division: closed }), true);
  assert.equal(isClosedGroupRace({ status: "scheduled", stages_completed: null, division: closed }), true);
  assert.equal(isClosedGroupRace({ status: "scheduled", stages_completed: 2, division: closed }), false);
  assert.equal(isClosedGroupRace({ status: "completed", stages_completed: 5, division: closed }), false);
  assert.equal(isClosedGroupRace({ status: "scheduled", stages_completed: 0, division: { retired_at: null } }), false);
  assert.equal(isClosedGroupRace({ status: "scheduled", stages_completed: 0, division: null }), false);
});

test("et løb, gruppen gik glip af, før den åbnede, skjules; andre aflyste løb vises stadig", () => {
  const open = { retired_at: null };
  assert.equal(isClosedGroupRace({ status: "completed", stages_completed: 0, division: open, cancel_reason: "group_not_open" }), true);
  assert.equal(isClosedGroupRace({ status: "completed", stages_completed: 0, division: open, cancel_reason: "no_field" }), false);
  assert.equal(isClosedGroupRace({ status: "completed", stages_completed: 0, division: open, cancel_reason: "missed_date" }), false);
});

test("de to lister med alle løb henter lukketiden og filtrerer på den", () => {
  for (const file of ["../pages/SeasonEndPage.jsx", "../components/race/RaceArchiveTable.jsx"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(source, /select\([^\n]*GROUP_CLOSED_EMBED/, `${file} henter ikke gruppens lukketid`);
    assert.match(source, /select\([^\n]*cancel_reason/, `${file} henter ikke grunden`);
    assert.match(source, /filter\(r => !isClosedGroupRace\(r\)\)/, `${file} filtrerer ikke`);
  }
});
