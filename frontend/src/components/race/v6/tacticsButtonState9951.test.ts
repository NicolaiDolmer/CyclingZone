// #9951 · Taktikknappen siger hvad spilleren mangler, eller at planen er gemt. Aldrig et tal.
import test from "node:test";
import assert from "node:assert/strict";

import { canPickRidersFrom, tacticsButtonState, v6SavedStages } from "./racePageV6Model.ts";

const team = [{ rider_id: "a", name: "A", race_role: "captain" }, { rider_id: "b", name: "B", race_role: "helper" }];
const noCaptain = team.map((r) => ({ ...r, race_role: "helper" }));
const state = (input: Partial<Parameters<typeof tacticsButtonState>[0]>) =>
  tacticsButtonState({ stage: 2, savedStages: new Set<number>(), riders: team, overrides: [], specialRolesAllowed: true, ...input });

test("gemt plan i race_team_orders giver 'saved', ogsaa uden en eneste indsats", () => {
  assert.equal(state({ savedStages: v6SavedStages({ savedStageNumbers: [2], orders: [] }) }), "saved");
  assert.equal(state({ savedStages: v6SavedStages({ savedStageNumbers: [], orders: [{ stage_number: 2 }] }) }), "saved");
});

test("gamle race_stage_roles paa etapen giver 'saved', ogsaa foer team-orders er hentet", () => {
  const overrides = [{ stage_number: 2, rider_id: "b", effort: "protect" }];
  assert.equal(state({ overrides }), "saved");
  assert.equal(state({ overrides, savedStages: null }), "saved");
});

test("intet gemt for netop den etape giver 'set'", () => {
  assert.equal(state({}), "set");
  assert.equal(state({ savedStages: new Set([1]) }), "set", "en anden etapes plan taeller ikke");
});

test("mens gemte planer hentes (eller fejlede) staar knappen neutralt", () => {
  assert.equal(state({ savedStages: null }), "loading");
});

test("mangler noget vinder over gemt", () => {
  assert.equal(state({ riders: noCaptain, savedStages: new Set([2]) }), "captain");
  assert.equal(state({ riders: noCaptain, savedStages: null }), "captain");
  assert.equal(state({ riders: [], savedStages: new Set([2]) }), "riders");
  assert.equal(state({ riders: team.map((r) => ({ ...r, abandoned: true })) }), "riders");
});

test("kaptajnen afgoeres af etapens opstilling", () => {
  assert.equal(state({ riders: noCaptain, overrides: [{ stage_number: 2, rider_id: "b", race_role: "captain" }] }), "saved");
  assert.equal(state({ overrides: [{ stage_number: 2, rider_id: "a", race_role: "helper" }] }), "captain");
});

test("#6321: en spurtkaptajn alene leder holdet, hvor loebet tillader det", () => {
  const sprinterLeads = team.map((r) => (r.rider_id === "a" ? { ...r, race_role: "sprint_captain" } : r));
  assert.equal(state({ riders: sprinterLeads, savedStages: new Set([2]) }), "saved");
  assert.equal(state({ riders: sprinterLeads }), "set");
  assert.equal(state({ riders: sprinterLeads, savedStages: null }), "loading");
  assert.equal(state({ riders: sprinterLeads, savedStages: new Set([2]), specialRolesAllowed: false }), "captain", "aeldre loeb kraever en kaptajn");
  assert.equal(state({ riders: noCaptain, overrides: [{ stage_number: 2, rider_id: "b", race_role: "sprint_captain" }] }), "saved", "rollen paa netop den etape taeller");
  assert.equal(state({ riders: sprinterLeads.map((r) => ({ ...r, abandoned: r.rider_id === "a" })) }), "captain", "en udgaaet spurtkaptajn leder ingen");
});

test("'Pick riders' kun naar Hold-fanen faktisk tager imod en udtagelse", () => {
  const open = { enabled: true, eligible: true, withdrawn: false, did_not_start: false, lineup_locked: false, race: { status: "scheduled" }, riders: [{ id: "a" }] };
  assert.equal(canPickRidersFrom(open), true);
  for (const closed of [
    { enabled: false }, { eligible: false }, { withdrawn: true }, { did_not_start: true }, { lineup_locked: true },
    { race: { status: "completed" } }, { riders: [] },
  ]) assert.equal(canPickRidersFrom({ ...open, ...closed }), false, JSON.stringify(closed));
  assert.equal(canPickRidersFrom(null), false);
});
