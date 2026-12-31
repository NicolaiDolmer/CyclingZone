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
  // #8501: hele resultatlisten åben (true) eller top 10 og egne ryttere (false/ingen række).
  race_results_all: "boolean",
  // #9723: divisionerne, spilleren følger i Løbscenteret (kommaseparerede league_divisions.id).
  race_centre_divisions: "string",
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
 * Tjek et PUT-body ({ prefs: { key: value }, expected?: { key: value | null } }) mod allowlisten.
 * #9516: `expected` er de værdier, klienten byggede sin ændring på (null = ikke gemt endnu).
 * Kun nøgler, der også skrives, må stå i den.
 * @param {unknown} body
 * @returns {{ ok: true, patch: Record<string, unknown>, expected?: Record<string, unknown> } | { ok: false, errorCode: string, error: string }}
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
  const patch = Object.fromEntries(keys.map((k) => [k, prefs[k]]));
  const expected = /** @type {any} */ (body).expected;
  if (expected === undefined) return { ok: true, patch };
  if (!expected || typeof expected !== "object" || Array.isArray(expected)) {
    return { ok: false, errorCode: "ui_prefs_invalid_payload", error: "expected must be an object" };
  }
  const badExpected = Object.keys(expected).filter(
    (k) => !keys.includes(k) || (expected[k] !== null && !isValidPrefValue(k, expected[k])),
  );
  if (badExpected.length) {
    return { ok: false, errorCode: "ui_prefs_invalid_value", error: `Invalid expected value for: ${badExpected.join(", ")}` };
  }
  return { ok: true, patch, expected: Object.fromEntries(Object.keys(expected).map((k) => [k, expected[k]])) };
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
 * Den rå gemte række (forlader aldrig serveren).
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
 * Funktionen fra database/2026-12-18-9516-ui-prefs-merge.sql er ikke migreret endnu
 * (PGRST202 fra PostgREST, 42883 fra Postgres).
 * @param {{ code?: string, message?: string } | null | undefined} error
 */
function isMissingMergeFunction(error) {
  if (!error) return false;
  if (error.code === "PGRST202") return true;
  if (error.code === "42883") return /merge_user_ui_prefs/.test(String(error.message ?? ""));
  return /merge_user_ui_prefs/.test(String(error.message ?? "")) && /could not find|does not exist/i.test(String(error.message ?? ""));
}

/** Har rækken stadig de værdier, klienten byggede sin ændring på? */
function matchesExpected(stored, expected) {
  if (!expected) return true;
  return Object.keys(expected).every((k) => (stored[k] ?? null) === expected[k]);
}

/**
 * #9516: flet kun de sendte nøgler ind, i ét låst skridt i databasen
 * (merge_user_ui_prefs). To samtidige skrivninger til forskellige nøgler taber
 * ikke hinanden, og en nøgle, som denne version af serveren ikke kender (#9466),
 * bliver stående.
 *
 * Med `expected` skrives kun, hvis nøglerne stadig har de værdier; ellers svares
 * `conflict` med den aktuelle række, så klienten kan lægge sin ændring oven på den.
 * @param {any} supabase service-role klient
 * @param {string} userId
 * @param {Record<string, unknown>} patch allerede tjekket af sanitizeUiPrefsPatch
 * @param {Record<string, unknown>} [expected] allerede tjekket af sanitizeUiPrefsPatch
 * @returns {Promise<{ prefs: Record<string, unknown>, available: boolean, conflict?: true }>}
 */
export async function writeUiPrefs(supabase, userId, patch, expected) {
  const { data, error } = await supabase.rpc("merge_user_ui_prefs", {
    p_user_id: userId,
    p_patch: patch,
    p_expected: expected ?? null,
  });
  if (!error) {
    const prefs = publicUiPrefs(data?.prefs);
    return data?.applied === false ? { prefs, available: true, conflict: true } : { prefs, available: true };
  }
  // Funktionens navn indeholder tabellens, så den tjekkes først.
  if (isMissingMergeFunction(error)) return writeUiPrefsWithoutMerge(supabase, userId, patch, expected);
  if (isMissingUiPrefsTable(error)) return { prefs: {}, available: false };
  throw error;
}

/**
 * Kun indtil migrationen er kørt: den gamle læs-flet-skriv (ikke atomisk).
 * @param {any} supabase
 * @param {string} userId
 * @param {Record<string, unknown>} patch
 * @param {Record<string, unknown>} [expected]
 * @returns {Promise<{ prefs: Record<string, unknown>, available: boolean, conflict?: true }>}
 */
async function writeUiPrefsWithoutMerge(supabase, userId, patch, expected) {
  const current = await readStoredPrefs(supabase, userId);
  if (!current.available) return { prefs: {}, available: false };
  if (!matchesExpected(current.stored, expected)) {
    return { prefs: publicUiPrefs(current.stored), available: true, conflict: true };
  }
  const merged = { ...current.stored, ...patch };
  const { error } = await supabase
    .from("user_ui_prefs")
    .upsert({ user_id: userId, prefs: merged, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) {
    if (isMissingUiPrefsTable(error)) return { prefs: {}, available: false };
    throw error;
  }
  return { prefs: publicUiPrefs(merged), available: true };
}
