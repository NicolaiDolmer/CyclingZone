// #9435 pakke 0 · Daglig træningsafregning kl. 24 i stedet for kl. 20.
//
// Kontakten er en dato i app_config (`training_midnight_from`, fx "2026-12-22").
// Datoer fra og med den dato er åbne til 24.00 og afregnes fra 00.01 som "i går".
// Datoer før den følger dagens regel (afregning fra kl. 20). Mangler nøglen, eller
// står den på "off", er kontakten slukket.
//
// Læsningen er streng: kan nøglen ikke læses, kastes der, og afregningen prøver igen
// om 5 min. En tavs fejl må aldrig lukke dagens dato kl. 20, når spillerne har fået
// at vide, at træningen er åben til 24.

export const TRAINING_MIDNIGHT_FROM_KEY = "training_midnight_from";

/** Kl. 20 dansk tid: dagens regel for datoer før tændingsdatoen. */
export const EVENING_SETTLEMENT_HOUR = 20;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Tændingsdatoen fra app_config-værdien, eller null (slukket). REN.
 * @param {unknown} value
 * @returns {string|null}
 */
export function parseTrainingMidnightFrom(value) {
  if (value == null) return null;
  const raw = typeof value === "string" ? value.trim().replace(/^"|"$/g, "") : "";
  if (raw === "off") return null;
  const parsed = DATE_RE.test(raw) ? new Date(`${raw}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
    throw new Error(`${TRAINING_MIDNIGHT_FROM_KEY} must be YYYY-MM-DD or "off", got ${JSON.stringify(value)}`);
  }
  return raw;
}

/**
 * Læser tændingsdatoen frisk. Kaster ved læsefejl og ved en ugyldig værdi.
 * @param {any} supabase
 * @returns {Promise<string|null>}
 */
export async function readTrainingMidnightFrom(supabase) {
  const { data, error } = await supabase.from("app_config").select("value")
    .eq("key", TRAINING_MIDNIGHT_FROM_KEY).maybeSingle();
  if (error) throw new Error(`${TRAINING_MIDNIGHT_FROM_KEY} read: ${error.message ?? error}`);
  // Kun en manglende række betyder slukket. En række med null eller en anden type er ugyldig.
  if (!data) return null;
  if (typeof data.value !== "string") {
    throw new Error(`${TRAINING_MIDNIGHT_FROM_KEY} must be YYYY-MM-DD or "off", got ${JSON.stringify(data.value)}`);
  }
  return parseTrainingMidnightFrom(data.value);
}

/**
 * Afregnes datoen kl. 24? Ja, når kontakten er tændt, og datoen ligger på eller efter
 * tændingsdatoen. REN.
 * @param {string} tickDate  YYYY-MM-DD
 * @param {string|null} midnightFrom
 * @returns {boolean}
 */
export function isMidnightSettledDate(tickDate, midnightFrom) {
  return Boolean(midnightFrom) && tickDate >= /** @type {string} */ (midnightFrom);
}

/**
 * Må datoen afregnes nu? Tidligere datoer altid. Dagens dato kun efter kl. 20, og kun
 * når den ikke afregnes kl. 24. En senere dato aldrig. REN.
 * @param {{ tickDate: string, today: string, hour: number, midnightFrom: string|null }} args
 * @returns {boolean}
 */
export function isTrainingDateDue({ tickDate, today, hour, midnightFrom }) {
  if (tickDate < today) return true;
  if (tickDate > today) return false;
  return hour >= EVENING_SETTLEMENT_HOUR && !isMidnightSettledDate(tickDate, midnightFrom);
}

/** Kl. 24 dansk tid: afregningen for datoer fra og med tændingsdatoen. */
export const MIDNIGHT_SETTLEMENT_HOUR = 24;

/**
 * Timen, dagens automatiske træning tidligst kører, til siden ("Opens at {hour}:00"). 24, når
 * dagens dato afregnes ved midnat, ellers `eveningHour`. Kun en visning: en læsefejl giver
 * dagens regel og meldes, så siden aldrig fejler på teksten.
 * @param {any} supabase
 * @param {{ today: string, eveningHour?: number, reportError?: (error: unknown) => void }} args
 * @returns {Promise<number>}
 */
export async function trainingDayOpensAtHour(supabase, { today, eveningHour = EVENING_SETTLEMENT_HOUR, reportError = () => {} }) {
  try {
    return isMidnightSettledDate(today, await readTrainingMidnightFrom(supabase)) ? MIDNIGHT_SETTLEMENT_HOUR : eveningHour;
  } catch (error) {
    // best-effort: kun ventelinjens tal; fejlen sendes til kalderens Sentry via reportError.
    reportError(error);
    return eveningHour;
  }
}
