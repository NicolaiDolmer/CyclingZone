# Postmortem · 2026-12-23 · En kontakt, der ikke kunne læses, blev behandlet som slukket

## Hvad skete der?
Fejlede læsningen af kontakterne, sendte den nye planlægningsside spilleren til den gamle, også midt i arbejdet (#8419).

## Root cause
`fetchPlayerFeatureFlags()` giver `{}` ved fejl, og siden læste et manglende felt som "slukket".

## Fix
`fetchKnownPlayerFeatureFlags()` giver `null` ved fejl. Siden skifter kun, når kontakten er læst som slukket, og et svar, den allerede har, gælder, til et nyt er læst.

## Forhindret-fremover
`8419-planning-before-beta.spec.ts` dækker både en fejlet læsning og en kontakt, der er læst som slukket.

## Læring
En omdirigering må kun bygge på et læst svar. Til at vise eller skjule noget er `{}` stadig det rigtige.
