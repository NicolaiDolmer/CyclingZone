# Postmortem · 2026-12-16 · Nulstillingen kendte ikke sæsonskiftets lukkede tabeller

## Hvad skete der?
`Reset FK audit` blev rød på en urelateret PR (#9406). Fire nye NOT NULL-nøgler til `seasons` fra sæsonskiftet (#9302, merget med #9304) var ikke håndteret i `resetBetaSeasons` (#9407). Første beta-nulstilling efter et sæsonskifte ville stoppe midtvejs.

## Root cause
Migrationerne kom uden nulstillings-håndtering i samme PR. Det er tredje gang, se `2026-07-11-season-fk-must-ship-with-reset-handling.md`.

## Fix
Tabellerne er lukket for `service_role` (`REVOKE ALL`). Det sædvanlige `.delete()` ville derfor gøre auditten grøn, men fejle med "permission denied", også når tabellerne er tomme. Rækkerne slettes i stedet af en snæver SECURITY DEFINER-funktion, som kun `service_role` må kalde, og som kaldes før alt andet i `resetBetaSeasons`.

## Forhindret-fremover
PGlite-testene i `betaResetService.test.js` bruger den rigtige tabel-DDL og kører som `service_role`, så både nøgler og rettigheder prøves.

## Læring
`Reset FK audit` ser kun, om en nøgle står på listen, ikke om backenden har ret til at slette rækkerne. Tjek `has_table_privilege('service_role', ...)`, før en tabel håndteres med `.delete()`.
