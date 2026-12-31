// #8931: kontakten til "Deltag" i ungdomsløb. Slukket = ingen tilmelding, ingen kø, og nye hold
// placeres som før. Fail-safe er slukket: mangler nøglen, eller fejler læsningen, sker der intet.
import { evaluateFlagStage, readFlagStage, readFlagStageStrict } from "./featureStage.js";

export const YOUTH_JOIN_FLAG_KEY = "youth_join";

export async function isYouthJoinOpen(
  supabase: Parameters<typeof readFlagStage>[0],
  opts: Parameters<typeof evaluateFlagStage>[1] = {},
): Promise<boolean> {
  return evaluateFlagStage(await readFlagStage(supabase, YOUTH_JOIN_FLAG_KEY), opts);
}

const RETRY_AFTER_MS = [250, 1000];
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * Til de steder, der ellers giver en plads uden om køen (nye hold og comebacks). En kort fejl prøves igen: med
 * Deltag slukket er der ingen kø og ingen knap, så holdet ellers ville stå uden plads. Kan kontakten slet ikke
 * læses, kastes der, i stedet for at holdet springer en kø over, som måske er tændt.
 */
export async function isYouthJoinRunning(
  supabase: Parameters<typeof readFlagStage>[0], { wait = sleep }: { wait?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return evaluateFlagStage(await readFlagStageStrict(supabase, YOUTH_JOIN_FLAG_KEY), { engineWrite: true });
    } catch (err) {
      if (attempt >= RETRY_AFTER_MS.length) throw err;
      await wait(RETRY_AFTER_MS[attempt]);
    }
  }
}
