> Grundlag for [den tilpasselige forside](../2026-12-22-tilpasselig-forside-design.md) (#3513), samlet 22/12-2026. Et øjebliksbillede: tjek koden og issuet, før du bygger på en linje. Strider noget her mod specen, gælder specen.

# Forslag og ønsker til forsiden (/dashboard), samlet fra GitHub

Lavet 22/12-2026. Kun læst: intet er rettet, kommenteret eller lukket. Tilstand er vurderet ud fra issues, kommentarer og koden på main (`317307b9`/`a5a92843`), ikke set i browser.

Afkortninger i tabellerne: "findes" = på forsiden i dag. "åbent" = ikke bygget. "glemt" = besluttet eller ønsket, men ikke set bygget og ikke fundet i noget aktivt spor.

---

## 1. Anbefaling: de 15, der bør med på tidslinjen

Forslaget om en tidslinje ligger tæt på skitse C "Siden sidst" fra PR #8305 (lukket 23/11 efter ejerens ja; skitserne ligger på branchen `claude/8300-dashboard-skitser`). Den er ikke forkastet, og de fem spørgsmål i PR'en har jeg ikke set besvaret.

| Nr. | Forslag og hvor det står | Hvorfor | Issues | Fra | Tilstand |
|---|---|---|---|---|---|
| 1 | **Siden sidst**: eget bedste resultat, rangændring, auktioner, skader. Øverst i "sket i dag" | Det er den faste rygrad, ejeren godkendte 7/8, og hver fjerde visning gik videre til indbakken | #3513, #62, #8300, PR #8305 | ejer + Claude | åbent |
| 2 | **Næste træk** som "nu": rækker efter frist, røde øverst, én guldknap. Lige under dagens løb; over det på telefon ved rød række | Det er den eneste samlede liste over det, der kræver noget af spilleren | #271, #62, #9447 | ejer | findes |
| 3 | **Overbudt** på en auktion. Række i "nu" med link til netop den auktion | Det er det ene, spilleren stadig kan nå at gøre noget ved, og forsiden viser det ikke | #3513 (speccen nævner "overbudt mens væk"), #6385 | Claude, spillere | åbent |
| 4 | **Dagens løb og eget resultat i ét kort**. Det store felt | Ejeren har valgt det (valg 16 D, 17/12), og det fjerner to kort, der fortæller det samme | #9447, #3915, #2466, #2886, #4697, #7467 | ejer, spiller | to kort i dag |
| 5 | **Spoiler-skjold** på alt, der viser resultater (løbsfeltet, "sket", konfetti) | En tidslinje over dagen afslører ellers netop det, spilleren har bedt om at få skjult | #8338, #7859 | ejer + spiller (7/11) | åbent, ikke bygget |
| 6 | **Siden opdaterer sig selv** og markerer nyt. Gælder hele tidslinjen | Spillerne genindlæser for at se, om noget er sket, og ejeren bad om at bygge det sammen med reworket (12/10) | #6522, #3513 | Claude (måling), ejer | delvist |
| 7 | **Tilmelding, comeback og frister** øverst, kan ikke foldes væk | Uden kortet kan et parkeret hold ikke komme ind igen | #8282, #8427, #8970, #452 | ejer | findes |
| 8 | **Skadet eller rask igen** som hændelse i "sket" | Ejeren har sagt, at netop den besked bygges først (6/12), og den afgør udtagelsen | #9239, #7086, #5318, #4942 | spiller, ejer | på træningssiden og i indbakken, ikke forsiden |
| 9 | **Træning**: dagens kvittering (hvem blev bedre, hvem udløste træningen) i "sket", og fristen kl. 24 i "nu" | Træningen er dagens faste rutine, og forsiden siger i dag kun "ikke trænet" | #3924, #9435, #9725, #5318 | ejer (godkendt design 18/8), spiller | åbent på forsiden |
| 10 | **Ugens faste tider**: værdiopdatering, akademi-intake, kontraktudløb med dage tilbage, sæsonskifte. "I morgen og resten af ugen" | Det er præcis indholdet til resten af ugen, og to af tiderne findes i dag kun nederst i Næste træk | #6962, #7250, #1150 | spillere | findes uden nedtælling på kontrakter |
| 11 | **Kommende egne løb med udtagelsesstatus**. "I morgen og resten af ugen" | "Hvad kommer" er halvdelen af tidslinjen, og glemt udtagelse har ramt selv ejeren | #1681, #2328, #4983, #7866 | spillere, ejer | findes (3 løb) |
| 12 | **Stilling** med egen række altid synlig og "Nr. x blandt managere". Ved siden af dagens løb | Den giver resultatet betydning, og tallet skal være det samme som på stillingssiden | #2182, #2795, #3506, #5315 | spillere | findes |
| 13 | **Indbakke-linje**: antal ubesvarede og direkte link. Nederst i "nu" | Ejeren besluttede et direkte link 2/6, og forsiden har stadig ingen | #271, #3513, #9092 | ejer | glemt |
| 14 | **Kun store nyheder**: karriereøjeblik og Hero & Agony kun ved noget stort og nyt, med dato. Som hændelser i "sket" | Ejerens direktiv 3/11; en tidslinje løser det naturligt, fordi gamle nyheder glider ud | #7626, #3397, #3398, #5403 | ejer, spiller (som medieomtale) | åbent (vises altid i dag) |
| 15 | **Årsmøde og sæsonfremdrift** højt: årsmødet som række i "nu", sæsonlinjen som tidslinjens hoved | Ejeren bad om begge dele højere op 3/11 | #7626, #4557, #8447 | ejer | findes, står lavt |

**Skal også bevares (ikke nye forslag):** Din første dag med 4 trin (#8939, ejer 15/12), første løb (#1140, #3310), velkommen tilbage (#8970), sæsonopsummering og tre beslutninger (#2752, #2925), løbspause (#6970), Tilpas (#1005, #3513: huskes på kontoen).

**Foldede linjer nederst** (dagens kort, som ikke må forsvinde uden ejerens ja): auktioner, transfers, bestyrelse, økonomi-forecast, verdensrangliste (#7626 beder om forslag til et bedre kort), rytterrangliste, puljens seneste vindere, forum (#3199; trådtitler klippes på telefon, #6728).

---

## 2. Hører hellere til på en anden side

| Forslag | Side | Issues |
|---|---|---|
| Form, træthed, skader og løbsbelastning samlet for truppen (ejer 13/11: "til senere") | Mit hold, tredje visning | #8120 |
| Skades- og styrthistorik, skader på andres ryttere | Mit hold og rytterprofilen; forsiden kun dagens hændelse | #4942, #5314 |
| "Din dag" og trøjer øverst efter etapen | Løbssiden (ejer-go til byg 25/11) | #8501 |
| Indsatskort pr. rytter efter løbet | Løbssiden eller indbakken (placering er åben) | #5101 |
| Råd om i morgen ud fra etapen | Løbssiden; evt. én linje i "i morgen" | #7718 |
| Udfaldet direkte i beskeden, ét dagligt løbsresumé | Indbakken | #6519, #9092 |
| Sæsontabeller, præmiepenge for alle, samlede sejre | /seasons | #7287, #6961 |
| Rekorder og æresvæg | Hall of Fame | #8999, #1148 |
| Følg et andet hold | Holdsiden; evt. senere en linje på forsiden | #5061 |
| Resultater med filter på eget hold | Resultatsiden | #3411 |
| Offentligt begivenhedsfeed for hele ligaen og løbsticker | Egen side / Løbscenter (ikke forsidens personlige tidslinje) | #1147, #91, #4916 |
| Del-billeder af etaperesultater | Løbssiden / deling | #1299 |

---

## 3. Afvist af ejeren. Foreslå ikke igen

| Hvad | Ejerens ord | Dato og kilde |
|---|---|---|
| Smal forside (896 px) med meget luft | "Ikke tilbage til meget whitespace / smal T1 896 px (designgennemgangens T04 afvist)" (issuets gengivelse) | 16/11, #8300 |
| Saldo i sidehovedet | "A: Kun i menuen (Recommended)". Telefonlinjen består, til ny menu er tændt (#9475) | 17/12, #9447 |
| Række med store nøgletal øverst | "Forslag 1 (Recommended)" = ingen række med store nøgletal. Besluttet for Mit hold; TASTE forbyder det generelt | 17/12, #9447 |
| Fire passive statuskort øverst | "FJERN de fire passive stat-kort oeverst" (referat af brainstorm) | 2/6, #271 |
| Runde piller og cirkler | "jeg ikke gider de der meget runde cirkler, eller jeg synes, det ligner sådan noget AI-slop?" (afskrift fra opkald) | 17/12, #9447 |
| Tilmeldingspåmindelsen foldet væk | "Påmindelseskortet på forsiden må ikke foldes væk (mobil-rettelse 2 droppet)" | 16/11, #8282 |
| Karriereøjeblikke vist hele tiden | "Denne skal kun dukke op når der er noget nyt og spænende. Behøves ikke at blive vist hele tiden og hver dag. Skal kun være store fede nyheder." | 3/11, #7626 |
| Hero & Agony uden noget stort | "Hvis ikke der står noget fedt, så bør denne heller ikke vises" | 3/11, #7626 |
| Fast layout uden eget valg (tre faste zoner) | "rost men fravalgt til fordel for customizability" (speccens ord) | 7/8, #3513 |
| Deadline Day-kort eller nedtælling | "fjern både Flash-auktioner og Deadline Day helt" | 6/12, #9143 |

Udskudt, ikke afvist: forsidekort for søndagens værdiændring ("dashboard-kort fravalgt for nu", 14/8, #3733). Spoiler på forsiden var "ikke med i denne omgang" (16/11, #7859) og er nu #8338.

Lukket uden at være afvist: #2442 og #2583 (opslugt af #3513), #977 (lukket 2/7 som spekulativ; advarslerne blev siden samlet i Næste træk efter ejerens valg 17/12).

Modstrid, der skal spørges om: #3513 siger "ingen streaks eller dagligt pres", men #8782 er ejerens egen idé om en trænings-streak (26/11, idé uden dato).

---

## 4. Glemte

| Hvad | Fra | Issue |
|---|---|---|
| Direkte link til indbakken (og evt. forhåndsvisning) | ejer, 2/6 | #271, gentaget i målingen 12/10 i #3513 |
| "Simpel V1 ind på dashboardet næste gang dashboardet ændres": mest besøgte ryttere | ejer, brainstorm 2/6 | #957 |
| Forsidekort med 3 idéer fra roadmappet til afstemning | ejer/Claude | `docs/MASTERPLAN.md` linje 69; intet kort i koden |
| Synlig nedtælling til kontraktudløb de sidste 7 dage ("12 contracts expire in 3 days") | Claude | #7250 punkt 4; beskeden er tændt, nedtællingen set ikke på forsiden |
| Fem forsidedirektiver (store nyheder, årsmøde op, sæsonlinje op, Global Rank, AI-slop) | ejer, 3/11 | #7626, stadig åben |
| Favoritliste med egne genveje | spiller, 3/8 | kommentar på #2442 (lukket som opslugt; ønsket står ikke i #3513) |
| Selv vælge rækkefølge og størrelse ("som telefon-widgets") | ejer, 13/7, 17/7, 4/8, 18/8 | #2442, #2583, #3513 |
| Mockup af dagens etape på forsiden | ejer, 18/10 | #7467 (formentlig overhalet af #3915, men ikke afkrydset) |

---

## 5. Øvrige forslag, der findes i dag eller er bygget og fjernet

**Findes i dag:** Tilpas (#1005), Næste træk og forecast valgfri (#1536), dagens etaper (#3915), "Sådan gik det" med historik og sæsontal (#2466, #2886), præmiens sammensætning (#4697), Hero & Agony (#3397), karriereøjeblikke (#3398), tidspunkt for værdiopdatering og intake (#6962), egen pulje i stillingen (#5315, spiller), forumkort (#3199), rød række ved for få seniorer (#5867).

**Bygget og fjernet igen:** fire statuskort (#271, ejer 2/6), Deadline Day-banneret (#1898), spørgeskema-banneret SurveyBanner (#2467; afløst af et andet spørgeskemakort, #4943), Udviklings-overgangskortet (komponenten er slettet), saldoen i computerens sidehoved (#9475), de tre onboarding-kort i karrusel (#1702, afløst af ét kort).

---

## 6. Ikke nået

- Af de 578 kandidater er titlerne sorteret; kun omkring 90 issues er åbnet, og de lange ofte i uddrag.
- PR-diskussioner er kun læst for #8305. Øvrige lukkede PR'er er ikke gennemgået for forslag.
- Discord er kun læst gennem de issues, der citerer det.
- `docs/superpowers`: forsidespeccen fra 7/8 er læst i sin helhed; resten er kun søgt med grep.
- De "7 idépunkter på roadmappen" fra #8305 har jeg ikke fundet som liste (de ligger sandsynligvis i databasen, som jeg ikke har læst).
- Ingen nye brugsmålinger (PostHog/Clarity); tallene her er dem, der står i issues.
- Intet er prøvet i spillet.
