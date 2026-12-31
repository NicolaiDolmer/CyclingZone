/**
 * useRiderFilters — shared hook for filtering and sorting riders
 */
import { useState, useMemo } from "react";
import { DEFAULT_FILTERS, STAT_KEYS } from "../components/RiderFilters";
import { contractFilterMatches, parseContractFilter } from "./contractFilter.ts";
import { getRiderMarketValue, getRiderSalary } from "./marketValues";
import { buildSalaryFilterOr, salaryBranches } from "./salaryFilter.js";
import { getRiderAge, isU23, isU25, seasonNumberFromReferenceYear } from "./riderAge";
import { applyNameSearch, riderNameMatches } from "./riderNameSearch";
import {
  ABILITY_KEYS, ABILITY_SELECT, ABILITY_SELECT_INNER, ABILITY_TABLE, ABILITY_FILTER_JOIN, flattenAbilities,
} from "./abilities";
// #2403/#803: komparator + merge-logik lever i et rent (ikke-JSX) modul, så
// node --test kan importere den direkte — se riderColumnSort.js's header-
// kommentar. Re-eksporteres herfra så eksisterende importer af
// useRiderFilters.js uændret kan bruge dem.
import {
  compareRidersByFilter, mergeSalarySortedIds, mergeRatingSortedIds, mergeRoleSortedIds, applyRiderColumnSort,
} from "./riderColumnSort.js";
// #3331: riders er en deny-listed tabel (kan overstige PostgREST's stille
// 1000-rækkers-loft — prod har ~8.700 ryttere). Løn-/rating-sorteringens
// to-grens-fletning (fetchRidersSortedBySalary/fetchRidersSortedByRating) SKAL
// hente ALLE matchende rækker, ikke kun de første 1000, ellers giver merge'et
// et forkert (stille afkortet) resultat.
import { fetchAllRows } from "./supabasePagination.js";
import { riderBestRole } from "./riderRating.js";
import { mergeReputationSortedIds } from "./reputationSort.ts";
import { apiFetch } from "./apiFetch.ts";
import { authHeaders } from "./supabase";
import { RIDER_TYPE_KEYS } from "./riderTypeKeys.js";

export { compareRidersByFilter, mergeSalarySortedIds, mergeRatingSortedIds, applyRiderColumnSort };

// Evner spænder 1-99 (mod PCM's klumpede 50-85). Et evne-filter er kun "aktivt"
// når en grænse afviger fra fuld skala.
const STAT_MIN_DEFAULT = 0;
const STAT_MAX_DEFAULT = 99;

const ABILITY_SET = new Set(ABILITY_KEYS);
const RIDER_DATABASE = "rider_database_riders";

