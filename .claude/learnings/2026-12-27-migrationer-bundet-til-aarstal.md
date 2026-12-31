# Postmortem · 2026-12-27 · Databaseændringer blev valgt efter årstallet 2026

## Hvad skete der?
Den automatiske kørsel af databaseændringer og dens vagter så kun filer, der begynder med `2026-`.
Fra 1. januar 2027 ville en ny fil blive merget uden at blive kørt, og vagterne ville give grønt. Fundet i kode før fristen; intet er ramt.

## Root cause
Mønstret for filnavne var skrevet med årstal og kopieret til hver workflow, hver vagt og to prøver.
Ingen prøve spurgte, om de var enige, eller hvad der sker næste år.

## Fix
- `scripts/lib/migration-files.mjs` er det ene sted, JavaScript læser mønstret fra: fire cifre, kun øverst i `database/`.
- Workflows og PowerShell kan ikke importere det og skriver samme mønster.

## Forhindret-fremover
`scripts/migration-files.test.mjs` kører i `migration-idempotency` og
- kører auto-migrates egne linjer med filer fra 2026 og 2027,
- holder de filer, der ikke kan importere mønstret, op mod det,
- fejler, hvis et fast årstal igen bruges som filmønster.

## Læring
Et årstal i et filmønster er en udløbsdato. Prøv altid et mønster over datoer med næste års første fil.
