// #9329 · Rene regler for at trække en kolonne til en ny plads. Pladsen afgøres af
// elementernes midte, ikke af hvad markøren tilfældigvis står over.

export interface DragSlot {
  key: string;
  /** Elementets start og slut langs trækretningen (px i viewporten). */
  start: number;
  end: number;
  /** Kan ikke ses lige nu (står bag en fast kolonne): intet mål, men tæller med i rækkefølgen. */
  covered?: boolean;
}

export interface DropTarget {
  /** Kolonnen, den trukne lægges foran; null = sidst. */
  before: string | null;
  /** Hvor stregen tegnes (px i viewporten). */
  at: number;
}

/** Hvor kolonnen lander, eller null når det ville være den plads, den allerede har. */
export function dropTarget(slots: readonly DragSlot[], dragged: string, pointer: number): DropTarget | null {
  const from = slots.findIndex((s) => s.key === dragged);
  const last = slots.findLastIndex((s) => !s.covered);
  if (from < 0 || last < 0) return null;
  // Efter den sidste synlige kolonne: foran den næste i rækkefølgen, også når den er dækket.
  const found = slots.findIndex((s) => !s.covered && pointer < (s.start + s.end) / 2);
  const to = found < 0 ? last + 1 : found;
  if (to === from || to === from + 1) return null;
  return { before: slots[to]?.key ?? null, at: found < 0 ? slots[last].end : slots[to].start };
}

/** Rul pr. billede, når markøren er tæt på kanten (0 midt i feltet). */
export function edgeScroll(pointer: number, start: number, end: number, zone = 48, max = 14): number {
  if (pointer < start + zone) return -Math.ceil(max * Math.min(1, (start + zone - pointer) / zone));
  if (pointer > end - zone) return Math.ceil(max * Math.min(1, (pointer - (end - zone)) / zone));
  return 0;
}