// #3071: `seasonYear` er det aktive sæsons referenceår (useActiveSeasonYear,
// riderAge.js's seasonReferenceYear) — erstatter det tidligere modul-niveau
// wall-clock CURRENT_YEAR. `null` (sæson endnu ikke hentet) → alders-/U23-/
// U25-filtrene matcher intet (bedre end at filtrere forkert) i stedet for at
// gætte med dags dato.
// #6855: `initialFilters` (valgfri) lader en side starte med fx en sortering
// læst fra URL'en, så den overlever navigation væk og tilbage.
/** @param {Record<string, unknown> | null} [initialFilters] */
export function useClientRiderFilters(riders = [], seasonYear = null, initialFilters = null) {
  const [filters, setFilters] = useState(() => ({ ...DEFAULT_FILTERS, ...(initialFilters || {}) }));

  function onChange(key, value) {
    setFilters(f => ({ ...f, [key]: value }));
  }

  function onReset() {
    setFilters({ ...DEFAULT_FILTERS });
  }

  const filtered = useMemo(() => {
    const seasonNumber = seasonNumberFromReferenceYear(seasonYear);
    let result = riders.filter(r => !r.is_retired);

    if (filters.q) {
      result = result.filter(r => riderNameMatches(`${r.firstname} ${r.lastname}`, filters.q)); // #5941
    }

    if (filters.min_value) result = result.filter(r => getRiderMarketValue(r) >= parseInt(filters.min_value));
    if (filters.max_value) result = result.filter(r => getRiderMarketValue(r) <= parseInt(filters.max_value));
    // #1827: filtrér på den VISTE løn (getRiderSalary) — frossen løn hvis sat,
    // ellers estimatet. Et rå `r.salary`-filter droppede free agents (salary NULL).
    if (filters.min_salary) result = result.filter(r => getRiderSalary(r, seasonNumber) >= parseInt(filters.min_salary));
    if (filters.max_salary) result = result.filter(r => getRiderSalary(r, seasonNumber) <= parseInt(filters.max_salary));

    if (filters.min_age || filters.max_age) {
      result = result.filter(r => {
        const age = getRiderAge(r.birthdate, seasonYear);
        if (age == null) return true;
        if (filters.min_age && age < parseInt(filters.min_age)) return false;
        if (filters.max_age && age > parseInt(filters.max_age)) return false;
        return true;
      });
    }

    // U25 = sæson-afledt fra birthdate (#109/#2073), IKKE det lagrede is_u25-flag
    // (statisk DEFAULT FALSE → 16-18-årige oprettet uden flag forblev false for
    // evigt). isU25: sæson-alder ≤ 25 (UCI-reglen, ejer-beslutning 2/9-2026).
    // #3071: seasonYear (prop) er klientens
    // sæson-referenceår, IKKE længere en wall-clock modul-konstant.
    if (filters.u25) result = result.filter(r => isU25(r.birthdate, seasonYear));
    // U23 = samme grænse som u23-badge (isU23: alder < 23, dvs. ≤22 år) — delt
    // helper så filter + badge aldrig divergerer. En 23-årig bærer u25-badge og
    // må derfor IKKE matche U23-filteret (#42).
    if (filters.u23) result = result.filter(r => isU23(r.birthdate, seasonYear));

    if (filters.free_agent) result = result.filter(r => !r.team_id);
    // #6967: "Contract expires by season X" / "No contract".
    if (filters.contract_by) result = result.filter(r => contractFilterMatches(r.contract_end_season, filters.contract_by));
    // #2238: show_ai er RidersPage-only (server-pathen fetchRidersPage). Denne
    // klient-variant driver auktions-/transfer-/hold-/watchlist-lister, hvor
    // AI-hold-ryttere ikke optræder — så ingen AI-filtrering her.
    if (filters.team_id) result = result.filter(r => r.team_id === filters.team_id);
    if (filters.nationality_code) result = result.filter(r => r.nationality_code === filters.nationality_code);

    // Ryttertype (#49): match primær ELLER sekundær — som top-2-visningen.
    if (filters.rider_type) {
      result = result.filter(r => r.primary_type === filters.rider_type || r.secondary_type === filters.rider_type);
    }
    // #5435: "Best role now" — samme beregning som tallet i rating-kolonnen
    // (riderBestRole), så filtret og det viste rollenavn aldrig er uenige.
    if (filters.best_role) {
      result = result.filter(r => riderBestRole(r).role === filters.best_role);
    }

    // #1162: potentiale-min/max-filtre er fjernet — den rå potentiale findes ikke
    // i klienten længere (server-side skjult; kun scoutede estimater vises).

    // Stat range filters — only apply when range differs from default (50–85)
    for (const key of STAT_KEYS) {
      const minVal = parseInt(filters[`${key}_min`]) ?? STAT_MIN_DEFAULT;
      const maxVal = parseInt(filters[`${key}_max`]) ?? STAT_MAX_DEFAULT;
      if (minVal > STAT_MIN_DEFAULT || maxVal < STAT_MAX_DEFAULT) {
        result = result.filter(r => {
          const v = r[key] || 0;
          return v >= minVal && v <= maxVal;
        });
      }
    }

    // Sort
    result.sort((a, b) => compareRidersByFilter(a, b, filters, seasonNumber));

    return result;
  }, [riders, filters, seasonYear]);

  const nationalities = useMemo(() => {
    const seen = new Set();
    for (const r of riders) {
      if (r.nationality_code) seen.add(r.nationality_code);
    }
    return [...seen].sort();
  }, [riders]);

  return { filters, onChange, onReset, filtered, nationalities, setFilters };
}

