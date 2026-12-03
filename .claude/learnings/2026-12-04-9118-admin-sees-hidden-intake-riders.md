# Postmortem · 2026-12-04 · Admin så skjulte akademi-kandidater i rytterdatabasen

## Hvad skete der?
Ejeren (admin) så ryttere i rytterdatabasen, som ingen spiller kunne se: akademi-kandidater, som andre hold havde fået tilbudt, men ikke hentet endnu. Spillere kunne ikke se dem. Det var altså ikke en læk, men admins liste var forkert som spillerbillede.

## Root cause
Rytterdatabasen læser `riders` direkte med brugerens token. Den eneste SELECT-politik er `(SELECT is_admin()) OR NOT (id IN (SELECT ... FROM offered_intake_rider_ids()))` (#1743, #6341). Admin-undtagelsen er tænkt til admin-værktøjer, men gælder automatisk også spillersider, der læser samme tabel.

## Fix
`frontend/src/lib/riderDbScope.js` henter `offered_intake_rider_ids()` for admin, og `applyRiderColumnFilters` (useRiderFilters.js) udelukker id'erne i alle grene af `fetchRidersPage`. RLS er uændret, så admin beholder adgangen på admin-siderne.

## Forhindret-fremover
`frontend/src/lib/riderDbScope.test.js` låser rolle-gaten, NOT IN-filteret og at både det fælles kolonnefilter og RidersPage bruger det. Preview-scenariet `?adminIntake=1` viser admin-visningen uden login.

## Læring
En `is_admin() OR ...`-politik gør hver spillerside, der læser tabellen direkte, til en admin-side. Skal admin se spillerens billede et sted, skal siden selv skære admin-ekstraen fra.
