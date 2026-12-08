// #9116 · Gemte filtre på kontoen (public.user_saved_filters).
//
// Ejer 3/12 + 4/12: gemte filtre følger spilleren på alle enheder og bruges på
// Rytterdatabasen, Auktioner og Transfermarkedet (én fælles liste). Klientens
// localStorage fra v1 (#4649) flyttes hertil via import, uden besked og uden tab.
//
// Kun filternøgler på allowlisten gemmes, kun som skalarer. Alt andet fjernes,
// så tabellen aldrig bliver et frit lager. Loftet (10) håndhæves af en trigger i
// databasen; her oversættes fejlen til en pæn kode.
import { isPro as defaultIsPro } from "./entitlement.js";
import { VISIBLE_ABILITIES } from "./abilityDerivation.js";

export const MAX_SAVED_FILTERS = 10;
export const NAME_MAX_LENGTH = 50;
export const MAX_IMPORT_ITEMS = 20;
const VALUE_MAX_LENGTH = 64;
const FILTERS_MAX_BYTES = 4096;

// Spejler frontend/src/components/RiderFilters.jsx DEFAULT_FILTERS (minus evner).
// Sider-egne felter (auktionspris, salgspris, afvigelse, show_ai) er med: et
// filter gemt på én side kan bruges på de andre, og siden ignorerer det den
// ikke kender (ejer 4/12, spørgsmål 1 = A).
export const BASE_FILTER_KEYS = Object.freeze([
  "q", "sort", "sort_dir", "nationality_code", "rider_type", "best_role",
  "min_value", "max_value", "min_salary", "max_salary", "min_age", "max_age",
  "min_auction_price", "max_auction_price", "min_asking_price", "max_asking_price",
  "min_value_deviation_pct", "max_value_deviation_pct",
  "auto_price_only", "min_auto_price", "max_auto_price",
  "u25", "u23", "free_agent", "contract_by", "show_ai", "team_id",
]);

export const ALLOWED_FILTER_KEYS = Object.freeze(new Set([
  ...BASE_FILTER_KEYS,
  ...VISIBLE_ABILITIES.flatMap((k) => [`${k}_min`, `${k}_max`]),
]));

/** Kun kendte nøgler med skalare værdier; resten fjernes. */
export function sanitizeFilters(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_FILTER_KEYS.has(key)) continue;
    const value = raw[key];
    if (typeof value === "boolean") out[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "string" && value.length <= VALUE_MAX_LENGTH) out[key] = value;
  }
  return out;
}

export function normalizeName(name) {
  return typeof name === "string" ? name.trim() : "";
}

/**
 * @returns {{ ok: true, name: string, filters: Record<string, unknown>, clientId: string|null }
 *   | { ok: false, errorCode: string, error: string }}
 */
export function sanitizeSavedFilterInput(body) {
  const name = normalizeName(body?.name);
  if (!name) return { ok: false, errorCode: "saved_filter_name_empty", error: "Name is required" };
  if (name.length > NAME_MAX_LENGTH) {
    return { ok: false, errorCode: "saved_filter_name_too_long", error: `Name is longer than ${NAME_MAX_LENGTH} characters` };
  }
  const filters = sanitizeFilters(body?.filters);
  if (Buffer.byteLength(JSON.stringify(filters), "utf8") > FILTERS_MAX_BYTES) {
    return { ok: false, errorCode: "saved_filter_too_large", error: "Filter is too large" };
  }
  const rawClient = body?.client_id;
  const clientId = typeof rawClient === "string" && rawClient.length >= 1 && rawClient.length <= 64 ? rawClient : null;
  return { ok: true, name, filters, clientId };
}

/** Tabellen findes ikke endnu (deploy før migration). */
export function isMissingSavedFiltersTable(error) {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  return /user_saved_filters/.test(String(error.message ?? "")) && /does not exist|schema cache/i.test(String(error.message ?? ""));
}

function classifyInsertError(error) {
  if (!error) return null;
  if (isMissingSavedFiltersTable(error)) return "unavailable";
  const text = `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""}`;
  // #9139: kun constraint-navnet i message; details bærer brugerens navn.
  if (error.code === "23505") return /user_saved_filters_client_uniq/.test(String(error.message ?? "")) ? "already" : "duplicate_name";
  if (/saved_filters_limit|saved filter limit reached/.test(text)) return "over_limit";
  return null;
}

function publicRow(row) {
  return { id: row.id, name: row.name, filters: sanitizeFilters(row.filters), created_at: row.created_at };
}

