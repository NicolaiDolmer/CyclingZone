// #9545 · Sæsonskiftet læser kontakten for bestyrelsens holdprofil strengt.
//
// Alle andre veje bruger isBoardProfileAbilitiesEnabled, hvor et fejlet opslag betyder
// slukket. Ved skiftet ville det give hold mål ud fra den gamle holdtype, uden at nogen
// så det. Her prøves opslaget igen, og bliver det ved med at fejle, stopper kørslen før
// sin første skrivning. Svaret sendes med ned til de genindplacerede hold, så kontakten
// ikke læses igen midt i skiftet. En manglende række er ikke en fejl og betyder slukket.

import { readFlagStage } from "./featureStage.js";
import { BOARD_PROFILE_ABILITIES_FLAG_KEY, evaluateBoardProfileAbilitiesFlag } from "./boardProfileAbilities9545.js";
import { normalizeSupabaseErrorMessage } from "./supabaseErrorNormalize.js";

const RETRY_DELAYS_MS = [500, 1_500, 4_000];

type FlagClient = Parameters<typeof readFlagStage>[0];
type Options = { flagRetrySleep?: (ms: number) => Promise<unknown> };

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Databasens egen fejltekst, ellers dens kode, ellers fejlen selv. En HTML-fejlside kortes
 * ned til en fast tekst, for skiftets alarm bruger beskeden til at undgå gentagelser.
 */
function reasonOf(error: unknown): string {
  const cause = (error instanceof Error ? error.cause : null) as { message?: unknown; code?: unknown } | null | undefined;
  const text = cause?.message || cause?.code || (error instanceof Error ? error.message : error);
  return normalizeSupabaseErrorMessage(String(text));
}

export async function readBoardProfileAbilitiesForSeasonEnd(
  supabase: FlagClient, { flagRetrySleep = wait }: Options = {},
): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return evaluateBoardProfileAbilitiesFlag(await readFlagStage(supabase, BOARD_PROFILE_ABILITIES_FLAG_KEY, { strict: true }));
    } catch (cause) {
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        throw new Error(
          `Kontakten ${BOARD_PROFILE_ABILITIES_FLAG_KEY} kunne ikke læses efter ${attempt + 1} forsøg (${reasonOf(cause)}). `
            + "Kørslen stoppede, før den skrev noget.",
          { cause },
        );
      }
      console.warn(`  ⚠️  Kontakten ${BOARD_PROFILE_ABILITIES_FLAG_KEY} kunne ikke læses (forsøg ${attempt + 1}: ${reasonOf(cause)}); prøver igen om ${delay} ms`);
      await flagRetrySleep(delay);
    }
  }
}
