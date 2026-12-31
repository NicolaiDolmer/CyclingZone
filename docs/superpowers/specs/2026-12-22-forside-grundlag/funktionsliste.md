> Grundlag for [den tilpasselige forside](../2026-12-22-tilpasselig-forside-design.md) (#3513), samlet 22/12-2026. Et øjebliksbillede: tjek koden og issuet, før du bygger på en linje. Strider noget her mod specen, gælder specen.

# Forsiden i dag: alt, den kan

Læst i koden 22/12 2026 på main (`ae024a6f8`, `DashboardPage.jsx` sidst ændret i `317307b96`). Intet er kørt eller set i browser: alt står efter koden, ikke efter skærmen.
Stier er under `frontend/src/`, når intet andet står. "DP" = `pages/DashboardPage.jsx`.
Mærket **KUN HER** betyder: jeg har søgt i koden og ikke fundet oplysningen på en anden side.

Rækkefølgen er sidens egen, oppefra. Under 1024 px er alt én kolonne i samme orden. Fra 1024 px står nogle felter i par.

---

## 0. Rammen om siden

### 0.1 Sidehoved (DP 451-469, vist 778)
- **Vises:** altid. Grå pladsholder, mens hold og trup hentes.
- **Viser:** holdnavn, division, antal ryttere, "+N ind" (grøn), "−N ud" (rød).
- **Knap:** Tilpas.
- **Telefon/computer:** på telefon er Tilpas kun et tandhjul, på computer med tekst.
- **Bindende:** #4252 (470 døde klik på holdnavnet mod 123 virksomme, `docs/DASHBOARD_RULES.md` §1).
- **Tabes ved fjernelse:** ind/ud-tallet. Division og ryttere findes på `/team`.
- **Svaghed:** holdnavnet er ikke et link, selvom spillerne trykker på det.

### 0.2 Tilpas (`components/DashboardCustomizeMenu.jsx`, `lib/useDashboardLayout.js`)
- **Viser:** 13 afkrydsninger: Næste træk, Forecast, Sådan gik det, Hero & Agony, Auktioner, Transfers, Løb, Divisionsstilling, Bestyrelse, Seneste resultater, Rytterrangliste, Verdensrangliste, Forum. Knap "Nulstil til standard".
- **Bindende:** #1005 (skal kunne tilpasses), #1536 (Næste træk og Forecast valgfri efter ønske i Discord), "Alt kan slås fra" (DASHBOARD_RULES §3).
- **Tabes:** spillerens eget valg. **KUN HER.** Nyt design skal enten læse `cz-dashboard-layout` eller begrunde, hvorfor valget falder væk.
- **Svaghed:** gemmes kun på enheden og måles ikke. Dagens etaper, holdudtagelse, sæsonstatus, karriereøjeblikke, saldo og engangskort kan ikke slås fra.

### 0.3 Saldo, `balance` (DP 419-446, vist 785)
- **Vises:** kun telefon (under 768 px). Står allerede fremme, mens resten hentes.
- **Viser:** til rådighed (eller saldo), låst i bud, låste salg. Hele linjen er ét link til `/finance`.
- **Computer:** samme tal står i sidemenuen (`components/Layout.jsx` ca. 612-630).
- **Bindende:** #9447 (ejer 17/12: kun telefon, tre linjers fast højde, så intet hopper), #6181 (låste salg), #8357 (én kilde til saldoen), TASTE P3 (aldrig guld på tal).
- **Tabes:** på telefon er sidemenuen lukket, så saldoen ville koste et tryk mere. Findes på `/finance`.
- **Svaghed:** måles ikke (`balance` mangler i `lib/dashboardCardEvents.ts`).

### 0.4 Ventetid, fejl og offline (DP 477-520)
- Siden venter højst 1,5 sekund og viser derefter alt, der er klar; resten har grå pladsholdere (#8019/#8022, #2230 valg A ejer 11/11).
- Kun kernefejl giver en fejlside: "Kunne ikke indlæse dashboardet. Prøv igen." eller offline-tekst, med "Prøv igen" (#5312/#5322).
- Fejler ét kort, forsvinder kun det (DASHBOARD_RULES §3).
- Enheden husker pr. hold, om der er etaper i dag og om en udtagelse mangler, så siden ikke hopper (#9181).
- Siden opdaterer sig selv ved ændringer i sæson og løb (#783/#3035). Nedtællinger tikker hvert minut, dagens etaper hentes hvert minut.
- `translate="no"` på siden: browser-oversættelse fik den til at gå ned (#2253). Skal med over.

### 0.5 Lag, der lægger sig på forsiden (`components/Layout.jsx` 1272-1336)
- **Driftsbesked** (#3941): titel, tekst, link til `/roadmap?tab=issues`, luk (ikke ved alvorlige fejl). Sæsonskiftet står i Næste træk i stedet, medmindre det kort er skjult (#7153).
- **"Gårsdagen tælles op"-besked** (#9435).
- **Telefonens top:** menu med prik for manglende udtagelse, logo, sprog, klokke med antal ulæste. **Bundmenu:** Forside, Indbakke, Marked, Ryttere, Mit hold.
- **NPS-spørgsmål** (DP 1659, `components/NpsPrompt.jsx`, `hooks/useNpsPrompt.js`): lav bjælke i bunden, 0-10 og begrundelse. Mindst 3 kørte løb, højst hver 90. dag, aldrig efter et svar. Skubbes af cookie- og opdateringsbjælken (#940, #4997, #5306, #5440, #5159). Spørges også på eget holds resultatfane.

---

## 1. Engangs- og advarselsfelter i toppen

### 1.1 Spørgeskema, `survey` (DP 793, `components/SurveyInviteCard.jsx:31`)
- **Vises:** et åbent, ikke-udløbet skema, som spilleren ikke har svaret på og ikke har lukket de sidste 3 dage.
- **Viser:** titel, "tager ca. 5 minutter", knap "Svar nu" til `/survey/{navn}`, luk.
- **Bindende:** #4943 (ejer 8/9: øverst; sekundær knap).
- **Tabes:** den synlige invitation. Selve skemaet kan også nås fra en besked i indbakken (`lib/notificationLink.js`).

### 1.2 Røde advarsler: `seniorStartsWarning` (DP 804), `squadWarning` (DP 814)
- **For få seniorer** (#5867): aktivt hold med færre end startgulvet: "Seniortrup: {antal} af {min}" og hvor mange der mangler. Til `/auctions`. Kan ikke lukkes.
- **For stor trup** (#250/#1090, #838): over 30 ryttere, også når ventende handler er talt med. Til `/team`. "For få" kan ikke ske her, da minimum er 0.
- **Hvor:** røde rækker øverst i Næste træk. Er det kort skjult, står de som bokse øverst (ejer 17/12, 1A). Kommer advarslen sent på telefon, står den som rød boks øverst.
- **Bindende:** #9447. En rød advarsel skal altid kunne ses øverst. På telefon står Næste træk over resultatkortet KUN ved en rød række, og kortet må ikke flytte sig bagefter.
- **Tabes:** advarslen før et tabt løb. Trupstørrelse kan ses på `/team`, og for få ryttere giver også en besked i indbakken.

### 1.3 Kontrakter, `contractWarning` (DP 832; `lib/contractExpiryNotice.js`)
- **Vises:** ryttere, hvis kontrakt udløber ved sæsonskiftet. Neutral række nederst i Næste træk, boks hvis kortet er skjult.
- **Viser:** antal, forklaring, link til `/team?tab=contracts`, knap "Forstået, lad dem udløbe".
- **Bindende:** #1150, #4387 (skal kunne lukkes, men komme igen ved en ny rytter i vinduet), #9447.
- **Tabes:** påmindelsen. Kontrakterne står på `/team?tab=contracts`.
- **Svaghed:** lukningen huskes kun på enheden.

### 1.4 Velkommen tilbage (DP 858, `components/ComebackGuideCard.tsx:13`)
- **Vises:** efter tilbagevenden, til første løb er kørt.
- **Viser:** division, hvor mange starterryttere der kom til (link `/team`), første løb med nedtælling og "Udtag holdet" (`/races/{id}#selection`), eller "Dit første løb bliver i næste sæson".
- **Bindende:** #8970 (ejer 1/12). Holdudtagelses- og tilmeldingskortet er skjult imens.
- **Tabes:** **KUN HER** som samlet forløb.
- **Svaghed:** måles ikke (mangler kortmærke).

### 1.5 Tilmeld næste sæson / vend tilbage, `seasonSignup` (DP 862, `components/SeasonSignupCard.jsx:50`)
- **Vises:** flag `season_signup_enabled` og holdet er parkeret eller har været væk i 30 dage.
- **Viser:** "Dit hold blev parkeret" + "Vend tilbage til ligaen", eller "Behold din plads til sæson N" + "Tilmeld dig". Bekræftelsen bliver stående. Fejltekster ved tilbagevenden: ingen aktiv sæson, ingen plads.
- **Bindende:** #452/#4592 (ejer 23/9: lige under advarslerne; kan ikke lukkes).
- **Tabes:** **KUN HER.** Ingen anden side i spillet kalder tilmelding eller tilbagevenden. Uden dette kort kan et parkeret hold ikke komme ind igen.
- **Svaghed:** fejler tilmeldingen, får spilleren intet at vide (teksten findes, men bruges ikke).

### 1.6 Løbspause, `racePause` (DP 883, `components/race/RacePausedBanner.tsx:13`, `lib/racePause.ts`)
- **Vises:** når løbene er sat på pause. Tier under et sæsonskifte.
- **Viser:** "Pauset" og ny starttid, hvis den kendes. Alle gamle starttider på siden skjules imens; kørte etaper bliver stående.
- **Bindende:** #6970 (ejer 22/10), #7335 (ejer 31/10). Kan ikke slås fra.
- **Tabes:** på andre sider står det som en blå bjælke, men den er med vilje skjult på forsiden.

---

## 2. Dagens løb og holdets resultat

### 2.1 Dagens etaper, `todayStages` (DP 884, `components/TodayStagesStrip.jsx:133`, `hooks/useTodayStages.js`)
- **Vises:** kun når holdet kører i dag. Forsvinder helt på en stille dag.
- **Viser pr. etape:** løbsnavn, "Etape x af y" eller endagsløb, status (kommende / live med puls / færdig), lille profil af den rigtige rute (#3958), klokkeslæt i spillerens tid, vinder når den er kørt, holdets samlede placering "Nr. x af y" (etapeløb) eller antal tilmeldte (endagsløb).
- **Links:** kort til `/races/{id}?stage=n`, "Løbscenter" til `/race-centre`.
- **Telefon/computer:** samme vandrette række, 248 × 172 px pr. kort.
- **Bindende:** #3915 (ejer 18/8 og 25/8: øverst, kun advarsler og pause over), #5389, #5952 (samme stilling som løbssiden), #8097 (manglende data vises aldrig som en stilling), #9181.
- **Tabes:** `/race-centre` viser dagens etaper for spillet; holdets egen samlede placering dér har jeg ikke fundet.
- **Svaghed:** viser vinderen uden hensyn til spoiler-skjoldet. Kan ikke slås fra.

### 2.2 Dit første løb, `firstRace` (DP 890, `components/FirstRaceCard.tsx:59`)
- **Vises:** flag `first_race_card`, nyt hold uden resultat. Tre tilstande: kommer, er startet, pause.
- **Viser:** starttid, nedtælling, etaper, division, tidslinje (nu, start, resultat ca. en time efter), om assistenten udtager, og om der kommer en mail (kun når det er sandt).
- **Knapper:** "Udtag dit hold" (guld) til `/races/{id}#selection` med "Tager ca. 2 minutter", ellers løbskalender eller "Se løbet".
- **Bindende:** #1140.
- **Tabes:** **KUN HER** som samlet forklaring til nye.

### 2.3 Sådan gik det for dit hold, `myLatestResult` (DP 898 og 915-919, `components/MyLatestResultCard.jsx:190`)
- **Vises:** altid (kan skjules). Tom tilstand med kalenderlink. Ved fejl væk.
- **Seneste løb:** navn, etaper/endagsløb, "Nyt" til det er set (huskes på serveren), bedste placering stort, rytter med flag og link, tid, op til 4 ryttere mere, "+N ryttere mere", én fortællende sætning, etapesejre, point, præmie.
- **"Se sammensætning":** præmien pr. etape/klassement pr. rytter, holdbonus, sponsor (løbsdag, resultatbonus).
- **"Denne sæson":** løb, point, præmiepenge.
- **"Tidligere løb":** 5 rækker, "Vis alle", op til 20: placering, navn med link, point, præmie.
- **Fejring:** konfetti ved sejr, én gang pr. løb.
- **Første resultat:** "Dit første løb er kørt", hvornår, guldknap "Læs hele løbshistorien", næste løb om N dage. Ejer toppen alene, til det er set.
- **Links:** `/races/{id}`, `/riders/{id}`, `/planning?tab=calendar`.
- **Bindende:** #2466, #2593, #2886 (ønske fra spiller: historik og sæsontal), #3310 (toppen), #3398 (konfetti), #4697/#4698 (sammensætning), #9447.
- **Tabes:** præmiens sammensætning pr. løb er **KUN HER**. Enkeltresultater findes på holdprofilens resultatfane, præmier pr. løb og for sæsonen på `/finance`, resultatet på `/races/{id}`.
- **Svaghed:** viser resultatet uden hensyn til spoiler-skjoldet.

### 2.4 Næste træk, `nextActions` (DP 747 og 915, `components/NextActionsCard.jsx:54`)
- **Rækker i fast orden:**
  1. Røde: for få seniorer, for stor trup.
  2. Etape låser inden for 30 min. uden plan og kaptajn, til `/races/{id}?stage=n&tab=tactics` (#7866, ejer 5/12).
  3. Udtagelse mangler, til `/races/{id}#selection`.
  4. Ikke trænet i dag, til `/training`.
  5. Ingen bestyrelsesplan, til `/board`.
  6. N transfertilbud, til `/transfers`.
  7. N bytteforslag, til `/transfers`.
  8. N auktioner slutter inden for en time, til `/auctions`.
  9. Kontrakter udløber (neutral, nederst).
- **Desuden:** tæller, "Du er på forkant" når intet kræver noget, og nederst: besked om sæsonskifte, "Næste værdiopdatering" og "Næste akademi-intake" (dansk tid).
- **Bindende:** #271, #2288 D (orden efter hast), #7153 (ejer 25/10: sæsonskiftet står her), #6962 (ugentlige tider), #9447 (1A, 2A: neutral tæller), #8019 (ændrer ikke indhold efter første visning; en rød række må aldrig vente på andre kald).
- **Tabes:** den samlede liste er **KUN HER**. Tidspunktet for værdiopdatering og akademi-intake vises **KUN HER** (andre steder står der blot "søndag"). Bytteforslag nævnes på forsiden kun her.
- **Svaghed:** beholder 312 px højde, også med én række, så der står en stor tom flade.

### 2.5 Udtag hold, `teamSelection` (DP 935, `components/TeamSelectionCtaCard.jsx:31`)
- **Vises:** når næste løb reelt mangler ryttere. Fem løb frem tjekkes. Et afmeldt løb tæller ikke (#5301). Skjult for nye og tilbagevendte, som har deres eget kort.
- **Viser:** løbets navn, nedtælling, knap til `/races/{id}#selection`.
- **Bindende:** #1681, #2288 F, #3042 (samme regel som løbssiden), #3243, #7296 (ejer 30/10: holdets eget næste løb), #9181.
- **Tabes:** påmindelsen står også i Næste træk og som prik i menuen. Nedtællingen til netop dette løb står også i "Kommende løb".

### 2.6 Sæsonstatus, `seasonStatus` (DP 953-1014)
- **Vises:** kun når en sæson er aktiv.
- **Viser:** sæson N, dage til sæsonslut (eller "Sæsonslut passeret"), kørte etaper i egen pulje af alle, "N i gang", fremdriftslinje. Hele kortet går til `/planning?tab=calendar`.
- **Bindende:** #1421, #1829/#4245 (egen pulje, også løb i gang), #2328, #8447.
- **Tabes:** dage til sæsonslut og puljens fremdrift er **KUN HER** (kun fundet i admin ellers).
- **Svaghed:** kan ikke slås fra. Mellem to sæsoner er kortet væk uden forklaring.

---

## 3. Forløb og engangskort

### 3.1 Din første dag, `onboardingProgress` (DP 1021, `components/OnboardingProgressCard.jsx`, `components/firstDaySteps.ts`)
- **Vises:** nye hold, til alle fire trin er klaret eller kortet er lukket.
- **Viser:** x/4: (1) hent 6 ungdomsryttere, med antal der mangler, til `/academy`; (2) træningsplan, ét tryk på "Brug den anbefalede plan" eller til `/training`; (3) udtag ryttere, til `/planning`; (4) bestyrelsesplan, til `/board`. "Vis mig hvordan" (rundtur) og luk.
- **Telefon:** hjælpeteksterne er skjult.
- **Bindende:** #8939 (ejers valg A, 15/12), #2288 B (over Næste træk), #2439 (lukning huskes på serveren).
- **Tabes:** **KUN HER**, også ét-tryks-planen fra forsiden og indgangen til rundturen. Skjuler Discord, sæsonopsummering og sæsonstart.

### 3.2 Alle trin klaret, `onboardingCompletion` (DP 1065, `components/OnboardingCompletionCard.jsx:16`)
- Tillykke-kort med links til `/board` og `/help`, luk (kun på enheden).
- **Svaghed:** tre kolonner, men kun to links, så der er et hul på computer.

### 3.3 Sæsonen er slut, `seasonWrap` (DP 1032, `components/SeasonWrapNudgeCard.jsx:66`)
- **Vises:** 7 dage efter en ny sæsons start.
- **Viser:** rykket op/ned/blevet, placering af N, bestyrelsens tillid, point og sejre, mål for ny sæson, "Se din sæson-opsummering" til `/seasons/{id}`, luk.
- **Bindende:** #2752/#2361 (før Næste træk), #3509, #5755.
- **Tabes:** indholdet findes på `/seasons`, men ikke påmindelsen.
- **Svaghed:** kalder etapesejre for "sejre".

### 3.4 Ny sæson, `seasonStart` (DP 1054, `components/SeasonStartGuideCard.jsx:38`, `lib/seasonStartGuide.js`)
- **Vises:** sæson 2 og frem, de første 7 dage.
- **Viser:** tre beslutninger: trup til `/auctions`, træning til `/training`, bestyrelse til `/board` eller `/board/meeting`. "x af y taget", luk.
- **Bindende:** #2925 (over Næste træk), #5755, #8982 (ejer 3/12: ingen talkrav i teksten).
- **Tabes:** **KUN HER** som samlet liste.

### 3.5 Discord, `discord` (DP 1074)
- **Vises:** ingen Discord-ID, ikke under første dag, ikke lukket.
- "Få DMs ved overbud, transfertilbud og bestyrelses-signaler", til `/profile?tab=notifications#discord`, luk for altid (på enheden).
- **Bindende:** den ene tilladte nudge ad gangen (DASHBOARD_RULES §3).
- **Tabes:** påmindelsen. Indstillingen findes i profilen.

### 3.6 Karriereøjeblikke, `maidenWin` (DP 1111, `components/MaidenWinMomentCard.jsx:47`, `components/CareerFirstMomentRow.jsx`)
- **Viser:** de 3 seneste: første sejr, første podie, første trøje, rund klubsejr. Rytter med link, alder, løb, "Nyt", "Se løbet".
- **Bindende:** #3398, #8853 (mærke for løbets niveau).
- **Tabes:** samlingen på tværs af holdet er **KUN HER**. Hver rytters egne øjeblikke står på rytterprofilen, og løbets på `/races/{id}`.
- **Svaghed:** udløber aldrig, kan ikke lukkes og ikke slås fra.

### 3.7 Hero & Agony, `heroAgony` (DP 1114, `components/HeroAgonyCard.jsx:28`, `lib/heroAgonyMoment.js`)
- **Viser:** holdets største øjeblik på seneste etape (sejr, tabt føring, styrt, udbrud hentet), løb og etape, "Åbn løb", "Del som billede" (henter PNG).
- **Bindende:** #3397 (nederlag vægtes lige så højt som sejr).
- **Tabes:** det personligt udvalgte øjeblik og delebilledet er **KUN HER**. Etapens øjeblikke for hele feltet ligger bag løbssiden.
- **Svaghed:** har en bund, så "nr. 87 på etapen" også vises som et stort øjeblik. Titlen er ikke oversat til dansk.

### 3.8 Årsmøde, `annualMeeting` (DP 1135, `components/AnnualMeetingNudgeCard.jsx:20`)
- **Vises:** når mødet er åbent. Kan ikke lukkes.
- Dage til bestyrelsen selv skriver under, til `/board/meeting`.
- **Bindende:** #4557. **Tabes:** findes også på `/board` og som besked i indbakken.

---

## 4. De faste kort (to kolonner fra 1024 px)

| Felt | Viser | Links | Bindende | Findes ellers |
|---|---|---|---|---|
| **Auktioner** `auctions` DP 1145 | Højst 5, hvor jeg fører eller sælger: rytter, "Vinder"/"Sælger", pris, tid (rød under 10 min.). Tom: kører hver dag 08-24 | `/auctions` | #1005 | `/auctions` |
| **Transfers** `transfers` DP 1201 | Indgående ryttere, højst 4 tilbud: rytter, fra/til, beløb, "Kræver handling"/"Aktiv" | `/transfers` | #1005 | `/transfers` |
| **Kommende løb** `races` DP 1257 | 3 egne løb: navn, etaper, "I gang x/y", nedtælling | `/races/{id}`, `/planning?tab=calendar` | #2328, #3751/#7539 (kun egne), #1828, #6717, #8447 | `/planning?tab=calendar` |
| **Fra forummet** `forumHighlights` DP 1320 | 2 nyeste tråde, ulæst-prik, afstemning, svar, tid | `/forum/{id}`, `/forum` | #3199 (variant B), #6728 | `/forum` |
| **Stilling** `divStandings` DP 1323 | Top 5 i egen pulje og altid egen række, point med søjle, AI-mærke, "Nr. x blandt managere" | Egen pulje i `/standings` | #2182, #2328, #2795, #3506/#1718 (samme tal som stillingen), #5315 | `/standings` ("blandt managere" ikke tjekket) |
| **Forecast** `forecast` DP 1415 | Forventet netto næste sæson, Sund/Stram/Risiko, første advarsel. Skjult uden tal | `/finance` | #1536, #8966 | `/finance` |
| **Seneste resultater** `recentResults` DP 1432 | 5 løb i puljen med vinder, flag, hold/AI | Løb, rytter, `/resultater` | #1005, #2288 G, #3373, #1188 | `/resultater` |
| **Rytterrangliste** `riderRanking` DP 1502 | Top 5 i egen division: hold, etapesejre, GC, klassikere, point | `/standings?tab=riders` med filter | #2182, #2328, #3507, #3262 | `/standings?tab=riders` |
| **Bestyrelse** `board` DP 1568 | Tilfredshed, fokus, budget-multiplikator, vurdering, kategorier med "Overgået". Kun med en plan | `/board` | #1488, #1830, #6717, #7507, #8019 | `/board` |
| **Verdensrangliste** `globalRank` DP 1649 | Placering, ugens op/ned, point | `/standings?tab=global` | #2453 | `/standings?tab=global` |

**Svagheder:**
- Auktioner: er du **overbudt**, står auktionen slet ikke på forsiden, heller ikke i "slutter inden for en time". Kun dem, du fører eller sælger, er med.
- Auktions- og transferrækker kan ikke nås med tastatur, åbner kun listen (ikke netop den handel), og rytternavnet er ikke et link. Er der flere end 5/4, siges det ikke.
- Stilling: lange holdnavne skæres af.
- Tomme kort tager stadig fuld plads.

---

## 5. Guldknappen (`lib/dashboardGoldCta.js:20`)
Højst én guldknap: første løb, derefter holdudtagelse/velkommen tilbage, sæsontilmelding, sæsonopsummering. Første dag får den kun, når ingen andre har den (#3509). Et bud skal bevare denne orden eller få ejerens ja til en ny.

---

## (a) Må ikke gå tabt

**Findes ikke andre steder. Fjernes de, er de væk:**
- [ ] Vend tilbage til ligaen / tilmeld næste sæson
- [ ] Velkommen tilbage: tre trin til første løb
- [ ] Samlet liste over det, der kræver noget af mig, i orden efter hast
- [ ] Tidspunkt for næste værdiopdatering og næste akademi-intake
- [ ] Dage til sæsonslut og hvor langt puljen er
- [ ] Hvordan præmien er sat sammen (etape, holdbonus, sponsor)
- [ ] Dit første løb-kortet, Din første dag (4 trin, ét-tryks træningsplan, rundtur), Alle trin klaret
- [ ] Ny sæson: tre beslutninger
- [ ] Holdets karriereøjeblikke samlet
- [ ] Hero & Agony og delebilledet
- [ ] Konfetti ved sejr og første resultat-øjeblikket
- [ ] Tilpas: mit eget valg af kort

**Findes andre steder, men forsiden giver overblikket eller påmindelsen:**
- [ ] Røde advarsler øverst: for få seniorer, for stor trup
- [ ] Etape låser om 30 min. uden plan og kaptajn
- [ ] Udtagelse mangler, med nedtælling og direkte link
- [ ] Ikke trænet i dag; ingen bestyrelsesplan; årsmøde med dage tilbage
- [ ] Transfertilbud OG bytteforslag; indgående ryttere; beløb og "kræver handling"
- [ ] Mine auktioner: fører/sælger, pris, tid; dem der slutter inden for en time
- [ ] Kontrakter der udløber, med "Forstået, lad dem udløbe"
- [ ] Dagens etaper: profil, tid, live, vinder, holdets samlede placering
- [ ] Seneste løb: bedste rytter, de næste 4, point, præmie, etapesejre, "Nyt", sætningen
- [ ] Sæsonens løb, point og præmier; tidligere løb
- [ ] 3 kommende løb med nedtælling, også løb i gang
- [ ] Stilling: egen række altid synlig, "Nr. x blandt managere"
- [ ] Saldo, låst i bud, låste salg (telefon)
- [ ] Forecast med Sund/Stram/Risiko
- [ ] Bestyrelsens tilfredshed og vurdering
- [ ] Verdensrangliste med ugens bevægelse
- [ ] Rytterrangliste og puljens seneste vindere
- [ ] Forum: 2 tråde med ulæst-prik
- [ ] Sæsonopsummering, spørgeskema, Discord, NPS
- [ ] Løbspause, sæsonskifte, driftsbesked
- [ ] Holdnavn, division, ryttere, på vej ind/ud

**Egenskaber:**
- [ ] Intet hopper efter første visning; højst 1,5 s ventetid; saldo med det samme
- [ ] Ét kort, der fejler, vælter aldrig siden; offline-besked; Prøv igen
- [ ] Opdaterer sig selv; nedtællinger tikker
- [ ] Højst én guldknap og én nudge; guld aldrig på tal
- [ ] 44 px trykflader; tastatur og skærmlæser (`sr-only` ved røde rækker)
- [ ] Alle tekster på engelsk og dansk (og es/fr/nl); siden må ikke gå ned ved browser-oversættelse
- [ ] Kortmåling i PostHog (`data-dashboard-card`), så før og efter kan sammenlignes

---

## (b) Kald, og hvor de kan blive færre

**Direkte til databasen:** sæson; hold; egne ryttere; ryttere på vej ind; løb ×2; hele sæsonstillingen; puljer; hele auktionsmarkedet; egne tilmeldinger; næste etapetid; antal træningsplaner; sæsonopsummering (4 i rækkefølge, kun ved sæsonstart); verdensrangliste ×2; karriereøjeblikke; spørgeskema ×2; Hero & Agony (1, så 3 samtidig); dagens etaper (op til ca. 8, hvert minut); driftsbeskeder; løbspause; NPS ×3.

**Til spillets server:** bestyrelsesstatus; forecast (`/api/me/finance-forecast`); transfertilbud; indbakke; låste salg; Discord; første dag; sæsontilmelding; tilbagevenden; årsmøde; træning i dag; holdudtagelse (op til 5 egne + 5 andre løb, ét ad gangen); seneste resultater; rytterrangliste; eget seneste resultat; første løb; forum; bestyrelsens dom (ved sæsonstart); ungdomshold og træning (nye hold); etaperoller (før lås).

**Kan spares:**
1. Indbakken hentes to gange (menu og forside, `hooks/useActionSummary.js`), med to live-forbindelser.
2. Driftsbeskeder hentes af både banneret og Næste træk, og ved mulig pause også af pause-tjekket. Funktionen har ingen fælles cache.
3. Løbspausen hentes af både bjælken i `Layout` og forsiden.
4. Hele auktionsmarkedet hentes for at vise højst 5, hele sæsonstillingen for at vise 6 rækker.
5. Løb læses to gange (kommende og hele puljen).
6. Årsmødet hentes af både siden og sæsonstart-guiden.
7. Skjulte kort: kun Seneste resultater, Rytterrangliste og Sådan gik det springer hentningen over. Resten hentes, selvom spilleren har slået dem fra.
8. Et samlet forside-kald ville kunne erstatte de fleste, men skal bevare, at ét kort kan fejle alene.

---

## (c) Tilstande et bud skal kunne vise

1. **Løbsdag, før:** 1 til 5 egne etaper, holdet udtaget
2. **Løbsdag, før, med hast:** låser om under 30 min. uden plan
3. **Løbsdag, under:** live, samlet stilling endnu ikke afgjort
4. **Løbsdag, efter:** uset resultat; sejr med konfetti; dårlig dag
5. **Flere løb samme dag** i hver sin tilstand
6. **Stille dag:** ingen etaper, intet kræver noget
7. **Travl dag:** alle rækker i Næste træk på én gang
8. **Rød advarsel** (også når den kommer sent på telefon); for få seniorer; ingen ryttere; for stor trup
9. **Ny spiller:** 0 til 4 trin; første løb kommer / i gang / pause; første resultat uset; alle trin klaret
10. **Tilbage efter pause:** parkeret; væk i 30 dage; velkommen tilbage; intet løb denne sæson
11. **Sæsonskifte:** besked om skiftet; ingen aktiv sæson; opsummering; tre beslutninger; årsmøde; kontrakter udløber
12. **Løbspause:** med og uden ny starttid
13. **Tomme kort:** ingen auktioner, tilbud, resultater, løb eller bestyrelsesplan; nyt hold uden pulje
14. **Teknik:** henter efter 1,5 s; ét kort fejler; hele siden fejler; offline
15. **Næste træk slået fra** (advarsler skal stadig ses); kort skjult i Tilpas
16. **Spoiler-skjold tændt** (dækkes ikke i dag)
17. **Oveni:** driftsbesked, spørgeskema, Discord, NPS, cookie-bjælke
18. **Telefon 375/390 og computer**, lys og mørk, da/en, lange navne og store tal

---

## (d) Fejl og svagheder, vigtigste først

1. **Spoiler-skjoldet virker ikke på forsiden.** Det er live for alle siden 21/11 (slået fra som standard), og indstillingen lover "Skjuler vindere og resultater, til du åbner etapen". Ingen kort på forsiden kender skjoldet, og på serveren bruges det kun til beskeder og sin egen rute. Dagens etaper, Sådan gik det, Seneste resultater, Hero & Agony og konfetti afslører resultatet. Hjælpeteksten lover dog kun beskeder og løbssiden. Set i koden, ikke prøvet i spillet.
2. **Overbudte auktioner vises ikke.** Den ene ting, spilleren kan nå at gøre noget ved, mangler.
3. **Samme oplysning flere gange:** manglende udtagelse (2 steder), bestyrelsesplan (op til 4), næste løb (3), resultater (4).
4. **Næste træk** har stor tom flade med få rækker.
5. **Karriereøjeblikke** bliver aldrig fjernet, og **Hero & Agony** viser også ligegyldige placeringer.
6. **Sæsontilmelding** fejler uden besked til spilleren.
7. **Mellem to sæsoner** forsvinder sæsonkort, løb og stilling uden forklaring.
8. **Målingen har huller:** saldo, Velkommen tilbage og Tilpas måles ikke.
9. **Lukkede kort huskes kun på enheden** (undtagen Din første dag).
10. Rækker uden tastaturadgang (auktioner, transfers).

---

## Ikke læst eller ikke efterprøvet

- Intet er set i browser. Udseende og højder er udledt af koden.
- Serverens beregning bag bestyrelse, forecast, låste salg, årsmøde og første løb er ikke læst i dybden; kun ruterne for resultater, rangliste, første dag, sæsontilmelding og træning.
- Flagene er fundet i koden, men deres stilling i drift er ikke tjekket (undtagen spoiler-skjoldet, fra `docs/FEATURE_REGISTRY.yml`).
- Spansk, fransk og nederlandsk er ikke læst. Engelsk og dansk har præcis de samme nøgler i `dashboard.json`.
- Browserprøverne er kun læst på titel. De, der låser forsiden: `9447-dashboard-design`, `9181-dashboard-layout-shift`, `dashboard-stable-loading`, `5312-dashboard-offline-error`, `5867-senior-start-warning`, `1140-first-race-card`, `comeback-8970`, `5241-onboarding-step2-one-click`, `dashboard-recent-results-deadclick`, `core-smoke`.
- "KUN HER" bygger på søgning efter datakilder og komponenter, ikke på gennemgang af hver side.
- Selve GitHub-sagerne er ikke åbnet. Ejerbeslutningerne er fra kodekommentarer og `docs/DASHBOARD_RULES.md`.
