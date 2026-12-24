// riderColumnSort — ren rytter-sort-komparator/merge-logik.
//
// #803-mønster (se salaryFilter.js's tilsvarende kommentar): udskilt fra
// useRiderFilters.js, som transitivt (via RiderFilters-komponenten) trækker
// JSX/React ind. Vite/esbuild tilgiver extensionless imports i den kæde, men
// Node's ESM-loader (node --test, CI) gør ikke — et forsøg på at importere
// useRiderFilters.js direkte fra en node --test-fil fejler derfor med
// ERR_MODULE_NOT_FOUND. Denne fil har KUN rene imports (marketValues.js,
// countryUtils.js) og kan importeres frit fra tests.
import { getRiderMarketValue, getRiderSalary } from "./marketValues.js";
import { compareNationality } from "./countryUtils.js";
import { riderBestRole, riderOverallRating } from "./riderRating.js";
import { compareDisplayedReputation } from "./reputationSort.ts";

// #5805: navne-sorteringens nøgle — efternavn, så fornavn. Delt med U23/junior-
// truppen (YouthSquadTable.tsx), så de tre trup-sider sorterer navne ens.
export function riderNameSortKey(rider) {
  return `${rider?.lastname ?? ""} ${rider?.firstname ?? ""}`.trim().toLowerCase();
}

// #2403: delt rytter-sort-komparator for KLIENT-sortering (auktioner, transfer-
// markedets riderFilters-instans, eget hold, watchlist — alle driver via
// useClientRiderFilters i useRiderFilters.js). Server-sortering (fetchRidersPage/
// RidersPage) har sin egen sti — se mergeSalarySortedIds nedenfor.
/** @param {any} a @param {any} b @param {any} filters @param {number | null} [seasonNumber] */
export function compareRidersByFilter(a, b, filters, seasonNumber = null) {
  if (filters.sort === "reputation") return compareDisplayedReputation(a, b, filters.sort_dir === "asc");
  if (filters.sort === "firstname") {
    const aName = riderNameSortKey(a);
    const bName = riderNameSortKey(b);
    // #1950: pin to 'en' so the client-side name sort matches the server
    // path (applyRiderColumnSort → Postgres .order('lastname'), literal
    // 'aa'). Bare localeCompare() resolves to da-DK in a Danish browser and
    // treats 'aa' as 'å', so the server-vs-client split disagreed on order.
    return filters.sort_dir === "desc" ? bName.localeCompare(aName, "en") : aName.localeCompare(bName, "en");
  }
  // Nation sorteres på den viste IOC-kode (#802) — den generiske numeriske
  // gren nedenfor ville give NaN på strenge og dermed ustabil rækkefølge.
  if (filters.sort === "nationality_code") {
    const cmp = compareNationality(a.nationality_code, b.nationality_code);
    return filters.sort_dir === "desc" ? -cmp : cmp;
  }
  // Ryttertype (#1482) sorteres alfabetisk på den primære type — samme fælde
  // som nationality_code: strenge i den numeriske gren nedenfor ville give NaN.
  // Ryttere uden type ("") samles i hver sin ende afhængigt af retning.
  if (filters.sort === "primary_type") {
    const cmp = (a.primary_type || "").localeCompare(b.primary_type || "");
    return filters.sort_dir === "desc" ? -cmp : cmp;
  }
  // Hold (#1755): team_id er en UUID-streng → den numeriske gren nedenfor
  // ville give NaN og en død "Hold"-header. Sortér på holdnavn via team-
  // relationen (hentet som team:team_id(id,name)); frie ryttere (intet hold)
  // samles i hver sin ende afhængigt af retning.
  if (filters.sort === "team_id") {
    const cmp = (a.team?.name || "").localeCompare(b.team?.name || "");
    return filters.sort_dir === "desc" ? -cmp : cmp;
  }
  // Potentiale (#3787): `_scoutMid` (scoutSortValue, scouting.js) er `null` for
  // ryttere uden synligt estimat (ikke hentet / skjult-uscoutet). Den generiske
  // numeriske gren nedenfor (`a[filters.sort] || 0`) ville kollidere null med en
  // reel lav rating og give indtryk af en vurdering der ikke findes — i stedet
  // placeres `null` EKSPLICIT sidst, uanset sorteringsretning (samme kontrakt
  // som useTableSort.js's sortRows for de tabeller der ikke driver herfra).
  // #8523: prognosen (_progValue) er null for forbi toppen og uden skøn og følger samme kontrakt.
  // #9447: Bedste rolle nu (_bestRoleRank, det viste ords plads i alfabetet) ligeså: uden rolle = sidst.
  if (filters.sort === "_scoutMid" || filters.sort === "_progValue" || filters.sort === "_bestRoleRank") {
    const aVal = a[filters.sort];
    const bVal = b[filters.sort];
    const aNil = aVal == null;
    const bNil = bVal == null;
    if (aNil || bNil) {
      if (aNil && bNil) return 0;
      return aNil ? 1 : -1;
    }
    return filters.sort_dir === "desc" ? bVal - aVal : aVal - bVal;
  }
  let aVal, bVal;
  if (filters.sort === "birthdate") {
    aVal = a.birthdate ? new Date(a.birthdate).getFullYear() : 1970;
    bVal = b.birthdate ? new Date(b.birthdate).getFullYear() : 1970;
  } else if (filters.sort === "value") {
    aVal = getRiderMarketValue(a);
    bVal = getRiderMarketValue(b);
  } else if (filters.sort === "salary") {
    // #2403: sortér på den VISTE løn (getRiderSalary: frossen kontrakt-løn hvis
    // sat, ellers estimatet current_production_value × global sats) — ikke den
    // rå salary-kolonne. Den generiske gren nedenfor (`a[filters.sort] || 0`)
    // gav 0 for enhver rytter med salary NULL (free agents m.fl.), som dermed
    // klumpede i bunden uanset deres faktisk viste (estimerede) løn.
    aVal = getRiderSalary(a, seasonNumber);
    bVal = getRiderSalary(b, seasonNumber);
  } else {
    aVal = a[filters.sort] || 0;
    bVal = b[filters.sort] || 0;
  }
  return filters.sort_dir === "desc" ? bVal - aVal : aVal - bVal;
}

