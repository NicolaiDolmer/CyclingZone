import { apiFetch, type ApiFetchContext, type ApiFetchResult } from "../lib/apiFetch.ts";
import { parseApiResult } from "./apiQuery.ts";
import type { DataRuntime, DataScope } from "./queryRuntime.ts";

// #6494 trin 1: den fælles queryFn over apiFetch. Alle læsninger fra backenden går hertil i
// stedet for at hver side skriver sin egen `apiFetch` i en useEffect:
// - auth: Bearer-headeren hentes for den fangede viewer; et token for en anden konto afvises
//   (scopedHeaders), så et svar aldrig kan lande under den forkerte konto.
// - afbrydelse: Querys signal gives videre til fetch, så en side der forlades eller en
//   nøgle der skifter, stopper kaldet i stedet for at lade det løbe færdigt.
// - skrivebarriere og scope-hegn: runtime.beforeRead venter på igangværende skrivninger, og
//   assertReadCurrent kasserer et svar der lander efter et konto-/holdskift eller en skrivning.
// - fejl bliver aldrig tomme lister: parseApiResult kaster DataError (apiQuery.ts), og
//   apiFetch' 401-kæde og Retry-After-vindue bevares uændret.

export type HeaderProvider = (runtime: DataRuntime, scope: DataScope) => Promise<Record<string, string>>;

export interface ApiReadDeps {
  headers: HeaderProvider;
  fetch?: (url: string, options?: RequestInit, ctx?: ApiFetchContext) => Promise<ApiFetchResult>;
}

export interface ApiReadOptions {
  /** false for offentlige endpoints: ingen Authorization-header. Standard: true. */
  auth?: boolean;
  /** Navngiver kaldstedet i 401-loggen (networkErrorGuards). Standard: stien. */
  source?: string;
}

export function createApiRead(deps: ApiReadDeps) {
  const transport = deps.fetch ?? apiFetch;
  return function apiRead<T>(
    runtime: DataRuntime,
    scope: DataScope,
    path: string,
    parse: (value: unknown) => T,
    { auth = true, source = path }: ApiReadOptions = {},
  ) {
    return async ({ signal }: { signal?: AbortSignal } = {}): Promise<T> => {
      const revision = await runtime.beforeRead(signal);
      const headers = auth ? await deps.headers(runtime, scope) : {};
      const result = await transport(path, { headers, signal }, { source });
      runtime.assertReadCurrent(scope, revision);
      return parseApiResult(result, parse);
    };
  };
}
