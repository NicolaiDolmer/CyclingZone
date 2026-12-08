# #9307 · Overfyldte D3-puljer efter signup

GitHub-auditen fejlede 8/12 kl. 12.26 dansk tid. D3 A, C og D var rapporteret
med 25 hold mod kravet på 24. Merge-togets liga-check blokerede #9298.
[Hændelsen](https://github.com/NicolaiDolmer/CyclingZone/issues/9307) ·
[Rød audit](https://github.com/NicolaiDolmer/CyclingZone/actions/runs/48049594715)

## Genopretning

Railway loggede tre helinger fra AI-trim-sweepet kl. 12.32. En read-only
forespørgsel fandt tre AI-hold med pensioneringstid i samme minut og forbandt
ét med hver af D3 A, C og D via den aktive sæsons stillinger. Auditen kl.
12.37 bestod. Ved genmålingen kl. 12.52 viste prod-auditen 0 afvigelser
over 35 puljer, D3 A–D havde 24 hold og 0 reservationer hver, og den normale
pensionsplan havde 0 kandidater og 0 blokerede hold. Codex foretog alene
læsninger i prod.
[Grøn audit](https://github.com/NicolaiDolmer/CyclingZone/actions/runs/48051488986)

SQL viste, at alle tre pensionerede hold var AI uden en tilknyttet manager.
Den deployede pensionsfunktion kræver samme betingelser. Blandt de 13
managerhold i den aktive sæsons stillinger for A, C og D var der 0 i en
anden pulje, 0 frosne og 0 med ny parkering eller pensionering siden den
røde audit. Det afgrænser effekten af den identificerede trim. Målingen
er et snapshot, så den kan ikke give historik for andre handlinger.

## Årsag og afgrænsning

- Ændringen 3/12 gav nye hold adgang til D3 igen. Den ændrede placeringen
  og beholdt signup-kaldet til reconcile. [#9069](https://github.com/NicolaiDolmer/CyclingZone/pull/9069)
- DB-triggeren forsøger at reservere trim ved indsættelsen. Den kan fuldføre
  signup uden reservation, hvis trim er slået fra eller planlæggeren ikke
  finder en egnet kandidat. Backendens reconcile kan samtidig returnere nul
  fjernelser uden fejl. Signup kontrollerer aldrig puljens occupancy efter
  trim. Det er den reproducerbare mekanisme bag den tavse overfyldning.
- Den konkrete udløser for de berørte tilmeldinger er ikke fastslået. Sentry
  havde 0 issues med komponent-tagget for signup-trim i det læste vindue.
  Railway viste et HTTP 201-svar omkring hvert af de fire oprettelsestidspunkter
  og ingen loglinje, der forklarede de manglende reservationer. Begge
  placeringstriggere og begge trim-flags var aktive ved genmålingen.

## Lokal reproduktion

En syntetisk D3-opsætning i PGlite (PostgreSQL 17.5) kørte den eksisterende
placeringstrigger og pensionsplan ved direkte indsættelse i teams-tabellen.
Normal trim reserverede ét AI-hold og efterlod 24 optagne pladser. Slukket
release-flag eller en pulje uden et AI-hold, der kunne reserveres, lod
indsættelsen committe med 25 optagne pladser og nul reservationer.
117 eksisterende signup-, pensions- og dry-run-prøver bestod.

## Forebyggelse

Sædvanlig trim kan reservere en AI-plads og bevare forpligtelser fra løb og
marked. Håndhæv den efterfølgende occupancy i samme transaktion som signup.
Ved manglende plads afventer adfærd ejerens valg på #9307. Registrér
fejlen i både Sentry og Railway, og afprøv fuld pulje, manglende trimkandidat
og samtidige tilmeldinger. Behold den normale pensionsplan som read-only
beslutningsgrundlag ved en lignende hændelse.
