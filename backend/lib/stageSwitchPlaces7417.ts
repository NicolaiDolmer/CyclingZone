// #7417 "Vælg hvornår": stederne, hvor motoren faktisk skifter opgave, udledt af motorens egen rute. Siden regner
// dem ikke selv, saa et valgt sted aldrig kan staa et andet sted end skiftet. Motoren og de gemte planer er uroerte.
//
// Etapeplanen skifter ved en graense mellem to af rutens stykker (stagePlanEngine.advanceStagePlan). Et punkt inde i
// et stykke skifter ved den naermeste graense: en top inde i brosten eller grus, og 10 km-graensen inde i en
// nedkoersel (finalKmBoundary7383 deler alle andre stykker).
import { routeFromStageProfileRow } from "./engine/v4/adapters/routeAdapter.ts";
import { splitAtFinalKm7383 } from "./engine/v4/adapters/finalKmBoundary7383.ts";
import type { RouteV2 } from "./engine/v4/types.ts";
import { evaluateFlagStage, readFlagStage } from "./featureStage.js";
import { applyRouteProfileHills } from "./routeProfileHillsFlag.js";
import { STAGE_PLAN_FINAL_KM, isTimeTrialProfile, stretchHasHuntPassage } from "./stagePlan.ts";
import { stagePlanRouteFromV4 } from "./stagePlanEngine.ts";

export const CHOOSE_WHEN_7417_FLAG_KEY = "choose_when_7417";

/** Er kontakten taendt for seeren? Staar her ved noeglen, saa katalog-proeven (#5259) kan foelge den. */
export async function chooseWhen7417Open({ supabase, isBetaTester }: { supabase: unknown; isBetaTester: () => Promise<boolean> }): Promise<boolean> {
  return evaluateFlagStage(await readFlagStage(supabase, CHOOSE_WHEN_7417_FLAG_KEY), { isBetaTester: await isBetaTester() });
}

/**
 * Et sted i planen og den kilometer, motoren skifter ved. `in_finale`: opgaverne skifter foerst i finalen, men
 * holdarbejde (tempo, hold lederen fremme) allerede ved `work_km`, hvor det sidste stykke begynder. `hunt_km`: en jagt
 * paa point begynder her i stedet, fordi spurten ligger senere i samme stykke.
 */
export type SwitchPlace7417 = ({ at: "kom"; kom_index: number; km: number } | { at: "final_km"; km: number; in_finale?: true; work_km?: number }) & { hunt_km?: number };

const round2 = (km: number): number => Math.round(km * 100) / 100;

/**
 * Stederne i rutens raekkefoelge. To steder paa samme kilometer er ét skift. Ligger 10 km-graensen i anden halvdel
 * af rutens sidste stykke (en lang nedkoersel mod maal), skifter opgaverne foerst i finalen, og holdarbejde ved
 * stykkets start. Stedet findes stadig og har maerket `in_finale`. En top dér er ikke et sted.
 */
export function switchPlaces7417(route: RouteV2): SwitchPlace7417[] {
  const segments = splitAtFinalKm7383(route.segments, route.distance_km);
  const switchKm = (km: number): number | null => {
    for (let i = 1; i < segments.length; i++) {
      const { from_km, to_km } = segments[i];
      if (km <= from_km + (to_km - from_km) / 2) return round2(from_km);
    }
    return null;
  };
  // Samme regel som motorens (#7855): en jagt med sin spurt senere i stykket begynder ved stykkets start.
  const huntRoute = stagePlanRouteFromV4(route, { jerseyHunt7855: true });
  const withHunt = (place: SwitchPlace7417, pointKm: number): SwitchPlace7417 => {
    const segment = segments.find((s, i) => i > 0 && pointKm > s.from_km && pointKm < s.to_km);
    const early = segment && round2(segment.from_km) < place.km && stretchHasHuntPassage(huntRoute, "sprint", pointKm, segment.to_km);
    return early ? { ...place, hunt_km: round2(segment.from_km) } : place;
  };
  const wanted: SwitchPlace7417[] = [
    ...stagePlanRouteFromV4(route).climbs.map((c) => ({ at: "kom" as const, kom_index: c.index, km: c.km })),
    { at: "final_km", km: route.distance_km - STAGE_PLAN_FINAL_KM },
  ];
  return wanted
    .flatMap((place): SwitchPlace7417[] => {
      if (!(place.km > 0)) return [];
      const km = switchKm(place.km);
      if (km === null) return place.at === "final_km" ? [withHunt({ ...place, km: round2(place.km), in_finale: true, work_km: round2(segments[segments.length - 1].from_km) }, place.km)] : [];
      return km > 0 ? [withHunt({ ...place, km }, place.km)] : [];
    })
    .sort((a, b) => a.km - b.km);
}

type Row = Record<string, unknown> & { stage_number: number };
type Db = { from: (table: string) => { select: (cols: string) => { eq: (col: string, value: unknown) => PromiseLike<{ data: unknown; error: { message: string } | null }> } } };

/**
 * Stederne pr. etape til taktiksiden, eller false, naar valget ikke er med (kontakten slukket, eller stederne kan ikke
 * hentes). Siden viser saa de faste felter. En etape uden gemt rute eller en enkeltstart har ingen steder.
 */
export async function loadSwitchPlaces7417({ supabase, race, rulesRevision = null, open, hills = applyRouteProfileHills, onError = () => {} }: {
  supabase: Db; race: { id: string }; rulesRevision?: unknown; open: () => Promise<boolean>;
  hills?: (args: { supabase: Db; raceId: string; stages: Row[]; rulesRevision: unknown }) => Promise<boolean>; onError?: (error: unknown) => void;
}): Promise<Record<string, SwitchPlace7417[]> | false> {
  try {
    if (!(await open())) return false;
    const { data, error } = await supabase
      .from("race_stage_profiles")
      .select("stage_number, profile_type, finale_type, distance_km, climbs, sprints, sectors, segments, weather")
      .eq("race_id", race.id); // pagination-safe: eet loebs etaper (maks en grand tour)
    if (error) throw new Error(`race_stage_profiles: ${error.message}`);
    const stages = ((data ?? []) as Row[]).filter((row) => !isTimeTrialProfile(row["profile_type"]) && Array.isArray(row["segments"]) && row["segments"].length > 0);
    await hills({ supabase, raceId: race.id, stages, rulesRevision }); // samme rute, som loebet koeres paa (#7290)
    return Object.fromEntries(stages.map((row) => [String(row.stage_number), switchPlaces7417(routeFromStageProfileRow(row as never))]));
  } catch (error) {
    onError(error);
    return false;
  }
}
