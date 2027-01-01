# Sidegennemgang 31/12-2026: de ti mest brugte sider mod TASTE

Sag: #8073. Regler: [TASTE.md](../design/TASTE.md) §4 med ejerens grænse på 95 %. Intet i spillet er ændret.

## Kort fortalt

- **Ingen side når 95 %.** Den bedste er Ryttere på computer med 81 %. Den svageste er Auktioner med 44 % på begge skærme.
- **Anbefaling: løft rytterprofilen først.** Den er mest besøgt, og den mangler kun seks ting.
- **Dashboard og løbssiden vejer næsten lige så tungt.** Tager man manglende point gange besøg, ligger de tre tæt. Dashboard venter på det design, der er sat i gang i #3513. Løbssiden bør derfor være nummer to.
- **Den hurtigste gevinst på tværs:** kanten på inaktive chips er for svag på seks sider, og trykflader under 44 px findes på ti af elleve sider.

## Point

Hver side har to tal: computer / telefon. "Endeligt" er tallet, efter at hver uenighed er efterprøvet.

| Side | Endeligt | Min første bedømmelse | Den anden model | Største problem |
|---|---|---|---|---|
| Rytterprofil | **77 % / 76 %** | 64 % / 62 % | 50 % / 42 % | Evnetallene er for svage i mørkt tema, og på telefon fylder toppen hele første skærm. |
| Dashboard | **62 % / 57 %** | 62 % / 57 % | 33 % / 27 % | En stak på 17 kort, hvor det samme løb nævnes tre gange. Det vigtigste ligger ikke øverst. |
| Indbakke | **71 % / 67 %** | 71 % / 70 % | 43 % / 33 % | Pæn og rolig, men kunne tilhøre et hvilket som helst program. Intet viser cykling. |
| Løbssiden | **54 % / 52 %** | 62 % / 61 % | 29 % / 26 % | Efter løbet skal man forbi ruten og to rækker knapper, før man ser en eneste placering på telefon. |
| Mit hold | **63 % / 54 %** | 63 % / 71 % | 46 % / 41 % | Tabellen begynder 335 px nede på computer, og rækkerne er op til 51 px høje. |
| Planlægning (ny) | **76 % / 62 %** | 76 % / 85 % | 52 % / 36 % | Truppen, man skal vælge fra, ligger 1.131 px nede på computer. |
| Træning | **48 % / 58 %** | 52 % / 70 % | 37 % / 38 % | Fem lag af kontroller før den første rytter: 566 px på computer og ingen rytter på første telefonskærm. |
| Auktioner | **44 % / 44 %** | 56 % / 59 % | 29 % / 28 % | Saldo, knapper, faner og filtre skubber budene ned. Kun to auktioner kan ses på en lille telefon. |
| Ryttere | **81 % / 64 %** | 85 % / 68 % | 44 % / 33 % | Telefonen viser kun fire ryttere på en lille skærm, og filternavnene er klippet over. |
| Ønskeliste | **63 % / 54 %** | 63 % / 61 % | 36 % / 26 % | Et stort filterpanel ligger før listen. Første række er 426 px nede på computer. |
| Scouting | **63 % / 61 %** | 74 % / 68 % | 52 % / 48 % | Opgavesiden er en tom kasse med tre linjer hjælp. Spejderen selv står nederst. |

## Hvorfor rytterprofilen først

