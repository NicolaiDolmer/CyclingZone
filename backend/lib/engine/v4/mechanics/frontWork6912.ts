// backend/lib/engine/v4/mechanics/frontWork6912.ts
// #6912 (KUN s5_profiles_v3 + kontakten breakaway_hold_6912, SLUKKET): hvem der koerer forrest i feltet paa
// en bjergetape, hvad alle faar at vide om det, og hvad det koster dagen efter.
//
// To regler saetter hjaelpere forrest: holdet der holder afstanden (breakawayHold6912.ts), og holdet der jager
// (ownChase6912.ts). Deres arbejde samles her, saa en rytter kun betaler én gang for en kilometer.
//
// Haendelserne siger kun det, alle kan se paa vejen: hvilket hold der koerer forrest, med hvem, hvorfra og
// hvortil, og hvor langt der er til udbruddet. De siger aldrig, om holdet havde en ordre, eller hvorfor et hold
// ikke koerte: alle managere kan laese dem, og de andres ordrer er skjulte (ejer 21/12).
//
// Paa de andre etaper, og naar et hold jager et angreb, skriver motoren ingen haendelse. Dér staar kilometrene i
// et regnskab uden for loggen (bookJagKm6912), saa ingen kan laese en ordre ud af det.
//
// REN: ingen IO, ingen rng, muterer intet input. Al uafgjorthed ender i compareIds.

import type { TimelineEvent } from "../types.ts";
import { compareIds } from "../../../compareIds.ts";

/** Reglens knap. Belaeg og maalinger er private (balance-internals). */
export const FRONT_WORK_6912_TUNING = Object.freeze({
  /** Ekstra belastning dagen efter for en hel etape forrest i feltet (samme skala som frontWork for udbrydere). */
  loadPerStage: 0.35,
});

/** Hjaelpernes arbejde forrest i én gruppe i ét stykke (rider_id -> andel af `km`). */
export type FrontWork6912 = { groupId: string; byRider: Map<string, number>; km: number };

/** Kilometer forrest pr. rytter. */
export type FrontKm6912 = Readonly<Record<string, number>>;

/** Et holds jagt lige nu: de forreste, den gaelder, hvor den begyndte, det seneste stykke, og hvor langt rytterne har koert forrest. */
export type FrontChase6912 = { group_id: string; from_km: number; gap_before: number; last_km: number; last_gap: number; front_km: FrontKm6912 };

