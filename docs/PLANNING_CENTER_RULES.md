# Planning Center — SSOT

> **Læs denne FØR enhver opgave der rører holdudtagelse, sæsonplanlægning, kalender-fanen eller assistenten.** Ejer-direktiv 25/8 2026 ([#4221](https://github.com/NicolaiDolmer/CyclingZone/issues/4221)).

Planning Center er den flade hvor en manager beslutter **hvem der kører hvad, hvornår**. Alt andet om løbene bor i [`RACE_ENGINE_RULES.md`](RACE_ENGINE_RULES.md) og [`CALENDAR_RULES.md`](CALENDAR_RULES.md).

---

## 0. IA — fire zoom-niveauer, to skinner (ejer-låst 21/8)

| Niveau | Hvad | Status |
|---|---|---|
| **Z1 Sæson** | Rytter × løb over hele sæsonen. Bor i `/planning?tab=selection` bag `Season / Day`-toggle | v0 shippet (#4083); gitteret er P1 |
| **Z2 Løbsdag** | Det eksisterende dags-board | live |
| **Z3 Løb** | Løbets planlægningsvisning i centret — etaper, ruteprofiler, trup | ikke bygget |
| **Z4 Etape** | T1-T4-taktikkortet | bygges af motor-sporets F3 |
| Skinne | Rytter-inspektør | ikke bygget |
| Skinne | Stående ordrer | ikke bygget |

**Ét sted at gemme en udtagelse.** Klik på en løbsdag i Z1 åbner dagens board.

**Z4 bygges IKKE her.** P2 monterer motor-sporets kort og forbinder det. Ingen dobbeltbygning.

---

## 1. Skrivevejen

| Endpoint | Bruges af | Rate limit |
|---|---|---|
| `PUT /races/:raceId/selection` | dagsboardet — skriver med det samme | `marketWriteLimiter`: **30 pr. 60 sek** |
| `PUT /races/selection/bulk` | Z1-matrixen — atomart, hele diffen i ét kald | samme limiter, ét kald |
| `POST /races/:raceId/selection/auto` | auto-udfyld pr. løb | samme |
| `POST /races/distribution/regenerate` · `/clear` | sæson-brede operationer | samme |
| `POST /races/selection/auto/propose` | planlægningssidens "Lad assistenten udtage" over mange løb (#7535) — **læser kun**; samme regler som `/selection/auto`, egne valg bliver, forslaget gemmes via bulk | samme, ét kald |
| `POST /races/withdrawals/bulk` | planlægningssidens "Afmeld" over mange løb (#7535) — atomart (én upsert), `dry_run` kontrollerer uden at skrive | samme, ét kald |

Planlægningssiden runde 3 (#7535) bygger ingen ny skrivevej: Taktik er løbssidens taktik-fane (samme endpoints), Formtop bruger Form-fanens `POST /peak-plans/bulk` og `DELETE /peak-plans/:id`, og "Belastning" læser `GET /races/:raceId/expected-load` (motorens `conditionModelV2`, skriver intet; kun ordet let/mellem/hård forlader serveren, ejervalg 16/11). Grænserne mellem ordene står kun i den lukkede `private_config` (nøglen `planning_expected_load_7535`, #8294); mangler eller er rækken ugyldig, svarer endpointet som slukket model, og kolonnen skjules.

**Bulk er atomart.** Enten går hele planen ind, eller ingen af den. Delvis succes findes ikke — spilleren må aldrig se halvdelen af sit arbejde gemt. Bulk-vejen orkestrerer kun; valideringen (binding, trupgrænse, tilgængelighed) er den samme som enkelt-endpointets.

**Grænsen er grunden.** 40 celler via enkelt-endpointet ville fejle efter de 30 første. Se `backend/lib/rateLimiters.js:64`.

---

## 2. Rolle-vokabularet

Ordene ejes af motoren, ikke af denne flade. Fem værdier i alle løb: `captain` · `sprint_captain` · `hunter` · `helper` · `free_role`. I løb der kender rollerne (serveren melder `rolesAllowed` = `raceAllowsCoCaptain(race)`) kommer to til: `co_captain` (delt kaptajn, kræver en anden kaptajn) og `luxury_helper`, højst én af hver pr. hold (#7239, #5981, #5982). Et gem fra matrixen nulstiller aldrig en gemt rolle. Se [`RACE_ENGINE_RULES.md`](RACE_ENGINE_RULES.md) §1. **Opfind aldrig et ord her, som motoren ikke kender.**

---

## 3. De to akser

Kolonnerne i Z1 kan ikke låses uden at kende kalenderens akse-tilstand. Se [`CALENDAR_RULES.md`](CALENDAR_RULES.md) §0: en løbsdag bor **inde i** én kalenderdag, og `game_day` kan aldrig udledes af `scheduled_at`.

**Mobilmatrix #5124 (ejerens A-go 28/9):** På smalle skærme beholder Z1 rytter × løbsdag-kontrakten, men viser ét valgt løb og tre af dets ordnede løbsdage ad gangen. Løbsvælgeren skifter race, Før/Senere flytter vinduet med højst én løbsdag og standser ved begge ender. Hver header viser både kalenderdato og den selvstændige `game_day`; ændringer, popover og det atomare `PUT /races/selection/bulk` deles med desktop. Den eksisterende fulde matrix og tidslinje er uændret på desktop. Udrulning (ejer 1/10): bag stadie-flaget `season_matrix_mobile`, start i beta; flag fra eller ikke-beta = den fulde matrix på alle bredder som før. Linsevalget over matrixen er den kanoniske `Segmented` (hairline, 5 px, sentence case), ikke runde piller. Designkilde: `docs/design/mockups-season-matrix-mobile-2026-09-27/README.md`; implementering: `SeasonMatrix.jsx`, `seasonMatrixMobile.ts`.

Uanset udfald vises **begge akser**: dato-kalenderen som ramme, løbsdags-striben som sandhed. En flade der kun viser den ene lyver om den anden — det kostede en spiller-bugrapport 24/8 ([#4193](https://github.com/NicolaiDolmer/CyclingZone/issues/4193)).

---

## 4. Assistenten (LÅST regel — ejer-bekræftet, nedskrevet 28/8, #4201)

**Modellen er sen-udfyldning, ikke proaktiv udtagelse.** Fem regler:

1. **Ingen proaktiv præ-udfyldning.** Assistenten skriver aldrig udtagelser i forvejen, og genskaber aldrig noget spilleren har ryddet og gemt ([#4200](https://github.com/NicolaiDolmer/CyclingZone/issues/4200)-klassen — én af de to ting der udskød S3; den proaktive assistent blev slået fra 25/8). Ingen ny proaktiv assistent-flade må opstå — heller ikke kortstakke, forslag-bannere eller auto-accept-flows.
2. **Sen redning ved afvikling, ens for alle hold** (ejer-beslutning 26/8, [#4174](https://github.com/NicolaiDolmer/CyclingZone/issues/4174)). Implementeret i `fillMissingTeamEntries` (kører ved etape 1-afvikling, [#4301](https://github.com/NicolaiDolmer/CyclingZone/pull/4301)): et hold med NUL udtagne får en fuld trup; et hold UNDER minimum-6-gulvet fyldes præcis op til 6 med hjælpere — spillerens egne picks og roller røres aldrig, og redningen sætter aldrig en anden kaptajn. Afmeldte og bevidst ryddede hold springes over, og der skrives intet hvis gulvet ikke kan nås.
3. **Spilleren ser konsekvensen FØR klik** (`partialSquadOutlook`, én regel på begge flader) — også ved 0 udtagne. Copy-kontrakten står i PR #4301.
4. **Forslag er aldrig beslutninger.** Peak-FORSLAG består (de skriver planer, ikke udtagelser), men optager aldrig en plads, tæller aldrig som peaks og forbliver afvist ([#4212](https://github.com/NicolaiDolmer/CyclingZone/issues/4212)/PR #4359).
5. **Spiller-initieret udfyld er lovligt** via de tre eksisterende indgange (dagsboardet, `PlannerAssistantCard` for peaks, `/selection/auto`). En fjerde indgang må ikke opstå.

**Tilstanden er nu valgbar runtime (#4201, 3/9).** Regel 1-5 ovenfor er `proactive`-tilstanden,
som er prod i dag. `app_config.assistant_selection_mode` kan skifte til `late_fill` (assistenten
udfylder KUN en helt tom trup, og først inden for `assistant_late_fill_hours` før start) eller
`opt_in` (holdet skal selv have slået assistenten til). Reglerne pr. tilstand, fail-safen og
gaterne bor i [`ASSISTANT_RULES.md`](ASSISTANT_RULES.md) §1b - dupliker dem ikke her. **Intet er
flippet**, og regel 1's forbud mod nye proaktive assistent-FLADER gælder uændret i alle tre
tilstande; den eneste nye flade er én til/fra-kontakt på Profil, synlig kun i `opt_in`.

**GDD D-034 (ejer 10/9):** retningen er `late_fill` (24 t) plus påmindelse før fristen
(#4983); regel 1-5 gælder uændret, og flippet er et ejer-gated prod-skridt. Se
[ASSISTANT_RULES §12 pkt. 0](ASSISTANT_RULES.md) og [D-034](design/gdd/DECISIONS.md).

**Påmindelsen før fristen (#4983, D-034) er ikke en sjette udfyldningsvej.** Den markerer
"Planlægning" gult i navigationen og viser en boks øverst på planlægningssiden når en trup
mangler før fristen, og rød når truppen er under deltagelses-gulvet (`MIN_RACE_ENTRIES` = 6,
regel 2's eget tal) inde i `assistant_late_fill_hours` - altså kun når holdet reelt ikke
stiller op, samme skelnen som regel 3's `partialSquadOutlook` (ejer-beslutning 10/9). Den
skriver intet, udtager
intet og sender ingen besked - regel 1's forbud mod nye proaktive assistent-FLADER handler om
flader der handler på spillerens vegne, og en markering der siger "du mangler noget" gør det
modsatte. De to eskaleringstrin og deres kilder står i
[`ASSISTANT_RULES.md`](ASSISTANT_RULES.md) §1b ("Påmindelsen før fristen") - duplikér dem ikke
her. Spilleren kan slå den fra på Profil (`teams.selection_reminder_enabled`, default til).

**Kendt rest (kode, hører til P3):** symmetriske kontroller (man kan rydde dag OG sæson, men kun udfylde en dag), én forklarende linje på boardet, Hjælp-afsnit (en+da). AI-holds autofill er uændret (felterne afhænger af den, jf. #2622-bindingen).

---

## 5. Linser og filtre

To flader viser udtagelsesmatrixen, og de har ikke samme linser. Begge bruger `racehub/SeasonMatrix.jsx` med samme kladde, popover, "Gem plan" (`PUT /races/selection/bulk`, §1), Train now-lås og mobilvisning.

**Den nye planlægningsside, visningen Sæson (#8781, ejerbeslutning 26/11 punkt 11-12 på [#8419](https://github.com/NicolaiDolmer/CyclingZone/issues/8419)).** `frontend/src/components/planning/SeasonMatrixView.tsx`, monteret under Uge · Sæson · Måned på `/planning/workbench`. Fire linser i én `Segmented`, valget huskes i browseren, og et ?-ikon forklarer den valgte linse:

| Linse | Hvad | Datagrundlag |
|---|---|---|
| Udtagelser | matrixen som på den gamle flade; et klik på en løbsdag åbner løbet i Uge | gitterets eget indhold |
| Rutematch | rytter × løb, ét tal pr. løb, alle løb side om side. Bedste tal pr. løb fremhævet uden guld; ingen rute eller evner = tom celle, aldrig et opdigtet 0. Klik på et løbsnavn åbner løbet | samme svar som matrixen (`GET /races/selection/season`): løbets `demandVector` (motorens løbsvektor, #6207) og rytterens evner; `frontend/src/lib/suitability.js` regner 0-100 |
| Form | formplanen for hele sæsonen: mål (op til grænsen pr. rytter), assistentens udkast med "Acceptér alle", formkurven fra 768 px (formhullet efter en top ses på kurven), mobilens spor under 768 px | Formplan-fanens board (`GET /peak-plans/board`) og kald, ingen nye |
| Belastning | løbsdage pr. rytter, som på den gamle flade | `load.raceDays` (#4245, se nedenfor) |

"Kun problemer" står på Udtagelser, Rutematch og Belastning (problemerne handler om udtagelserne), ikke på Form. Er ingen rytter dobbeltbooket og ingen trup for stor, står der, hvad filteret viser, og knappen "Vis alle ryttere" i stedet for et tomt gitter; løb uden fuld trup er ikke et problem her, dem nævner linjen under matrixen. Matrixen bliver monteret på tværs af linserne, så en ugemt kladde overlever et linseskift; et sæsonskift med ugemte ændringer spørger først. Et skift af visning (Uge, Måned), "Tilbage til ugen" og et løb åbnet fra Sæson spørger også først, når matrixen eller dags-tavlen har en ugemt kladde (#8811). Ingen nye endpoints.

#8848: matrixen åbner ved i dag (første løbsdag fra i dag; mobilens løbsvælger på det første løb, der ikke er slut). Linjen under matrixen tæller alle kommende løb uden fuld trup i den viste sæson (#8419, sidehovedet tæller i Uge de næste 8 dage) og nævner tallet sammen med konflikterne; en udtagen rytter, der er skadet ved start, fylder ingen plads; "Ingen problemer" kun når begge er nul (kun den aktive sæson). Under linjen forklares cellernes rollebogstaver og mobilens "+" med fuld tekst. #8857: under etapeprofilen (på computer ikke på fanen Trup, se nedenfor) står alle etapens stigninger (kategori, navn, top ved km, længde, gennemsnit, km til mål) i den genbrugelige `StageClimbList`.

**Telefon og Trup (ejerbeslutninger 23/12, [#8419](https://github.com/NicolaiDolmer/CyclingZone/issues/8419)).** På telefon er der ét valg øverst med fem visninger: Løb, Liste, Uge, Sæson og Måned. Det afløser knapperne Ugeoversigt og Løbsliste. Siden åbner på det næste løb, der ikke er startet; pilene skifter løb, sidst brugte visning huskes på enheden, og et link til et løb vinder over den. Computeren har fortsat Uge, Sæson og Måned. På computer viser fanen Trup rytterne lige under profilen; stigningernes tal og tabel står dér ikke på Trup, men fortsat på Taktik og Formtop. I Sæson på computer står endagsløbs navne lodret i fuld længde.

**I dag-linjen (ejer 25/12, #8419).** Øverst i Uge står dagens løb på én smal linje (`TodayLine.tsx`). Computer: tid, løb og status som i ugeoversigten; et tryk åbner løbet. Telefon: antal løb, hvor mange der mangler en trup (det gemte, som sidehovedet), og "Vælg ryttere", der åbner det første. Færdige løb følger "Vis tidligere"; hviledage tæller ikke. Kan tiderne ikke hentes, står løbene uden klokkeslæt. Ingen løb i dag: ingen linje.

**Flyt assistentens rytter (#8419).** En rytter, som assistenten har sat i ét andet åbent løb på samme løbsdage, kan vælges i løbets trup og flyttes, når spilleren gemmer. Han er låst, når spilleren selv har udtaget ham, når det andet løb er låst, når han er trænet i dag dér, eller når han står i flere løb på de dage (`movableRiders`).

**Den gamle flade (`/planning?tab=selection` > Sæson, `racehub/SeasonView.jsx`).** Uændret, så længe den findes:

| Linse | Datagrundlag |
|---|---|
| Udtagelser | gitterets eget indhold |
| Kun problemer | udtagelser + klassegrænser + binding, regnes i browseren |
| Belastning | `load.raceDays` = distinkte `race_stage_schedule.game_day` pr. løb (#4245) |

Rute-match står her kun ved celle-åbning, og Form bor i sin egen fane (Formplan). De nye linse-props på `SeasonMatrix.jsx` (`lens`, `problemsOnly`, `embedded`, `onOpenRace`, `onData`) er valgfri; uden dem opfører matrixen sig som før (låst i `SeasonMatrixView.test.ts`).

**Ét rute-match-tal (#6207).** Holdudtagelse/Planlæg dag, Taktik, sæsonmatrix, planner-skuffen og "Passer til holdet" bruger samme model: `backend/lib/routeMatch.js`. Etapens vektor bygges på motorens krav under løbets regel-revision (`surfaceRulesRevision`): enkeltstart på motorens tidskørsels-evne, holdtidskørsel på motorens fysiologi, andre etaper på finale-kravet blandet med terrænet. Løbstallet er snittet af etapetallene, så hver etape tæller lige meget. Endpoints sender løbsvektoren som `demandVector`, og frontend regner aldrig sin egen vektor.

**Belastnings-linsen, præcist (#4245).** `load.raceDays` tæller de distinkte `race_stage_schedule.game_day` rytteren er tilmeldt, kun i den AKTIVE sæson (`race_entries` er ikke sæson-scopet i sig selv). Løb uden brugbare `game_day`-rækker falder tilbage til løbets etapetal, mindst 1, og det fallback deles af både Race Hub'en og planner-boardet, så de to chips aldrig kan divergere.

Belastning er ikke binding: bindingen er hele spændet `min(game_day)..max(game_day)` og er tilsigtet (ejer-direktiv 25/8, [#4217](https://github.com/NicolaiDolmer/CyclingZone/issues/4217), `docs/CALENDAR_RULES.md` §2b + §8). Belastningen er de løbsdage rytteren faktisk kører på. For et løb med spring i serien er de to tal forskellige, og det er meningen.

**Grand Tour-hviledage (låst 4/9 2026, ejer-beslutning 3/9, [#4209](https://github.com/NicolaiDolmer/CyclingZone/issues/4209)).** En GT-rytter står IKKE som ledig på GT'ens hviledage — hviledagen er en løbsdag GT'en optager (`docs/CALENDAR_RULES.md` §3), så bindingen dækker den, og planner-fladen viser rytteren som optaget. Fladen har intet eget tilgængeligheds-filter: `windowsOverlap` i `frontend/src/lib/raceHubLogic.js` skærer `bindingWindow.days`, som backendens `raceBindingWindow` serialiserer som HELE spændet. Belastnings-chippen (`load.raceDays`) tæller derimod stadig kun de kørte etapedage — hviledagen binder, men koster ikke belastning.

**Ordet "løbsdag" (ejer-beslutning 27/8).** En løbsdag er BINDINGS-enheden (`game_day`), som i `docs/CALENDAR_RULES.md` §0. Sponsor-økonomien lånte samme ord i `help.json` og `finance.json` for sin betalings-enhed; den hedder nu ETAPE / stage i al spiller-vendt tekst. Økonomien er uændret, kun ordene.

---

## 6. Komponenter der allerede findes

### Tal i dagsboardets løbskort (#5930, ejer-design-go 30/9)

`RaceColumn` viser **Rute-match / Route match** og **Form nu / Current form**
med overskrifter og en altid synlig forklaring inde i det eksisterende kort
(varianten "Forklaring altid synlig"). Begge tal vises også når etapeløbets
trup er låst. Match er hele løbets gennemsnit på tværs af etaperne fra
`raceSelection.buildRiderRows` (`suitability`), og form er den aktuelle
`rider_condition.form` videresendt som `form`. Ingen af dem er en prognose
for den valgte kalenderdag. Det ændrer hverken matchberegningen, formmodellen
eller reglerne for låst udtagelse. Ukendt værdi vises som `—`, mens et målt
nul vises som `0`. Låste og redigerbare rækker deler den samme talvisning.

Ejer-korrektion 30/9: **Rytter | Ordre | Rute-match | Form nu** er fire
separate kolonner. Kaptajn og andre roller står aldrig under navnet. Ordre
viser den eksisterende rytterrolle efter [RACE_ENGINE_RULES §1](RACE_ENGINE_RULES.md),
med hjælper som standard; den er ikke en ny `TeamOrder`-kontrakt. Den samme
rollevælger kan åbnes fra ordre-kolonnen. Match vises kompakt som tal her,
så alle fire kolonner også kan læses i smalle løbskort. Andre fit-bare bevarer
deres hidtidige visning.

Fladen følger [PAGE_TEMPLATES.md](design/PAGE_TEMPLATES.md) og
[TASTE.md](design/TASTE.md): forklaringen bor i løbskortet, ingen ny kortstak.
Acceptbevis omfatter begge sprog, mobil og desktop, låst etapeløb og
redigerbart endagsløb samt ukendt og målt nul. Testens ur er eksplicit.

Byg aldrig disse om. Verificeret mod koden 25/8.

| Komponent | Ansvar |
|---|---|
| `racehub/SeasonView.jsx` | Datolineal, løbs-bånd, lane-packing, klik → dagsboard |
| `racehub/SeasonDayToggle.jsx` | `Season / Day` |
| `racehub/SeasonPicker.jsx` | Sæson-browsing, read-only (B7) |
| `lib/seasonTimeline.js` | 11 rene funktioner, sæson-agnostiske. `nextFocusDayIso` finder næste løbsdag uden udtagelse |
| `lib/suitability.js` | Rute-match 0-100 mod løbsvektoren fra `backend/lib/routeMatch.js`; samme tal som backend (låst af `routeMatch.test.js`) |
| `racehub/FitBar.jsx` | Den delte fit-bar — kolonne, pulje og popover viser samme signal |
| `planner/MobileLanes.jsx` | Mobilt stakket lane-mønster, tap-mål ≥24px |
| `planner/PlannerAssistantCard.jsx` | "Accept all" for peak-forslag |

---

## 7. Verificeret UI-gæld (efterprøvet mod kode 25/8)

| # | Fund | Hvor |
|---|---|---|
| 1 | Strategi-kladde tabes tavst ved fane-skift | `StrategyPage.jsx:68` — kun `saved=false`, ingen unmount-guard, modsat boardets `boardDirty` |
| 2 | Kalender-fanen har nul URL-tilstand | `CalendarPage.jsx:49-62` — `tab`, `division`, `pool` er ren `useState` |
| 3 | Tilbage fra løb åbnet på boardet lander i Resultater | `RaceColumn.jsx:100` → #3954 |
| 4 | Drag er ren HTML5, 0 touch-handlers; løb→løb har intet klik-alternativ | `raceHubDnd.js` |
| 5 | **Hubben lukket 27/8 (#4165).** Alle **seks** flader skelner nu fejlet kald (ErrorState + retry) fra en legitim tom/slukket tilstand, og fejl-grenen ligger bindende FØR flag-/tom-grenen. Auth-grenen tæller med: et manglende token må ikke tegnes som "feature slukket", "kalenderen er tom" eller "ingen aktiv sæson". Tre tegnede intet (`RaceHubBoard`, `DivisionStartLists`, `StrategyPage`), tre tegnede en tom-tilstand der løj (`SeasonView`, `usePlanner`+`SeasonPlannerPage`, `CalendarPage`). Fejl-fladen skal desuden beholde sin navigation: et "Prøv igen" der gentager samme dag/pulje/scope er en blindgyde. **Uden for hubben er mønstret IKKE udtømmende talt op.** Fire er efterprøvet mod koden 27/8: `RaceSelectionPanel.jsx:126+129`, `StageRoleMatrix.jsx:87+90`, `useTraining.js:41+44` (tegner *"Daily training is currently paused"*) og `useScouting.js:77+80` (falder tilbage til "uscoutet"). Flere hooks deler den tavse **auth**-gren alene (`useAcademy`, `useFacilities`, `useScoutingCentral`, `useStaffDirectory`, `useTeamPublicProfile`, `BoardPage.jsx:2288`) har fejl-state for !res.ok, men ikke for et manglende token. En app-bred optælling er ikke lavet | `RaceHubBoard.jsx`, `StrategyPage.jsx`, `DivisionStartLists.jsx`, `SeasonView.jsx`, `usePlanner.js` + `SeasonPlannerPage.jsx`, `CalendarPage.jsx` |
| 6 | Formplanen viser form, aldrig træthed, selvom API'et sender begge | `PlannerSquad.jsx`, `MasterCanvas.jsx` |

---

## 8. Kendte åbne modsigelser

| # | Modsigelse | Issue |
|---|---|---|
| 2 | To gemme-modeller: boardet skriver straks, matrixen ved Gem — men spec'en siger "ét sted at gemme" | denne fil §1 |
| 3 | Tre indgange til auto-udfyld; #4201 kan gøre alle tre forkerte | [#4201](https://github.com/NicolaiDolmer/CyclingZone/issues/4201) |
| 4 | `?view=`-parameteren slettes af `SeasonView.jsx:202` og sættes aldrig, selvom regel 6 kræver den | [#1146](https://github.com/NicolaiDolmer/CyclingZone/issues/1146) |
| 5 | ~~Trupgrænser pr. klasse er ikke skrevet ned noget sted~~ **Lukket** 27/8: de står i [`CALENDAR_RULES.md` §8](CALENDAR_RULES.md) (tilføjet 24/8 i #4176), som nu også dokumenterer default-fallbacken `{6,8}`, at en delvis trup er lovlig at gemme, og gulvet på 6 udtagne for at stille op | [#4295](https://github.com/NicolaiDolmer/CyclingZone/issues/4295) |

Modsigelse 1 (`raceDays` bar etapetal) er lukket af [#4245](https://github.com/NicolaiDolmer/CyclingZone/issues/4245). Nummereringen står urørt, så henvisninger til modsigelse 2-5 andre steder stadig peger rigtigt.

---

## 9. Kildedokumenter

[`2026-08-21-planning-center-fase2-design.md`](superpowers/specs/2026-08-21-planning-center-fase2-design.md) (IA, faseplan P0-P5, scorecard) · [`2026-08-25-planning-center-z1-saesonmatrix-design.md`](superpowers/specs/2026-08-25-planning-center-z1-saesonmatrix-design.md) (Z1-gitteret).

Spiller-preview live: `frontend/public/race-planning-preview.html` (#4022), som en spiller byggede videre på 25/8 — se `.claude/learnings/2026-08-25-spillerprototype-afsloerede-to-brudte-kalender-invarianter.md`.

## Genindmelding efter frivillig udtrækning (#7153, ejer 28/10)

Managerens egne PUT-gem i udtagelsespanel og sæsonmatrix annullerer en frivillig udtrækning før feltet låses efter raceStartLock-reglen. Den nye udtagelse erstatter alle holdets gamle entries. Sletning af gamle entries, sletning af udtrækning og indsættelse af nye entries sker i samme transaktion, i netop den rækkefølge, via service-role-only replace_manager_race_selections. Et bulk-gem er fortsat alt eller intet. En ny valgt rytter bundet i et andet løb afvises med navn og løb; genindmeldingen flytter aldrig automatisk ryttere. Assistent, autofill, generator og runner annullerer aldrig en udtrækning. did_not_start ændres aldrig. Feltets lås gælder også når afviklingen er pauset. Testplan: lokal PG17 med de faktiske bindingstriggere, API-kontrakter, frontend-unit, fuld suite og panel/matrix i mobil og desktop med fixture-data. Ejer-design: issuecomment-6468132613 på #7153.

## Formplan: divisionsvælger og forventet division ([#5841](https://github.com/NicolaiDolmer/CyclingZone/issues/5841), ejer 16/11)

- **`expectedDivision`** i peak-plan-brættets svar (`backend/routes/api.js`, ved `divisionPending`): holdets NUVÆRENDE divisionstier, kun når `divisionPending` er sand; ellers `null`. Samme kontrakt som kalenderen (`docs/CALENDAR_RULES.md` §17): et udgangspunkt for visningen, aldrig en placering, og det ændrer ikke `isMine`/mine-filteret.
- **Divisionsvælgeren** (`SeasonPlannerPage.jsx`) vises, når brættet viser alle løb ("Alle løb", eller en kommende sæson). Standard: holdets division; i en kommende sæson `expectedDivision`, mærket "forventet" (`defaultPlannerDivision`, `frontend/src/components/planner/plannerShared.js`). "Alle divisioner" kan vælges. Puljernes ens løb står én gang (`plannerBoardRaces`).
- **Sæsonskift nulstiller valget** på alle veje (sæsonknapperne og "Næste sæson"-knappen går gennem én `switchSeason`), så et divisionsvalg aldrig følger med til en anden sæson.
- Teksterne ligger i `planner`-navnerummet (route-gatet), ikke i `common`, så de ikke vejer på første indlæsning.
