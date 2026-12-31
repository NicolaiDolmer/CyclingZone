# Postmortem · 2026-12-23 · Nye computerryttere blev lavet for gamle

## Hvad skete der?
Computerhold, som bliver lavet ved et sæsonskifte, fik ryttere, der gik på pension i samme skifte. Ved skiftet til sæson 7 kunne en helt ny rytter være op til 45 år, og ingen var under 24.

## Root cause
`defaultAllocateSquadForTeam` i `backend/lib/aiTeamGenerator.js` regnede fødselsåret ud fra sæson 1 (`LAUNCH_POPULATION.referenceYear`). Hver ny sæson gjorde derfor nye ryttere et år ældre. #4876 rettede samme fejl for managerhold, men ikke for computerhold. Evner, værdi og loft blev desuden regnet af den aktive sæson, altså en anden alder end den, prisloftet blev tjekket med.

## Fix
- Alder, type, værdi og loft regnes af én sæson. Et skifte sender den sæson, det åbner (`openingSeasonNumber`); ellers bruges den, der er i gang.
- Rigtig alder alene var ikke nok: en ny rytter på 38 eller 39 kan også trække pension i samme skifte. Laves truppen til en sæson, der åbner, er den ældste alder derfor `oldestAgeSafeFromRetirement()`, som læses af pensionsreglen selv.

## Forhindret-fremover
`aiTeamGenerator.test.js` kører skiftets egen pensionsregel på nye trupper i alle fire divisioner og sammenligner gemt værdi, type og loft med den rigtige sæson. Hver vej, der kan lave computerhold, har en prøve på sæsonnummeret.

## Læring
Når en fejl rettes ét sted, så søg efter samme konstant alle andre steder. `LAUNCH_POPULATION.referenceYear` er kun rigtig i sæson 1.
