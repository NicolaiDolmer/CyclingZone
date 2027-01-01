// #7417: stederne, hvor motoren skifter opgave, som serveren sender dem (backend `stageSwitchPlaces7417.ts`).
import { SEGMENT_WORK_TASKS, legHuntTask, triggerKm, type StagePlanLeg, type StagePlanRoute, type StagePlanTrigger } from "../race/StagePlanModel.ts";

/** Planens skift-punkt og den kilometer, hvor motoren skifter. `in_finale`: først i finalen, men holdarbejde allerede ved `work_km`.
 * `hunt_km`: en jagt på point begynder her i stedet, fordi spurten ligger senere i samme stykke. */
export type SwitchPlace = ({ at: "kom"; kom_index: number; km: number } | { at: "final_km"; km: number; in_finale?: true; work_km?: number }) & { hunt_km?: number };
/** Ruten med etapens steder fra serveren. Udeladt = serveren sender dem ikke (ældre svar): rutens egne kilometer. */
export type WhenRoute = StagePlanRoute & {
  switch_places_7417?: readonly SwitchPlace[];
  /** #7884: planens ene angreb fra et sted. `until`: her slutter det senest; null = det holder til mål. */
  attack_zone_7884?: { foot: number; until: number | null };
};

type AttackPlace = { kind: string; trigger: { at: string; kom_index?: number }; foot_km?: number; climb_indexes?: readonly number[]; facts?: { foot_km?: number; length_km?: number }; label?: object };

/** #7884: ruten med angrebet på, så opgaverne før, under og efter det tæller, som motoren kører dem. */
export function withAttackZone7884(route: WhenRoute, place: AttackPlace | null): WhenRoute {
  const foot = place?.foot_km ?? place?.facts?.foot_km;
  if (!place || foot === undefined) return route;
  const topOf = (index: number | undefined) => route.climbs.find((c) => c.index === index)?.km;
  // Et stykke brosten eller grus varer til toppen af en bakke, der ligger i det eller lige efter.
  const top = place.kind === "climb" ? topOf(place.trigger.kom_index) : place.kind === "sector" ? Math.max(foot + (place.facts?.length_km ?? 0), ...(place.climb_indexes ?? []).map((i) => topOf(i) ?? 0)) : undefined;
  const until = top === undefined || top >= route.distance_km || (place.label && "summit_finish" in place.label && place.label.summit_finish === true) ? null : top;
  return { ...route, attack_zone_7884: { foot: place.kind === "finale" ? placeOf({ at: "final_km" }, route)?.km ?? foot : foot, until } };
}

/** Et led fra et angrebssted (#7884) har ingen af etapeplanens egne skift-punkter. */
const isAttackLeg = ({ from }: StagePlanLeg): boolean => !!from && !["kom", "final_km", "dropped"].includes(from.at);

/** Et skift, der ville slette opgaven før det. Det kan ikke vælges, og siden siger hvorfor. */
export const NO_ROOM = "when_7417_no_room";
/** Holdarbejde (tempo, hold lederen fremme) kan ikke begynde i finalen. */
export const NOT_IN_FINALE = "when_7417_not_in_finale";

/** Stedet fra serveren for et skift-punkt; undefined = ikke bekræftet. */
export function placeOf(from: StagePlanTrigger, route: WhenRoute): SwitchPlace | undefined {
  return route.switch_places_7417?.find((p) => (p.at === "kom" ? from.at === "kom" && p.kom_index === from.kom_index : from.at === p.at));
}

/** Hvor motoren skifter til leddet; null = det har intet sted. Holdarbejde og jagt på point kan have deres egen kilometer. */
function legSwitchKm(leg: StagePlanLeg, route: WhenRoute): number | null {
  const { task, from } = leg;
  if (!from || from.at === "dropped") return null;
  if (isAttackLeg({ task, from })) return route.attack_zone_7884?.foot ?? null;
  const place = placeOf(from, route);
  if (place?.hunt_km !== undefined && task === "hunt_points") return place.hunt_km;
  return place?.at === "final_km" && place.work_km !== undefined && SEGMENT_WORK_TASKS.has(task) ? place.work_km : place?.km ?? triggerKm(from, route);
}