function anyAbilityFilterActive(filters) {
  return ABILITY_KEYS.some((key) => {
    const minVal = parseInt(filters[`${key}_min`]);
    const maxVal = parseInt(filters[`${key}_max`]);
    return (Number.isFinite(minVal) && minVal > STAT_MIN_DEFAULT)
      || (Number.isFinite(maxVal) && maxVal < STAT_MAX_DEFAULT);
  });
}

// Riders-kolonne-filtre. prefix=""/ref=null når vi driver fra riders; prefix="riders."
// + ref="riders" når riders er embedded (drevet fra rider_derived_abilities ved evne-sort).
// #3071: `seasonYear` (det aktive sæsons referenceår, se seasonReferenceYear i
// riderAge.js) erstatter den tidligere wall-clock CURRENT_YEAR-modulkonstant —
// birthdate-range-filtrene (u25/u23/min_age/max_age) skal matche SÆSONENS
// alder, ikke dags dato. Mangler seasonYear (sæson endnu ikke hentet), springes
// disse fire filtre over — bedre end at filtrere med et gættet referenceår.
function applyRiderColumnFilters(query, filters, { prefix = "", ref = null } = {}, seasonYear = null) {
  const col = (c) => `${prefix}${c}`;
  query = query.eq(col("is_retired"), false);
  query = applyNameSearch(query, filters.q, ref ? { referencedTable: ref } : undefined); // #47 token-set
  if (filters.min_value) query = query.gte(col("market_value"), parseInt(filters.min_value));
  if (filters.max_value) query = query.lte(col("market_value"), parseInt(filters.max_value));

  // #1827: løn-filteret gælder den VISTE løn = COALESCE(salary, market_value*RATE).
  // Rå `salary.gte/lte` droppede stille alle NULL-løn-ryttere (alle free agents +
  // 716 kontraktløse seniorer i prod) → "fri agent + max-løn" gav næsten 0 hits.
  const salaryOr = buildSalaryFilterOr(filters, seasonNumberFromReferenceYear(seasonYear));
  if (salaryOr) {
    query = ref ? query.or(salaryOr, { referencedTable: ref }) : query.or(salaryOr);
  }

  if (filters.u25 && Number.isFinite(seasonYear)) {
    // U25 = sæson-afledt fra birthdate (#109/#2073), IKKE det lagrede is_u25-flag
    // (statisk DEFAULT FALSE → aldrig re-deriveret; 368 unge havde false i prod).
    // UCI-reglen (ejer-beslutning 2/9-2026): sæson-alder ≤ 25 ⇔ fødselsår ≥
    // seasonYear-25 ⇔ født ≥ (seasonYear-25)-01-01. Matcher isU25 i riderAge.js
    // (server- og klient-filter skal give samme resultat) og backend-SSOT'en
    // (riderSeasonAge.isU25ForReferenceYear).
    const minBirth = new Date(`${seasonYear - 25}-01-01`).toISOString().split("T")[0];
    query = query.gte(col("birthdate"), minBirth);
  }
  if (filters.free_agent) query = query.is(col("team_id"), null);
  // #6967: kontrakt-udloeb. "none" = ingen kontrakt (contract_end_season NULL);
  // et saesonnummer X = kontrakt udloeber senest X (<=, NULL udelukkes af lte).
  const contractFilter = parseContractFilter(filters.contract_by);
  if (contractFilter?.kind === "none") query = query.is(col("contract_end_season"), null);
  else if (contractFilter) query = query.lte(col("contract_end_season"), contractFilter.season);
  // #2238: skjul ryttere på AI-hold (kan ikke købes/auktioneres) medmindre toggle er slået til.
  // owner_is_ai er denormaliseret (fri-agenter = false → altid synlige).
  if (!filters.show_ai) query = query.eq(col("owner_is_ai"), false);
  if (filters.team_id) query = query.eq(col("team_id"), filters.team_id);
  if (filters.nationality_code) query = query.eq(col("nationality_code"), filters.nationality_code);

  // Ryttertype (#49): primær ELLER sekundær. Kontrolleret nøgle (RIDER_TYPE_KEYS) → ingen injection.
  if (filters.rider_type) {
    const orStr = `primary_type.eq.${filters.rider_type},secondary_type.eq.${filters.rider_type}`;
    query = ref ? query.or(orStr, { referencedTable: ref }) : query.or(orStr);
  }

  // #5435: "Best role now" på server-stien (Rytterdatabasen, tusindvis af
  // rækker) bruger den cachede riders.best_role (#5487, samme tie-regel som
  // klienten). Cachen følger værdi-refreshens kadence, så en rytter der lige
  // har skiftet bedste rolle efter træning kan halte en refresh. Nøglen
  // valideres mod den lukkede rolleliste.
  if (filters.best_role && RIDER_TYPE_KEYS.includes(filters.best_role)) {
    query = query.eq(col("best_role"), filters.best_role);
  }

  // #1162: INGEN filter/order på potentiale — ikke klient-læsbar (oracle-lækage).

  if (filters.min_age && Number.isFinite(seasonYear)) {
    const maxBirth = new Date(`${seasonYear - parseInt(filters.min_age)}-12-31`).toISOString().split("T")[0];
    query = query.lte(col("birthdate"), maxBirth);
  }
  if (filters.max_age && Number.isFinite(seasonYear)) {
    const minBirth = new Date(`${seasonYear - parseInt(filters.max_age)}-01-01`).toISOString().split("T")[0];
    query = query.gte(col("birthdate"), minBirth);
  }
  if (filters.u23 && Number.isFinite(seasonYear)) {
    // Match u23-badge-grænsen (riderAge.js: alder < 23, dvs. ≤22 år). Yngste
    // 23-årige er født seasonYear-23 og bærer u25-badge — de skal ekskluderes,
    // så nedre fødselsår-grænse er seasonYear-22 (≤22 år), ikke -23 (#42).
    const minBirth = new Date(`${seasonYear - 22}-01-01`).toISOString().split("T")[0];
    query = query.gte(col("birthdate"), minBirth);
  }
  return query;
}

