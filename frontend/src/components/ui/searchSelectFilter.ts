// #9447 — ren søgelogik bag SearchSelect, så den kan testes med `node --test`.

// Bogstaver, som Unicode ikke deler i grundbogstav + accent. ø og å har to
// skrivemåder uden dansk tastatur: "ostrig" og "oestrig", "aland" og "aaland".
const PLAIN: Record<string, string> = { æ: "ae", ø: "o", ß: "ss", đ: "d", ł: "l" };
const SPELLED: Record<string, string> = { ...PLAIN, ø: "oe", å: "aa" };

// Krum og lige apostrof er ens: navnet er skrevet "Côte d’Ivoire", men tastaturet giver ofte '.
function lower(text: string, locale?: string): string {
  return text.normalize("NFC").replace(/[\u2018\u2019\u02BC\u00B4`]/g, "'").toLocaleLowerCase(locale);
}

function fold(text: string, letters: Record<string, string>): string {
  return text
    .replace(/[æøåßđł]/g, (letter) => letters[letter] ?? letter)
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}

/**
 * Passer `label` til det, spilleren har skrevet? Store og små bogstaver er ens.
 * Skriver man æ, ø eller å, matches kun det bogstav. Skriver man uden specialtegn
 * (tastatur uden æøå eller accenter), findes navnet også med dem.
 */
export function matchesSearch(label: string, query: string, locale?: string): boolean {
  const wanted = lower(query.trim(), locale);
  if (!wanted) return true;
  const text = lower(label, locale);
  if (text.includes(wanted)) return true;
  // eslint-regel no-control-regex: interval fra mellemrum til tilde = almindelige tastaturtegn.
  if (!/^[ -~]+$/.test(wanted)) return false;
  return fold(text, PLAIN).includes(wanted) || fold(text, SPELLED).includes(wanted);
}

/**
 * Det ene fund, Enter skal vælge: når kun ét navn passer, eller når ét af fundene er
 * præcis det skrevne ("niger" blandt Niger og Nigeria). Ellers -1.
 */
export function singleMatch(labels: readonly string[], query: string, locale?: string): number {
  const wanted = lower(query.trim(), locale);
  if (!wanted) return -1;
  if (labels.length === 1) return 0;
  const exact = (text: string) => text === wanted || fold(text, PLAIN) === wanted || fold(text, SPELLED) === wanted;
  return labels.findIndex((label) => exact(lower(label, locale)));
}

/**
 * Passer et skjult søgeord (`searchTerms`, skrevet uden specialtegn) til det skrevne?
 * Her foldes også det, spilleren skriver, så "østerrig" og "osterrig" er ens.
 */
export function matchesSearchTerm(term: string, query: string, locale?: string): boolean {
  const wanted = lower(query.trim(), locale);
  const text = lower(term, locale);
  return wanted !== "" && [PLAIN, SPELLED].some((letters) => text.includes(fold(wanted, letters)));
}
