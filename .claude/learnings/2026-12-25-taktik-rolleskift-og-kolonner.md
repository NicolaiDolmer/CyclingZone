# Postmortem · 2026-12-25 · Kaptajnens rolle forsvandt, og taktiktabellen røg ud over kanten

## Hvad skete der?
Fik kaptajnen en anden rolle, gjaldt skiftet resten af løbet, uden at spilleren blev spurgt. Holdet kunne
stå uden kaptajn på de næste etaper. Og på computerskærme under ca. 1500 px var den sidste kolonne skåret af.

## Root cause
- Rollevælgeren brugte et fælles valg ("Etape N og løbet ud") som udgangspunkt, også når det tog rollen fra kaptajnen.
- Tabellens overskrifter, navne og roller måtte aldrig brydes. Bredden var kun målt på dansk med korte navne,
  mens fransk og hollandsk med lange navne kræver op til 576 px mere, end der er.

## Fix
- `frontend/src/components/race/captainChange.ts` finder den kaptajn, der ville miste rollen, og vælgeren spørger.
- `frontend/src/components/tactics/useTableFit.ts` måler tabellen og strammer den op i trin, kun når pladsen mangler.

## Forhindret-fremover
`frontend/tests/e2e/8355-tactics-captain-sprinter.spec.ts` måler alle 11 kolonner på fem sprog og seks bredder
med lange navne, på både planlægningen og løbssiden, og prøver begge svar på spørgsmålet.

## Læring
Pladsen i en tabel afhænger af sprog og navne, ikke kun af skærmen. Mål tabellen, og prøv med det længste sprog.


Et valg, der skriver en rolle, skal kunne fortrydes: gem de oprindelige roller for sig, ikke valget oven i dem.
Gennemgangen fandt, at kaptajnen ellers blev ved med at være sprinter, når spilleren skiftede holdplan.
