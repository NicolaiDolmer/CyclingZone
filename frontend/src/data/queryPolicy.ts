import { DataError } from "./apiQuery.ts";

// #6494 trin 1: friskhed pr. datatype. En ressource vælger ÉN klasse, aldrig egne tal, så
// hele appen opfører sig ens: hvor længe et svar regnes for friskt, hvor længe et ubrugt svar
// huskes, og om det hentes igen ved fokus/genforbindelse.
//
// - live:   ændrer sig mens spilleren kigger (indbakke, bud, dagens etaper, saldo). Samme tal
//           som runtime-standarden (30 s), så de sider der allerede er flyttet er uændrede.
// - rare:   ændrer sig få gange om dagen (truppen, løbsprogram, rytterprofil).
// - static: ændrer sig ikke i en session (etapeprofiler, regler, landeliste).
//
// Gentagelse: aldrig for svar serveren har givet (429, 401, 4xx/5xx, ugyldig form): de ville
// blot blive gentaget, og 429-stormene i #5089 er grunden til at runtime ikke gentager. Kun et
// kald der aldrig nåede serveren (netværk) prøves én gang mere, og kun for rare/static, hvor
// et ekstra kald ikke kan ramme et live-vindue. Skrivninger gentages aldrig (runtime).
export type Freshness = "live" | "rare" | "static";

export interface FreshnessPolicy {
  readonly staleTime: number;
  readonly gcTime: number;
  readonly refetchOnWindowFocus: boolean;
  readonly networkRetries: number;
}

export const FRESHNESS: Readonly<Record<Freshness, FreshnessPolicy>> = Object.freeze({
  live: Object.freeze({ staleTime: 30_000, gcTime: 300_000, refetchOnWindowFocus: true, networkRetries: 0 }),
  rare: Object.freeze({ staleTime: 300_000, gcTime: 1_800_000, refetchOnWindowFocus: true, networkRetries: 1 }),
  static: Object.freeze({ staleTime: Infinity, gcTime: 3_600_000, refetchOnWindowFocus: false, networkRetries: 1 }),
});

/** Kun et kald der aldrig nåede serveren må prøves igen, og højst `networkRetries` gange. */
export function shouldRetryRead(policy: FreshnessPolicy, failureCount: number, error: unknown): boolean {
  if (failureCount >= policy.networkRetries) return false;
  return error instanceof DataError && error.kind === "network";
}

/** Query-indstillinger for en klasse; spredes ind i `useQuery({...queryOptions("rare"), ...})`. */
// På serveren (prerender) er gcTime Infinity: en endelig værdi armerer én timer pr. query og
// holdt prerender-processen åben i 300 s (#9389). Runtime-standarden gør det samme.
export function queryOptions(kind: Freshness, isServer = typeof window === "undefined") {
  const policy = FRESHNESS[kind];
  return {
    staleTime: policy.staleTime,
    gcTime: isServer ? Infinity : policy.gcTime,
    refetchOnWindowFocus: policy.refetchOnWindowFocus,
    retry: (failureCount: number, error: unknown) => shouldRetryRead(policy, failureCount, error),
  } as const;
}
