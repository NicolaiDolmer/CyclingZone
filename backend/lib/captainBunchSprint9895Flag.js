// #9895: kaptajnen koerer om sejren i et etapeloebs flade massespurt, naar etapen passer ham
// (engine/v4/mechanics/captainSprint9895.ts). Kontrakten staar i raceStampedRule.js. Et endagsloeb
// stemples aldrig: dér koerer kaptajnen allerede om sejren.
import { raceStampedRule } from "./raceStampedRule.js";

export const CAPTAIN_BUNCH_SPRINT_9895_FLAG_KEY = "captain_bunch_sprint_9895";

export const captainBunchSprint9895Rule = raceStampedRule({
  key: CAPTAIN_BUNCH_SPRINT_9895_FLAG_KEY,
  marker: "captainBunchSprint9895",
  appliesTo: (race) => race?.race_type === "stage_race",
});
