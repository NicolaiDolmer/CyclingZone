// backend/lib/engine/v4/mechanics/longAttack7884.ts
// #7884/#8828 (kontakten long_attack_7884 + loebets startstempel, SLUKKET): langt angreb
// fra FODEN af den valgte stigning. Design: docs/superpowers/specs/2026-11-12-7884-langt-angreb-design.md
// afsnit 2 ("Motorens regel"); dommer-scenarierne M1-M8 staar i
// docs/superpowers/specs/2026-11-26-7884-taktik-klager-og-angreb-paa-stigning.md afsnit 6.
//
// Princippet: intet foraeret. Rytteren saetter af fra den gruppe han sidder i, med samme hul som
// gruppen. Han koerer hurtigere end sin egen evne ved at bruge af sin reserve; naar den er tom, er
// tillaegget vaek, og motorens almindelige straf for en toemt reserve goer ham langsommere ("gaaet
// doed", med aegte aarsag). Derfra gaelder motorens almindelige regler for fart, laeg, dal og jagt.
//
// REN: ingen IO, ingen Date, ingen tilfaeldighed. Funktionerne tager ingen rng og aendrer intet input.
// Tilsluttet via stagePlanEngine.ts (afsaet, hentet, hold til toppen) og segmentLoop.ts (tillaegget
// og reservens pris), kun for et loeb stemplet til kontakten ved foerste etape (longAttack7884Flag.js).

import type { CobblesSegment, RaceGroup, RouteV2, Segment, StageInput } from "../types.ts";
import { splitGroup } from "../groups.ts";
import { ATTACK_ENERGY_7884_TUNING, LONG_ATTACK_7884_TUNING, PHYSIOLOGY_WPRIME_DRAIN_TUNING } from "../tuning.ts";

export type LongAttack7884Tuning = { cpBonus: number; reserveSharePerHour: number };

/** Gruppe-id'et for et angreb (deterministisk: rytteren og segmentet). */
export function longAttackGroupId7884(riderId: string, segmentIndex: number): string {
  return `long-attack-7884-${segmentIndex}-${riderId}`;
}

/** Er gruppen begyndt som et angreb fra et valgt sted? */
export const isLongAttackGroup7884 = (groupId: string): boolean => groupId.startsWith("long-attack-7884-");

/** Rytteren, der angreb. Navnet siger kun, at han HAR angrebet: gruppen kan have faaet flere med, og feltet kan have arvet navnet, da det hentede ham. Null = intet angreb. */
export const longAttacker7884 = (groupId: string): string | null => /^long-attack-7884-\d+-(.+)$/.exec(groupId)?.[1] ?? null;

/**
 * M1: afsaettet. Rytteren flyttes ud af sin gruppe til en solo-gruppe med SAMME hul (ingen flytning
 * frem, intet startforspring). Er han alene i gruppen, eller findes han ikke, er der intet at
 * saette af fra: samme array tilbage. Oprindelsen arves (en rytter der saetter af fra udbruddet,
 * koerer stadig i dagens udbrud).
 */
export function launchLongAttack7884(groups: readonly RaceGroup[], riderId: string, segmentIndex: number): RaceGroup[] {
  const own = groups.find((g) => g.rider_ids.includes(riderId));
  if (!own || own.rider_ids.length < 2) return groups as RaceGroup[];
  return splitGroup([...groups], own.id, [riderId], { id: longAttackGroupId7884(riderId, segmentIndex), kind: "solo", gapSecondsDelta: 0 });
}

/**
 * M2/M3: et skridt af angrebet. Tillaegget over egen evne gaelder kun, mens reserven raekker, og
 * hvert sekund med tillaeg koster reserve. Returnerer den gennemsnitlige evne-faktor for skridtet,
 * reserven efter og hvor mange sekunder tillaegget holdt. En tom reserve giver faktor 1 (ingen
 * gevinst); motorens egen straf for en toemt reserve goer resten.
 */
export function longAttackStep7884(
  args: { wprime: number; wprimeMax: number; dtSeconds: number },
  tuning: LongAttack7884Tuning = LONG_ATTACK_7884_TUNING,
): { cpMultiplier: number; wprimeAfter: number; bonusSeconds: number } {
  const { wprime, wprimeMax, dtSeconds } = args;
  if (!(wprimeMax > 0) || !(wprime > 0) || !(dtSeconds > 0) || !(tuning.cpBonus > 0) || !(tuning.reserveSharePerHour > 0)) {
    return { cpMultiplier: 1, wprimeAfter: Math.max(0, wprime || 0), bonusSeconds: 0 };
  }
  const costPerSecond = (wprimeMax * tuning.reserveSharePerHour) / 3600;
  const bonusSeconds = Math.min(dtSeconds, wprime / costPerSecond);
  return {
    cpMultiplier: 1 + tuning.cpBonus * (bonusSeconds / dtSeconds),
    wprimeAfter: bonusSeconds < dtSeconds ? 0 : Math.max(0, wprime - bonusSeconds * costPerSecond), // tom = praecis 0
    bonusSeconds,
  };
}

