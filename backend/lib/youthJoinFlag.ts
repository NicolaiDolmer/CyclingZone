// #8931: kontakten til "Deltag" i ungdomsløb. Slukket = ingen tilmelding, ingen kø, og nye hold
// placeres som før. Fail-safe er slukket: mangler nøglen, eller fejler læsningen, sker der intet.
import { evaluateFlagStage, readFlagStage } from "./featureStage.js";

export const YOUTH_JOIN_FLAG_KEY = "youth_join";

export async function isYouthJoinOpen(
  supabase: Parameters<typeof readFlagStage>[0],
  opts: Parameters<typeof evaluateFlagStage>[1] = {},
): Promise<boolean> {
  return evaluateFlagStage(await readFlagStage(supabase, YOUTH_JOIN_FLAG_KEY), opts);
}
