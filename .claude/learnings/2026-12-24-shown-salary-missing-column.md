# Postmortem · 2026-12-24 · Forkert løn på rytterens profil

## Hvad skete der?
På rytterens profil stod der omkring 350 CZ$ i løn for alle ryttere uden gemt løn. Andre sider viste det rigtige tal.

Frie ryttere med en udløbet kontrakt viste på alle sider den gamle, gemte løn, selv om de får en ny ved køb.

## Root cause
Profilen hentede ikke `current_production_value`. Uden feltet faldt `getRiderSalary` stille tilbage til et fast reservetal, så siden viste et tal, der så rigtigt ud.

Visningen kendte kun "gemt løn eller ej". Reglen om udløbet kontrakt (#8875) fandtes kun på serveren.

## Fix
`frontend/src/pages/RiderStatsPage.jsx` henter nu feltet i rytter-opslaget. `isSalaryEstimate` i `frontend/src/lib/marketValues.js` følger serverens regel, og profilen, ryttersøgningen, auktionerne og ønskelisten bruger den, også i søgningens filter og sortering.

## Forhindret-fremover
`frontend/src/pages/riderSalaryColumns.test.ts` fejler, hvis et rytter-opslag henter løn uden at hente det felt, lønnen regnes ud fra. Undtagelser står med grund i prøven.

## Læring
Et reservetal, der ligner et rigtigt tal, skjuler en manglende kolonne. Når en hjælper regner på et felt, skal en prøve sikre, at alle dens opslag henter feltet.