// Evne-range-filtre. prefix="" når abilities er top-level (drevet fra rider_derived_abilities);
// prefix="rider_derived_abilities." når abilities er embedded (drevet fra riders — kræver !inner).
function applyAbilityFilters(query, filters, { prefix = "" } = {}) {
  for (const key of ABILITY_KEYS) {
    const minVal = parseInt(filters[`${key}_min`]);
    const maxVal = parseInt(filters[`${key}_max`]);
    if (Number.isFinite(minVal) && minVal > STAT_MIN_DEFAULT) query = query.gte(`${prefix}${key}`, minVal);
    if (Number.isFinite(maxVal) && maxVal < STAT_MAX_DEFAULT) query = query.lte(`${prefix}${key}`, maxVal);
  }
  return query;
}

// #2403: rytter-DB'ens rå `salary`-kolonne matcher ikke altid den VISTE løn
// (getRiderSalary: frossen kontrakt-løn hvis sat, ellers current_production_value
// × global sats — marketValues.js). PostgREST kan ikke ORDER BY et COALESCE-
// udtryk, så løn-sortering diverteres FØR applyRiderColumnSort (som ellers ville
// falde ned i den generiske `query.order("salary", …)`-gren og klumpe alle
// salary=NULL-ryttere i bunden, jf. #1827's samme fælde for løn-FILTERET).
//
// Løsningen bruger samme to-grens-mønster som løn-filteret (buildSalaryFilterOr):
// hent ID + sammenligningsværdi letvægts fra begge grene (salary IS NOT NULL /
// IS NULL) og flet dem til én global rækkefølge via mergeSalarySortedIds
// (riderColumnSort.js — ren funktion, testbar uden Supabase, se
// riderSalarySort.test.js), og udsnit siden derfra. Ingen generated kolonne/
// migration nødvendig, men prisen er at HELE det filtrerede id+værdi-sæt
// hentes pr. side-forespørgsel (letvægts payload — kun id + ét tal pr.
// rytter) i stedet for kun 50 rækker.
async function fetchRidersSortedBySalary(supabase, { filters, from, to, riderSelect, abilSelect, seasonYear }) {
  const needsAbilityJoin = anyAbilityFilterActive(filters);
  const abilFilterFragment = needsAbilityJoin ? `, ${ABILITY_FILTER_JOIN}` : "";

  // #3331: fetchAllRows kræver en stabil .order() i buildQuery — riders.id
  // (PK) — ellers kan sider overlappe/springe rækker over flere .range()-kald.
  function buildBranchQuery(column, applyNullFilter) {
    return () => {
      // pagination-safe: denne funktion delegeres til fetchAllRows (kaldet som
      // `fetchAllRows(buildBranchQuery(...))` nedenfor) — henter ALLE matchende
      // rækker på tværs af sider via .range()-loopet i fetchAllRows, ikke
      // afgrænset i selve dette statement.
      let q = supabase.from(RIDER_DATABASE).select(`id, ${column}${abilFilterFragment}`);
      q = applyRiderColumnFilters(q, filters, { prefix: "" }, seasonYear);
      q = applyAbilityFilters(q, filters, { prefix: `${ABILITY_TABLE}.` });
      q = applyNullFilter(q);
      return q.order("id", { ascending: true });
    };
  }

  // Udløbet kontrakt uden hold sorteres efter den nye løn, som siden viser.
  const { stored, estimated } = salaryBranches(seasonNumberFromReferenceYear(seasonYear));
  const [withSalary, withoutSalary] = await Promise.all([
    fetchAllRows(buildBranchQuery("salary", (q) => (stored ? q.not("salary", "is", null).or(stored) : q.not("salary", "is", null)))),
    fetchAllRows(buildBranchQuery("current_production_value", (q) => q.or(estimated))),
  ]);

  const ascending = filters.sort_dir === "asc";
  const orderedIds = mergeSalarySortedIds(withSalary, withoutSalary, ascending);
  const pageIds = orderedIds.slice(from, to + 1);
  if (pageIds.length === 0) return { rows: [], count: orderedIds.length };

  const { data, error } = await supabase
    .from(RIDER_DATABASE)
    // pagination-safe: pageIds er allerede udsnittet til side-størrelsen
    // (typisk 50) ovenfor — kan strukturelt aldrig nærme sig 1000-loftet.
    .select(`${riderSelect}, ${abilSelect}`)
    .in("id", pageIds);
  if (error) throw error;

  // .in() garanterer ikke rækkefølge — reorder efter den flettede rækkefølge.
  const byId = new Map((data || []).map(flattenAbilities).map(r => [r.id, r]));
  const rows = pageIds.map(id => byId.get(id)).filter(Boolean);
  return { rows, count: orderedIds.length };
}

