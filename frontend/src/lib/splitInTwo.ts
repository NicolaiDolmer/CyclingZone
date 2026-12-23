// #9329 (ejer 23/12): et navn står på én linje, når der er plads, og ellers på højst to. Det
// skæres aldrig af. Teksten deles ét sted, mellem to ord, så de to dele er så lige lange som
// muligt; hver del holdes samlet. En tabelkolonne kan derfor aldrig presse navnet ned på tre linjer.
// Et kort navn deles ikke: det vinder ingen plads, for kolonnen er alligevel så bred.
export const NEVER_SPLIT = 18;

/** `neverSplit: 0` er til en celle, der selv har fået for lidt plads og skal dele også korte tekster. */
export function splitInTwo(text: string, neverSplit = NEVER_SPLIT): [string, string] {
  const words = text.trim().split(/\s+/);
  let best: [string, string] = [words.join(" "), ""];
  if (best[0].length <= neverSplit) return best;
  for (let i = 1; i < words.length; i += 1) {
    const parts: [string, string] = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    if (Math.max(parts[0].length, parts[1].length) < Math.max(best[0].length, best[1].length)) best = parts;
  }
  return best;
}
