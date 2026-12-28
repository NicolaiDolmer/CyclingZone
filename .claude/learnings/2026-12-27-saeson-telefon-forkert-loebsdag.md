# Postmortem · 2026-12-27 · Sæson på telefon viste løbsdagen én for lavt

## Hvad skete der?
Sæson på telefon skrev "Dag 2" om en dag, som resten af planlægningen kalder "Løbsdag 3".

## Root cause
Løbsdage tælles fra 0 i databasen. Telefonens kolonnehoved viste tallet råt i stedet for gennem `toDisplayRaceDay`.
Teksten ved dagens knap på den gamle side brugte etapens nummer i løbet, men kaldte det "Løbsdag".

## Fix
Begge steder i `SeasonMatrix.jsx` bruger nu `toDisplayRaceDay` og samme ord som de andre visninger.

## Forhindret-fremover
`8419-season-phone-race-day.spec.ts` sammenligner tallet i Sæson med tallet på løbets egen side.

## Læring
En prøve kan bestå på et forkert element. På computer fandt den først tallet på et andet løb.
Kør derfor prøven mod den gamle kode i alle de skærmstørrelser, den skal dække.
