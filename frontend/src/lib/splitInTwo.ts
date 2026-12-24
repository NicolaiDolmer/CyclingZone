// #9329 (ejer 23/12): et navn står på én linje, når der er plads, og ellers på højst to. Det
// skæres aldrig af. Teksten deles ét sted, mellem to ord, så de to dele er så lige lange som
// muligt; hver del holdes samlet. En tabelkolonne kan derfor aldrig presse navnet ned på tre linjer.
// Et kort navn deles ikke: det vinder ingen plads, for kolonnen er alligevel så bred.
export const NEVER_SPLIT = 18;
// Et navn uden mellemrum deles ved en bindestreg, ellers midt i, når det er så langt, at det ville skubbe de andre kolonner ud.
export const ONE_WORD_MAX = 26;

/** `neverSplit: 0` er til en celle, der selv har fået for lidt plads og skal dele også korte tekster. */
export function splitInTwo(text: string, neverSplit = NEVER_SPLIT): [string, string] {
  const words = text.trim().split(/\s+/);
  let best: [string, string] = [words.join(" "), ""];
  if (best[0].length <= neverSplit) return best;
  for (let i = 1; i < words.length; i += 1) {
    const parts: [string, string] = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    if (Math.max(parts[0].length, parts[1].length) < Math.max(best[0].length, best[1].length)) best = parts;
  }
  if (words.length === 1 && best[0].length > ONE_WORD_MAX) {
    const letters = [...best[0]];
    const half = letters.length / 2;
    const cuts = letters.flatMap((letter, i) => (letter === "-" && i > 0 && i < letters.length - 1 ? [i + 1] : []));
    const cut = cuts.sort((a, b) => Math.abs(a - half) - Math.abs(b - half))[0];
    if (cut && Math.max(cut, letters.length - cut) <= ONE_WORD_MAX) return [letters.slice(0, cut).join(""), letters.slice(cut).join("")];
    const middle = Math.ceil(letters.length / 2);
    return [letters.slice(0, middle).join(""), letters.slice(middle).join("")];
  }
  return best;
}
