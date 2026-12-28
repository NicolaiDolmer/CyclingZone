// #2490 / #9664: den daglige kontrol af det, spillet gemmer om en rytters vej (potentialet, prognosen
// og træningsvalgene). Databasen skriver selv hver ændring; her ses efter, om en blev overset, og den
// skrives ind med det samme. SQL: database/2026-12-25-2490-history-check-one-snapshot.sql.
import { readFlagStage } from "./featureStage.js";

export const RIDER_HISTORY_FLAG = "rider_history_2490";

/** Antal rækker, kontrollen måtte skrive. `ended` er valg og prognoser, der ikke gælder mere. */
type Added = { on: boolean; potential: number; prognosis: number; choices: number; ended: number };

/** Slukket læses kun kontakten, så databasens funktion gerne må mangle. Kaster ved databasefejl. */
export async function runRiderHistoryCheck({ supabase, captureException }: {
  supabase: any; captureException: (error: Error, context?: any) => void;
}): Promise<Added | null> {
  if ((await readFlagStage(supabase, RIDER_HISTORY_FLAG, { strict: true })) !== "on") return null;
  const { data, error } = await supabase.rpc("check_rider_history_2490");
  if (error) throw new Error(`check_rider_history_2490: ${error.message}`);
  const added: Added = data;
  // `ended` alene er ikke en fejl: ved et sæsonskift ophører de faste valg, der ikke følger med.
  if (added.potential + added.prognosis + added.choices > 0) {
    captureException(new Error("Rider history: the daily check had to add missing changes"), {
      tags: { cron: "rider history check" }, fingerprint: ["rider-history-gap"], extra: added,
    });
  }
  return added;
}
