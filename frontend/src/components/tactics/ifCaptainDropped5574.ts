// #5574 · "Hvis kaptajnen er sat: Kør dit eget løb" på taktiksiden og efter etapen. Ren logik.
// Feltet følger rytterens række i etapens ordre, så det overlever planskift, kopi og hurtigvalg.
// Reglen bor i backend/lib/engine/v4/mechanics/helperOwnRace5574.ts; ordet findes begge steder (prøven holder dem ens).
import { outOfTime, type StagePlanRecapItem } from "../race/StagePlanModel.ts";

export const IF_CAPTAIN_DROPPED_FIELD = "if_captain_dropped";
export const OWN_RACE = "own_race";
export const FOLLOW_PLAN = "follow_plan";

type OrderLike = { riders?: Array<{ rider_id: string } & Record<string, unknown>> };

export const canOwnRace5574 = (role: unknown): boolean => role === "helper" || role === "luxury_helper";
export const hasOwnRace5574 = (row: object | null | undefined): boolean => (row as Record<string, unknown> | null | undefined)?.[IF_CAPTAIN_DROPPED_FIELD] === OWN_RACE;

function withChoice<R extends object>(row: R, on: boolean): R {
  const { [IF_CAPTAIN_DROPPED_FIELD]: _choice, own_race_off: _seen, ...rest } = row as Record<string, unknown>;
  return (on ? { ...rest, [IF_CAPTAIN_DROPPED_FIELD]: OWN_RACE } : rest) as R;
}

export function setOwnRace5574<T extends object>(order: T, riderId: string, on: boolean): T {
  const riders = (order as OrderLike).riders ?? [];
  return { ...order, riders: riders.map((r) => (r.rider_id === riderId ? withChoice(r, on) : r)) };
}

/** "Brug på flere etaper": de andre etaper får kildeetapens valg. */
export function copyOwnRace5574<T extends object>(source: object, target: T): T {
  const chosen = new Set(((source as OrderLike).riders ?? []).filter(hasOwnRace5574).map((r) => r.rider_id));
  const riders = (target as OrderLike).riders ?? [];
  if (!riders.some((r) => hasOwnRace5574(r) !== chosen.has(r.rider_id))) return target;
  return { ...target, riders: riders.map((r) => (hasOwnRace5574(r) === chosen.has(r.rider_id) ? r : withChoice(r, chosen.has(r.rider_id)))) };
}

/** Løbet har ikke reglen: ordren, som motoren kører den. Rytteren mærkes, så siden kan sige det. */
export function orderWithoutOwnRace5574<T extends object>(order: T): T {
  const riders = (order as OrderLike | null)?.riders ?? [];
  if (!riders.some(hasOwnRace5574)) return order;
  return { ...order, riders: riders.map((r) => (hasOwnRace5574(r) ? { ...withChoice(r, false), own_race_off: true } : r)) };
}

/** Er kaptajnen alene, hvis han bliver sat? Kun når alle hjælpere, der er med, har ordren. */
export function allHelpersOwnRace5574(team: ReadonlyArray<{ id: string; role: unknown; abandoned?: boolean }>, chosen: ReadonlySet<string>): boolean {
  const active = team.filter((r) => r.abandoned !== true);
  const helpers = active.filter((r) => canOwnRace5574(r.role));
  return active.some((r) => r.role === "captain") && helpers.length > 0 && helpers.every((r) => chosen.has(r.id));
}

/** Har holdet en leder på etapen? Uden kaptajn er det Sprinteren. Uden dem begge gør valget ingen forskel. */
export const hasLeader5574 = (team: ReadonlyArray<{ role: unknown; abandoned?: boolean }>): boolean =>
  team.some((r) => r.abandoned !== true && (r.role === "captain" || r.role === "sprint_captain"));

/** "Brug på flere etaper": lukkede reglen for løbet, mens siden var åben? */
export function ownRaceClosedByFill5574(result: { receipt: unknown; readback: { orderCtx?: { helperIfCaptainDropped5574?: boolean } | null } | null }): boolean {
  const omitted = (result.receipt as { omitted_if_captain_dropped?: unknown } | null)?.omitted_if_captain_dropped;
  return (Array.isArray(omitted) && omitted.length > 0) || result.readback?.orderCtx?.helperIfCaptainDropped5574 === false;
}

const LINE: Readonly<Record<string, string>> = Object.freeze({
  "on/dropped": "dropped", "on/dropped_earlier": "droppedEarlier", "on/captain_out": "captainOut",
  "off/captain_back": "captainBack", "off/helper_dropped": "ownDropped", "off/other_leader": "helpedFrom",
  "none/helper_away": "helperAway", "none/captain_out_late": "captainOutLate",
  "none/captain_not_dropped": "notDropped", "none/helper_dropped": "helperDropped", "none/too_late": "tooLate",
  "none/other_leader": "helped", "none/captain_chasing": "captainChasing", "none/no_captain": "noCaptain",
});

export interface OwnRaceLine5574 { key: string; params: Record<string, string | number> }

/**
 * Linjerne under "Hvad han gjorde" (races-namespace), og hvor hans eget løb begyndte, når det varede til
 * mål. En grund, siden ikke kender, giver ingen linje. `late`: han kom uden for tidsgrænsen på sit eget løb.
 */
export function ownRaceLines5574(events: ReadonlyArray<{ type?: unknown; km?: unknown; params?: Record<string, unknown> | null }> | null | undefined, riderId: string, nameOf: (id: string) => string | null, hasPlan = true): { lines: OwnRaceLine5574[]; ownFromKm: number | null; late: boolean } {
  const lines: OwnRaceLine5574[] = [];
  let ownFromKm: number | null = null;
  for (const e of events ?? []) {
    if (e?.type !== "helper_own_race" || e.params?.rider_id !== riderId) continue;
    const key = LINE[`${String(e.params.phase)}/${String(e.params.reason)}`];
    const km = Number(e.km);
    if (!key || !Number.isFinite(km)) continue;
    ownFromKm = e.params.phase === "on" ? km : null;
    const leader = typeof e.params.leader_id === "string" ? nameOf(e.params.leader_id) : null;
    lines.push({ key: `racePageV6.tacticsAfter.ownRace.${key}`, params: { km: Math.round(km), name: leader ?? "—", plan: hasPlan ? "yes" : "no", lead: e.params.leader_role === "sprint_captain" ? "sprinter" : "captain" } }); // uden en plan siger teksten intet om planen
  }
  const late = ownFromKm !== null && outOfTime((events ?? []) as Parameters<typeof outOfTime>[0], riderId);
  if (late) lines.push({ key: "stagePlan.recap.outcome.outOfTime", params: {} });
  return { lines, ownFromKm, late };
}

/** Kørte han sit eget løb til mål, stod planen stille fra dér: opgaven slutter, og resten dømmes ikke. */
export function recapWithOwnRace5574(items: StagePlanRecapItem[], ownFromKm: number | null): StagePlanRecapItem[] {
  if (ownFromKm === null) return items;
  return items.map((it) => (it.status === "to_finish" ? { ...it, status: "done", endReason: null, endKm: ownFromKm } : it));
}
