# Postmortem · 2026-12-24 · Den nye tabel skiftede frem og tilbage ved langsomt svar

## Hvad skete der?
Spillere med en af kontakterne `table_<id>_9329` tændt fik den gamle tabel ved nogle indlæsninger og den nye ved andre.

## Root cause
Reglen fra #9516 lod kun et friskt svar fra serveren tænde den nye tabel, og siden ventede højst 800 ms på det. Kom svaret senere, valgte loftet den gamle tabel for resten af besøget.

## Fix
`useTableEngine` husker valget pr. konto og pr. tabel. Et husket "tændt" for kontoen vises straks; "slukket" sletter mindet. Enhedens eget minde henter fortsat kun koden i forvejen, så en anden konto aldrig arver tabellen.

## Forhindret-fremover
`tests/ui/tableChoicePerAccount9329.vitest.tsx` og `tests/e2e/9329-table-choice-per-account.spec.ts` prøver to konti, slukning, første besøg og et svar over loftet. Reglen og prisen står i `docs/design/TABLE_STANDARD.md`.

## Læring
Et loft på ventetiden er også et valg for spilleren. Afgør, hvad der skal vises, når svaret er for sent, og prøv netop det.
