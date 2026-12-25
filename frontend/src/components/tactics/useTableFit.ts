import { useLayoutEffect, type RefObject } from "react";

// Ejer 25/12 (Refs #8355): alle 11 kolonner skal kunne ses fra 1210 px, også med lange navne og på alle
// sprog, og en bred skærm skal være som før. Pladsen afhænger af sprog, navne og roller, ikke kun af
// skærmen, så tabellen måles i stedet for at gætte på en skærmbredde.
//   Er der plads:      som før.
//   data-tight:        mindre luft, og overskrifter, navne og roller må stå på to linjer.
//   data-tighter:      endnu mindre luft.
//   data-tightest:     også teksten under Indsats og Dagens belastning på to linjer.
//   data-split-words:  lange ord må deles (fx "Ontsnappingsjager"), så der altid er plads.
const STEPS = ["tight", "tighter", "tightest", "splitWords"] as const;

/** Sætter trinene på `box`, ét ad gangen, til dens tabel kan være der. */
export function fitTable(box: HTMLElement): void {
  const table = box.querySelector("table");
  // Tabellen er lavere, mens den måles. Uden en fast højde kunne siden hoppe, når den er rullet helt i bund.
  box.style.minHeight = `${box.offsetHeight}px`;
  for (const step of STEPS) delete box.dataset[step];
  if (table && box.clientWidth) { // ellers skjult (telefonens liste)
    for (const step of STEPS) {
      if (table.offsetWidth <= box.clientWidth) break;
      box.dataset[step] = "";
    }
  }
  box.style.minHeight = "";
}

export function useTableFit(ref: RefObject<HTMLElement | null>): void {
  // Ved hver tegning: et rolleskift eller et andet sprog kan ændre pladsen, uden at skærmen gør det.
  useLayoutEffect(() => { if (ref.current) fitTable(ref.current); });
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box || typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver(() => fitTable(box));
    observer.observe(box);
    // Skrifttyper og mærker ved navnet kommer senere end første tegning.
    const table = box.querySelector("table");
    if (table) observer.observe(table);
    return () => observer.disconnect();
  }, [ref]);
}