// #4035: rating-kolonnen (samlet 1-99, riderOverallRating) har SAMME problem
// som løn ovenfor — den er ikke en DB-kolonne (vægtet snit af evner, vægtene
// afhænger af rytterens primary_type, se generated/displayRecipes.js), så
// PostgREST kan ikke ORDER BY den direkte. Diverteres FØR applyRiderColumnSort
// til et fetch-alt+beregn+flet-mønster (mergeRatingSortedIds, riderColumnSort.js):
// hent ALLE matchende rækker letvægts (id + primary_type + evner), beregn den
// ÆGTE rating i JS med samme funktion som visningen, flet til én global
// rækkefølge, og udsnit siden derfra — samme struktur som fetchRidersSortedBySalary.
// #9329: samme vej for Bedste rolle (`orderIds`), der sorteres efter det viste ord.
async function fetchRidersSortedByRating(supabase, { filters, from, to, riderSelect, abilSelect, seasonYear, orderIds = mergeRatingSortedIds }) {
  function buildQuery() {
    // #3331: fetchAllRows kræver en stabil .order() i buildQuery — riders.id
    // (PK) — ellers kan sider overlappe/springe rækker over flere .range()-kald.
    // pagination-safe: denne funktion delegeres til fetchAllRows (kaldet som
    // `fetchAllRows(buildQuery)` nedenfor) — henter ALLE matchende rækker på
    // tværs af sider via .range()-loopet i fetchAllRows, ikke afgrænset her.
    let q = supabase.from(RIDER_DATABASE).select(`id, primary_type, ${abilSelect}`);
    q = applyRiderColumnFilters(q, filters, { prefix: "" }, seasonYear);
    q = applyAbilityFilters(q, filters, { prefix: `${ABILITY_TABLE}.` });
    return q.order("id", { ascending: true });
  }

  const rows = (await fetchAllRows(buildQuery)).map(flattenAbilities);

  const ascending = filters.sort_dir === "asc";
  const orderedIds = orderIds(rows, ascending);
  const pageIds = orderedIds.slice(from, to + 1);
  if (pageIds.length === 0) return { rows: [], count: orderedIds.length };

  const { data, error } = await supabase
    .from(RIDER_DATABASE)
    // pagination-safe: pageIds er allerede udsnittet til side-størrelsen ovenfor.
    .select(`${riderSelect}, ${abilSelect}`)
    .in("id", pageIds);
  if (error) throw error;

  const byId = new Map((data || []).map(flattenAbilities).map(r => [r.id, r]));
  const rowsOut = pageIds.map(id => byId.get(id)).filter(Boolean);
  return { rows: rowsOut, count: orderedIds.length };
}

