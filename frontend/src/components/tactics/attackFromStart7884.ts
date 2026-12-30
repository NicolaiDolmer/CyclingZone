// #7884 · "Fra start" i feltet "Angreb" (ejer 30/12): det angreb, rollerne i dag vælger som opgave på første
// del af ruten. Ingen ny ordre: planen er den samme, så løbet kører den som før. Han går ikke efter udbruddet.
import { TASK_ROLES, TERMINAL_TASKS, validateStagePlanLegs, type StagePlanLeg, type StagePlanRole, type StagePlanRoute } from "../race/StagePlanModel.ts";
import { isPlaceTrigger7884, placeKeyOf7884, planWithoutOldAttack7884 } from "./longAttack7884Model.ts";
import { applyQuickEffort, QUICK_TASK, type QuickEffort } from "./quickEffort8356.ts";
import { partChoices, partTaskChoices, type RoutePart } from "./tacticsV6cModel.ts";

/** Valget i feltet "Angreb". */
export const ATTACK_START = "start";

/** Kun de roller, der må angribe uden et sted. */
export const mayAttackFromStart7884 = (role: StagePlanRole): boolean => TASK_ROLES.attack.includes(role);

export const startsWithAttack7884 = (legs: ReadonlyArray<{ task: string; from?: unknown }> | null | undefined): boolean => legs?.[0]?.task === "attack";

/** En gammel plan kan have to angreb: fra start og ét til. Stedet for det sene, så feltet viser begge. Siden laver aldrig selv to. */
export function laterAttack7884(legs: ReadonlyArray<{ task: string; from?: unknown }> | null | undefined): string | null {
  const from = startsWithAttack7884(legs) ? legs?.slice(1).find((leg) => leg.task === "attack")?.from : null;
  if (isPlaceTrigger7884(from)) return placeKeyOf7884(from);
  return (from as { at?: unknown } | null | undefined)?.at === "final_km" ? "finale" : null;
}

/** Kun ét angreb: er det fra start, er intet senere stykke også et angreb. Det får opgaven før. */
export const onlyStartAttack7884 = (legs: readonly StagePlanLeg[]): StagePlanLeg[] => planWithoutOldAttack7884(legs, "attack");

const isOpen = (leg: StagePlanLeg) => !TERMINAL_TASKS.has(leg.task);

/** Valget "Angrib" på første del, som siden giver det i dag, også når det ikke kan lade sig gøre. */
function todaysChoice(legs: readonly StagePlanLeg[], role: StagePlanRole, route: StagePlanRoute, parts: readonly RoutePart[]) {
  const tasks = partChoices(legs, route, parts)?.map((choice) => choice.task);
  return (tasks && partTaskChoices(tasks, 0, parts, role, route, legs, { explain: true }).find((option) => option.choice.task === "attack")) || null;
}

/** Planen med angrebet fra start. `legs` er planen uden et angreb. Null = rollen må ikke, eller planen kan ikke bære det. */
export function planFromStart7884(legs: readonly StagePlanLeg[], role: StagePlanRole, route: StagePlanRoute, parts: readonly RoutePart[]): StagePlanLeg[] | null {
  if (!mayAttackFromStart7884(role) || !legs.length) return null;
  const today = todaysChoice(legs, role, route, parts);
  if (today && !today.error) return today.legs;
  // Kun udbrud hele dagen: første del har intet slutpunkt, så han angriber hele dagen i stedet. Ellers ville en anden opgave forsvinde.
  if (legs[0].task !== "breakaway" || legs.slice(1).some(isOpen)) return null;
  const all: StagePlanLeg[] = [{ task: "attack" }, ...legs.slice(1)];
  return validateStagePlanLegs(all, role, route) === null ? all : null;
}

/** Hvorfor planen ikke kan bære angrebet: den samme grund, som siden giver i dag. */
export const startErrorOf7884 = (legs: readonly StagePlanLeg[], role: StagePlanRole, route: StagePlanRoute, parts: readonly RoutePart[]): string | null =>
  (legs.length ? todaysChoice(legs, role, route, parts)?.error : null) ?? null;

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
