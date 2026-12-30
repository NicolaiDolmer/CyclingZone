// #7884 (ejer 28/12: "Selv, men kan slaas fra"): kontakten for ryttere, der selv angriber sent.
// Kontrakten (kun "on", startstempel, "stop") staar i raceStampedRule.js. Kun etapeloeb (ejer 29/12);
// endagsloeb proeves for sig. Motorens del kommer i sin egen PR: indtil da er laasen her paa, saa siden
// aldrig viser et valg, motoren ikke koerer.

import { raceStampedRule } from "./raceStampedRule.js";
import { stagePlanRevisionOk } from "./stagePlanApi.js";

export const OWN_LATE_ATTACK_7884_ENGINE_READY = false;

export const ownLateAttack7884Rule = raceStampedRule({
  key: "own_late_attack_7884",
  marker: "ownLateAttack7884",
  appliesTo: (race) => race?.race_type === "stage_race",
});

/** Koerer loebet med reglen? Ingen opslag, foer motorens del er bygget. `strict`: se raceStampedRule. */
export async function ownLateAttack7884OpenForRace({ engineReady = OWN_LATE_ATTACK_7884_ENGINE_READY, ...args }) {
  if (engineReady !== true || !stagePlanRevisionOk(args.race)) return false;
  return ownLateAttack7884Rule.openForRace(args);
}
