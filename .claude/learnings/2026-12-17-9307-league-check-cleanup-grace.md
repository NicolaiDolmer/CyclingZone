# Postmortem · 2026-12-17 · Puljetjekket blev rødt, hver gang et løb sluttede (#9307)

## Hvad skete der?
CI-tjekket `league-size-invariant` blev rødt på alle PR'er og stoppede merge-toget. Overskuddet var computerhold, der allerede var markeret til at træde ud og bare ventede på den næste oprydning.

## Root cause
To ting virkede sammen:
- Auditten fritog kun et markeret hold, så længe en forpligtelse holdt det. I det øjeblik løbet sluttede, talte holdet som overskud, selv om oprydningen kun kører hver time.
- Oprydningen lå i et `setInterval` på 60 minutter, der tæller fra processens start. Hver deploy nulstillede det, så hyppige deploys kunne udskyde den på ubestemt tid.

## Fix
- `audit-league-size-invariant.js`: et markeret hold, der beviseligt er blevet frit inden for 90 minutter, rapporteres som `cleanup_pending` og trækkes kun fra et overskud. Frigivelsen måles fra den sidste etapes claim i holdets eget afsluttede løb, ikke bare fra markøren.
- `cron.js`: én ekstra oprydning 5 minutter efter boot, gennem samme indpakning og en fælles overlap-vagt.

## Forhindret-fremover
Prøver for netop frit, for længe frit, fastlåst og umarkeret hold, for et andet holds løb og for databasefejl. Rapporten viser `cleanup_overdue`, når oprydningen ikke har gjort sit arbejde.

## Læring
En vagt, der måler mellem to trin i en proces, skal kende ventetiden mellem dem, ellers melder den fejl på normal drift. Fristen skal måles fra den hændelse, der startede ventetiden. `races.finalize_updated_at` ligner et sluttidspunkt, men ryddes ved succes og kan ikke bruges.