/** @returns {Promise<{ available: boolean, filters: Array<{id:string,name:string,filters:object,created_at:string}> }>} */
export async function listSavedFilters(supabase, userId) {
  const { data, error } = await supabase
    .from("user_saved_filters")
    .select("id, name, filters, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(MAX_SAVED_FILTERS * 2);
  if (error) {
    if (isMissingSavedFiltersTable(error)) return { available: false, filters: [] };
    throw error;
  }
  return { available: true, filters: (data ?? []).map(publicRow) };
}

/**
 * @returns {Promise<{ status: "created"|"already"|"duplicate_name"|"over_limit"|"unavailable", item?: object }>}
 */
export async function createSavedFilter(supabase, userId, { name, filters, clientId = null }) {
  const { data, error } = await supabase
    .from("user_saved_filters")
    .insert({ user_id: userId, name, filters, client_id: clientId })
    .select("id, name, filters, created_at")
    .single();
  if (!error) return { status: "created", item: publicRow(data) };
  const kind = classifyInsertError(error);
  if (!kind) throw error;
  return { status: kind };
}

export async function deleteSavedFilter(supabase, userId, id) {
  const { data, error } = await supabase
    .from("user_saved_filters")
    .delete()
    .eq("user_id", userId)
    .eq("id", id)
    .select("id");
  if (error) {
    if (isMissingSavedFiltersTable(error)) return { available: false, deleted: false };
    throw error;
  }
  return { available: true, deleted: (data ?? []).length > 0 };
}

function sameFilters(a, b) {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}

/**
 * #9139: v1's navnefelt havde intet loft. Ved flytning forkortes et for langt
 * navn i stedet for at blive afvist, så filteret ikke bliver usynligt.
 */
export function legacyImportName(name) {
  const trimmed = normalizeName(name);
  return trimmed.length <= NAME_MAX_LENGTH ? trimmed : cutName(trimmed, NAME_MAX_LENGTH).trimEnd();
}

/** Skærer til højst max UTF-16-enheder uden at dele et tegn uden for BMP (fx emoji). */
export function cutName(s, max) {
  const cut = s.slice(0, max);
  // En halv surrogat er ugyldig Unicode og kan ikke gemmes.
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** client_id'er der allerede ligger på kontoen (null = tabellen mangler). */
async function existingClientIds(supabase, userId) {
  // pagination-safe: én brugers rækker, højst 10 (loftet håndhæves af triggeren user_saved_filters_limit).
  const { data, error } = await supabase
    .from("user_saved_filters")
    .select("client_id")
    .eq("user_id", userId)
    .not("client_id", "is", null);
  if (error) {
    if (isMissingSavedFiltersTable(error)) return null;
    throw error;
  }
  return new Set((data ?? []).map((r) => r.client_id));
}

/**
 * Flyt v1-filtre fra en enheds localStorage. Idempotent på client_id.
 * Et navn der allerede findes med SAMME indhold tæller som flyttet; med andet
 * indhold prøves "navn (2)" .. "navn (9)" (ejer 4/12: intet filter må gå tabt).
 * @returns {Promise<{ available: boolean, results: Array<{ client_id: string|null, status: string, name?: string }> }>}
 */
export async function importSavedFilters(supabase, userId, items) {
  const current = await listSavedFilters(supabase, userId);
  if (!current.available) return { available: false, results: [] };
  const existing = current.filters;
  const movedIds = await existingClientIds(supabase, userId);
  if (!movedIds) return { available: false, results: [] };
  const results = [];
  for (const raw of items) {
    const checked = sanitizeSavedFilterInput({ ...raw, name: legacyImportName(raw?.name) });
    if (!checked.ok) {
      results.push({ client_id: typeof raw?.client_id === "string" ? raw.client_id : null, status: "invalid" });
      continue;
    }
    const { name, filters, clientId } = checked;
    // #9139: allerede flyttet (et tabt svar) tæller som flyttet, også ved fuldt loft.
    if (clientId && movedIds.has(clientId)) {
      results.push({ client_id: clientId, status: "already" });
      continue;
    }
    const lower = name.toLowerCase();
    const twin = existing.find((f) => f.name.toLowerCase() === lower);
    if (twin && sameFilters(twin.filters, filters)) {
      results.push({ client_id: clientId, status: "already", name: twin.name });
      continue;
    }
    let outcome = null;
    for (let n = 1; n <= 9; n += 1) {
      const candidate = n === 1 ? name : `${cutName(name, NAME_MAX_LENGTH - 4)} (${n})`;
      if (existing.some((f) => f.name.toLowerCase() === candidate.toLowerCase())) continue;
      const res = await createSavedFilter(supabase, userId, { name: candidate, filters, clientId });
      if (res.status === "duplicate_name") continue; // en anden enhed tog navnet imens
      outcome = { client_id: clientId, status: res.status === "created" ? "imported" : res.status, name: candidate };
      if (res.item) existing.push(res.item);
      break;
    }
    results.push(outcome ?? { client_id: clientId, status: "duplicate_name" });
    if (outcome?.status === "unavailable") return { available: false, results: [] };
  }
  return { available: true, results };
}

// ── Ruter ─────────────────────────────────────────────────────────────────

/**
 * Handlers til /api/me/saved-filters. `isPro` og `now` injiceres, så tests
 * hverken rammer abonnementstabellen eller væguret (AGENTS.md hard rule 16).
 */
export function createSavedFiltersHandlers({ supabase, isPro = defaultIsPro, now = () => Date.now(), captureExceptionFn = () => {} }) {
  async function requirePro(req, res) {
    if (!req.team) {
      res.status(400).json({ error: "No team found", errorCode: "no_team" });
      return false;
    }
    // #2806: AKTIV Pro; Founder alene giver kun mærket (spejler proAccess.ts).
    if (!(await isPro(supabase, req.team.id, now()))) {
      res.status(403).json({ error: "Pro required", errorCode: "pro_required" });
      return false;
    }
    return true;
  }

  return {
    async list(req, res) {
      try {
        res.json(await listSavedFilters(supabase, req.user.id));
      } catch (err) {
        captureExceptionFn(err, { tags: { route: "me_saved_filters_get" } });
        res.status(500).json({ error: "Could not read saved filters", errorCode: "saved_filters_read_failed" });
      }
    },

    async create(req, res) {
      const checked = sanitizeSavedFilterInput(req.body);
      if (!checked.ok) return res.status(400).json({ error: checked.error, errorCode: checked.errorCode });
      try {
        if (!(await requirePro(req, res))) return;
        const out = await createSavedFilter(supabase, req.user.id, { name: checked.name, filters: checked.filters });
        if (out.status === "created") return res.status(201).json({ ok: true, item: out.item });
        if (out.status === "duplicate_name") return res.status(409).json({ error: "You already have a filter with that name", errorCode: "saved_filter_duplicate" });
        if (out.status === "over_limit") return res.status(422).json({ error: `You can save ${MAX_SAVED_FILTERS} filters`, errorCode: "saved_filters_limit" });
        return res.status(503).json({ error: "Saved filters are not available yet", errorCode: "saved_filters_unavailable" });
      } catch (err) {
        captureExceptionFn(err, { tags: { route: "me_saved_filters_post" } });
        res.status(500).json({ error: "Could not save the filter", errorCode: "saved_filters_write_failed" });
      }
    },

    async remove(req, res) {
      const id = String(req.params.id ?? "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return res.status(400).json({ error: "Invalid id", errorCode: "saved_filter_invalid_id" });
      try {
        // Kræver ikke Pro: en spiller kan altid rydde op i sine egne filtre.
        const out = await deleteSavedFilter(supabase, req.user.id, id);
        if (!out.available) return res.status(503).json({ error: "Saved filters are not available yet", errorCode: "saved_filters_unavailable" });
        res.json({ ok: true, deleted: out.deleted });
      } catch (err) {
        captureExceptionFn(err, { tags: { route: "me_saved_filters_delete" } });
        res.status(500).json({ error: "Could not remove the filter", errorCode: "saved_filters_write_failed" });
      }
    },

    async importLocal(req, res) {
      const items = req.body?.items;
      if (!Array.isArray(items) || items.length === 0 || items.length > MAX_IMPORT_ITEMS) {
        return res.status(400).json({ error: "items must be a non-empty list", errorCode: "saved_filters_invalid_payload" });
      }
      try {
        if (!(await requirePro(req, res))) return;
        const out = await importSavedFilters(supabase, req.user.id, items);
        if (!out.available) return res.status(503).json({ error: "Saved filters are not available yet", errorCode: "saved_filters_unavailable" });
        res.json({ ok: true, results: out.results });
      } catch (err) {
        captureExceptionFn(err, { tags: { route: "me_saved_filters_import" } });
        res.status(500).json({ error: "Could not move saved filters", errorCode: "saved_filters_write_failed" });
      }
    },
  };
}
