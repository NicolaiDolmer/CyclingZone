// #8810 (ejer 22/12): hvor langt sæsonen er, og hvornår aldringens fald sker. Potentialet og
// prognosen læser begge dette, så de aldrig regner med to forskellige sæsoner.
//
// Potentialet lægger kun den træning til, der er tilbage af sæsonen. Før blev der altid lagt en
// hel sæson til, så tallet steg uge for uge og faldt igen ved hvert skifte.
//
// Gradvis aldring ejes af #8531 (kontakten gradual_aging_8531). Her læses kun, OM sæsonens fald
// sker gradvist, aldrig den enkelte rytters plan: tallene må ikke røbe, hvornår næste point falder.
import { copenhagenDateString } from "./copenhagenTime.js";
import { RACE_DATES_WITH_SUNDAY_TRANSITION } from "./calendarStartDate.js";
import { readFlagStage } from "./featureStage.js";

/** Første dato med den nye regning: tallet flyttes én gang, søndag efter skiftet til sæson 7. */
export const REMAINING_DATES_FROM = "2026-12-27";
const GRADUAL_AGING_FLAG = "gradual_aging_8531";
const DATES_PER_SEASON = RACE_DATES_WITH_SUNDAY_TRANSITION + 1;
const DAY_MS = 86_400_000;

export interface SeasonCourse {
  /** Andelen af sæsonens datoer, der er gået (0-1). */
  seasonProgress: number;
  /** Sæsonens fald sker ét point ad gangen gennem sæsonen og ikke ved skiftet. */
  gradualAging: boolean;
}

/** Hele sæsonen er tilbage, og faldet sker ved skiftet: regningen, som den var før #8810. */
export const FULL_SEASON: Readonly<SeasonCourse> = Object.freeze({ seasonProgress: 0, gradualAging: false });

/** Dags dato er ikke gået endnu. Uden startdato regnes sæsonen som hel. */
export function seasonProgressOn(startDate: string | null | undefined, today: string): number {
  if (today < REMAINING_DATES_FROM) return 0;
  const elapsed = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${String(startDate ?? "").slice(0, 10)}T00:00:00Z`)) / DAY_MS;
  return Number.isFinite(elapsed) ? Math.max(0, Math.min(1, elapsed / DATES_PER_SEASON)) : 0;
}

/**
 * Blev sæsonens fald lagt i en plan ved skiftet? Kontakten alene er ikke nok: tændes den midt i en
 * sæson, er den sæsons fald allerede sket. Slukket læses kun kontakten. Kaster ved læsefejl, så de
 * gamle tal står, til kørslen prøver igen.
 */
export async function isSeasonAgingGradual(supabase: any, seasonNumber: number): Promise<boolean> {
  if ((await readFlagStage(supabase, GRADUAL_AGING_FLAG, { strict: true })) !== "on") return false;
  // schema-columns-ok: tabellen kommer fra database/2026-12-22-8531-gradual-aging.sql
  const { data, error } = await supabase.from("rider_aging_plan").select("season_number")
    .eq("season_number", seasonNumber).limit(1);
  if (error) throw new Error(`rider_aging_plan: ${error.message}`);
  return Boolean(data?.length);
}

/** Sæsonens forløb for den aktive sæson `{ number, start_date }`. */
export async function loadSeasonCourse(
  supabase: any, season: { number: number | string; start_date?: string | null }, now: Date,
): Promise<SeasonCourse> {
  return {
    seasonProgress: seasonProgressOn(season.start_date, copenhagenDateString(now)),
    gradualAging: await isSeasonAgingGradual(supabase, Number(season.number)),
  };
}
