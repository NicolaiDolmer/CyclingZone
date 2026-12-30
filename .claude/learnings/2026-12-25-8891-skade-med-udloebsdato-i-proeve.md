# Postmortem · 2026-12-25 · En prøve med en skade, der udløb 31. december

## Hvad skete der?
Den natlige kontrol med uret stillet 183 dage frem var rød 23., 24. og 25. december. Én backend-prøve fejlede (#9499: en solgt, låst og skadet rytter). Prøven var grøn på alle PR'er, men ville være blevet rød på main fra 1. januar 2027 uden en eneste ny commit.

## Root cause
Prøvens rytter var skadet til og med 2026-12-31. Prøven giver et fast `now` med, men `prepareSelectionChange` sender det ikke videre til `getSelectionContext`, som derfor bruger dagens dato i skadestjekket. Efter 31. december var rytteren rask, og den forventede afvisning kom ikke. I spillet er `now` altid det rigtige klokkeslæt, så spillerne mærker intet.

## Fix
`backend/lib/raceSelection.test.js`: skaden i prøven har ingen reel udløbsdato (`9999-12-31`). Kravet i prøven er det samme. Spillets kode er ikke rørt.

## Forhindret-fremover
Den natlige kontrol (`clock-drift-test-check.yml`) fandt fejlen ni dage før, den ville ramme main. Den skal læses samme dag, den bliver rød.

## Læring
- Et fast `now` i en prøve er kun et værn, hvis koden sender det hele vejen ned. Kør prøven med `CZ_TEST_CLOCK_OFFSET_DAYS`, når den indeholder en dato i fremtiden.
- En rød natlig ur-kontrol er en frist, ikke støj: find datoen, hvor main bliver rød.
