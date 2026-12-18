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
  range(from: number, to: number): PromiseLike<{ data: unknown[] | null; error: unknown }>;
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

/** Alle rækker for en query, stabilt pagineret og dedupet på `key`. buildQuery: select og
 * filtre, uden order/range/limit. */
export async function readAll<T = Row>(
  buildQuery: () => PagedQuery,
  { key = "id", orderBy = null, pageSize = READ_PAGE_SIZE }: ReadAllOptions = {},
): Promise<T[]> {
  const rows: Row[] = [];
  const seen = new Set<Key>();

  if (!orderBy || orderBy.length === 0) {
    let after: Key | null = null;
    for (;;) {
      const data = await page(() => {
        let query = buildQuery();
        if (after !== null) query = query.gt(key, after);
        return query.order(key, { ascending: true }).limit(pageSize);
      });
      collect(rows, seen, data, key);
      if (data.length < pageSize) return rows as T[];
      const last = keyOf(data[data.length - 1], key);
      if (after !== null && last <= after) {
        throw new Error(`readAll: "${key}" steg ikke mellem to sider. Er nøglen unik og sorterbar?`);
      }
      after = last;
    }
  }

  for (let from = 0; ; from += pageSize) {
    const data = await page(() => {
      let query = buildQuery();
      for (const { column, ascending = true } of orderBy) query = query.order(column, { ascending });
      if (!orderBy.some((o) => o.column === key)) query = query.order(key, { ascending: true });
      return query.range(from, from + pageSize - 1);
    });
    collect(rows, seen, data, key);
    if (data.length < pageSize) return rows as T[];
  }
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