/**
 * Leddene, hvor det næste skifter samme sted eller før, så motoren aldrig kører dem. En opgave, der begynder under
 * et angreb, venter, til angrebet er slut (`until`). Angrebet selv bliver altid kørt.
 */
function passedOver(legs: readonly StagePlanLeg[], kmOf: (leg: StagePlanLeg) => number | null, until: number | null = null): StagePlanLeg[] {
  const attack = legs.findIndex(isAttackLeg);
  const placed = legs.flatMap((leg, i) => { const km = kmOf(leg); return km === null ? [] : [{ leg, km: attack >= 0 && i > attack ? Math.max(km, until ?? km) : km }]; });
  return placed.filter(({ leg, km }, i) => !isAttackLeg(leg) && placed[i + 1] !== undefined && placed[i + 1].km <= km).map(({ leg }) => leg);
}

/** Ville ændringen få motoren til at springe en opgave over, som den ikke allerede sprang over? Uden steder fra serveren: nej, som i dag. */
export function skipsMore7417(next: readonly StagePlanLeg[], before: readonly StagePlanLeg[] | null, route: WhenRoute): boolean {
  if (!route.switch_places_7417) return false;
  const skipped = (legs: readonly StagePlanLeg[]) => passedOver(legs, (leg) => legSwitchKm(leg, route), route.attack_zone_7884?.until).map(({ task, from }) => `${task} ${from?.at === "kom" ? from.kom_index : from?.at}`);
  const known = skipped(before ?? []);
  return skipped(next).some((leg) => !known.includes(leg));
}

/** Gemte opgaver, motoren aldrig når til, fordi den næste begynder samme sted. Siden siger det ved rytteren. */
export function skippedTasks7417(legs: readonly StagePlanLeg[], route: WhenRoute): StagePlanLeg["task"][] {
  return skippedLegs(legs, route).map(({ task }) => task);
}

function skippedLegs(legs: readonly StagePlanLeg[], route: WhenRoute): StagePlanLeg[] {
  return route.switch_places_7417 ? passedOver(legs, (leg) => legSwitchKm(leg, route), route.attack_zone_7884?.until).filter((leg) => legHuntTask(leg) === null) : [];
}

/** Planen, som den bliver kørt: "I dag" og dagens belastning tæller ikke en opgave, han aldrig når til. */
export function riddenLegs7417(legs: readonly StagePlanLeg[], route: WhenRoute): readonly StagePlanLeg[] {
  const skipped = skippedLegs(legs, route);
  return skipped.length ? legs.filter((leg) => !skipped.includes(leg)) : legs;
}

/** Hvorfor motoren ikke kan køre ændringen, som den ser ud; null = den kan. Det, der allerede står i planen, spærrer ikke. */
export function placeError7417(next: readonly StagePlanLeg[], before: readonly StagePlanLeg[] | null, route: WhenRoute): string | null {
  const workInFinale = (legs: readonly StagePlanLeg[]) => legs.flatMap(({ task, from }) => {
    const place = from && placeOf(from, route);
    return place?.at === "final_km" && place.in_finale && SEGMENT_WORK_TASKS.has(task) ? [task] : [];
  });
  const known = workInFinale(before ?? []);
  if (workInFinale(next).some((task) => !known.includes(task))) return NOT_IN_FINALE;
  return skipsMore7417(next, before, route) ? NO_ROOM : null;
}

/**
 * Planen uden de led, der deler skift med det næste. De bliver aldrig kørt og står ikke i felterne, så de må ikke
 * spærre for et nyt valg. Et led med jagt på point køres til stykket er slut og bliver stående. Er der ingen, er det samme array.
 */
export function withoutSharedSwitch7417<T extends readonly StagePlanLeg[] | null>(legs: T, route: WhenRoute): T {
  if (!legs || !route.switch_places_7417) return legs;
  const shared = passedOver(legs, ({ from }) => (from && from.at !== "dropped" ? placeOf(from, route)?.km ?? triggerKm(from, route) : null)).filter((leg) => legHuntTask(leg) === null);
  return shared.length ? legs.filter((leg) => !shared.includes(leg)) as unknown as T : legs;
}
