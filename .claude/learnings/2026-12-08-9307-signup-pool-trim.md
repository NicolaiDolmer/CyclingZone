# #9307 · Overfyldte D3-puljer efter signup

GitHub-auditen meldte overfyldning i de berørte D3-puljer. Merge-togets
liga-check blokerede #9298.
[Hændelsen](https://github.com/NicolaiDolmer/CyclingZone/issues/9307) ·
[Rød audit](https://github.com/NicolaiDolmer/CyclingZone/actions/runs/48049594715)

## Genopretning

Railway loggede helinger fra AI-trim-sweepet. En read-only forespørgsel
knyttede de pensionerede AI-hold til de berørte puljer via den aktive
sæsons stillinger. Ved genmålingen bestod prod-auditen for alle puljer,
og den normale pensionsplan viste intet udestående reparationsbehov.
Codex foretog alene læsninger i prod.
[Grøn audit](https://github.com/NicolaiDolmer/CyclingZone/actions/runs/48051488986)

SQL viste, at de pensionerede hold var AI uden en tilknyttet manager.
Den deployede pensionsfunktion kræver samme betingelser. Kontrollen af
managerholdenes pulje, frysning og status viste ingen tegn på, at den
identificerede trim ramte dem. Målingen er et snapshot, så den kan ikke
give historik for andre handlinger.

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
  Railway viste et HTTP 201-svar omkring hvert oprettelsestidspunkt
  og ingen loglinje, der forklarede de manglende reservationer. Begge
  placeringstriggere og begge trim-flags var aktive ved genmålingen.

## Lokal reproduktion

En syntetisk D3-opsætning i PGlite (PostgreSQL 17.5) kørte den eksisterende
placeringstrigger og pensionsplan ved direkte indsættelse i teams-tabellen.
Normal trim reserverede en plads og holdt feltet inden for kapaciteten.
Slukket release-flag eller en pulje uden en egnet trimkandidat lod
indsættelsen committe over kapaciteten uden en reservation.
De målrettede signup-, pensions- og dry-run-prøver bestod.

## Forebyggelse

Sædvanlig trim kan reservere en AI-plads og bevare forpligtelser fra løb og
marked. Håndhæv den efterfølgende occupancy i samme transaktion som signup.
Ved manglende plads afventer adfærd ejerens valg på #9307. Registrér
fejlen i både Sentry og Railway, og afprøv fuld pulje, manglende trimkandidat
og samtidige tilmeldinger. Behold den normale pensionsplan som read-only
beslutningsgrundlag ved en lignende hændelse.
