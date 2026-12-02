# Mobilvisning i Cycling Zone

Kladde til designreview for mobilweb og Android-appen. Brug de eksisterende komponenter, tokens, fonte og ikoner på begge flader. Reglerne bygger på [TASTE](TASTE.md) og [sideskabelonerne](PAGE_TEMPLATES.md). P21 afløser de ældre henvisninger til kolonnechips.

## Vælg visning efter opgaven

| Spillerens opgave | Visning | Eksempel |
|---|---|---|
| Sammenligne flere ryttere eller hold | Tabel med navn og tre datakolonner efter D-047 | Rytterdatabasen viser rating, værdi og potentiale/scout. Løn kan vælges i kolonnevælgeren. |
| Sammenligne deltagere på bestemte dage eller etaper | Tabel med én kolonne pr. dag eller etape. Bevar tidsaksens rækkefølge. | En etapeoversigt, hvor hver datakolonne repræsenterer én etape. |
| Læse status for ét emne ad gangen | Ét kompakt afsnit eller kort fra den eksisterende sideskabelon | Et statusafsnit på Dashboard med den tilhørende handling. |

## Sammenligningstabeller

- **Standardvisningen skal kunne bruges ved 375 og 390 CSS-px.** Vis navnekolonnen og præcis tre datakolonner, inklusive en eventuel handlingskolonne. Vælg kolonnerne efter spillerens primære opgave og mål brugen, når standardvalget skal ændres. Trup → Overblik viser rating, værdi og status. Akademiet, Stab og Ønskelisten bruger én af de tre pladser til rækkens primære handling.
- **Giv navnet plads først.** Hold rytter- og holdnavne som profillinks. Lad lange navne bryde ved ordgrænser, og lad eventuelle godkendte mærker følge navnet uden at klemme det. Typen har sin egen kolonne efter P21. Brug eksisterende typografi, cirka 14 px til hovedindholdet som læsbarhedsmål, og behold TASTE-skalaen til sekundær tekst. Højrestil tabulære tal og brug samme formatter som på desktop, også ved store tal og lange enheder.
- **Saml tabelkontrollerne i én titellinje i rammen.** Vis de vigtigste valg, et filterikon til resten, søgning yderst til højre og en kolonneknap med antal synlige kolonner, f.eks. `3/5`. På telefonen åbner knappen kolonnevalget som et ark. Husk valget pr. kolonnesæt, også efter sprogskift. Sortér ved tryk på en sorterbar kolonneoverskrift. Bevar den faste rækkefølge, hvor den er selve indholdet, f.eks. i Rangliste. Mål fra fanernes underkant til kolonneoverskrifternes overkant. Målet efter P21 er én linje på cirka 44 CSS-px ved 390 og 1440 px.
- **Gør alle kolonner tilgængelige.** Åbn Fuld tabel med en neutral kontrol. Hold navneblokken stationær, synkronisér dens rækker med datablokken, og begræns vandret rul til datablokken. Bevar desktoprækkefølgen af kolonner og det aktuelle udsnit og sorteringsvalg ved skift mellem visninger. Vis en diskret indikator, når flere kolonner ligger til højre.
- **Lad siden eje den lodrette rulning.** Behold sideskabelonens padding, og lad tabeloverskriften hæfte i forhold til skærmen. På mobil skal sidste række kunne nås med almindelig siderulning. Standardvisningen skal passe i bredden med læsbart indhold, og Fuld tabel skal holde det vandrette rul inde i datablokken.

## Trykflader og bundområde

- **Mål trykfladerne i CSS-px.** Brug mindst 44 × 44 for interaktive kontroller på mobil, også med grov primær pegeenhed i liggende format. Et lille ikon kan ligge midt i trykfladen. På Rangliste skal holdlinket og sammenligningsfeltet have hver deres trykflade uden overlap.
- **Giv hver handling en synlig indgang.** En eksisterende primær rækkehandling på Transfers skal kunne nås fra mobilens standardvisning. Ved rytterens handlingsmenu er langt tryk en genvej. Et almindeligt tryk på det synlige ikon åbner de samme handlinger.
- **Hold en eksisterende fast bundhandling fri af navigation og systemområde.** Brug layoutets safe-area-insets. Åbn tastaturet, rul til sidste række, og kontrollér, at relevante felter og handlinger stadig kan nås.

## Visuelt bevis

1. Brug samme data, fane og filtertilstand til før/efter i Chromium ved 390 × 844 og 1440 × 900 i lys og mørk. Brug syntetiske data på offentlige billeder, hvor private data ellers ville fremgå.
2. Prøv standardvisningen ved 375 px. Test lange navne, store lokaliserede tal, større tekst, begge sprog og en liste lang nok til at nå den sidste række. Mål faner til kolonneoverskrifter, notér første datarækkes placering, og mål de faktiske trykflader.
3. Prøv kolonnevalg, profilnavigation, rækkens primære handling og Fuld tabel. Kontrollér, at navne og værdier bliver på samme række under vandret rul, og at valg og sortering holder, når standardvisningen gendannes.
4. Kontrollér på en fysisk telefon, når en ændring berører bundnavigation, tastatur eller systemets sikre område. Test især sidste række og den berørte handling i portræt og landskab.
