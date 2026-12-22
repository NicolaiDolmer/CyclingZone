// #9447 — ren søgelogik bag SearchSelect, så den kan testes med `node --test`.

// Bogstaver, som Unicode ikke deler i grundbogstav + accent.
const PLAIN: Record<string, string> = { æ: "ae", ø: "o", ß: "ss", đ: "d", ł: "l" };

function lower(text: string, locale?: string): string {
  return text.normalize("NFC").toLocaleLowerCase(locale);
}

function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[æøßđł]/g, (letter) => PLAIN[letter] ?? letter);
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
  return plain(text).includes(wanted);
}
