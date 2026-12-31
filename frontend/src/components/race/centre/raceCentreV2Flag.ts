// #9723 · Kontakten race_centre_v2_9723 (off | beta | on), samme mønster som løbssidens
// racePageV6Flag.ts: serverens svar afgør, og den sidst kendte værdi huskes pr. konto,
// så en spiller med kontakten ikke ser den gamle side først. Uden husket værdi tegnes
// den gamle side straks.
import { useEffect, useState } from "react";
import { fetchPlayerFeatureFlags } from "../../../lib/playerFeatureFlags.js";
import { getSession } from "../../../lib/supabase";
import { rememberAfterAnswer, rememberedFor, rememberedFromFlags, type RememberedRacePageV6 as Remembered, type StorageLike } from "../v6/racePageV6FlagCache.ts";

export const RACE_CENTRE_V2_FLAG_KEY = "race_centre_v2_9723";
const LAST_KEY = "cz_race_centre_v2_last";
const NOTHING: Remembered = { userId: null, on: false };

function storage(): StorageLike | null {
  try {
    return window.localStorage;
  } catch {
    return null; // catch-ok: blokeret lager = ingen husket værdi = gammel side straks
  }
}

function readLast(): Remembered {
  try {
    const parsed = JSON.parse(storage()?.getItem(LAST_KEY) ?? "null") as Remembered | null;
    return parsed && typeof parsed.userId === "string" && parsed.on === true ? { userId: parsed.userId, on: true } : NOTHING;
  } catch {
    return NOTHING; // catch-ok: ulæseligt lager = slukket
  }
}

function writeLast(value: Remembered): void {
  try {
    storage()?.setItem(LAST_KEY, JSON.stringify(value));
  } catch {
    /* catch-ok: kan værdien ikke huskes, gælder serverens svar stadig */
  }
}

async function currentUserId(): Promise<string | null> {
  try {
    const { data } = await getSession();
    return data?.session?.user?.id ?? null;
  } catch {
    return null; // catch-ok: ukendt konto = den huskede værdi bruges ikke
  }
}

export function useRaceCentreV2Enabled(): boolean {
  const [remembered] = useState(readLast);
  const [enabled, setEnabled] = useState(remembered.on);
  useEffect(() => {
    let alive = true;
    let answered = false;
    const userId = currentUserId();
    if (remembered.on) {
      void userId.then((id) => {
        if (alive && !answered && !rememberedFor(remembered, id)) setEnabled(false);
      });
    }
    void fetchPlayerFeatureFlags().then(async (flags: Record<string, boolean>) => {
      answered = true;
      if (alive) setEnabled(rememberedFromFlags(flags, RACE_CENTRE_V2_FLAG_KEY) === true);
      writeLast(rememberAfterAnswer(flags, RACE_CENTRE_V2_FLAG_KEY, await userId));
    });
    return () => { alive = false; };
  }, [remembered]);
  return enabled;
}
