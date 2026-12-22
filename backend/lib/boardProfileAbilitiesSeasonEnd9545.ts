// #9545 · Sæsonskiftet læser kontakten for bestyrelsens holdprofil strengt.
//
// Alle andre veje bruger isBoardProfileAbilitiesEnabled, hvor et fejlet opslag betyder
// slukket. Ved skiftet ville det give alle hold mål ud fra den gamle holdtype, uden at
// nogen så det. Her prøves opslaget igen, og bliver det ved med at fejle, stopper skiftet
// før sin første skrivning. En manglende række er ikke en fejl og betyder stadig slukket.

import { readFlagStage } from "./featureStage.js";
import { BOARD_PROFILE_ABILITIES_FLAG_KEY, evaluateBoardProfileAbilitiesFlag } from "./boardProfileAbilities9545.js";

const RETRY_DELAYS_MS = [500, 1_500, 4_000];

type FlagClient = Parameters<typeof readFlagStage>[0];
type Sleep = (ms: number) => Promise<unknown>;

const wait: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function readBoardProfileAbilitiesForSeasonEnd(supabase: FlagClient, sleep: Sleep = wait): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return evaluateBoardProfileAbilitiesFlag(await readFlagStage(supabase, BOARD_PROFILE_ABILITIES_FLAG_KEY, { strict: true }));
    } catch (cause) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        throw new Error(
          `Could not read ${BOARD_PROFILE_ABILITIES_FLAG_KEY} after ${attempt + 1} attempts; season end stopped before any writes`,
          { cause },
        );
      }
      console.warn(`  ⚠️  ${BOARD_PROFILE_ABILITIES_FLAG_KEY} could not be read at season end (attempt ${attempt + 1}); retrying in ${delay} ms`);
      await sleep(delay);
    }
  }
}
