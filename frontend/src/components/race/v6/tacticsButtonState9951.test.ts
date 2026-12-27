// #9951 · Taktikknappen siger hvad spilleren mangler, eller at planen er gemt. Aldrig et tal.
import test from "node:test";
import assert from "node:assert/strict";

import { canPickRidersFrom, lacksRiders, tacticsButtonState, tacticsCta, tacticsEntry, v6SavedStages } from "./racePageV6Model.ts";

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
    { enabled: false }, { eligible: false }, { lineup_locked: true },
    { withdrawn: true, lineup_locked: true }, { withdrawn: true, did_not_start: true },
    { race: { status: "completed" } }, { riders: [] },
  ]) assert.equal(canPickRidersFrom({ ...open, ...closed }), false, JSON.stringify(closed));
  assert.equal(canPickRidersFrom(null), false);
  assert.equal(canPickRidersFrom({ ...open, withdrawn: true }), true, "et frameldt hold kan melde sig til igen foer laasning (#7153)");
});

test("'Pick riders' kun naar mindst een rytter kan vaelges til eller fra i panelet", () => {
  const riders = [{ id: "a" }, { id: "b" }];
  const open = { enabled: true, eligible: true, withdrawn: true, did_not_start: false, lineup_locked: false, race: { status: "scheduled" }, riders, trainNowLock: { riderIds: [] as string[] } };
  assert.equal(canPickRidersFrom(open), true);
  assert.equal(canPickRidersFrom({ ...open, trainNowLock: { riderIds: ["a"] } }), true, "en fri rytter er nok");
  const allLocked = { ...open, trainNowLock: { riderIds: ["a", "b"] } };
  assert.equal(canPickRidersFrom(allLocked), false, "Traen nu laaste alle, frameldt");
  assert.equal(canPickRidersFrom({ ...allLocked, withdrawn: false, selection: { rider_ids: ["a"] } }), false, "Traen nu laaste alle, for faa ryttere");
  const restBlocked = { ...open, riders: [{ id: "a", injured: true }, { id: "b" }, { id: "c", overAge: true }, { id: "d" }], bound_riders: [{ rider_id: "b" }], trainNowLock: { riderIds: ["d"] } };
  assert.equal(canPickRidersFrom(restBlocked), false, "skadet, optaget, for gammel eller laast: intet felt er aktivt");
  assert.equal(canPickRidersFrom({ ...restBlocked, withdrawn: false, selection: { rider_ids: ["a"] } }), true, "en udtaget, skadet rytter kan tages ud");
  assert.equal(canPickRidersFrom({ ...restBlocked, selection: { rider_ids: ["a"] } }), false, "et frameldt hold begynder med tom udtagelse");
});

// ── Ejer 27/12: stiller holdet ikke op, foerer knappen til Hold, hvor man kan komme med i loebet ──

const BEFORE = Date.parse("2026-11-12T09:00:00.000Z");
const AFTER_START = Date.parse("2026-11-12T12:00:00.000Z");
const race = {
  stagesCompleted: 0, totalStages: 2, raceFinished: false, nowMs: BEFORE,
  schedule: [{ stage_number: 1, scheduled_at: "2026-11-12T10:00:00.000Z" }, { stage_number: 2, scheduled_at: "2026-11-13T10:00:00.000Z" }],
};
const outlook = (starts: boolean) => ({ enabled: true, stages_completed: 0, riders: team, start_outlook: { starts } });
const selection = { enabled: true, eligible: true, withdrawn: false, did_not_start: false, lineup_locked: false, race: { status: "scheduled" }, riders: [{ id: "a" }] };
/** Knappen, som siden regner den: udtagelsen spoerges kun, naar holdet mangler ryttere. */
const cta = (stageRoles: Parameters<typeof lacksRiders>[0], body: unknown, over: Partial<typeof race> = {}) =>
  tacticsCta({ ...race, ...over, stageRoles, canPickRiders: lacksRiders(stageRoles) && canPickRidersFrom(body) });

test("for faa ryttere: knappen foerer til Hold", () => {
  assert.deepEqual(cta(outlook(false), selection), { stage: 1, locksAt: new Date("2026-11-12T10:00:00.000Z"), needsRiders: true });
});

test("frameldt foer laasning: knappen foerer til Hold", () => {
  assert.equal(cta(outlook(false), { ...selection, withdrawn: true })?.needsRiders, true);
});

test("frameldt efter laasning: ingen knap", () => {
  assert.equal(cta(outlook(false), { ...selection, withdrawn: true, lineup_locked: true }), null);
});

test("startede ikke: ingen knap, heller ikke paa en senere aaben etape", () => {
  assert.equal(cta(outlook(false), { ...selection, withdrawn: true, did_not_start: true }), null);
  const ridden = { ...outlook(false), stages_completed: 1 };
  assert.equal(lacksRiders(ridden), false, "et koert loeb spoerges ikke");
  assert.equal(tacticsCta({ ...race, stagesCompleted: 1, nowMs: AFTER_START, stageRoles: ridden, canPickRiders: true }), null);
});

test("panelet uden ryttere: ingen knap", () => {
  assert.equal(cta(outlook(false), { ...selection, riders: [] }), null);
});

test("stiller op: uaendret taktikknap, og udtagelsen spoerges ikke", () => {
  assert.equal(lacksRiders(outlook(true)), false);
  assert.equal(lacksRiders({ riders: team }), false, "uden start_outlook antages holdet at starte");
  assert.equal(cta(outlook(true), selection)?.needsRiders, false);
});

test("svaret hentes: ingen knap der gaetter", () => {
  assert.equal(cta(outlook(false), null), null);
  for (const pending of [null, false] as const) {
    assert.equal(lacksRiders(pending), false);
    assert.equal(tacticsEntry({ ...race, stageRoles: pending, canPickRiders: true }), null);
  }
});

test("etape 1 er startet, mens siden stod aaben: et gammelt ja giver ingen knap", () => {
  assert.equal(tacticsCta({ ...race, nowMs: AFTER_START, stageRoles: outlook(false), canPickRiders: true }), null);
});