export type FrontState6912 = {
  /** Holdet der holder afstanden (breakawayHold6912.ts). */
  span: { team_id: string | null; front_km?: FrontKm6912 } | null;
  /** Hold der koerer forrest og jager (team_id -> jagten). */
  front_chases?: Readonly<Record<string, FrontChase6912>>;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

const addKm = (prior: FrontKm6912 | undefined, riderId: string, km: number): FrontKm6912 => ({ ...prior, [riderId]: (prior?.[riderId] ?? 0) + km });

/** Feltet til en slut-haendelse. Udeladt, naar ingen koerte. */
export function frontKmParam6912(km: FrontKm6912 | undefined): { front_km?: Record<string, number> } {
  const riders = Object.entries(km ?? {});
  return riders.length > 0 ? { front_km: Object.fromEntries(riders.map(([id, n]) => [id, round2(n)])) } : {};
}

/**
 * Begge reglers arbejde i ét stykke. Koerer de i samme gruppe, deler holdene foeringerne, og en rytter, der goer
 * begge dele, betaler kun for det haardeste.
 */
export function mergeFrontWork6912(own: FrontWork6912 | null, held: FrontWork6912 | null): FrontWork6912[] {
  if (!own || !held || own.groupId !== held.groupId) return [own, held].filter((w): w is FrontWork6912 => w !== null);
  const km = Math.max(own.km, held.km);
  const byRider = new Map<string, number>();
  for (const w of [own, held]) for (const [id, share] of w.byRider) byRider.set(id, Math.max(byRider.get(id) ?? 0, (share * w.km) / km));
  return [{ groupId: own.groupId, km, byRider }];
}

function endEvent(teamId: string, chase: FrontChase6912): TimelineEvent {
  return {
    km: round2(chase.last_km), type: "front_chase_6912",
    params: {
      phase: "end", group_id: chase.group_id, team_id: teamId, from_km: round2(chase.from_km), gap_before_seconds: round2(chase.gap_before),
      to_km: round2(chase.last_km), gap_after_seconds: round2(chase.last_gap), ...frontKmParam6912(chase.front_km),
    },
  };
}

/** Udbruddet er hentet, eller etapen er slut: ingen jager mere. */
export function closeFrontChases6912<S extends FrontState6912>(state: S): { state: S; events: TimelineEvent[] } {
  const chases = Object.entries(state.front_chases ?? {}).sort((a, b) => compareIds(a[0], b[0]));
  return chases.length > 0 ? { state: { ...state, front_chases: {} }, events: chases.map(([teamId, chase]) => endEvent(teamId, chase)) } : { state, events: [] };
}

/**
 * Bogfoer ét stykke. Et hold melder, naar det gaar frem for at jage, og naar det slipper. `front` er null, naar
 * ingen koerte forrest i stykket. Jager holdet, der holder afstanden, ogsaa, staar kilometrene kun ved jagten.
 */
export function noteFrontWork6912<S extends FrontState6912>(input: {
  state: S;
  front: {
    breakawayId: string;
    /** Hold der jager (ownChase6912.ts). Holdet der holder afstanden, har sin egen haendelse. */
    chasingTeamIds: readonly string[];
    work: readonly FrontWork6912[];
    /** Hvor jagten begyndte i stykket. */
    fromKm: number;
    /** Forspringet til disse ryttere dér. */
    gapBeforeOf: (riderIds: readonly string[]) => number;
    gapAfter: number;
  } | null;
  toKm: number;
  teamOf: (riderId: string) => string | null;
}): { state: S; events: TimelineEvent[] } {
  const { state, front, toKm } = input;
  const events: TimelineEvent[] = [];
  const chases: Record<string, FrontChase6912> = {};
  for (const [teamId, chase] of Object.entries(state.front_chases ?? {}).sort((a, b) => compareIds(a[0], b[0]))) {
    // Koerer nogle af udbryderne fra resten, er det stadig den samme jagt: holdet har ikke sluppet foeringen.
    if (front?.chasingTeamIds.includes(teamId)) chases[teamId] = chase;
    else events.push(endEvent(teamId, chase));
  }
  if (!front) return events.length > 0 ? { state: { ...state, front_chases: {} }, events } : { state, events };

  let span = state.span;
  for (const teamId of [...front.chasingTeamIds].sort(compareIds)) {
    if (!chases[teamId]) {
      const riderIds = [...new Set(front.work.flatMap((w) => [...w.byRider.keys()]))].filter((id) => input.teamOf(id) === teamId).sort(compareIds);
      const gapBefore = front.gapBeforeOf(riderIds);
      chases[teamId] = { group_id: front.breakawayId, from_km: front.fromKm, gap_before: gapBefore, last_km: toKm, last_gap: front.gapAfter, front_km: {} };
      events.push({
        km: round2(front.fromKm), type: "front_chase_6912",
        params: { phase: "start", group_id: front.breakawayId, team_id: teamId, rider_ids: riderIds, from_km: round2(front.fromKm), gap_before_seconds: round2(gapBefore) },
      });
    }
    chases[teamId] = { ...chases[teamId], group_id: front.breakawayId, last_km: toKm, last_gap: front.gapAfter };
  }
  for (const w of front.work) for (const id of w.byRider.keys()) {
    const teamId = input.teamOf(id);
    if (teamId && chases[teamId]) chases[teamId] = { ...chases[teamId], front_km: addKm(chases[teamId].front_km, id, w.km) };
    else if (span && span.team_id === teamId) span = { ...span, front_km: addKm(span.front_km, id, w.km) };
  }
  return { state: { ...state, span, front_chases: chases }, events };
}

/** De km af et stykke, rytterne ikke allerede koerte forrest: hver km koster én gang. Haendelserne runder, saa en rest paa faa meter er ingen rest. */
export function kmLeft6912(input: { riderIds: readonly string[]; km: number; before: FrontKmState6912; after: FrontKmState6912; events: Parameters<typeof pulledKm6912>[0] }): Map<string, number> {
  const before = frontKmSoFar6912(input.before), after = frontKmSoFar6912(input.after, input.events);
  return new Map(input.riderIds.map((id) => {
    const left = input.km - ((after.get(id) ?? 0) - (before.get(id) ?? 0));
    return [id, left > 0.02 ? left : 0];
  }));
}

/** Kilometer forrest pr. rytter paa hele etapen, laest fra haendelserne (raceFatigue.js). Tomt uden reglerne. */
export function pulledKm6912(events: ReadonlyArray<{ type: string; params?: Record<string, unknown> }> | null | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of events ?? []) {
    if (e?.type !== "front_chase_6912" && e?.type !== "breakaway_hold_6912") continue;
    for (const [id, km] of Object.entries((e.params?.front_km ?? {}) as Record<string, number>)) out.set(id, (out.get(id) ?? 0) + km);
  }
  return out;
}

/**
 * Et stykke arbejde for de hjaelpere, der jager, hvor haendelserne ikke skriver det (alt andet end bjerg, den almindelige
 * jagt paa bjerg og jagten paa et angreb). Det koster det samme, om holdet havde en ordre eller ej (ejer 31/12). `parts` er km pr. rytter fra hver del af stykket: foerst holder de udbruddet kort, saa jager de. De
 * laegges sammen, men aldrig til flere km, end stykket er langt. Uaendret, naar ingen koerte.
 * Kun motorens eget regnskab (StageOutput.jag_front_km_6912): loggen siger aldrig, hvem der havde en ordre.
 */
export function bookJagKm6912(input: { km: FrontKm6912 | undefined; parts: ReadonlyArray<ReadonlyMap<string, number>>; maxKm: number; pays: (riderId: string) => boolean }): FrontKm6912 | undefined {
  const piece = new Map<string, number>();
  for (const part of input.parts) for (const [id, km] of part) if (km > 0 && input.pays(id)) piece.set(id, Math.min(input.maxKm, (piece.get(id) ?? 0) + km));
  let out = input.km;
  for (const id of [...piece.keys()].sort(compareIds)) if (piece.get(id)! > 0) out = addKm(out, id, piece.get(id)!);
  return out;
}

type FrontKmState6912 = { breakaway_hold_6912?: FrontState6912; jag_front_km_6912?: FrontKm6912 };

/** Kilometer forrest indtil nu, i regnskabet og i haendelserne, ogsaa dem der endnu er aabne. */
function frontKmSoFar6912(state: FrontKmState6912, events: Parameters<typeof pulledKm6912>[0] = []): Map<string, number> {
  const out = pulledKm6912(events), hold = state.breakaway_hold_6912;
  for (const km of [state.jag_front_km_6912, hold?.span?.front_km, ...Object.values(hold?.front_chases ?? {}).map((c) => c.front_km)]) {
    for (const [id, n] of Object.entries(km ?? {})) out.set(id, (out.get(id) ?? 0) + n);
  }
  return out;
}
