// #8746: lodtrækning med faste andele. Et kuld på nogle hundrede ryttere er lille nok til, at almindelig
// lodtrækning kan give en type eller et land alt for mange eller for få. Her er antallene givet på forhånd,
// og kun rækkefølgen er tilfældig.

export type Rng = () => number;

const total = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

export function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** Hele antal, der summer til `n` og følger vægtene (største rests metode). */
export function quota(weights: readonly number[], n: number): number[] {
  const sum = total(weights);
  if (!(sum > 0)) throw new Error("quota: vægtene skal summe til mere end nul");
  const exact = weights.map((w) => (n * w) / sum);
  const counts = exact.map(Math.floor);
  const byRemainder = exact.map((x, i) => ({ i, rest: x - Math.floor(x) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (let k = 0, missing = n - total(counts); k < missing; k++) counts[byRemainder[k]!.i]!++;
  return counts;
}

/**
 * En rækkefølge, hvor værdi i forekommer `counts[i]` gange, og hvor hvert udsnit følger andelene så tæt
 * som muligt. Hver plads går til den værdi, der er længst bagud. Starten er tilfældig, så den hyppigste
 * værdi ikke altid får den første plads.
 */
export function balancedSequence(counts: readonly number[], rng: Rng): number[] {
  const n = total(counts);
  const given = counts.map(() => 0);
  const sequence: number[] = [];
  for (let t = 1; t <= n; t++) {
    let next = 0;
    for (let i = 1; i < counts.length; i++) {
      if ((counts[i]! * t) / n - given[i]! > (counts[next]! * t) / n - given[next]!) next = i;
    }
    given[next]!++;
    sequence.push(next);
  }
  const start = n > 0 ? Math.floor(rng() * n) : 0;
  return [...sequence.slice(start), ...sequence.slice(0, start)];
}

/**
 * Antal pr. værdi ved systematisk trækning: det hele tal lige under eller over det forventede. En lille
 * vægt får ingen plads på forhånd, men en chance, der svarer til vægten.
 */
export function systematicCounts(weights: readonly number[], n: number, rng: Rng): number[] {
  const sum = total(weights);
  if (!(sum > 0)) throw new Error("systematicCounts: vægtene skal summe til mere end nul");
  const counts = weights.map(() => 0);
  const offset = rng();
  let reached = 0;
  let k = 0;
  for (const i of shuffled(weights.map((_, index) => index), rng)) {
    reached += (n * weights[i]!) / sum;
    while (k < n && k + offset < reached) { counts[i]!++; k++; }
  }
  // Afrunding kan efterlade den allersidste plads; den hører til den sidste værdi med vægt.
  if (k < n) counts[weights.findLastIndex((w) => w > 0)]! += n - k;
  return counts;
}
