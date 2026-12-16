# Postmortem · 2026-12-15 · Prerender stod stille i 5 min (#9389)

## Hvad skete der?
`node scripts/prerender.mjs` var færdig med sit arbejde efter under et sekund, men processen sluttede først 300 s senere. I CI ramte det begge builds i `build-determinism-two-builds` (ca. 10 af jobbets 11 min).

## Root cause
`appRuntime()` i `frontend/src/data/useDataScope.ts` laver en ny Query-runtime pr. server-render. `createDataRuntime()` satte `gcTime: 300_000` eksplicit, hvilket overstyrer TanStack Querys server-standard (`Infinity`). Hver query, der blev bygget under prerender, startede derfor en ref'd 5-minutters GC-timer (24 målt via en `setTimeout`-probe: alle fra `Query.scheduleGc`), og Node ventede på dem.

## Fix
`createServerDataRuntime()` i `frontend/src/data/queryRuntime.ts` bruger `gcTime: Infinity`, og server-grenen i `appRuntime()` kalder den. Browserens cache-tid er uændret (`BROWSER_GC_TIME = 300_000`). Prerender: 300,7 s til 0,7 s; output byte-identisk.

## Forhindret-fremover
Test i `frontend/src/data/queryRuntime.test.ts`: server-runtime efterlader ingen ventende timer, og browser-runtime beholder 5 min.

## Læring
En proces, der "hænger" præcis N sekunder efter sit arbejde, er næsten altid en ref'd timer. Mål med `process.getActiveResourcesInfo()` og en `setTimeout`-probe med stack, før du gætter. Eksplicitte biblioteksstandarder kan slå biblioteks-egne server-standarder fra.
