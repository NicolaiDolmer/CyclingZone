// #9329 · Rene regler for at trække en kolonne til en ny plads. Pladsen afgøres af
// elementernes midte, ikke af hvad markøren tilfældigvis står over.

export interface DragSlot {
  key: string;
  /** Elementets start og slut langs trækretningen (px i viewporten). */
  start: number;
  end: number;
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
  if (from < 0) return null;
  let to = slots.findIndex((s) => pointer < (s.start + s.end) / 2);
  if (to < 0) to = slots.length;
  if (to === from || to === from + 1) return null;
  return { before: slots[to]?.key ?? null, at: to < slots.length ? slots[to].start : slots[slots.length - 1].end };
}

/** Rul pr. billede, når markøren er tæt på kanten (0 midt i feltet). */
export function edgeScroll(pointer: number, start: number, end: number, zone = 48, max = 14): number {
  if (pointer < start + zone) return -Math.ceil(max * Math.min(1, (start + zone - pointer) / zone));
  if (pointer > end - zone) return Math.ceil(max * Math.min(1, (pointer - (end - zone)) / zone));
  return 0;
}