// Henter én side af rytter-DB'en (server-pagineret). Sortering på en EVNE-kolonne
// driver fra rider_derived_abilities (native order — PostgREST kan IKKE re-ordne
// parent-rækker via et embedded to-one; verificeret 2026-06-19) med riders som
// !inner-embed og riders-filtrene anvendt embedded. Al anden sortering driver fra
// riders med abilities embedded (!inner kun når et evne-filter er aktivt, ellers
// left join så evne-løse ryttere stadig vises). Evnerne flades op på rytter-objektet
// (rider.climbing osv.) så render + klient-sort virker uændret.
// #6209: sort the complete filtered lightweight set before slicing a page.
// The visible reputation is derived, so ordering the raw DB column is wrong.
async function fetchRidersSortedByReputation(supabase, { filters, from, to, riderSelect, abilSelect, seasonYear }) {
  function buildQuery() {
    const abilityJoin = anyAbilityFilterActive(filters) ? ", " + abilSelect : "";
    let q = supabase.from(RIDER_DATABASE).select("id, popularity, reputation" + abilityJoin);
    q = applyRiderColumnFilters(q, filters, { prefix: "" }, seasonYear);
    q = applyAbilityFilters(q, filters, { prefix: ABILITY_TABLE + "." });
    return q.order("id", { ascending: true });
  }
  const allRows = await fetchAllRows(buildQuery);
  const orderedIds = mergeReputationSortedIds(allRows, filters.sort_dir === "asc");
  const pageIds = orderedIds.slice(from, to + 1);
  if (!pageIds.length) return { rows: [], count: orderedIds.length };
  // pagination-safe: pageIds is bounded to the requested page, at most 50 IDs.
  const { data, error } = await supabase.from(RIDER_DATABASE)
    .select(riderSelect + ", " + abilSelect).in("id", pageIds);
  if (error) throw error;
  const byId = new Map((data || []).map(flattenAbilities).map(r => [r.id, r]));
  return { rows: pageIds.map(id => byId.get(id)).filter(Boolean), count: orderedIds.length };
}

async function fetchRidersSortedByPotential(supabase, { filters, page, pageSize, riderSelect, abilSelect, seasonYear }) {
  const abilityJoin = anyAbilityFilterActive(filters) ? ", " + ABILITY_FILTER_JOIN : "";
  const candidates = await fetchAllRows(() => {
    let query = supabase.from(RIDER_DATABASE).select("id" + abilityJoin);
    query = applyRiderColumnFilters(query, filters, {}, seasonYear);
    return applyAbilityFilters(query, filters, { prefix: ABILITY_TABLE + "." }).order("id");
  });
  if (!candidates.length) return { rows: [], count: 0 };
  const headers = await authHeaders();
  if (!headers) throw new Error("rider_sort_unauthenticated");
  const result = await apiFetch("/api/scouting/sort-riders", {
    method: "POST",
    headers,
    body: JSON.stringify({
      riderIds: candidates.map((row) => row.id),
      page, pageSize, direction: filters.sort_dir === "asc" ? "asc" : "desc",
    }),
  });
  if (!result.ok) throw new Error("rider_sort_failed");
  const { ids, count } = /** @type {{ ids: string[], count: number }} */ (result.data);
  if (!ids.length) return { rows: [], count };

  const { data, error } = await supabase.from(RIDER_DATABASE)
    // pagination-safe: ids already represent a single page of at most 50 riders.
    .select(riderSelect + ", " + abilSelect).in("id", ids);
  if (error) throw error;
  const byId = new Map((data || []).map(flattenAbilities).map((rider) => [rider.id, rider]));
  return { rows: ids.map((id) => byId.get(id)).filter(Boolean), count };
}