// #3787: udskilt fra useRiderFilters.js (samme #803/#2403-testbarheds-mønster
// som compareRidersByFilter/mergeSalarySortedIds ovenfor — useRiderFilters.js
// trækker RiderFilters.jsx (ægte JSX) ind transitivt, som Node's ESM-loader
// ikke kan parse i `node --test`). Bygger et Supabase PostgREST-query-kæde-kald
// (query.order(...)); ren funktion i den forstand at den ikke selv kender til
// Supabase-klienten, kun den fluent .order()-metode.
//
// #1162/#1537: rytter-DB'en (RidersPage) har HVERKEN en potentiale-kolonne
// (fjernet #1537 — doktrin #1138: potentiale skjules helt i den server-
// paginerede visning) ELLER adgang til den rå potentiale (skjult server-side,
// #1162). "potentiale"/"_scoutMid" som sort-nøgle her kan derfor KUN være en
// forældet URL/sessionStorage-værdi fra før #1537. Faldt tidligere STILLE
// tilbage til market_value-sortering — præcis den invertérbare sidekanal
// #2798 handler om at undgå (spilleren læser "sorter efter potentiale" og får
// reelt "sorter efter værdi", som afslører potentialet omvendt). Falder nu i
// stedet til den neutrale navne-sortering, der ikke lækker noget (#3787).
export function applyRiderColumnSort(query, filters) {
  if (filters.sort === "firstname") {
    return query.order("lastname", { ascending: filters.sort_dir === "asc", nullsFirst: false });
  }
  if (filters.sort === "value") {
    return query.order("market_value", { ascending: filters.sort_dir === "asc", nullsFirst: false });
  }
  if (filters.sort === "potentiale" || filters.sort === "_scoutMid") {
    return query.order("lastname", { ascending: true, nullsFirst: false });
  }
  const sortAsc = filters.sort === "birthdate" ? filters.sort_dir === "desc" : filters.sort_dir === "asc";
  return query.order(filters.sort, { ascending: sortAsc, nullsFirst: false });
}

