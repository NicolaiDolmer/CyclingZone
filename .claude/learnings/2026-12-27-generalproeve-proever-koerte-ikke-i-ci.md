# Postmortem · 2026-12-27 · Generalprøvens prøver kørte ikke i CI, og K25 var rød uden grund

## Hvad skete der?
Generalprøven 26/12 viste `K25` rød for ti hold, selv om spillet gjorde det rigtige. Dagen efter fejlede en af generalprøvens egne prøver (`raceday.test.mjs`), uden at koden var ændret.

## Root cause
- `K25` krævede, at et hold ventede, hver gang en rytter var udtaget til et løb uden startliste. Spillet venter kun på ryttere, hvis belastning fra etapen ikke er bogført (`resolveTrainingDateReadiness`).
- `late()` i `inner/raceday.mjs` brugte maskinens ur i en prøve med faste datoer. Efter 27/12 kl. 00.00 passede de ikke sammen.
- CI kørte kun `rehearsal.test.mjs`. Prøvefilerne med en database blev aldrig kørt dér.

## Fix
- `NIGHT_TEAMS` i `inner/train.mjs` spørger også, om belastningen mangler. Prøvet med syv slags hold i `night.test.mjs`.
- `late()` får tidspunktet udefra i prøven.
- `ci.yml` kører alle `scripts/season-rehearsal/*.test.mjs` i backend-jobbet.

## Forhindret-fremover
CI bruger en glob, så en ny prøvefil kommer med af sig selv. `scripts/ci/backend-test-shards.mjs` regner mappen med som backend.

## Læring
En kontrol skal have samme regel som spillet, ikke en forenklet udgave. Og en ny prøvefil er først noget værd, når det er set, at CI kører den.
