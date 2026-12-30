// #7417 (ejer 23/12, "Ja, "Vælg hvornår""): spilleren vælger, ved hvilken stigning en rytter skifter opgave.
// Ren logik, bag kontakten `choose_when_7417`. Felterne er de samme tre som i dag; det nye er, at et felt kan
// slutte ved en hvilken som helst stigning. Planen gemmes som før (etapeplanens led), så motoren og serverens
// kontrol er uændrede. Rører man ikke knappen, er planen præcis den samme.
import {
  TERMINAL_TASKS, triggerKm, validateStagePlanLegs,
  type StagePlanLeg, type StagePlanRole, type StagePlanRoute, type StagePlanTrigger,
} from "../race/StagePlanModel.ts";
import { droppedLeg, partChoices, routeParts, type RoutePart, type RoutePartLabel } from "./tacticsV6cModel.ts";

export interface WhenOption {
  key: string;
  from: StagePlanTrigger;
  km: number;
  /** Stigningens navn og kategori; null for de sidste 10 km. */
  climb: { name: string | null; category: string } | null;
}

/** Skift, spilleren har valgt, men som planen ikke viser endnu, fordi opgaven er ens på begge sider. */
export type WantedWhen = readonly string[];
export interface WhenChange { legs: StagePlanLeg[]; wanted: WantedWhen; error: string | null }
/** Stedet ville slette opgaven imellem to skift. Det kan ikke vælges, og listen siger hvorfor. */
export const NO_ROOM = "when_7417_no_room";

const keyOf = (from: StagePlanTrigger): string => (from.at === "kom" ? `kom:${from.kom_index}` : from.at);

/**
 * Alle steder, en opgave kan skifte: toppen af hver stigning og de sidste 10 km, i rutens rækkefølge. En top
 * præcis 10 km før mål er det samme sted som de sidste 10 km og står dér, som i dagens felter.
 */
export function whenOptions(route: StagePlanRoute): WhenOption[] {
  const climbs = route.climbs.map((c): WhenOption => ({ key: `kom:${c.index}`, from: { at: "kom", kom_index: c.index }, km: c.km, climb: { name: c.name, category: c.category } }));
  const final: WhenOption = { key: "final_km", from: { at: "final_km" }, km: triggerKm({ at: "final_km" }, route) ?? 0, climb: null };
  return [...climbs, final].sort((a, b) => a.km - b.km || (a.climb ? 1 : -1)).filter((o, i, all) => o.km > 0 && o.km !== all[i - 1]?.km);
}

/** Stedet for et gemt skift. En top, der deler kilometer med et andet sted, er det sted. */
function optionAt(from: StagePlanTrigger | undefined, options: readonly WhenOption[], route: StagePlanRoute): WhenOption | null {
  if (!from || from.at === "dropped") return null;
  const km = triggerKm(from, route);
  return options.find((o) => o.key === keyOf(from)) ?? options.find((o) => o.km === km) ?? null;
}

/** Rytterens to skift (ét på en rute uden stigninger): planens egne, fyldt op med dagens faste steder. */
function boundariesOf(legs: readonly StagePlanLeg[], route: StagePlanRoute, wanted: WantedWhen | null): WhenOption[] {
  const options = whenOptions(route), byKey = new Map(options.map((o) => [o.key, o]));
  const own = legs.flatMap((leg) => optionAt(leg.from, options, route) ?? []);
  const picked = (wanted ?? []).flatMap((key) => byKey.get(key) ?? []);
  if (picked.length && picked.every((o, i) => i === 0 || o.km > picked[i - 1].km) && own.every((o) => picked.includes(o))) return picked;
  const final = byKey.get("final_km");
  const first = options.find((o) => o.climb && final && o.km < final.km);
  const fixed = [first, final].flatMap((o) => o ?? []);
  if (own.length !== 1) return own.length ? own : fixed;
  if (fixed.includes(own[0])) return fixed;
  return [...(final && own[0].km < final.km ? [own[0], final] : [...(fixed.slice(0, 1)), own[0]])];
}

