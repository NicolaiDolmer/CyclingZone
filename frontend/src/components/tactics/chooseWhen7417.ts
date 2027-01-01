// #7417 (ejer 23/12, "Ja, "Vælg hvornår""): spilleren vælger, ved hvilken stigning en rytter skifter opgave.
// Ren logik, bag kontakten `choose_when_7417`. Felterne er de samme tre som i dag; det nye er, at et felt kan
// slutte ved en hvilken som helst stigning. Planen gemmes som før (etapeplanens led), så motoren og serverens
// kontrol er uændrede. Rører man ikke knappen, er planen præcis den samme.
import {
  SEGMENT_WORK_TASKS, TERMINAL_TASKS, legHuntTask, triggerKm, validateStagePlanLegs,
  type StagePlanLeg, type StagePlanRole, type StagePlanRoute, type StagePlanTask, type StagePlanTaskChoice, type StagePlanTrigger,
} from "../race/StagePlanModel.ts";
import { droppedLeg, partChoices, routeParts, type RoutePart, type RoutePartLabel } from "./tacticsV6cModel.ts";
import { NO_ROOM, placeError7417, placeOf, type SwitchPlace, type WhenRoute } from "./switchPlaces7417.ts";

export { NO_ROOM, type WhenRoute };

/** `sure`: stedet er bekræftet af motoren og kan vælges. Ellers vises det kun, hvis det allerede er gemt. */
type KnownPlace = WhenOption & { sure: boolean };

export interface WhenOption {
  key: string;
  from: StagePlanTrigger;
  /** Kilometeren, hvor motoren skifter. */
  km: number;
  /** Hvor feltet begynder på ruten. Et led, der er gemt på samme skift, ligger aldrig før det. */
  startKm: number;
  /** Opgaverne skifter først i finalen her, fordi de sidste 10 km ligger inde i en lang nedkørsel mod mål. */
  inFinale?: true;
  /** Med `inFinale`: kilometeren, hvor holdarbejde (tempo, hold lederen fremme) skifter i stedet. */
  workKm?: number;
  /** Stigningens navn og kategori; null for de sidste 10 km. */
  climb: { name: string | null; category: string } | null;
}

/** Hvilke steder felterne slutter ved. Planen har skiftene, men ikke hvilket felt et enkelt skift står i. */
export type WantedWhen = readonly string[];
export interface WhenChange { legs: StagePlanLeg[]; wanted: WantedWhen; error: string | null }

const keyOf = (from: StagePlanTrigger): string => (from.at === "kom" ? `kom:${from.kom_index}` : from.at);

/** Ruten med etapens steder fra serverens svar. Mangler etapen, er der ingen nye steder at vælge. */
export function withSwitchPlaces7417(route: StagePlanRoute, raw: Record<string, unknown> | null | undefined, stage: number | null): WhenRoute {
  const places = stage == null ? undefined : raw?.[String(stage)];
  return { ...route, switch_places_7417: Array.isArray(places) ? (places as SwitchPlace[]) : [] };
}

/** Hvor motoren skifter ved et skift-punkt. Har serveren ikke bekræftet stedet, er det rutens egen kilometer. */
function switchAt(from: StagePlanTrigger, route: WhenRoute): { km: number; sure: boolean; inFinale?: true; workKm?: number } | null {
  const place = placeOf(from, route);
  if (place) return { km: place.km, sure: true, ...(place.at === "final_km" && place.in_finale ? { inFinale: true as const, workKm: place.work_km } : {}) };
  const km = triggerKm(from, route);
  return km === null ? null : { km, sure: !route.switch_places_7417 };
}

/**
 * Alle steder, en opgave kan skifte: toppen af hver stigning og de sidste 10 km, i rutens rækkefølge. Skifter motoren
 * samme sted for to af dem, er de ét sted. Det hedder efter det punkt, der ligger, hvor der skiftes. En top præcis
 * 10 km før mål står som de sidste 10 km, som i dagens felter.
 */
export function whenOptions(route: WhenRoute): WhenOption[] {
  return knownPlaces(route).flatMap(({ sure, ...option }) => (sure ? [option] : []));
}

function knownPlaces(route: WhenRoute): KnownPlace[] {
  const points: { from: StagePlanTrigger; climb: WhenOption["climb"] }[] = [
    { from: { at: "final_km" }, climb: null },
    ...route.climbs.map((c) => ({ from: { at: "kom" as const, kom_index: c.index }, climb: { name: c.name, category: c.category } })),
  ];
  const all = points.flatMap(({ from, climb }): KnownPlace[] => {
    const at = switchAt(from, route);
    return at && at.km > 0 ? [{ key: keyOf(from), from, ...at, startKm: triggerKm(from, route) ?? at.km, climb }] : [];
  });
  const off = (o: KnownPlace) => (o.sure ? 0 : route.distance_km) + Math.abs(o.startKm - o.km);
  return [...new Set(all.map((o) => o.km))].sort((a, b) => a - b).map((km) => {
    const same = all.filter((o) => o.km === km).sort((a, b) => off(a) - off(b));
    return { ...same[0], startKm: Math.min(...same.map((o) => o.startKm)) };
  });
}

