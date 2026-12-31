// "Thu 31 Dec" / "tors. 31. dec." (#8931): ugedag, dag og kort måned på spillerens sprog.
// Ugedag og dato formateres hver for sig: sammen skifter Intl's skilletegn med ICU-versionen (#7250).
// Samme form som backend/lib/i18nServer.js, så indbakke og push skriver det samme.
import { intlLocale } from "./intlLocale.ts";

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** endsSentence: fjern dansk/fransk forkortelsespunktum, når teksten selv sætter punktum efter datoen. */
export function shortRaceDay(value: string | null | undefined, language: string | null | undefined,
  { endsSentence = false, timeZone }: { endsSentence?: boolean; timeZone?: string } = {}): string {
  if (!value) return "";
  // En ren dato er en kalenderdag; middag UTC, så den ikke kan flytte sig.
  const plain = PLAIN_DATE.test(value);
  const at = new Date(plain ? `${value}T12:00:00Z` : value);
  if (Number.isNaN(at.getTime())) return "";
  const zone = plain ? "UTC" : timeZone;
  const parts: Intl.DateTimeFormatOptions[] = [{ weekday: "short" }, { day: "numeric", month: "short" }];
  const text = parts.map((part) => new Intl.DateTimeFormat(intlLocale(language), { ...part, ...(zone ? { timeZone: zone } : {}) }).format(at)).join(" ");
  return endsSentence ? text.replace(/\.$/, "") : text;
}
