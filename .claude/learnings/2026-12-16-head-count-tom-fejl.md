# Postmortem · 2026-12-16 · Et tabt HEAD-kald gav en tom fejl og kunne ligne et tomt startfelt (#9425)

## Hvad skete der?
Sentry CYCLINGZONE-C0 (16/12 12:05 UTC): `raceActiveGuard.detect: race_entries count (<id>): ` med tom fejlbesked. Kaldet står ikke i Supabases API-log; nabokald i samme sekund svarede 200. Scheduleren kørte videre.

## Root cause
Tællingen er et HEAD-kald. Svaret har ingen krop, så `postgrest-js` giver `error.message = ""`. Koden skrev ikke HTTP-status og prøvede ikke igen. Et svar uden antal blev desuden læst som 0, og 0 betyder "startfeltet er væk".

## Fix
PR #9421 (`396970b6f`): ét genforsøg efter 250 ms, HTTP-status og kode i fejlen, og et svar uden antal er en fejl, aldrig 0.

## Forhindret-fremover
`backend/lib/raceActiveGuard.test.js` dækker genforsøg, status i fejlen og svar uden antal. Effekten i prod er ikke set endnu; #9425 er åben, til næste tabte kald er set.

## Læring
Skriv altid `status` med, når et `head: true`-kald fejler. Brug aldrig `count ?? 0`, hvor 0 udløser en alarm eller en handling.
