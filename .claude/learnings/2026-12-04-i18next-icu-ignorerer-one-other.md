# Postmortem · 2026-12-04 · `_one`/`_other`-nøgler virker ikke under i18next-icu

## Hvad skete der?
Den nye note i #9116 ("2 filtre fra denne enhed var der ikke plads til") rendrede den rå nøgle `savedFilters.leftover` i preview. Nøglerne `leftover_one`/`leftover_other` fandtes på alle 5 sprog.

## Root cause
Appen bruger `i18next-icu` (frontend/src/i18n/index.js). Med ICU-pluginet slår i18next ikke `_one`/`_other`-suffikser op. Pluralformen skal stå i én nøgle som ICU: `{count, plural, one {...} other {# ...}}`. key-parity- og ICU-brace-guards fanger det ikke, fordi begge suffiks-nøgler findes på alle sprog.

## Fix
`savedFilters.leftover` er nu én ICU-nøgle på 5 sprog (PR #9125).

## Forhindret-fremover
- Samme fejl findes i `tactics:hero.assistant` (meldt til dirigenten som opfølgning).
- Forslag: en i18n-guard, der afviser nøgler med suffikset `_(zero|one|two|few|many|other)` i `frontend/public/locales`.

## Læring
Verificér en ny plural-tekst i preview med `window.__i18n.t(key, { count: 2 })`, før den regnes for færdig.