/** `roleOrder` ({ language, label }) sorterer Bedste rolle efter det ord, siden viser (#9329). */
export async function fetchRidersPage(supabase, { filters, page, pageSize = 50, riderSelect, seasonYear = null, roleOrder = /** @type {{ language: string, label: (role: string) => string } | null} */ (null) }) {
  const from = (page - 1) * pageSize;
  const to = page * pageSize - 1;

  if (ABILITY_SET.has(filters.sort)) {
    let q = supabase
      .from(ABILITY_TABLE)
      .select(`${ABILITY_KEYS.join(", ")}, riders:${RIDER_DATABASE}!inner(${riderSelect})`, { count: "exact" })
      .range(from, to);
    q = applyRiderColumnFilters(q, filters, { prefix: "riders.", ref: "riders" }, seasonYear);
    q = applyAbilityFilters(q, filters, { prefix: "" });
    q = q.order(filters.sort, { ascending: filters.sort_dir === "asc", nullsFirst: false });
    const { data, count, error } = await q;
    if (error) throw error;
    const rows = (data || []).map((row) => {
      const abil = {};
      for (const k of ABILITY_KEYS) abil[k] = row[k];
      return { ...(row.riders || {}), ...abil, abilities: abil };
    });
    return { rows, count: count || 0 };
  }

  const abilSelect = anyAbilityFilterActive(filters) ? ABILITY_SELECT_INNER : ABILITY_SELECT;

  // #2403: se mergeSalarySortedIds/fetchRidersSortedBySalary ovenfor — løn
  // kan ikke ORDER BY direkte (COALESCE-udtryk), så den diverteres FØR
  // applyRiderColumnSort til en to-grens fetch+merge i stedet.
  if (filters.sort === "salary") {
    return fetchRidersSortedBySalary(supabase, { filters, from, to, riderSelect, abilSelect, seasonYear });
  }
  // #4035: se fetchRidersSortedByRating ovenfor — rating kan heller ikke ORDER BY'es direkte.
  if (filters.sort === "reputation") {
    return fetchRidersSortedByReputation(supabase, { filters, from, to, riderSelect, abilSelect, seasonYear });
  }
  if (filters.sort === "potential") {
    return fetchRidersSortedByPotential(supabase, { filters, page, pageSize, riderSelect, abilSelect, seasonYear });
  }
  if (filters.sort === "best_role" && roleOrder) {
    const orderIds = (rows, ascending) => mergeRoleSortedIds(rows, roleOrder, ascending);
    return fetchRidersSortedByRating(supabase, { filters, from, to, riderSelect, abilSelect, seasonYear, orderIds });
  }
  if (filters.sort === "rating") {
    return fetchRidersSortedByRating(supabase, { filters, from, to, riderSelect, abilSelect, seasonYear });
  }

  let q = supabase
    .from(RIDER_DATABASE)
    .select(`${riderSelect}, ${abilSelect}`, { count: "exact" })
    .range(from, to);
  q = applyRiderColumnFilters(q, filters, { prefix: "" }, seasonYear);
  q = applyAbilityFilters(q, filters, { prefix: `${ABILITY_TABLE}.` });
  q = applyRiderColumnSort(q, filters);
  const { data, count, error } = await q;
  if (error) throw error;
  return { rows: (data || []).map(flattenAbilities), count: count || 0 };
}
