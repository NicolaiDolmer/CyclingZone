# Postmortem · 2026-12-23 · Udløbne skader fulgte med ind i den nye sæson

## Hvad skete der?
Generalprøven af sæsonskiftet viste ryttere med udløbet skadedato, der stadig havde "løbsdage tilbage". Fladerne viser løbsdagene uden at se på datoen, så rytteren ville stå som skadet i den nye sæson, selv om løb og træning regner ham rask.

## Root cause
`seasonResetInjury` sprang enhver skade over, hvis datoen var før skiftet, fordi træningen rydder den. Træningen kører kun for ryttere på et hold. En rytter, der mister sit hold, mens han er skadet, beholdt derfor felterne for altid.

## Fix
`backend/lib/seasonInjuryReset.js`: i `clear` ryddes alle skadefelter, også når datoen er udløbet eller tom. `off`, `cap` og `light` er uændrede. Resterne tælles for sig.

## Forhindret-fremover
`backend/lib/seasonCutoverInjuries9302.pglite.test.ts` kører den rigtige nulstilling mod en rigtig database med en udløben skade, en aktiv skade og en rask rytter, også efter et stop midt i. Generalprøvens K01 er fortsat lige så streng.

## Læring
"Den anden kode rydder op" holder kun, hvis den anden kode ser alle rækker. En nulstilling, der lover en ren start, skal selv se på alt.