/** Ejer 28/12: prisen foelger rytterens niveau, feltets fart og de kraefter, der er tilbage. */
export type AttackEnergy7884 = { gain: number; cap: number; drain: number };

/** Etapens tal for angrebet: motorens egne, eller proevens. Null naar kontakten er slukket. */
export function attackEnergyOf(input: Pick<StageInput, "attack_energy_7884">): AttackEnergy7884 | null {
  return input.attack_energy_7884 === true ? ATTACK_ENERGY_7884_TUNING : input.attack_energy_7884 ?? null;
}

/** Feltet, han skal vaek fra: den stoerste gruppe, der ikke er foran ham (ved lige den naermeste), saa en lille gruppe lige bag ham ikke taeller som feltet. */
export function attackField7884(groups: readonly RaceGroup[], own: RaceGroup): RaceGroup | undefined {
  return groups.filter((g) => g.id !== own.id && g.gap_seconds >= own.gap_seconds).sort((a, b) => b.rider_ids.length - a.rider_ids.length || a.gap_seconds - b.gap_seconds)[0];
}

/**
 * Hvor haardt han maa koere for at komme vaek fra feltet paa stykket, og hvad det koster af reserven. Han vil
 * koere `gain` hurtigere end feltet. Kan han det paa sit eget niveau, koster det intet ekstra. Ellers betaler han for
 * alt over sin egen graense, og er reserven brugt, foer stykket er slut, holder det kun saa laenge.
 */
export function attackEffort7884(
  args: { cp: number; reserve: number; fieldSeconds: number; secondsAt: (multiplier: number) => number },
  tuning: AttackEnergy7884,
): { multiplier: number; cost: number } {
  const { cp, reserve, fieldSeconds, secondsAt } = args, wanted = fieldSeconds / (1 + tuning.gain);
  if (!(cp > 0) || !(fieldSeconds > 0) || secondsAt(1) <= wanted) return { multiplier: 1, cost: 0 };
  let lo = 1, hi = 1 + tuning.cap;
  if (secondsAt(hi) < wanted) for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (secondsAt(mid) > wanted) lo = mid; else hi = mid; }
  const cost = (cp * (hi - 1) * secondsAt(hi) * tuning.drain) / PHYSIOLOGY_WPRIME_DRAIN_TUNING.timeConstantSeconds;
  if (!(cost > 0) || !(reserve > 0)) return { multiplier: 1, cost: 0 };
  const held = Math.min(1, reserve / cost);
  return { multiplier: 1 + (hi - 1) * held, cost: cost * held };
}

/**
 * M5/M6: er angriberen hentet? Hans gruppe efter skridtet rummer ryttere, der foer skridtet sad i
 * en gruppe BAG ham. At koere op til en gruppe foran er ikke at blive hentet. Kender motoren ikke
 * hans gruppe foer eller efter (fx udgaaet), er han ikke hentet.
 */
export function longAttackCaught7884(before: readonly RaceGroup[], after: readonly RaceGroup[], riderId: string): boolean {
  const ownBefore = before.find((g) => g.rider_ids.includes(riderId));
  const ownAfter = after.find((g) => g.rider_ids.includes(riderId));
  if (!ownBefore || !ownAfter) return false;
  const gapBefore = new Map<string, number>();
  for (const g of before) for (const id of g.rider_ids) gapBefore.set(id, g.gap_seconds);
  const mine = new Set(ownBefore.rider_ids);
  // #8828: ogsaa ryttere med SAMME hul taeller. Ved afsaettet har gruppen han kom fra samme hul som
  // ham (M1); samles han med den igen, er han ikke kommet vaek, og angrebet er slut.
  return ownAfter.rider_ids.some((id) => !mine.has(id) && (gapBefore.get(id) ?? -Infinity) >= ownBefore.gap_seconds);
}

/**
 * #8828: stederne set fra motorens egen rute (samme noegler og samme fod som API'ets
 * tacticAttackTrigger7884.attackPlaces7884 paa de raa felter). Foden er starten paa stigningens
 * segment (routeSegments.buildSegments laegger segmentet fra toppen minus laengden); en stigning
 * delt i flere stykker (#7383) har foden ved det foerste stykke. Uden et stigningssegment, der ender
 * ved toppen, kendes foden ikke, og stigningen er ikke et sted. `until_km` er hvor angrebet slutter
 * som angreb: toppen, eller maal ved topankomsten og finalen.
 * Ejer 31/12: et stykke brosten eller grus er ogsaa et sted, fra hvor stykket begynder. Motoren kender alle stykker;
 * API'et viser en bakke og et stykke, der ligger oven i hinanden, som ét sted.
 */
