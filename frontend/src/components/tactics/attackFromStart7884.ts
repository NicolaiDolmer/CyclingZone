// #7884 · "Fra start" i feltet "Angreb" (ejer 30/12): det angreb, rollerne i dag vælger som opgave på første
// del af ruten. Ingen ny ordre: planen er den samme, så løbet kører den som før. Han går ikke efter udbruddet.
import { TASK_ROLES, TERMINAL_TASKS, validateStagePlanLegs, type StagePlanLeg, type StagePlanRole, type StagePlanRoute } from "../race/StagePlanModel.ts";
import { applyQuickEffort, QUICK_TASK, type QuickEffort } from "./quickEffort8356.ts";
import { partChoices, partTaskChoices, type RoutePart } from "./tacticsV6cModel.ts";

/** Valget i feltet "Angreb". */
export const ATTACK_START = "start";

/** Kun de roller, der må angribe uden et sted. */
export const mayAttackFromStart7884 = (role: StagePlanRole): boolean => TASK_ROLES.attack.includes(role);

export const startsWithAttack7884 = (legs: ReadonlyArray<{ task: string; from?: unknown }> | null | undefined): boolean => legs?.[0]?.task === "attack";

/** Planen med angrebet fra start. `legs` er planen uden et angreb. Null = rollen må ikke, eller planen kan ikke bære det. */
export function planFromStart7884(legs: readonly StagePlanLeg[], role: StagePlanRole, route: StagePlanRoute, parts: readonly RoutePart[]): StagePlanLeg[] | null {
  if (!mayAttackFromStart7884(role) || !legs.length) return null;
  const tasks = partChoices(legs, route, parts)?.map((choice) => choice.task);
  const today = tasks && partTaskChoices(tasks, 0, parts, role, route, legs).find((option) => option.choice.task === "attack");
  if (today && !today.error) return today.legs;
  // Skal han i udbrud hele dagen, har første del intet slutpunkt: så angriber han hele dagen i stedet.
  const all: StagePlanLeg[] = [{ task: "attack" }, ...legs.slice(1)];
  return validateStagePlanLegs(all, role, route) === null ? all : null;
}

const isOpen = (leg: StagePlanLeg) => !TERMINAL_TASKS.has(leg.task);

/** Har planen noget efter angrebet fra start, som Let, Normal og Hård kan ændre? */
export const hasRestAfterStart7884 = (legs: readonly StagePlanLeg[] | null | undefined): boolean => startsWithAttack7884(legs) && !!legs?.slice(1).some(isOpen);

/**
 * Let, Normal og Hård, når han angriber fra start: angrebet bliver, og valget gælder resten af dagen (ejer 29/12).
 * Angriber han hele dagen, eller kan de to ikke være der sammen (udbrud er også fra start), er det som uden angrebet.
 */
export function quickEffortAfterStart7884(legs: readonly StagePlanLeg[] | null | undefined, role: StagePlanRole, effort: QuickEffort, route: StagePlanRoute): { legs: StagePlanLeg[] | null; error: string | null } {
  if (!legs || !hasRestAfterStart7884(legs)) return applyQuickEffort(legs, role, effort, route);
  const task = QUICK_TASK[role][effort], out: StagePlanLeg[] = [legs[0]];
  for (const leg of legs.slice(1)) {
    const next: StagePlanLeg = isOpen(leg) ? { task, from: leg.from } : leg;
    if (isOpen(leg) && out[out.length - 1].task === task) continue;
    out.push(next);
  }
  return validateStagePlanLegs(out, role, route) === null ? { legs: out, error: null } : applyQuickEffort(legs, role, effort, route);
}
