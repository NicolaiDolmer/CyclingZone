# Postmortem · 2026-12-23 · En udløbet skade blev vist som skadet

## Hvad skete der?
En rytter med `injured_until` i fortiden og "løbsdage tilbage" over 0 stod som skadet på rytterkortet, selv om motoren regnede ham som rask.

## Root cause
Skaden har to felter. `injuryTimeLeft` stolede på antallet af løbsdage, når det var sat, og så ikke på datoen. Antallet tælles kun ned for ryttere på et hold, så det bliver stående, når en skadet rytter mister sit hold.

## Fix
`frontend/src/lib/training.js`: er datoen før i dag, er svaret 0. Sidste skadedag er uændret.

## Forhindret-fremover
`training.test.js` dækker en udløbet dato med løbsdage tilbage. Den gamle prøve kaldte uden `today` og gik god for netop den fejl; den har nu en fast dato.

## Læring
Beskriver to felter det samme, skal ét af dem afgøre svaret alle steder. Her er det datoen (`backend/lib/injuryRaceDays.js`).