/** De sidste 10 km, eller det sted, de falder sammen med. */
const finalOption = (options: readonly KnownPlace[], route: WhenRoute): KnownPlace | undefined => optionAt({ at: "final_km" }, options, route) ?? undefined;

/** Stedet for et gemt skift. En top, der skifter samme sted som et andet punkt, er det sted. */
function optionAt(from: StagePlanTrigger | undefined, options: readonly KnownPlace[], route: WhenRoute): KnownPlace | null {
  if (!from || from.at === "dropped") return null;
  const km = switchAt(from, route)?.km;
  return options.find((o) => o.key === keyOf(from)) ?? options.find((o) => o.km === km) ?? null;
}

/** Rytterens to skift (ét på en rute uden stigninger): planens egne, fyldt op med dagens faste steder. */
function boundariesOf(legs: readonly StagePlanLeg[], route: WhenRoute, wanted: WantedWhen | null): WhenOption[] {
  const options = knownPlaces(route), byKey = new Map(options.map((o) => [o.key, o]));
  const own = [...new Set(legs.flatMap((leg) => optionAt(leg.from, options, route) ?? []))];
  const final = finalOption(options, route);
  const before = options.filter((o) => o.climb && final && o.km < final.km);
  const first = before.find((o) => o.sure) ?? before[0];
  const fixed = [first, final].flatMap((o) => o ?? []);
  // Et sted, planen ikke skifter ved, bliver ikke gemt. Så feltet viser dagens faste sted nu, ikke først efter et gem.
  const picked = (wanted ?? []).flatMap((key, i) => { const o = byKey.get(key); return o ? [own.includes(o) ? o : fixed[i] ?? o] : []; });
  if (picked.length && picked.length === wanted?.length && picked.every((o, i) => i === 0 || o.km > picked[i - 1].km) && own.every((o) => picked.includes(o))) return picked;
  if (own.length !== 1) return own.length ? own : fixed;
  if (fixed.includes(own[0])) return fixed;
  return [...(final && own[0].km < final.km ? [own[0], final] : [...(fixed.slice(0, 1)), own[0]])];
}

/** Køres samme stigning flere gange, siger kilometeren hvilken. */
function endLabel(end: WhenOption, route: WhenRoute): RoutePartLabel {
  if (!end.climb) return { key: "toLastTen" };
  const name = end.climb.name, again = route.climbs.filter((c) => c.name === name).length > 1;
  return name ? { key: "toClimb", name: again ? `${name}, km ${Math.round(end.km)}` : name } : { key: "toClimbUnnamed", category: end.climb.category, km: Math.round(end.km) };
}

function partsFrom(ends: readonly WhenOption[], route: WhenRoute): RoutePart[] {
  // Ingen steder at vælge (ingen ruteprofil, eller højst 10 km): dagens felter.
  if (!ends.length) return routeParts(route);
  const last = ends[ends.length - 1];
  return [
    ...ends.map((end, i): RoutePart => ({ km: ends[i - 1]?.startKm ?? 0, from: ends[i - 1]?.from ?? null, label: endLabel(end, route) })),
    { km: last.startKm, from: last.from, label: { key: last.climb ? "toFinish" : "lastTen" } },
  ];
}

/** Rytterens rutedele med hans egne skift. */
export function partsOfRider(legs: readonly StagePlanLeg[], route: WhenRoute, wanted: WantedWhen | null): RoutePart[] {
  return partsFrom(boundariesOf(legs, route, wanted), route);
}

/** Det sted, hvor felt nummer `boundary` slutter i dag; null for det sidste felt. */
export function whenKeyOf(legs: readonly StagePlanLeg[], route: WhenRoute, wanted: WantedWhen | null, boundary: number): string | null {
  return boundariesOf(legs, route, wanted)[boundary]?.key ?? null;
}

/** Skifter han opgave, hvor felt nummer `boundary` slutter? Har han samme opgave før og efter, er der intet sted at vælge. */
export function switchesAt7417(legs: readonly StagePlanLeg[], route: WhenRoute, wanted: WantedWhen | null, boundary: number): boolean {
  const options = knownPlaces(route), key = boundariesOf(legs, route, wanted)[boundary]?.key;
  return key !== undefined && legs.some((leg) => optionAt(leg.from, options, route)?.key === key);
}

/** Planen til "I dag": falder de sidste 10 km sammen med en top, står toppen, som i felterne. */
export function legsAtRealPlace7417(legs: readonly StagePlanLeg[], route: WhenRoute): readonly StagePlanLeg[] {
  const options = knownPlaces(route), final = finalOption(options, route);
  return final?.climb && final.sure ? legs.map((leg) => (leg.from?.at === "final_km" ? { ...leg, from: final.from } : leg)) : legs;
}

