// #6514 (ejer 16/12): league_divisions.label er gemt som "Division 4 — B".
// Spillervendt tekst har ingen lange tankestreger, så navnet vises "Division 4 B".
// Kun visningen ændres; navnet i databasen er uændret.
export function divisionLabel(label: string | null | undefined): string | null {
  return label ? label.replaceAll(" — ", " ") : null;
}
