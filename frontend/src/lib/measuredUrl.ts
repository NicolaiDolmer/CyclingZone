import { CLICK_ID_KEYS, UTM_KEYS } from "./attribution.js";

// #9824: samtykketeksten lover, at tekst spilleren skriver eller søger på, ikke måles, og søgefelter
// ligger i adressen (/riders?q=...). Derfor en hvidliste: et nyt felt er ude, til nogen vælger det til.
export const POSTHOG_URL_KEYS: ReadonlySet<string> = new Set([...UTM_KEYS, "tab", "view"]);
/** Vercel Web Analytics viser, hvor spillere kommer fra, og beholder derfor også annonce-id'er. */
export const VERCEL_URL_KEYS: ReadonlySet<string> = new Set([...POSTHOG_URL_KEYS, ...CLICK_ID_KEYS]);

/** Adressen uden #-del og med kun hvidlistens felter. Alt, der ikke er en adresse, er uændret. */
export function measuredUrl(value: string, keep: ReadonlySet<string>): string {
  if (!/^(https?:\/)?\/\S*[?#]/i.test(value)) return value;
  const [beforeHash] = value.split("#");
  const at = beforeHash.indexOf("?");
  if (at < 0) return beforeHash;
  const query = new URLSearchParams([...new URLSearchParams(beforeHash.slice(at + 1))].filter(([name]) => keep.has(name))).toString();
  return beforeHash.slice(0, at) + (query ? `?${query}` : "");
}
