# Postmortem · 2026-12-27 · Siden kunne ikke udrulles, fordi én fil blev afvist

## Hvad skete der?
Efter #9974 fejlede byggeriet af siden to gange på den samme fil. Spillerne beholdt den forrige version, og toget stod stille (#9957).

## Root cause
Byggeriet lægger sidens filer op i fillageret. Foran det sidder et filter mod angreb. Det korte variabelnavn, byggeriet selv valgte, lignede sammen med teksten lige efter et kendt angreb, så filteret svarede 403. Koden var harmløs, og alle prøver var grønne, for ingen af dem lægger filer op.

## Fix
`SeasonWrapNudgeCard.jsx` samler tekstens nøgle et andet sted, så det udløsende stykke ikke opstår. Teksten på kortet er den samme.

## Forhindret-fremover
Ikke endnu. Upload skal gøres uafhængig af, hvordan byggeriet navngiver variabler (Refs #5162). Et nyt forsøg ved 403 hjælper ikke, for den samme fil bliver afvist hver gang.

## Læring
Afvises præcis den samme fil to gange, er det ikke et udfald. Se på filens indhold, før der prøves igen.
