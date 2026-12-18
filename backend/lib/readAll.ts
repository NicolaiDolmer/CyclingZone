// #7247 · Det fælles læselag for "hent alle rækker" (backend). Nye opslag går HERTIL, ikke til
// fetchAllRows/fetchAllRowsChunkedIn/fetchAllRowsKeyset direkte (lint-pagination-guard.mjs
// tæller de direkte kald mod en baseline, der kun må falde).
//
// PostgREST svarer højst 1.000 rækker pr. kald uden fejl (29 hændelser i drift, senest
// #8926/#8927). De gamle hjælpere paginerer, men overlader korrektheden til kalderen:
//   - rækkefølgen skal kalderen selv sætte (glemt .order() = huller/dubletter mellem sider);
//   - offset-paginering tæller en række to gange, når en ny række kommer ind foran den
//     mellem to sidekald (Codex 17/12, supabasePagination.js), og springer en over ved sletning.
// Laget gør det rigtige af sig selv:
//   - standard er KEYSET på en unik nøgle (`id`): hver side starter efter sidste sete nøgle,
//     så en indsat eller slettet række hverken dobbelttælles eller får en anden til at
//     forsvinde, og prisen er lineær (#4010);
//   - skal svaret sorteres på andet end nøglen, læses der stadig med keyset, og det samlede
//     svar sorteres bagefter (nøglen som TIEBREAK); offset bruges aldrig, fordi en sletning
//     mellem to sider ellers kan skubbe en eksisterende række ud af svaret;
//   - pageSize valideres (heltal 1-1.000): over loftet ville PostgREST tavst afkorte siderne;
//   - en række uden nøglen er en fejl (nøglen skal med i select), aldrig en tavs dublet;
//   - .in()-lister deles i bidder (URL-loftet, #3030), og dubletter på tværs af bidder fjernes.
// Hver side hentes med withSupabaseRetry (#2023), samme som de gamle hjælpere.
//
// Brug:
//   const rows = await readAll(() => supabase.from("riders").select("id, team_id").eq("team_id", t));
//   const rows = await readAll(() => supabase.from("race_results").select("id, points, race_id"),
//     { orderBy: [{ column: "points", ascending: false }] });
//   const rows = await readAllIn(riderIds, "rider_id",
//     () => supabase.from("race_results").select("id, rider_id, points"));
// buildQuery returnerer en query med filtre og select, UDEN .order()/.range()/.limit().

import { withSupabaseRetry } from "./supabaseErrorNormalize.js";

export const READ_PAGE_SIZE = 1000;
export const READ_IN_CHUNK_SIZE = 100;

type Row = Record<string, unknown>;
type Key = string | number;
// Den del af supabase-js' query-builder, laget bruger. Løs typning med vilje: kaldstedets
// select bestemmer rækkens form, og laget læser kun nøglen.
export interface PagedQuery {
  gt(column: string, value: unknown): PagedQuery;
  in(column: string, values: readonly unknown[]): PagedQuery;
  order(column: string, options?: { ascending?: boolean }): PagedQuery;
  limit(count: number): PromiseLike<{ data: unknown[] | null; error: unknown }>;
}
export interface OrderBy { column: string; ascending?: boolean }
export interface ReadAllOptions { key?: string; orderBy?: readonly OrderBy[] | null; pageSize?: number }

async function page(run: () => PromiseLike<{ data: unknown[] | null; error: unknown }>): Promise<Row[]> {
  return withSupabaseRetry(async () => {
    const { data, error } = await run();
    if (error) throw error;
    return (data ?? []) as Row[];
  });
}

function keyOf(row: Row, key: string): Key {
  const value = row?.[key];
  if (value === null || value === undefined) {
    throw new Error(`readAll: en række mangler "${key}". Tag nøglen med i select(), ellers kan rækker ikke dedupes eller pagineres stabilt.`);
  }
  return value as Key;
}