/** Køres samme stigning flere gange, siger kilometeren hvilken. */
function endLabel(end: WhenOption, route: StagePlanRoute): RoutePartLabel {
  if (!end.climb) return { key: "toLastTen" };
  const name = end.climb.name, again = route.climbs.filter((c) => c.name === name).length > 1;
  return name ? { key: "toClimb", name: again ? `${name}, km ${Math.round(end.km)}` : name } : { key: "toClimbUnnamed", category: end.climb.category, km: Math.round(end.km) };
}

function partsFrom(ends: readonly WhenOption[], route: StagePlanRoute): RoutePart[] {
  // Ingen steder at vælge (ingen ruteprofil, eller højst 10 km): dagens felter.
  if (!ends.length) return routeParts(route);
  const last = ends[ends.length - 1];
  return [
    ...ends.map((end, i): RoutePart => ({ km: ends[i - 1]?.km ?? 0, from: ends[i - 1]?.from ?? null, label: endLabel(end, route) })),
    { km: last.km, from: last.from, label: { key: last.climb ? "toFinish" : "lastTen" } },
  ];
}

/** Rytterens rutedele med hans egne skift. */
export function partsOfRider(legs: readonly StagePlanLeg[], route: StagePlanRoute, wanted: WantedWhen | null): RoutePart[] {
  return partsFrom(boundariesOf(legs, route, wanted), route);
}

/** Det sted, hvor felt nummer `boundary` slutter i dag; null for det sidste felt. */
export function whenKeyOf(legs: readonly StagePlanLeg[], route: StagePlanRoute, wanted: WantedWhen | null, boundary: number): string | null {
  return boundariesOf(legs, route, wanted)[boundary]?.key ?? null;
}

/** Stederne, som felterne viser dem nu. Huskes, når en opgave skifter, så stedet ikke hopper tilbage. */
export function keysOf(legs: readonly StagePlanLeg[], route: StagePlanRoute, wanted: WantedWhen | null): WantedWhen {
  return boundariesOf(legs, route, wanted).map((o) => o.key);
}

/** Samme plan? Databasen gemmer felterne i sin egen rækkefølge, så planerne sammenlignes felt for felt. */
export function samePlan(a: readonly StagePlanLeg[], b: readonly StagePlanLeg[]): boolean {
  const place = ({ from }: StagePlanLeg) => (from?.at === "kom" ? `kom:${from.kom_index}` : from?.at);
  return a.length === b.length && a.every((leg, i) => leg.task === b[i].task && leg.hunt === b[i].hunt && place(leg) === place(b[i]));
}

/** Lad felt nummer `boundary` slutte et andet sted. Opgaverne følger felterne. null = stedet ligger før feltets begyndelse eller efter det næste gemte skift. */
export function changeWhen(legs: readonly StagePlanLeg[], boundary: number, key: string, role: StagePlanRole, route: StagePlanRoute, wanted: WantedWhen | null = null): WhenChange | null {
  const options = whenOptions(route), now = boundariesOf(legs, route, wanted), to = options.find((o) => o.key === key);
  if (!to || !now[boundary] || (boundary > 0 && to.km <= now[boundary - 1].km)) return null;
  const choices = partChoices(legs, route, partsFrom(now, route));
  if (!choices) return null;
  const final = options.find((o) => o.key === "final_km");
  let next = now.map((o, i) => (i === boundary ? to : o)), tasks = choices;
  if (boundary === 0 && next[1] && next[1].km <= to.km) {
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
    out.push(i === 0 ? { ...choice } : { ...choice, from: next[i - 1].from });
  });
  const dropped = droppedLeg(legs);
  if (dropped) out.push(dropped);
  return { legs: out, wanted: next.map((o) => o.key), error: validateStagePlanLegs(out, role, route) };
}