export type EnginePlace7884 = {
  key: string;
  kind: "climb" | "sector" | "finale";
  trigger: { at: "climb_start"; kom_index: number } | { at: "sector_start"; sector_index: number } | { at: "finale" };
  foot_km: number;
  until_km: number;
};

const CREST_EPS_KM = 1e-6;
/** Et stykke og en bakke med samme navn saa taet paa hinanden er det samme sted paa ruten. */
export const SAME_PLACE_7884_KM = 0.5;

/**
 * Rutens stykker brosten og grus i koereraekkefoelge. Et stykke delt i flere (#7383) er stadig ét. Nummeret er noeglen
 * til stedet, saa API'et og motoren regner det ud med den samme funktion paa de samme segmenter.
 */
export function sectorRuns7884(segments: readonly Segment[]): { from_km: number; to_km: number; name: string; stars: number }[] {
  const runs: { from_km: number; to_km: number; name: string; stars: number }[] = [];
  let last: CobblesSegment | null = null;
  for (const s of segments) {
    if (s.kind !== "cobbles") { last = null; continue; }
    if (last && last.sector_name === s.sector_name && last.stars === s.stars) runs[runs.length - 1].to_km = s.to_km;
    else runs.push({ from_km: s.from_km, to_km: s.to_km, name: s.sector_name, stars: s.stars });
    last = s;
  }
  return runs;
}

export function enginePlaces7884(route: RouteV2, finalKm: number): EnginePlace7884[] {
  const distanceKm = route.distance_km;
  if (!(distanceKm > 0)) return [];
  const segments = route.segments;
  const places: EnginePlace7884[] = [];
  for (const w of route.waypoints) {
    if (w.kind !== "kom" || w.category === undefined || !(w.km > 0 && w.km <= distanceKm + CREST_EPS_KM)) continue;
    let i = segments.findIndex((s) => s.kind === "climb" && Math.abs(s.to_km - w.km) <= CREST_EPS_KM);
    if (i < 0) continue;
    while (i > 0) {
      const prev = segments[i - 1];
      const cur = segments[i];
      if (prev.kind !== "climb" || cur.kind !== "climb" || prev.category !== cur.category || Math.abs(prev.to_km - cur.from_km) > CREST_EPS_KM) break;
      i -= 1;
    }
    const summit = w.summit_finish === true || Math.abs(w.km - distanceKm) <= CREST_EPS_KM;
    places.push({
      key: `climb:${w.index}`,
      kind: "climb",
      trigger: { at: "climb_start", kom_index: w.index },
      foot_km: Math.max(0, segments[i].from_km),
      until_km: summit ? distanceKm : w.km,
    });
  }
  sectorRuns7884(segments).forEach((run, index) => {
    // Fortsaetter vejen op ad resten af en bakke, eller kommer bakken med stykkets navn lige efter, holder angrebet til toppen.
    const same = places.find((p) => p.kind === "climb" && p.foot_km >= run.to_km - CREST_EPS_KM && p.foot_km <= run.to_km + SAME_PLACE_7884_KM && route.waypoints.some((w) => `climb:${w.index}` === p.key && w.kind === "kom" && w.name === run.name));
    let until = same?.until_km ?? run.to_km;
    for (const s of segments) if (s.kind === "climb" && Math.abs(s.from_km - until) <= CREST_EPS_KM) until = s.to_km;
    places.push({ key: `sector:${index}`, kind: "sector", trigger: { at: "sector_start", sector_index: index }, foot_km: run.from_km, until_km: until });
  });
  places.push({ key: "finale", kind: "finale", trigger: { at: "finale" }, foot_km: Math.max(0, distanceKm - finalKm), until_km: distanceKm });
  const order = (p: EnginePlace7884) => (p.trigger.at === "finale" ? Number.MAX_SAFE_INTEGER : p.trigger.at === "sector_start" ? 1e6 + p.trigger.sector_index : p.trigger.kom_index);
  return places.sort((a, b) => a.foot_km - b.foot_km || order(a) - order(b));
}

/** M5 (ejerens valg 4 A): hvad en hentet rytter koerer resten af leddet. */
export const LONG_ATTACK_7884_AFTER_CAUGHT_TASK = "follow_moves" as const;

/**
 * M8: én ejer af gevinsten pr. rytter og segment. En rytter paa aktivt langt angreb er ikke
 * kandidat til "Alt ud"-gevinsten (climbSelection) paa samme segment.
 */
export function allOutGainEligible7884(riderId: string, activeLongAttackers: ReadonlySet<string> | undefined): boolean {
  return !(activeLongAttackers?.has(riderId) ?? false);
}
