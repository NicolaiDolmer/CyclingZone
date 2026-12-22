// #9744 · Bonustilbud, mens sæsonen skifter (ejer 22/12): et tilbud, der ikke kan
// accepteres, skal ikke vises. Fra skiftet er begyndt, til den nye sæson er åben,
// sender serveren intet åbent tilbud, og svar fra en gammel fane afvises uden at
// ændre noget.
//
// Signalet er skiftets egen kvittering (season_cutover_readiness): rækken oprettes,
// når skiftet begynder, og `opened_at` sættes i samme transaktion, som åbner sæsonen.
// Dør skiftet undervejs, forbliver tilbuddet skjult, til skiftet er genoptaget.
import type { SupabaseClient } from "@supabase/supabase-js";
import { SUNDAY_TRANSITION_FROM_SEASON } from "./seasonLookup.js";
import { captureException } from "./sentry.js";

const BONUS_OFFER_LAYER = 6;

type SeasonRow = { id: string; number: number; status: string };
type ConsequenceRow = { layer?: number | null; status?: string | null; expires_at_season_id?: string | null };

/** Svaret til en gammel fane. Uden errorCode viser siden sin egen tekst: "Prøv igen". */
export const BONUS_OFFER_SEASON_SWITCHING = "season_switching";

/** Er sæsonskiftet i gang lige nu? Kaster, hvis det ikke kan læses. */
export async function isSeasonSwitchRunning(supabase: SupabaseClient): Promise<boolean> {
  // pagination-safe: den aktive sæson og den næste.
  const { data, error } = await supabase.from("seasons").select("id, number, status").in("status", ["active", "upcoming"]);
  if (error) throw new Error(`season switch: ${error.message}`);
  const seasons = (data ?? []) as SeasonRow[];
  for (const next of seasons) {
    if (next.status !== "upcoming" || next.number < SUNDAY_TRANSITION_FROM_SEASON) continue;
    const from = seasons.find((season) => season.status === "active" && season.number === next.number - 1);
    if (!from) continue;
    const { data: receipt, error: receiptError } = await supabase.rpc("read_season_cutover_preparation", {
      p_from_season_id: from.id, p_to_season_id: next.id,
    });
    if (receiptError) throw new Error(`season switch: ${receiptError.message}`);
    if (receipt?.from_season_id && !receipt.opened_at) return true;
  }
  return false;
}

/** Til visning: kan skiftet ikke læses, skjules tilbuddet, så siden aldrig viser en knap, der fejler. */
export async function areBonusOffersHidden(supabase: SupabaseClient): Promise<boolean> {
  try {
    return await isSeasonSwitchRunning(supabase);
  } catch (error) {
    captureException(error);
    return true;
  }
}

/** Fjerner åbne tilbud, som ikke kan accepteres nu. Kvitteringer og andre lag røres ikke. */
export function withoutClosedBonusOffers<Row extends ConsequenceRow>(
  rows: Row[] | null | undefined,
  { hidden, currentSeasonId }: { hidden: boolean; currentSeasonId: string | null },
): Row[] {
  return (rows ?? []).filter((row) => {
    if (Number(row.layer ?? BONUS_OFFER_LAYER) !== BONUS_OFFER_LAYER || row.status !== "active") return true;
    if (hidden) return false;
    return row.expires_at_season_id == null || currentSeasonId == null || row.expires_at_season_id === currentSeasonId;
  });
}