/** Tilføjer rækker, hvis nøgle ikke er set; returnerer antallet af nye rækker. */
function collect(rows: Row[], seen: Set<Key>, data: readonly Row[], key: string): number {
  let added = 0;
  for (const row of data) {
    const id = keyOf(row, key);
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push(row);
    added += 1;
  }
  return added;
}

/** Postgres' standardorden for NULL: sidst ved stigende, først ved faldende sortering. */
function compareValues(a: unknown, b: unknown, ascending: boolean): number {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) {
    if (aNull && bNull) return 0;
    return (aNull ? 1 : -1) * (ascending ? 1 : -1);
  }
  const x = a as string | number; const y = b as string | number;
  const order = x < y ? -1 : x > y ? 1 : 0;
  return ascending ? order : -order;
}

function checkPageSize(pageSize: number) {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > READ_PAGE_SIZE) {
    // Over 1.000 ville PostgREST tavst afkorte hver side, og laget ville tro, at det var den sidste.
    throw new RangeError(`readAll: pageSize skal være et heltal mellem 1 og ${READ_PAGE_SIZE} (fik ${pageSize}).`);
  }
}

/** Alle rækker for en query, stabilt pagineret og dedupet på `key`. buildQuery: select og
 * filtre, uden order/range/limit.
 *
 * Siderne læses ALTID med keyset på `key` (stigende), så en række, der indsættes eller
 * slettes mellem to sidekald, hverken tælles to gange eller får en anden til at forsvinde.
 * `orderBy` sorterer det samlede svar bagefter i hukommelsen (nøglen som sidste tiebreak,
 * NULL som i Postgres). Offset bruges aldrig: med offset kan en sletning mellem to sider
 * skubbe en eksisterende række forbi sidegrænsen, så den mangler i svaret. */
export async function readAll<T = Row>(
  buildQuery: () => PagedQuery,
  { key = "id", orderBy = null, pageSize = READ_PAGE_SIZE }: ReadAllOptions = {},
): Promise<T[]> {
  checkPageSize(pageSize);
  const rows: Row[] = [];
  const seen = new Set<Key>();

  let after: Key | null = null;
  for (;;) {
    const data = await page(() => {
      let query = buildQuery();
      if (after !== null) query = query.gt(key, after);
      return query.order(key, { ascending: true }).limit(pageSize);
    });
    collect(rows, seen, data, key);
    if (data.length < pageSize) break;
    const last = keyOf(data[data.length - 1], key);
    if (after !== null && last <= after) {
      throw new Error(`readAll: "${key}" steg ikke mellem to sider. Er nøglen unik og sorterbar?`);
    }
    after = last;
  }

  if (orderBy && orderBy.length > 0) {
    rows.sort((a, b) => {
      for (const { column, ascending = true } of orderBy) {
        const order = compareValues(a[column], b[column], ascending);
        if (order !== 0) return order;
      }
      return compareValues(a[key], b[key], true);
    });
  }
  return rows as T[];
}

/** Alle rækker hvor `column` er i `ids`. Listen dedupes og deles i bidder (URL-loftet, #3030);
 * hver bid læses med readAll, og en række, der matcher flere bidder, tælles én gang.
 * Rækkefølgen følger bidderne; sortér bagefter, hvis kaldstedet kræver global orden. */
export async function readAllIn<T = Row>(
  ids: readonly unknown[],
  column: string,
  buildQuery: () => PagedQuery,
  { chunkSize = READ_IN_CHUNK_SIZE, ...options }: ReadAllOptions & { chunkSize?: number } = {},
): Promise<T[]> {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new RangeError(`readAllIn: chunkSize skal være et positivt heltal (fik ${chunkSize}).`);
  }
  checkPageSize(options.pageSize ?? READ_PAGE_SIZE);
  const unique = [...new Set(ids.filter((id) => id !== null && id !== undefined))];
  const key = options.key ?? "id";
  const rows: Row[] = [];
  const seen = new Set<Key>();
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    collect(rows, seen, await readAll<Row>(() => buildQuery().in(column, chunk), options), key);
  }
  return rows as T[];
}
