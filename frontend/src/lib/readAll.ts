// #7247 · Det fælles læselag for "hent alle rækker" (frontend). Samme kontrakt som
// backend/lib/readAll.ts; se dens forklaring. Nye frontend-opslag går hertil (helst via en hook i
// src/data/, #6494), ikke til fetchAllRows i lib/supabasePagination.js direkte.
//
// Forskel fra backend: ingen withSupabaseRetry (frontendens opslag gentages af datalaget eller
// brugeren), og sider hentes én ad gangen, fordi keyset kræver den forrige sides sidste nøgle.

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
  const { data, error } = await run();
  if (error) throw toError(error);
  return (data ?? []) as Row[];
}

// PostgREST giver et almindeligt objekt; en ægte Error giver stakspor i Sentry og bevarer code.
function toError(error: unknown): Error {
  if (error instanceof Error) return error;
  const { message, code } = (error ?? {}) as { message?: unknown; code?: unknown };
  const wrapped = new Error(typeof message === "string" && message ? message : "readAll: ukendt Supabase-fejl", { cause: error });
  if (code !== undefined) (wrapped as Error & { code?: unknown }).code = code;
  return wrapped;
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
