# Postmortem · 2026-12-23 · Nulstillingen kendte ikke ungdomsgruppernes kørsler

## Hvad skete der?
`Reset FK audit` blev rød på en urelateret PR med en databaseændring (#9739), da migrationen fra #9768 var kørt. `youth_season_runs.season_id` peger på `seasons` uden `ON DELETE`. En beta-nulstilling efter den første omlægning ville stoppe midtvejs.

## Root cause
Migrationen kom uden nulstillings-håndtering i samme PR. Det er fjerde gang, se `2026-07-11-season-fk-must-ship-with-reset-handling.md` og `2026-12-16-reset-fk-paa-lukkede-tabeller.md`. Kontrollen læser driftens skema, så den kan ikke se en ny nøgle, før migrationen er merget og kørt. #9768 var derfor grøn, og fejlen ramte den næste PR.

## Fix
Samme vej som #9407: `delete_seasons_for_beta_reset` sletter også `youth_season_runs`, i samme transaktion som sæsonerne. Nøglen og tabellen står i listerne i `betaResetService.js`.

## Forhindret-fremover
Prøverne i `betaResetService.test.js` bruger tabellens rigtige DDL med en gemt kørsel og er røde uden rettelsen. Det stopper ikke den femte gang: Kontrollen skal også læse nye nøgler i PR'ens egne migrationer. Det er ikke lavet her og er en særskilt opgave.

## Læring
Får en ny tabel en nøgle til `seasons` (eller en anden tabel i `RESET_DELETE_TARGETS`), hører nulstillingen med i samme PR. En grøn `Reset FK audit` på den PR, der opretter tabellen, beviser intet om den nye nøgle.
