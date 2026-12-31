import test from "node:test";
import assert from "node:assert/strict";
import type { TFunction } from "i18next";
import { raceAction, rowDetail } from "./raceCentreText.ts";
import type { CentreRace, SelectionStatus } from "./raceCentreModel.ts";

const t = ((key: string) => key) as unknown as TFunction;
const race = { state: "upcoming", open: true, riding: true, riderIds: ["a"], absence: null } as unknown as CentreRace;
const selection = (over: Partial<SelectionStatus> = {}): SelectionStatus => ({ selected: 5, max: 7, complete: false, absence: null, locked: false, ...over });

test("Udtag ryttere står kun, når truppen kan ændres (#9723)", () => {
  assert.equal(raceAction(race, true, selection(), t), "raceCentre.v2.pickRiders");
  assert.equal(raceAction(race, true, selection({ locked: true }), t), "raceCentre.action.reviewTactics", "løbet er begyndt: truppen er låst");
  assert.equal(raceAction(race, true, selection({ complete: true }), t), "raceCentre.action.reviewTactics");
  assert.equal(raceAction(race, true, undefined, t), undefined, "hentes stadig");
});

test("et løb, holdet ikke kan nå at køre, beder ikke om noget", () => {
  const closed = { ...race, open: false, riding: false, riderIds: [] } as CentreRace;
  assert.equal(raceAction(closed, true, undefined, t), "raceCentre.action.viewRace");
  assert.equal(rowDetail(closed, true, undefined, t), "raceCentre.v2.notRiding");
});
