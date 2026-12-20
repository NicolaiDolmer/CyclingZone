// #9447 (ejer 18/12, "Mit hold tabellen hopper helt vildt"): én fælles tilpasning pr. tabel.
//
// Flere dele af en tabel tilpasser sig rammens bredde ved at sætte data-attributter, som
// cellerne følger i ren CSS: siden (fx Mit holds roller, ombrydning og delte summer,
// useRolesFit) og sumlinjen (wide/rows, SummaryRow). Hver af dem begynder forfra uden sit
// eget svar og måler tabellen. Med en ResizeObserver hver så den ene den andens midlertidige
// nulstilling som en ny bredde, satte et andet svar, og den anden reagerede igen: tabellen
// skiftede mellem klemt og fuld bredde mange gange i sekundet (set i Firefox).
//
// Her har hver tabel én observer og ét gennemløb: alle trin nulstilles (sidste først), og
// derefter beslutter de i fast rækkefølge, hvert trin med de tidligere trins svar på plads.
// Først når hele gennemløbet er færdigt, huskes størrelserne. Svaret afhænger så kun af
// indhold og ramme, og de ændringer, gennemløbet selv laver, starter aldrig et nyt.

export interface TableFitStep {
  /** Lavere tal beslutter først (siden før sumlinjen). */
  order: number;
  /** Fjerner trinnets svar, så tabellen kan måles uden det. */
  reset(): void;
  /** Måler og sætter trinnets svar. */
  apply(): void;
  /** Elementer, hvis størrelse påvirker trinnets svar (rammen følges altid). */
  watched(): Element[];
}

interface TableFit {
  frame: HTMLElement;
  steps: Set<TableFitStep>;
  observer: ResizeObserver | null;
  fitted: string;
}

const fits = new WeakMap<HTMLTableElement, TableFit>();

const sizeOf = (el: Element) => {
  const { width, height } = el.getBoundingClientRect();
  return `${width}x${height}`;
};

function ordered(fit: TableFit): TableFitStep[] {
  return [...fit.steps].sort((a, b) => a.order - b.order);
}

function signature(fit: TableFit): string {
  return [fit.frame.clientWidth, ...ordered(fit).flatMap((step) => step.watched().map(sizeOf))].join();
}

function run(fit: TableFit): void {
  const steps = ordered(fit);
  for (const step of [...steps].reverse()) step.reset();
  for (const step of steps) step.apply();
  fit.fitted = signature(fit);
}

function observe(fit: TableFit): void {
  fit.observer?.disconnect();
  fit.observer = null;
  if (typeof ResizeObserver === "undefined" || fit.steps.size === 0) return;
  const observer = new ResizeObserver(() => {
    if (signature(fit) !== fit.fitted) run(fit);
  });
  for (const el of new Set([fit.frame, ...[...fit.steps].flatMap((step) => step.watched())])) observer.observe(el);
  fit.observer = observer;
}

/**
 * Tilmelder et trin til tabellens fælles tilpasning og kører hele gennemløbet straks
 * (kaldes fra en layout-effekt, så intet tegnes før svaret). Returnerer afmeldingen,
 * som fjerner trinnets svar og kører resten igen.
 */
export function joinTableFit(table: HTMLTableElement, frame: HTMLElement, step: TableFitStep): () => void {
  let fit = fits.get(table);
  if (!fit || fit.frame !== frame) {
    fit?.observer?.disconnect();
    fit = { frame, steps: new Set(), observer: null, fitted: "" };
    fits.set(table, fit);
  }
  const current = fit;
  current.steps.add(step);
  run(current);
  observe(current);
  return () => {
    current.steps.delete(step);
    step.reset();
    if (current.steps.size === 0) {
      current.observer?.disconnect();
      if (fits.get(table) === current) fits.delete(table);
      return;
    }
    run(current);
    observe(current);
  };
}
