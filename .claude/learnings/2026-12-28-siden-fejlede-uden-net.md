# Postmortem · 2026-12-28 · Siden viste en fejl, når telefonen kort manglede net

## Hvad skete der?
Trykkede en spiller på en side, mens telefonen manglede net i nogle sekunder, kom der en fejlskærm. Den sagde, at spillet var opdateret, selv om det var nettet, der manglede (#10001, CYCLINGZONE-56).

## Root cause
`loadWithRetry` hentede sidens kode igen én gang uden pause. Er nettet væk i mere end et øjeblik, fejler begge forsøg. Koden var bygget til gamle filer efter en ny udgave og skelnede ikke mellem "filen findes ikke" og "intet svarer".

## Fix
Cache-rensningen spørger alligevel efter filen. Får den intet svar, venter `networkWait.ts` på nettet i højst 8 sekunder i alt og henter så siden igen. Kommer der et svar, også 404, går alt videre med det samme som før.

## Forhindret-fremover
`lazyWithRetryOffline.test.js` (kunstig tid) og `chunk-offline-wait.spec.ts` (telefon uden net og wifi uden forbindelse) dækker begge udfald og kravet om, at en manglende fil ikke bliver langsommere.

## Læring
- En kommentar i koden sagde, at browseren husker et fejlet modul. Målt i Chromium og WebKit gør den ikke. Mål antagelsen, før løsningen bygges på den.
- `navigator.onLine` siger "online" på wifi uden forbindelse. Kun et rigtigt kald viser, om nettet virker.
