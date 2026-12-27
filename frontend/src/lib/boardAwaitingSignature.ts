// #9959: mens årsmødet er åbent, siger dashboardets bestyrelseskort at planen
// venter på underskrift, i stedet for at dømme den gamle plan.
const DAY_MS = 24 * 60 * 60 * 1000;

interface AwaitingInput {
  /** GET /board/meeting; kun sat med mandate mens et forslag venter. */
  annualMeeting?: { mandate?: { seasonNumber?: number | null; deadlineAt?: string | null } | null } | null;
  /** Intet underskrevet plan-board. */
  boardPlanMissing?: boolean;
  /** Planen har været i kraft og er udløbet. */
  boardPlanExpired?: boolean;
  nowMs?: number;
}

export interface AwaitingSignature {
  season: number;
  days: number | null;
  underOneDay: boolean;
}

/** `null` = kortet er uændret. */
export function resolveBoardAwaitingSignature({
  annualMeeting = null,
  boardPlanMissing = false,
  boardPlanExpired = false,
  nowMs = Date.now(),
}: AwaitingInput = {}): AwaitingSignature | null {
  const mandate = annualMeeting?.mandate;
  const season = Number(mandate?.seasonNumber);
  if (!mandate || !Number.isFinite(season) || season <= 0) return null;
  // Et nyt hold (aldrig haft en plan) beholder sit kort.
  if (boardPlanMissing && !boardPlanExpired) return null;

  const deadlineMs = mandate.deadlineAt ? Date.parse(mandate.deadlineAt) : NaN;
  if (!Number.isFinite(deadlineMs)) return { season, days: null, underOneDay: false };
  const leftMs = deadlineMs - nowMs;
  if (leftMs < DAY_MS) return { season, days: null, underOneDay: true };
  // Rundet op, som årsmødekortet lige over (daysUntil).
  return { season, days: Math.ceil(leftMs / DAY_MS), underOneDay: false };
}