/** Stedet, hvor motoren skifter til `task`. Holdarbejde skifter tidligere på en lang nedkørsel mod mål. */
export function spotFor7417(key: string | undefined, task: StagePlanTask | undefined, places: readonly WhenOption[]): { climb: WhenOption["climb"]; km: number; repeated: boolean; inFinale?: true } | null {
  const chosen = places.find((o) => o.key === key);
  if (!chosen) return null;
  const work = chosen.workKm !== undefined && task !== undefined && SEGMENT_WORK_TASKS.has(task) ? chosen.workKm : null;
  const at: Pick<WhenOption, "climb" | "km" | "inFinale"> = work === null ? chosen : places.find((o) => o.km === work) ?? { climb: null, km: work };
  const name = at.climb?.name;
  return { climb: at.climb, km: at.km, repeated: !!name && places.filter((o) => o.climb?.name === name).length > 1, ...(at.inFinale ? { inFinale: true as const } : {}) };
}

/** Stederne, som felterne viser dem nu. Huskes, når en opgave skifter, så stedet ikke hopper tilbage. */
export function keysOf(legs: readonly StagePlanLeg[], route: WhenRoute, wanted: WantedWhen | null): WantedWhen {
  return boundariesOf(legs, route, wanted).map((o) => o.key);
}

/** Samme plan? Databasen gemmer felterne i sin egen rækkefølge, så planerne sammenlignes felt for felt. */
export function samePlan(a: readonly StagePlanLeg[], b: readonly StagePlanLeg[]): boolean {
  const place = ({ from }: StagePlanLeg) => (from?.at === "kom" ? `kom:${from.kom_index}` : from?.at);
  return a.length === b.length && a.every((leg, i) => leg.task === b[i].task && leg.hunt === b[i].hunt && place(leg) === place(b[i]));
}

const sameTask = (a: StagePlanTaskChoice, b: StagePlanTaskChoice): boolean => a.task === b.task && a.hunt === b.hunt;

/** En jagt på point bliver kørt, også når den deler skift med den næste opgave og ikke står i felterne. Den må ikke forsvinde i stilhed. */
const losesHunt = (next: readonly StagePlanLeg[], before: readonly StagePlanLeg[]): boolean =>
  before.some((leg) => legHuntTask(leg) !== null && !next.some((n) => sameTask(n, leg)));

/** Lad felt nummer `boundary` slutte et andet sted. Opgaverne følger felterne. null = der er intet skift i feltet, eller stedet ligger forbi et andet gemt skift. */
export function changeWhen(legs: readonly StagePlanLeg[], boundary: number, key: string, role: StagePlanRole, route: WhenRoute, wanted: WantedWhen | null = null): WhenChange | null {
  const options = knownPlaces(route), now = boundariesOf(legs, route, wanted), to = options.find((o) => o.key === key && o.sure);
  if (!to || !now[boundary] || !switchesAt7417(legs, route, wanted, boundary)) return null;
  // Et tidligere sted end feltets begyndelse: har feltet før samme opgave, er det bare et tidligere skift. Ellers er pladsen taget.
  const earlier = boundary > 0 && to.km <= now[boundary - 1].km;
  if (earlier && switchesAt7417(legs, route, wanted, boundary - 1)) return null;
  const choices = partChoices(legs, route, partsFrom(now, route));
  if (!choices) return null;
  const final = finalOption(options, route);
  let next = now.map((o, i) => (i === boundary ? to : o)), tasks = choices;
  if (earlier) {
    const first = choices[0], last = choices[choices.length - 1];
    if (final && to.km < final.km) { next = [to, final]; tasks = [first, last, last]; }
    else { next = [to]; tasks = [first, last]; }
  } else if (boundary === 0 && next[1] && next[1].km <= to.km) {
    // Det andet skift er kørt forbi, så der er kun plads til den første og den sidste opgave.
    const [first, middle, last] = choices;
    if (middle.task !== first.task && middle.task !== last.task) return { legs: [...legs], wanted: now.map((o) => o.key), error: NO_ROOM };
    // Næste skift har sin egen opgave: den ville flytte med uden varsel. Stedet hører til det næste felt.
    if (next[1].km < to.km && middle.task !== last.task) return null;
    if (final && final.km > to.km) { next = [to, final]; tasks = [first, last, last]; }
    else { next = [to]; tasks = [first, last]; }
  } else if (now.length === 1 && final && to.km < final.km) {
    next = [to, final]; tasks = [choices[0], choices[1], choices[1]];
  }
  const out: StagePlanLeg[] = [];
  tasks.forEach((choice, i) => {
    const prev = out[out.length - 1];
    if (prev && (prev.task === choice.task || TERMINAL_TASKS.has(prev.task))) return;
    if (i === 0) { out.push({ ...choice }); return; }
    // Skifter opgaven stadig samme sted, beholder den sit gemte skift-punkt: en jagt på point tæller strækningen derfra.
    const kept = legs.find((leg) => sameTask(leg, choice) && optionAt(leg.from, options, route)?.key === next[i - 1].key);
    out.push({ ...choice, from: kept?.from ?? next[i - 1].from });
  });
  const dropped = droppedLeg(legs);
  if (dropped) out.push(dropped);
  return { legs: out, wanted: next.map((o) => o.key), error: validateStagePlanLegs(out, role, route) ?? placeError7417(out, legs, route) ?? (losesHunt(out, legs) ? NO_ROOM : null) };
}
