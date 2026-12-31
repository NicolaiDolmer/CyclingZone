// #5574: kontakten for "Hvis kaptajnen er sat: koer dit eget loeb" (engine/v4/mechanics/helperOwnRace5574.ts).
// Kontrakten (kun "on", startstempel, "stop") staar i raceStampedRule.js. Gaelder etapeloeb og endagsloeb.

import { raceStampedRule } from "./raceStampedRule.js";

export const helperIfCaptainDropped5574Rule = raceStampedRule({
  key: "helper_if_captain_dropped_5574",
  marker: "helperIfCaptainDropped5574",
});
