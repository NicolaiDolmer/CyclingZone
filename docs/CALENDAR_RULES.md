# Løbskalenderens regler — SSOT

> **Læs denne FØR enhver opgave der rører kalenderen.** Ejer-direktiv 24/8 2026 ([#4176](https://github.com/NicolaiDolmer/CyclingZone/issues/4176)):
> *"Vi skal gennemgå alle reglerne angående løbskalenderen, for at tjekke at de alle er optimale. Og vi skal sørge for at de alle gennemføres fremadrettet, sådan at jeg ikke skal lære dig dem forfra hver gang vi laver en ny kalender."*

Reglerne lå før spredt over seks filer med hver sin dato og issue-reference. Denne fil er nu kilden. Ændrer du en værdi, ændrer du den i den fil tabellen peger på — og opdaterer denne.

> **Alle tal er verificeret mod koden og mod prod 30/8 2026.** Hver konstant er læst i den fil tabellen peger på; hvert live-tal er målt med read-only SELECT mod prod. Metoden står i §13. Hvor et tal i denne fil er blevet målt forkert tidligere, står den gamle værdi og hvorfor den var forkert — ellers gentager fejlen sig næste gang nogen læser dokumentet skråt.
>
> **Tre ting skal læses før du bygger en kalender:** §11 (hvad der IKKE er fastlagt — gæt aldrig et af dem på plads), §5b (katalog-lofter — mål der ikke kan nås uanset kalibrering) og §2c (fri regenerering indtil sæsonen er aktiv, derefter låst — ejer 19/9, erstatter den gamle "én regenerering pr. sæson").

---

## Regelmatrix (ejer 26/11, [#5841](https://github.com/NicolaiDolmer/CyclingZone/issues/5841) punkt 10)

Alle kalenderregler på ét sted: én række pr. niveau, én kolonne pr. løbstype. Hver celle peger på paragraffen hvor reglen, tallet, filen og begrundelsen står. Ændrer du en regel, ændrer du den i paragraffen **og** her. "—" betyder at løbstypen ikke findes på niveauet. **Fra S6** betyder at reglen kun binder kalendere bygget fra S6 (`calendarPlacementRulesForSeason`, `calendarTierCaps.js`); S3-S5 dømmes efter de regler de blev bygget med.

**Gælder alle seniorniveauer og alle løbstyper:** løb hver kalenderdag i løbsvinduet (§2, 25/8) · eksakt kvote = density × løbsdatoer (§1b, 3/9) · samme antal løbsdage i alle fire divisioner, S6 = 140 (§1d, ejer 26/11) · én rytter ét løb pr. løbsdag (§2b, 25/8) · højst 5 datoer i træk uden endagsløb og uden etapeløb (§1a R16, 27/9) · **sæsonens sidste løbsdag har kun endagsløb** (§2, fra S6, ejer 26/11) · S6-vindue mandag 30/11 → lørdag 26/12 = 27 løbsdatoer, låst, med løb i julen (§2, ejer 26/11).

| Niveau | Hele kalenderen | Monument | Endagsløb | Etapeløb | Grand Tour | World Tour-klasse |
|---|---|---|---|---|---|---|
| **Senior D1** | 5 etaper/dato, ≤ 3 løb/løbsdag (§1, 28/6) · **2+ løb på 55-65 % af løbsdagene** (§1, fra S6, ejer 26/11) | aldrig i et GT-spænd (§4, 3/9) · **≥ 3 kalenderdage imellem, ≥ 20 fra første til sidste** (§4, fra S6, ejer 26/11) · virkelig rækkefølge Sanremo → Flandern → Roubaix → Liège → Lombardiet (§4, 3/9) · **Lombardiet efter Vueltaen** (§4, fra S6, ejer 26/11) | andel af løbene (§4, 7/8) · ugeminimum R17 (§1a, 27/9) | klasse ↔ etapeantal (§4, 4/8) · **slutter senest på GT'ens første løbsdag, hvis det overlapper en GT** (§3, fra S6, ejer 26/11) | 3 stk., Giro → Tour → Vuelta (§3, 26/9) · ≤ 4 etaper/dato, ≤ 6 datoer, 2 hviledage (§3, 22/8 + 26/8) · aldrig dag 1-2 (§3, 26/9) · ≥ 1 dag mellem to GT'er (§3) · **ikke sæsonens sidste løb** (§2, fra S6, ejer 26/11) | alle klasser tilladt (§4) · 6-8 etaper (§4, 4/8) |
| **Senior D2** | 4 etaper/dato, ≤ 3 løb/løbsdag (§1) · **2+ løb på 55-65 %** (§1, fra S6, ejer 26/11) | — | som D1 | som D1 (uden GT) | — | WorldTour B/C + ProSeries (§4) · 6-8 etaper |
| **Senior D3** | 3 etaper/dato, ≤ 2 løb/løbsdag (§1) · **2+ løb på 35-45 %** (§1, fra S6, ejer 26/11) | — | som D1 | som D1 (uden GT) | — | — (ProSeries + Class1) |
| **Senior D4** | 3 etaper/dato (fra S4), ≤ 2 løb/løbsdag (§1) · **2+ løb på 35-45 %** (§1, fra S6, ejer 26/11) | — | som D1 | som D1 (uden GT) | — | — (Class1 + Class2) |
| **U23** | egen kalender, 1-2 løb pr. uge (§1f, 24/9) · **mini-udgaver af D1's løb, intet overlap i S6** (§7g, ejer 26/11) · **fra S7 fast program: 9 løb, 27 etaper, 18 datoer** (§7g, ejer 16/12, [#9164](https://github.com/NicolaiDolmer/CyclingZone/issues/9164)) (overlap 25-35 % venter til 2027, [#7471](https://github.com/NicolaiDolmer/CyclingZone/issues/7471)) | — | ungdomsløb (§1f) | ungdomsløb (§1f) | — | — |
| **Junior** | egen kalender, 1 løb pr. uge (§1f, 24/9) · **mini-udgaver af D1's løb, intet overlap i S6** (§7g, ejer 26/11) · **fra S7 fast program: 8 løb, 17 etaper, 17 datoer** (§7g, ejer 16/12, #9164) (overlap 15-25 % venter til 2027, #7471) | — | ungdomsløb (§1f) | ungdomsløb (§1f) | — | — |

Etapernes afslutninger, terrænmix, nedkørsler og ikoniske ruter (ejer 26/11 punkt 1, 5-8) er ikke placeringsregler og har derfor ingen celle her. De står i §7g (fra S6, [#8259](https://github.com/NicolaiDolmer/CyclingZone/issues/8259) / [#8830](https://github.com/NicolaiDolmer/CyclingZone/issues/8830)):

| Niveau | Opad (bakke, mur, bjergtop) | Flad spurt | Etapeløb ≤ 5 etaper | Faste ruter |
|---|---|---|---|---|
| Senior D1-D4 | 33-40 % | 25-32 % | ingen flad etape krævet (§7e) | 26 ikoniske endagsløb (§7g) |
| U23 | 33-40 % | 25-32 % | som senior | seniorens rute × 0,75 |
| Junior | 28-35 % | 30-37 % | som senior | seniorens rute × 0,60 |

**Grand Tours (ejer 26/11 18:31):** en GT må gerne have 2 eller 3 løb samtidig undervejs; kun monumenterne må ikke overlappe en GT (R9). R20 ("et andet etapeløb der overlapper en GT slutter senest når GT'en starter") er **udgået**. To GT'er deler stadig aldrig en kalenderdato (R6).

---

## 0. De to akser (den hyppigste fejlkilde)

**AI-nedlæggelse (#4753, design-go 9/9):** Når begge aktiveringsflag i GAME_INVARIANTS
er on, får et markeret AI-hold ingen nye tilmeldinger. Off/fravær bevarer normal udtagelse.
Kun entries til endnu ikke startede løb uden en etape-claim fjernes; igangværende løb
færdiggøres med deres eksisterende felt. Claim og oprydning serialiseres på løbsrækken,
og batch-udtagelse deler sin holdlås med nedlæggelsen. Kalender/løbsdage flyttes ikke.
Kontrakt: [`GAME_INVARIANTS.md`](GAME_INVARIANTS.md), SQL `2026-09-09-4753-ai-pool-retirement.sql`.
Lokalt verificeret; produktion afventer ejer-go.

| Begreb | Hvad det er | Hvor det står |
|---|---|---|
| **Kalenderdag** (`scheduled_at`) | Den virkelige dato etapen afvikles | `race_stage_schedule.scheduled_at` |
| **Løbsdag** (`game_day`) | Den IN-GAME dag der binder rytteren | `race_stage_schedule.game_day` |

**De er ikke det samme, og `game_day` kan ALDRIG udledes af `scheduled_at`.**

Pakkeren lægger flere hele løbsdage inden i hver kalenderdag — det er præcis dét der lader Division 1 afvikle 5 etaper på én dag uden at nogen løbsdag har mere end 3 samtidige løb. Målt på pakkerens eget D1-output: **75-103 løbsdage over 27-28 kalenderdage**. Kun Division 4 har én løbsdag pr. kalenderdag.

Fejlklassen har kostet to hændelser: [#4155](https://github.com/NicolaiDolmer/CyclingZone/issues/4155) skrev `game_day = dato − startdato − 1` og brød overlap-cap'en i alle fire divisioner på én gang ([#4161](https://github.com/NicolaiDolmer/CyclingZone/issues/4161)). [#4159](https://github.com/NicolaiDolmer/CyclingZone/issues/4159) foreslog at cementere den samme formel som DB-trigger.

### 0b. Løbsdage vises 1-baseret, databasen er 0-baseret

**Ejer-besluttet 27/8 ([#4296](https://github.com/NicolaiDolmer/CyclingZone/issues/4296)): "1-baseret, prisen er accepteret".**

`race_stage_schedule.game_day` starter på **0**. Alle spiller-vendte flader viser **`game_day + 1`** via `RACE_DAY_DISPLAY_OFFSET` i `frontend/src/lib/raceHubLogic.js`.

Det betyder at **UI'ets tal altid er databasens plus én**. Slår du et løb op i SQL, i et admin-værktøj eller i en logline, står der ét mindre end det spilleren ser. En spiller der skriver "mine ryttere er bundet på løbsdag 7" mener `game_day = 6`.

Regn ALDRIG i display-tal. Konvertér ved kanten, med `toDisplayRaceDay`, og aldrig i den anden retning uden at det står eksplicit i koden.

Bemærk at sæson-oversigten viser et ANDET tal under samme ord: `seasonDayOrdinal` er kalender-ordinalen, ikke `game_day`. Den konflikt er åben i [#4318](https://github.com/NicolaiDolmer/CyclingZone/issues/4318) og er ikke løst af offsettet.

---

## 1. Form og tæthed

| Regel | Konstant | D1 | D2 | D3 | D4 | Låst | Fil |
|---|---|---|---|---|---|---|---|
| Etaper pr. kalenderdag | `TIER_DENSITY` | 5 | 4 | 3 | **3** | ejer-låst, D4 hævet **3/9** | `calendarTierCaps.js` |
| Samtidige løb pr. **løbsdag** (loft) | `TIER_OVERLAP_CAP` | 3 | 3 | 2 | 2 | 28/6, bekræftet 24/8 | `calendarTierCaps.js` |
| Samtidige løb pr. **løbsdag** (bund) | `TIER_OVERLAP_MIN` | 1 | 1 | 1 | 1 | ejer 3/9 ([#3329](https://github.com/NicolaiDolmer/CyclingZone/issues/3329)) | `calendarTierCaps.js` |
| Andel løbsdage med **≥ 2 løb** (gulv, alle sæsoner) | `TIER_MULTI_RACE_DAY_MIN_SHARE` | 45 % | 55 % | **35 %** | **35 %** | ejer 3/9 (#3329); D3-D4 sænket til det nye bånds bund 26/11 (#5841) | `calendarTierCaps.js` |
| Andel løbsdage med **≥ 2 løb**, bånd (gulv OG loft), **fra S6** | `TIER_MULTI_RACE_DAY_SHARE_BAND` | 55-65 % | 55-65 % | 35-45 % | 35-45 % | **ejer 26/11** ([#5841](https://github.com/NicolaiDolmer/CyclingZone/issues/5841) punkt 9) | `calendarTierCaps.js` |

**Overlap-båndet fra S6 (ejer 26/11).** Ejeren så den målte andel for S3-S5 i alle divisioner og låste et bånd pr. niveau: D1-D2 55-65 %, D3-D4 35-45 %, U23 25-35 %, junior 15-25 % (`SQUAD_MULTI_RACE_DAY_SHARE_BAND`). Ordret: *"det er vigtigt, at spillerne har meningsfulde beslutninger, hvor de skal tage stilling til noget og kan adskille sig selv fra hinanden"*. Andelen måles på løbsdage **med** løb (`computeGameDayOverlap`); træningsdagene tæller ikke med. Pakkeren holder båndet som binding R21 (den prøver de lette løbsdage først, når andelen ligger over båndets midte), og gaten `detectSeasonPlacementRuleViolations` dømmer det hårdt. Ungdommen har intet overlap i S6 (ejer 26/11); dens bånd (U23 25-35 %, junior 15-25 %) står klar i `SQUAD_MULTI_RACE_DAY_SHARE_BAND` til 2027 og er sat til 0 for S6. **D1 når båndet ([#8837](https://github.com/NicolaiDolmer/CyclingZone/issues/8837), flettet ind i #8836): 55,6 % (45/81) i frø 1-7 med alle regler.** Årsagen var søgningen, ikke reglerne (loftet er ca. 66 %). Bånd-trinnet har egne skeletter med fulde GT-spænd (`BAND_SKELETON_*`, `maxGtStagesPerDate`), ét snit pr. dato og "GT + ét løb" først. Margen: én multi-løbsdag mindre giver 54,3 %. Et andet katalog kan falde tilbage til trinnet uden bånd, og så stopper gaten `--apply`. D2-D4: 55,6 / 37,3 / 39,7 %.
| Tids-slots pr. dag | `TIER_STAGE_SLOTS` | 5 | 4 | 3 | **3** | ejer-låst, D4 hævet 3/9 | `calendarPlanningWindow.js` (#5592) |
| Etaper i alt (kvote), S4 | density × løbsdatoer | 140 | 112 | 84 | **84** | afledt af §2 | `buildSeasonCalendar.js` |

Antal slots = density, så en dag aldrig har flere etaper end slots. Slottene er konkrete klokkeslæt på **alle dage, også søndag og mandag**: D1 11/13/15/17/19 · D2 12/14/16/18 · D3 12/15/18 · **D4 12/15/18** (samme som D3 fra S4). Kun de to dage omkring sæsonskiftet afviger: sæsonens sidste løbsdag slutter kl. 15, og den nye sæsons første dag starter tidligst 24 timer efter det tidligst mulige sæsonskifte — se **§2f** (#5592).

**Ejer-beslutning 3/9 ([#4270](https://github.com/NicolaiDolmer/CyclingZone/issues/4270)): Division 4 kører 3 etaper om dagen fra sæson 4.** 56 etaper over 28 dage var spillets tyndeste program, og D4 er den division med flest hold. Overlap-cap'en er **uændret** på 2 — den er binding-tryk, ikke pacing.

> ⚠ **Følgevirkningen er §0's egen regel.** `minGameDaysPerRealDay(4)` går fra 1 til 2, så D4's løbsdags-akse og kalenderakse må **ikke længere falde sammen**. Sætningen "kun Division 4 har én løbsdag pr. kalenderdag" (§0) gælder til og med sæson 3 og er falsk fra sæson 4. Målt på S4-planen: D4 har 56 løbsdage over 28 kalenderdage. Kode der antog 1:1 for D4 skal måle, ikke antage; `checkCalendarOverlapInvariants` dømmer det nu selv via `axisLooksCollapsed`.

**Mindste-overlap, præcist (ejer 3/9, #3329).** To tal, fordi ét ikke kan bære reglen. Ejerens eksempel ("D1 ≥ 2 løb pr. løbsdag") er **strukturelt uopnåeligt**, ikke bare stramt: pakkeren lægger flere hele løbsdage inden i hver kalenderdag, og et ulige antal samtidige etaper efterlader altid en løbsdag med ét løb. Målt på S4-planen 3/9:

| | Løbsdage | 1 løb | 2 løb | 3 løb | Andel med ≥ 2 |
|---|--:|--:|--:|--:|--:|
| D1 | 79 | 36 | 25 | 18 | 54,4 % |
| D2 | 58 | 18 | 26 | 14 | 69,0 % |
| D3 | 56 | 28 | 28 | — | 50,0 % |
| D4 | 56 | 28 | 28 | — | 50,0 % |

Alle fire divisioner har `min = 1`. Et absolut gulv på 2 ville gå rødt på en **korrekt** kalender — samme fælde som #3469 allerede har betalt for én gang. Det er derfor **andelen** af løbsdage med mindst 2 løb der bærer ejerens intention ("der skal være noget at vælge imellem"), og gulvene er sat et godt stykke under det målte: de er regressionsvagter, ikke kvalitetsmål.

**Ejer-bekræftelse 24/8** (#staff-chat, efter at have set før/efter-visningen): *"Ændre fra 4 overlappende løb til 3 nu. Og så i de mindre divisioner fra 3 overlap til 2 overlap igen."*

### 1a. Løbstyper fordeles over sæsonen (R16/R17, #5830)

Søgningen fordeler endagsløb og etapeløb, så ingen af de to typer forsvinder i en lang række løbsdatoer (R16), og endagsløb hverken klumpes i én uge eller næsten forsvinder i en anden (R17). Konstanterne og de præcise beregninger bor i raceCalendarLanePacker.js; calendarScorecardReport.js måler både de længste huller og ugentlige antal på den faktisk pakkede kalender. Scorecardets afvigelser stopper --apply. S4 blev skrevet med reglerne 27/9; efter aktivering ændres kalenderen ikke (§2c).

### 1b. Kvoten findes i tre indbyrdes uenige udgaver — brug density × løbsdatoer

Kvoten er ikke ét tal noget sted. Den er tre, og de kender ikke hinanden:

| Kilde | Værdi | Svarer til | Fil |
|---|---|---|---|
| `TIER_GAME_DAY_QUOTA` (default-konstant) | 140 / 112 / 84 / 56 | density × **28** | `backend/lib/tierRaceSelection.js:30` |
| Denne fils §1 indtil 30/8 | 135 / 108 / 81 / 54 | density × **27** | dette dokument, nu rettet |
| `regenSeason3Calendar.mjs` (det der faktisk kørte) | **155 / 124 / 93 / 62** | density × **31** | `regenSeason3Calendar.mjs:86-87` |

**Den gyldige er den tredje**, fordi den er afledt af §2's løbsdatoer i stedet for at være hardcodet. `regenSeason3Calendar.mjs` regner den selv (`TIER_DENSITY[tier] × REAL_DAYS`). `TIER_GAME_DAY_QUOTA` er en default fra dengang sæsonen var 28 dage; den er ikke opdateret og skal ikke bruges som facit uden at blive efterregnet mod §2.

> **Auto-stien bruger også density × løbsdatoer ([#5658](https://github.com/NicolaiDolmer/CyclingZone/issues/5658)).** Sender en kalder ingen kvote-tabel (seasonTransition.js's `auto_calendar_enabled`-fase og en pulje-aktivering i en frisk sæson), afleder `tierCalendarMaterializer.js` kvoten med `tierGameDayQuotasFor(realDays)`. Før faldt den tilbage på `TIER_GAME_DAY_QUOTA`, og division 4 fik en kortere løbsdags-akse end de andre. `seasonCalendarGate.gatePlan` dømmer nu også §1d (samme antal løbsdage, og = sæsonens mål) og blokerer auto-stien. CLI'en gater samme regel i scorecardet. Hverken CLI- eller auto-stien bruger `TIER_GAME_DAY_QUOTA` længere; kun de historiske reparations-scripts (#2251/#2276) spreder den stadig ind under deres egen division 4-kvote.

> **Kvoten skal rammes EKSAKT (ejer-beslutning 3/9, #4270 — lukker det tidligere §11 punkt 4).** Hverken 99 eller 101 procent: kvoten ER det antal løbsdage divisionens tidsplan har. Leverer en division færre, står der tomme slots; leverer den flere, er tætheden brudt.
>
> Gaten er `detectQuotaViolations` i `backend/lib/calendarPlacementGates.js`. Den er et **hårdt krav uden override** og stopper `--apply`; dry-runnet kører videre, så afstanden kan måles (§5b's katalog-lofter lukkes ikke af en gate).
>
> Historik: målt i prod 30/8 leverede **D3 85 af 93 (91,4 %)** uden at nogen gate sagde fra. Målt på S4's 28-dages plan 3/9 rammer **alle fire divisioner 100 %** — gulvet koster altså ingenting i dag og fanger næste gang en division sulter.

### 1c. Målt form af live sæson 3 (30/8)

Én repræsentativ pulje pr. division. Alle puljer i samme division er identiske (#2276 verificeret).

| | Løb | Etaper | Kalenderdage | Løbsdage | `game_day` |
|---|--:|--:|--:|--:|---|
| D1 (1 pulje) | 37 | 155 | 31 | 86 | 0-85 |
| D2 (2 puljer) | 46 | 124 | 31 | 64 | 0-63 |
| D3 (4 puljer) | 40 | 85 | 31 | 54 | 0-53 |
| D4 (8 puljer i S3; 4 fra S4, §1f) | 30 | 62 | 31 | 31 | 0-30 |

Alle fire divisioner har løb på alle 31 kalenderdage, så §2's ejer-regel om ingen løbsfrie dage holder. D4 kører præcis 1 løbsdag pr. kalenderdag, som `minGameDaysPerRealDay(4) = 1` foreskriver. Målt 0 brud på `TIER_OVERLAP_CAP` i alle fire divisioner.

### 1d. Samme antal løbsdage i alle fire divisioner (ejer-beslutning 6/9, mål sat 15/9, [#4845](https://github.com/NicolaiDolmer/CyclingZone/issues/4845))

**Ejeren ordret 6/9 (reglen):** *"Det skal være samme antal dage ind i spillet. Men divisionerne behøves ikke nødvendigvis at køre lige mange løb. Altså det kan sagtens være, at divisionerne der er lidt lavere, de bare får flere muligheder for at træne."*

**Ejeren ordret 15/9 (tallet):** 140 løbsdage pr. sæson i alle fire divisioner, ikke 80 — *"jeg vil ikke have at dette laver om i løbskalenderen"*, altså antal LØB pr. division er urørt. Kilde: [`docs/TRAINING_RULES.md` §13.3](TRAINING_RULES.md#133-ejerens-beslutninger-159-design-session-8-kort-ét-ad-gangen-låste-genåbn-ikke) beslutning 2 + [#4850](https://github.com/NicolaiDolmer/CyclingZone/issues/4850)s kommentar 15/9. 140 = 28 løbsdatoer × D1's 5 slots.

**Reglen:** løbsdags-aksens LÆNGDE (`max(game_day) + 1`) skal være det samme tal i alle fire divisioner. Løbsdage uden løb er rene træningsdage. Antallet af LØB må gerne være forskelligt — kvoten (§1b) er uændret.

**Hvorfor den findes:** når trænings-ticket bliver løbsdagen ([#4846](https://github.com/NicolaiDolmer/CyclingZone/issues/4846)), er antallet af løbsdage lig antallet af trænings-ticks pr. sæson. Målt på S4-dry-runnet 11/9 havde D1 80 løbsdage mod D2/D3/D4's 56 — altså 43 % mere udvikling i D1 end i D4 for det samme spil. Det er ikke en balance-nuance, det er spillets udviklingstakt.

| Hvor | Hvad |
|---|---|
| Målet (data) | `SEASON_RACE_DAY_TARGET` i `backend/lib/calendarRaceDayTargets.js` — S4 = **140**, S5 = **160** (ejer-go 14/10, se nedenfor) |
| Mekanik i pakkeren | `padAxisWithTrainingDays` i `raceCalendarLanePacker.js` — efterbehandling, ikke en binding (se §1e) |
| Gate | `detectRaceDayEqualityViolations` — **hårdt krav uden override**, stopper `--apply` (som §1b) |
| CLI | `node scripts/buildSeasonCalendar.js --season 4 --first-day 2026-09-28 --race-day-target 140` (udelades flaget, bruges sæsonens eget mål; `--race-day-target 0` slår reglen fra) |

**Målet kan ikke sættes under den højeste divisions naturlige antal.** D1's 80 løbsdage er ikke et valg: en Grand Tour skal have sine 21 etaper inden for `MAX_GT_SPAN_DAYS` kalenderdage, og det kræver netop de mange løbsdage pr. kalenderdag. De tre andre divisioner fyldes derfor OP — aldrig omvendt.

**Og målet kan ikke sættes under `løbsdatoer × den tætteste dags naturlige antal løbsdage`** (#5267, 20/9). Træningsdagene fordeles jævnt, så hver kalenderdato har kvoten `mål / løbsdatoer`, og padding kan kun TILFØJE løbsdage. Har en dato allerede flere end sin kvote, kan den ikke fyldes ned — så bliver aksen længere end målet, og det rapporteres (`raceDayPerDateDeviations`, `raceDayPaddingHeld: false`) og fælder §1d's gate i stedet for at blive rundet væk. For S4 er 140 = 28 × 5, og 5 er D1's density, altså loftet for hvor mange løbsdage én dato kan bære.

**Træningsdagene fordeles jævnt: 5 løbsdage på HVER kalenderdato (ejer-valg 20/9).** Prisen er at en tom løbsdag også må ligge inde i et etapeløbs forløb — se §1e-b nedenfor for begge sætningers nye ordlyd.

**S5 = 160 (ejer-go 14/10, [#6367](https://github.com/NicolaiDolmer/CyclingZone/issues/6367)).** Tallet er spillervendt (træningens budget-deler, skader, sæsonskiftet). Det er samme regel som S4's 140, regnet på S5's låste vindue: 32 løbsdatoer (onsdag 28/10 → lørdag 28/11, #5833) × 5 løbsdage pr. dato (§1e-b). Briefens 64 (D2-D4's naturlige tal) kan ikke nås: D1's naturlige pakning har langt flere løbsdage, og padding kan kun tilføje (§1d); et mål der ikke er et multiplum af løbsdatoerne fordeles ikke jævnt og bryder §1e's træningsrytme. Målt i den offline tørkørsel med `--race-day-target 160`: 160 i alle fire divisioner, §1e grøn. Med målet sat dømmer scorecardet §1d for S5, så `--apply` stopper hvis en division ikke rammer 160.

#### 1d-vægen er væk (#5267, 19/9) — men kun fordi målet holdt op med at være en søgebinding

Fra 11/9 til 18/9 var §1d bygget som **R12: en binding inde i selve søgningen**. Den kostede, og prisen var målt: så snart der var sat et mål, re-søgte pakkeren HELE divisionens placering for at skaffe punkter hvor intet løb er i gang. D1's 32 løb / 140 etaper blev spredt fra 80 til 106 løbsdage MED løb, og mindste-overlap-gulvet (§1/[#3329](https://github.com/NicolaiDolmer/CyclingZone/issues/3329)) faldt i alle fire divisioner (D1 26,4 % · D2 20,9 % · D3 13,5 % · D4 13,5 % mod gulvene 45/55/40/40). Samtidig kunne D1 slet ikke nå 140 med `MAX_GT_STAGES_PER_DAY = 4`.

**Fixet ([#5267](https://github.com/NicolaiDolmer/CyclingZone/issues/5267), ejer-kort 19/9): målet er en EFTERBEHANDLING, ikke en binding.** Søgningen finder først den naturlige pakning — den der har kørt siden #4236 — og bagefter lægges der kun tomme løbsdage på (`padAxisWithTrainingDays`). Det flytter pr. konstruktion ikke et eneste løb, så alle placeringsregler er de samme som uden målet. *(HVOR de tomme løbsdage lægges blev afgjort 20/9: jævnt pr. kalenderdato, se §1e-b. Frem til da lå de kun dér hvor intet løb spændte henover.)*

Målt 19/9 (dry-run, S4, prod-kataloget, mål 140) — hele tabellen står i [`docs/audits/2026-09-19-5267-proevepakning.md`](audits/2026-09-19-5267-proevepakning.md):

| | Løbsdage i alt | Med løb | Træningsdage | Løb på samme løbsdag (≥2) | Gulv | Etaper pr. kalenderdato |
|---|--:|--:|--:|--:|--:|--:|
| D1 | 140 | 80 | 60 | 56,3 % ✅ | 45 % | 5 (præcis) |
| D2 | 140 | 56 | 84 | 78,6 % ✅ | 55 % | 4 (præcis) |
| D3 | 140 | 56 | 84 | 50,0 % ✅ | 40 % | 3 (præcis) |
| D4 | 140 | 56 | 84 | 50,0 % ✅ | 40 % | 3 (præcis) |

Tre ting der ikke længere er sande, og som ikke skal genåbnes på det gamle grundlag:

- **`MAX_GT_STAGES_PER_DAY` er ikke længere vægen.** Den bandt kun fordi de tomme løbsdage skulle presses ind i kalenderdatoernes egen kvote. D1 når 140 med loftet urørt på 4.
- **`TIER_MULTI_RACE_DAY_MIN_SHARE` skal ikke sænkes.** Gulvene holder på den naturlige pakning i alle fire divisioner. Forslaget fra 18/9 om at sænke dem ville have skjult roden.
- **Målet 112 er ikke længere nødvendigt som kompromis.** Ethvert mål ≥ den højeste divisions naturlige antal kan nås. 140 står som ejerens beslutning 15/9.

**Målet kan stadig ikke sættes under den højeste divisions naturlige antal.** D1's 80 løbsdage er ikke et valg: en Grand Tour skal have sine 21 etaper inden for `MAX_GT_SPAN_DAYS` kalenderdage, og det kræver netop de mange løbsdage pr. kalenderdag. De tre andre divisioner fyldes derfor OP — aldrig omvendt.

---

### 1e. Træningsrytmen måles på BLOKKE, ikke pr. kalenderdato ([#5267](https://github.com/NicolaiDolmer/CyclingZone/issues/5267), 19/9)

Da målet var en søgebinding, var der også et loft for hvor mange tomme løbsdage en division måtte lægge PR. KALENDERDATO. Det loft er fjernet sammen med bindingen: det var kun opfyldeligt fordi søgningen re-pakkede hele divisionen, og netop den re-pakning var problemet.

**Det kravet handler om, er noget andet:** der må ikke gå lang tid uden en træningsdag. Det måles som **den længste række kalenderdatoer i træk helt uden en træningsdag** (`longestDateStreakWithoutTraining`).

| Hvor | Hvad |
|---|---|
| Loftet (data) | `MAX_DATES_WITHOUT_TRAINING_DAY` i `backend/lib/calendarRaceDayTargets.js` |
| Gate | `detectTrainingDayStreakViolations` — stopper `--apply`, kun når sæsonen HAR et mål |
| Rapportering | Scorecardets §1e-linje pr. division (dry-run + CI) |

**Målt 20/9 (S4, mål 140, den jævne fordeling):** D1 **1** · D2 **0** · D3 **0** · D4 **0** kalenderdatoer. Loftet er sat lige over den værste, så en fremtidig ændring der gør rytmen dårligere går rødt. Tallet er en regressionsvagt, ikke et kvalitetsmål — samme disciplin som `TIER_MULTI_RACE_DAY_MIN_SHARE`.

> **Loftet var 24 indtil 20/9**, målt på den afviste vej hvor træningsdagene kun måtte ligge dér hvor intet løb var i gang (D1 16 · D2 11 · D3 23 · D4 11). Netop den klumpning er dét ejeren fravalgte, så loftet fulgte med ned: et loft på 24 ville i dag lade en regression på 23 datoer passere tavst.

#### 1e-b. 5 løbsdage på HVER kalenderdato — den ene vej (ejer-valg 20/9)

**Status: valgt og bygget.** Der er ikke to varianter bag en kontakt: den afviste vej ("måde A", træningsdage kun i hullerne) er FJERNET fra koden, sammen med R13's synkroniserede etapeløbs-blokke. Målingerne af begge bliver stående i audits — [`2026-09-19-5267-proevepakning.md`](audits/2026-09-19-5267-proevepakning.md) (A + R13) og [`2026-09-19-5267-proevepakning-jaevn.md`](audits/2026-09-19-5267-proevepakning-jaevn.md) (den valgte).

**Hvad den gør:** efter den naturlige pakning fyldes HVER kalenderdato op til `mål / løbsdatoer` løbsdage (140/28 = 5). Inden for en dato bruges først de positioner hvor intet løb spænder henover, derefter positionerne inde i et spænd. Målt: alle fire divisioner rammer 5–5 med **uændrede** løb, etaper pr. dato og overlap. Længste stime uden en træningsdag falder fra 16/11/23/11 til **1/0/0/0** datoer.

**Prisen er to sætninger der har fået en ny ordlyd:**

| Regel | Ordlyd før 20/9 | Ordlyd i dag |
|---|---|---|
| Ejer-reglen 25/8, løbsdage i træk | *"Hvis et løb har fire etaper, skal løbsdagene ligge i træk … Løbsdag 4-5-6-7."* | Et løbs etaper ligger i træk blandt de løbsdage der **bærer et løb**. En tom løbsdag bryder ikke rækken — der kommer ingen anden løbsdag med løb imellem. |
| Tom løbsdag og løbsforløb | En tom løbsdag må kun ligge dér hvor **intet løb er i gang**. | En tom løbsdag må ligge **inde i** et etapeløbs forløb. Den er ikke en hviledag i løbet. **Alle andre ryttere træner.** Ryttere der kører løbet er bundet; de **træner**, hvis de har en etape på samme dato, og **hviler** kun på hele datoer uden etape (ejer-præcisering 28/9, valg A, #5267). |

Bindingen bærer allerede den nye ordlyd: `race_entry_days_rebuild()` binder rytteren på HELE forløbet fra første til sidste etape (#4173 → #4217 → ejer-beslutning 3/9 i #4209), så en indsat tom løbsdag inde i forløbet får sin bindingsrække automatisk.

> **ÅBENT, OG DET SKAL LUKKES SAMMEN MED #4846 FASE B4 — ikke bagefter.** Verificeret i koden 20/9:
> - `trainingRaceDayTick.js`'s `resolveTeamRaceDay` udleder holdets løbsdag af **`race_stage_schedule`**, som kun har rækker for løbsdage MED løb. En indsat træningsdag har ingen række, så i dag udløser den **slet ingen** træning — hverken for bundne eller frie ryttere. Det er dét B4 skal rette ved at drive sweepen af løbsdags-aksen (140 dage).
> - `dailyTrainingEngine.js` afgør "kørte rytteren i dag" på **`race_results`**, ikke på `race_entry_days`. På en tom løbsdag inde i et etapeløbs forløb har den bundne rytter ingen resultat-række, så han ville få et normalt træningstick i stedet for at hvile.
>
> De to ting hænger sammen: i det øjeblik B4 lader aksen drive sweepen, SKAL rytter-filteret (`race_entry_days` for (rytter, sæson, løbsdag)) være med i samme ændring. 79–91 % af træningsdagene ligger inde i et forløb, så det er ikke et særtilfælde — det afgør næsten hver eneste træningsdag. Kalenderen er korrekt; det er forbruget af den der mangler. Se [`docs/audits/2026-09-19-5267-proevepakning-jaevn.md`](audits/2026-09-19-5267-proevepakning-jaevn.md) §5.

**Synkroniserede etapeløbs-blokke (R13) er afvist med tal og fjernet fra koden.** Antallet af samtidige etapeløb skal gå op i divisionens etaper pr. dato; kun D2 kan det. Målt 19/9: D1 fandt ingen lovlig pakning, D3 faldt til 27,3 % og D4 til 35,5 % mod overlap-gulvet på 40 %. Med den jævne fordeling er etapeløbs-kæden ikke længere et problem der skal løses i søgningen. Detaljer: [`2026-09-19-5267-proevepakning.md`](audits/2026-09-19-5267-proevepakning.md) §3.

#### 1e-c. Træningens dato-kontrakt dømmer kalenderen fra S6 ([#8914](https://github.com/NicolaiDolmer/CyclingZone/issues/8914), ejer 30/11)

Træningen afregner højst **5 træningsdage pr. kalenderdato** (dato-loftet, [`TRAINING_RULES.md` §13.3b](TRAINING_RULES.md)). En kalender med flere løbsdage end datoer × 5 mister derfor de overskydende løbsdage: datoens første løbsdage uden etape springes over (S6: 135 trænede løbsdage af 140, ejer-godkendt design A 30/11). Ville en oversprunget løbsdag have en etape, fejler træningen højt (`TrainingDateSpanError`) i stedet for at droppe den.

Fra S6 (`trainingDateContractApplies`) dømmer kalendervagten (`backend/lib/trainingCalendarGuard8914.js`) den planlagte seniorkalender med samme regel som sweepen:

- hver dato giver præcis 5 træningsdage (`cardinality`);
- ingen løbsdag med etape springes over (`stage_day_dropped`, gælder også ungdommen);
- ingen seniorpulje mangler etape på en dato inde i sæsonen (`no_span`).

`tierCalendarMaterializer.js` nægter `--apply` ved brud (tørkørslen viser dem), og den gyldne kalender-diff dømmer med `--season N` efter samme prædikat; S3-S5 måles, men dømmes ikke. Morgendagens dato prøves desuden hver time af et read-only varsel (cron `training-date-forecast`), der alarmerer Sentry og Discord-ops dagen før. Kompensation for S6's 5 løbsdage er ikke besluttet (afgøres efter 4/12).

### 1f. Hvilke puljer får en kalender fra S4, og truppernes egen kalender ([#5644](https://github.com/NicolaiDolmer/CyclingZone/issues/5644), ejer 24/9)

**Seniorpyramiden er 1/2/4/4 fra S4** ([#4592](https://github.com/NicolaiDolmer/CyclingZone/issues/4592), ejer 24/9): *"D4 går fra 8 til 4 puljer, fyldes med AI-hold fra start og har løb fra dag ét."* Derfor:

| Pulje | Kalender? | Kilde |
|---|---|---|
| D1, D2 | altid | `poolHasCalendar` (`divisionCalendarGenerator.js`) |
| D3 | kun med mindst én ægte manager | uændret |
| D4 (aktiv) | **altid**, også uden ægte managers | nyt 24/9 — spejler AI-fyldet (#5642) |
| pensioneret (`league_divisions.retired_at` sat) | **aldrig**, heller ikke via `forceTiers` | nyt 24/9 — D4 E-H |

Alle puljer i en division kører stadig den samme kalender (#2276), så D4's løbstal halveres (fire puljer i stedet for otte), mens løbene pr. pulje og de 140 løbsdage er uændrede. `buildSeasonCalendar.js` stopper en seniorkørsel fra S4 hvis antallet af puljer med kalender ikke er præcis 1/2/4/4 (`SENIOR_CALENDAR_POOLS_FROM_S4`), fordi det betyder at kalenderen køres før sammenlægningen og pensioneringen.

**Kalenderen skrives før sæsonen er slut ([#5795](https://github.com/NicolaiDolmer/CyclingZone/issues/5795), ejer 26/9).** `--target-structure s4` planlægger mod S4's målstruktur: de D4-puljer som `retireD4PoolsS4.js` pensionerer ved "Afslut sæson" (de fire med højest `pool_index`, samme regel som scriptet, `lib/calendarTargetStructure.js`), behandles i planen som pensionerede (`cutoverRetiredPoolIds` i materializeren) og får ingen løb. Databasen røres ikke. Planen er den samme som efter en rigtig pensionering (test i `tierCalendarMaterializer.test.js`), og efter `--apply` fejler post-verify'en hvis en af de puljer har fået løb. Flaget gælder kun senioren og kun fra S4. Se `SEASON_CUTOVER_RUNBOOK.md` trin 1.

**Fra S7 spørger kalenderen selv sæsonskiftet ([#9431](https://github.com/NicolaiDolmer/CyclingZone/issues/9431)).** `buildSeasonCalendar.js` bruger sæsonskiftets egen beregning (`lib/cutoverSeniorPools9431.ts`, kun læsning) til at finde de ekstragrupper, der lukker ved skiftet, og springer dem over. Ingen gruppe er nævnt ved navn, og intet flag skal huskes. Kørslen stopper uden override, hvis tilstanden ikke kan læses, hvis sæsonskiftet selv ville stoppe på plads, hvis det værste udfald af op- og nedrykningen ikke er plads til før sidste etape, eller hvis en gruppe får sine første eller mister sine sidste managere ved skiftet.

**Truppernes kalender (U23 og junior, [#2492](https://github.com/NicolaiDolmer/CyclingZone/issues/2492) Y5).** Ejer 15/9 (spec 2026-09-15 §10.5) og [`YOUTH_RULES.md`](YOUTH_RULES.md) §2.3: U23 kører 1-2 løb om ugen, junior 1, på 140 løbsdage hvor de fleste er rene træningsdage. Bygges med `buildSeasonCalendar.js --squad u23|junior` EFTER seniorkalenderen:

- **Katalog:** kun truppens egne rækker (`race_pool.squad`). Navne-dedup gælder inden for truppen, ikke på tværs af trupper (spec §4.2).
- **Én kalender pr. trup og tier:** alle truppens grupper i samme tier deler samme kalender, præcis som seniorens puljer. I S4 er det ca. 9 grupper à 24 i tier 1 pr. trup (ejer 24/9), og de kører samme løb på samme tid.
- **Tæthed (`SQUAD_CALENDAR` i `calendarTierCaps.js`):** løb tælles efter start-dato pr. kalenderuge; U23 skal ligge på 1-2 og junior på 1 i hver uge. Andelen af datoer med en etape har et loft pr. trup (oprindeligt halvdelen, "de fleste er rene træningsdage"; fra #6667 se nedenfor). Aldrig to ungdomsløb samtidig, fordi en ungdomstrup kun har få ryttere. Udvalget er prestige-først som seniorens, og rækkefølgen følger løbenes rigtige dato.
- **U23 over junior + byggeregler ([#6667](https://github.com/NicolaiDolmer/CyclingZone/issues/6667), ejer 15/10):** U23 kører flere løbsdatoer end junior (loft ~18 mod ~12 af S5's 32 datoer, `maxRacingDayShare` pr. trup). To hårde regler i `squadCalendarPacker.js`: ingen ny start dagen efter et etapeløb slutter, og sæsonens sidste uge (de sidste 7 datoer) har altid en ungdomsetape. Ligger en ungdomsetape inden for en halv time af seniorens første etape på datoen (sæsonens første dag, hvor planlægningsvinduet skubber begge), flyttes den til sin egen tid (#5893).
- **Løbsdags-aksen:** samme mål som senioren (140), fem løbsdage pr. dato (§1e-b). Ungdomsetapen ligger på datoens første løbsdag; resten er rene træningsdage.
- **Tider:** én etape-tid pr. trup, på halve timer, så den aldrig rammer samme minut som en senior-slot. Sæsonens første og sidste dag følger §2f som seniorens.
- **Gates:** kalender-invarianterne, identiske grupper, planlægningsvinduet (§2f) og tætheden ovenfor er hårde. Seniorens dæknings-gulve, K-B-komposition, scorecard og realisme-bånd er kalibreret mod divisionerne og er kun måling for en trup (spec §4.3).
- **`--replace-existing` er pr. trup:** en kørsel sletter kun sin egen trups løb. Før #5644 slettede den hele sæsonen.

---

### 1g. Dagligt etape-loft i scheduleren følger kalenderen ([#6764](https://github.com/NicolaiDolmer/CyclingZone/issues/6764), 18/10)

`stageScheduler.js` kører højst `max(62, ceil(dagens planlagte etaper × 1,5))` scheduler-etaper pr. dansk døgn, for alle trupper tilsammen. 62 er gulvet (fuld seniorpyramide 41 + 50 %). "Planlagt" = `race_stage_schedule`-rækker med `scheduled_at` i døgnet [midnat, næste midnat), uden status-filter, så loftet ikke skrumper i løbet af dagen. Fejler tællingen, gælder gulvet (logget og sendt til Sentry én gang pr. døgn). Loftet er et værn mod en løbsk loop, ikke pacing: kalenderen bestemmer tempoet. Lasttesten (#6275) målte 57 planlagte etaper på de travleste dage allerede ved 1x.

Fra S7 måler generatoren de pakkede træningspladser før dato-loftet. Seniorkalenderen skal have fem pladser og mindst én etape på hver løbsdato. Ungdomsløbene kan have løbsfrie datoer, og hver etapes plads skal høre til dens kalenderdato. Kalenderkontrollen afviser mere end fem etapepositioner i samme pulje på samme dato, også hvis to etaper deler en plads. [Ejerens valg om sjette etape](https://github.com/NicolaiDolmer/CyclingZone/issues/9302#issuecomment-7517626838). Før aktivering kontrolleres det gemte skema for aktive manageres puljer. Kun sæsonens første søndag er overgangsdag. S22 kræver atomisk publicering af aktiv sæson, rangliste og træningsåbning efter bekræftet sæsonafslutning, nulstillinger og planoverførsel. Admin, script og det automatiske skifte bruger samme kalenderkontrol før publiceringen. Databasetrinnet kontrollerer også antallet af faktiske etapepositioner i transaktionen. Publiceringen afventer varige afslutnings- og nulstillingsbeviser. [Ejerens præcisering](https://github.com/NicolaiDolmer/CyclingZone/issues/9302#issuecomment-7515610913).

### Forberedelse og publicering fra S7

Cron læser `season_cutover_enabled` frisk før hvert forsøg. Fravær, læsefejl og en slukket værdi holder automatisk sæsonskifte lukket. Ejeren beslutter aktivering i drift. Sæsonskiftets manuelle admin- og scriptindgange kræver fortsat afgangsbeviser og den samme publiceringsport.

**Skiftet starter kl. 17 (ejer 16/12, #9435).** `app_config.season_transition_planned_at` er starttidspunktet, dog aldrig før kl. 17 dansk tid, heller ikke hvis kalenderbygningen har gemt et tidligere klokkeslæt. Porten (`seasonCutoverStart9435.js`) sidder i `withSeasonCutoverWorker` og gælder derfor både cron, adminknapper og script. Et nyt skifte kræver, at tidspunktet er nået, og at det ligger på den afsluttende sæsons sidste træningsdato. Mangler det, er det ugyldigt, eller er det en rest fra en tidligere sæson, starter skiftet ikke. Et skifte, der allerede er i gang, kan altid genoptages.

Derefter skal alle løb, resultater, auktioner, handler, frigivelser og holdte beløb være afsluttet. Er kontakten `auctions_cross_season_8875` tændt, holder kun en auktion på en rytter, der stopper karrieren, skiftet tilbage; resten holder pause (#8875, se `TRANSFER_MARKET_RULES.md`). Træning holder aldrig skiftet tilbage (ejer 22/12, #9704): den er kun lukket, mens skiftet kører, og åbne træningsdatoer afregnes bagefter (se `TRAINING_RULES.md`). Før #9704's migration er i databasen, kræves tidligere træningsdatoer stadig afsluttet. Skiftet har sit eget minutjob (`seasonCutoverTick9435.js`), så en fejl i træningens afregning ikke holder det tilbage. Jobbet sender kl. 16.45 og 16.55 en liste over det, der mangler, en alarm med årsag, hvis skiftet venter, fejler eller går i stå efter kl. 17, og en besked, når den nye sæson er åben.

Tilsigtede afvigelser fra den gamle kæde på `origin/main` (`349ddb1d7`):

| Trin | Gammel kæde | Fælles kæde fra S7 |
| --- | --- | --- |
| Aktiv sæson | S7 bliver aktiv før starttrinnene. | S6 er aktiv under starttrinnene. S7 er kommende, indtil status, rangliste og træningsadgang kan publiceres samlet. |
| Sponsor og løn | Beregnes med S7 aktiv. | Får S7-id og nummer direkte. Sponsorens forrige slutstilling hentes fra S6. |
| Kontrakter | Sponsorfornyelse bruger næste sæson. AI-fornyelse og udløb bruger den afgående sæson. | Samme eksplicitte sæsonvalg. Visning af sponsortilbud kan stadig se den aktive kalender. Vedvarende kontraktberegning bruger målsæsonens etaper. |
| Bestyrelse og akademi | Testreset og akademiets afledning kan læse den aktive sæson. | Testreset, ungdomsoprykning, optag og kandidat-afledning får S7 eksplicit. |
| Progression, kalender og tilmelding | Kaldes efter aktivering og får S7. | Samme målsæson gives eksplicit, mens den stadig er kommende. |
| Træningsplaner | Fortsættende aktive planer kopieres som del af den gamle kæde. | Publiceringen kopierer de senest gemte planer inklusive hvile og åbner træning i samme transaktion. Et valg, der allerede er gemt for målsæsonen, bevares. Fejler publiceringen, kan planer redigeres i den aktive sæson og følger med ved næste forsøg. |
| Rangliste | Rollover ligger før starttrinnene. | Den eksisterende rangberegning køres til sidst, i publiceringstransaktionen sammen med sæsonstatusserne. Sponsor og løn anvender slutstillingen og læser ikke den nye globale rangliste. |
| Efter publicering | Spiller- og Discord-beskeder sendes fra skiftekaldet. | Spillerbeskeder har varige sæsonnøgler. Discord-hændelser lægges i den eksisterende outbox med en varig kvittering. |

Den uafbrudte PG17-prøve i `scripts/seasonTransitionRank9302.pg.test.mjs` bruger to kopier af samme syntetiske S6→S7-fixture. Hovedgrenens kode er fastlåst til `a375c6a23` og kører med de fælles migrationer. S7-kæden bruger desuden #9302-migrationerne. Før løn og sponsor er S7 aktiv med et færdigt ranglistesnapshot på main. Med #9302 er S6 aktiv, og S7-snapshottet er tomt indtil publicering. Ved afslutning sammenligner testen ranglisterækker, slutstilling, puljer, bestyrelsens tællere, finansposteringer og saldi samt rytternes kontrakter, tilstand og progression. Den gamle admin-afslutning bruger sin kørselsdato som S6-slutdato, mens den fælles kæde udleder den fra S7-starten. I fixturen afsluttes S6 den 26/12, og S7 starter den 27/12 i begge forløb. Main lader hvileplanen blive i S6. #9302 fører den også med over i S7. Kalendrene er lagt ind før prøven, og akademi og opfyldning med nye AI-hold måles ikke her.

En tredje kopi af samme fixture gennemløber S7-kæden med reelle processtop. Prøven afbryder blandt andet efter den første af to divisionsflytninger i `processSeasonEnd`. Det andet hold flyttes under genoptagelsen, hvorefter sluttilstanden sammenlignes med den uafbrudte S7-kæde.

Tabellen beskriver kontrakt og rækkefølge. Sammenligningen af genoptagelse med en uafbrudt fixture handler om den fælles kæde fra S7.

## 2. Sæsonens rammer

| Regel | Værdi | Låst | Kilde |
|---|---|---|---|
| **Sæsonvindue fra S7** | 28 kalenderdatoer fra søndag til lørdag. Søndag er overgangsdag i den nye sæson uden løb. Første løbsdato er mandag og vinduet har 27 løbsdatoer. | **ejer 8/12** | [#9289](https://github.com/NicolaiDolmer/CyclingZone/issues/9289), [#9302](https://github.com/NicolaiDolmer/CyclingZone/issues/9302), `resolveSeasonWindow` i `calendarStartDate.js` |
| **Løbsdatoer, sæson 6** | **27** (man 30/11 → **lør** 26/12), **med løb i julen** | **ejer 26/11** | [#5841](https://github.com/NicolaiDolmer/CyclingZone/issues/5841), `SEASON_RACE_DAYS_DEFAULT` + `SEASON_RACE_DATES` i `calendarStartDate.js`; mål 140 løbsdage i `SEASON_RACE_DAY_TARGET` (§1d) |
| **Sæsonen slutter med endagsløb, fra S6** | sæsonens sidste løbsdag med løb bærer kun endagsløb; Vueltaen er aldrig sidste løb | **ejer 26/11** | #5841, binding R19 i `raceCalendarLanePacker.js`, gate `detectSeasonPlacementRuleViolations` |
| **Løbsdatoer, sæson 5** | **32** (ons 28/10 → **lør** 28/11) | **14/10** | [#5833](https://github.com/NicolaiDolmer/CyclingZone/issues/5833) (forum-afstemning). Ikke i `SEASON_RACE_DAYS_DEFAULT`: `--last-day 2026-11-28` skal med ved `--apply` |
| **Løbsdatoer, sæson 4** | **28** (man 28/9 → søn 25/10) | **3/9** | [#4270](https://github.com/NicolaiDolmer/CyclingZone/issues/4270), `SEASON_RACE_DAYS_DEFAULT` i `calendarStartDate.js` |
| Løbsdatoer pr. sæson (S3) | 31 (28/8-27/9) | 25/8 | [#4218](https://github.com/NicolaiDolmer/CyclingZone/issues/4215) |
| **Løb hver kalenderdag** | **ingen løbsfri dage inde i løbsvinduet i seniordivisionerne. Fra S7 ligger overgangsdagen før første løbsdato.** | 25/8 | [#4218](https://github.com/NicolaiDolmer/CyclingZone/issues/4215) |
| **Sæsonen slutter, fra S5** | **altid en lørdag** (erstatter søndagsreglen fra S5; søndag afvises) | **14/10** | [#5833](https://github.com/NicolaiDolmer/CyclingZone/issues/5833), `seasonFinishWeekday` i `calendarStartDate.js` |
| Sæsonen slutter, S1-S4 | altid en søndag (uændret; S4 slutter søndag 25/10) | 23/8 | [#4131](https://github.com/NicolaiDolmer/CyclingZone/issues/4131) |
| Bufferdag efter cutover | 1 dag uden løb | 18/8 | [#3467](https://github.com/NicolaiDolmer/CyclingZone/issues/3467) |
| Puljer i samme division | deler identisk kalender-form | — | [#2276](https://github.com/NicolaiDolmer/CyclingZone/issues/2276) |
| Inaktiv manager | 30 dage uden login (`users.last_seen`, `backend/lib/managerActivity.js`) — parkeres uden for divisionerne ved sæsonskifte (S4, 28/9), frigør plads i puljen. Parkeringen (del 2) er IKKE bygget endnu, kun definitionen + rapportering | 2/9 | [#4592](https://github.com/NicolaiDolmer/CyclingZone/issues/4592), [#4307](https://github.com/NicolaiDolmer/CyclingZone/issues/4307) |

**Løb hver dag, ordret (ejer 25/8):** *"Jeg vil ikke have dage uden løb. I den nye sæson skal der være løb hver dag."*

Det er en regel om KALENDERDAGE, ikke løbsdage, og den gælder pr. division. En spiller i Division 4 skal have noget at se på hver eneste dag — ikke kun spillet som helhed. Det binder `realDays` sammen med kvoterne: **hver division skal have mindst lige så mange løbsdage som der er kalenderdage.** D4 havde 29 løbsdage over 27 kalenderdage (1,07/dag); over 31 dage ville den have 2 tomme dage, så kvoten skal hæves før generering, ikke bagefter.

**S4-vinduet, præcist (ejer 3/9).** Første løbsdag er **mandag 28/9** (S3 slutter søndag 27/9), og en mandags-start kan kun have længder der er hele uger: 21, 28, 35 eller 42. **31 findes ikke som mulighed** — mandag + 30 dage er en onsdag. 35 blev målt umulig: D3 leverede 50 af 105 løbsdage og fik 18 kalenderdage uden løb, altså §2's ejer-regel brudt i en hel division. 28 er den eneste lovlige længde der er målt grøn på dækning i alle fire divisioner. Tallet står som data i `SEASON_RACE_DAYS_DEFAULT`, så `buildSeasonCalendar.js` ikke kræver `--race-days` for S4; alle andre sæsoner får fortsat et udledt forslag ejeren skal bekræfte.

**Lørdag fra S5 (ejer 14/10 kl. 20:35, [#5833](https://github.com/NicolaiDolmer/CyclingZone/issues/5833)).** Efter forum-afstemningen (slutdag: lørdag flest stemmer; pause: 2 fridage) er S5 låst til **onsdag 28/10 → lørdag 28/11 = 32 løbsdatoer**. S6 følger samme regel: mandag 30/11 → lørdag 26/12, 27 løbsdatoer, **låst af ejeren 26/11** (#5841), med løb i julen og 140 løbsdage. 140 går ikke op i 27, så nogle datoer bærer en løbsdag mere end andre; skadernes varighed rundes derfor op (`injuryRaceDays.js`). Søndagsreglen (#4131) gælder kun S1-S4 og ændres ikke for en kørende sæson: S4 slutter søndag 25/10 som planlagt. Håndhævet i `resolveSeasonWindow(..., seasonNumber)`: til og med S4 skal sidste løbsdag være en søndag, fra S5 en lørdag (`SATURDAY_FINISH_FROM_SEASON`), og en S5 med søndags-slut **afvises** (bevidst, så den gamle regel ikke sniger sig ind). Uden sæsonnummer gælder søndag, så ældre S4-værktøjer er uændrede; `buildSeasonCalendar.js` sender altid `--season`. Det udledte forslag fra onsdag 28/10 er netop 32 (lovlige lørdags-længder: 25, 32, 39). Sæsonens sidste løbsdag har stadig de korte sæsonskifte-tider (§2f) — reglen følger datoen, ikke ugedagen, så den gælder nu om lørdagen.

> ⚠ **Længden er ikke længere 27.** Værdien stod låst på 27 fra 23/8 og blev ændret til 31 den 25/8, da sæsonstarten blev udskudt fra tirsdag 25/8 til fredag 28/8 med uændret slutdato søndag 27/9. Ændrer du startdatoen igen, skal `realDays` efterregnes: **antal løbsdatoer = slutdato − startdato + 1**, og slutdatoen skal ramme sæsonens slut-ugedag (søndag til og med S4, lørdag fra S5).

---

## 2b. Rytterbinding

| Regel | Værdi | Låst | Fil |
|---|---|---|---|
| Én rytter, ét løb | pr. **løbsdag** (`game_day`), ikke pr. kalenderdag | 25/8 | `no_rider_double_booking_day` |
| Flere løb pr. IRL-dag | tilladt | 25/8 | — |
| Etapeløb binder | **hele spændet, første til sidste etape** | 25/8 | `raceBinding.js` |

**Ordret (ejer 25/8):** *"På en IRL dag, må en rytter gerne køre mere end et løb. På en løbsdag må en rytter ikke køre mere end et løb."* og *"de skal altså ikke kunne deltage i noget andet undervejs."*

**Spænd, ikke mængde.** [#4173](https://github.com/NicolaiDolmer/CyclingZone/issues/4173) gjorde 24/8 bindingen til mængden af de løbsdage et løb faktisk kører. Det lod en rytter forlade et etapeløb midt i og køre et andet løb i springet — målt 25/8: 5.074 udtagelses-par på 1.694 ryttere, fx Julien Faure i Giro della Penisola (løbsdag 10-29) OG Milano-Riviera på løbsdag 14. Rettet i [#4217](https://github.com/NicolaiDolmer/CyclingZone/issues/4214).

> ⚠ **Springene i et løbs løbsdage er IKKE hviledage.** En løbsdag er et halvdags-slot, og slot-tælleren løber videre for de øvrige løb i puljen imens. La Corsa dei Due Mari kører 7 etaper på løbsdag 10, 13, 17, 20, 23, 27, 28 — over 6 kalenderdage. De spring kan ikke lukkes i kalenderen (løbet ville køre 7 etaper på to dage); de skal bindes. Kun 9 af 199 flerdagsløb har et ægte kalenderdags-hul, og de 9 er GT-hviledagene — som spænd-bindingen dækker af sig selv ([#4209](https://github.com/NicolaiDolmer/CyclingZone/issues/4209), verificeret mod prod og låst 4/9, se §3).

---

## 2c. Fri regenerering indtil sæsonen er aktiv. Derefter låst.

**Ejer-beslutning 19/9 2026 ([#5405](https://github.com/NicolaiDolmer/CyclingZone/issues/5405)), ordret:**
> *"Ja den må gerne laves inden og den må gerne laves om, hvis den ikke er korrekt. Vi skal lave en ordentlig kalender, ikke blot en kalender."*

En sæsons kalender må bygges tidligt og **regenereres frit, så længe sæsonen har status `upcoming`**. Fra det øjeblik sæsonen bliver `active`, er kalenderen **låst** — præcis som før. En `completed` sæsons kalender er historik og må aldrig omskrives.

**Reglen er en TILSTANDS-regel, ikke en tæller.** Det er dét der gør den håndhævbar uden et nyt felt: sandheden står allerede i `seasons.status`. #5405 tilføjer derfor hverken `calendar_generation_count` eller en migration — en tæller kunne komme i utakt med statussen, og så ville den være en ny fejlkilde frem for en guard.

### Den gamle regel, og hvad der erstattede den

| | Gammel (ejer 30/8) | Ny (ejer 19/9, #5405) |
|---|---|---|
| Antal regenereringer af en `upcoming` sæson | **højst 1** | **ubegrænset** |
| Efter aktivering | låst | **låst (uændret)** |
| Håndhævet i kode | **nej** — §2c's egen advarsel sagde det ligeud | **ja** — `buildSeasonCalendar.js` + `lib/seasonCalendarGate.js` |

Ejer-ordlyden 30/8 var *"To regenereringer er forbudt"*. Den er **erstattet for sæsoner der endnu ikke er aktive**. Begrundelsen bag den holder stadig — en regenerering trækker et nyt løbssæt fra kataloget, og alt hvad spillerne har bygget oven på det gamle sæt bliver forkert — men den skade kan kun ske når der ER noget bygget ovenpå. Det er præcis dét den nye erstatnings-gate måler i stedet for at gætte.

### Sådan er den håndhævet (#5405)

To gates, i rækkefølge. Begge er rene funktioner i `backend/lib/seasonCalendarGate.js`; I/O'et bor i `backend/scripts/buildSeasonCalendar.js`.

**1. Skrive-gaten** (`evaluateSeasonCalendarWriteGate`). Kun `upcoming` slipper igennem. `active`, `completed`, en ukendt eller tom status **og en sæson der slet ikke findes** nægtes alle — **fail-closed**. Findes rækken ikke, opretter `--apply` den som `upcoming` og kører gaten **igen mod den række der faktisk står i databasen**; gaten stoler aldrig på sit eget input.

**2. Erstatnings-gaten** (`evaluateCalendarReplacementGate`). En regenerering er en **ren erstatning**, ikke en tilføjelse. Den nægtes hvis nogen rækker peger på sæsonens løb — udtagelser (`race_entries`), resultater, præmier (`finance_transactions`), notifikationer (`race_notify_outbox`), bestyrelses- og karriere-hændelser, peak-planer, og resten af porten i `RACE_DEPENDENCY_TABLES`. **En tælling der ikke kunne måles er ikke nul**: den nægter også.

> ⚠ **Hvad `--apply` gjorde FØR #5405, og hvorfor det var værre end dubletter.** `materializeTierCalendars` dedup'er på `(pulje, pool_race)`, så en anden kørsel indsatte intet og sagde ingenting — en **tavs no-op**. Havde kataloget eller koden flyttet sig imellem de to kørsler, indsatte den kun differencen, og resultatet blev en **blanding** af den gamle og den nye kalender. Ingen af delene er en regenerering. Nu slettes sæsonens løb og kalender-form først, i børn-først-rækkefølge, efter et JSON-snapshot til `docs/snapshots/5405/`, med post-verify på 0 tilbage.

**Sletningen skal vælges eksplicit.** `--apply` alene stopper og fortæller hvad der ville blive slettet; `--apply --replace-existing` er det der rydder. Postgres-transaktioner findes ikke gennem supabase-js, så kæden er repoets egen (samme som #3546's wipe): snapshot → nul `teams.my_result_seen_race_id` → slet børn → slet `races` **scopet på `season_id`** → post-verify. Fejler et led, stopper kørslen før materialiseringen og snapshottet ligger på disken.

**Tørkørsler rører intet.** Uden `--apply` måles og rapporteres begge gates, og der skrives ikke en byte — heller ikke en tæller, et flag eller en lås. En nægtet gate gør tørkørslens exit-kode rød, så forskellen på "intet brud" og "brud vi valgte at måle videre på" er synlig.

**Hvad der stadig er tilladt uden at være en regenerering:** punkt-reparationer der ikke rører løbssættet (fx `calendarGameDayRepair`), og #2276's rest-af-sæson-rekonciliering når en ny pulje aktiveres (§2e).

> **Kvalitetskravet er ejerens, ikke scriptets.** "En ordentlig kalender" betyder at de røde punkter i tørkørslen skal frem som et ejer-kort med prod-tal **før** en generering — ikke at gaten skal lempes. Der køres ingen `--apply` uden et eksplicit ejer-go pr. kørsel (#5405).

---

## 2d. Sådan bygges sæson 4 (og enhver sæson efter den)

**Ét script, én kommando.** `backend/scripts/buildSeasonCalendar.js` er
vejen. `regenSeason3Calendar.mjs` var S3-specifik og skal ikke kopieres - dens hardkodede
`REAL_DAYS = 31` og `OWNER_FIRST_RACE_DAY` gælder kun S3.

```
# 0) GYLDEN KALENDER-DIFF - hvad har koden ændret siden sidst? (#4123, kræver intet login)
node scripts/dev/calendarGoldenDiff.mjs

# 1) tørkørsel - skriver ALDRIG, uanset flag
node scripts/buildSeasonCalendar.js --season 4 --first-day 2026-09-28

# 2) §6b's pr.-division-tilt (#4103) er SLÅET FRA og har ingen kommando her.
#    Ejer-beslutning 3/9: S4 bygges UDEN den. Tilten gør S4-planen målt dårligere og
#    giver et FALSKT blokerende fund i D2. Eksemplet stod her indtil 20/9 og blev
#    kopieret i god tro - det kostede en formiddags fejlsøgning (#5405). Skal den
#    alligevel måles en dag, tilføjes flaget bevidst - aldrig fra et eksempel her,
#    og aldrig som grundlag for et ejer-kort.

# 3) skrivning - kun efter ejer-go, og kun med en EKSPLICIT længde
#    S4 skrives FØR "Afslut sæson" med --target-structure s4 (#5795, §1f); flaget
#    skal også med i trin 1 og 4, så længe D4 E-H ikke er pensioneret.
node scripts/buildSeasonCalendar.js --season 4 --first-day 2026-09-28 --race-days 28 --target-structure s4 --apply

# 4) REGENERERING af en sæson der allerede HAR en kalender (§2c, ejer 19/9).
#    Uden --replace-existing stopper trin 3 og printer hvad der ville blive slettet.
node scripts/buildSeasonCalendar.js --season 4 --first-day 2026-09-28 --race-days 28 --apply --replace-existing
```

Trin 4 findes kun fordi §2c blev ændret 19/9. Det er en **sletning** af sæsonens nuværende
løb og kalender-form, og den kræver sit eget ejer-go — ikke det samme go som trin 3. Kør
altid trin 1 igen umiddelbart før: erstatnings-gatens tal er en måling, ikke en hukommelse.

### Samme faste frø på alle veje (fra S7, [#9431](https://github.com/NicolaiDolmer/CyclingZone/issues/9431))

Frøet afgør hvilke løb en division får. Værktøjet bygger med `FIXED_CALENDAR_SEED` (`calendarTierCaps.js`), som også er materializerens default. Admin-knappen og dens preview brugte sæsonnummeret som frø og kunne derfor bygge en anden kalender end den, ejeren havde set. Fra S7 bruger de samme faste frø (`calendarSeedForSeason`), og admin-vejen afviser at skrive med et andet. Et andet frø er kun til måling: det kan flytte et af Division 1's løb, som ungdommens mini-udgaver hænger på.

### Ejeren ser kalenderen før `--apply` (`--dump-plan`, 15/10)

`--dump-plan <fil>` gemmer tørkørslens plan som JSON (samme plan som `--apply` skriver: løb, etaper, tider, profiler pr. division). Den bruges til at vise ejeren kalenderen visuelt og holde den op mod forrige sæson, før skrivningen godkendes (S5 15/10). Flaget kræver en filsti og stopper ellers med exit 2, før der planlægges. Det skriver kun en lokal fil og ændrer intet i prod.

### Trin 0: den gyldne kalender-diff (obligatorisk, [#4123](https://github.com/NicolaiDolmer/CyclingZone/issues/4123))

**Kør den FØR tørkørslen.** Spørgsmålet "hvad har koden ændret siden sidste gang nogen
kiggede?" skal besvares **inden** en generering, ikke bagefter i en scorecard-rapport ingen
sammenligner med noget. §2c's nye regel gør en regenerering billigere, ikke gratis: hver
omgang er stadig en sletning af det spillerne kan se, og en kode-ændring ingen har
opdaget er præcis dét diff'en findes for at fange.

`backend/scripts/dev/calendarGoldenDiff.mjs` genererer kalenderen **100 % offline** fra
`backend/lib/__fixtures__/racePoolCatalog.prod.json` ([#4121](https://github.com/NicolaiDolmer/CyclingZone/issues/4121))
med samme parametre som prod-dry-runnen, og diff'er mod den committede gyldne snapshot
`backend/lib/__fixtures__/calendarGoldenSnapshot.s3.json`. Ingen credentials, ingen DB,
intet ur — den kan køres når som helst uden risiko for at røre prod.

Den svarer på tre ting, i den rækkefølge et menneske skal bruge dem:

| Sektion | Hvad du ser |
|---|---|
| **pr. division** | løb, etaper og antal berørte dage, D1-D4 |
| **pr. løbstype** | endagsløb / etapeløb / Grand Tour — løb og etaper, før → efter |
| **pr. dag** | hvilke datoer ændrede form, og hvilke etaper kom til / faldt væk |
| **hårde invarianter** | to GT'er samme dag, GT-loft, GT-spænd, kronologi, tom kalenderdag |

**Exit-koderne betyder noget forskelligt, og det er hele pointen:**

- **exit 1** = en hård invariant er brudt (§3/§7/§2). Kalenderen må **ikke** genereres på
  den kode. Det er ikke et kalibrerings-spørgsmål, det er en fejl.
- **exit 0 med en diff** = kalenderen er ændret. Det er **ikke automatisk en fejl**: det
  kan være en tilsigtet ændring der mangler sin snapshot-opdatering. Er den tilsigtet, kør
  `node scripts/dev/refreshCalendarGoldenSnapshot.mjs` og commit den nye fil i **samme PR**
  som koden der ændrede kalenderen (§12's forward-guard-princip). Er den ikke tilsigtet,
  er det en regression i pakkeren — ret koden.
- **exit 0 uden diff** = intet har flyttet sig.

`--fail-on-diff` gør den rene diff til exit 1 (til brug i et script), `--json` giver
maskinlæsbar form, og `--golden <fil>` / `--candidate <fil>` lader dig diffe to vilkårlige
snapshots mod hinanden.

**Det samme dømmes nu i CI, og det blokerer.** Jobbet `calendar-invariant-ci-gate`
(`.github/workflows/ci.yml`) kører `lib/calendarInvariantsCiGate4123.test.js` +
`lib/calendarGoldenSnapshot.test.js` på hver PR og står fra 17/9 i
`scripts/ci-required-checks.json`. Det var rådgivende indtil da (#4270's direktiv: en rød
diff skulle kunne læses og vurderes af et menneske først). Vurderingen er gjort — se §9.

### Længden udledes af §2 - den arves ikke

`resolveSeasonWindow` (`backend/lib/calendarStartDate.js`) håndhæver §2's to regler:
slutdatoen skal være en **søndag til og med S4 og en lørdag fra S5** (#5833; sæsonnummeret
sendes fra `--season`), og løbsdatoer = slutdato − startdato + 1. **S3's 31 er
ikke en konstant** - det er dét reglerne gav for en fredags-start. En mandags-start kan
kun have længder der er hele uger. Uden `--race-days`/`--last-day` FORESLÅR scriptet den
lovlige længde tættest på 31 og markerer den som udledt; `--apply` nægter at køre på et
forslag. Længden er ejerens valg, ikke scriptets — et gæt der først opdages når kalenderen
står live koster en hel regenerering at rette.

Kvoten er **density × løbsdatoer** (§1b's gyldige af de tre kvote-tal) og beregnes af
scriptet. `TIER_GAME_DAY_QUOTA`s 140/112/84/56 bruges ikke af denne vej.

### Gatene, og hvilke der kan overrides

| Gate | Kilde | Override |
|---|---|---|
| Kalender-invarianter (§3 GT, whitelist, dedup, #2276-signatur) | `gatePlan` | **ingen** |
| Mindst 24 t til trupudtagelse ved sæsonskiftet (§2f, #5592) | `gatePlan` (via `calendarViolations`) | **ingen** - ejer-regel |
| Dækningsgarantier (§4 endagsløb, §5 terræn-gulve) | `gatePlan` | **ingen** |
| Etaperækkefølge (§7) | `gatePlan` | **ingen** |
| Realisme-bånd (#3347/#3469) | `gatePlan` | **ingen** |
| Løb hver kalenderdag (§2) | scorecardet | **ingen** - ejer-regel |
| GT-rækkefølge Giro → Tour → Vuelta (§3, #5802) | scorecardet (stopper `--apply`) | **ingen** - ejer-regel |
| Ingen GT-start på sæsonens første dag (§3, #5802) | scorecardet (stopper `--apply`) | **ingen** - ejer-regel |
| Kvote-hul > 3 løbsdage | `gatePlan` | **ingen** |
| K-B-komposition, sæson (§6) | `gatePlan` | `--allow-composition-drift` |
| K-B-komposition, pr. division (§6) | `gatePlan` | `--allow-tier-composition-drift` til og med S6; **ingen** fra S7 (#9431) |
| Finale-bånd (§7b) | scorecardet | `--allow-finale-drift` |
| Uniforme mål (§6b) | scorecardet | `--allow-uniform-target-drift` |

Scorecardet er den SAMME kode CI kører (`lib/calendarScorecardReport.js`, delt med
`scripts/dev/calendarScorecard4218.mjs`) - så tørkørslen og CI ikke kan dømme forskelligt.

### Hvad ejeren skal vælge før en sæson bygges

1. **Længden** (`--race-days` eller `--last-day`), blandt de muligheder scriptet printer
   (søndags-afsluttede til og med S4, lørdags-afsluttede fra S5).
2. **Om §6b-tilten skal være tændt** (`--uniform-tilt`). Den er kalibreret mod en
   TIDLIGERE sæsons måling og skal efterprøves mod den sæson der bygges - for S4 gjorde
   den planen målt ringere, se `docs/audits/season4-calendar-dryrun-2026-09-03.md`.
3. **Hvad der gøres ved hvert blokerende fund** - de peger typisk på kataloget (§5b),
   ikke på generatoren.

Beslutningerne til S4 står samlet, med målte tal og A/B-anbefaling pr. punkt, i
`docs/audits/season4-calendar-dryrun-2026-09-03.md`.

### Sæson-rækken

Scriptet opretter `seasons`-rækken med status `'upcoming'` - **kun i `--apply`-stien**.
Det er ikke kosmetik: årsmødet (`proposeNextMandate`) slår næste sæson op på `number` uden
at filtrere på status, og springer ALLE hold over indtil rækken findes. Opslaget bor i
`backend/lib/seasonLookup.js` (`findNextSeason`), og tørkørslen rapporterer tilstanden.
`seasonTransition.js`s `insertSeasonIfMissing` promoverer selv `'upcoming'` → `'active'`,
så en pre-oprettet række kolliderer ikke med cutoveren.

**Sæsontilmelding (`season_signup_enabled`, #452/#4592):** bygget, men flaget er dormant
frem til S4-cutoveren 27.-28/9 — samme cutover-vindue som sæson-rækken ovenfor.

---

## 2e. En pulje der aktiveres MIDT i sæsonen ([#5272](https://github.com/NicolaiDolmer/CyclingZone/issues/5272))

**Sæsonafgrænset ekstrapulje (#9307).** Ved smart signup arver den nye seniorpulje
de hele, endnu ikke startede løb fra en ordinær pulje i samme division. Datoer og
etapeprofiler bevares. **Løbsdagsnumrene bevares også (#9700):** puljen fortsætter på
sæsonens egne numre, så samme dato har samme numre i alle puljer. Den må aldrig tælle
forfra fra 0. Kvitteringer for træning og kørte løb har nøglen (rytter, sæson, løbsdag),
så en rytter købt fra en anden pulje ellers allerede har brugt numrene og ikke kan træne.
Puljens hold træner fra oprettelsesdatoen, også før puljens første løb (#9727, `docs/TRAINING_RULES.md`).
Aksen skal slutte på samme løbsdag som de ordinære puljer; det tjekkes både i
`assertOverflowCalendarFits` og i databasens `smart_signup`. En afviklet
etape eller en allerede startet etaperække kopieres ikke. Løbene publiceres i samme
transaktion som puljen og holdene.

`reconcilePoolCalendarOnActivation` (`backend/lib/tierCalendarMaterializer.js`) bygger
kalenderen for en pulje der vågner efter sæsonen er gået i gang — §2c's ene undtagelse fra
låsen ved aktivering. Den er ikke en regenerering, men den skal ramme **begge** akser i §0:

| Akse | Hvordan den afkortes | Siden |
|---|---|---|
| **Kalenderdage** (`scheduled_at`) | til de-facto sæson-slut: sidste planlagte etape i sæsonen | #2149 (4/7) |
| **Løbsdage** (`game_day`) | til **remaining horizon**: sæsonens mål − de allerede afviklede | #5272 (17/9) |

**Hvorfor løbsdags-aksen har sit eget mål.** Kalenderdagene har været afkortet siden #2149,
men aksens LÆNGDE har været et rent søgeresultat: pakkeren fyldte de resterende dage op mod
overlap-cap'en og landede hvor den landede. En pulje der vågner på dag 18 af 28 fik derfor
en anden udviklingstakt end alle andre i divisionen — nøjagtig den ulighed §1d/#4845 lukker
for sæson-genereringen, ad en bagdør ingen kiggede på. Når løbsdagen bliver trænings-ticket
([#4846](https://github.com/NicolaiDolmer/CyclingZone/issues/4846)) er det ikke en
balance-nuance, det er spillets udviklingstakt.

**Hvordan målet findes** (`backend/lib/calendarActivationRaceDays.js`, ren funktion):

1. Er der givet et eksplicit sæson-mål (`seasonRaceDayTarget` — indgangen for #4845's
   `SEASON_RACE_DAY_TARGET`), vinder det.
2. Ellers **måles** de divisioner der allerede har en kalender i sæsonen. Længste akse
   vinder — samme præcedens som #4845's `resolveCommonRaceDayTarget`, og af samme grund:
   et mål under en divisions naturlige antal kan ikke opnås ved at tilføje tomme løbsdage.
3. Aksen måles som **`max(game_day) + 1`**, ikke som antal distinkte løbsdage (§0b:
   0-baseret, og en løbsdag uden løb har ingen række at tælle).
4. Målet og de afviklede løbsdage læses af **samme division**. Er akserne skæve, ville de
   to tal ellers være målt på hver sin skala; spredningen logges så uligheden er synlig.
5. Kan intet mål afgøres (helt frisk sæson uden andre kalendere), sendes **intet** mål —
   der gættes ikke, og adfærden er da uændret.

> ⚠ **Virkningen afhænger af #4845.** `raceDayTarget` forbruges først af pakkeren når
> [PR #5169](https://github.com/NicolaiDolmer/CyclingZone/pull/5169) er merget. Indtil da
> **beregnes og rapporteres** målet (returværdiens `raceDayPlan`), men det ændrer ikke den
> skrevne kalender. Beslutningen er truffet ét sted, så #5169 kun skal landes.

---

## 2f. Mindst 24 timer til trupudtagelse, kun ved sæsonskiftet ([#5592](https://github.com/NicolaiDolmer/CyclingZone/issues/5592), ejer 23/9 + 24/9)

**Ejeren ordret (23/9 kl. 22):** *"Sørge for at løbene om søndagen slutter tidligere og at løbene om mandagen starter senere end normalt, så der kommer til at være en noget længere periode end normalt, til at udtage trupper"* + *"gør det med flere timer, sådan det er mindst 24 timer til at planlægge. Skal også tage højde for sæsonskiftet, der skal være nok tid til planlægning for managers fremadrettet."*

**Præcisering (24/9 kl. 07:35):** *"Husk det kun er i forbindelse med sæsonskiftet. Det er ikke alle mandage og søndage der skal være påvirket. Kun disse der er i forbindelse med sæsonskiftet."*

Reglen gælder **kun de to dage omkring sæsonskiftet**. Alle andre dage, også søndage og mandage midt i sæsonen, har de normale tider fra §1. Begge regler er i dansk tid og målt i **virkelige** timer (ikke vægur):

| Dag | Hvad | Anker |
|---|---|---|
| **Sæsonens sidste løbsdag** (§2's slut-dag: søndag til og med S4, lørdag fra S5; dagen før skiftet) | Slutter kl. 15 i **hver** division, så skiftet kan ske tidligt på dagen, og den nye sæsons første dag ikke skubbes sent | `SEASON_LAST_DAY_END_SLOT` (15:00) |
| **Den nye sæsons første løbsdag** | Første etape ligger i **hver** division mindst 24 timer efter det **tidligst mulige** sæsonskifte | forrige sæsons seneste etape på tværs af alle divisioner + 30 min, eller et senere planlagt skifte |

**Etape-tiderne** (`slotsFor` i `backend/lib/calendarPlanningWindow.js`):

| | Alle andre dage (også søndag og mandag) | Sæsonens sidste løbsdag |
|---|---|---|
| D1 | 11 / 13 / 15 / 17 / 19 | 11 / 12 / 13 / 14 / 15 |
| D2 | 12 / 14 / 16 / 18 | 12 / 13 / 14 / 15 |
| D3 | 12 / 15 / 18 | 12 / 13.30 / 15 |
| D4 | 12 / 15 / 18 | 12 / 13.30 / 15 |

Den nye sæsons første løbsdag har ingen fast tabel: dens slots presses sammen fra *tidligst mulige skifte + 24 t* (se nedenfor).

**Mekanikken, så den ikke skal gættes næste gang:**

- **Én kilde.** `TIER_STAGE_SLOTS` er en almindelig dag og bor i `calendarPlanningWindow.js` (re-eksporteret af `tierCalendarMaterializer.js`). `slotsFor(tier, dato, { seasonLastRaceDay, notBefore })` udleder de to dage af den: sæsonens sidste løbsdag fordeles jævnt fra dagens normale første slot til 15:00 (`seasonLastDaySlots`), og første løbsdag presses sammen fra `notBefore` (`applySeasonStartNotBefore`, rører kun datoen for `notBefore`). Uden kontekst er enhver dato en almindelig dag. Der findes ingen tabel ved siden af; ændres en divisions normale slots, følger de to dage med.
- **Hvilken dag er "sidste løbsdag".** Materializerens `seasonLastRaceDay`: `buildSeasonCalendar.js` sender §2-vinduets sidste dag (S4: søndag 25/10; S5: lørdag 28/11). Reglen rammer datoen, ikke en ugedag, så lørdagsslutningen fra S5 (#5833) krævede ingen ændring her. Uden værdi bruges kalenderens sidste dato (`lastCalendarDay(from, realDays)`), som er den samme dag; i en midt-sæson-aktivering (§2e) slutter horisonten på sæsonens sidste etape-dato, så en pulje der vågner midt i sæsonen også slutter kl. 15 den dag. `null` slår reglen fra.
- **Antal slots, baner og datoer er urørte.** En dag har stadig præcis `density` slots (§1), bane k kører stadig i slot k, og det er kun klokkeslættet der flytter sig. Den gyldne kalender-diff er derfor uændret (den måler datoer), og alle §1-§7-gates er de samme. Sidste løbsdag starter som normalt; kun dens sidste etaper rykker frem.
- **Beviset i dry-runnet.** Sektionen "#5592 planlægningsvindue ved sæsonskiftet" tæller pr. division de datoer hvor en etape ikke ligger på de normale slots (`datesOffNormalSlots`). Kun første og sidste løbsdag må stå der; enhver anden dato markeres ❌.
- **Det tidligst mulige sæsonskifte** (`resolveEarliestSeasonTransition`, diff-tjek 24/9). "Afslut sæson" er spærret til hvert løb er afviklet (`assessSeasonEndBlockers`), så skiftet kan tidligst ske ved **starten på forrige sæsons seneste etape på tværs af alle divisioner + `SEASON_TRANSITION_PROCESSING_BUFFER_MINUTES` (30)**: afviklingen af etapen (målt op til 10,7 min forsinket) plus selve skiftet. Er `app_config.season_transition_planned_at` sat og **senere**, vinder den; en tidligere værdi kan ikke nås og taber (det gør en efterladt værdi fra en tidligere sæson også). Kendes forrige sæsons etaper ikke, gælder det seneste af den planlagte værdi og konventionen *aftenen før første løbsdag kl. 17* (`computeSeasonTransitionBoundary`). Loftet for bufferen er 60 min: med D1's etape kl. 19 som S3's sidste kan D1's 5 etaper på S4's første dag højst starte kl. 20 for at slutte kl. 22.
- **Samme tidspunkt i kalender og app_config.** `buildSeasonCalendar.js` sender det tidligst mulige skifte til både dry-run og apply, og `--apply` skriver **præcis** den værdi til `season_transition_planned_at` (`ensureSeasonTransitionPlannedAt` med `target`). En senere værdi i app_config overskrives aldrig; dukker der en senere værdi op end den kalenderen er planlagt mod (ændret under kørslen), stopper scriptet før kalenderen skrives.
- **Divisionens egen sidste etape** i forrige sæson læses også (kun SELECT), så første etape også ligger mindst 24 t efter den (spillerteksten lover 24 t fra den gamle sæsons sidste løb). Den ligger aldrig senere end det globale anker.
- **Ligger sæsonens første dag for tidligt**, presses dens slots sammen fra ankeret + 24 t med mindst 30 minutters afstand (`COMPRESSED_SLOT_MIN_GAP_MINUTES`). Kan de ikke nå at ligge inden kl. 22 (`LATEST_STAGE_SLOT`), **kaster** planlægningen i stedet for at lægge etaper om natten — så er første løbsdag og sæsonskiftet uforenelige, og det skal et menneske afgøre.
- **Sommertid/vintertid.** S4's sidste løbsdag er søndag 25/10, hvor uret stilles tilbage kl. 03, før dagens første etape. Sidste etape kl. 15 CET, tidligst mulige skifte kl. 15:30 CET, og S5's første etape mandag 26/10 tidligst kl. 15:30 CET: 24 virkelige timer. Testet i `calendarPlanningWindow.test.js`.
- **En pulje der vågner midt i sæsonen** (§2e) er ikke en sæsonstart: `reconcilePoolCalendarOnActivation` sender `seasonTransitionAt: null`, og det samme gør midt-sæson-reparationerne (`repair2251Tier4GrandTours.js`, `repair2276Div4Cascade.js`). Sidste-dags-reglen gælder stadig, fordi horisonten slutter på sæsonens sidste dag.
- **Hvem sender hvad.** `buildSeasonCalendar.js` sender det tidligst mulige skifte, divisionernes sidste etaper og §2-vinduets sidste dag, og det er **den vej en ny sæsons kalender bygges**. Sæsonskiftets fase 17 (`auto_calendar_enabled`, slukket) sender det **faktiske** skiftetidspunkt, som altid ligger efter sidste etape. **Kendt begrænsning:** admin-"Generér" og relaunch (`backend/routes/api.js`) kender ikke forrige sæsons sidste etape og bruger konventionen (aftenen før første kalenderdag kl. 18); det samme gør dev-scripts.

**S3 → S4** (tørkørsel mod prod): S3's sidste løbsdag søndag 27/9 står allerede i prod og røres ikke. Dens sidste etape er kl. 19 i D1 og kl. 18 i D2-D4. Det tidligst mulige skifte er derfor **27/9 kl. 19:30** (D1's etape kl. 19 + 30 min), og alle fire divisioner starter S4 tidligst 24 t senere:

| | S4's første dag, mandag 28/9, før | Nu | Pause fra tidligst mulige skifte | Pause fra divisionens S3-sidste etape |
|---|---|---|--:|--:|
| D1 | 11:00-19:00 | 19.30 / 20 / 20.30 / 21 / 21.30 | 24 t | 24,5 t (før: 16 t) |
| D2 | 12:00-18:00 | 19.30 / 20 / 20.30 / 21 | 24 t | 25,5 t (før: 18 t) |
| D3 | 12:00-18:00 | 19.30 / 20 / 20.30 | 24 t | 25,5 t (før: 18 t) |
| D4 | 12:00-18:00 | 19.30 / 20 / 20.30 | 24 t | 25,5 t (før: 18 t) |

S4's første dag er den eneste dag hvor en etape ligger efter kl. 19; træningssweepen venter selv på dagens sidste afslutning (`trainingDayCloseTrigger.js`, loft kl. 23).

> Fra S4 slutter hver sæson med sidste etape kl. 15, så det tidligst mulige skifte er kl. 15:30. S4 slutter søndag 25/10; fra S5 slutter sæsonen **lørdag** (#5833). Ligger den nye sæsons første dag dagen efter, starter den tidligst kl. 15:30; med S5's to fridage (første dag onsdag 28/10) og S6's foreløbige mandagsstart efter lørdag 28/11 ligger første dag mere end 24 t efter skiftet og har normale tider (testet i `calendarPlanningWindow.test.js`).

| Hvor | Hvad |
|---|---|
| Reglen (data + ren funktion) | `slotsFor`, `seasonLastDaySlots`, `resolveEarliestSeasonTransition`, `resolveSeasonStartNotBefore` i `backend/lib/calendarPlanningWindow.js` |
| Tidsplanen | `buildScheduleRows` (`raceCalendarScheduling.ts`) tager slots pr. dato |
| Gate | `detectPlanningWindowViolations` → `calendarViolations` → `gatePlan` — **hårdt krav uden override**, stopper `--apply` |
| Rapportering | dry-runnets sektion "#5592 planlægningsvindue ved sæsonskiftet" pr. division, inkl. antal datoer på normale tider (`buildSeasonCalendar.js`) |

---

## 3. Grand Tours

| Regel | Konstant | Værdi | Låst | Fil |
|---|---|---|---|---|
| Hvad er en GT | `GRAND_TOUR_MIN_STAGES` | ≥ 15 etaper | uændret, bekræftet 3/9 | `grandTourRestDays.js` |
| GT-rammen (etaper) | katalog | **Giro 17 · Vuelta 17 · Tour 18** | **ejer 3/9** ([#4288](https://github.com/NicolaiDolmer/CyclingZone/issues/4288)) | `race_pool` |
| Samlet snit, inkl. enkeltstart | `GRAND_TOUR_DISTANCE_RULES` | 155-170 km/etape | ejer 3/9 (#4288) | `raceRouteRealismMetrics.js` |
| Landevejsetapernes snit | `GRAND_TOUR_DISTANCE_RULES` | 165-185 km | ejer 3/9 (#4288) | `raceRouteRealismMetrics.js` |
| Prolog, minimum | `GRAND_TOUR_DISTANCE_RULES` | 8 km | ejer 3/9 (#4288) | `raceRouteRealismMetrics.js` |
| Enkeltstart, minimum | `GRAND_TOUR_DISTANCE_RULES` | 25 km | ejer 3/9 (#4288) | `raceRouteRealismMetrics.js` |
| Stigninger (kategoriserede + HC) | `GRAND_TOUR_CLIMB_ANCHOR` | skaleres pr. etape | ejer 3/9 (#4288) | `raceRouteRealismMetrics.js` |
| GT-etaper pr. kalenderdag | `MAX_GT_STAGES_PER_DAY` | 4 | 22/8 m. @thelamba | `raceCalendarLanePacker.js` |
| GT-spænd i kalenderdage | `MAX_GT_SPAN_DAYS` | 6 | 22/8 m. @thelamba | `raceCalendarLanePacker.js` |
| Hviledage pr. GT | `GRAND_TOUR_REST_DAYS` | **præcis 2** | 26/8 ([#4236](https://github.com/NicolaiDolmer/CyclingZone/issues/4236)) | `grandTourRestDays.js` |
| ~~Andet etapeløb der overlapper en GT~~ | — | **udgået** (R20); en GT må have 2-3 løb samtidig, kun monumenter må ikke overlappe | **ejer 26/11 18:31** ([#8830](https://github.com/NicolaiDolmer/CyclingZone/issues/8830)) | — |

**Etapeløb mod Grand Tour (ejer 26/11).** R20 blev bygget i #5841 og udgik samme aften: ejer ordret *"jeg vil næste sige, at gt'erne skal have overlap. Det må bare ikke være med monumenterne, ellers må gt meget gerne have overlap"*. Ejerens 26/9-tilladelse til frit overlap gælder derfor igen. Monumenter i en GT dømmes stadig hårdt (R9).
| GT'er kun i | tier 1 | — | [#2251](https://github.com/NicolaiDolmer/CyclingZone/issues/2251) | `tierCalendarMaterializer.js` |
| To GT'er må ikke dele kalenderdag | real-day-separation | ≥ 1 dags mellemrum | 6/8 | [#3472](https://github.com/NicolaiDolmer/CyclingZone/issues/3472) |
| GT'ernes startrækkefølge | R14 + `detectGrandTourOrderViolations` | **Giro → Tour → Vuelta** (virkelig startdato fra `date_text`) | **ejer 26/9** ([#5802](https://github.com/NicolaiDolmer/CyclingZone/issues/5802)) | `raceCalendarLanePacker.js`, `calendarPlacementGates.js` |
| Tidligste GT-start | R15 + `detectGrandTourEarlyStartViolations` | **tidligst dag 3** (`GRAND_TOUR_EARLIEST_START_DATE_INDEX` = 2, 0-baseret) | **ejer 26/9 kl. 22:40** ([#5802](https://github.com/NicolaiDolmer/CyclingZone/issues/5802)) | `raceCalendarLanePacker.js`, `calendarPlacementGates.js` |

**GT-rækkefølgen (ejer 26/9, [#5802](https://github.com/NicolaiDolmer/CyclingZone/issues/5802)).** Grand Tours starter i den rækkefølge de har i virkeligheden: Giro → Tour → Vuelta. S4-tørkørslen 26/9 lagde dem som Tour → Giro → Vuelta, fordi pakkerens søgning altid prøvede den længste GT først (Touren har 18 etaper, de to andre 17), og ingen gate målte rækkefølgen. Rækkefølgen kommer fra katalogets `date_text` (som `seasonFraction`), ikke fra navne. Den håndhæves to steder: som binding i søgningen (R14 i `solveContiguousStarts`: GT-klasserne skal startes i virkelig rækkefølge) og som **hård placerings-gate uden override** i scorecardet (`detectGrandTourOrderViolations`, stopper `--apply`). Tørkørslen udskriver GT'ernes navne og startdatoer pr. division. Overlap mellem en GT og et andet etapeløb er **tilladt** (ejer 26/9) og berøres ikke af reglen. Mangler en GT sin virkelige dato, kan reglen ikke dømme den og springer den over.

**Ingen Grand Tour på sæsonens første dag (ejer 26/9 kl. 22:40, [#5802](https://github.com/NicolaiDolmer/CyclingZone/issues/5802)).** S3 åbnede med en GT på dag 1, og spillerne klagede (sweep 20/8); S4-tørkørslen 26/9 gjorde det samme (Giroen på første dag). En GT må nu tidligst starte på **dag 3** (`GRAND_TOUR_EARLIEST_START_DATE_INDEX` = 2, 0-baseret kalenderdato). Valget er målt: på prod-kataloget giver grænserne dag 2, 3, 4 og 5 den **samme** kalender (Giroen starter på dag 5, fordi det er dér søgningen først finder en lovlig pakning), og alle gates er grønne; dag 3 er ejerens foreslåede luft og koster intet ekstra. Reglen håndhæves som binding i søgningen (R15) og som **hård placerings-gate uden override** i scorecardet (`detectGrandTourEarlyStartViolations`, målt i kalenderdage fra sæsonens første dag, stopper `--apply`). R15 er sidste trin i søgestigen: kan et katalog ikke holde den inden for skridt-loftet, kører det gamle forsøg uden den, `solveAttempts` viser `gtStartRule: false`, og gaten stopper `--apply`. Rækkefølgen Giro → Tour → Vuelta (R14) holder uændret.

Ejer-ordlyd 22/8 (aftalt med @thelamba i #feedback-and-ideas): *"Agree on no days with 5 gt stages"* + *"6 sounds like a decent max"*.

**Hviledage, præcist (ejer 26/8, #4236).** Antallet er **2 for enhver GT** — en spilregel, ikke en egenskab udledt af det virkelige løbs datoer. Før blev det regnet som `clamp(spanDays - stages, 0, 3)` fra `date_text`, hvilket gav 0-3 afhængigt af kataloget, og 0 når feltet manglede. To GT'er i samme sæson kunne dermed have forskelligt antal uden at nogen havde besluttet det.

**En hviledag ER en løbsdag** som GT'en optager uden at køre på. Spændet er derfor `etaper + 2` sammenhængende løbsdage, og rytteren er bundet henover — som i virkeligheden, hvor man ikke forlader Giroen på hviledagen for at køre et andet løb. Det er allerede hvad spænd-bindingen (#4217) gør, så det ændrer intet for spilleren. Positionerne er efter etape 9 og 15 (`GT_REST_DAY_PATTERN[2]`).

> ⚠ **Sådan ser det ud siden §1e-b (20/9), afklaret med ejeren 15/10.** "2 hviledage" og spændet `etaper + 2` beskriver ikke længere den genererede kalender. Med 5 løbsdage pr. dato (§1d) fordeles en GT på ca. 6 datoer med 1-4 etaper pr. dato, og spændet bliver `etaper + 8-11` løbsdage (S4 og S5). De ekstra løbsdage er **ikke hviledage**: på en dato med etape træner rytteren datoens øvrige løbsdage efter managerens program (TRAINING_RULES, ejer 28/9 valg A). Kun hele datoer uden etape er hvile. Andre løb kører samtidig med GT'en (S5 D1: 1-2 andre løb på hver Tour-dato). **Ejer-beslutning 15/10:** kalenderen beholdes sådan. Manageren styrer træningen under en GT, og GT'en bliver svær gennem trætheden, der hober sig op over hele løbet, så uge 3 bliver hård ([#5928](https://github.com/NicolaiDolmer/CyclingZone/issues/5928)). Hele hviledatoer midt i en GT er ikke valgt.

> **Live (#5928, bag `s5_profiles_v1`, aktuel fra ejerens "tænd" 17/10):** trætheden fra etaperne hober sig op over hele GT'en og følger det reelle arbejde; kalenderen er uændret. Se [RACE_ENGINE_RULES](RACE_ENGINE_RULES.md).

> 🔒 **Låst 4/9 2026 (ejer-beslutning 3/9, [#4209](https://github.com/NicolaiDolmer/CyclingZone/issues/4209) L = A): en rytter udtaget til en Grand Tour er bundet på ALLE løbsdage i GT'ens spænd, hviledagene inkluderet, og kan ikke udtages til noget andet løb undervejs.** Håndhæves af `race_entry_days_rebuild`'s `generate_series(min(game_day), max(game_day))` (#4217) + `no_rider_double_booking_day`, spejlet af `raceBindingWindow` (JS-pre-flight) og `replace_race_selection`-guarden (#4283). Målt read-only mod prod 4/9: **0** GT-ryttere udtaget til et andet løb på en hviledag i de to ikke-afviklede S3-GT'er. Regressions-vagt: `backend/lib/testdb/raceEntryDaysGtRestDay.integration.test.js` (bevist rød uden #4217) + `scripts/race-entry-days-drift-audit.sql`.

### Hvor meget slæk er der faktisk? Ikke det du tror

Dette dokument regnede indtil 30/8 slækket på **21 etaper**. Det etapetal findes ikke i kalenderen.

**Målt i prod 30/8, Division 1, sæson 3 — sæsonens eneste tre Grand Tours:**

| Løb | Klasse | Etaper | `game_day`-spænd | Kalenderdage |
|---|---|--:|--:|--:|
| Giro della Penisola | GiroVuelta | 18 | 0 til 19 (20) | 6 |
| Tour de l'Hexagone | TourFrance | 17 | 28 til 46 (19) | 6 |
| Vuelta Ibérica | GiroVuelta | 17 | 53 til 71 (19) | 6 |

Spændet er i alle tre tilfælde præcis `etaper + 2`, hvilket bekræfter `GRAND_TOUR_REST_DAYS = 2` live. Alle tre ligger på præcis 6 kalenderdage, som `MAX_GT_SPAN_DAYS` foreskriver.

> ⚠ **Slækket er 4 pladser, ikke 1.** 6 dage × 4 etaper = 24 pladser. En GT på **18** etaper + 2 hviledage bruger 20, altså **4 pladser til overs**. Den gamle formulering (*"21 + 2 = 23, én plads til overs, enhver placering der ikke er næsten perfekt er umulig"*) var korrekt matematik på et etapetal der ikke er i kataloget, og den får en kalender-bygger til at tro der er mindre plads end der er. **Reglerne selv er uændrede** — kun begrundelsen var forkert. Skal én af de fire knapper (density, span, stages/day, rest days) ændres, skal de tre andre stadig efterregnes, men nu mod 17-18 etaper.
>
### Realisme-båndet skaleres pr. etape (ejer 3/9, #4288 — lukker det tidligere §11 punkt 7)

**Rammen er Giro 17 · Vuelta 17 · Tour 18 (ejer 3/9).** De udvides ikke til 21: 21 etaper + 2 hviledage = 23 løbsdage, og tre af dem skal kunne ligge i den samme 28-dages sæson uden at overlappe.

> ⚠ **Kataloget matcher ikke rammen endnu.** Målt read-only 3/9 har `race_pool` **Giro della Penisola 18 · Vuelta Ibérica 17 · Tour de l'Hexagone 17** — samme sum (52), men den ekstra etape sidder på Giroen i stedet for på Touren. Ejeren valgte 3/9 at **kataloget rettes** (valg A), ikke reglen. Datamigrationen ligger i katalog-sporet; regel-siden her forventer 17/17/18, og realisme-målingen er etape-baseret, så den måler både 17 og 18 uden ændring.

Konsekvensen for gaten var alvorligere end et forkert tal. `raceRouteRealismMetrics.js` havde sin **egen** `GRAND_TOUR_MIN_STAGES = 21` — et andet tal end spillets 15 — og sprang derfor alle tre GT'er over. **Spillets tre største løb blev ikke målt: hverken GO eller NO-GO, bare tavshed.** Det er samme fejlklasse som §9b's nat-vagt der gik grøn på sit eget fejlsvar.

Tærsklen er nu spillets egen (15, importeret fra `grandTourRestDays.js`), og km-siden er **forankret i virkeligheden i stedet for i et gammelt totaltal** (ejer 3/9, valg A). Spec §6's 3.200-3.500 km var skrevet for et 21-etapers løb; et km/etape-gulv afledt af det var stadig bare det gamle tal divideret med 21. De fire nye grænser kan hver for sig genkendes fra en rigtig grand tour-rute:

| Grænse | Hvorfor den findes |
|---|---|
| **Samlet snit, enkeltstarter inkluderet** | En GT er hverken en samling maratonetaper eller en uge-tur. Det er dét tal en rutepræsentation åbner med. |
| **Landevejsetapernes snit** | Enkeltstarterne trækker det samlede snit ned. Uden denne grænse kunne et løb ramme den første med lutter korte etaper plus et par lange tempoer. Landevejsetaperne **er** løbet. |
| **Prologens minimum** | En prolog er kort med vilje, men under gulvet er den en opvisning, ikke en etape der afgør noget. |
| **Enkeltstartens minimum** | En rigtig GT-tempoetape skal kunne skabe tidsforskelle. |

**Klassifikationen er den eneste ikke-trivielle del:** en tempoetape (`itt`/`itt_hilly`/`ttt`) tæller som **prolog** hvis den er løbets **første** etape **og** kortere end enkeltstarts-gulvet. Alle andre tempoetaper skal opfylde enkeltstarts-gulvet. Reglen er bevidst stram i den ene ende: en kort tempoetape midt i løbet er ikke en prolog, den er en for kort enkeltstart.

Stigningerne skaleres fortsat pr. etape fra spec §6's anker (`GRAND_TOUR_CLIMB_ANCHOR`) — kun km-siden er erstattet.

> **Målt mod prod 3/9, efter omlægningen: alle tre GT'er er grønne** — Giro della Penisola 164,1 km samlet snit / 172,1 landevej · Tour de l'Hexagone 157,6 / 176,3 · Vuelta Ibérica 155,8 / 173,3. **Men det kostede D1 syv gen-træk af tolv** (`realisme-gen-træk 7`). Båndet er altså opnåeligt og stramt på samme tid: et tidligere træk gav Vuelta 151,4 km/etape, og det er dét tal båndet nu fanger. Bliver gen-trækkene ved med at ligge over 8, er forsyningen — ikke båndet — det der skal se på.

---

## 4. Etapeløb og endagsløb

| Regel | Konstant | D1 | D2 | D3 | D4 | Låst | Fil |
|---|---|---|---|---|---|---|---|
| Andel endagsløb (mål) | `TIER_ONE_DAY_SHARE_TARGET` | 0,55 | 0,55 | 0,58 | 0,55 | 7/8 | `tierCalendarGuarantees.js` |
| Andel endagsløb (minimum) | `TIER_ONE_DAY_SHARE_MIN` | 0,45 | 0,45 | 0,48 | 0,45 | = mål − 0,10 | `tierCalendarGuarantees.js` |
| Etapeløb uden bjergetape | `TIER_MOUNTAIN_FREE_STAGE_RACE_MIN` | 0 | 2 | 1 | 2 | 7/8 | `tierCalendarGuarantees.js` |
| Etapeløbs-spænd (ikke-GT) | hård grænse | etaper + 3 kalenderdage | | | | 17/8 | [#3546 H](https://github.com/NicolaiDolmer/CyclingZone/issues/3546) |
| Monumenter | **ingen eksklusiv løbsdag** — deler som ethvert andet løb | | | | | 26/8 | [#4236](https://github.com/NicolaiDolmer/CyclingZone/issues/4236) |
| Monument uden for GT-spænd | R9 i pakkeren + `detectMonumentsInsideGrandTours` | | | | | 3/9 | [#4203](https://github.com/NicolaiDolmer/CyclingZone/issues/4203) |
| Kalenderdage mellem to nabo-monumenter | `MONUMENT_MIN_CALENDAR_GAP_DAYS` | 2 | | | | 3/9 | [#4203](https://github.com/NicolaiDolmer/CyclingZone/issues/4203) |
| Kalenderdages samlet monument-spredning | `MONUMENT_MIN_CALENDAR_SPREAD_DAYS` | 14 | | | | 3/9 | [#4203](https://github.com/NicolaiDolmer/CyclingZone/issues/4203) |

> **Etapeløbs-spændet har ingen konstant og ingen check i pakkeren — det er tilsigtet.** Reglen blev før håndhævet af `spanMoveOk` inde i `layoutStream`. Kontiguiteten giver den nu gratis: et løbs etaper ligger på løbsdage i træk, så spændet i datoer er bundet af hvor mange løbsdage en dato bærer. Men "gratis" er ikke "garanteret", så den **måles mod hele kataloget** i `raceCalendarLanePackerInvariants.test.js:141` og rapporteres af `scripts/s3CalendarPackageScorecard.js:195`. Leder du efter en `MAX_STAGE_RACE_SPAN`-konstant i `raceCalendarLanePacker.js`, finder du ingen — det betyder ikke at reglen er væk. Den mangler derimod på niveau 2 og 3 (§9).

**Monument-reglen, præcist (ejer 26/8, [#4236](https://github.com/NicolaiDolmer/CyclingZone/issues/4236)).** Et monument har **ikke** længere sin egen eksklusive løbsdag. Reglen kom 21/8 for at sikre fulde felter i sæsonens fem største endagsløb, men holdt op med at levere da [#4217](https://github.com/NicolaiDolmer/CyclingZone/issues/4217) gjorde bindingen spænd-baseret 24 timer før: rytteren er bundet hele etapeløbets spænd, også hen over monumentets løbsdag. Målt mod prod 26/8: **0 delte ryttere i alle 9 monument/etapeløb-kombinationer** — gevinsten var væk. Prisen blev betalt alligevel, for det eksklusive indskud rev hul i løbsdagene hos fem D1-etapeløb og var eneste årsag til at kronologi-reglen var brudt. Det der stadig gælder er at monumenterne ligger **spredt over sæsonen**: mindst **2 kalenderdage** mellem to nabomonumenter og mindst **14 kalenderdages** samlet spredning fra første til sidste. De to tal var indtil 3/9 kun assertions i `raceCalendarLanePackerInvariants.test.js`; de er nu bindinger i pakkeren (R10/R11, se nedenfor) med konstanterne i `calendarTierCaps.js`.

### Et monument må ikke ligge inde i et Grand Tours løbsdags-spænd (ejer 3/9, #4203)

En Grand Tour binder rytteren **hele sit spænd**, hviledagene med (§2b's spænd-binding). Ligger et monument inde i det spænd, kan ingen af de hold der kører GT'en stille deres bedste rytter op i sæsonens største endagsløb — monumentet bliver et B-løb uden at nogen har besluttet det. Målt i S3 lå **4 af 5 monumenter** inde i et GT-vindue.

Gaten er `detectMonumentsInsideGrandTours` i `backend/lib/calendarPlacementGates.js`. Den måler på **`game_day`**, ikke på datoen: en D1-kalenderdag bærer 3-5 løbsdage, så to løb kan dele dato uden at dele løbsdag. Den er rød i scorecardet og stopper `--apply`, uden override.

### Pakkeren placerer monumenterne — reglen er en binding, ikke en måling (#4203, 3/9)

Indtil 3/9 var §4's monument-regler **målinger uden håndhævelse**: monument-i-GT var en gate der kunne sige fra, og spredningen stod som to assertions i `raceCalendarLanePackerInvariants.test.js`. Ingen af dem fortalte pakkeren hvor et monument SKULLE ligge. Målt på S4's plan gav det **2 brud i D1** (Milano–Riviera i Tour de l'Hexagone, De Vlaamse Ronde i Giro della Penisola) og **ét monument-nabopar på én kalenderdag**.

Reglerne er nu **bindinger i `solveContiguousStarts`** (`raceCalendarLanePacker.js`), på linje med GT-separationen og overlap-cap'en:

| | Regel | Akse | Konstant |
|---|---|---|---|
| **R9** | et monument ligger aldrig inde i et Grand Tours spænd | **løbsdage** (`game_day`) | — (GT'ens eget spænd) |
| **R10** | mindst 2 dage mellem to nabo-monumenter | **kalenderdage** | `MONUMENT_MIN_CALENDAR_GAP_DAYS` |
| **R11** | mindst 14 dage fra første til sidste monument | **kalenderdage** | `MONUMENT_MIN_CALENDAR_SPREAD_DAYS` |

**Strammet fra S6 (ejer 26/11, [#5841](https://github.com/NicolaiDolmer/CyclingZone/issues/5841) punkt 2-3):** R10 er **3** kalenderdage (`MONUMENT_MIN_CALENDAR_GAP_DAYS_FROM_S6`), R11 er **20** (`MONUMENT_MIN_CALENDAR_SPREAD_DAYS_FROM_S6`), og to regler er nye:

| | Regel | Akse |
|---|---|---|
| **R18** | de monumenter der i virkeligheden ligger efter den sidste Grand Tour (Lombardiet efter Vueltaen), ligger også efter alle GT'er i kalenderen | løbsdage |
| **R22** | skelet: GT-starter og monument-datoer låses først (de mest virkelighedsnære kombinationer, der holder R6, R10, R11, R15 og R18), og søgningen fylder resten ud | kalenderdage |

**Hvorfor R9 ikke virkede i S6 (målt 26/11).** Med 27 datoer brugte det monument-bundne forsøg hele `MONUMENT_SOLVE_MAX_STEPS` uden at finde en pakning, i alle syv frø, og kalenderen kom fra forsøget uden reglerne: fire monumenter inde i Giroen og Vueltaen. Reglerne var ikke umulige. Søgningen opdagede bare først dybt nede i træet, at der ikke var plads til det næste monument. R22 gør de globale regler lokale, og D1 løses nu med alle monument-regler i alle syv frø. Ejeren har bedt om at få tallene, hvis generatoren kan bevise at en monument-regel er umulig; reglerne slækkes ikke.

Begge konstanter bor i `calendarTierCaps.js`. **Spredningen måles fortsat i KALENDERDAGE** (ejer 3/9, §11 punkt 5 = valg B); monument-i-GT måles på løbsdage. De to må aldrig blandes sammen.

**Hvorfor det ikke kunne ordnes efter søgningen.** Et monument er et 1-etapes løb som enhver anden klassiker, så den oplagte lap er at bytte dets slot med en klassikers. Målt på S4's plan er det umuligt: kun **7 af D1's 19 endagsløbs-slots** lå uden for et GT-vindue, fordelt på to klumper (4 + 3 datoer i træk). Med kravet om 2 kalenderdage mellem naboer kan der højst vælges 2 fra hver klump — **4 slots til 5 monumenter**, og en spredning på 12 dage mod kravet 14. Der findes flere frie datoer i sæsonen, men ingen af dem bar et endagsløb, og hvilke datoer der bærer et endagsløb afgøres netop af søgningen.

**To søgeforsøg, og det er bevidst.** Findes der ingen lovlig pakning med R9-R11, kører pakkeren søgningen igen uden dem i stedet for at falde ned i det afslappede layout — ellers ville en placerings-regel betales med §1b's eksakte kvote. Udfaldet er ikke stille: `detectMonumentsInsideGrandTours` er en hård gate uden override i både scorecardet og `--apply`, og pakkeren rapporterer selv `monumentRulesHeld` + `monuments`-diagnostik i dry-runnet. Det monument-bundne forsøg har sit eget skridt-loft (`MONUMENT_SOLVE_MAX_STEPS`, 3 mio. fra 26/9) så et uopfyldeligt katalog ikke spiser hele budgettet. Målt 26/9 på prod-kataloget: D1 løses med reglerne på ca. 645.000 skridt med R14 og ca. 1,5 mio. med R14 + R15 ([#5802](https://github.com/NicolaiDolmer/CyclingZone/issues/5802)); loftet blev hævet fra 2 til 3 mio. for at give en faktor 2 i luft.

**Monument-kronologien er en del af leverancen.** Monumenterne får deres egen identitets-gruppe, så de lander i `seasonFraction`-rækkefølge: Sanremo → Ronde → Roubaix → Liège → Lombardia. Det krævede én rettelse mere: #3546 F's brostens-omformning (`reshapeCobblesFractionToTwoWindows`) skubbede De Vlaamse Ronde og L'Enfer du Nord ud i det sene vindue, så Liège lå før begge. **Monumenter er nu undtaget fra omformningen** — #3546 F's rod-årsag var brostens-*forsyningens* monotone fald hen over sæsonen, og de to monumenter er ikke forsyning.

> **Målt på S4's plan efter ændringen (dry-run mod prod 3/9):** monumenterne ligger på kalenderdag 6, 16, 18, 20 og 27 af 28 — mindste naboafstand 2 dage, spredning 21 dage, **0 inde i et GT-vindue**. Scorecardet: `0 placeringsbrud`.

> **Det ene spørgsmål ejeren stadig skal svare på:** skal der OGSÅ være en minimumsafstand mellem to monumenter på **løbsdags-aksen** (`game_day`), og skal den håndhæves mod prod? R10/R11 er kalenderdage; på løbsdags-aksen findes intet låst tal. Målt på S4-planen ligger D1's fem monumenter på løbsdag 20, 47, 51, 55 og 76, altså med 27, 4, 4 og 21 løbsdages mellemrum. Indtil tallet er låst, gættes det ikke på plads, og der kommer ingen `verify-invariants`-gate på spredningen ([#4465](https://github.com/NicolaiDolmer/CyclingZone/issues/4465)).

> **Andelen måles på ANTAL LØB, ikke på løbsdage.** Det er et bevidst valg (#3327) og står i kodens overskrift. Målt på løbsdage ville D1 være 14 % — målt på løb er den 61 %.

**Hvorfor tallene er som de er.** Ejer-beslutning 7/8, ordret: *"Der mangler nogle endagsløb i 1. division. Der er for mange i 3. division. 2. division kan godt holde til et par stykker mere. Mere ensartet balance."* → D1 0,48 → 0,55 · D2 0,50 → 0,55 · D3 0,76 → 0,58 · D4 uændret niveau, nu samme tal som de øvrige.

**Hvad reglen findes for at undgå** (#3327, 4/8): *"Division 2's kalender var 33 % endagsløb og brostens-specialister havde reelt 2 etaper/pulje/sæson at bruge — ubalanceret dækning pr. terræn-familie og for lidt mix."* Altså: **specialister uden noget at køre.**

### Klasse ↔ etapeantal

`CLASS_STAGE_LENGTH_BAND` i `tierCalendarGuarantees.js:42-47`.

| Klasse | Etaper | Låst |
|---|---|---|
| ProSeries | 3-5 | 4/8 ([#3328](https://github.com/NicolaiDolmer/CyclingZone/issues/3328)) |
| OtherWorldTour A / B / C | 6-8 | 4/8 |
| **Class1 / Class2** | **3-6** | **3/9** ([#4270](https://github.com/NicolaiDolmer/CyclingZone/issues/4270)) |
| GrandTour / TourFrance / GiroVuelta / Monuments | **intet bånd** | bevidst — se §3 |

**Class1/Class2 fik båndet 3-6 den 3/9 (ejer-beslutning, lukker det tidligere §11 punkt 2).** Før stod de uden bånd — ikke fordi nogen havde besluttet det, men fordi #3328 kun tog stilling til ProSeries og WorldTour. Målt 30/8 kørte D4 **Class2-etapeløb med 2 etaper**; et etapeløb på to dage er ikke et etapeløb, det er to endagsløb med fælles klassement. Loftet 6 holder Class1/Class2 under WorldTour-båndets 6-8, så klasse-hierarkiet stadig betyder noget i længde.

**Prisen, målt og ikke gættet:** to løb falder ud af D4's vindue — `Tour du Périgord` og `Giro delle Marche`, begge `hilly_tour` med 2 etaper. D4's klasse-vindue går fra 19 til **17 brugbare etapeløb**, og `hilly_tour` fra 7 til 5. Katalog-loftet holder alligevel: 35 endagsløb + 61 etapeløbs-etaper = **96 etaper mod en kvote på 84**. Målt på S4's plan rammer D4 84 af 84.

> Kodekommentaren ved `CLASS_STAGE_LENGTH_BAND` skrev indtil 3/9 at *"GT'ens 21 etaper er ejer-bekræftet"*. **Ingen GT har 21 etaper** — de har 18, 17 og 17 (§3). Sætningen var en rest fra før kataloget blev det det er i dag, og den er nu fjernet.

### To enkeltstarter i samme etapeløb må ikke ligne hinanden (ejer 31/8, [#4539](https://github.com/NicolaiDolmer/CyclingZone/issues/4539))

**Ordret (ejer 31/8):** *"Jeg er bestemt åben overfor to enkeltstarter i samme løb her og der - Men synes ikke de må minde så meget om hinanden, eller endda som udgangspunkt skal ITT'er heller ikke ligge så tæt på hinanden synes jeg."* Udløst af La Course au Soleil (8 etaper), hvis etape 1 og 3 begge var en 20 km flad `itt` — strukturelt samme etape to gange.

| Regel | Konstant | Værdi | Låst | Fil |
|---|---|---|---|---|
| "Ligner hinanden" (predikat) | `looksLikeDuplicateTimeTrial` | samme `profile_type` **og** `distance_km` inden for ± `TT_LOOKALIKE_DISTANCE_BAND_KM` | 4/9 (#4539) | `raceStageProfileGenerator.js` |
| Distance-bånd | `TT_LOOKALIKE_DISTANCE_BAND_KM` | 8 km | 4/9 (#4539) | `raceStageProfileGenerator.js` |
| TT-loft, etapeløb ≥ `GRAND_TOUR_MIN_STAGES` | `DEFAULT_TT_CAP` | 2 (uændret, #2029) | 4/9 (#4539) | `raceStageProfileGenerator.js` |
| TT-loft, etapeløb < `GRAND_TOUR_MIN_STAGES` | `SHORT_RACE_TT_CAP` | **1** | 4/9 (#4539) | `raceStageProfileGenerator.js` |

**To ting løser problemet sammen, ikke hver for sig:**

1. **Kortere etapeløb får kun ÉN tidskørsel.** `timeTrialCap` tog før kun garantier med i betragtning — loftet var 2 uanset løbslængde, så et 8-etapers `balanced_week`-løb (som La Course au Soleil) kunne få sin garanterede `itt` **plus** en filler-rullet ekstra `itt`. Er løbet kortere end en Grand Tour (`GRAND_TOUR_MIN_STAGES`, samme tærskel som §3), er loftet nu **1** — garantier kan stadig hæve det (en fremtidig arketype med 2 garanterede TT'er ville ikke blive trimmet), men filleren kan ikke længere lægge en ekstra oveni.
2. **Grand Tours kan stadig få 2**, og risikoen for at de to ligner hinanden var allerede lukket af `markSecondIttAsHilly` (#3546 D, 17/8): en GT's ANDEN tidskørsel omdøbes altid til `itt_hilly`. To forskellige `profile_type` tæller ALDRIG som "ligner hinanden" i predikatet ovenfor, uanset distance — det er bevidst, samme "kuperet vs. flad enkeltstart er en anden etape"-logik som resten af terræn-systemet.

**Hvad predikatet IKKE fanger (bevidst, ejerens ordlyd 2. sætning er ikke implementeret endnu):** minimumsafstanden *i etapenummer* mellem to enkeltstarter ("ITT'er ... skal ikke ligge så tæt på hinanden"). Kun *lighed* (type + distance) er håndhævet her. Afstands-reglen kræver et separat ejer-lås af "hvad er for tæt" (antal etaper imellem) og er ikke en del af denne rettelse.

**Invarianten** (`no_duplicate_time_trial_stages` i `verify-invariants.js`) scanner ALLE eksisterende `race_stage_profiles` — ikke kun fremtidige genereringer — og bruger SAMME `findDuplicateTimeTrialPairs`-funktion som generatoren selv, så et fund aldrig kan skyldes to uenige definitioner af "ligner". Den retter intet; `backend/scripts/repairDuplicateItt.js` (dry-run default) foreslår en erstatningsprofil for det SENESTE af hvert par og nægter at røre en etape der allerede er kørt (`races.stages_completed`).

---

## 5. Terræn-dækning

### Etapetype → terræn-familie

`TERRAIN_FAMILY_BY_PROFILE_TYPE` i `tierCalendarGuarantees.js:100-108`. **Seks familier er defineret**, ikke fem.

| `profile_type` | Familie | Klatrevægt | Punch |
|---|---|---|---|
| `flat` | flat_sprint | — | — |
| `rolling` | **rolling** (egen familie siden 24/8) | 0,04 | 0,12 |
| `hilly` | hilly | 0,06 | 0,44 |
| `classic` | **hilly** (ejer 3/9) | 0,12 | 0,16 |
| `cobbles` | cobbles | — | 0,06 (brosten 0,66) |
| `gravel` | **cobbles** (ejer 3/9) | — | brosten 0,58 |
| `itt`, `itt_hilly`, `ttt` | itt | 0,18 (kun `itt_hilly`) | — |
| `mountain`, `high_mountain` | mountain | 0,50 | 0,04 |

**`rolling` er baroudeurens terræn og fik sin egen familie 24/8** ([#4176](https://github.com/NicolaiDolmer/CyclingZone/issues/4176)). Afgjort empirisk på overrepræsentation blandt etapevindere i S1+S2 — rolling: baroudeur 1,85 · klatrer 1,38 · sprinter 1,14 · puncheur 0,91 — ikke efter navn. Et gulv fyldt med rolling-etaper ville hverken garantere sprinteren eller puncheuren det det blev lavet til, så `rolling` hører hverken til flat_sprint eller hilly. Kompositionen (§6) er uændret: `rolling` tæller fortsat som "kuperet" dér, jf. ejerens egen gruppering i #3295.

### Begge huller er lukket 3/9 (ejer-beslutning, tidligere §11 punkt 6)

**`rolling` har nu både gulv og loft** — den eneste familie med et loft. Se `TIER_TERRAIN_FAMILY_MIN` / `TIER_TERRAIN_FAMILY_MAX` i `tierCalendarGuarantees.js`:

| | D1 | D2 | D3 | D4 |
|---|---|---|---|---|
| **rolling** | 16-30 | 6-14 | 4-12 | 3-10 |

Hvorfor også et loft, og kun på rolling: rolling er den eneste familie uden en dominerende evne (største vægte er udholdenhed 0,18 og tilfældighed 0,20, de højeste af alle ti profiltyper). Et gulv alene ville lade den vokse frit på bekostning af de familier der ER nogens speciale. De øvrige fem har en profiltype med et ejer-mål i §6/§6b og er dermed allerede loftet ovenfra.

Tallene er målt tre steder: live S3 (30/8), S4's plan uden katalog-udvidelsen, og S4's plan **med** den ([#4708](https://github.com/NicolaiDolmer/CyclingZone/issues/4270)) — det katalog sæsonen faktisk bygges på.

| | S3 live | S4 uden #4708 | S4 med #4708 |
|---|--:|--:|--:|
| D1 | 22/155 | 19/140 | 24/140 |
| D2 | 9/124 | 10/112 | 9/112 |
| D3 | 4/85 | 7/84 | 8/84 |
| D4 | **0/62** | 1/84 | **6/84** |

D4 er dét gulvet blev lavet for: S3 leverede **nul** rolling-etaper, altså ikke én dag til baroudeuren i hele divisionen, og ingen gate sagde fra. Først med katalog-udvidelsen kan D4 levere 6.

**`classic` ligger nu i hilly-familien.** 9 af S3's 426 etaper (D2 2, D3 3, D4 4) talte før ikke mod noget gulv overhovedet. `hilly_classic` er dokumenteret som samme karakter som puncheuren, og kompositionen (`PROFILE_TO_CATEGORY`) har hele tiden talt den som kuperet — de to grupperinger modsagde hinanden uden begrundelse, præcis som `itt_hilly` gjorde indtil 24/8. `classicStages` rapporteres stadig som egen kolonne.

**`gravel` hører til cobbles-familien** (ejer 3/9, [#4105](https://github.com/NicolaiDolmer/CyclingZone/issues/4105)): grusløb tæller med i brostensklassikerne. Etapetypen kommer fra grus-sporet; regel-siden er klar til den, så den første grus-etape ikke falder ud af tællingen i stilhed. Det gælder tre steder: `TERRAIN_FAMILY_BY_PROFILE_TYPE`, `cobbles_in_stagerace` i `raceRouteRealismMetrics.js` (ellers ville en konvertering fra brosten til grus se ud som et **fald** i brosten-dækning) og WT-distancebåndet.

**Grus har sit EGET §7b-finale-bånd** (ejer 3/9, valg A — se §7b's tabel). Første udkast gav grus brostens-bånd, men det holdt ikke ved måling: generatorens grus-vægte er ikke brostens-vægte. Grus afgøres langt oftere i **udbrud** end en brostensklassiker — underlaget slider feltet ned over lange, åbne sektorer i stedet for at samle det til en reduceret spurt — og den forskel er hele pointen med at grus er sin egen etapetype. Båndet er derfor afledt af `FINALE_WEIGHTS_BY_PROFILE.gravel` med samme spillerum som de øvrige rækker. Ændres vægtene, skal båndet med; `stageFinaleMetrics.test.js` fælder dem hvis de driver fra hinanden.
>
> `classic` produceres kun af arketypen `hilly_classic`. Brostensklassikere bruger `cobbles` (brosten-vægt 0,66) og tælles korrekt. **Skulle en brosten-variant nogensinde få `profile_type='classic'`, ryger den ud af tællingen i stilhed** — derfor bør klassifikationen på sigt bygge på `terrain_archetype`, ikke på `profile_type`.
>
> Historik: `rolling`, `classic` og `itt_hilly` hørte indtil 24/8 til INGEN familie og var usynlige for alle dækningsgarantier — 21 af Division 1's 140 etaper (15 %). `itt_hilly` var en enkeltstart der ikke talte som enkeltstart; den er rettet. `rolling` og `classic` er det ikke.

### 5a. `rolling` grupperes ni steder — familien ovenfor er kun det ene

Familie-tabellen ovenfor siger at `rolling` er baroudeurens terræn. **Det er én af ni grupperinger i `backend/lib/`, og seks af de andre placerer den sammen med `flat`.** Ejer-beslutningen 24/8 er altså gennemført præcis dér hvor den blev truffet, og ingen andre steder. Kortlagt 2/9 ([#4596](https://github.com/NicolaiDolmer/CyclingZone/issues/4596)), efter ejer-flag i Discord 1/9: *"jeg forventer langsigtet, at 'rolling' etaper, skal være i bakke [...] Det er faktisk ikke sikkert, at der er lavet om i raceengine, måske er det kun generatoren."*

Formodningen var korrekt — og undervurderede omfanget: der er heller ikke lavet om i generatorens finale-logik.

**Bakke-/udbruds-siden (3)**

| Konstant | Fil | Gruppering | Hvad den styrer |
|---|---|---|---|
| `TERRAIN_FAMILY_BY_PROFILE_TYPE` | `tierCalendarGuarantees.js:100` | egen familie `"rolling"` | Terræn-gulve (§5) |
| `PROFILE_TO_CATEGORY` | `calendarCompositionTargets.js:71` | `rolling → "hilly"` | Komposition (§6) |
| `GC_RELEVANT_PROFILES` | `raceRoles.js:208` | med `hilly`/`mountain`/`classic` | Helper-arbejde koster GC-sats, ikke leadout-sats |

**Flad-siden (6)**

| Konstant | Fil | Gruppering | Hvad den styrer |
|---|---|---|---|
| `PROFILE_TO_BUCKET` | `raceTerrain.js:8` | `rolling → "flat"` | **Kaptajn-prioriteternes terræn-bucket — spiller-vendt** |
| `FLAT_FAMILY` | `raceStageProfileGenerator.js:716` | `{flat, rolling}` | **GT'ens afsluttende etape** (l. 633) + `sprint_finale`-arketypen (l. 721) |
| `SPRINTER_DENSITY_PROFILES` | `raceSimulator.js:437` | `{flat, rolling}` | Sprinter-tæthed i `routeBreakawayFactor` |
| `FLAT_INCIDENT_PROFILES` | `raceTimeline.js:68` | `{flat, rolling}` | Styrt/uheld vægtes mod sidste kvartal (positionskamp) |
| `WIND_EXPOSED_FAMILY` | `routeSegments.js:233` | `{flat, rolling, cobbles}` | +0,1 vind-eksponering i vejret |
| `FLAT_FAMILY` | `stageOrderMetrics.js:16` | `{flat, rolling}` | Målings-siden af #3326's etaperækkefølge |

> ⚠ **De to tungeste er `raceTerrain.js` og GT-finalen.**
>
> `raceTerrain.js`s docstring kalder de fem buckets *"strategi-buckets som kaptajn-prioriteter er rangordnet pr."* Det er ikke intern bogholderi — det er den kasse **spillerens taktik-valg tolkes i**. Sætter en spiller kaptajnen op til en rolling-etape, behandles den som en flad dag. Filen noterer selv at den *"genbruges senere i S4/S5 (terræn-DNA, rolle-hints)"*, så placeringen forplanter sig til systemer der endnu ikke er bygget. Det gør den billigere at afgøre nu end senere.
>
> `toGrandTourFinale` (`raceStageProfileGenerator.js:633`) vælger GT'ens sidste etape som *"flad/enkeltstart → sidst (aldrig bjerg)"* — og `FLAT_FAMILY` gør `rolling` til en gyldig kandidat. **En Grand Tour kan altså slutte på en etape der ender i udbrud 65 % af gangene** (finale-fordelingen for `rolling`: breakaway 65 / reduced_sprint 20 / bunch_sprint 15, `raceStageProfileGenerator.js:140`). Samme spænding i korte etapeløb via `sprint_finale`.

**Tre af flad-placeringerne er formentlig rigtige som de er** og bør bekræftes frem for flyttes: sprinter-tæthed (mange sprinterhold jager et udbrud ned — også på en rullende dag), vind-eksponering (rullende terræn er åbent) og hændelses-vægtning. De står her for at være dokumenterede undtagelser i stedet for udokumenterede afvigelser.

**Uenighed inden for samme fil:** `raceTimeline.js` har både `FLAT_PROFILES = {flat}` (l. 66) og `FLAT_INCIDENT_PROFILES = {flat, rolling}` (l. 68) — to klassifikationer af samme etape, til hvert sit formål, tre linjer fra hinanden.

**Spejlinger i tests og scripts** er ikke selvstændige beslutninger, men skal følge med hvis noget flyttes: `raceStageProfileGenerator.test.js:41` (`SPRINT_FRIENDLY`), `stageOrderReorder3371.js:18` (`BREAKER_TYPES`, `PREFERRED_OPENERS`), `simulateSeasonDryRun.js:647`.

> **Ændr én gruppering ad gangen, med måling imellem.** De ni rammer generator, motor, tidslinje, vejr, roller og taktik-UI. En samlet "flyt rolling til bakke" ville flytte for mange variable til at nogen bagefter kan se hvad der virkede.

Evnevægtene selv (`raceStageProfileGenerator.js:107`) hører hverken til flad eller kuperet: udholdenhed 0,18 · flad 0,12 · punch 0,12 · **tilfældighed 0,20** — den højeste randomness af alle ti profiltyper. Det er dét der gør den til en udbrudsdag, og det er målt, ikke navngivet.

### Gulve (minimum antal ETAPER pr. pulje pr. sæson)

| Familie | D1 | D2 | D3 | D4 |
|---|---|---|---|---|
| cobbles | 3 | 6 | 5 | 1 |
| flat_sprint | 20 | 15 | 12 | 8 |
| itt | 5 | 4 | 3 | 1 |
| hilly | 10 | 8 | 8 | 6 |
| mountain | 28 | 20 | 12 | 13 |
| **rolling** | **16** | **6** | **4** | **3** |
| **rolling (loft)** | **30** | **14** | **12** | **10** |

`TIER_TERRAIN_FAMILY_MIN` + `TIER_TERRAIN_FAMILY_MAX` i `tierCalendarGuarantees.js`. **Seks gulve, seks familier** siden 3/9.

> Rolling-båndet dømmes af `detectTerrainBandViolations`, ikke af `detectCoverageViolations`. Det er rødt/grønt i scorecardet og stopper `--apply`, men det ændrer ikke #4215's eksisterende CI-dom — samme afgrænsning som §6b's uniforme mål og §6's strenge tolerance allerede har. Ellers ville en ejer-beslutning om S4's kalender vælte en grøn gate for alt andet arbejde i repoet.

> ⚠ **Gulvene er regressionsværn, ikke kvalitetsmål.** De blev sat *"et godt stykke under nuværende observerede niveau (prod, sæson 2, 4/8)"* — altså efter hvad kalenderen tilfældigvis leverede, ikke efter hvad der er godt spil. Undtagelser: D2 cobbles hævet 2 → 6 (ejer-ask 4/8) og mountain-gulvene empirisk kalibreret mod katalogets loft (#3469, 7/8).
>
> **Det er mekanismen bag at de samme problemer gentager sig:** kalenderen har gulve der forhindrer den i at blive værre, men ingen mål der gør den bedre. Ejer-beslutning 24/8: kompositionsmålene (§6) skal gælde pr. division med stram tolerance — det er dét der skal løfte niveauet, ikke gulvene.

### Arketype-reservationer

Gulvene *måler* efter selection. Reservationerne *sikrer* før: antal løb af hver arketype der tages FØR prestige-walket. `TIER_ARCHETYPE_RESERVATIONS` i `tierCalendarGuarantees.js`, #3295.

| Arketype | D1 | D2 | D3 | D4 | Hvad den er eneste kilde til |
|---|--:|--:|--:|--:|---|
| `itt_classic` | 1 | 1 | 1 | **2** | fritstående enkeltstart |
| `cobbled_classic` | **6** | 5 | 4 | 0 | brostens-endagsløb |
| `cobbled_tour` | 1 | 1 | 1 | 1 | brosten i etapeløb |
| `summit_tour` | 0 | **5** | **5** | 2 | summit-finaler, holder nedkørsels-andelen nede |
| `hilly_tour` | 0 | 2 | 1 | 2 | etapeløb uden bjergetape |
| `balanced_week` | 0 | 0 | **1** | **2** | eneste arketype med ITT i sine garantier |

D1's `cobbled_tour` stod på 0 fra 21/8 ([#4075](https://github.com/NicolaiDolmer/CyclingZone/issues/4075)), fordi kataloget kun havde 2 og D1's reservation støvsugede det ene D2 og D3 kunne nå. **Den er 1 igen siden 3/9** (ejer-beslutning, [#4270](https://github.com/NicolaiDolmer/CyclingZone/issues/4270) valg A): katalog-udvidelsen hævede forsyningen, så D1 kan få sit eget brosten-etapeløb uden at tage D2's eller D3's. Tabellen ovenfor stod med 0 indtil 20/9 — den var ikke fulgt med.

**Ændret 26/8 ([#4272](https://github.com/NicolaiDolmer/CyclingZone/issues/4272)), begge ejer-asks:**

- **D1 `cobbled_classic` 4 → 6.** Ejeren 26/8: *"Det er ikke okay, at division 1 kun har 3 brostensetaper."* D1 går fra 4 til 6 brosten-etaper (2,6 % → 3,9 %). **Ikke helt i mål**, og tallet er valgt på en MÅLT afvejning, ikke på hvad der maksimerer D1:

  | `cobbled_classic` | D1 brosten | D3 etaper | D3 dage uden afgørelse |
  |---|--:|--:|--:|
  | 4 (før) | 4 (2,6 %) | 86 | 7 |
  | **6** | **6 (3,9 %)** | 84 | **7** |
  | 7 | 7 (4,5 %) | 82 | **11** |
  | 8 | — | — | D3 under sit brostens-gulv (4 < 5) |

  Brostens-klassikere er ENDAGSLØB, og endagsløb er det der skaber afgørelses-dage. Flyttes de syvende og ottende til D1, mister D3 fire dage hvor noget afgøres — en dårlig handel for én ekstra brosten-etape. Ved 8 bryder D3's ejer-låste gulv helt (samme forsynings-konflikt som [#4075](https://github.com/NicolaiDolmer/CyclingZone/issues/4075)). K-B-målet på 6 % (≈ 9 etaper) kræver flere brostens-løb i kataloget.

  > **Bemærk:** `daysWithoutDecisionCount` MÅLES af pakkeren, men er ikke gated. Denne afvejning ville derfor ikke være fanget af et grønt scorecard — den blev fundet ved at diffe før/efter.
- **D4 `balanced_week` 0 → 2, `itt_classic` 1 → 2.** D4 lå på 5 % enkeltstart mod målet 10 %. Årsagen var målt: D4's klasse-vindue (Class1/Class2) rummer kun 3 fritstående ITT-løb, og dets etapeløbs-arketyper (`summit_tour`, `hilly_tour`) er så korte at garantierne opbruger alle etape-pladser — `balanced_week` er den eneste arketype i vinduet der **garanterer** en ITT. Resultat: 3 → 5 ITT-etaper (4,8 % → 8,1 % på det daværende plan; **målt live 30/8 er den 9,7 %**).

**Ændret 20/9 ([#5405](https://github.com/NicolaiDolmer/CyclingZone/issues/5405)), ejer-go — D2 `summit_tour` 2 → 5, D3 `summit_tour` 3 → 5, D3 `balanced_week` 0 → 1:**

Afgørende bjergdage lå under målet i både D2 og D3. Undersøgelsen 19/9 (`docs/audits/2026-09-19-5405-bjergdage-bytte.md` + `docs/audits/2026-09-19-5405-nye-bjergloeb-udkast.md`) viste at hverken halvdel virker alene:

- **Kun nye bjergløb i kataloget:** D2 og D3 står *præcis* uændrede — ikke én etape flytter. Etape-kvoten pr. division er eksakt, så en division tager i store træk det antal bjergløb dens reservation siger og fylder resten op efter prestige. Nye Class1-løb lander desuden alle i D4 og gør den for bjergrig.
- **Kun højere reservation:** D3 når bjerg-målet, men falder ud af enkeltstarts-båndet. Ingen af D3's bjerg-arketyper garanterer en ITT, så hver ekstra bjergdag blev betalt med en enkeltstart.

**De to sammen er fixet.** Forsyningen er tre nye ProSeries-`summit_tour`-løb (`database/2026-09-20-5405-tre-nye-bjergloeb.sql` — ProSeries er den eneste klasse D2 og D3 deler), og D3's `balanced_week` er det der betaler enkeltstarten tilbage. Målt i tørkørsel **uden** `--uniform-tilt`: alle fire divisioner inden for både bjerg- og enkeltstarts-målet for første gang, afvigelserne på de uniforme mål fra to til nul, nul blokerende og nul apply-blokerende fund før som efter, sæsons-finale-afvigelserne uændrede. Tallene ligger i `balance-internals/2026-09-19-s4-kalender-kvalitet/` (gitignoreret).

**Hvorfor D2 står på 5 og ikke 6.** Det er målt, ikke valgt: med 6 skyder D2 over bjerg-målet i den anden retning, og den ene af de to uniforme afvigelser bliver stående — bare med modsat fortegn. Ét bjergløb mere til D2 løser altså ikke noget; det flytter kun fejlen.

**Den ærlige note om klassen:** alle tre forbilleder er i virkeligheden UCI 2.1 (= Class1). De ligger én klasse højere, fordi de ellers aldrig kan nå D2 — katalogets ProSeries- og WorldTour-bånd er allerede fyldt 1:1 mod virkeligheden. Ejeren har taget stilling til afvigelsen 20/9.

**Tabellen siger hvad der reserveres, ikke hvad der køres.** Arketypen er en etiket. Løbstypen og den faste rute afgør terrænet, og de to kan være uenige. Fra S7 retter terræntrinnet nedenfor det.

Tabellen er låst af `tierCalendarGuarantees.test.js` og forsyningen af `catalogSupplyCheck.test.js`. Flyt ikke et tal uden en ny måling og et ejer-go.

> ⚠ **En reservation under walkets eget resultat har NUL effekt** (undersøgelse 19/9, [#5405](https://github.com/NicolaiDolmer/CyclingZone/issues/5405), fund F5 i `docs/audits/2026-09-19-5405-bjergdage-bytte.md`). Reservations-fasen tager et fast antal løb af en arketype FØR prestige-walket — men walket tager også selv løb af den arketype. Sætter man reservationen til et tal divisionens almindelige walk alligevel leverer, ændrer tabellen ingenting, og en tørkørsel ser ud som om knappen ikke virker. **En reservation er kun en knap når den ligger OVER hvad walket selv leverer.** Det skal efterprøves før en reservations-ændring foreslås som fix: mål hvad divisionen får UDEN reservationen, og sæt først tallet derefter.

---

### 5a2. Terræntrinnet: faktisk terræn i udvælgelsen (fra S7, D2-D4, ejer 16/12, [#9431](https://github.com/NicolaiDolmer/CyclingZone/issues/9431))

**Rodårsagen.** Udvælgelsen så kun på arketypen. Division 3 fik derfor løb, der hedder noget andet, men kører på brosten eller grus, og for lidt højbjerg. Ingen fordeling af de frie etaper kan rette et forkert løbsudvalg bagefter.

**Reglen** (`rebalanceTierTerrain` i `tierRaceSelection.js`, terrænet fra `tierTerrainPlan.js`). Efter den almindelige udvælgelse tælles hvert løbs faktiske terræn: løbstype, signatur og fast rute. Er et mål brudt, byttes der i denne rækkefølge:

1. **For meget brosten og grus:** først et løb af en type, der står over ejerens tabel A, derefter det lavest rangerede endagsløb på brosten eller grus. Et endagsløb erstattes af en flad klassiker. Mangler der også højbjerg, vælges et bjergløb.
2. **For lidt højbjerg:** de lavest rangerede flade endagsløb erstattes af ét kort bjergløb med samme antal løbsdage.
3. **Søgning:** er der stadig et brud, prøves bytter én mod én med samme etapeantal, højst `TERRAIN_SEARCH_MAX_SWAPS`.

**Et mål er først brudt, når ingen af `TERRAIN_PLAN_DRAWS` forsøg med de frie etaper når det** (`makeTierTerrainPlanner`). Gen-trækket prøver også flere, så et enkelt uheldigt forsøg må ikke koste divisionen et løb.

**Et bytte må aldrig** ændre kvoten eller klasserne, bringe en type over tabel A, fjerne det sidste løb af en type, tage løb der er reserveret til en lavere division, eller røre en fast rute. Trinnet retter kun et brudt terrænmål: står en type over tabel A i forvejen, uden at et mål er brudt, bliver den stående. Division 1 er ikke med, fordi ungdommens mini-udgaver hænger på dens løb. Med et andet frø end det faste kan Division 1 derfor få for meget brosten, og så stopper porten kalenderen.

**Kan målene ikke nås,** bliver det et kalender-brud uden override, og der skrives intet. Hvert bytte står i tørkørslens log.

**En pulje, der vågner midt i sæsonen** (§2e), vælger blandt de løb, divisionen kører i en hel sæson, og får samme etaper som søsterpuljerne. Går de ikke præcist op i den mindre kvote, fyldes resten fra kataloget. Gulvene ovenfor er sat for en hel sæson, men dømmer også et udsnit. En pulje, der vågner sent, kan derfor blive afvist; det gjaldt også før S7. Om gulvene skal dømmes anderledes for et udsnit, er ikke besluttet.

Tal og løbsliste: `balance-internals/2026-12-16-9431/`. Test: `s7CalendarTargets9431.test.js`.

---

## 5b. Katalog-lofterne — en forsyningsgrænse, ikke en generator-fejl

Tre mål kan i dag **ikke nås uanset hvordan generatoren kalibreres**, fordi kataloget ikke indeholder de løb der skal til. Det er ikke en fejl i pakkeren, og det skal ikke fejlsøges som en. Det er samme fejlklasse som `.claude/learnings/2026-08-06-garanti-uden-forsyning-blokerede-s3-kalenderen.md`: en garanti uden forsyning er en blokering, ikke en garanti.

**Opdateret 3/9.** De tre lofter nedenfor stod fra 30/8 og er alle tre flyttet — af to ejer-beslutninger samme dag: D4's tæthed 2 → 3 (§1) og katalog-udvidelsen med 46 nye løb (8 OtherWorldTourA · 5 OtherWorldTourB/C · 10 ProSeries · 8 Class1 · 15 Class2).

| Loft | Mål | S3 live (30/8) | S4-plan, nyt katalog (3/9) | Status |
|---|--:|--:|--:|---|
| D1 brosten | 5 % | 3,9 % | **5,0 %** | **lukket** — af nye brostens-løb, ikke af en slækket regel |
| D4 enkeltstart | 10 % | 9,7 % | **8,3 %** | inden for ±2 pp. Class2-løbene gav D4 flere fritstående ITT; margin er stadig tynd |
| D4 højbjerg | 12 % | **16,1 %** | **13,1 %** | inden for ±2 pp. **Halvdelen kom fra tætheden alene**: ved density 3 skal D4 finde 84 etaper i stedet for 56 og må længere ned i sit vindue, så `summit_tour`-blokken fortyndes af sig selv (16,1 → 11,9 % før de nye løb) |
| D4 etapeløb i vinduet | — | 19 | **17 brugbare** | Class1/Class2-båndet [3-6] tager to 2-etapers `hilly_tour` ud (§4). Katalog-loftet er 96 etaper mod en kvote på 84 |

> **Tre af rapportens fire blokerende fund er lukket af kataloget, ikke af regler.** D1's brosten-i-etapeløb (0 < 1), D1's nedkørsels-finaler (6 < 8) og D2's komposition (kuperet +5,4 / bjerg −7,5) er alle grønne efter udvidelsen. Det er §5b's egen pointe, dokumenteret: **et katalog-loft lukkes ved at tilføje løb, ikke ved at slække et mål.**

> ⚠ **De tal der stod i `docs/NOW.md` var forældede.** NOW.md skrev D1 brosten 4,5 % og D4 ITT 8,1 %. Målt live 30/8 er de **3,9 %** og **9,7 %**. 4,5 % var scenariet med `cobbled_classic` = 7, som blev fravalgt (se afvejningstabellen i §5), og 8,1 % var plan-tallet, ikke det materialiserede. Brug de målte tal.
>
> NOW.md noterede desuden **41,9 % opad-finaler i D4** som følge af summit_tour-overskuddet. Det tal stammer fra #4272-arbejdet 26/8 og er **ikke genmålt 30/8** — behandl det som en indikation, ikke som en måling.

**Reglen:** et katalog-loft må aldrig lukkes ved at slække et mål eller ved at regenerere (§2c). Det lukkes ved at tilføje løb til `race_pool` før næste sæson bygges, eller ved at ejeren beslutter at målet ikke gælder for den division.

---

## 5b1. Forsynings-kontrollen — spørg FØR sæsonen bygges, ikke otte dage før

Alle tre lofter i §5b blev fundet **efter** at nogen havde bygget en kalender og undret sig over et rødt tal. Det samme skete 19/9: Division 2 og 3 manglede afgørende bjergdage, og spørgsmålet "kan kataloget overhovedet levere det?" blev først stillet otte dage før et sæsonskifte. Det er ikke en generator-fejl og skal ikke fejlsøges som en — men det er heller ikke et vilkår. Spørgsmålet kan besvares på kataloget alene, uden at bygge noget.

**Kontrollen:** `backend/lib/catalogSupplyCheck.js` (ren funktion, ingen DB, ingen skrivning) + rapporten `backend/scripts/dev/catalogSupplyReport.mjs`.

```
# mod den committede fixture — ingen credentials, ingen netværk
node backend/scripts/dev/catalogSupplyReport.mjs --all

# mod prod-kataloget, read-only
infisical run --env=prod -- node backend/scripts/dev/catalogSupplyReport.mjs --prod
```

For hver division og hvert terræn-mål (§5's familie-gulve og rolling-loftet, §6b's tre uniforme mål, §6's K-B-profil) svarer den på fire ting: **kravet**, det **tilladte område**, det **bedst opnåelige**, og **hvilke løbstyper der kan bidrage** — plus de arketyper der findes i kataloget men ligger uden for divisionens klasse-vindue. §5's arketype-reservationer dømmes for sig.

### De tre tal, og hvad de hver især kan bevise

| Tal | Hvordan | Hvad det beviser |
|---|---|---|
| **loft** | eksakt knapsack mod §1b's præcise etape-kvote, hvor hvert løb bidrager med sit **størst mulige** udfald | et mål **over** loftet kan ikke nås — et mål **under** loftet er ikke dermed nået |
| **garanteret** | samme knapsack, men kun arketypernes **garantier** (ARCHETYPE_PROFILES), uden filler | ligger kravet over dette tal, kan målet kun nås hvis det tilfældige filler-træk spiller med |
| **bestridt** | et løb kan kun ligge i ÉN division (#2276), så foreningen af en gruppe divisioners klasse-vinduer skal kunne bære gruppens samlede krav | er summen for lille, kan **ikke alle** divisioner i gruppen nå målet — uanset hvem der vælger først |

Loftet er **bevidst optimistisk**: det ser bort fra den grådige prestige-rækkefølge, endagsløb/etapeløb-budgettet, reservationerne og at de øvrige mål skal opfyldes af det **samme** udvalg. Det er nok til at fange "umuligt", og det står i kodens egen docstring at det er et loft. Kontrollen kan bevise mangel; den kan ikke afgøre en prioritering mellem to mål, og den foregiver ikke at kunne det.

> **Målt 19/9 mod det committede katalog: intet mål ligger over sit loft, og ingen gruppe af divisioner er bestridt.** Den bindende grænse for S4's kalender er altså **ikke** at løbene mangler — den er at kvoten er fast, så mål der konkurrerer om den samme kvote ikke kan mættes samtidigt. Undersøgelsen i `docs/audits/2026-09-19-5405-bjergdage-bytte.md` nåede frem til det samme ad en helt anden vej (dens F1: det bjergrige løb Division 3 manglede, lå ubrugt i kataloget).
>
> Det ENE kendte fund er at **`rolling` ikke har nogen garanteret kilde i nogen division** — ingen arketype garanterer en rullende etape, så §5's rullende-gulv hviler udelukkende på filler-trækket. Det er ikke en hypotese: målt i S3 leverede D4 **nul** rullende etaper. Fundet er låst i `KNOWN_SUPPLY_DEVIATIONS` som en navngiven afvigelse med udløbsdato, så CI er grøn i dag og går rød hvis forsyningen forværres. Det lukkes af §6b's genkalibrering af filler-vægtene pr. division (S5-opgaven) eller af en arketype med en rullende garanti — ikke ved at sænke gulvet. *Fra sæson 5 holder terræn-kvoten pr. division (§7c, #6367) rolling-båndet med én etapes margin; forsynings-afvigelsen står til den udløber.*

### Hvornår den skal køres (binding)

1. **Ved enhver katalog-ændring.** Tilføjes, pensioneres eller omklassificeres løb i `race_pool`, køres rapporten i samme PR, og dens sammendrag skrives i PR-body'en.
2. **Senest EN MÅNED før et sæsonskifte** — ikke otte dage før. Et katalog-loft lukkes ved at tilføje løb (§5b), og det tager tid at finde, beskrive og seede dem.
3. **Før en ændring af `TIER_ARCHETYPE_RESERVATIONS` eller `TIER_CLASS_WHITELIST` foreslås som fix.** Begge flytter hvilke løb en division kan nå, og kontrollen siger med det samme om forsyningen overhovedet er der.

`backend/lib/catalogSupplyCheck.test.js` kører kontrollen mod den committede fixture i CI. Et **nyt** umuligt eller bestridt mål fælder testen og kan ikke registreres væk — det lukkes ved at tilføje løb.

---

## 5c. Det uafgjorte: arketype-loft eller flere katalog-løb

**Ejer-beslutningen mangler stadig.** [#4272](https://github.com/NicolaiDolmer/CyclingZone/issues/4272) lukkede to reservations-justeringer, men efterlod ét spørgsmål åbent, og det er et **spildesign-valg**, ikke en teknisk afvejning. Det står som §11 punkt 3. Gæt det ikke på plads.

---

## 6. Komposition (terræn-fordeling)

| Kategori | Mål |
|---|---|
| flad | 24 % |
| kuperet | 33 % |
| bjerg | 28 % |
| enkeltstart | 10 % |
| brosten | 5 % |
| TTT | 0 % (motoren scorer den ikke endnu) |

`ACTIVE_TARGET` i `calendarCompositionTargets.js`, ejer-beslutning 6/8 ([#3295](https://github.com/NicolaiDolmer/CyclingZone/issues/3295)). **Brosten rettet 6 % → 5 % og kuperet 32 % → 33 % (ejer-beslutning 31/8, [#4103](https://github.com/NicolaiDolmer/CyclingZone/issues/4103))** — lukker det tidligere §11-punkt "5 % eller 6 %?": 5 % vandt, for BEGGE de tidligere konkurrerende mål (se §6b). Tabellen nedenfor (målt 30/8) er FØR denne rettelse og er ikke genmålt — den viser stadig retningen af de øvrige brud.

**Ejer-beslutning 24/8:** målene skal rammes **pr. division**, ikke kun på sæson-aggregatet, og med den **strenge** tolerance: **±2 pp**, skaleret så en division aldrig kræves at ramme finere end ±2 løbsdage. Det er tolerancen. Der er ikke andre.

> ⚠ **`TIER_COMPOSITION_TOLERANCE_PP` (7/5/8/10 pp) er afløst og skal slettes.** Den står stadig i `calendarCompositionTargets.js:138`. Den blev sat 8/8 til den største afvigelse der fandtes på daværende plan plus en buffer — altså kalibreret mod virkeligheden i stedet for mod målet. Så længe begge tal lever i filen, har den samme kalender **to domme**: `seasonCalendarGate.gatePlan` bruger de løse tal, dette dokument lover de stramme. Det er §10's modsigelse 2, og den er ikke lukket.

**Fra S7 er der kun den strenge dom ([#9431](https://github.com/NicolaiDolmer/CyclingZone/issues/9431)).** `tierCompositionTolerancePp` giver ±2 pp, dog mindst ±2 løbsdage, til både gen-trækket, terræntrinnet, `gatePlan` og scorecardet, og intet flag lemper det. Den løse tabel ovenfor dømmer kun S3-S6 og må derfor ikke slettes endnu. Terræn-kvoten sigter siden #8259 efter 22 % flad og 35 % kuperet, altså på kanten af båndet om 24 og 33, og kendte kun den løse tolerance. En division kunne derfor ende én etape forbi. Fra S7 koster det for kvoten at komme inden for én etape af kanten (`S7_QUOTA_STRICT_MARGIN_STAGES`); sigtet er ellers uændret.

> **Afgjort for S7 (ejer 17/12, [#9431](https://github.com/NicolaiDolmer/CyclingZone/issues/9431)):** målet er 24 % flad og 33 % kuperet, altså tabellen ovenfor. Ejerens beslutning 26/11 om ca. 22 % flad ([#5841](https://github.com/NicolaiDolmer/CyclingZone/issues/5841), punkt c) gælder fra S8 og bygges i [#9503](https://github.com/NicolaiDolmer/CyclingZone/issues/9503). Kvotens sigte (22/35) blev flyttet allerede 26/11; porten dømmer S7 efter 24/33.

**Målt på live sæson 3, 30/8, mod det stramme ±2 pp** (én repræsentativ pulje pr. division; nævneren er divisionens egne etaper):

| Kategori | Mål | D1 | D2 | D3 | D4 | Sæson |
|---|--:|--:|--:|--:|--:|--:|
| flad | 24 % | 25,2 | 25,0 | **28,2** | **30,6** | **26,5** |
| kuperet | 32 % | 32,3 | 31,5 | 30,6 | **24,2** | 30,5 |
| bjerg | 28 % | 29,0 | **24,2** | 28,2 | 30,6 | 27,7 |
| enkeltstart | 10 % | 9,7 | **14,5** | **5,9** | 9,7 | 10,3 |
| brosten | 6 % | **3,9** | 4,8 | 7,1 | 4,8 | 4,9 |
| TTT | 0 % | 0 | 0 | 0 | 0 | 0 |

Fed = uden for ±2 pp. **7 brud pr. division** (D1 1 · D2 2 · D3 2 · D4 2), og **sæson-aggregatet er selv brudt på flad** (26,5 % mod loftet 26,0).

> Dokumentet skrev indtil 30/8 *"sæsonen grøn på alle seks akser, men 11 brud fordelt på alle fire divisioner"*. **Ingen af de to led er sande længere** — det er 7 brud, og sæsonen er ikke grøn. Tallet 11 stammede fra en plan-måling, ikke fra live data.

### Kalibrering 21/9 ([#5405](https://github.com/NicolaiDolmer/CyclingZone/issues/5405)) — tredje gang vægtene er sat

`ARCHETYPE_PROFILES`' filler-vægte er **re-kalibreret 21/9**, efter 6/8 og 7/8. Udløseren var katalog-udvidelsen i [#5450](https://github.com/NicolaiDolmer/CyclingZone/issues/5450): tre nye bjergrige etapeløb plus hævede summit-reservationer i D2 og D3. Den løste §6b's afgørende bjergdage, men skubbede sæsonens K-B-komposition den anden vej — bjerg over det øvre bånd og kuperet ned på den nedre grænse i S4-tørkørslen. Det er den vekselvirkning §5b beskriver: **kataloget bestemmer hvad der kan fordeles, vægtene fordeler det.**

Metoden er uændret fra 7/8 — eksisterende vægte gange en tilt, afrundet til heltal:

```
cd backend   # begge scripts ligger under backend/scripts/ og køres derfra, som i §2d
# 1) find tilt'en (read-only, kun SELECT, ingen DB-skrivning)
infisical run --env=prod --silent -- node scripts/calibrateCalendarComposition.js --plan 4
# 2) verificér mod den fulde tørkørsel (skriver aldrig uden --apply)
infisical run --env=prod --silent -- node scripts/buildSeasonCalendar.js --season 4 --first-day 2026-09-28
```

**ÉT FÆLLES TILT, TO DATASÆT.** Første forsøg søgte mod S4-planen alene. Det ramte S4 pænt og gjorde regressionsvagten i `backend/lib/calendarCompositionCalibration.test.js` rød: det frosne kalender-snapshot i `__fixtures__` blev drevet uden for ±2 pp på kuperet. Vagten findes præcis for at fange at en velment justering af én sæsons balance skubber en anden skæv. Den gældende tilt er derfor fundet mod **begge** datasæt på én gang — som 7/8-kalibreringen gjorde med S2+S3 — og kun et tilt der holder begge inden for ±2 pp uden realisme-brud kom i betragtning. **Kalibrerer du disse vægte igen: kør altid begge datasæt, ellers rammer du det samme hul.**

**Tilt'ens retning:** kuperet og bjerg let ned, flad urørt; ITT, brosten og TTT urørt. De konkrete faktorer og de målte fordelinger står i kalibrerings-blokken i `backend/lib/raceStageProfileGenerator.js` og — med fulde tal — i den gitignorerede `balance-internals/2026-09-21-s4-komposition-kalibrering/`.

**Forskel fra 7/8's metode:** dér var begge sæsoner fremtidige. I dag er S2 og S3 begge materialiserede og låste — en vægt-ændring rører dem ikke. Snapshottet er derfor ikke en sæson vi bygger, men den frosne prøve vagten måler på; S4-planen er den sæson der faktisk bygges. Begge skal holde, af hver sin grund.

**Hvad kalibreringen gjorde bedre (målt på tørkørslen mod prod, uden `--uniform-tilt`):**

- K-B-kompositionen: to kategorier uden for ±2 pp → **nul**. Alle seks akser i mål.
- §6's strenge ±2 pp pr. division: syv afvigelser fordelt på alle fire divisioner → **tre**. D1 og D2 rene, D3 én, D4 to.
- §6b's uniforme mål holder i **alle fire** divisioner, før og efter. Højbjerg var stop-betingelsen — tilt'ens bjerg-faktor rammer `high_mountain` og `mountain` ens, fordi de deler kompositions-kategori — og en kraftigere bjerg-dæmpning end den valgte skubbede faktisk D1 under målet i målingen.
- §7b's finale-bånd: **seks kendte linjer → fem**, og ingen af dem på divisions-niveau. Se §7b nedenfor.
- Kvote (§1b) 100 % i alle fire · 140 løbsdage i alle fire (§1d) · 0 placeringsbrud · terræn-gulvene (§5) holder · realisme-båndene GO.

---

`ARCHETYPE_PROFILES`' filler-vægte er i dag kalibreret mod **sæson-aggregatet** — én global vægttabel for alle fire divisioner. Kalibrering **pr. division** er forudsætningen for at de stramme tal kan nås; se [#4176](https://github.com/NicolaiDolmer/CyclingZone/issues/4176). **Undtagelsen er §6b's tre kategorier** (itt/brosten/high_mountain), som fik en pr.-tier-kalibrering 31/8 — se §6b nedenfor. De resterende tre K-B-kategorier (flad/kuperet/almindelig bjerg) er stadig KUN globalt kalibreret; det er #4176's åbne rest.

---

## 6b. De tre kategorier der skal ramme samme tal i ALLE divisioner

Ejer-beslutning 23/8 ([#4103](https://github.com/NicolaiDolmer/CyclingZone/issues/4103)). Ud over K-B-profilen i §6 har **tre** kategorier et mål der er **det samme i alle fire divisioner**, med samme lave tolerance. Baggrunden var målt: ITT svingede fra 1,8 % i D4 til 15,5 % i D3, og den spredning skal ikke længere accepteres som katalog-loft.

| Kategori | Mål (andel af divisionens egne løbsdage) | Tolerance | Konstant |
|---|--:|--:|---|
| enkeltstart (`itt` + `itt_hilly`) | 10 % | ±2 pp | `TIER_UNIFORM_TARGET_FRACTIONS.itt` |
| brosten + grus (`cobbles` + `gravel`) | 5 % | ±2 pp | `TIER_UNIFORM_TARGET_FRACTIONS.cobbles` |
| højbjerg (`high_mountain`) | 12 % | ±2 pp | `TIER_UNIFORM_TARGET_FRACTIONS.high_mountain` |

Fra S7 holder løbsudvalget selv brosten- og højbjerg-målet (§5a2), og gen-trækket kræver alle tre (§7g).

`calendarCompositionTargets.js:279-287`, tolerancen i `TIER_UNIFORM_TOLERANCE_PP`. Nævneren er alle divisionens etaper, samme nævner som §6.

**Én ting adskiller dem stadig fra §6's profil:** de holder `high_mountain` ADSKILT fra almindelig `mountain`, hvor K-B lægger de to sammen — #4103 handler specifikt om summit-tætheden. Brosten-modsigelsen (5 % her mod K-B's tidligere 6 %) er LUKKET 31/8: ejeren valgte 5 %, og K-B's egen brosten-mål i §6 er rettet til at matche (det spørgsmål er dermed afgjort og fjernet fra §11).

**Målt på live sæson 3, 30/8:**

| | D1 (155) | D2 (124) | D3 (85) | D4 (62) |
|---|--:|--:|--:|--:|
| enkeltstart | 9,7 % | **14,5 %** | **5,9 %** | 9,7 % |
| brosten | 3,9 % | 4,8 % | **7,1 %** | 4,8 % |
| højbjerg | **7,7 %** | **5,6 %** | 10,6 % | **16,1 %** |

Fed = uden for ±2 pp. **6 brud.** Højbjerg er brudt i **tre** af fire divisioner (D1, D2, D4), og D4 er brudt i den MODSATTE retning af D1 og D2. #4103 bærer i dag et done-flag; det er ikke sandt for hverken generatoren eller live-data.

> ⚠ **Ejer-beslutning 3/9: S4 bygges UDEN `--uniform-tilt`.** Tilten er kalibreret proportionalt mod S3's live-måling, og kørt mod S4's faktiske løbsudvalg gør den planen **målt dårligere**: 5 §6b-brud i stedet for 4, og én ekstra blokerende gate. D1's højbjerg går 12,9 → 14,3 % (fra grøn til rød) og D3's ITT 13,1 → 15,5 %. Årsagen er dokumenteret i `tierUniformFillerTilt.js`s egen docstring: den er en **proportional førstetilnærmelse afledt af en ANDEN sæsons løbsudvalg**, ikke en søgning mod S4's.
>
> **Genkalibreringen pr. division er en S5-opgave.** Den er en søgning (samme metode som `scripts/calibrateCalendarComposition.js` bruger for K-B), ikke en regnestykke-rettelse, og den kan ikke nå at blive verificeret før 28/9. Det er også den opgave der skal løfte D4's `rolling`-gulv (§5) og lukke §6's resterende ±2 pp-afvigelser — de er alle sammen filler-vægte, og de kan ikke lukkes af kataloget.
>
> **Løst for S5-modellen med en kvote, ikke en vægt ([#6367](https://github.com/NicolaiDolmer/CyclingZone/issues/6367), 14/10).** En søgt filler-tilt pr. division blev prøvet først: den kunne ramme ét bestemt sæson-træk, men en divisions andel var stadig en stikprøve omkring vægtene, så de samme regler faldt på andre træk (målt offline over mange træk). Fra sæson 5 fordeles etapeløbenes filler-terræn derfor efter kvote pr. division — se §7c "Terræn-kvoten pr. division". `--uniform-tilt` gælder ikke S5-modellen.

> ⚠ **Tallene ovenfor er MÅLT FØR generator-koblingen** (30/8, mod den kalender S3 allerede havde). **Ejer-beslutning 31/8 (#4103, "valg A"):** S3 røres ikke — den kørende kalender står som den er, med de 6 brud ovenfor uændret. I stedet er §6b's tre mål koblet ind i `ARCHETYPE_PROFILES`' filler-vægte som en OPT-IN pr.-tier-tilt (`backend/lib/tierUniformFillerTilt.js`, `materializeTierCalendars({ useUniformTierTilt: true })`), klar til S4-genereringen. Kalibreringen er en PROPORTIONAL førstetilnærmelse afledt af tabellen ovenfor (mål ÷ målt pr. tier), ikke en fuld pipeline-søgning mod S4's (endnu ikke valgte) løbsudvalg — den bør efterprøves mod S4's faktiske katalog, samme metode som `scripts/calibrateCalendarComposition.js` bruger for K-B.

---

## 7. Etaperækkefølge i etapeløb

**Løbsidentitet, L1 ([#6857](https://github.com/NicolaiDolmer/CyclingZone/issues/6857)):** `race_pool.race_identity_type`, `signature` og `authored_route` er nullable kontraktfelter. Null bevarer eksisterende ruter; L1 aktiverer ingen generatoradfærd og flytter ingen løb. Ordforråd/validering: `backend/lib/raceIdentityTypes.js`; seed/apply-format og videre spor: [teknisk design §1](superpowers/specs/2026-10-18-6857-loebsidentitet-teknisk-design.md#1-datamodel). Ejerens tabel A gælder korte etapeløb, eksklusive Grand Tours.

**Løbsidentitet, L2 ([#6928](https://github.com/NicolaiDolmer/CyclingZone/issues/6928), generatoren):** kun S5-modellen læser identitetsfelterne; v5 (S1-S4) og S5-løb uden type er bit-identiske med før. Kontrakten:
- **Type:** et etapeløb med `race_identity_type` får sin types garanterede etaper, filler-fordeling og ordning (`IDENTITY_PROFILES` i `raceStageProfileGenerator.js`, inkl. ordningen "bjergene først"). Bjergfri typer får aldrig en bjergetape; divisionens kvote vælger kun blandt typens fillere.
- **Signatur:** hver signatur (stigning, topmål, sektor, enkeltstart/prolog) låses til en etape og går igen hvert år; kun klimakset/sektoren udskiftes, resten af ruten varierer pr. sæson. Skifter signaturen etapens terræn, eller passer den ikke i etapeantallet, kastes der (fail-closed). En prolog-signatur deler kun plads med en prolog-lås.
- **Monument:** `authored_route` gælder kun endags-monumenter (`race_type = single`, `race_class = Monuments`) og giver samme rute hvert år; alt andet afvises af generatoren.
- **Version:** identitets-stien stemples `generator_version` 7. Kalender-garantien for bjergfri etapeløb hæves automatisk til antallet af valgte løb med en bjergfri type, og hvert typet bjergfrit løb tjekkes enkeltvis.
- Vægtene er rute-indhold i koden (ejer-undtagelse fra regel 17, 20/10), ikke motor-/økonomi-balance.

`stageOrderMetrics.js`, [#3326](https://github.com/NicolaiDolmer/CyclingZone/issues/3326) / [#3371](https://github.com/NicolaiDolmer/CyclingZone/issues/3371).

| Regel | Grænse |
|---|---|
| Andel etapeløb der slutter i bjerg | maks 60 % |
| Andel med bjergetape i første halvdel | min 10 % |
| Mest delte etape-sekvens | maks 8 løb |
| Distinkte sekvenser | måles pr. division |
| Åbningsetape-fordeling | måles (flad / bjerg / ITT) |

---

## 7b. Hvordan etaperne slutter (finale-bånd)

`stageFinaleMetrics.js` + `FINALE_WEIGHTS_BY_PROFILE` i `raceStageProfileGenerator.js`, [#4272](https://github.com/NicolaiDolmer/CyclingZone/issues/4272) (ejer-beslutning 26/8) / [#3426](https://github.com/NicolaiDolmer/CyclingZone/issues/3426).

Før #4272 målte kalenderen kun "slutter det for tit nedad?" — den håndhævede intet. Udfaldet var derfor drevet af generatorens vægte frem for af en regel, og `mountain` sluttede **nedad 59-70 %** i D1-D3 mod **opad 6-13 %**. Det er omvendt af virkeligheden.

"Opad" = `long_climb` + `punch` · "fladt" = `bunch_sprint` + `reduced_sprint` · "nedad" = `descent` · "udbrud" = `breakaway`.

### Bånd pr. terræntype — samme i alle fire divisioner

| Terræntype | Opad | Fladt | Nedad | Udbrud |
|---|---|---|---|---|
| `high_mountain` | 80-100 % | — | maks 15 % | — |
| `mountain` | 45-65 % | — | 20-35 % | 10-25 % |
| `hilly` | 40-60 % | 15-30 % | — | 15-30 % |
| `cobbles` | — | 35-55 % | — | 45-65 % |
| `gravel` | 15-35 % | 10-30 % | — | 45-65 % |
| `rolling` | — | 25-45 % | — | 55-75 % |
| `flat` | — | 90-100 % | — | — |
| `itt` / `itt_hilly` / `ttt` | — | — | — | 100 % `solo_tt` |

`gravel` kom til 3/9 (ejer-beslutning, #4105). Båndet er **ikke** brostens: grus afgøres oftere i udbrud og har en opad-andel brosten ikke har. Det er afledt af generatorens egne grus-vægte, ikke af en analogi.

En "—" er **ikke** "uspecificeret": klassen har vægt 0 i generatoren og gates mod 0. En bunch-sprint i højbjerget er et brud, ikke en tolereret sjældenhed. `classic` (monument-arketypen) står bevidst uden for tabellen — den rapporteres, men bånd-gates ikke.

### Vægtene sigter mod båndets MIDTE, ikke mod kanten

`FINALE_WEIGHTS_BY_PROFILE` skal ramme **midten** af hver celle ovenfor. Grunden er stikprøven: med n = 60-80 etaper af en terræntype på sæson-aggregatet er standardfejlen 5-6 pp, så en vægt der står på kanten ligger uden for båndet cirka **halvdelen** af trækkene — uden at generatoren er forkert.

Reglen stod i generatoren fra #4272, men `mountain`'s nedad-vægt fulgte den ikke: den lå på båndets øverste kant. Konsekvensen var at "mountain slutter nedad" var rød i §7b både før og efter kompositions-kalibreringerne, og den blev fejlagtigt bogført som en *pris* for dem. Vægtene blev flyttet til midten 21/9 ([#5405](https://github.com/NicolaiDolmer/CyclingZone/issues/5405)) og linjen er lukket.

**Nedre grænse for hvor langt en nedad-vægt må sænkes:** nedkørsels-finalen er også et *gulv* (`descent_finale_min`, se nedenfor). En vægt-sænkning og et gulv trækker mod hinanden, og #4272 har allerede betalt én gang for et gulv båndet ikke kunne levere. Sænk aldrig `descent`-vægten uden at re-derivere gulvene i samme ombæring.

**Ejer-valg 21/9 (#5405):** cobbles-baandene er rettet, saa midtpunkterne er komplementaere. Hilly bruger relative midtpunktvaegte; hvor midtpunkterne ikke summer til en hel fordeling, normaliserer generatoren dem samlet.

### Finalerne fordeles efter kvote pr. division, ikke trukket frit (23/9, [#5405](https://github.com/NicolaiDolmer/CyclingZone/issues/5405))

Vægtene stod allerede på båndenes midte, og alligevel var tre linjer røde på sæson-aggregatet (kuperet slutter i udbrud, brosten slutter fladt, brosten slutter i udbrud). Årsagen var ikke vægtene men **stikprøvestøj**: hver etape trak sin finale uafhængigt, så en divisions andel var en tilfældig stikprøve omkring vægten. På brosten, med få etaper pr. sæson, er båndet ikke bredere end én standardfejl — en korrekt generator lå uden for båndet i en stor del af sæsonerne, og ingen vægt kunne rette det. At flytte en vægt væk fra midten for at ramme ét bestemt træk ville bare have flyttet problemet til næste sæson.

**Reglen nu** (`balanceFinaleQuotas` i `raceStageProfileGenerator.js`):

1. Hver etape trækker stadig sin finale som før (pass 1 er bit-identisk, `pass1-golden.json` uændret).
2. Derefter rangeres en divisions etaper af samme terræn efter det træk de fik, og etapen på plads *r* af *n* får den finale som samme vægtede afbildning giver kvantilen (*r* + ½)/*n*. Antallet af hver finale bliver dermed *n* × vægtandel, højst én etape fra. En etape der frit trak en tidlig finale i listen, får stadig en tidlig finale; kun etaper tæt på en grænse skifter, og deres rute genbygges med den nye finale.
3. **Afrundingen** vælges inden for ejerens bånd: standard er den nærmeste, men en anden lovlig afrunding (stadig højst én etape fra kvoten) vælges, hvis den bringer divisionen inden for terræn-båndene og det samlede bånd nedenfor. Terræn-båndene går forud: en afrunding bytter aldrig et terræn-bånd væk for det samlede bånd. Ingen vægt og intet bånd ændres.

**Hvor den gælder:** pr. division, over den repræsentative puljes løbssæt — samme sted og af samme grund som realisme-gen-trækket (#3347): divisioner deler ikke løb, alle puljer i en division kører samme løbssæt, og en division skal kunne bygges alene (§2e). Fordelingen sker i `drawTierAttempt`, så gen-træk-søgningen, `gatePlan`'s realisme-bånd, realisme-scorecardet, materializerens dæknings-verifikation, dry-run-scorecardet og **insert'et** måler og skriver de samme finaler. Materializeren indsætter nu tierens beregnede profiler i stedet for at generere hvert løb forfra, og `backfillRaceStageProfiles.js` genskaber samme fordeling pr. (sæson, pulje) — pr. pulje, så en pulje aktiveret midt i sæsonen med sit eget løbssæt får fordelingen over netop det sæt, som materializeren gav den.

**Hvad den ikke dækker:** et løb der genereres alene uden for en sæsonkalender (admin-oprettet løb, diagnose-scripts som `checkStageProfileSeedDivergence.js`) får sit frie træk. Og en pulje der aktiveres midt i sæsonen (§2e) med et andet løbssæt end resten af divisionen, får fordelingen over sit eget sæt — samme afgrænsning som gen-trækkets variant allerede har.

Målt på S4-planen (tørkørsel uden `--uniform-tilt`): de tre linjer er lukket, og §7b har nul regelbrud. Den fulde måling, også over mange simulerede sæsoner, ligger i `balance-internals/2026-09-23-5405-finale-afvigelser/`. Tilbage står én strukturel iagttagelse: med den nuværende terræn-sammensætning ligger andelen af etaper der slutter **opad** tæt på det samlede bånds loft, og i et mindretal af de simulerede sæsoner rækker afrundingens spillerum ikke. S4-planen er ikke blandt dem; spørgsmålet til ejeren står i PR'en.

### Samlet bånd på tværs af alle etaper

opad 25-32 % · fladt 32-40 % · nedad højst 10 % · udbrud 12-20 %.

### To gate-lag — og hvorfor

Et løbs parcours er seedet på løbets **virkelige identitet** (`external_id`), så det samme løb har det samme parcours i alle fire divisioner. En divisions finale-fordeling kan derfor ikke styres direkte: divisionen er en **stikprøve** af katalogets løb, og andelen svinger binomialt omkring generatorens vægt. Med n = 10-40 etaper pr. terræntype pr. division er standardfejlen 8-16 pp, så et råt ±0 pp-bånd ville være rødt på en *korrekt* generator omtrent hver tredje gang — samme fælde som #3469 allerede har betalt for én gang.

| Lag | Mod hvad | Tolerance |
|---|---|---|
| **Sæson-aggregatet** (alle fire divisioner) | det rå bånd, kun terræner med n ≥ 12 | ingen |
| **Pr. division** | båndet + 2 standardfejl, kun ved n ≥ 12 | stikprøve-afhængig |

Scorecardet markerer med `✗` når en andel ligger uden for det **rå** bånd, også når stikprøve-tillægget bærer den igennem — en strukturel skævhed er dermed synlig, ikke skjult bag et grønt flueben.

Terræner under stikproeveminimum vises som `n<min, kun rapport` i begge lag. De er ikke kvalitetsgodkendt og producerer ikke terræn-båndbrud. Ukendte finale-typer og det samlede saeson-baand kontrolleres fortsat.

**Konsekvens af ejer-valget 22/9:** i den aktuelle kalender gates `gravel` og `itt_hilly` ikke paa finale-baand nogen steder, hverken pr. division eller paa saeson-aggregatet, fordi begge stikproever er under minimum. De er kun rapport, ikke kvalitetsgodkendt. Ukendte finale-typer og det samlede saeson-baand kontrolleres fortsat. Faelles variant-valg, generatorversion og backfill-proveniens er udskilt til en separat draft; de er ikke del af dette valg.

### Afledt konsekvens: `descent_finale_min`

`TIER_TARGETS.descent_finale_min` (`raceRouteRealismMetrics.js`) er et **gulv** under nedkørsels-finaler og blev kalibreret 8/8 mod en generator hvor `mountain` sluttede nedad 60 % af tiden. Båndene ovenfor gør D2's gamle gulv på 10 matematisk uopnåeligt (23 `mountain` × 0,35 + 7 `high_mountain` × 0,15 = 9,1 < 10). Målt konsekvens af at lade det stå: 20 af 400 sæsoner udtømte alle 12 gen-træk. Gulvene er derfor re-deriveret til D1 8 · **D2 5** · D3 4 · **D4 3**.

> **Regel:** et gulv må aldrig kræve mere end båndet tillader. `raceRouteRealismMetrics.test.js` låser den relation.

---

## 7c. S5-etapeprofiler: terræn-reglen B+ og benchmark-gaten ([#6367](https://github.com/NicolaiDolmer/CyclingZone/issues/6367))

Gælder fra **sæson 5** (S5-modellen, `profileModelForSeason` i `backend/lib/s5BenchmarkGate.js`). Sæson 1-4 er uændret og dømmes fortsat af §6, §7b og realisme-båndene. Design-go ejer 12/10: [spec](superpowers/specs/2026-10-12-s5-etapeprofiler-design.md) §2, §3 og §5. Epic [#6369](https://github.com/NicolaiDolmer/CyclingZone/issues/6369).

### Terræn-reglen B+ (spec §2, rettet på kort 5)

En etapes terræn **læses af stigningerne**, aldrig omvendt. Første regel der passer, oppefra:

| Terræn | Regel |
|---|---|
| Højbjerg | ≥ 1 HC eller ≥ 3 × kat. 1 |
| Bjerg | ≥ 1 × kat. 1 |
| Mellembjerg | ≥ 2 × kat. 2 på mindst 5 km, eller 1 × kat. 2 på mindst 8 km, eller kat. 2 på mindst 5 km som bjergtopmål |
| Kuperet | kat. 3 eller kort kat. 2. **Kat. 4 tæller aldrig mod kuperet** |
| Bølget | 2 × kat. 4 (endelig regel når højdemeter regnes af ruten, [#6366](https://github.com/NicolaiDolmer/CyclingZone/issues/6366)) |
| Flad | højst 1 × kat. 4 |

En kat. 2 der ikke opfylder mellembjerg-reglen er en *kort* kat. 2 og tæller som kuperet. Formaterne (enkeltstart, holdtidskørsel, brosten, grus, klassiker) beholder deres type; deres terræn er B+ af deres stigninger.

**Hvorfor reglen er en regel og ikke en etiket:** i S4 havde en tredjedel af etaperne en type der ikke passede med ruten (byg-planen §2), fordi v5-generatoren valgte typen først og trak stigningerne bagefter med overlappende spænd. B+ står to steder med vilje: i generatoren ([#6359](https://github.com/NicolaiDolmer/CyclingZone/issues/6359), `deriveTerrainType`) og i gaten (`deriveTerrainTypeBPlus`). Gaten låner ikke generatorens funktion, for så ville den måle generatoren mod sig selv; `s5BenchmarkGate.test.js` sammenligner de to over tilfældige stigningssæt.

**Mellembjerg er en bjergdag.** I K-B-kompositionen (§6, `PROFILE_TO_CATEGORY`) og i realisme-scorecardet (bjerg-familien, bjergtoppe, distancebånd) tæller mellembjerg som bjerg. Ejer-definitionen 8/10: *kuperet = bakker, lange stigninger = bjerg*, og B+ giver kun mellembjerg ved lange kat. 2-stigninger.

### Afslutningen (spec §3)

Afslutningen er **geometri, ikke udfald**: flad spurt · stigende spurt · bakke · mur · bjergtop · nedkørsel · enkeltstart · holdtidskørsel. Udbrud er ikke en afslutning (motoradfærd, [#6368](https://github.com/NicolaiDolmer/CyclingZone/issues/6368)), og flad spurt afløser masse- og reduceret spurt. Hvilke afslutninger hvert terræn tillader står i matrixen (`FINISH_MATRIX` i `backend/lib/stageProfileTypes.js`) med cellernes betingelser: bjergtop på mellembjerg er kat. 2, på bjerg kat. 1, på højbjerg kat. 1/HC; nedkørsel kræver at sidste top er kat. 3 eller hårdere og ligger 5-25 km før mål; flad spurt på mellembjerg kræver at sidste top ligger længere væk end det; stigende spurt, bakke og mur kræver finale-rampen fra spec §3.

### Benchmark-gaten (spec §5)

`backend/lib/s5BenchmarkGate.js`. Måler den **planlagte** kalender mod 315 rigtige Grand Tour-etaper (`backend/lib/__fixtures__/s5Benchmark.gt-2021-2025.json`). Fire dele:

| Del | Hvad | Tolerance |
|---|---|---|
| (1) etape | hver etape: type == B+, og afslutningen i matrixen inkl. cellens betingelser | ingen |
| (2) Grand Tour | ejerens kvoter pr. GT-type (Tour/Giro/Vuelta) + ugestrukturen | i hele etaper, `S5_GT_QUOTA_TOLERANCE` (vises i dry-runnet) |
| (3) sæson | afslutnings-andelene over sæsonens GT-etaper mod benchmarken | binomialt stikprøve-tillæg med et gulv, samme metode som §7b |
| (4) motor | median tidsgab (vinder → nr. 10) pr. afslutning fra motor-bench | benchmarkens kvartil-interval |

Ugestrukturen (del 2): ingen højbjerg i første tredjedel · kongeetapen (en etape af løbets hårdeste terræn) i sidste tredjedel · en tidskørsel i første og en i sidste tredjedel · sidste dag flad eller en tidskørsel. GT-typen afgøres af klassen (Tour-klassen er Tour-typen), ellers af løbets region. Har et løb et andet etapeantal end kvoten, skaleres landevejs-terrænerne, og tidskørslerne holdes faste. En holdtidskørsel må blive en enkeltstart ([#3463](https://github.com/NicolaiDolmer/CyclingZone/issues/3463)).

**Hvor den håndhæves:**

- `backend/lib/tierCalendarMaterializer.js` (`materializeTierCalendars`): på **hver** skrivesti (CLI'ens `--apply`, admin-knappen, auto-kalenderen i `seasonTransition`, relaunch, pulje-aktivering). En rød gate nægter apply før første insert. Et udsnit af sæsonen (en division eller en trup) dømmes uden del (3) og Grand Tour-kravet.

- `backend/scripts/buildSeasonCalendar.js`: fra sæson 5 er gaten et **hårdt krav uden override**, i samme klasse som placerings-gatesne. Den stopper `--apply`; dry-runnet måler videre og slutter med exit 1. For S5 **erstatter** den §7b's finale-bånd (de kender udbrud som afslutning); §7b printes stadig, men stopper ikke.
- `backend/scripts/dev/calendarGoldenDiff.mjs` (#4123) har en S5-sektion. Default måles den offline kalender med den generator der ville køre og vises som *målt, ikke dømt*; `--profile-model s5` dømmer (exit 1 ved rød). Placering og terræn er to spørgsmål: golden-diffen dømmer placeringen, benchmarken terrænet.
- Del (4) dømmes af den rigtige motor-bench ([#6362](https://github.com/NicolaiDolmer/CyclingZone/issues/6362)): `backend/scripts/dev/s5MotorBench.mjs` kører v4-motoren under `s5_profiles_v2` (den aktuelle fra #6818; kun i benchen) på S5-ruter fra generatoren. Dommen pr. afslutning (inden for / under / over benchmarkens interval) står i `backend/lib/__fixtures__/s5MotorBench.json` uden tal (hard rule 17), og `s5MotorBench.test.ts` genkører benchen og kræver samme dom. En rød dom **blokerer**. `--motor-bench <fil>` med `{ "medians": {...} }` eller `{ "verdicts": {...} }` overstyrer filen lokalt.

**Grand Tours har faste afslutninger fra S7 ([#9431](https://github.com/NicolaiDolmer/CyclingZone/issues/9431)).** Før blev hver GT-etapes afslutning trukket frit, og tre GT'er er for få etaper til, at et frit træk rammer del (3) hver gang. Fra S7 er antallet fast pr. GT-type og terræn (`GT_FINISH_QUOTAS_S7` i `stageProfileTypes.js`), og kun placeringen trækkes. Bjergtoppene følger stadig ejerens kvote og trækkes først. Ungdommens mini-GT'er beholder deres egne regler.

**Højdemeter passer altid fra S7 ([#9431](https://github.com/NicolaiDolmer/CyclingZone/issues/9431)).** En højbjergetape med mange lange stigninger og nedkørsel til mål kunne mangle plads til de sidste højdemeter, og så brød den del (1). Fra S7 lægges de som korte modbakker på nedkørslerne mellem stigningerne, aldrig efter sidste top.

**Gatens egen test:** den nuværende v5-generator er rød på (1) og (2), og S5-generatoren er grøn på (1)-(3). Begge låses af `s5BenchmarkGate.test.js`; den sidste aktiverer sig selv, når generatoren kender `profileModel: "s5"`.

**Hvad gaten ikke dækker:** afslutnings-andelene (del 3) måles kun over Grand Tour-etaper, fordi benchmarken er Grand Tours. Endagsløb og korte etapeløb bindes af del (1) (B+ og matrixen), ikke af en fordeling.

### Terræn-kvoten pr. division ([#6367](https://github.com/NicolaiDolmer/CyclingZone/issues/6367), 14/10)

**Rodårsagen.** §5, §6 og §6b er regler pr. division med tolerancer på ±2 pp (§6b, sæson-K-B) til ±5-10 pp (§6 pr. division). Generatoren trak hver filler-etape uafhængigt af `ARCHETYPE_PROFILES`' vægte, så en divisions andel var en stikprøve omkring vægten med en standardfejl på samme størrelse som tolerancen. S5 gjorde det værre: Grand Tours bygges af ejerens faste kvoter (spec §5) og ligger alle i D1, så en tredjedel af D1's etaper er låst og bjergtunge, og intet i den frie filler kompenserede. S5-tørkørslen 14/10 viste D1's bjerg over §6's tolerance, D1's rolling under §5-gulvet, D1's højbjerg og flere divisioners enkeltstart uden for §6b, og sæson-K-B'en uden for ±2 pp.

**Reglen fra sæson 5** (`backend/lib/s5TierTerrainQuota.js`, samme mønster som §7b's finale-kvoter):

1. Hvert løb trækkes som før (samme seed, samme filler-træk).
2. Divisionens terræn tælles over HELE dens repræsentative løbssæt. Endagsløb, Grand Tours og etapeløbenes garantier er faste.
3. Etapeløbenes filler-pladser justeres én ad gangen, grådigt og deterministisk, så længe det bringer divisionen tættere på målene: gated bånd først (§6b ±2 pp og §6's pr.-division-tolerance, med margin), §5's gulve og rolling-bånd med én etapes margin, derefter de stramme ±2 pp-mål. Kun typer arketypens filler kan trække er lovlige, TT-loftet holder, et bjergfrit etapeløb får ingen bjergetape, og løbets ordnings-arketype skal stadig kunne lade sig gøre.
4. Løbene bygges med de fordelte typer; rækkefølge, rute (B+) og afslutning følger S5-modellen uændret.

Det bruges på alle skrivestier (realisme-gen-trækket, dæknings-verifikationen, scorecardet og insert'et i `tierCalendarMaterializer.js`), af `calendarGoldenDiff.mjs --profile-model s5` og af `scripts/dev/s5ProfileDryRun.mjs`. Sæson 1-4 (v5) er uændrede.

**Målt offline** (fixturen er prod-kataloget 14/10, `backend/scripts/dev/seasonCalendarGatesOffline.mjs`): sæson 5's rigtige træk har ingen rød gate ud over motor-delen (4), og over mange alternative parcours-træk af samme løbsudvalg er langt de fleste grønne, hvor ingen var det før. De tilbageværende fund på andre træk ligger uden for filleren (Grand Tours' afslutninger, endagsløbs-enkeltstarter). Tal i `balance-internals/6367/`.

**Bølgede etapers afslutninger er ikke §7b's bånd for S5.** §7b's rolling-bånd (fladt 25-45 %, udbrud 55-75 %) bygger på udbrud som afslutning. S5 har ingen udbruds-afslutning (spec §3; udbrud er motoradfærd, #6368), og matrixen tillader flad spurt, stigende spurt og bakke på bølget terræn. S5_FINISH_WEIGHTS for bølget følger benchmarken, og del (3) dømmer afslutningerne. Om bølgede etaper skal have en bakke-andel benchmarken ikke viser, er et ejer-spørgsmål (#6367), ikke en generator-fejl.

## 7d. Regenerering af S5's etapeprofiler på stedet (løbsidentitet, [#6857](https://github.com/NicolaiDolmer/CyclingZone/issues/6857) / [#6929](https://github.com/NicolaiDolmer/CyclingZone/issues/6929))

S5-kalenderen var skrevet (15/10), før løbsidentiteten (type, signatur, håndskrevne monumenter) blev besluttet. Ejeren besluttede 18/10, at identiteten gælder fra S5. Ruterne skiftes derfor ud **på stedet**: ingen nye løb, ingen nye datoer, ingen nye etape-tider. Design: [spec](superpowers/specs/2026-10-18-6857-loebsidentitet-teknisk-design.md) §3.

**Hvorfor det kan lade sig gøre.** `race_stage_profiles` er nøglet på `(race_id, stage_number)`, og alt spillerdata (tilmeldinger, løbsdage, formtoppe, etape-tider) peger på `races.id`. Samme antal rækker pr. løb giver ingen brud; kun profil-indholdet skifter. Placeringen af løbene (som kalender-golden-diffen dømmer) er uændret.

**Værktøjet:** `backend/scripts/regenS5StageProfiles.mjs`. Dry-run er standard og læser gennem en klient der kaster ved enhver skrivning.

1. Læser S5's seniorløb, `league_divisions.tier`, `race_pool` med identitetsfelterne og de nuværende profiler.
2. Bygger seed-løbene som `tierCalendarMaterializer.seedRaceFor` (katalog-id, `external_id`, arketype, klasse, sæson, variant) plus `race_identity_type`, `signature` og `authored_route`. Én repræsentativ pulje pr. division (laveste pulje-id), løbene i fast rækkefølge (første løbsdag, så katalog-id).
3. Genererer pr. division med S5-kvote-generatoren (§7c), realisme-gen-trækket (#3347) og finale-kvoterne, præcis som materializerens skrivesti. Samme parcours skrives til alle divisionens puljer.
4. Dømmer: benchmark-gaten (1-4), §5's gulve, bjergfrie etapeløb og rolling-båndet, §6b (brosten inkl. grus, enkeltstart, højbjerg) og invarianterne nedenfor.

**Invarianter (fail-closed, alle skal holde før `--apply`):** samme `races.id`-sæt, samme `stages` pr. løb (etaper 1..n uden huller), `stages_completed = 0`, ingen `race_stage_claims`, `engine_rules_revision IS NULL`, ingen `is_manual`-profiler og sæsonen `upcoming`. Fra **25/10** (dansk dato, sæsonskiftet) kræves også `--allow-active`, og det flag kræver ejer-go; `active` accepteres kun med flaget. En rød benchmark-gate eller et brudt gulv stopper også.

**Apply (ejer-go pr. prod-skridt, #6857):** `--apply --season 5 --confirm-season-upcoming --backup-table=backup_6857_race_stage_profiles_YYYYMMDD --plan-hash=<hash>`.

- Dry-runnet skriver `backup.sql` og `restore.sql` (privat). Backup-tabellen oprettes først (RLS, kun `service_role`), og apply nægter at skrive, hvis den ikke dækker hver række der slettes. Backuppen er nøglet på etape-pladsen `(race_id, stage_number)`, ikke på række-id: apply giver nye id'er, så en genkørsel af `backup.sql` efter (en del af) apply beholder originalen og kan aldrig lægge to generationer i samme plads.
- Plan-hashen er dry-runnets fingeraftryk af alle rækker. Apply genlæser alt og kræver samme hash, så det der skrives er præcis det ejeren så.
- Skriver pr. løb (DELETE + INSERT), hele løb, højst 200 rækker pr. batch. Et løb hvis rækker allerede er planen springes over, så en afbrudt kørsel samles op ved at køre igen (idempotent). Samme input giver samme hash (deterministisk).
- Post-verify: `count(profiler) = sum(stages)`, hver række er planen, kryds-pulje-divergens 0 (også via `checkStageProfileSeedDivergence.js --season 5`), og calendar-cachen ventes ud. Cachen er pr. backend-proces med en TTL (`CACHE_TTL.calendar` i `routes/api.js`), så et script kan ikke rydde den; scriptet venter TTL'en ud efter sidste skrivning, og en test låser at de to tal er ens.
- Rollback: `restore.sql` fra backup-tabellen (ejer-gated).

**Før identiteten er anvendt i prod** kan dry-runnet køres med `--identity-file=database/seed/race_identity.json`: filen valideres som i `applyRaceIdentity.js` og lægges oven på `race_pool` i hukommelsen, så tørkørslen viser typerne, signaturerne og monument-ruterne, før de er skrevet. `--apply` afviser flaget: apply regenererer altid fra prod's `race_pool`, så identiteten skal være anvendt dér først.

**Tørkørslens rapport** pr. division: etapeløb pr. type mod ejerens tabel A (og D1's GT-optakter), brosten/enkeltstart/højbjerg før og efter, bjergfrie etapeløb før og efter, §5's gulve, benchmark-gaten (1-4) før og efter, monument-ruterne (km, højdemeter, sektorer, sidste top, og om ruten følger den håndskrevne på hvert forfattet felt) og signatur-pins (er hver feature låst med sine egenskaber, fx stigningens kategori og længde, sektorens belægning eller enkeltstartens bånd, i den etape `stage_hint` peger på; `queen` er løbets hårdeste etape).

**Hvad der committes, og hvad der er privat (hard rule 17).** Den offentlige rapport (`docs/snapshots/6857/dry-run-<dato>.md/.json`) har kun domme (✅/❌) og tabel A. Den fulde rapport med tal og løbsnavne, `backup.sql`/`restore.sql`, apply-øjebliksbilledet af de gamle rækker og de foreslåede ruter ligger i `balance-internals/6857/<dato>/`; scriptet afviser en privat sti uden for en `balance-internals`-mappe. Før apply skrives et offentligt manifest (`docs/snapshots/6857/pre-apply-<tid>.json`: antal løb og rækker, sha256 af de gamle rækker, backup-tabel, plan-hash). De gamle rækker selv står i backup-tabellen og den private kopi, fordi de rummer `demand_vector`-vægtene.

**Motoren testes på de foreslåede ruter før apply** (ejer 19/10): `--routes-out=<mappe>` skriver én fil pr. løb i testportens format `cz-race-routes/v1` (`docs/MOTOR_TESTPORT.md`, "Foreslåede ruter", #6909) med præcis de rækker `--apply` ville skrive, og en `manifest.json`. Testporten læser mappen med `--routes-from`.

## 7e. Etapeløb på 6+ etaper har mindst én flad etape (A2, ejer 24/10, [#2757](https://github.com/NicolaiDolmer/CyclingZone/issues/2757); ændret 26/11)

**Ændret 26/11 (ejer, [#8830](https://github.com/NicolaiDolmer/CyclingZone/issues/8830)):** et etapeløb på **5 etaper eller færre** behøver ingen flad etape; 6+ har stadig mindst én (`A2_MIN_STAGES_FOR_FLAT = 6`, håndhævet i `ensureFlatStageS5`). `chooseA2FlatStage` og S5-scriptet `s5FlatStageA2_2757.js` er uændrede, så S5's skrevne ruter dømmes som før.

Et etapeløb uden flad etape giver sprinteren ingen dag at vinde pointtrøjen på. Reglen gælder S5-modellen (`profileModel: "s5"`) for alle etapeløb, også ungdomskalendere og fremtidige sæsoner. v5 er uændret.

- **Hvornår:** kun når løbet efter generatorens egne trin (identitet, Grand Tour-kvote eller arketype + divisionens filler-kvote) ingen flad etape har. Grand Tours og typer der garanterer en flad etape, rammes derfor sjældent eller aldrig.
- **Hvilken etape:** en bakket eller kuperet etape (`rolling`/`hilly`), aldrig signatur-etapen (stigningen/sektoren med signaturens navn, eller tidskørslen for en enkeltstarts-signatur) og aldrig en topankomst (`long_climb` eller en stigning med top på stregen). Har løbet ingen sådan etape, forbliver det uden flad etape (rapporteres af tørkørslen).
- **Placeringen varierer:** valget er deterministisk pr. løb (seed-nøgle + egen rng-strøm, så alle andre etaper er bit-identiske) og vægtet efter hvor flade etaper ligger i rigtige en-uges-løb ([research](research/2026-08-04-stage-race-structure/)): etape 1, første tredjedel, midten, sidste tredjedel og sidste etape.
- **Etapen er en rigtig flad etape:** ny rute fra S5-rutegeneratoren på etapens egen rute-strøm (distance, højdemeter, stigninger, spurter, segmenter, vejr, højdeprofil), afslutning inden for matrixen for flad. Løbets `generator_version` bevares.
- **Divisionens terræn-kvote** (§7c) fordeler filler-pladserne på før-A2-modellen og tæller derfor også før A2; A2 lægges på bagefter. Dæknings-gaterne (§5, rolling-båndet, §6b) dømmer det faktiske output med A2.
- **Kode:** `raceStageProfileGenerator.chooseA2FlatStage` / `buildA2FlatStage` / `ensureFlatStageS5` (`a2FlatStage: false` giver før-A2-output til tests).

**S5's skrevne ruter** rettes på stedet med `backend/scripts/s5FlatStageA2_2757.js` (samme funktioner, på løbets egen sæson-variant). Dry-run er standard: før/efter-rapport, ét billede af alle berørte løb, gaterne (§5, rolling-båndet og §6b før/efter, kun nye brud blokerer; placerings-gaterne; benchmark-gatens etape-tjek; `calendarInvariantsCiGate4123`) og `backup.sql`/`restore.sql`, alt i `balance-internals/2757-a2/`. Apply kræver ejerens godkendelse af billedet: `--apply --owner-go --backup-table=backup_2757_race_stage_profiles_YYYYMMDD --plan-hash=<hash> --plan-file=<dry-runnets a2-dry-run.json>`. Apply bruger den godkendte plan (bygger den aldrig om), opdaterer kun den valgte etape pr. løb på samme række, nægter at skrive hvis en etape er ændret siden dry-runnet, og er genoptagelig.

## 7g. S6: afslutningsmål pr. niveau, faste ruter og ungdommens mini-udgaver (ejer 26/11, [#8830](https://github.com/NicolaiDolmer/CyclingZone/issues/8830))

**Kun fra S6 (sæson-vagt, 27/11).** Alt i dette afsnit og §7e's undtagelse for korte etapeløb gælder kun, når sæsonen er 6 eller senere: afslutningsvægtene (senior, brosten, GT og ungdom), de faste ikoniske ruter, nedkørselsvinduet, mini-GT-reglerne, de 5-etapers løb uden flad etape og terræn-kvotens S6-mål. Grænsen er den samme som placeringsreglernes (`CALENDAR_PLACEMENT_RULES_FIRST_SEASON`, `s6RouteRulesApply` / `isS6Race` i `calendarTierCaps.js`). Materializeren sætter `season_number` og `squad` på hvert seed-løb (`seedRaceFor`). Generatoren, rutegeneratoren, terræn-kvoten og benchmark-gaten læser dem derfra. Ukendt sæson betyder de gamle regler. Derfor er S3-S5 bit-identiske: en pulje, der aktiveres midt i S5, får samme parcours som sine søsterpuljer (#2276). Beviset er, at S5-fingeraftrykket i `raceStageProfileGenerator.test.js`, `pass1-golden.json` og `s5MotorBench.json` er lig main. Før S6 ignoreres et ikonisk løbs faste rute. Enhver anden håndskreven rute på et ikke-monument afvises stadig (fail-closed).

**Målene (ejer 26/11, pr. division og pr. niveau).** Senior og U23: 33-40 % af etaperne ender opad, 25-32 % i flad spurt. Junior: 28-35 % opad, 30-37 % flad spurt. Før var målet 25-32 % opad og 32-40 % fladt (§7b). **Opad** = bakke, mur og bjergtop (`punch`, `wall_finish`, `long_climb`; samme klasse som `FINALE_CLASS_BY_TYPE`). **Flad spurt** = `flat_sprint`. Spurt op ad bakke (`uphill_sprint`), nedkørsel og tidskørsel tæller i ingen af de to.

**Vægtene (`backend/lib/stageProfileTypes.js`).**
- Senior uden for GT: `ROAD_FINISH_WEIGHTS` / `COBBLES_FINISH_WEIGHTS` (#8259, justeret 26/11).
- Senior-GT: benchmarkens vægte, undtagen kuperet og mellembjerg, der fra S6 bruger `GT_FINISH_WEIGHTS_S6` (færre flade spurter). Ellers lå D1 over 32 % flad spurt. Benchmark-gatens del (3) måler stadig GT-afslutningerne mod rigtige Grand Tours.
- Ungdom (U23/junior): `YOUTH_FINISH_WEIGHTS` på alle landevejsetaper, også mini-GT'erne. En ungdoms-mini-GT ender på toppen af alle sine bjerg- og højbjergetaper (`assignGrandTourFinishes`), ellers kunne U23 i S6 ikke nå 33 % opad med mini-GT'ernes to tidskørsler. Junior er fladere end U23.
- **U23's korte Grand Tours fra S7 (ejer 24/12, *"Noget til alle typer"*, [#9164](https://github.com/NicolaiDolmer/CyclingZone/issues/9164)):** én tidskørsel på sidste etape, to flade etaper, der ender i massespurt, mindst én bakkeetape, og resten bjerge efter løbets egen GT-type. Reglen gælder alle U23-GT'er under `GRAND_TOUR_MIN_STAGES` etaper i alle sæsoner fra 7 (`U23_SHORT_GRAND_TOUR_FROM_S7` i `stageProfileTypes.js`). Generatoren og benchmark-gaten læser samme regel, og gaten stopper en rute uden de to massespurter, bakkeetapen eller med en ekstra tidskørsel. **Bemærk:** Reglen løfter U23's flade spurt over sæsonen til ca. 37 %, altså over målet på 25-32 % ovenfor. Valget 24/12 er det nyeste. Før arvede U23 seniorens to tidskørsler på kun syv etaper. Junior, senior og S6 er uændrede.

**Nedkørsel (ejer 26/11 punkt 6):** sidste top højst 12 km før mål (før 25), undtagen bjerg og højbjerg (`DESCENT_LAST_TOP_WINDOW_KM`).

**Etapens type afgør undtagelsen (fra S7, [#9431](https://github.com/NicolaiDolmer/CyclingZone/issues/9431)).** Før blev den kun læst af stigningerne. En klassiker med én stigning i kategori 1 blev derfor regnet som bjerg og måtte have sidste top op til 25 km før mål, selv om den tæller som kuperet. Ruten og benchmark-gaten brugte samme opslag, så gaten var enig i fejlen. Fra S7 skal etapen selv være en bjerg- eller højbjergetape (`descentTopWindowFor(terrain, profileType)`); klassiker, brosten og grus har altid højst 12 km. Gaten dømmer hver etape i alle divisioner uden override. S3-S6 er uændrede.

**Faste ruter (ejer 26/11 punkt 7).** 26 ikoniske endagsløb i D1-D4 har en fast, håndlavet rute (`ICONIC_ROUTE_PROPOSALS_8259`), som monumenterne. De skrives på `race_pool.authored_route` af den idempotente migration `database/2026-11-26-8259-iconic-fixed-routes.sql`, der genereres af `backend/scripts/dev/buildIconicRoutesMigration8259.mjs` (testen holder filen lig med JS-kilden). Ungdomsudgaverne får samme rute, skaleret ved generering: U23 75 %, junior 60 % (`youthMiniEditions7471.js`).

**Ungdommens mini-udgaver ([#7471](https://github.com/NicolaiDolmer/CyclingZone/issues/7471)).** U23 og junior kører mini-udgaver af D1's løb med navnet *"Seniornavn U23/Junior"*: mini-GT'er på 7 (U23) og 4 (junior) etaper, etapeløb afkortet (aldrig under 3), monumenter som endagsløb. Mål: U23 ~40, junior ~28 løbsdage. Intet overlap i S6. Det gamle ungdomskatalog pensioneres blødt (`retired_at`, intet slettes) af `database/2026-11-26-8830-retire-old-youth-catalog.sql`, kun når niveauets mini-udgaver findes.

**Ungdommens faste program (fra S7, [#9164](https://github.com/NicolaiDolmer/CyclingZone/issues/9164), ejer 16/12).** Programmet er navngivet løb for løb i `YOUTH_RACE_PROGRAM_FROM_S7` (`calendarTierCaps.js`) og afløser S6's fyld op til 40/28 løbsdage. S3-S6 er uændrede.

| Trup | Løb | Etaper | Datoer | Indhold |
|---|---|---|---|---|
| Junior | 8 | 17 | 17 | tre Grand Tours à 4 etaper på 4 datoer + fem monumenter |
| U23 | 9 | 27 | 18 | tre Grand Tours à 7 etaper på 4 datoer (2/2/2/1) + fem monumenter + Gran Premio de Valencia |

- **Aldrig to forskellige ungdomsløb på samme danske dato i samme trup**, målt fra løbets første til sidste etape (`measureYouthCalendar`). To etaper af samme løb samme dag er tilladt.
- **Etapeløb kører på datoer i træk inden for seniorløbets egne datoer.** Vinduet ligger midt i seniorens Grand Tour og flyttes så lidt som muligt for at undgå overlap og helst give en løbsfri dato efter (#6667). Den løbsfri dato er et ønske, som vises i tørkørslen; overlap og huller er stop.
- **Et manglende løb, et overlap, et hul eller et løb uden for programmet er et kalender-brud uden override** (`detectYouthProgramViolations`). Dommen falder på de færdige rækker i hver gruppe, før første række skrives. Et løb erstattes aldrig af et andet.
- **Mindst to mål pr. ryttertype, talt på etaperne (ejer 22/12, fast regel uden undtagelser).** Et løb er et mål for en type, hvis det har mindst én etape for typen: flad spurt (sprinter), `punch`, mur eller spurt op ad bakke på en kuperet etape (bakke), brosten eller grus (brosten), enkeltstart, bjerg (klatrer); et etapeløb er også et mål for allround. Et løb tæller højst én gang pr. type (`riderTypeGoalOfStage`, `youthRiderTypeGoals`). Holder det første rute-træk ikke reglen, trækkes ruterne om i fast rækkefølge, højst `S7_MAX_DRAW_ATTEMPTS` gange. Holder intet træk, er det et kalender-brud uden override. S6 og tidligere tæller stadig løbets type.

**Tolerance ±2 point (ejer 26/11).** Divisionen er en stikprøve af katalogets løb (samme løb = samme rute i alle divisioner), så en division kan ligge et point fra båndet, uden at vægtene er forkerte. Målene og toleransen er data (`S6_FINISH_TARGETS`, `S6_FINISH_TOLERANCE_PP` i `stageFinaleMetrics.js`), og `s6FinishTargets8830.test.js` måler den offline S6-kalender over frø 1-5 og fejler uden for ±2.

**Gen-trækket kræver alle mål på én gang (fra S7, [#9431](https://github.com/NicolaiDolmer/CyclingZone/issues/9431)).** Før kendte gen-trækket kun realisme-båndene og etaperækkefølgen. Terræn- og afslutningsmål blev først målt bagefter, så et skævt træk blev skrevet, selv om det næste var fint. Fra S7 skal samme træk også holde §5, §6, §6b, afslutningsmålene ovenfor og benchmarkens del 1-3 (`seasonTargetFailures` i `raceRouteRealismDraw.js`). Der prøves højst `S7_MAX_DRAW_ATTEMPTS` gange. Består intet træk, er det et kalender-brud uden override.

**Målt 27/11 (offline, S6 30/11-26/12, frø 1-5, gennem `materializeTierCalendars`):** alle niveauer inden for målene. Ungdommen er målt gennem materializeren med `squad` på seedet.

**D1's World Tour-løb og D3's ProSeries (fra S6).** GT'ernes kuperede og mellembjergs-etaper ender sjældnere i flad spurt (`GT_FINISH_WEIGHTS_S6`). D1's World Tour-løb (`OtherWorldTourA`, findes kun i D1) får flere spurter op ad bakke på flad og flere bakke-afslutninger på bølget, og D3's ProSeries får flere spurter op ad bakke på flad (`CLASS_FINISH_WEIGHTS` i `stageProfileTypes.js`). Klassen er fast pr. løb, så samme løb har stadig samme parcours i alle divisioner (#2276). Verificeret mod prods katalog 27/11 (#8868).

**Junior-mini-GT'en har én enkeltstart (ejer 27/11).** Fra S6 har en junior-mini-GT kun én enkeltstart, og den er sidste etape. Den anden plads bliver en landevejsetape (`grandTourQuotaTypes` med `maxTimeTrials`, `orderGrandTourS5` med `lastTtOnly`). Benchmark-gaten forventer det samme. Fra S6 har alle juniorens flade og bølgede etaper (endagsløb og etapeløb) tydeligt flere spurter op ad bakke og bakke-afslutninger (`YOUTH_FINISH_WEIGHTS.junior`), så junior-afslutningsmålet holder; flad spurt er stadig den hyppigste afslutning på flad. U23 og senior er uændrede.

**Ungdommens mini-GT'er har egen bjergtop-kvote (U23 løsning A, ejer 27/11).** U23's mini-GT'er på 7 etaper (Giro- og Vuelta-typen) ender på toppen af alle bjergetaper. Benchmark-gaten dømmer derfor en ungdoms-mini-GT (U23 eller junior, fra S6, kortere end en rigtig GT) mod summen af de skalerede bjergtop-terræner (mellembjerg, bjerg og højbjerg i `expectedGrandTourCounts`) i stedet for seniorens GT-kvote. Kvoten er eksakt (tolerance 0), fordi generatoren lader alle bjergtop-terræner ende på toppen. Senior-GT'er og S3-S5 dømmes uændret (`isYouthMiniGrandTour` i `s5BenchmarkGate.js`). Truppen kommer fra planens trup (`s5GateRacesFromPlan`). Målt offline i frø 1-5: U23 og junior er grønne. `s6YouthApplyPath8830.test.js` dømmer, at apply skriver for begge trupper med ungdommens bjergtoppe, og `s5BenchmarkGateYouthMini8830.test.js` dømmer kvoten. Med D1-pakningen fra #8837. Benchmark-gaten (§7c) er grøn med GT_FINISH_WEIGHTS_S6: GT-muren og -bakken holdes inden for benchmarkens tolerance.

### 7f. Variation i etaperækkefølgen (ejer 24/10, [#2757](https://github.com/NicolaiDolmer/CyclingZone/issues/2757))

Crescendo-sorteringen gav mange S5-etapeløb samme faste stigende skabelon. Reglen gælder S5-modellen for alle etapeløb uden for Grand Tours, før A2 (§7e).

- **Hvornår:** når løbets rækkefølge er den faste stigende skabelon (`stageOrderVariationGate.isAscendingOrder`: vejetaperne før finalen bliver aldrig lettere i researchens grove klasser flad/kuperet/bjerg).
- **Hvad:** de samme etaper i en ny rækkefølge (samme indhold, kun nyt etapenummer). Finalen, tidskørslerne, signatur-etaperne og kongeetapen (den seneste af løbets hårdeste etaper) står fast. Den nye rækkefølge er ikke skabelonen, har højst to ens etapetyper i træk (eller løbets eget længste løb, hvis det er længere; to flade dage i træk er almindeligt i rigtige etapeløb) og åbner ikke med en bjergetape, medmindre løbet gjorde det. Valget er deterministisk pr. løb (egen rng-strøm; puljerne kører samme rute, #2276) og vægtet efter etapetypernes placering i rigtige en-uges-løb ([research](research/2026-08-04-stage-race-structure/)). Typerne, kvoterne og kalenderen er uændrede.
- **Gaten** (`stageOrderVariationGate.js`) måler på sæsonens ruter: andelen med fast stigende rækkefølge, andelen med samme rækkefølge pr. etapeantal, antal forskellige rækkefølger og etapetypernes fordeling pr. placering mod rigtige etapeløb. Båndene er private (`balance-internals/2757-a2/`).
- **Kode:** `raceStageProfileGenerator.chooseStageOrderVariation` / `applyStageOrder` / `varyStageOrderS5` (`orderVariation: false` giver crescendo-rækkefølgen). `s5FlatStageA2_2757.js` bruger samme funktion på S5's skrevne ruter og skriver det nye indhold pr. plads (samme række, samme etapenummer-plads), så datoerne pr. etape står; managerplaner (etaperoller, holdordrer) på en ændret etape blokerer.

---

## 8. Rytterbinding og trupkrav

**Brugte løbsdage efter holdskifte (#5860, ejer-go 30/9).** Afslutning frigiver fremtidige forpligtelser, men ikke en faktisk brugt løbsdag. Deltagelsen følger rytterens id og sæson på tværs af holdskift; en senere løbsdag er fri. `race_day_participation` og adgang før etaperesultater er kontrakten i [RACE_ENGINE_RULES](RACE_ENGINE_RULES.md). Kalenderdato eller klokkeslæt erstatter aldrig `game_day`. Historiske resultater bevares; særskilt genopretning af belastningsbevis er ejer-gated. Ingen kalender flyttes af denne rettelse.

| Regel | Værdi | Kilde |
|---|---|---|
| En rytter kan køre | 1 løb pr. **løbsdag** | [#3420](https://github.com/NicolaiDolmer/CyclingZone/issues/3420) |
| Håndhæves af | `no_rider_double_booking` (EXCLUDE, DEFERRABLE) | [#3934](https://github.com/NicolaiDolmer/CyclingZone/issues/3934) / [#4163](https://github.com/NicolaiDolmer/CyclingZone/issues/4163) |
| Startfelt pr. klasse | ProSeries/Class1/Class2 6 · WorldTour + Monumenter 7 · GT 8 | `raceAutopick.js` |
| Default-fallback | `{min:6, max:8}`, uopnåelig for ægte sæsonløb, `race_class`-CHECK'en tillader kun de 9 navngivne klasser | `raceAutopick.js` / `2026-05-09-race-pool.sql` |
| **Startgulv (deltagelse)** | **6 udtagne ryttere** — fladt, uafhængigt af feltstørrelsen | `raceAutopick.js` (`MIN_RACE_ENTRIES`) |
| Trup-loft | 30 (32 i åbent vindue) | `marketUtils.js` |

> ⚠ **Gulvet og loftet er to forskellige tal, og de sidder to forskellige steder.**
>
> **Loftet (feltstørrelsen, 6/7/8)** sidder på **Gem**. `validateSelection` afviser `riderIds.length > sizeRule.max` og manglende kaptajn — intet andet. Antal blokerer ALDRIG et gem nedad: du kan gemme 1 rytter til en Grand Tour. Ejer-beslutning 28/6 (`docs/superpowers/specs/2026-06-28-racehub-save-ux-redesign-design.md`, låst beslutning 3: "Gem accepterer delvis trup"), shippet i [#1961](https://github.com/NicolaiDolmer/CyclingZone/pull/1961). Klienten fortsatte med at håndhæve det gamle gulv fra [#1906](https://github.com/NicolaiDolmer/CyclingZone/issues/1906) ("hård fuld opstilling") en måned efter backenden havde droppet det; spillerne meldte det i [#4175](https://github.com/NicolaiDolmer/CyclingZone/issues/4175), og [#4295](https://github.com/NicolaiDolmer/CyclingZone/issues/4295) fjernede det, så klienten nu spejler backendens regel præcist.
>
**Comeback (#8970).** Et hjemvendt hold får om nødvendigt starterryttere op til otte seniorryttere, hvis klubben har plads. De eksisterende krav til udtagelse og deltagelse gælder derefter for holdet, og Dashboard linker til udtagelsen for holdets næste løb.

> **Gulvet (6) sidder på DELTAGELSEN**, ikke på Gem. Ejer-beslutning 27/8 ([#4295](https://github.com/NicolaiDolmer/CyclingZone/issues/4295)): *et hold skal have mindst 6 udtagne ryttere for at stille op i et løb.* Fladt, ingen undtagelse. For ProSeries/Class1/Class2 falder gulv og feltstørrelse sammen (6); for WorldTour + Monumenter (7) og Grand Tours (8) ligger gulvet lavere, så 6 til en Grand Tour er lovligt og starter. Ejeren fik forelagt at 21 menneskehold (14 i D3, 7 i D4) har færre end 6 raske ryttere i alt og dermed ikke kan starte et eneste løb, og valgte det flade gulv alligevel.
>
> Håndhævelsen ligger i `raceRunner.loadEntrantsForRace`: et hold under gulvet ryger HELT ud af feltet — samme tilstand som et afmeldt eller ryddet hold, altså "ingen ryttere på startlisten", ikke et hold der kører med fire. Den måles KUN ved løbets start, så et igangværende etapeløb ikke mister et hold midtvejs fordi en rytter bliver skadet.
>
> **Sen redning:** ligger et hold under gulvet ved race-tid, fylder `raceRunner.fillMissingTeamEntries` op til 6 fra holdets frie ryttere (managerens egne picks og roller står; de tilføjede er hjælpere). Uden det ville det være bedre at gemme nul end at gemme tre. Redningen springer afmeldte og ryddede hold over ([#4200](https://github.com/NicolaiDolmer/CyclingZone/issues/4200)/[#4285](https://github.com/NicolaiDolmer/CyclingZone/pull/4285)) og skriver intet hvis gulvet alligevel ikke kan nås. Et løb der allerede er i gang top-fyldes aldrig (`stages_completed > 0` fryses, [#1825](https://github.com/NicolaiDolmer/CyclingZone/issues/1825)).

> **Taktik og trup låses samtidig ([#6959](https://github.com/NicolaiDolmer/CyclingZone/issues/6959), ejer 22/10):** ét delt prædikat, `backend/lib/raceStartLock.js`. Etape N's taktik er låst, når etapen er kørt eller dens planlagte start (`race_stage_schedule.scheduled_at`) er passeret. Løbets trup er låst, når løbet er afsluttet, en etape er kørt, eller **etape 1's planlagte start er passeret**: præcis taktik-reglen for etape 1, så de to låser samtidig, også under en motor-pause. Mangler etape 1's række (schedule-hul), er truppen åben, indtil `stages_completed` siger andet. Flyttes etape 1 frem i tiden (planlagt pause med ny start), åbner begge igen. Alle trup-ændringer bruger reglen: PUT/bulk-udtagelse, auto, afmeld og gen-deltag, regenerér (genkontrol lige før skrivning), ryd, auto-frigivelse af en bundet rytter (en rytter i et låst løb frigives aldrig), ungdomstruppens skift til "Kun træning" (rydder kun ulåste løb; "virker fra dag N" springer låste over), board og kalender. Uret injiceres af ruten (hard rule 16); frontend spejler reglen i `frontend/src/lib/racePageTabs.js`. Afløser `stages_completed > 0` som eneste frys-kriterium for manager-ændringer; motorens egne stier (sen redning, startfelt) bruger stadig #1825.

> ✅ **`binding_span` er et INTERVAL `[min(game_day), max(game_day)]`, og det er TILSIGTET.** Ejer-direktiv 25/8 ([#4217](https://github.com/NicolaiDolmer/CyclingZone/issues/4217)): *"På en IRL dag, må en rytter gerne køre mere end et løb. På en løbsdag må en rytter ikke køre mere end et løb"* og *"de skal altså ikke kunne deltage i noget andet undervejs"*. Er du udtaget til et etapeløb, er du bundet indtil det er slut, også på pausedage. [#4173](https://github.com/NicolaiDolmer/CyclingZone/issues/4173) gjorde 24/8 bindingen til mængden af faktiske etape-dage; det åbnede en større fejl, hvor en rytter kunne forlade et etapeløb midt i og køre et andet løb i springet. Se `backend/lib/raceBinding.js:50-52`.
>
> ⚠ **Overlap-cap × startfelt er aldrig koblet til trupstørrelserne.** Kalenderen kræver i dag op til 29 ryttere på én dag i D1; kun 21 % af alle hold kan levere det. Se [#4174](https://github.com/NicolaiDolmer/CyclingZone/issues/4174).

### 8b. Kalender-læsemodellens holdstatus ([#6514](https://github.com/NicolaiDolmer/CyclingZone/issues/6514))

`backend/lib/raceCalendar.js` (`buildCalendarPayload`) giver hvert løb tre holdspecifikke felter, som kalender-kortet og status-prikken bruger bag flaget `race_library_v2` (registry: `race-library-v2`, flaget er off indtil ejeren flytter det):

| Felt | Betydning | Kilde |
|---|---|---|
| `entered` | Holdet har en udtagelse til løbet | `race_entries` |
| `withdrawn` | Holdet har meldt sig fra løbet; udtagelsen bevares, men holdet starter ikke ([#4306](https://github.com/NicolaiDolmer/CyclingZone/issues/4306)) | `race_withdrawals` |
| `lineupFrozen` | Udtagelsen er låst: løbet er afviklet eller i gang (`status = completed` eller `stages_completed > 0`) | samme regel som `isRaceLineupFrozen` i `raceActiveGuard.js`, inlinet fordi modulet er rent |

Felterne er ren visning: de ændrer hverken kalenderen, binding eller udtagelsesreglerne i §8. `lineupFrozen` må aldrig afvige fra `isRaceLineupFrozen`; ændres den ene, ændres den anden i samme PR.

**Holdets egen pulje (`ownPoolId`, og dermed `isMine`) gælder den VISTE sæson ([#6875](https://github.com/NicolaiDolmer/CyclingZone/issues/6875), 18/10).** Kilden er `resolveTeamDivisionForSeason`, den samme som planlæggeren og boardet bruger:

| Sæsonens status | Egen pulje | Hvorfor |
|---|---|---|
| `upcoming` | ingen (`divisionPending = true`) | op-/nedrykningen er ikke afgjort (#5405) |
| `active` | holdets nuværende `league_division_id` | den nuværende pulje ER sæsonens |
| `completed` | `season_standings.league_division_id` for holdet i den sæson | holdets nuværende division er en anden for de fleste (målt 18/10: 154/161 i S1, 201/219 i S2, 214/266 i S3) |

Brug aldrig holdets nuværende division for en afsluttet sæson. Ellers viser kalenderen og løbskortet holdfit for løb, holdet aldrig kørte. `raceCalendar.routes.test.js` låser kilden.

---

## 9. Hvad der håndhæver hvad

En regel der kun findes som en konstant er ikke håndhævet. Målet er at hver regel i denne fil har en gate på **alle tre** niveauer:

| Niveau | Hvad det fanger | Hvor |
|---|---|---|
| **CI mod pakkerens output** | regressioner i generatoren | `raceCalendarLanePacker.test.js`, `calendarOverlapInvariant.test.js` |
| **Sæsonskifte-preflight** | en skæv generering før den går live | `seasonCalendarGate.js`, [#4123](https://github.com/NicolaiDolmer/CyclingZone/issues/4123) |
| **`verify-invariants` mod prod** | reparations-scripts og ad-hoc-SQL | `scripts/verify-invariants.js` |

**Porten måler de ruter, der skrives (fra S7, [#9431](https://github.com/NicolaiDolmer/CyclingZone/issues/9431)).** `gatePlan` trak før selv ruterne om med standardmodellen og dømte dermed andre ruter end dem, kalenderen fik. Fra S7 læser den planens egne (`writtenRouteEntries`). Mangler de, er det et brud, aldrig et nyt træk. S3-S6 dømmes som før.

Finale-båndene (§7b) har de to første: `stageFinaleMetrics.test.js` i CI og `calendarScorecard4218.mjs` i preflighten. Det tredje niveau (prod-invariant) mangler — se [#4176](https://github.com/NicolaiDolmer/CyclingZone/issues/4176).

Det tredje niveau er dét der manglede da #4155 brød overlap-cap'en. Tre invarianter er på plads ([PR #4169](https://github.com/NicolaiDolmer/CyclingZone/pull/4169)):

- `calendar_overlap_within_tier_cap`
- `calendar_one_stage_per_race_per_game_day`
- `calendar_game_day_axis_not_collapsed`

> ⚠ **En invariant mod prod skal måle den kalender der står der, mod den tæthed den er BYGGET med.** `calendar_game_day_axis_not_collapsed` udledte indtil 3/9 sit K af `TIER_DENSITY` **som konstanten ser ud lige nu**. Da D4 gik fra 2 til 3 etaper om dagen for sæson 4, meldte nat-vagten derfor sæson 3's allerede skrevne og fuldstændig korrekte D4-kalender (2 etaper/dag, cap 2 → K = 1) som kollapset akse i **alle 8 puljer**. Ingen havde rørt den kalender. K udledes nu af data (etaper ÷ kalenderdage ÷ cap); konstanten er kun fallback når rækkerne ingen `scheduled_at` har. Det er samme fejlklasse som `.claude/learnings/2026-08-28-now-md-laest-som-sandhedskilde-gav-tre-forkerte-konklusioner.md`: et tal blev læst som sandhed om noget det ikke længere beskrev.

Overlap-cap'en (§8) er tættest på: niveau 1 (`calendarOverlapInvariant.test.js`, `raceCalendarLanePacker.test.js`) og niveau 3 (`calendar_overlap_within_tier_cap`) er på plads. Niveau 2 er IKKE verificeret: `detectCalendarViolations` tjekker GT-rygrad og klasse-whitelist, ikke cap'en — pakkeren får cap'en med som input, men preflighten måler den ikke bagefter. Ingen regel i denne fil er derfor bekræftet på alle tre niveauer. Se [#4176](https://github.com/NicolaiDolmer/CyclingZone/issues/4176).

**Fjernet 31/8 ([#4465](https://github.com/NicolaiDolmer/CyclingZone/issues/4465)): `calendar_monument_exclusive_game_day`.** Den håndhævede #4075's eksklusive monument-løbsdag, som ejeren ophævede 26/8 ([#4236](https://github.com/NicolaiDolmer/CyclingZone/issues/4236), se §4). Reglen forsvandt fra tabellen i §4, men gaten fulgte ikke med, og nat-vagten stod derfor rød 27/8, 28/8 og 29/8 på noget der er tilladt. Læringen er led (c) i hard rule 30: ophæver du en regel, skal SSOT, generator og gate ændres i SAMME PR — ellers vogter gaten en regel der ikke findes.

### 9f. `calendar-invariant-ci-gate` er BLOKERENDE fra 17/9 ([#4123](https://github.com/NicolaiDolmer/CyclingZone/issues/4123))

Jobbet i `.github/workflows/ci.yml` kører to filer på hver PR:

| Fil | Hvad den dømmer |
|---|---|
| `backend/lib/calendarInvariantsCiGate4123.test.js` | de objektivt afgjorte invarianter (§3 GT-regler, §7 kronologi, §1b kvote, §2 ingen tomme dage, monument-distance, klasse↔etapebånd) |
| `backend/lib/calendarGoldenSnapshot.test.js` | den gyldne kalender-diff + at genereringen er deterministisk |

Begge kører 100 % offline mod `racePoolCatalog.prod.json`. De kom med
[PR #4571](https://github.com/NicolaiDolmer/CyclingZone/pull/4571) (2/9), men jobbet stod
**rådgivende** uden for `scripts/ci-required-checks.json` — #4270's direktiv: en rød diff
skulle kunne læses og vurderes af et menneske, før den kunne stoppe en merge.

Vurderingen er gjort 17/9: begge filer kørte grønt mod `origin/main` (12 beståede, 3 skip
— de tre er §11's ejer-ubesluttede bånd), og determinismen er selv en test, så en rød diff
er enten en ægte regression eller en tilsigtet ændring der mangler sin
`refreshCalendarGoldenSnapshot.mjs`-kørsel. Navnet står nu i kontrakt-filen.

> ⚠ **Kontrakt-filen er et MANUELT spejl af branch protection ([#4330](https://github.com/NicolaiDolmer/CyclingZone/issues/4330)).**
> Selve flaget vippes af ejeren i repo-indstillingerne; `gh`-kommandoen står i filens
> `_comment`. Indtil da blokerer navnet ingenting — retningen er den sikre, modsat et navn
> GitHub kræver og intet job producerer (det er dødvandet guarden findes for).

**De tre ubesluttede bånd står stadig som `test.skip` med issue-reference**, ikke som et
gættet tal. En gate der gætter en ejer-beslutning på plads er værre end ingen gate: den
gør gættet til en regel næste læser tror er besluttet (§11).

### 9a. CI-fixturens kendte tilstand

`calendar-scorecard-gate.yml` måler pakkerens output mod **et frosset prod-snapshot fra S3-æraen** (`racePoolCatalog.prod.json`). Når ejeren ændrer en regel, måler gaten den nye regel mod det gamle katalog — og resultatet er brud der er **korrekte at rapportere**, men som ikke kan lukkes af den PR der indførte reglen. Alternativet, at gøre gaten grøn ved at slække reglen, er præcis det §5b forbyder.

Fixture-gaten dømmer derfor mod en **enumereret kendt tilstand** (`KENDTE_FIXTURE_BRUD` i `calendarScorecard4218.mjs`): hvert kendt brud står navngivet med sin begrundelse og det spor der lukker det. Gaten er rød både når der kommer **ét nyt** og når et **kendt forsvinder** uden at listen følger med — en stale post er en løgn om hvad vi ved.

**Listen er tom fra 23/9 ([#5405](https://github.com/NicolaiDolmer/CyclingZone/issues/5405)).** De tre sidste poster var finale-linjer, lukket af kvote-fordelingen i §7b. En tom liste er målet, ikke et hul: fixture-kalenderen har nul brud, tabellen siger det, og ét nyt brud fælder gaten.

> **Det er kun fixture-gaten.** `buildSeasonCalendar.js --apply` er uændret hård uden override: en kalender med et af disse brud kan ikke skrives til prod. Og tabellen bliver ved med at sige at der ER brud — forskellen på "kalenderen er i orden" og "der er ikke kommet noget nyt" må aldrig skjules bag ét grønt flueben (§9b).

Og vagten kører af sig selv: `.github/workflows/calendar-invariant-audit.yml` måler kalender-invarianterne + den kritiske constraint-form (`scripts/constraint-form-audit.sql`, [#4163](https://github.com/NicolaiDolmer/CyclingZone/issues/4163)) mod prod hver nat 03:50 UTC og åbner et tracking-issue ved brud. Før det kørte `verify-invariants` kun når nogen huskede det i hånden — og begge hændelser (#4155, #4161) opstod i DATA, ikke i kode. Vagten fejler nu hårdt hvis `invariants.json` er tom eller ugyldig ([#4463](https://github.com/NicolaiDolmer/CyclingZone/issues/4463)): forskellen på "intet brud" og "intet målt" skal være synlig.

### 9b. Nat-vagten kan gå grøn uden at have målt noget

Verificeret i kørsel 33304153305 (30/8 kl. 11:28, 09:28 UTC). Kæden:

1. `verify-invariants.js` døde undervejs: `[fatal] rpc verify_race_result_duplicates: HTTP 500 - canceling statement due to statement timeout`.
2. Linjen ender på `|| true` (workflow linje 83), så bash gik videre med en **tom** `invariants.json`.
3. Parser-blokken faldt over det: `SyntaxError: Unexpected end of JSON input`.
4. Blokken er skrevet som `node ... | tee invariants.txt` (linje 86). Under `bash -e` er det **tee's** exit-kode der tæller, og tee returnerer 0. **Steppet rapporterede success.**
5. `kalender_brud` og `oevrige_brud` blev derfor aldrig skrevet til `GITHUB_OUTPUT`, så både "Open or update tracking issue" og "Fail if calendar or constraint findings" blev **skipped**.
6. Hele jobbet: **success**.

Verificeret på step-niveau for de seks seneste planlagte kørsler: 25/8 og 26/8 grønne med gaten aktiv, 27/8, 28/8 og 29/8 røde (monument-invarianten, §4), 30/8 grøn med gaten **sprunget over**.

Fixene, i rækkefølge:

| # | Fix | Hvorfor |
|---|---|---|
| 1 | `set -o pipefail` i steppet, eller skriv til fil og `cat` bagefter i stedet for at pipe til `tee` | Uden den kan intet i den blok nogensinde vælte jobbet |
| 2 | Vælt jobbet hvis `invariants.json` er tom eller mangler `checks` | En tom fil må aldrig kunne læses som "ingen brud". Samme princip som `computeCompositionStats`' `unknown`-optælling: manglende evidens må ikke ligne grønt |
| 3 | Skær `verify_race_result_duplicates` ud af nat-vagtens kørsel, eller giv den sin egen timeout | Den er allerede kendt som langsom ([#4204](https://github.com/NicolaiDolmer/CyclingZone/issues/4204): 20 minutter). En kalender-vagt må ikke kunne dø af en dublet-kontrol i et andet domæne |

> **Det er tredje gang på tre måneder at skaden kom i DATA og vagten ikke fangede den:** fraværende (#4155, 24/8), uden tilstandstjek (`2026-08-09-invariant-vagt-taerskel-uden-tilstandstjek.md`), og nu grøn på sit eget fejlsvar. **En vagt der ikke kan bevise at den har målt noget, er ikke en vagt.**

### 9c. Hvad der kan gates, og hvor det mangler

| Regel | CI mod pakkeren | Preflight | Prod-invariant |
|---|---|---|---|
| `TIER_OVERLAP_CAP` | findes | findes | findes |
| 1 etape pr. løb pr. `game_day` | findes | findes | findes |
| `game_day`-aksen ikke kollapset | findes | findes | findes |
| Rytterbinding pr. løbsdag | findes | findes | findes (DB-constraint) |
| Terræn-familie-gulve | findes (`detectCoverageViolations`) | findes | findes (`calendarScorecard4218.mjs --from-db`, ADVISORY — #4573) |
| `TIER_ONE_DAY_SHARE_MIN` | findes | findes | findes (`calendarScorecard4218.mjs --from-db`, ADVISORY — #4573) |
| Klasse-etapebånd | findes | findes | findes (`calendarScorecard4218.mjs --from-db`, ADVISORY — #4573) |
| `MAX_GT_SPAN_DAYS` = 6 | findes (R8) | mangler | **kan bygges** |
| `MAX_GT_STAGES_PER_DAY` = 4 | findes (R7) | mangler | **kan bygges** |
| To GT'er deler ikke kalenderdag | findes | mangler | **kan bygges** |
| Etapeløbs-spænd ≤ etaper + 3 | findes (`raceCalendarLanePackerInvariants.test.js:141`) | mangler | **kan bygges** |
| `TIER_DENSITY` som etaper pr. kalenderdag | mangler | mangler | **kan bygges**, group by dato |
| Løb hver kalenderdag i alle divisioner | findes (`calendarScorecard4218.mjs`, del af `grønt`/exit-koden) | findes (samme script, sæsonskifte-preflighten #4572) | findes (`--from-db`, ADVISORY — #4573) |
| Sæsonen slutter på §2's ugedag (søndag ≤ S4, lørdag fra S5) | mangler | findes (`resolveSeasonWindow` med `seasonNumber` i `buildSeasonCalendar.js`, #5833; før: `regenSeason3Calendar.mjs:197`) | **kan bygges**, `extract(dow)` pr. sæson |
| `GRAND_TOUR_REST_DAYS` = 2 | mangler | mangler | **kan bygges**: spænd skal være `etaper + 2`, verificeret sand for alle 3 GT'er |
| Kvote-opfyldelse, EKSAKT (§1b) | **findes** (`calendarInvariantsCiGate4123.test.js`) | **findes** (`calendarPlacementGates.detectQuotaViolations`, stopper `--apply`) | **kan bygges** |
| Monument uden for GT-spænd (§4/#4203) | **findes** (`calendarPlacementGates.test.js`) | **findes** (stopper `--apply`) | **kan bygges** — `game_day`-akse, group by løb |
| Mindste-overlap pr. division (§1/#3329) | **findes** | **findes** (stopper `--apply`) | **kan bygges** |
| Rolling-bånd, gulv + loft (§5) | **findes** | **findes** (stopper `--apply`) | **kan bygges** |
| Class1/Class2's etapebånd (§4) | findes (`computeTierCoverageStats`) | findes | **kan bygges** |
| GT-realisme skaleret pr. etape (§3) | **findes** (`raceRouteRealismMetrics.test.js`) | findes (`seasonCalendarGate`) | **kan bygges** |
| Monument-spredning i kalenderdage | delvist (`raceCalendarLanePackerInvariants.test.js:125`) | mangler | **først når løbsdags-tallet er sat** (§11's tidligere punkt 5, ejer valgte B) |
| K-B-komposition pr. division ±2 pp | **findes fra S7** (`s7CalendarTargets9431.test.js`, `buildSeasonCalendar.test.js`) | **findes fra S7** (`gatePlan`, #9431); S3-S6 dømmes med de LØSE tal | lukket fra S7 |
| §6b's uniforme mål | mangler | mangler | **kan bygges** — vil være rød på 6 akser i dag |
| Startfelt pr. klasse, startgulv 6 | findes (ved gem/afvikling) | ikke relevant | ikke relevant |

**#4573 (2/9): `calendarScorecard4218.mjs` fik en `--from-db --season <n>`-tilstand** der læser
`races` + `race_stage_profiles` + `race_stage_schedule` for den skrevne kalender (READ-ONLY,
aldrig writes) i stedet for at måle pakkerens fixture-output. Datakilden er dét eneste der
skifter: begge tilstande pakkes til samme form og scores af `lib/calendarScorecardReport.js`
(#4270), så fixture-gaten, sæsonskifte-preflighten og nat-vagten ikke kan drifte fra
hinanden. Den kører nu hver nat i
`.github/workflows/calendar-invariant-audit.yml` (samme workflow som `verify-invariants`)
og dækker fire af ovenstående "kan bygges"-celler. Den er BEVIDST **ADVISORY**
(rapporteres i det daglige tracking-issue, vælter ikke jobbet) — samme princip som denne
fils egen §9b allerede fastslår for "øvrige invarianter": komposition/finale-målene har et
kendt kalibreringsefterslæb (§10, modsigelse 1+2 — kompositionsmålene er kalibreret mod
sæson-AGGREGATET men gates PR. DIVISION), og at vælte en daglig prod-vagt på et
kendt-usikkert mål ville gøre den rød uden at det betyder noget. Plan-interne invarianter
(GT-rygrad/whitelist/dedup/overlap-cap) måles IKKE af `--from-db` — de har allerede deres
eget prod-niveau (`calendarOverlapInvariant.js` via `verify-invariants.js`) og duplikeres
bevidst ikke af to regelsæt der kan drifte fra hinanden.

### 9d. Regler en test IKKE kan afgøre

Vær ærlig om dem. Et grønt scorecard der ikke dækker dem, lyver om hvad det har set.

| Regel | Hvorfor en test ikke kan afgøre den |
|---|---|
| **"Reglerne skal være optimale"** (#4176's eget punkt 4) | Der findes ikke et maskinlæsbart kriterium for om `TIER_OVERLAP_CAP = 3` er et godt tal. Det kan kun MÅLES mod noget andet, fx trupstørrelser ([#4174](https://github.com/NicolaiDolmer/CyclingZone/issues/4174)), og så er det stadig ejeren der afgør hvad der skal give efter |
| **Dage uden afgørelse** | `daysWithoutDecisionCount` MÅLES af pakkeren, men der findes intet loft. Ved `cobbled_classic` = 7 gik D3 fra 7 til 11 sådanne dage, og det blev fundet ved at diffe før og efter, ikke af en gate. Et loft kræver en ejer-beslutning om hvor mange kedelige dage en division må have |
| **Katalog-loft vs. generator-fejl** | En rød komposition betyder enten at generatoren er skæv, eller at kataloget ikke rummer de løb der skal til (§5b). En test kan ikke skelne. Den kan derimod rapportere begge tal, og det bør den: *"D1 brosten 3,9 %, katalogets loft ved nuværende reservationer er X %"* |
| ~~**"To regenereringer er forbudt"** (§2c)~~ | **Ikke længere ufuldstændig.** Ejeren erstattede reglen 19/9 (#5405) med en tilstands-regel, og den ER maskinlæsbar: `seasons.status` afgør den, og `seasonCalendarGate.test.js` dækker hver gren |
| **Om et parcours er godt spil** | Finale-båndene (§7b) og etaperækkefølgen (§7) er gatede på fordelinger. At en konkret bjergetape er kedelig, kan ikke måles |
| **Stikprøve-støj mod ægte skævhed** | §7b's to-lags-model (rå bånd på sæsonen, bånd + 2 standardfejl pr. division ved n ≥ 12) er den rigtige form. Den kan ikke skærpes uden at blive rød på en korrekt generator, og det er ikke en mangel |

Resten af tabellerne i denne fil har endnu ikke alle tre niveauer. Se [#4176](https://github.com/NicolaiDolmer/CyclingZone/issues/4176).

### 9e. Seniorkalenderen læser kun `squad = 'senior'` ([#5330](https://github.com/NicolaiDolmer/CyclingZone/issues/5330))

`race_pool` er fra [#4620](https://github.com/NicolaiDolmer/CyclingZone/issues/4620)/[#5262](https://github.com/NicolaiDolmer/CyclingZone/pull/5262) ÉN tabel med tre trupper (`squad IN ('senior','u23','junior')`, `NOT NULL DEFAULT 'senior'`). Alle eksisterende læsere er seniorlæsere, og et U23-løb i seniorkalenderen ville være usynligt forkert: det ville bare se ud som et løb ingen kender.

**Reglen:** enhver race_pool-**læsning** på seniorsporet går gennem `backend/lib/racePoolCatalog.js`. Ingen rå `.from("race_pool").select(...)` på seniorsporet. Skrive-stien (admin CSV-import) er undtaget — den upserter hele kataloget.

| Regel | Hvorfor |
|---|---|
| `NULL` og manglende kolonne = senior | Bagudkompatibelt: filteret virker BÅDE før og efter #5262's migration er applied. Svarer Postgres `42703` (`undefined_column`), kan migrationen ikke være kørt — den tilføjer kolonnen og ungdomsrækkerne i samme fil — så `selectSeniorRacePool` kører ét fallback-select uden `squad` |
| En stale skema-cache (`PGRST204`) fejler **lukket** | `PGRST204` siger kun at PostgREST's cache ikke kender kolonnen. Cachen kan mangle den i vinduet EFTER migrationen har lagt ungdomsrækkerne ind, men før `NOTIFY pgrst, 'reload schema'` er slået igennem. Et fallback dér ville materialisere U23-løb ind i seniorkalenderen. Et 500 i nogle sekunder er billigere end en forkert kalender |
| Fallback'et caches ikke | `auto-migrate.yml` applier migrationen mens backend'en kører. Et cachet "kolonnen mangler" ville lade ungdomsløb sive ind i seniorkalenderen indtil næste restart |
| Ukendte squad-værdier er IKKE senior | CHECK-constrainten forbyder dem; et fejl-tolerant "alt andet er senior" ville lade en fremtidig trup sive ind |
| Ungdoms-ID'er i en senior-whitelist afvises med 400 | `PUT .../race-priority` og `POST .../race-selection` dropper dem ikke tavst — et tavst drop ligner "løbet forsvandt" |

Håndhævet på niveau 1: `racePoolCatalog.test.js` (dommen, fallback'et, S3-fixturens før/efter-diff og en **forward-guard** der fælder enhver ny ufiltreret race_pool-læsning i `api.js`/`tierCalendarMaterializer.js`) plus to materialiserings-tests i `tierCalendarMaterializer.test.js`. Niveau 2 og 3 mangler: en prod-invariant *"ingen `races`-række peger på et `race_pool` med `squad <> 'senior'`"* hører til når U23-aksen selv genererer ([#4620](https://github.com/NicolaiDolmer/CyclingZone/issues/4620)).

**Cross-tier-dedup'en (U23-specens §4.2) er IKKE løst her.** `detectCalendarViolations` akkumulerer navne på tværs af tiers i én kørsel; to squad-kørsler deler ikke sættet. Filteret gør kørslerne uafhængige, men navne-kollisionen mellem senior og U23 skal fanges af eget katalog (ejer-valg 15/9, §10.3) eller en squad-scoped dedup i pakkeren.

---

## 10. Kendte åbne modsigelser

| # | Modsigelse | Issue |
|---|---|---|
| 1 | Kompositionsmålene er kalibreret mod sæson-aggregatet, men skal gælde pr. division | [#4176](https://github.com/NicolaiDolmer/CyclingZone/issues/4176) |
| 2 | To tolerance-systemer (±2 pp vs `TIER_COMPOSITION_TOLERANCE_PP` 7/5/8/10) — samme kalender, to domme. **Lukket fra S7** (#9431): kun den strenge. Den løse gælder stadig S3-S6 | [#4176](https://github.com/NicolaiDolmer/CyclingZone/issues/4176) |
| 3 | Tre kvote-tal (140/112/84/56 vs 135/108/81/54 vs 155/124/93/62) | denne fil §1b |
| 4 | Terræn-gulvene er observerede værdier, ikke kvalitetsmål | denne fil §5 |
| 5 | Overlap-cap × startfelt overstiger 79 % af holdenes trupper | [#4174](https://github.com/NicolaiDolmer/CyclingZone/issues/4174) |
| 6 | **Ni** klassifikationssystemer over samme etaper, ikke tre — `rolling` er "flad" i seks af dem og "bakke/egen familie" i tre | denne fil §5a, [#4596](https://github.com/NicolaiDolmer/CyclingZone/issues/4596) |
| 8 | Prod-invarianten håndhæver monument-eksklusivitet som ejeren ophævede 26/8 | [#4465](https://github.com/NicolaiDolmer/CyclingZone/issues/4465) |
| 9 | Seks terræn-familier, fem gulve — `rolling` har intet, `classic` hører til ingen familie | denne fil §5 |

> Modsigelse 3 er den gamle "GT-reglerne har nul slæk (6 × 4 = 21 + 3)". Den er **lukket**: slækket er 4 pladser, ikke 1, fordi ingen GT har 21 etaper (§3).
>
> Modsigelse 7 ("To brosten-mål, K-B 6 % vs #4103's 5 %") er **lukket 31/8**: ejeren valgte 5 % for begge (§6, §6b). Nummeret er ikke genbrugt til noget nyt.

---

## 11. IKKE FASTLAGT — kræver ejer-beslutning

**Gæt ALDRIG et af disse på plads.** Hver post er ÉN ting der skal afgøres, med de målte tal indlejret så beslutningen kan træffes uden at måle forfra. Bliver et af dem afgjort, flyttes det op i den paragraf det hører til, og slettes her.

**Afgjort 3/9 og flyttet op i deres paragraffer** (denne paragrafs egen regel): punkt 2 (Class1/Class2's etapebånd → §4) · punkt 3 (D4's højbjergs-overskud → §5b, lukket af tæthed + katalog) · punkt 4 (gulvet for kvote-opfyldelse → §1b, eksakt 100 %) · punkt 5 (monument-spredning → §4, forbliver kalenderdage; ny gate på løbsdags-aksen mod GT-spænd) · punkt 6 (`rolling`-gulv og `classic`s familie → §5) · punkt 7 (GT-rammen → §3: 17/17/18, og km-båndet forankret i virkeligheden i stedet for i et 21-etapers totaltal).

De to der står tilbage:

**1. Skal reglen "et etapeløb må højst spænde over etaper + 3 kalenderdage" (#3546 H) have preflight og prod-invariant?** Reglen ER gatet i CI (`raceCalendarLanePackerInvariants.test.js:141`, målt mod hele kataloget) og rapporteres af `s3CalendarPackageScorecard.js`. Men den håndhæves ikke længere af kode i pakkeren — den kommer "gratis" af kontiguiteten, og gratis er ikke garanteret på niveau 2 og 3. **Skal den bygges videre, eller er CI nok?**

**Ejer 3/9: CI er nok for S4.** Ingen nye gates nu; de to manglende niveauer står som forward-guard-opgave i §12.

**8. Skal `rolling` flyttes til bakke-siden i kaptajn-bucket'en og i GT-finalen?** De to er §5a's tungeste flad-placeringer. `raceTerrain.js:8` lader spillerens kaptajn-prioriteter læse en rolling-etape som en flad dag, og `raceStageProfileGenerator.js:633` kan lade en Grand Tour slutte på en etape der ender i udbrud 65 % af gangene. Begge modsiger familie-beslutningen 24/8. **Men et flyt er ikke gratis:** fjernes `rolling` fra `FLAT_FAMILY`, bliver `sprint_finale` infeasible i etapeløb hvis eneste flade forsyning er rolling, og GT-finalen falder tilbage på `arr.pop()` — mål det før, ikke efter. Ejerens langsigtede ønske om *"mellemrummet mellem bakke etaper og medium mountain"* er en **femte profiltype**, ikke en omkategorisering, og hører til race engine v4 sammen med durability-trækket han selv henlagde dertil. Se [#4596](https://github.com/NicolaiDolmer/CyclingZone/issues/4596).

> Det tidligere punkt 9 ("grus' finale-bånd mod grus' finale-vægte") er **afgjort 3/9**: grus fik sit eget bånd afledt af vægtene, ikke brostens (§5, §7b). Slettet herfra per denne paragrafs egen regel.

> Det gamle punkt 6 ("brosten 5 % eller 6 %?") er **afgjort 31/8**: 5 % vandt (§6, §6b). Slettet herfra per denne paragrafs egen regel.

---

## 12. Forward-guards der mangler

Hver linje er en guard der kan bygges i dag, uden en ejer-beslutning først. De står her så de ikke skal genopfindes.

| Guard | Hvor | Hvad den forhindrer |
|---|---|---|
| `set -o pipefail` + tom-JSON-check i nat-vagten | `.github/workflows/calendar-invariant-audit.yml` | At en vagt kan gå grøn på sit eget fejlsvar (§9b) |
| ~~`calendar_generation_count` på `seasons` + guard i regen-scriptet~~ | — | **Bygget 19/9 (#5405), men uden tællefeltet.** Den nye §2c er en tilstands-regel: `evaluateSeasonCalendarWriteGate` gater på `seasons.status`, så en tæller er overflødig og ville kunne komme i utakt med statussen |
| Prod-invariant: `count(distinct dato) = race_days_total` pr. pulje | `verify-invariants.js` | Løbsfrie dage i en division (§2) |
| Prod-invariant: GT-spænd = `etaper + GRAND_TOUR_REST_DAYS` | `verify-invariants.js` | At hviledags-reglen driver i data (§3) |
| Doc-test: hver konstant nævnt i denne fil findes med den værdi i den fil der står i tabellen | ny test i `backend/lib/` | At dette dokument igen kan blive forældet uden at nogen opdager det |
| Doc-test: hvert `Set`/`Object.freeze` i `backend/lib/` der nævner en `profile_type` står i §5a's tabel | ny test i `backend/lib/` | At en tiende `rolling`-gruppering kan opstå uden at nogen ser den (§5a) |

> **Den sidste er den vigtigste.** Årsagen til at seks tal i dette dokument var forkerte 30/8 er ikke at nogen skrev dem forkert — det er at intet fangede at koden flyttede sig bagefter. Se `.claude/learnings/2026-08-28-now-md-laest-som-sandhedskilde-gav-tre-forkerte-konklusioner.md`.

---

## 13. Sådan er tallene målt

Alle live-tal i denne fil er målt 30/8 2026 med **read-only SELECT** mod prod. Kolonnenavne slået op i `database/schema-snapshot.json` før SQL blev skrevet.

- **Kalender-form pr. division og pulje (§1c).** `races` join `seasons` (number = 3) join `league_divisions` join `race_stage_schedule`, group by tier og pulje: tæller løb, etaper, distinkte `(scheduled_at at time zone 'Europe/Copenhagen')::date` og distinkte `game_day`. Min og max pr. tier er identiske, hvilket verificerer #2276. Samme join med `having count(distinct id) > cap` pr. `game_day` gav **0 rækker**, hvilket verificerer `TIER_OVERLAP_CAP`.
- **Komposition og klasser (§6, §6b).** Én repræsentativ pulje pr. tier (`min(league_division_id)`), join `race_stage_profiles`, group by `profile_type`. **Sæson-filteret skal stå på BEGGE `races`-join**, ellers tæller man tre sæsoner.
- **Grand Tours og monumenter (§3, §4).** Samme pulje-udvalg, filtreret på `stages >= 15 or race_class = 'Monuments'`, med `max(game_day) - min(game_day) + 1` som spænd. Monument-delingen er en self-join på `game_day` inden for samme pulje.
- **Gate-tilstand (§9b).** `gh run list --workflow calendar-invariant-audit.yml --event schedule` plus `gh run view <id> --json jobs` for step-konklusioner, og `--log` for de faktiske `[FEJL]`-linjer.

---

## 14. De fejl kalenderen historisk har lavet

Fra `.claude/learnings/`. De står her fordi mønstret gentager sig, og fordi hver ny kalender møder dem igen.

| Dato | Fil | Lærdom |
|---|---|---|
| 27/6 | `2026-06-27-calendar-rebuild-recovery.md` | genopbygningen efter D3-blitzen |
| 28/6 | `2026-06-28-calendar-gameday-vs-realday-chronology.md` | `game_day` og kalenderdato blev blandet sammen første gang |
| 4/7 | `2026-07-04-race-autofill-binding-gameday-drift.md` | bindingen driftede fra den akse den skulle måle på |
| 10/7 | `2026-07-10-overlap-greying-two-truth-surfaces.md` | to flader viste hver sin sandhed om overlap |
| 20/7 | `2026-07-20-calendar-generation-path-diverged-from-render-contract.md` | generatoren og renderen holdt op med at være enige |
| 6/8 | `2026-08-06-garanti-uden-forsyning-blokerede-s3-kalenderen.md` | **en garanti uden forsyning er en blokering, ikke en garanti** — præcis §5b's fejlklasse |
| 9/8 | `2026-08-09-invariant-vagt-taerskel-uden-tilstandstjek.md` | **en vagt uden tilstandstjek måler ingenting** — samme fejlklasse som §9b, tre uger tidligere |
| 21/8 | `2026-08-21-seed-uden-prune-forgiftede-kalenderen.md` | seed uden prune efterlod løb der ikke skulle være der |
| 23/8 | `2026-08-23-invariant-vagt-alarmerede-paa-egen-finaliseringshale.md` | vagten alarmerede på sit eget arbejde |
| 24/8 | `2026-08-24-gameday-akse-dobbeltbookinger-s3.md` | #4155's `game_day = dato − startdato − 1` brød overlap-cap'en i alle fire divisioner |
| 25/8 | `2026-08-25-spillerprototype-afsloerede-to-brudte-kalender-invarianter.md` | **en spillers egen prototype fandt to brudte invarianter før vores egne gates gjorde** |
| 27/8 | `2026-08-27-s3-regen-classifier-og-invariant-timing.md` | invariant-timing mod en regenerering |
| 30/8 | `2026-08-31-kalender-ssot-tre-kvotetal-og-en-vagt-der-gik-groen.md` | tre kvote-tal, en familie uden gulv, og en vagt der gik grøn på sit eget fejlsvar |

**Det gennemgående mønster, tre gange på tre måneder:** skaden kom i **data**, ikke i kode, og gaten der skulle fange den var enten fraværende (#4155), uden tilstandstjek (9/8), eller grøn på sit eget fejlsvar (30/8, §9b).

---

## §16 Ungdomskataloger

Katalogforberedelse til [#4620](https://github.com/NicolaiDolmer/CyclingZone/issues/4620),
[#4621](https://github.com/NicolaiDolmer/CyclingZone/issues/4621) og #4845.
Design-go: ejerens beslutninger 15/9 i
[`U23-spec §4.4 og §10.3/§10.5`](superpowers/specs/2026-09-15-u23-kalender-og-trup-datamodel-design.md#44-katalog-og-ai-fyld)
og [`YOUTH_RULES.md §2.3`](YOUTH_RULES.md#23-ungdomsløb-ejer-29-svar-4-og-5).
§10.3 erstatter §4.4's forslag om at genbruge overskydende seniorløb: ungdom får egne navne.

`race_pool.squad` er `TEXT NOT NULL DEFAULT 'senior'` med CHECK på `senior`, `u23`,
`junior`. Eksisterende rækker får senior-defaulten; deres identitet bevares.
Migrationen `2026-09-15-4620-race-pool-squad-and-youth-catalog.sql` tilføjer 54 rækker
med stabile UUID'er og `u23-`/`jun-`-præfikser. Genkørsel bruger
`ON CONFLICT (external_id) DO NOTHING`. Ingen RLS-regler ændres.
`backend/lib/__fixtures__/racePoolCatalog.youth.json` har samme envelope som
senior-fixturen og præcis de samme katalogfelter som SQL. `pools: []` er bevidst:
dry-run-pakkeren skal levere ungdomspuljerne og filtrere `catalog` på `squad`.

`country` bruger fulde engelske landenavne som prod-kataloget, fx `France`,
`Italy`, `Belgium` og `Czech Republic`, så landefiltre og flag deler format.
Alle 54 rækker følger konventionen; `Ireland` er et nyt land i ungdomskataloget.

Ejer-godkendte navne efter review 15/9:

| Stabilt `external_id` | Løbsnavn |
|---|---|
| `u23-nations-chrono` | Chrono de Vendée Espoirs |
| `u23-thuringen` | Thüringer Land-Rundfahrt der Talente |
| `jun-basque` | Euskal Haranak Gazteak |

ID'erne er geografiske/katalogbaserede identiteter og bevares ved omdøbningen;
dermed ændres hverken parcours-seed eller SQL-seedets idempotens.

### Forsyning og frekvens

| Måling / ejer-mål | U23 | Junior |
|---|---:|---:|
| Katalogløb (reserve inkluderet) | 36 | 18 |
| ProSeries | 3 | 0 |
| Class1 | 10 | 9 |
| Class2 | 23 | 9 |
| Endagsløb / etapeløb | 21 / 15 | 8 / 10 |
| Etaper pr. løb | 1-8 | 1-4 (briefens hårde loft: 5) |
| Ejer-mål for den pakkede kalenders uge-tæthed | 1-2 løb | 1 løb |
| Dato-ankre | marts-september | marts-september |

Antallet er katalogforsyning, ikke en måling af pakkede uger eller et løfte om at
alle løb bruges. Uge-tætheden, 140-løbsdagsaksen og felt-gaten skal verificeres
separat i ungdomspakkeren. Junior-deltagelse kræver sæsonalder 16-18
(ejer 24/9, #5645; [`YOUTH_RULES.md`](YOUTH_RULES.md) §2): 16-årige i juniortruppen er løbsberettigede.

Navne er omskrevet med lokale løbsord og stednavne, inspireret af virkelige og
historiske ungdomsløb. Datoerne er tilbagevendende spilankre, ikke en officiel
2026-kalender. Format-referencer: [UCI's ungdomsløb](https://www.uci.org/article/uci-under-23-nations-cup-italy-back-on-top-with-finn/4QoI5JIT2QqdgYSkiW8EAq),
[Tour du Pays de Vaud](https://tpv.ch/) og [Giro della Lunigiana](https://www.girodellalunigiana.org/).

### Terræn-forsyning og måling

Alle nedenstående arketyper er verificeret blandt eksisterende `race_pool`-værdier
med read-only SELECT 15/9. Tabellen tæller katalogløb, ikke genererede etaper.

| `terrain_archetype` | U23 | Junior |
|---|---:|---:|
| `summit_tour` | 3 | 1 |
| `mountain_tour` | 2 | 3 |
| `hilly_tour` | 4 | 3 |
| `hilly_classic` | 5 | 0 |
| `puncheur` | 4 | 0 |
| `balanced_week` | 4 | 1 |
| `cobbled_tour` | 1 | 1 |
| `cobbled_classic` | 2 | 1 |
| `sprinters_week` | 1 | 1 |
| `flat_sprint` | 7 | 5 |
| `itt_classic` | 3 | 2 |

Baseline gennem `generateRaceStageProfiles(row)` uden sæson-suffiks, alle rækker
én gang: U23 **97 etaper**, junior **43**. Genmåles med den faktiske sæsonakse
og pr. division efter pakning; dette er ikke et tier-scorecard eller en gate-godkendelse.

| Etapefamilie | U23, antal (andel) | Junior, antal (andel) |
|---|---:|---:|
| Bjerg (`mountain` + `high_mountain`) | 28 (28,9 %) | 13 (30,2 %) |
| Bakke (`hilly` + `rolling` + `classic`) | 30 (30,9 %) | 8 (18,6 %) |
| Flad | 27 (27,8 %) | 16 (37,2 %) |
| Brosten | 3 (3,1 %) | 2 (4,7 %) |
| ITT | 9 (9,3 %) | 4 (9,3 %) |

Briefens retning er senior-lignende komposition med bjerg omkring 28 %. Junior-baseline
ligger lidt højere; kataloget leverer alle fem familier. Det endelige ungdomsudvalg
skal måles mod ejerens kompositionsmål i §6/§6b. Ingen regressionsgulve er her
omfortolket til mål, og ingen tier-gate erklæres bestået af en katalogtælling.

### Merge- og verifikationskontrakt

**Merge afhænger af squad-filtrering i kataloglæserne.** Den nuværende
`tierCalendarMaterializer.js` læser alle ikke-retirerede rækker uden squad-filter;
også katalog-/genereringsstier i `backend/routes/api.js` skal vurderes i pakkersporet.
Seedet må derfor ikke bruges af senior-generering før disse læsere er afgrænset.
Pakkeren, puljer, udtagelse og flader bygges i et separat spor. Migrationen
auto-applies ved merge, inklusive PostgREST schema-reload; den er ikke et inaktivt SQL-udkast.

`backend/lib/racePoolCatalog.youth.test.js` verificerer forsyning, navne og ID'er
(også mod senior), fulde engelske landenavne, de ejer-godkendte omdøbninger,
tilladte terræner/klasser, datoer, juniorloft og SQL/JSON-paritet.
Terrænværdierne læses fra `racePoolCatalog.prod.json`; junior-asserten kræver
eksplicit `stages <= 5` på hver juniorrække.
Testkørsler pakkes altid i `scripts/verify-lock.ps1 -Max 2 -Timeout 1800`.
Ingen patch note i dette forberedende draft-spor, jf. briefen; spillerkommunikation
hører til aktiveringen af ungdomskalenderen.

## §17 Kommende sæson: forventet division og puljer ([#5841](https://github.com/NicolaiDolmer/CyclingZone/issues/5841), ejer 16/11)

- **`expectedDivision`** i `GET /api/races/calendar` (`backend/routes/api.js`, svaret ved `ownPoolId`/`divisionPending`): holdets NUVÆRENDE divisionstier (`teams.league_division_id` → `league_divisions.tier`). Sættes KUN når `divisionPending` er sand (en kommende sæson, hvor op/nedrykning ikke er afgjort); ellers `null`.
- Feltet er et **udgangspunkt for visningen, ikke en placering.** Det ændrer aldrig `ownPoolId`, `isMine` eller hvilke løb der tilskrives holdet; holdets rigtige pulje og division fastlægges først ved sæsonskiftet. UI'et mærker det "forventet"/"expected".
- **Visning:** Kalenderens "Vis" starter på `expectedDivision`, når den er sat; spilleren kan vælge en anden division eller alle. Holdudtagelse sæson (`SeasonView.jsx`) tegner den forventede divisions løb (én pulje), skrivebeskyttet.
- **Puljetvillinger:** puljer i samme division har identiske løb og ruter (målt S5). `mergePoolTwins` (`frontend/src/lib/calendarGrid.js`) viser hvert løb én gang pr. division (nøgle: navn + datoer + rute); har holdet en pulje, peger løbet på holdets egen, ellers puljen med lavest nummer (`expectedPoolId` for den kommende sæson). Gælder også den aktive sæson.
- **Kalenderkortets puljer (udgave-skiftet, variant A, bag `race_page_v6`):** løbskortet (`RacePeekCard`, bag `race_library_v2`) får rækken "Runs in N pools" med én knap pr. pulje, der åbner den puljes løbsside (klikket etape bevares). Puljerne findes med samme tvillingeregel som `mergePoolTwins` (`poolTwinsByRaceId` i `calendarGrid.js`), i divisionstræets orden; bogstavet er puljens `poolIndex` (0 = A). Holdets pulje markeres med en prik, aldrig guld. Et løb med én pulje får ingen række. Slukket `race_page_v6` = kortet som før. Løbssidens udgave-skift (samme nøgle `pool_race_id`) står i RACE_ENGINE_RULES.md under "Udgave-skiftet".
