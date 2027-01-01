// #9253 · Hvor hvert afsnits linje og rækker står i en tabel delt i afsnit. Ren regning, så
// skærmlæserens rækkenumre (aria-rowindex) passer med det, der vises. Række 1 er overskriften.

export interface SectionShape {
  rows: number;
  empty?: unknown;
}

export interface SectionLayout {
  /** Første datarækkes plads i tabellens rækker, pr. afsnit. */
  start: number[];
  /** aria-rowindex for afsnittets egen linje. */
  headIndex: number[];
  /** aria-rowindex for datarække `index`. */
  rowIndex: (index: number) => number;
  /** Alle rækker, overskriften med. */
  total: number;
}

export function sectionLayout(sections: readonly SectionShape[]): SectionLayout {
  const start: number[] = [];
  const headIndex: number[] = [];
  const rowIndexes: number[] = [];
  let next = 2;
  for (const section of sections) {
    start.push(rowIndexes.length);
    headIndex.push(next);
    next += 1;
    if (section.rows === 0 && section.empty) next += 1;
    for (let i = 0; i < section.rows; i += 1) {
      rowIndexes.push(next);
      next += 1;
    }
  }
  return { start, headIndex, rowIndex: (index) => rowIndexes[index] ?? index + 2, total: next - 1 };
}
