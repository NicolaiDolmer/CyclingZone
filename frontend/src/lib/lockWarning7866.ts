// #7866: advarslen før låsning. 30 min før en etape låser, og kun når etapens plan står som
// "Ikke gemt" (v6PlanState "not_saved": holdet har hverken gemt en plan for etapen eller en
// kaptajn), viser løbssidens fristlinje og forsidens "Næste træk" en advarsel med vej til Taktik.
// Ejer 5/12: "Standardplan" (ingen gemt plan, men en kaptajn, som motoren kører for) advarer IKKE.
//
// Ren regel uden hentning: kaldstedet giver låsetiden og etapens plantilstand.

/** Advarslen vises fra 30 min før låsning, til etapen låser. */
export const LOCK_WARNING_WINDOW_MS = 30 * 60 * 1000;

/** Samme tilstande som løbssidens etapestribe (racePageV6Model.V6PlanState). */
export type LockWarningPlanState = "saved" | "default" | "not_saved" | null | undefined;

/** Er etapen inden for advarselsvinduet (låser om højst 30 min og er ikke låst endnu)? */
export function inLockWarningWindow(locksAt: Date | number | null | undefined, nowMs: number): boolean {
  const lockMs = locksAt instanceof Date ? locksAt.getTime() : typeof locksAt === "number" ? locksAt : NaN;
  if (!Number.isFinite(lockMs) || !Number.isFinite(nowMs)) return false;
  const left = lockMs - nowMs;
  return left > 0 && left <= LOCK_WARNING_WINDOW_MS;
}

/** Skal etapen advare nu? Kun "not_saved" inden for vinduet. */
export function showLockWarning({ locksAt, nowMs, planState }: {
  locksAt: Date | number | null | undefined;
  nowMs: number;
  planState: LockWarningPlanState;
}): boolean {
  return planState === "not_saved" && inLockWarningWindow(locksAt, nowMs);
}

/** Hele minutter til låsning (mindst 1), til teksten "om N min". */
export function minutesToLock(locksAt: Date | number, nowMs: number): number {
  const lockMs = locksAt instanceof Date ? locksAt.getTime() : locksAt;
  return Math.max(1, Math.ceil((lockMs - nowMs) / 60000));
}
