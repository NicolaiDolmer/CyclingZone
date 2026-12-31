// #9159: ÉN fælles placeringsregel for alt, der åbner ved et anker: tooltips,
// popovers, dropdown-menuer og rækkemenuer. Et åbent panel holdes vandret inde
// på skærmen med mindst EDGE px luft til kanten. Lodret flip er kun for høje
// menuer, der beder om det (panelSide), ellers ruller paneler med siden.
// Placeringen genberegnes ved åbning, ved ændret panelstørrelse og ved resize,
// ikke ved scroll.
//
// Hvorfor JS og ikke CSS anchor positioning (`position-try-fallbacks`): den er
// kun "Limited availability" (Chrome/Edge 157 fra nov. 2026, Safari 27, ingen
// Firefox), og spillernes Android-Chrome er ikke nødvendigvis så ny. Reglen
// herunder virker i alle browsere og er samme greb, som tooltips har brugt
// siden #6728.
//
// Ejerens fund 4/12 (Android): "Vis stats"-panelet i Rytterdatabasen var
// højrestillet mod en knap i venstre side og lå 130 px ude over venstre kant.

export interface Rect { left: number; top: number; right: number; bottom: number; width: number; height: number }
export interface Size { width: number; height: number }

export const EDGE = 8;
export const GAP = 8;

// Panelets bredde-loft på en given skærmbredde.
export function panelMaxWidth(viewportWidth: number): number {
  return Math.max(0, viewportWidth - EDGE * 2);
}

// Klem et vandret spænd [left, left + width] ind i [EDGE, viewport - EDGE].
export function clampLeft(left: number, width: number, viewportWidth: number): number {
  return Math.max(EDGE, Math.min(left, viewportWidth - width - EDGE));
}

// Hvor langt et ankret panel (placeret af CSS, fx `absolute right-0 mt-2`) skal
// skubbes vandret for at ligge helt inde på skærmen.
//
// 1) Passer panelet, hvor CSS lagde det, flyttes intet.
// 2) Ellers spejles det om ankeret (flip-inline): et højrestillet panel stilles
//    til ankerets venstre kant og omvendt. Det ligger så stadig flugtende med
//    knappen, det åbnede fra.
// 3) Passer heller ikke det, klemmes det ind med EDGE px luft.
export function fitPanelShift(panel: Rect, anchor: Rect | null, viewport: Size): number {
  const w = panel.width;
  const fits = (left: number) => left >= EDGE && left + w <= viewport.width - EDGE;
  if (fits(panel.left)) return 0;
  if (anchor) {
    const endAligned = Math.abs(panel.right - anchor.right) <= Math.abs(panel.left - anchor.left);
    const flipped = endAligned ? anchor.left : anchor.right - w;
    if (fits(flipped)) return flipped - panel.left;
  }
  return clampLeft(panel.left, w, viewport.width) - panel.left;
}

// Skal en høj menu åbne under eller over sin knap, og hvor høj må den være? Under,
// når den kan være der, ellers den side med mest plads. Er der for lidt plads på
// begge, ruller menuen indeni.
export function panelSide(panelHeight: number, anchor: Pick<Rect, "top" | "bottom">, viewportHeight: number): { up: boolean; maxHeight: number } {
  const below = viewportHeight - anchor.bottom - EDGE * 2;
  const above = anchor.top - EDGE * 2;
  const up = panelHeight > below && above > below;
  return { up, maxHeight: Math.max(0, Math.floor(up ? above : below)) };
}
