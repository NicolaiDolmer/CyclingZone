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
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): PagedQuery;
  limit(count: number): PromiseLike<{ data: unknown[] | null; error: unknown }>;
}
export interface ReadAllOptions { key?: string; pageSize?: number }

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
    // NULL i nøglekolonnen afvises (kontrol 5): `gt` udelukker NULL, så rækken ville forsvinde
    // lydløst efter første side. Siderne sorteres med NULL først, så en NULL-nøgle altid står
    // på første side og bliver set her, uanset hvor stor tabellen er.
    throw new Error(`readAll: en række har NULL i eller mangler "${key}". Brug en nøglekolonne uden NULL (fx id), og tag den med i select(); ellers kan rækker ikke dedupes eller pagineres stabilt.`);
  }
  // En bigint over 2^53 kommer som et afrundet JavaScript-tal: to forskellige nøgler kan blive det
  // samme tal, og en række ville blive tabt som "dublet" (kontrol-fund 3, #9547). Afvis i stedet
  // for at gætte; vælg nøglen som tekst (fx "id::text") eller brug en uuid-nøgle.
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new RangeError(`readAll: "${key}" er ${value}, som ikke kan gengives præcist i JavaScript (over 2^53 eller ikke et heltal). Vælg nøglen som tekst i select(), fx "${key}::text".`);
  }
  return value as Key;
}

function checkOptions(options: ReadAllOptions) {
  if ((options as { orderBy?: unknown }).orderBy !== undefined) {
    throw new TypeError("readAll: orderBy findes ikke. Svaret kommer i nøglens orden; sortér bagefter eller brug et view/RPC (se readAll.ts).");
  }
  // Kun et udeladt felt får standardværdien (kontrol 4): null slap før igennem valideringen,
  // fordi `??` gav standarden her, mens destruktureringen sendte null videre til .limit()/.order().
  if (options.key !== undefined && (typeof options.key !== "string" || options.key === "")) {
    throw new TypeError(`readAll: key skal være et kolonnenavn (fik ${String(options.key)}).`);
  }
  checkPageSize(options.pageSize === undefined ? READ_PAGE_SIZE : options.pageSize);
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

function checkPageSize(pageSize: unknown) {
  if (typeof pageSize !== "number" || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > READ_PAGE_SIZE) {
    // Over 1.000 ville PostgREST tavst afkorte hver side, og laget ville tro, at det var den sidste.
    throw new RangeError(`readAll: pageSize skal være et heltal mellem 1 og ${READ_PAGE_SIZE} (fik ${String(pageSize)}).`);
  }
}

/** Alle rækker for en query, stabilt pagineret og dedupet på `key`. buildQuery: select og
 * filtre, uden order/range/limit.
 *
 * Siderne læses med keyset på `key` (stigende), så en række, der indsættes eller slettes mellem
 * to sidekald, hverken tælles to gange eller får en anden til at forsvinde. Svaret kommer i
 * nøglens rækkefølge. Al sammenligning sker i Postgres: laget sammenligner aldrig værdier i
 * JavaScript, fordi JavaScripts tekstorden kan afvige fra databasens kollation (kontrol-fund
 * #9547). Brug en unik nøgle (uuid eller heltal).
 *
 * Der er bevidst ingen `orderBy`: en sortering i hukommelsen ville bruge JavaScripts orden, ikke
 * Postgres'. Har kaldstedet brug for en anden orden, sorterer det selv bagefter med en
 * sammenligning, der passer til feltet (tal, datoer), eller bruger et view/RPC, når orden efter
 * tekst skal følge databasens kollation. */
export async function readAll<T = Row>(
  buildQuery: () => PagedQuery,
  options: ReadAllOptions = {},
): Promise<T[]> {
  checkOptions(options);
  const { key = "id", pageSize = READ_PAGE_SIZE } = options;
  const rows: Row[] = [];
  const seen = new Set<Key>();

  let after: Key | null = null;
  for (;;) {
    const data = await page(() => {
      let query = buildQuery();
      if (after !== null) query = query.gt(key, after);
      return query.order(key, { ascending: true, nullsFirst: true }).limit(pageSize);
    });
    const added = collect(rows, seen, data, key);
    if (data.length < pageSize) return rows as T[];
    // Hel side uden en eneste ny nøgle: nøglen er ikke unik, eller filteret virker ikke. Stop i
    // stedet for at løbe i ring (sammenligningen sker via sete nøgler, ikke JavaScripts orden).
    if (added === 0) {
      throw new Error(`readAll: en hel side gav ingen nye "${key}". Er nøglen unik?`);
    }
    after = keyOf(data[data.length - 1], key);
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
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new RangeError(`readAllIn: chunkSize skal være et positivt heltal (fik ${String(chunkSize)}).`);
  }
  // Valideres også for en tom liste, så en ugyldig indstilling aldrig skjules af data (kontrol 3).
  checkOptions(options);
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
