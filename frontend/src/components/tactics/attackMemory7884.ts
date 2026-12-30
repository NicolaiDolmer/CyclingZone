// #7884 · Fjernes et angreb igen, står rytteren, som han gjorde, før det blev valgt: uden egen plan, hvis han
// ingen havde, og med "Bliv i feltet", hvis det var valgt. Ren logik; værten (RaceTacticsTab) ejer hukommelsen.
// Den gælder kun, så længe planen er netop den, valget gav.
import { IF_CAPTAIN_DROPPED_FIELD } from "./ifCaptainDropped5574.ts";
import type { StagePlanLeg } from "../race/StagePlanModel.ts";

type Row = { rider_id: string; plan?: unknown; [key: string]: unknown };

export interface AttackMemory7884 {
  /** Rækken før det første angreb. Null = han havde allerede et angreb, så der er ingen række at gå tilbage til. */
  row: Row | null;
  /** Planen, valget gav. */
  result: string;
  /** Opgaven på de sidste 10 km. Et angreb dér tager dens plads i planen. */
  last: StagePlanLeg | null;
  /** Opgaven på første del, også trøjejagten. Et angreb fra start tager dens plads i planen. */
  first: Pick<StagePlanLeg, "task" | "hunt"> | null;
}

const key = (plan: unknown) => JSON.stringify(plan ?? null);
const firstOf = (base: readonly StagePlanLeg[]): AttackMemory7884["first"] => (base[0] ? { task: base[0].task, ...(base[0].hunt ? { hunt: base[0].hunt } : {}) } : null);
const hasAttack = (row: Row) => Array.isArray(row.plan) && row.plan.some((leg) => (leg as { task?: unknown } | null)?.task === "attack");

export function attackMemoryHolds(memory: AttackMemory7884 | null | undefined, row: object | null | undefined): memory is AttackMemory7884 {
  return !!memory && !!row && key((row as Row).plan) === memory.result;
}

/** Hver plan har sin egen hukommelse, så et fortrudt valg finder den igen. Den nyeste først. */
export const attackMemoryFor = (list: readonly AttackMemory7884[] | null | undefined, row: object | null | undefined): AttackMemory7884 | null =>
  list?.find((memory) => attackMemoryHolds(memory, row)) ?? null;
export const keepAttackMemory = (list: readonly AttackMemory7884[] | null | undefined, memory: AttackMemory7884): AttackMemory7884[] =>
  [memory, ...(list ?? []).filter((m) => m.result !== memory.result)].slice(0, 20);

/** Hukommelsen pr. rytter pr. etape: nøglen er "etape:rytter". */
type ByRider7884 = Record<string, AttackMemory7884[]>;
const ofStages = (all: ByRider7884, keep: (stage: number) => boolean): ByRider7884 => Object.fromEntries(Object.entries(all).filter(([id]) => keep(Number(id.split(":")[0]))));

/** Etaperne er gemt: det, der huskes nu, er det, Kassér går tilbage til. De andre etapers gemte er, som det var. */
export const savedAttacks7884 = (saved: ByRider7884, now: ByRider7884, stages: readonly number[]): ByRider7884 => ({ ...ofStages(saved, (sn) => !stages.includes(sn)), ...ofStages(now, (sn) => stages.includes(sn)) });

/** Kassér: de kasserede etaper husker det gemte igen. Det gemte er uændret, også for de andre etaper. */
export function discardAttacks7884(now: ByRider7884, saved: ByRider7884, stages: readonly number[]): { now: ByRider7884; saved: ByRider7884 } {
  return { now: savedAttacks7884(now, saved, stages), saved };
}

/** Det, der skal huskes, når planen får et angreb. `base` er planen uden angrebet. */
export function rememberAttack7884({ memory, row, plan, base }: { memory: AttackMemory7884 | null | undefined; row: object; plan: unknown; base: readonly StagePlanLeg[] }): AttackMemory7884 {
  const before = row as Row;
  return {
    row: attackMemoryHolds(memory, before) ? memory.row : hasAttack(before) ? null : before,
    result: key(plan),
    last: base.find((leg) => leg.from?.at === "final_km") ?? null,
    first: firstOf(base),
  };
}

/** Er resten af planen ændret under et angreb på de sidste 10 km, er kun den dækkede opgave værd at huske. */
export function afterEdit7884(plan: unknown, base: readonly StagePlanLeg[]): AttackMemory7884 {
  return { row: null, result: key(plan), last: base.find((leg) => leg.from?.at === "final_km") ?? null, first: firstOf(base) };
}

/** Er resten af planen ændret under et angreb fra start, følger opgaven, det dækker, med. Kendes planen allerede, gælder dens egen hukommelse. */
export function keepStartMemory7884(list: AttackMemory7884[], memory: AttackMemory7884 | null | undefined, plan: readonly StagePlanLeg[]): AttackMemory7884[] {
  if (!memory?.first || plan[0]?.task !== "attack" || key(attackMemoryFor(list, { plan })?.first) === key(memory.first)) return list;
  return keepAttackMemory(list, { row: null, result: key(plan), last: null, first: memory.first });
}

/** Rækken fra før angrebet, eller null. Låsen og "eget løb" (#5574) er, som de er nu. */
export function restoreBeforeAttack7884(memory: AttackMemory7884 | null | undefined, row: object): Row | null {
  if (!attackMemoryHolds(memory, row) || !memory.row) return null;
  const next = { ...memory.row };
  for (const field of ["locked", IF_CAPTAIN_DROPPED_FIELD, "own_race_off"]) {
    if (field in row) next[field] = (row as Row)[field]; else delete next[field];
  }
  return next;
}

/** Planen under et angreb på de sidste 10 km: med opgaven, angrebet dækker. Har den allerede en, er den uændret. */
export function planUnderAttack7884(legs: readonly StagePlanLeg[], memory: AttackMemory7884 | null | undefined): StagePlanLeg[] {
  const plan = legs as StagePlanLeg[], last = memory?.last;
  if (!last || plan.some((leg) => leg.from?.at === "final_km")) return plan;
  const at = plan.findIndex((leg) => leg.from?.at === "dropped"), end = at < 0 ? plan.length : at;
  return plan[end - 1]?.task === last.task ? plan : [...plan.slice(0, end), last, ...plan.slice(end)];
}
