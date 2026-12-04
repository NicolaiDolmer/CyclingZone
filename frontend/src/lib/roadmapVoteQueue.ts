export const VOTE_QUEUE_STEP = 10;
export const VOTE_QUEUE_LIMIT = 30;

export function voteQueuePageSize(requested: number): number {
  return Math.max(VOTE_QUEUE_STEP, Math.min(VOTE_QUEUE_LIMIT, requested));
}

/** Retain the reader's card order while filling newly available places at the end. */
export function reconcileIdeaQueue<T extends { id: string }>(
  previous: readonly string[],
  candidates: readonly T[],
  requested: number,
  revealId?: string | null,
): T[] {
  const limit = voteQueuePageSize(requested);
  const byId = new Map(candidates.map((item) => [item.id, item]));
  const next: T[] = [];
  const seen = new Set<string>();
  function append(id: string) {
    const item = byId.get(id);
    if (!item || seen.has(id) || next.length === limit) return;
    seen.add(id);
    next.push(item);
  }
  for (const id of previous) append(id);
  for (const { id } of candidates) append(id);
  if (revealId && byId.has(revealId) && !seen.has(revealId)) {
    if (next.length === limit) next.pop();
    append(revealId);
  }
  return next;
}