// #2403: rytter-DB'ens rå `salary`-kolonne matcher ikke altid den VISTE løn
// (getRiderSalary: frossen kontrakt-løn hvis sat, ellers current_production_value
// × global sats — marketValues.js). PostgREST kan ikke ORDER BY et COALESCE-
// udtryk, så løn-sortering diverteres i fetchRidersPage (useRiderFilters.js) FØR
// applyRiderColumnSort til en to-grens fetch+merge (samme mønster som løn-
// FILTERET, buildSalaryFilterOr, #1827): hent ID + sammenligningsværdi
// letvægts fra begge grene (salary IS NOT NULL / IS NULL), flet dem til én
// global rækkefølge HER med den ÆGTE getRiderSalary-formel, og udsnit siden
// derfra. Ingen generated kolonne/migration nødvendig.
export function mergeSalarySortedIds(withSalaryRows = [], withoutSalaryRows = [], ascending = false) {
  const effectiveValue = (row, hasFrozenSalary) => hasFrozenSalary
    ? Number(row.salary)
    : getRiderSalary({ current_production_value: row.current_production_value });

  const merged = [
    ...withSalaryRows.map(r => ({ id: r.id, value: effectiveValue(r, true) })),
    ...withoutSalaryRows.map(r => ({ id: r.id, value: effectiveValue(r, false) })),
  ];
  merged.sort((a, b) => {
    if (a.value !== b.value) return ascending ? a.value - b.value : b.value - a.value;
    // Stabil tie-break (fx flere free agents med samme estimat-gulv) så
    // rækkefølgen er deterministisk på tværs af sider.
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return merged.map(m => m.id);
}

// #4035: rating-kolonnen (RidersPage) havde INGEN sortKey — samme klasse
// problem som løn-sorteringen ovenfor. `riderOverallRating` (riderRating.js)
// er et vægtet snit af evne-kolonner hvor VÆGTENE afhænger af rytterens
// primary_type (generated/displayRecipes.js), så PostgREST kan ikke ORDER BY
// det direkte — det er ikke en enkelt DB-kolonne. Samme to-grens-mønster som
// mergeSalarySortedIds: fetchRidersSortedByRating (useRiderFilters.js) henter
// ALLE matchende rækker (id + primary_type + evner) letvægts, og denne
// funktion beregner den ÆGTE rating i JS med samme funktion som visningen
// bruger, så sorteret rækkefølge og vist tal aldrig kan divergere.
//
// Ryttere uden beregnelig rating (ingen opskrift for deres type, eller ingen
// evner på rækken — riderOverallRating returnerer null) placeres SIDST
// uanset retning, samme kontrakt som potentiale/_scoutMid-null-håndteringen
// i compareRidersByFilter ovenfor.
export function mergeRatingSortedIds(rows = [], ascending = false) {
  const withRating = rows.map(r => ({ id: r.id, value: riderOverallRating(r) }));
  withRating.sort((a, b) => {
    const aNil = a.value == null;
    const bNil = b.value == null;
    if (aNil || bNil) {
      if (aNil && bNil) return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      return aNil ? 1 : -1;
    }
    if (a.value !== b.value) return ascending ? a.value - b.value : b.value - a.value;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return withRating.map(m => m.id);
}

// #9329: Bedste rolle sorteres efter det VISTE ord på spillerens sprog, ikke efter rollens
// nøgle i databasen. Ryttere uden en rolle står sidst i begge retninger (som rating).
/**
 * @param {{ id: any }[]} rows
 * @param {{ language?: string, label: (role: string) => string }} roleOrder
 */
export function mergeRoleSortedIds(rows, roleOrder, ascending = false) {
  const compare = new Intl.Collator(roleOrder.language).compare;
  const withWord = rows.map((r) => {
    const { role } = riderBestRole(r);
    return { id: r.id, word: role ? roleOrder.label(role) : null };
  });
  withWord.sort((a, b) => {
    if ((a.word === null) !== (b.word === null)) return a.word === null ? 1 : -1;
    const order = a.word === null ? 0 : compare(a.word, /** @type {string} */ (b.word));
    if (order !== 0) return ascending ? order : -order;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return withWord.map((r) => r.id);
}
