import assert from "node:assert/strict";
import { test } from "node:test";
import { checkLivery, TEAM_COLOR_KEYS } from "./teamIdentity.ts";
import { changes, lettersToChoose, lettersToStore, rowsAround, savedLook, SUGGESTIONS, withColor, type OwnIdentity } from "./teamLook.ts";

const TEAM: OwnIdentity = {
  team_id: "00000000-0000-4000-8000-000000000001", team_name: "Alta Cycling Team", livery: null, version: 0,
  team_country: null, team_country_next: null, team_country_next_season: null, manager_country: null,
};

test("the three suggestions can be saved for any team", () => {
  for (const look of SUGGESTIONS) assert.equal(checkLivery(look, TEAM.team_name).ok, true);
});

test("any main colour gives a look the server accepts, whatever was chosen before", () => {
  for (const start of SUGGESTIONS) for (const main of TEAM_COLOR_KEYS) {
    const look = withColor(start, "main", main);
    assert.equal(look.main, main);
    assert.equal(checkLivery(look, TEAM.team_name).ok, true, `${start.main} -> ${main}`);
  }
});

test("a new colour leaves the others alone when they still work", () => {
  assert.deepEqual(withColor(SUGGESTIONS[0], "accent", "lime"), { ...SUGGESTIONS[0], accent: "lime" });
  // The name takes the accent's colour: the accent has to move.
  const look = withColor(SUGGESTIONS[0], "name", "yellow");
  assert.equal(look.name, "yellow");
  assert.notEqual(look.accent, "yellow");
});

test("the standard letters follow the team's name, others are the player's own", () => {
  const [first, second] = lettersToChoose(TEAM.team_name, null);
  assert.equal(lettersToStore(TEAM.team_name, first), null);
  assert.equal(lettersToStore(TEAM.team_name, second), second);
  assert.ok(lettersToChoose(TEAM.team_name, "XY").includes("XY"), "letters from an earlier name can be kept");
});

test("only what was changed is sent", () => {
  const saved = savedLook(TEAM);
  assert.equal(changes(saved, { ...saved, livery: { ...saved.livery } }), null);
  assert.deepEqual(changes(saved, { ...saved, manager_country: "DK" }), { manager_country: "DK" });
  const livery = withColor(saved.livery, "main", saved.livery.main === "navy" ? "red" : "navy");
  assert.deepEqual(changes(saved, { ...saved, livery }), { livery });
});

test("a waiting change of country is the choice that shows", () => {
  assert.equal(savedLook({ ...TEAM, team_country: "DK", team_country_next: "NO", team_country_next_season: 8 }).team_country, "NO");
});

test("the player's team stays in view with its real place, also first and last", () => {
  const rows = [..."abcdefg"].map((team_id) => ({ team_id }));
  const show = (id: string) => rowsAround(rows, id).map((r) => `${r.rank}${r.team_id}`).join(" ");
  assert.equal(show("d"), "2b 3c 4d 5e 6f");
  assert.equal(show("a"), "1a 2b 3c 4d 5e");
  assert.equal(show("g"), "3c 4d 5e 6f 7g");
  assert.deepEqual(rowsAround(rows, "x"), []);
  assert.equal(rowsAround(rows.slice(0, 2), "b").length, 2);
});
