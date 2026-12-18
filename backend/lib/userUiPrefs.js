// #7778 · Visningsvalg gemt på brugeren (public.user_ui_prefs, én række pr. bruger).
//
// Ejer 12/11 (valg 6): "Skjul rute" på løbssiden huskes på brugeren, på tværs af
// etaper, sider og enheder. Klientens localStorage er kun en hurtig kopi; denne
// tabel er sandheden.
//
// Kun nøgler i UI_PREF_SCHEMA kan gemmes, og kun med den type de er erklæret med.
// Alt andet afvises med 400, så tabellen aldrig bliver et frit lager.
//
// #9466: hver tabel har to nøgler, de skjulte kolonner og rækkefølgen
// (tableRegistry.js). Serveren kender ikke tabellernes kolonner og tjekker kun
// formen; klienten springer ukendte kolonner over og sætter nye på deres
// standardplads. `prefs` er jsonb, så nye nøgler kræver ingen databaseændring.
import { TABLE_PREF_KEYS } from "./tableRegistry.js";

/** Nøgle → forventet JS-type. Tilføj kun en nøgle når en flade faktisk læser den. */
export const UI_PREF_SCHEMA = Object.freeze({
  // #7778: løbssidens ruteprofil skjult (true) eller vist (false/ingen række).
  race_route_hidden: "boolean",
  // #9074/#9466: tabellernes kolonnevalg. Valget følger spilleren på alle enheder (TASTE P22).
  ...Object.fromEntries(TABLE_PREF_KEYS.map((key) => [key, "string"])),
});

/** Loft for tekst-værdier, så rækken aldrig bliver et frit lager. Rummer ca. 80 kolonnenøgler. */
export const UI_PREF_STRING_MAX = 1000;

/** Kommaseparerede kolonnenøgler. "+nøgle" = en kolonne, der er skjult som standard, er vist. */
const COLUMN_LIST = /^(?:\+?[A-Za-z0-9_.:-]{1,60}(?:,\+?[A-Za-z0-9_.:-]{1,60})*)?$/;

function isValidPrefValue(key, value) {
  if (typeof value !== UI_PREF_SCHEMA[key]) return false;
  return typeof value !== "string" || (value.length <= UI_PREF_STRING_MAX && COLUMN_LIST.test(value));
}

export const UI_PREF_KEYS = Object.freeze(Object.keys(UI_PREF_SCHEMA));

/**
 * Tjek et PUT-body ({ prefs: { key: value } }) mod allowlisten.
 * @param {unknown} body
 * @returns {{ ok: true, patch: Record<string, unknown> } | { ok: false, errorCode: string, error: string }}
 */
export function sanitizeUiPrefsPatch(body) {
  const prefs = body && typeof body === "object" ? /** @type {any} */ (body).prefs : null;
  if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) {
    return { ok: false, errorCode: "ui_prefs_invalid_payload", error: "prefs must be an object" };
  }
  const keys = Object.keys(prefs);
  if (!keys.length) return { ok: false, errorCode: "ui_prefs_invalid_payload", error: "prefs must not be empty" };
  const unknown = keys.filter((k) => !Object.prototype.hasOwnProperty.call(UI_PREF_SCHEMA, k));
  if (unknown.length) {
    return { ok: false, errorCode: "ui_prefs_unknown_keys", error: `Unknown pref keys: ${unknown.join(", ")}` };
  }
  const wrongType = keys.filter((k) => !isValidPrefValue(k, prefs[k]));
  if (wrongType.length) {
    return { ok: false, errorCode: "ui_prefs_invalid_value", error: `Invalid value for: ${wrongType.join(", ")}` };
  }
  return { ok: true, patch: Object.fromEntries(keys.map((k) => [k, prefs[k]])) };
}

/**
 * Kun kendte nøgler med rigtig type forlader serveren, også hvis en gammel
 * nøgle står i rækken.
 * @param {unknown} stored
 * @returns {Record<string, unknown>}
 */
export function publicUiPrefs(stored) {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const out = {};
  for (const key of UI_PREF_KEYS) {
    const value = /** @type {any} */ (stored)[key];
    if (isValidPrefValue(key, value)) out[key] = value;
  }
  return out;
}

/**
 * Tabellen findes ikke endnu (deploy foer migration): 42P01 fra Postgres eller
 * PGRST205 fra PostgREST's schema-cache.
 * @param {{ code?: string, message?: string } | null | undefined} error
 */
export function isMissingUiPrefsTable(error) {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  return /user_ui_prefs/.test(String(error.message ?? "")) && /does not exist|schema cache/i.test(String(error.message ?? ""));
}

/**
 * @param {any} supabase service-role klient
 * @param {string} userId
 * @returns {Promise<{ prefs: Record<string, unknown>, available: boolean }>}
 */
export async function readUiPrefs(supabase, userId) {
  const { stored, available } = await readStoredPrefs(supabase, userId);
  return { prefs: publicUiPrefs(stored), available };
}

/**
 * Den rå gemte række (kun til fletning i writeUiPrefs; forlader aldrig serveren).
 * @param {any} supabase service-role klient
 * @param {string} userId
 * @returns {Promise<{ stored: Record<string, unknown>, available: boolean }>}
 */
async function readStoredPrefs(supabase, userId) {
  // user_id er tabellens primærnøgle, så der er højst én række.
  const { data, error } = await supabase
    .from("user_ui_prefs")
    .select("prefs")
    .eq("user_id", userId)
    .limit(1);
  if (error) {
    if (isMissingUiPrefsTable(error)) return { stored: {}, available: false };
    throw error;
  }
  const prefs = (Array.isArray(data) ? data[0] : null)?.prefs;
  return { stored: prefs && typeof prefs === "object" && !Array.isArray(prefs) ? prefs : {}, available: true };
}

/**
 * Læs, flet og skriv. Én bruger skriver kun sin egen række, så flet-i-klienten
 * er nok; samtidige skrivninger fra to enheder giver "sidste vinder" pr. række.
 * Der flettes med den RÅ række (#9466): en nøgle, som denne version af serveren
 * ikke kender (en tabel under udrulning eller en rullet tilbage), bliver stående.
 * @param {any} supabase service-role klient
 * @param {string} userId
 * @param {Record<string, unknown>} patch allerede tjekket af sanitizeUiPrefsPatch
 * @param {() => string} [nowIso]
 * @returns {Promise<{ prefs: Record<string, unknown>, available: boolean }>}
 */
export async function writeUiPrefs(supabase, userId, patch, nowIso = () => new Date().toISOString()) {
  const current = await readStoredPrefs(supabase, userId);
  if (!current.available) return { prefs: {}, available: false };
  const merged = { ...current.stored, ...patch };
  const { error } = await supabase
    .from("user_ui_prefs")
    .upsert({ user_id: userId, prefs: merged, updated_at: nowIso() }, { onConflict: "user_id" });
  if (error) {
    if (isMissingUiPrefsTable(error)) return { prefs: {}, available: false };
    throw error;
  }
  return { prefs: publicUiPrefs(merged), available: true };
}