1. Den er den mest besøgte side (rækkefølge i #8737).
2. Den er kortest fra målet af de tre tunge sider. Der er seks nej: for mange kort på computer, tal og type sat dobbelt, et pil-tegn som ikon, to slags rollemærker, svag kontrast i mørkt og fire små trykflader. Er alle seks rettet, består siden efter mine svar.
3. Toppens retning er allerede valgt (A, 23/11, #8281), men ikke bygget. Rettelserne skal derfor laves sammen med den, ikke for sig. Rettet samme dag: her stod først, at siden ikke ventede på andre sager. Samlet plan står på #8281.

Det taler imod: løbssiden mangler flere point, og problemet efter et løb rammer dem, der vil se et resultat på telefon. Vejer det tungest for dig, bør løbssiden være først.

Foreslået rækkefølge: rytterprofil, løbsside, dashboard (når designet er godkendt), indbakke, mit hold.

## Sådan er det gjort

- Billeder på 390, 768, 1440 og 1920 px i lyst og mørkt, taget i den byggede mock med opdigtede navne. Ingen konto og ingen rigtige data. Billederne ligger privat, ikke her.
- Målt på 1280×900 og 375×667, som spørgsmålene kræver. Tomme sider og dansk tekst er set for sig.
- Point er andelen af ja blandt de relevante spørgsmål. Spørgsmål 2, 7, 8 og 13 tæller dobbelt.
- En anden model fik billeder, regler og målinger, men ikke mine svar. Mine svar var skrevet ned, før jeg læste dens.
- Kan gentages med `node scripts/audit/3112-sidegennemgang.mjs <mappe>`.

**Forbehold**

- **Rettet samme dag:** omdømme stod som en streg, fordi kontakten `rider_reputation_enabled` er slukket i mocken. Den er tændt i spillet ifølge `docs/FEATURE_REGISTRY.yml`. Rytterprofilen gik fra 73 / 71 til 77 / 76, og Mit hold fra 59 til 63 på computer. Rækkefølgen er den samme.
- Menuer og vinduer (spørgsmål 21) er ikke åbnet og tæller ikke med.
- Spring på siden er målt i mocken og kan være anderledes i drift.
- Antal håndlavede knapper er talt i koden og er et loft. Nogle vises kun sjældent.
- Fem sider har ingen guldknap: Indbakke, Løbssiden, Mit hold, Auktioner, Ryttere. Jeg svarer ja, fordi skabelonen tillader neutrale knapper. Læses "præcis ét" helt bogstaveligt, falder de 7 til 9 point. Se forslag 1.

## Fælles fund

| Fund | Hvor | Regel |
|---|---|---|
| Inaktive chips har en kant på 1,2:1 til 1,4:1; kravet er 3:1 | Mit hold, Træning, Planlægning, Auktioner, Ønskeliste, Scouting | Spørgsmål 16b |
| Trykflader under 44 px | Alle undtagen Indbakke | Spørgsmål 20 |
| Små ord i store bogstaver | Dashboard, Mit hold, Løbsside, Træning, Auktioner, Ønskeliste | P9 |
| Manglende værdi som streg eller spørgsmålstegn | Ryttere, Auktioner, Ønskeliste, Scouting | P13 |
| Mærker med 4 px hjørner | Dashboard, Mit hold, Planlægning, Auktioner, Ønskeliste | P3 |
| Siden hopper, mens den indlæses ved 768 px | Mest Ryttere og Planlægning, også Dashboard, Mit hold og Træning | Mål for ro |
| Første besøg på en ny enhed kan vise den gamle tabel | Ryttere m.fl. Set i mocken, ikke efterprøvet i drift | P22 |

## Side for side

### Rytterprofil: 77 % / 76 %

**Største problem:** Evnetallene er for svage i mørkt tema, og på telefon fylder toppen hele første skærm.

**De tre rettelser, der løfter mest**

1. Gør evnetal og dæmpet tekst lysere i mørkt tema (15 steder).
2. Gør toppen kortere på telefon, så faner og de første evner ses med det samme.
3. Ryd toppen op: 85 oven i Sprint, pil-tegnet i Compare og to slags rollemærker.

**Slop, håndlavede dele, trykflader, tekst og spring:** Tre kort med evner i uens højde. Ryttertypen står tre steder. 61 håndlavede knapper og 1 vælger i koden. 4 af 27 trykflader for små. En slået fra-knap mangler navn til skærmlæsere.

| # | Spørgsmål | Computer | Telefon | Bevis |
|---|---|---|---|---|
| 1 | Skabelon | ja | ja | Hero med guldlinje, navn først og faner under. |
| 2 | Data over folden (dobbelt) | ja | ikke relevant | Navn, rating og værdi står over folden. |
| 3 | Højst to kort før 1000 px | nej | ja | Hero og fire kort før 1000 px på computer. |
| 4 | Ingen løse knapper eller intro | ja | ja | Knapperne ligger inde i heroen. |
| 5 | Ægte cykeldata som billede | ja | ja | Edderkoppespind over otte ryttertyper. |
| 6 | Tal rigtigt sat, ingen to gange | nej | nej | Tallet 85 ligger oven i ordet Sprint, og typen står tre steder. |
| 7 | Kun rigtige data (dobbelt) | ja | ja | Feltet med ordet Photo er godkendt i sideskabelonen. |
| 8 | Én guldknap (dobbelt) | ja | ja | Én guldknap: Extend contract. |
| 9 | Ingen pynt, rigtige hjørner | ja | ja | Kun 5 px hjørner og piller. |
| 10 | Kun stregikoner | nej | nej | Compare-knappen bruger et pil-tegn i teksten som ikon. |
| 11 | Fælles mærker og chips | nej | nej | Naturlig rolle er en gul pille, bedste rolle er en grå. |
| 12 | Bebas kun i toppen | ja | ja | Initialer i Bebas er godkendt i sideskabelonen. |
| 14 | Kort tekst uden store bogstaver | ja | ja | Korte ord i almindelig skrift. |
| 16b | Kontrast | nej | nej | 15 tekster er for svage i mørkt, blandt andet evnetallene. |
| 16 | Mørkt tema holder | ja | ja | Fladerne holder orden i mørkt. |
| 18 | Navne er ens link | ja | ja | Hold og næste rytter er ens link. |
| 19 | Ét talformat | ja | ja | Omdømme vises som et ord. Rettet, se forbehold. |
| 20 | 44 px trykflader | ikke relevant | nej | 4 af 27 trykflader er for små, fx potentiale 34×25. |
| 22 | Genkendelig, kun egne dele | ja | ja | Tydeligt Cycling Zone. |
| 17 | Fem sekunder: ægte cykelsport? | ja | ja | Navn, trøje, evner og type føles som cykling. |

### Dashboard: 62 % / 57 %

**Største problem:** En stak på 17 kort, hvor det samme løb nævnes tre gange. Det vigtigste ligger ikke øverst.

**De tre rettelser, der løfter mest**

1. Saml næste løb, holdudtagelse og årsmøde i ét kort øverst med den ene guldknap.
2. Vis højst to kort før 1000 px, og skjul nyhedskort uden nyt. Resten vælges til.
3. Ret de håndlavede detaljer: mørk bjælke, Bebas i små titler, store bogstaver og fem slags mærker.

**Slop, håndlavede dele, trykflader, tekst og spring:** 17 kort i uens højde med huller imellem, guldbjælker i stillingen og stiplede tomme kasser. 18 håndlavede knapper, 1 tabel og 1 vælger i koden. 21 af 42 trykflader for små. Siden hopper mærkbart ved 768 px.

| # | Spørgsmål | Computer | Telefon | Bevis |
|---|---|---|---|---|
| 1 | Skabelon | ja | ja | Fælles sidehoved, 5 px kort og ens luft. Bredden er 1024 px, fordi siden ikke er gennemgået efter breddereglen. |
| 2 | Data over folden (dobbelt) | ja | ikke relevant | Første rigtige tal står 106 px nede på 1280×900. |
| 3 | Højst to kort før 1000 px | nej | nej | Fem kort før 1000 px på computer. Telefonen er 5,1 skærme lang. |
| 4 | Ingen løse knapper eller intro | ja | ja | Ingen løse knapper eller introtekst over kortene. |
| 5 | Ægte cykeldata som billede | ja | ja | Tidsgab og flag i kortet med seneste løb. Kommende løb mangler profil. |
| 6 | Tal rigtigt sat, ingen to gange | nej | nej | Samme løb nævnes tre gange, årsmødet to gange, og pointene i stillingen har ingen enhed. |
| 7 | Kun rigtige data (dobbelt) | ja | ja | Alt indhold kommer fra data. |
| 8 | Én guldknap (dobbelt) | ja | ja | Én guldknap: Set your line-up. |
| 9 | Ingen pynt, rigtige hjørner | nej | nej | Mørk bjælke i venstre side af eget hold i stillingen og enkelte 4 px hjørner. |
| 10 | Kun stregikoner | ja | ja | Kun stregikoner. |
| 11 | Fælles mærker og chips | nej | nej | Active, Winning, New, Poll, Live og Tight har forskellig form og farve. |
| 12 | Bebas kun i toppen | nej | nej | Bebas i karriereøjeblikkenes små titler, ikke kun i en hero. |
| 13 | Tom side: sætning og én knap (dobbelt) | ja | ja | Tomme kort har en sætning og én knap. |
| 14 | Kort tekst uden store bogstaver | nej | nej | FORECAST NEXT SEASON, POLL og NEW står i store bogstaver. |
| 16b | Kontrast | ja | ja | Ingen kontrastfejl målt i lyst og mørkt. |
| 16 | Mørkt tema holder | ja | ja | Kort og tekst holder samme orden i mørkt. |
| 18 | Navne er ens link | nej | nej | Ryttere er link i nogle kort, men uden flag og fast navnecelle i auktionskortet. |
| 19 | Ét talformat | nej | nej | Point skrives som pt, pts og helt uden enhed, og 6120 mangler tusindtal. |
| 20 | 44 px trykflader | ikke relevant | nej | 21 af 42 trykflader er under 44 px, fx See all på 16 px. |
| 22 | Genkendelig, kun egne dele | ja | ja | Genkendelig menu, kort og farver. |
| 17 | Fem sekunder: ægte cykelsport? | nej | nej | Ligner et kontrolpanel af kasser. Næste løbs profil og holdets form mangler. |

### Indbakke: 71 % / 67 %

**Største problem:** Pæn og rolig, men kunne tilhøre et hvilket som helst program. Intet viser cykling.

**De tre rettelser, der løfter mest**

1. Vis flag, trøje eller placering ved den besked, den handler om.
2. Gør rytter- og holdnavne til links, og læg genvejen til handlingen i beskeden.
3. Sæt tiden på samme linje, så seks beskeder kan ses på en lille telefon.

**Slop, håndlavede dele, trykflader, tekst og spring:** Antallet i en samlet besked står to gange. 15 håndlavede knapper i koden. Ingen trykflader for små: den eneste side, der klarer det.

| # | Spørgsmål | Computer | Telefon | Bevis |
|---|---|---|---|---|
| 1 | Skabelon | ja | ja | Smal læseside med fælles sidehoved. |
| 2 | Data over folden (dobbelt) | ja | ikke relevant | Første besked står omkring 210 px nede. |
| 2a | Første række på telefon | ikke relevant | nej | Der er kun plads til fire hele beskeder på en lille telefon. |
| 3 | Højst to kort før 1000 px | ja | ja | Sidehoved, faner og én liste. |
| 4 | Ingen løse knapper eller intro | ja | ja | Handlinger i sidehovedet. |
| 5 | Ægte cykeldata som billede | nej | nej | Kun ikoner. Ingen flag, trøjer eller placeringer. |
| 6 | Tal rigtigt sat, ingen to gange | nej | nej | Antallet i en samlet besked står både i ikonet og efter titlen. |
| 7 | Kun rigtige data (dobbelt) | ja | ja | Alt kommer fra data. |
| 8 | Én guldknap (dobbelt) | ja | ja | Ingen kappes om guldet. |
| 9 | Ingen pynt, rigtige hjørner | ja | ja | Kun 5 px hjørner og piller. |
| 10 | Kun stregikoner | ja | ja | Kun stregikoner. |
| 11 | Fælles mærker og chips | ja | ja | Tælleren og prikken er ens overalt. |
| 12 | Bebas kun i toppen | ja | ja | Ingen Bebas. |
| 13 | Tom side: sætning og én knap (dobbelt) | nej | nej | Knappen Show all vises, selv om alle allerede er valgt. |
| 14 | Kort tekst uden store bogstaver | nej | nej | Fanen My Activity har stort begyndelsesbogstav i andet ord. |
| 16b | Kontrast | ja | ja | Ingen kontrastfejl målt. |
| 16 | Mørkt tema holder | ja | ja | Samme orden i mørkt. |
| 18 | Navne er ens link | nej | nej | Rytter- og holdnavne er almindelig tekst. |
| 19 | Ét talformat | ja | ja | Beløb og tid skrevet ens. |
| 20 | 44 px trykflader | ikke relevant | ja | Ingen af 21 trykflader er for små. |
| 22 | Genkendelig, kun egne dele | ja | ja | Genkendelig. |
| 17 | Fem sekunder: ægte cykelsport? | nej | nej | Pæn og rolig, men kunne være enhver indbakke. |

### Løbssiden: 54 % / 52 %

**Største problem:** Efter løbet skal man forbi ruten og to rækker knapper, før man ser en eneste placering på telefon.

**De tre rettelser, der løfter mest**

1. Vis placeringerne først efter løbet, og fold ruten sammen.
2. Byg resultatet på den fælles tabel med vinderens egen tid, rigtig placering og flag først.
3. Sig hver oplysning om etapen én gang, i almindelig skrift, og fjern sætningen om tal, der kommer senere.

**Slop, håndlavede dele, trykflader, tekst og spring:** Terræn og afslutning står op til tre steder. Mange små ord i store bogstaver, og kasser inde i kort. 64 håndlavede knapper, 9 tabeller og 7 vælgere i koden. 4 af 18 trykflader for små før løbet, 10 af 35 efter. Etapestriben klipper teksten på telefon.

| # | Spørgsmål | Computer | Telefon | Bevis |
|---|---|---|---|---|
| 1 | Skabelon | ja | ja | Bred løbsside med hero og guldlinje. |
| 2 | Data over folden (dobbelt) | ja | ikke relevant | Etapestriben står i heroen, over folden. |
| 3 | Højst to kort før 1000 px | nej | ja | Tre kort før 1000 px på computer. |
| 4 | Ingen løse knapper eller intro | ja | ja | Ingen løse knapper. |
| 5 | Ægte cykeldata som billede | ja | ja | Rigtig etapeprofil, stigninger og stribe. |
| 6 | Tal rigtigt sat, ingen to gange | nej | nej | Flat og Bunch sprint står både i hero og kort, og terrænet også i striben. |
| 7 | Kun rigtige data (dobbelt) | nej | nej | Teksten siger, at tallene kommer med den rigtige etapeprofil. Det er et løfte. |
| 8 | Én guldknap (dobbelt) | ja | ja | Ingen kappes om guldet. |
| 9 | Ingen pynt, rigtige hjørner | ja | ja | Kun tilladte hjørner; 2 px er små farvefelter. |
| 10 | Kun stregikoner | ja | ja | Kun stregikoner. |
| 11 | Fælles mærker og chips | ja | ja | Mærkerne er grå og ens. |
| 12 | Bebas kun i toppen | ja | ja | Bebas kun i løbets navn. |
| 13 | Tom side: sætning og én knap (dobbelt) | nej | nej | Your riders har en besked, men ingen knap. |
| 14 | Kort tekst uden store bogstaver | nej | nej | TERRAIN, FINISH, DECIDES IT og ON THE ROAD står i store bogstaver. |
| 16b | Kontrast | ja | ja | Ingen kontrastfejl målt. |
| 16 | Mørkt tema holder | ja | ja | Profilen holder i mørkt. |
| 18 | Navne er ens link | nej | nej | Rytteren står uden flag i holdkortet, og flaget står efter ikonet i resultatet. |
| 19 | Ét talformat | nej | nej | Vinderen får +0:00, og placeringen skrives #2. |
| 20 | 44 px trykflader | ikke relevant | nej | 4 af 18 trykflader er for små, og 10 af 35 efter løbet. |
| 22 | Genkendelig, kun egne dele | nej | nej | Holdvalget i resultatet er en rå browservælger, ikke vores egen. |
| 23 | Tabellens kontroller | nej | nej | I resultatet ligger søgning, holdvalg og My team uden for tabellens ramme. |
| 23b | Den fælles tabel | nej | nej | Resultattabellen er håndlavet med egne overskrifter. |
| 17 | Fem sekunder: ægte cykelsport? | ja | ja | Profilen og stigningerne gør det til cykelsport med det samme. |

### Mit hold: 63 % / 54 %

**Største problem:** Tabellen begynder 335 px nede på computer, og rækkerne er op til 51 px høje.

**De tre rettelser, der løfter mest**

1. Flyt linjerne om auktioner, ledige pladser og kontrakter ind i titellinjen, så første række ligger under 250 px.
2. Hold hver række på én linje (33 px) ved at korte kontrakt, rolle og salgsknap.
3. Vis form, friskhed og næste løb i standardvisningen.

**Slop, håndlavede dele, trykflader, tekst og spring:** Antallet af ryttere står fire steder. EXP og 35+ er små mærker i store bogstaver. 16 håndlavede knapper og 3 tabeller i koden. 52 af 78 trykflader for små. Sumlinjen bryder ved 1440 px og mister summer ved 768 px.

| # | Spørgsmål | Computer | Telefon | Bevis |
|---|---|---|---|---|
| 1 | Skabelon | ja | ja | Bred tabelside med fælles sidehoved og faner. |
| 2 | Data over folden (dobbelt) | nej | ikke relevant | Første række står 335 px nede på 1280×900; grænsen er 250. |
| 2a | Første række på telefon | ikke relevant | nej | Første række står 298 px under titlen, og 5 hele rækker kan ses. |
| 3 | Højst to kort før 1000 px | ja | ja | Sidehoved, faner og én tabel. |
| 4 | Ingen løse knapper eller intro | nej | nej | Linjerne med ryttere på auktion og ledige pladser ligger løst om fanerne. |
| 5 | Ægte cykeldata som billede | ja | ja | Flag og farvede evnetal. |
| 6 | Tal rigtigt sat, ingen to gange | nej | nej | Antallet 24 står i titellinjen, fanen, sumlinjen og under tabellen. |
| 7 | Kun rigtige data (dobbelt) | ja | ja | Alt kommer fra data. |
| 7a | Sortering og navn som link | ja | nej | Status kan ikke sorteres på telefon. |
| 8 | Én guldknap (dobbelt) | ja | ja | Ingen kappes om guldet; siden har ingen naturlig hovedhandling. |
| 9 | Ingen pynt, rigtige hjørner | nej | nej | Mærker i tabellen har 4 px hjørner, ikke 5 px eller pille. |
| 10 | Kun stregikoner | ja | ja | Kun stregikoner. |
| 11 | Fælles mærker og chips | ja | ja | EXP og 35+ har samme form. |
| 12 | Bebas kun i toppen | ja | ja | Ingen Bebas på siden. |
| 13 | Tom side: sætning og én knap (dobbelt) | nej | nej | Den tomme trup har to knapper, ikke én. |
| 14 | Kort tekst uden store bogstaver | nej | nej | EXP står i store bogstaver. |
| 15 | 375 px: navn og tre kolonner | ikke relevant | ja | Navn, rating, værdi og status uden vandret rul, neutral Full table. |
| 16b | Kontrast | ja | nej | Kanten på inaktive chips måler 1,2:1 i lyst og 1,4:1 i mørkt; kravet er 3:1. |
| 16 | Mørkt tema holder | ja | ja | Samme orden i mørkt. |
| 18 | Navne er ens link | ja | nej | Flaget står under navnet på telefon, men før navnet alle andre steder. |
| 19 | Ét talformat | ja | ja | Omdømme vises som et ord. Rettet, se forbehold. |
| 20 | 44 px trykflader | ikke relevant | nej | 52 af 78 trykflader er for små; sorteringen er 24 px høj. |
| 22 | Genkendelig, kun egne dele | ja | ja | Fælles tabel og faner. |
| 23 | Tabellens kontroller | ja | nej | På telefon ligger chips over rammen i stedet for i den. |
| 23b | Den fælles tabel | nej | ja | Rækkerne er 42-51 px mod 33 px, fordi kontrakt, rolle og salgsknap bryder. |
| 17 | Fem sekunder: ægte cykelsport? | nej | nej | Tæt på en regnskabsliste. Form, dagsform og næste løb mangler. |

### Planlægning (ny): 76 % / 62 %

**Største problem:** Truppen, man skal vælge fra, ligger 1.131 px nede på computer.

**De tre rettelser, der løfter mest**

1. Læg truppen lige under det valgte løb, og fold profilen sammen.
2. Saml løbsskift og handlinger i én række på telefon, og giv tabellen luft til kanten.
3. Brug den fælles tabel, og giv sorteringen 44 px at trykke på.

**Slop, håndlavede dele, trykflader, tekst og spring:** Sorte firkanter som ikon. Manglende ryttere nævnes fire steder. 97 håndlavede knapper, 8 tabeller og 4 vælgere i koden. 31 af 80 trykflader for små. Gemmeknappen dækker rækker på telefon.

| # | Spørgsmål | Computer | Telefon | Bevis |
|---|---|---|---|---|
| 1 | Skabelon | ja | ja | Bred side med fælles sidehoved. |
| 2 | Data over folden (dobbelt) | ja | ikke relevant | Ugetavlen med løb står 160 px nede. |
| 2a | Første række på telefon | ikke relevant | nej | Første rytter står 597 px under titlen. |
| 3 | Højst to kort før 1000 px | nej | ja | Fire kort før 1000 px på computer. |
| 4 | Ingen løse knapper eller intro | ja | nej | To rækker knapper og endnu et skift før løbet på telefon. |
| 5 | Ægte cykeldata som billede | ja | ja | Etapeprofil og ugetavle. |
| 6 | Tal rigtigt sat, ingen to gange | nej | nej | 6 of 6 picked står både over og under truppen på telefon. |
| 7 | Kun rigtige data (dobbelt) | ja | ja | Alt kommer fra data. |
| 7a | Sortering og navn som link | ja | ja | Kolonnerne kan sorteres. |
| 8 | Én guldknap (dobbelt) | ja | ja | Én guldknap: Save squad. |
| 9 | Ingen pynt, rigtige hjørner | ja | nej | Mærket U23 har 4 px hjørner på telefon. |
| 10 | Kun stregikoner | nej | ja | Sorte firkanter bruges som ikon på Week board og Race list. |
| 11 | Fælles mærker og chips | nej | nej | Injured og U23 har hver sin form og kant. |
| 12 | Bebas kun i toppen | ja | ja | Ingen Bebas. |
| 14 | Kort tekst uden store bogstaver | ja | ja | Korte ord i almindelig skrift. |
| 15 | 375 px: navn og tre kolonner | ikke relevant | nej | Der er ingen vej til Fuld tabel på telefon. |
| 16b | Kontrast | nej | nej | Inaktive chipkanter er for svage, og tre tekster er for svage i lyst. |
| 16 | Mørkt tema holder | ja | ja | Samme orden i mørkt. |
| 18 | Navne er ens link | ja | nej | U23 står under rollefeltet, væk fra navnet. |
| 19 | Ét talformat | ja | ja | Tal og datoer skrevet ens. |
| 20 | 44 px trykflader | ikke relevant | nej | 31 af 80 trykflader er for små; sorteringen er 15 px høj. |
| 22 | Genkendelig, kun egne dele | ja | ja | Genkendelig. |
| 23 | Tabellens kontroller | ja | ja | Kolonneknap i rammen på computer, chips på telefon. |
| 23b | Den fælles tabel | nej | nej | Egen tabel, ikke den fælles, med 41 px rækker. |
| 17 | Fem sekunder: ægte cykelsport? | ja | ja | Uge, profil og udtagelse samlet er ægte holdledelse. |

### Træning: 48 % / 58 %

**Største problem:** Fem lag af kontroller før den første rytter: 566 px på computer og ingen rytter på første telefonskærm.

**De tre rettelser, der løfter mest**

1. Saml dagens valg, holdvalg og træthedsgrænse i én linje.
2. Vis rytterne som korte rækker på telefon, med detaljer ved tryk.
3. Brug den fælles tabel: ingen dobbeltpile, navn på én linje, og hold det vandrette rul inde i rammen.

**Slop, håndlavede dele, trykflader, tekst og spring:** Kolonner i store bogstaver med dobbeltpil i hver. 102 håndlavede knapper, 5 tabeller og 22 vælgere i koden, flest af alle sider. 28 af 229 trykflader for små. Ved 768 px løber siden 595 px ud over kanten. Train now er guld, selv om dagen er trænet.

| # | Spørgsmål | Computer | Telefon | Bevis |
|---|---|---|---|---|
| 1 | Skabelon | ja | ja | Bred tabelside med fælles sidehoved og faner. |
| 2 | Data over folden (dobbelt) | nej | ikke relevant | Første række står 566 px nede; grænsen er 250. |
| 2a | Første række på telefon | ikke relevant | nej | Ingen rytter kan ses uden at rulle på telefon. |
| 3 | Højst to kort før 1000 px | ja | ja | Sidehoved, faner, ét kort og tabellen. |
| 4 | Ingen løse knapper eller intro | nej | nej | Forklaring om låsning, dagens tal og træthedsgrænse ligger løst før tabellen. |
| 5 | Ægte cykeldata som billede | ja | ja | Ugestribe med løb samt farvet form. |
| 6 | Tal rigtigt sat, ingen to gange | nej | ja | Form og træthed er venstrestillede på computer. |
| 7 | Kun rigtige data (dobbelt) | ja | ja | Alt kommer fra data. |
| 7a | Sortering og navn som link | nej | ikke relevant | Telefonen er en liste med sorteringsvalg, ikke en tabel. |
| 8 | Én guldknap (dobbelt) | ja | ja | Én guldknap: Train now. |
| 9 | Ingen pynt, rigtige hjørner | ja | ja | Kun 5 px hjørner. |
| 10 | Kun stregikoner | ja | ja | Kun stregikoner. |
| 11 | Fælles mærker og chips | nej | ja | Ryttertypen er en gul pille på hver række, selv om den ikke er en status. |
| 12 | Bebas kun i toppen | ja | ja | Ingen Bebas. |
| 13 | Tom side: sætning og én knap (dobbelt) | nej | nej | No riders on your squad yet har ingen knap. |
| 14 | Kort tekst uden store bogstaver | nej | nej | Tabellens overskrifter står i store bogstaver, og Only this day følges af Only today. |
| 15 | 375 px: navn og tre kolonner | ikke relevant | ja | Egen telefonform uden vandret rul. |
| 16b | Kontrast | nej | nej | Kanten på inaktive dage måler 1,2:1; kravet er 3:1. |
| 16 | Mørkt tema holder | ja | ja | Samme orden i mørkt. |
| 18 | Navne er ens link | nej | nej | Rytterens navn i Only this day er ikke et link. |
| 19 | Ét talformat | ja | ja | Hele tal skrevet ens. |
| 20 | 44 px trykflader | ikke relevant | nej | 28 af 229 trykflader er for små; navnet er 17 px højt. |
| 22 | Genkendelig, kun egne dele | ja | nej | Sorteringen på telefon er en rå browservælger. |
| 23 | Tabellens kontroller | nej | nej | Kontrollerne fylder to linjer på computer og fem på telefon, uden kolonneknap. |
| 23b | Den fælles tabel | nej | ikke relevant | Egen tabel med dobbeltpile i alle kolonner; ved 768 px er den 595 px for bred. |
| 17 | Fem sekunder: ægte cykelsport? | nej | nej | En formular i 24 rækker. Man ser ikke, hvad træningen gør ved formen. |

### Auktioner: 44 % / 44 %

**Største problem:** Saldo, knapper, faner og filtre skubber budene ned. Kun to auktioner kan ses på en lille telefon.

**De tre rettelser, der løfter mest**

1. Lad saldoen stå ét sted, og flyt Live bids ind i en fane.
2. Giv telefonen lave rækker med navn, bud og tid, og en flere-knap på 44 px.
3. Brug det fælles mærke til fører, overbudt og sælger, og skriv budfeltet med tusindtal.

**Slop, håndlavede dele, trykflader, tekst og spring:** Saldoen står to gange, og Riders now 0, 0 recent bids siger intet. Store bogstaver i status. 37 håndlavede knapper i koden. 21 af 37 trykflader for små. Navn og alder støder sammen på telefon.

| # | Spørgsmål | Computer | Telefon | Bevis |
|---|---|---|---|---|
| 1 | Skabelon | nej | nej | Sidehovedet har et ekstra stort beløb og to linjer mere end skabelonen. |
| 2 | Data over folden (dobbelt) | nej | ikke relevant | Første række står 298 px nede; grænsen er 250. |
| 2a | Første række på telefon | ikke relevant | nej | Første række står 377 px under titlen, og 2 rækker kan ses. |
| 3 | Højst to kort før 1000 px | ja | ja | Sidehoved, faner og én tabel. |
| 4 | Ingen løse knapper eller intro | ja | ja | Knapperne hører til sidehovedet. |
| 5 | Ægte cykeldata som billede | ja | ja | Flag og farvede tal. |
| 6 | Tal rigtigt sat, ingen to gange | nej | nej | Antallet står i fanen og igen under tabellen; saldoen står også to gange på computer. |
| 7 | Kun rigtige data (dobbelt) | ja | ja | Alt kommer fra data. |
| 7a | Sortering og navn som link | nej | nej | Mærker (computer) og nation (telefon) kan ikke sorteres. |
| 8 | Én guldknap (dobbelt) | ja | ja | Ingen kappes om guldet; hvert bud har sin egen knap. |
| 9 | Ingen pynt, rigtige hjørner | nej | nej | Mærker har 4 px hjørner. |
| 10 | Kun stregikoner | ja | ja | Kun stregikoner. |
| 11 | Fælles mærker og chips | nej | nej | YOU LEAD, OUTBID og SELLER er løs tekst uden det fælles mærke. |
| 12 | Bebas kun i toppen | ja | ja | Ingen Bebas. |
| 13 | Tom side: sætning og én knap (dobbelt) | nej | nej | No activity yet on your auctions har ingen knap. |
| 14 | Kort tekst uden store bogstaver | nej | nej | SELLER, OUTBID og LIVE BIDS står i store bogstaver. |
| 15 | 375 px: navn og tre kolonner | ikke relevant | nej | Tabellen er 4 px for bred ved 375 px. |
| 16b | Kontrast | nej | nej | Kanten på inaktive filterknapper måler 1,3:1; kravet er 3:1. |
| 16 | Mørkt tema holder | ja | ja | Grøn og rød holder i mørkt. |
| 18 | Navne er ens link | nej | nej | Sælgerens holdnavn er ikke et link på computer; navn og alder støder sammen på telefon. |
| 19 | Ét talformat | nej | nej | Ukendt potentiale er et spørgsmålstegn; budfeltet mangler tusindtal. |
| 20 | 44 px trykflader | ikke relevant | nej | 21 af 37 trykflader er for små; flere-knappen er 32 px bred. |
| 22 | Genkendelig, kun egne dele | ja | ja | Fælles tabel. |
| 23 | Tabellens kontroller | nej | ja | Tre filterknapper står som chips på computer. |
| 23b | Den fælles tabel | ja | ikke relevant | Fælles tabel med 33 px rækker. Telefonen har med vilje den gamle. |
| 17 | Fem sekunder: ægte cykelsport? | nej | nej | En markedsliste. Intet siger, hvad rytteren kan bruges til på mit hold. |

### Ryttere: 81 % / 64 %

**Største problem:** Telefonen viser kun fire ryttere på en lille skærm, og filternavnene er klippet over.

**De tre rettelser, der løfter mest**

1. Saml Show stats, Watchlist og gemte filtre i én række med Filtre N på telefon.
2. Gør telefonens rækker lavere, og giv navnet plads før mærkerne.
3. Skriv ukendt potentiale som en kort grund.

**Slop, håndlavede dele, trykflader, tekst og spring:** Computeren er den bedste tabel i spillet. 31 håndlavede knapper i koden. 92 af 124 trykflader for små. Filternavne klippes på både engelsk og dansk. Størst spring af alle sider ved 768 px.

| # | Spørgsmål | Computer | Telefon | Bevis |
|---|---|---|---|---|
| 1 | Skabelon | ja | ja | Bred tabelside med fælles sidehoved. |
| 2 | Data over folden (dobbelt) | ja | ikke relevant | Første række står 234 px nede, og 20 rækker kan ses. |
| 2a | Første række på telefon | ikke relevant | nej | Første række står 251 px under titlen, og 4 rækker kan ses. |
| 3 | Højst to kort før 1000 px | ja | ja | Sidehoved og én tabel. |
| 4 | Ingen løse knapper eller intro | ja | ja | Knapperne hører til sidehovedet. |
| 5 | Ægte cykeldata som billede | ja | ja | Flag, trøjer og farvede evnetal. |
| 6 | Tal rigtigt sat, ingen to gange | nej | nej | Potentiale er venstrestillet og blander tal, spørgsmålstegn og tekst. |
| 7 | Kun rigtige data (dobbelt) | ja | ja | Alt kommer fra data. |
| 7a | Sortering og navn som link | ja | ja | Alle datakolonner kan sorteres. |
| 8 | Én guldknap (dobbelt) | ja | ja | Ingen kappes om guldet; siden er et opslag. |
| 9 | Ingen pynt, rigtige hjørner | ja | ja | Kun 5 px hjørner. |
| 10 | Kun stregikoner | ja | ja | Kun stregikoner. |
| 11 | Fælles mærker og chips | nej | nej | Gemte filtre er en kantet knap, ikke en chip. |
| 12 | Bebas kun i toppen | ja | ja | Ingen Bebas. |
| 13 | Tom side: sætning og én knap (dobbelt) | ja | ja | No riders match your filters med én knap. |
| 14 | Kort tekst uden store bogstaver | nej | nej | Rider Database og My Watchlist har stort begyndelsesbogstav i andet ord. |
| 15 | 375 px: navn og tre kolonner | ikke relevant | ja | Navn og tre tal uden vandret rul. |
| 16b | Kontrast | ja | ja | Ingen kontrastfejl målt. |
| 16 | Mørkt tema holder | ja | ja | Samme orden i mørkt. |
| 18 | Navne er ens link | ja | nej | Telefonen forkorter fornavnet, og ét navn deles på to linjer på grund af mærkerne. |
| 19 | Ét talformat | nej | nej | Popularitet er en streg, og ukendt potentiale er et spørgsmålstegn. |
| 20 | 44 px trykflader | ikke relevant | nej | 92 af 124 trykflader er for små. |
| 22 | Genkendelig, kun egne dele | ja | ja | Fælles tabel. |
| 23 | Tabellens kontroller | nej | nej | Gemte filtre tager en ekstra linje på computer. Filternavne klippes på telefon. |
| 23a | Rytterlisten på telefon | ikke relevant | nej | Rækken med Filtre N mangler, og to knapper ligger uden for titellinjen. |
| 23b | Den fælles tabel | ja | ikke relevant | Fælles tabel med 33 px rækker. Telefonen har med vilje den gamle. |
| 17 | Fem sekunder: ægte cykelsport? | ja | nej | Computeren er tæt og fuld af evnetal. Telefonen viser alder og knapper. |

### Ønskeliste: 63 % / 54 %

**Største problem:** Et stort filterpanel ligger før listen. Første række er 426 px nede på computer.

**De tre rettelser, der løfter mest**

1. Flyt filtrene ind i tabellens ramme, som på Ryttere.
2. Giv navnet plads på telefon, og fjern guld fra værdierne og den tomme handlingskolonne.
3. Vis, hvad der er sket siden sidst: ny pris, på auktion, nyt hold.

**Slop, håndlavede dele, trykflader, tekst og spring:** Samme auktion vises med to mærker. Tal i guld på telefon. 20 håndlavede knapper og 1 tabel i koden. 22 af 59 trykflader for små. Navne klippes til få bogstaver. Den tomme side er til gengæld den bedste i spillet.

| # | Spørgsmål | Computer | Telefon | Bevis |
|---|---|---|---|---|
| 1 | Skabelon | ja | ja | Bred tabelside med fælles sidehoved. |
| 2 | Data over folden (dobbelt) | nej | ikke relevant | Første række står 426 px nede; grænsen er 250. |
| 2a | Første række på telefon | ikke relevant | nej | Første række står 347 px under titlen, og 2 rækker kan ses. |
| 3 | Højst to kort før 1000 px | ja | ja | Filter og én tabel. |
| 4 | Ingen løse knapper eller intro | ja | nej | Chips og Fuld tabel ligger løst over rammen på telefon. |
| 5 | Ægte cykeldata som billede | ja | ja | Flag, trøjer og farvede evnetal. |
| 6 | Tal rigtigt sat, ingen to gange | nej | ja | Potentiale er venstrestillet på computer. |
| 7 | Kun rigtige data (dobbelt) | ja | ja | Alt kommer fra data. |
| 7a | Sortering og navn som link | nej | ja | Noten kan ikke sorteres på computer. |
| 8 | Én guldknap (dobbelt) | ja | nej | Alle værdier står i guld på telefon ved siden af guldknappen. |
| 9 | Ingen pynt, rigtige hjørner | nej | nej | Mærker har 4 px hjørner. |
| 10 | Kun stregikoner | ja | ja | Kun stregikoner. |
| 11 | Fælles mærker og chips | nej | nej | Samme auktion vises både som AUC og IN AUCTION. |
| 12 | Bebas kun i toppen | ja | ja | Ingen Bebas. |
| 13 | Tom side: sætning og én knap (dobbelt) | ja | ja | En sætning og én knap. |
| 14 | Kort tekst uden store bogstaver | nej | nej | FILTER, STAT FILTERS og IN AUCTION står i store bogstaver. |
| 15 | 375 px: navn og tre kolonner | ikke relevant | ja | Navn, rating, værdi og handling uden vandret rul. |
| 16b | Kontrast | ja | nej | Kanten på inaktive chips måler 1,2:1; kravet er 3:1. |
| 16 | Mørkt tema holder | ja | ja | Samme orden i mørkt. |
| 18 | Navne er ens link | ja | nej | Navne klippes til få bogstaver, når rytteren har mærker. |
| 19 | Ét talformat | nej | nej | Ukendt potentiale er et spørgsmålstegn, og tomme felter viser en streg. |
| 20 | 44 px trykflader | ikke relevant | nej | 22 af 59 trykflader er for små. |
| 22 | Genkendelig, kun egne dele | ja | ja | Fælles tabel. |
| 23 | Tabellens kontroller | nej | nej | Filtrene ligger uden for tabellens ramme. |
| 23b | Den fælles tabel | ja | ja | Fælles tabel med 33 px rækker på computer. |
| 17 | Fem sekunder: ægte cykelsport? | nej | nej | Man ser ikke, hvad der er sket med rytterne siden sidst. |

### Scouting: 63 % / 61 %

**Største problem:** Opgavesiden er en tom kasse med tre linjer hjælp. Spejderen selv står nederst.

**De tre rettelser, der løfter mest**

1. Vis spejderen, hans kapacitet og kø øverst.
2. Vis seneste fund på samme side i stedet for bag en fane.
3. Læg rapporterne i den fælles tabel med tre kolonner på telefon.

**Slop, håndlavede dele, trykflader, tekst og spring:** Start mission står to gange, stiplet kasse midt på siden og hjælpetekst under. 9 håndlavede knapper i koden. 10 af 27 trykflader for små i rapporterne. Bredden passer ikke til nogen skabelon.

| # | Spørgsmål | Computer | Telefon | Bevis |
|---|---|---|---|---|
| 1 | Skabelon | nej | ja | Bredden 1088 px passer ikke til nogen af skabelonerne. |
| 2 | Data over folden (dobbelt) | nej | ikke relevant | Rapporternes første række står 253 px nede, og spejderens status 384 px nede. |
| 2a | Første række på telefon | ikke relevant | nej | Rapporternes første række står 367 px under titlen. |
| 3 | Højst to kort før 1000 px | ja | ja | Sidehoved, faner og ét kort. |
| 4 | Ingen løse knapper eller intro | ja | ja | Kun den ene hovedknap. |
| 5 | Ægte cykeldata som billede | ja | ja | Rapporterne viser flag og trøjer. |
| 6 | Tal rigtigt sat, ingen to gange | nej | nej | Spejderens kapacitet står to gange. |
| 7 | Kun rigtige data (dobbelt) | ja | ja | Alt kommer fra data. |
| 7a | Sortering og navn som link | ja | ja | Alle otte kolonner i rapporterne kan sorteres. |
| 8 | Én guldknap (dobbelt) | ja | ja | Én guldknap: Start mission. |
| 9 | Ingen pynt, rigtige hjørner | ja | ja | Kun 5 px hjørner. |
| 10 | Kun stregikoner | ja | ja | Kun stregikoner. |
| 11 | Fælles mærker og chips | nej | nej | Best match er løs guldtekst uden mærke. |
| 12 | Bebas kun i toppen | ja | ja | Ingen Bebas. |
| 13 | Tom side: sætning og én knap (dobbelt) | ja | ja | En sætning og én knap. |
| 14 | Kort tekst uden store bogstaver | nej | nej | Flere linjer hjælpetekst under kort og tabel. |
| 15 | 375 px: navn og tre kolonner | ikke relevant | nej | Rapporterne viser navn og kun to kolonner på telefon. |
| 16b | Kontrast | ja | nej | Kanten på inaktive chips måler 1,2:1; kravet er 3:1. |
| 16 | Mørkt tema holder | ja | ja | Samme orden i mørkt. |
| 18 | Navne er ens link | ja | ja | Navne er ens link. |
| 19 | Ét talformat | nej | nej | Ukendt potentiale er et spørgsmålstegn. |
| 20 | 44 px trykflader | ikke relevant | nej | 1 af 9 trykflader er for lille, og 10 af 27 i rapporterne. |
| 22 | Genkendelig, kun egne dele | ja | ja | Genkendelig. |
| 23 | Tabellens kontroller | nej | nej | Rapporterne mangler kolonneknap på computer; chips ligger over rammen på telefon. |
| 23b | Den fælles tabel | nej | nej | Rapporterne bruger ikke den nye fælles tabel. |
| 17 | Fem sekunder: ægte cykelsport? | nej | nej | En tom kasse. Ingen spejder, intet kort og ingen fund at glæde sig til. |

## Planlægning: ny mod gammel

Den gamle side er kun set kort og har ikke fået point. I mocken havde den kun én rytter.

- **Bedre i den nye:** ugen, løbets profil og truppen hører sammen, og man kan sortere truppen.
- **Dårligere i den nye:** man skal længere ned for at vælge ryttere. Truppen begynder 1.131 px nede mod cirka 430 px i den gamle. På telefon kan ingen hel rytterrække ses på første skærm.
- **Dårligt i begge:** for små trykflader og gentaget hjælpetekst. Den gamle har også tomme tabeller i løbskortene og knapper på 22×14 px til at skifte løb.

Den nye bør ikke blive standard, før truppen er flyttet op.

## Uenigheder

De to bedømmelser var forskellige i 120 svar. Hvert er efterprøvet med billede, måling eller regeltekst: den anden model fik ret i 30, 8 blev delt, og jeg holdt fast i 82.

Den anden model svarede ofte nej eller "ikke relevant", når den manglede bevis. Derfor er dens tal lavere. Den fandt til gengæld den svage chipkant, som jeg havde overset. Jeg rettede også tre af mine egne svar på rytterprofilen: feltet med ordet Photo og initialerne er godkendt i skabelonen, og pil-tegnet i Compare er en fejl, ingen af os havde talt.

| Side | # | Jeg | Den anden | Afgørelse |
|---|---|---|---|---|
| Rytterprofil | 1 | ja / ja | nej / nej | Fastholdt. Bredde, top og faner følger skabelonen. |
| Rytterprofil | 7 | nej / nej | - / - | Delt. Feltet med ordet Photo er godkendt i sideskabelonen. |
| Rytterprofil | 9 | ja / ja | nej / nej | Fastholdt. 2 px er et lille farvefelt. |
| Rytterprofil | 14 | ja / ja | nej / nej | Fastholdt. Teksterne er korte. Stregen er talt under talformat. |
| Rytterprofil | 18 | ja / ja | nej / nej | Fastholdt. Målt: hold og ryttere er link. |
| Rytterprofil | 17 | ja / ja | ja / nej | Fastholdt. Et skøn. Begge svar kan forsvares. |
| Dashboard | 1 | ja / ja | nej / nej | Fastholdt. Skabelonen følges. Afvigelsen er talt under et andet spørgsmål. |
| Dashboard | 2a | - / - | - / nej | Fastholdt. Siden er ikke en liste. |
| Dashboard | 7 | ja / ja | - / - | Fastholdt. Teksterne er gennemsøgt: ingen løfter på siden. |
| Dashboard | 13 | ja / ja | nej / nej | Fastholdt. Sætning og én knap. Formen er godkendt 22/12. |
| Dashboard | 16b | ja / ja | - / - | Fastholdt. Tekst er målt uden fejl, og siden har ingen inaktive chips. |
| Dashboard | 16 | ja / ja | nej / ja | Fastholdt. Fladerne kan skelnes i mørkt. |
| Dashboard | 21 | - / - | - / nej | Fastholdt. Menuer og vinduer blev ikke åbnet i denne gennemgang. |
| Dashboard | 22 | ja / ja | nej / nej | Fastholdt. Målt: vælgerne er vores egen komponent. |
| Indbakke | 2a | - / - | - / nej | Den anden havde ret. Der er kun plads til fire hele beskeder på en lille telefon. |
| Indbakke | 7 | ja / ja | - / - | Fastholdt. Teksterne er gennemsøgt: ingen løfter på siden. |
| Indbakke | 8 | ja / ja | nej / nej | Fastholdt. Intet andet guld konkurrerer. Skabelonen tillader to neutrale knapper. |
| Indbakke | 9 | ja / ja | ja / nej | Fastholdt. 4 px hører til bundmenuen, og 2 px er små farvefelter. |
| Indbakke | 11 | ja / ja | nej / nej | Fastholdt. Prikken betyder ulæst alle steder. |
| Indbakke | 16b | ja / ja | - / - | Fastholdt. Tekst er målt uden fejl, og siden har ingen inaktive chips. |
| Indbakke | 19 | ja / ja | nej / nej | Fastholdt. Teksten kom fra mine prøvedata. |
| Indbakke | 22 | ja / ja | nej / nej | Fastholdt. Målt: vælgerne er vores egen komponent. |
| Løbssiden | 1 | ja / ja | nej / nej | Fastholdt. Skabelonen følges. Afvigelsen er talt under et andet spørgsmål. |
| Løbssiden | 2 | ja / - | ja / nej | Fastholdt. Spørgsmålet gælder kun 1280×900. |
| Løbssiden | 2a | - / - | - / nej | Fastholdt. Siden er ikke en liste. |
| Løbssiden | 4 | ja / ja | nej / nej | Fastholdt. Skiftet mellem fortælling og resultat er sidens egen kontrol. |
| Løbssiden | 7 | nej / nej | - / - | Fastholdt. Sætningen om tal, der kommer senere, står på siden. |
| Løbssiden | 8 | ja / ja | nej / nej | Fastholdt. Intet andet guld konkurrerer. Skabelonen tillader to neutrale knapper. |
| Løbssiden | 9 | ja / ja | nej / nej | Fastholdt. 4 px hører til bundmenuen, og 2 px er små farvefelter. |
| Løbssiden | 11 | ja / ja | nej / nej | Fastholdt. De store bogstaver er talt under tekst. |
| Løbssiden | 13 | - / - | nej / - | Delt. Your riders har en besked, men ingen knap. |
| Løbssiden | 16b | ja / ja | nej / nej | Fastholdt. Tekst er målt uden fejl, og siden har ingen inaktive chips. |
| Løbssiden | 21 | - / - | - / nej | Fastholdt. Menuer og vinduer blev ikke åbnet i denne gennemgang. |
| Løbssiden | 22 | ja / ja | nej / nej | Den anden havde ret. Holdvalget i resultatet er en rå browservælger, ikke vores egen. |
| Løbssiden | 23 | nej / nej | nej / - | Fastholdt. Set på billedet af det kørte løb. |
| Løbssiden | 23b | nej / nej | nej / - | Fastholdt. Set på billedet af det kørte løb. |
| Mit hold | 6 | nej / ja | nej / nej | Den anden havde ret. Antallet 24 står i titellinjen, fanen, sumlinjen og under tabellen. |
| Mit hold | 7 | ja / ja | - / - | Fastholdt. Teksterne er gennemsøgt: ingen løfter på siden. |
| Mit hold | 7a | ja / ja | nej / ja | Delt. Status kan ikke sorteres på telefon. |
| Mit hold | 8 | ja / ja | nej / nej | Fastholdt. Intet andet guld konkurrerer. Skabelonen tillader to neutrale knapper. |
| Mit hold | 14 | ja / ja | nej / nej | Den anden havde ret. EXP står i store bogstaver. |
| Mit hold | 16b | ja / ja | - / nej | Delt. Kanten på inaktive chips måler 1,2:1 i lyst og 1,4:1 i mørkt; kravet er 3:1. |
| Mit hold | 18 | ja / ja | ja / nej | Den anden havde ret. Flaget står under navnet på telefon, men før navnet alle andre steder. |
| Mit hold | 21 | - / - | - / nej | Fastholdt. Menuer og vinduer blev ikke åbnet i denne gennemgang. |
| Mit hold | 23b | nej / ja | nej / nej | Fastholdt. Før- og efterbillede hører til en ændring, ikke til en gennemgang. |
| Mit hold | 17 | nej / nej | ja / nej | Fastholdt. Et skøn. Begge svar kan forsvares. |
| Planlægning (ny) | 1 | ja / ja | nej / nej | Fastholdt. Skabelonen følges. Afvigelsen er talt under et andet spørgsmål. |
| Planlægning (ny) | 6 | nej / ja | nej / nej | Den anden havde ret. 6 of 6 picked står både over og under truppen på telefon. |
| Planlægning (ny) | 7 | ja / ja | - / - | Fastholdt. Teksterne er gennemsøgt: ingen løfter på siden. |
| Planlægning (ny) | 7a | ja / ja | nej / ja | Fastholdt. Målt: alle datakolonner kan sorteres. |
| Planlægning (ny) | 9 | ja / ja | nej / nej | Delt. Mærket U23 har 4 px hjørner på telefon. |
| Planlægning (ny) | 11 | nej / ja | nej / nej | Den anden havde ret. Injured og U23 har hver sin form og kant. |
| Planlægning (ny) | 14 | ja / ja | ja / nej | Fastholdt. Én hjælpelinje, der bryder på telefon. |
| Planlægning (ny) | 15 | - / ja | - / nej | Den anden havde ret. Der er ingen vej til Fuld tabel på telefon. |
| Planlægning (ny) | 16b | nej / ja | nej / nej | Den anden havde ret. Inaktive chipkanter er for svage, og tre tekster er for svage i lyst. |
| Planlægning (ny) | 18 | ja / ja | ja / nej | Den anden havde ret. U23 står under rollefeltet, væk fra navnet. |
| Planlægning (ny) | 19 | ja / ja | nej / ja | Fastholdt. En akse uden enhed på hvert tal er normalt. |
| Planlægning (ny) | 21 | - / - | - / nej | Fastholdt. Menuer og vinduer blev ikke åbnet i denne gennemgang. |
| Planlægning (ny) | 22 | ja / ja | nej / nej | Fastholdt. Målt: vælgerne er vores egen komponent. |
| Planlægning (ny) | 23 | ja / ja | ja / nej | Fastholdt. Chips på telefon er netop reglen. |
| Planlægning (ny) | 17 | ja / ja | ja / nej | Fastholdt. Et skøn. Begge svar kan forsvares. |
| Træning | 6 | nej / ja | nej / nej | Fastholdt. Telefonen er en liste, og tallene har navn. |
| Træning | 7 | ja / ja | nej / nej | Fastholdt. Teksterne er gennemsøgt: ingen løfter på siden. |
| Træning | 7a | nej / ja | nej / - | Den anden havde ret. Telefonen er en liste med sorteringsvalg, ikke en tabel. |
| Træning | 9 | ja / ja | ja / nej | Fastholdt. 4 px hører til bundmenuen, og 2 px er små farvefelter. |
| Træning | 11 | nej / ja | nej / nej | Fastholdt. Ét kontraktmærke på telefon; form og træthed er tal, ikke mærker. |
| Træning | 15 | - / ja | - / - | Fastholdt. Telefonen har sin egen godkendte form. |
| Træning | 16b | ja / ja | nej / nej | Den anden havde ret. Kanten på inaktive dage måler 1,2:1; kravet er 3:1. |
| Træning | 18 | nej / ja | nej / nej | Den anden havde ret. Rytterens navn i Only this day er ikke et link. |
| Træning | 22 | ja / ja | nej / nej | Delt. Sorteringen på telefon er en rå browservælger. |
| Træning | 23 | nej / nej | nej / - | Fastholdt. Kontrollerne kan ses på telefonen. |
| Auktioner | 4 | ja / nej | ja / ja | Den anden havde ret. Knapperne hører til sidehovedet. |
| Auktioner | 6 | nej / ja | nej / nej | Den anden havde ret. Antallet står i fanen og igen under tabellen; saldoen står også to gange på computer. |
| Auktioner | 7 | ja / ja | - / - | Fastholdt. Teksterne er gennemsøgt: ingen løfter på siden. |
| Auktioner | 7a | ja / ja | nej / nej | Den anden havde ret. Mærker (computer) og nation (telefon) kan ikke sorteres. |
| Auktioner | 8 | ja / ja | nej / nej | Fastholdt. Intet andet guld konkurrerer. Skabelonen tillader to neutrale knapper. |
| Auktioner | 15 | - / ja | - / nej | Den anden havde ret. Tabellen er 4 px for bred ved 375 px. |
| Auktioner | 16b | ja / ja | nej / nej | Den anden havde ret. Kanten på inaktive filterknapper måler 1,3:1; kravet er 3:1. |
| Auktioner | 18 | ja / nej | nej / nej | Den anden havde ret. Sælgerens holdnavn er ikke et link på computer; navn og alder støder sammen på telefon. |
| Auktioner | 19 | nej / ja | nej / nej | Den anden havde ret. Ukendt potentiale er et spørgsmålstegn; budfeltet mangler tusindtal. |
| Auktioner | 22 | ja / ja | nej / nej | Fastholdt. Målt: vælgerne er vores egen komponent. |
| Auktioner | 23b | ja / - | - / - | Fastholdt. Telefonen har med vilje den gamle tabel. |
| Auktioner | 17 | nej / nej | ja / nej | Fastholdt. Et skøn. Begge svar kan forsvares. |
| Ryttere | 4 | ja / nej | ja / ja | Den anden havde ret. Knapperne hører til sidehovedet. |
| Ryttere | 7 | ja / ja | - / - | Fastholdt. Teksterne er gennemsøgt: ingen løfter på siden. |
| Ryttere | 7a | ja / ja | nej / ja | Fastholdt. Målt: alle datakolonner kan sorteres. |
| Ryttere | 8 | ja / ja | nej / nej | Fastholdt. Intet andet guld konkurrerer. Skabelonen tillader to neutrale knapper. |
| Ryttere | 9 | ja / ja | ja / nej | Fastholdt. 4 px hører til bundmenuen, og 2 px er små farvefelter. |
| Ryttere | 11 | nej / ja | nej / nej | Den anden havde ret. Gemte filtre er en kantet knap, ikke en chip. |
| Ryttere | 13 | ja / ja | nej / nej | Fastholdt. Sætning og én knap. Formen er godkendt 22/12. |
| Ryttere | 14 | ja / ja | nej / nej | Den anden havde ret. Rider Database og My Watchlist har stort begyndelsesbogstav i andet ord. |
| Ryttere | 15 | - / ja | - / nej | Fastholdt. Målt: intet vandret rul. |
| Ryttere | 16b | ja / ja | nej / nej | Fastholdt. Tekst er målt uden fejl, og siden har ingen inaktive chips. |
| Ryttere | 18 | ja / nej | nej / ja | Fastholdt. Målt: hold og ryttere er link. |
| Ryttere | 21 | - / - | - / nej | Fastholdt. Menuer og vinduer blev ikke åbnet i denne gennemgang. |
| Ryttere | 22 | ja / ja | nej / nej | Fastholdt. Målt: vælgerne er vores egen komponent. |
| Ryttere | 23b | ja / - | nej / - | Fastholdt. Computeren har den nye fælles tabel. Telefonen har med vilje den gamle. |
| Ønskeliste | 1 | ja / ja | nej / nej | Fastholdt. Skabelonen følges. Afvigelsen er talt under et andet spørgsmål. |
| Ønskeliste | 4 | nej / nej | ja / nej | Den anden havde ret. Chips og Fuld tabel ligger løst over rammen på telefon. |
| Ønskeliste | 6 | nej / ja | nej / nej | Fastholdt. Tallene er højrestillede på telefon. |
| Ønskeliste | 7 | ja / ja | - / - | Fastholdt. Teksterne er gennemsøgt: ingen løfter på siden. |
| Ønskeliste | 7a | ja / ja | nej / ja | Den anden havde ret. Noten kan ikke sorteres på computer. |
| Ønskeliste | 13 | ja / ja | nej / nej | Fastholdt. Sætning og én knap. Formen er godkendt 22/12. |
| Ønskeliste | 16b | ja / ja | nej / nej | Delt. Kanten på inaktive chips måler 1,2:1; kravet er 3:1. |
| Ønskeliste | 18 | ja / nej | nej / nej | Fastholdt. Målt: hold og ryttere er link. |
| Ønskeliste | 19 | nej / ja | nej / nej | Den anden havde ret. Ukendt potentiale er et spørgsmålstegn, og tomme felter viser en streg. |
| Ønskeliste | 21 | - / - | - / nej | Fastholdt. Menuer og vinduer blev ikke åbnet i denne gennemgang. |
| Ønskeliste | 22 | ja / ja | nej / nej | Fastholdt. Målt: vælgerne er vores egen komponent. |
| Ønskeliste | 23b | ja / ja | nej / nej | Fastholdt. Før- og efterbillede hører til en ændring, ikke til en gennemgang. |
| Ønskeliste | 17 | nej / nej | ja / nej | Fastholdt. Et skøn. Begge svar kan forsvares. |
| Scouting | 2 | ja / - | nej / - | Den anden havde ret. Rapporternes første række står 253 px nede, og spejderens status 384 px nede. |
| Scouting | 5 | nej / nej | ja / ja | Den anden havde ret. Rapporterne viser flag og trøjer. |
| Scouting | 6 | ja / ja | nej / nej | Den anden havde ret. Spejderens kapacitet står to gange. |
| Scouting | 7 | ja / ja | - / - | Fastholdt. Teksterne er gennemsøgt: ingen løfter på siden. |
| Scouting | 7a | ja / ja | - / - | Fastholdt. Målt: alle datakolonner kan sorteres. |
| Scouting | 9 | ja / ja | ja / nej | Fastholdt. 4 px hører til bundmenuen, og 2 px er små farvefelter. |
| Scouting | 11 | ja / ja | nej / nej | Den anden havde ret. Best match er løs guldtekst uden mærke. |
| Scouting | 16b | ja / ja | - / nej | Delt. Kanten på inaktive chips måler 1,2:1; kravet er 3:1. |
| Scouting | 18 | ja / ja | nej / - | Fastholdt. Målt: hold og ryttere er link. |
| Scouting | 21 | - / - | - / nej | Fastholdt. Menuer og vinduer blev ikke åbnet i denne gennemgang. |

## Forslag til TASTE (kræver ejerens ja, intet er rettet)

1. **Spørgsmål 8:** skriv "højst ét guld-primært element". Skabelonen tillader allerede sider uden guldknap.
2. **Spørgsmål 16b:** vælg, om inaktive chips skal have en kraftigere kant, eller om kravet kun gælder valgte chips. I dag strider kravet mod reglen om tynde, svage streger.
3. **Spørgsmål 12:** skriv, at initialer i Bebas er tilladt i heroen, som skabelonen siger.
4. **Rækkehøjde:** 33 px i TASTE P25, men 36 og 44 px i DESIGN_SYSTEM §5. Behold 33 px.
5. **Menuens gruppenavne:** 13 px i TASTE P5, men 15 px i PAGE_TEMPLATES. Behold 13 px, som er den nyeste beslutning.
6. **Træning på telefon:** PAGE_TEMPLATES kalder den stadig beta, selv om den er tændt for alle.
7. **Kortet på træningssiden:** to placeringer er beskrevet, under tabellen og under rytterens egen række. Vælg én.
8. **DESIGN_SYSTEM.md** står stadig som forslag og nævner et andet komponentbibliotek end det valgte.
9. **De ni punkter fra #9062** er afgjort, men mangler i TASTE.md.
