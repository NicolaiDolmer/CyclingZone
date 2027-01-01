# Økonomi-, værdi- og løn-reglerne — SSOT

> **Læs denne FØR enhver opgave der rører rytterværdi, løn, sponsor, upkeep, auktion/marked eller bestyrelsens økonomi.** Ejer-direktiv 25/8 ([#4221](https://github.com/NicolaiDolmer/CyclingZone/issues/4221)):
> *"Det maa ALDRIG NOGENSINDE ske, at du ikke bruger et ssot dokument, naar vi rent faktisk har lavet et."*

Reglerne lå spredt over mindst 5 design-dokumenter i `docs/superpowers/specs/`, hvoraf flere foreslår **indbyrdes modstridende** formler for samme ting. Denne fil er kilden til hvad der rent faktisk kører i dag. Den DUPLIKERER ikke `docs/GAME_INVARIANTS.md`s konstanter — den peger på dem og siger hvad der er sket SIDEN de blev skrevet. Alt heri er verificeret mod kode 25/8; intet er gættet. Hvor jeg ikke kunne verificere et ejer-godkendt mål, står det som et åbent punkt i §10, ikke som en påstand.

---

## 0. De tre tal (den hyppigste fejlkilde)

Spillere og kode taler om "rytterens værdi" som ét tal. Det er mindst **tre**, og de flytter sig efter helt forskellige regler:

| Tal | Hvad det er | Rører sig |
|---|---|---|
| `market_value` | Køb/salg-pris, karriere-NPV + elite-præmie. Basis for tvangssalgs-kredit og (indtil #3989) den gamle løn-kobling | Ved værdi-sweep/backfill, ikke løbende |
| `current_production_value` (CPV) | Grundlag for lønkrav ved ny signering og forlængelse. Med `v4` er det sæson-0-produktionsleddet | Ved samme sweep som `base_value` og ved rytteroprettelse |
| `salary` | Faktisk lønudgift på en kontrakt | **Frosset ved signering** (#1309). Rører sig ALDRIG af at `market_value` eller CPV ændrer sig bagefter — kun ved ny signering/forlængelse |

**Fælden:** en ændring af rytterens `market_value` (fx et søndags-sweep) flytter **ingen** eksisterende løn. Og en formel der bruger `market_value` som løngrundlag (§2) er en anden beslutning end en der bruger CPV — to specs i denne fil foreslår det første, koden gør det andet (se §2).

**Anden fælde: koden bruger ofte en FROSSET version af et tal, ikke den friske model.** To eksempler, begge ejer-besluttede, ingen af dem midlertidige fejl:
- `riders.valuation_type` er en **frosset snapshot** af `primary_type` fra før 4/8-reklassificeringen (#3345, ejer-beslutning 4/8). Værdimodellen læser `valuation_type ?? primary_type`, ALDRIG live `primary_type` alene — reklassificering af en rytters type flytter altså ikke hans værdi.
- NPV-vækstraterne i karriereprojektionen er frosset til en gammel tabel (`FROZEN_NPV_RATE_BY_POTENTIAL`, `backend/lib/riderCareerNpv.js`, ejer-beslutning 16/8) — uafhængigt af hvad den LIVE progressions-motor (træning/aldring) bruger. Begge frysninger findes for at et enkelt motor-skridt ikke skulle flytte hele populationens formue uden ejer-godkendelse; begge fjernes samlet ved det planlagte refit (#3750/#3449/#3353), ikke hver for sig.

---

## 1. Rytterværdi (`market_value`)

| Regel | Kilde/kode | Låst | Status |
|---|---|---|---|
| `market_value = COALESCE(base_value,1000)`, DB GENERATED | `database/schema.sql` (`riders.market_value`) | #1101, 10/6 · ændret ved #2594-cutover | Live. **Rettet 20/9 (#5443):** dokumentet sagde tidligere `+ prize_earnings_bonus`; det er ikke længere sandt i prod. Bonussen røg ud af den genererede kolonne ved v4-cutoveren (#2594), fordi v4 prissætter forventede præmier selv og bonussen dermed dobbelt-talte |
| `base_value` skrives af backfill/value-sweep/progression fra den valgte værdimodel (`riderCareerNpv.js`) | `docs/GAME_INVARIANTS.md` | — | Live |
| `prize_earnings_bonus` = 3-sæsons-vindue af præmieindtjening, ÉN fast divisor (3) uanset hvor mange sæsoner der findes | `economyEngine.updateRiderValues` | ejer 8/6 (#1155) | Kolonnen **vedligeholdes** ved præmie-udbetaling, men indgår **ikke** i `market_value` (se rækken ovenfor). Den er i dag et rent regnskabstal |
| — genberegnes ved **præmie-udbetaling** (`paySeasonPrizesToDate`) | `backend/lib/prizePayoutEngine.js` | R3 #895 | **Live, ubetinget** |
| — genberegnes ved **sæson-slut** | `economyEngine.processTeamSeasonEnd` | flag `SEASON_VALUE_RECALC_ENABLED` | **PT `false`** (#1155, 8/6) — se §10.1 |
| Hvilken værdimodel `base_value` (PRISEN) regnes med | app_config-nøgle `rider_valuation_model` (`riderValuationModelSelect.js`) | #5443, ejer 20/9 | `v4` = modellen der har kørt siden cutover. `v5` = den nye (se §1.1). Læses ved hver værdi-kørsel. Visninger falder tilbage til `v4` ved en læsefejl; kørsler der skriver, stopper ved læsefejl og ukendt modelnavn (#9003) |
| Hvilken værdimodel `current_production_value` (LØNGRUNDLAGET) regnes med | app_config-nøgle `rider_production_value_model` (samme modul) | #5443 ejer-beslutning 2, 20/9 aften | **Egen nøgle, seedet `v4`.** Prisen og løngrundlaget vælger model hver for sig — se §2 |
| `valuation_type` frosset snapshot af `primary_type` | `riderValuation.js`, `riderCareerNpv.js` | #3345, ejer 4/8 | Live **under v4**. Indgår ikke i v5's beregning (se §1.1). Kolonnen droppes først i en senere, ejer-gatet migration |
| NPV-vækstrater frosset (trin 7) | `riderCareerNpv.js` (`FROZEN_NPV_RATE_BY_POTENTIAL`) | ejer 16/8 | Live, undgår median −12 % shock |
| Søndags-marked-sweep (blander model + observerede handler) | `marketValueSundaySweep.js` + `marketValueModelV1.json` | app_config-flag `market_value_sweep_enabled` | **FJERNET 15/10 (#6642).** Afløst af værdimodel v6 (#4449 lukket 12/10); koden er slettet. Den kørte aldrig (flag `off`, vægt 0, tom log). app_config-rækkerne og log-tabellen står tilbage, sletning er ejer-gated. Se §9 |
| Kadence: værdier genberegnes KUN søndag, kl. 14:00 dansk tid (`SUNDAY_VALUE_FROM_HOUR`) | `sundayValueSweep.js`, `economyConstants.js`, `wallClockScheduler.js` | ejer 18/10 (#6858): kl. 14:00 bekræftet; ejer 28/9 (#5842): ét fast tidspunkt kl. 14-20, aldrig om morgenen; tidligere kl. 06 (ejer 30/8, #4419); søndags-kadencen selv: ejer 6/8 (#3448) | Planlagt efter dansk vægur (#6858): præcis 14:00, genforsøg hver hele time til midnat. På skiftedagen kører søndagen først efter det fuldførte skifte. Se §9 |

### 1.1 Værdimodel v5 — værdien regnes på de samme evner som ratingen (#5443, ejer 20/9)

**Klassementsopskriften (#9006), slukket:** Er kontakten i `backend/lib/weights/gcRatingSwitch9006.ts` tændt, bruger V6 den nye klassementsopskrift ved genberegning af grundværdien. Slukket er opskriften som før ([runbook](runbooks/9006-klassementsrating.md)). Grundværdien og cachen for bedste rolle følger søndagskørslen. Visninger med komplette evner regner straks med den nye opskrift, så cachebaseret sortering og visning kan afvige indtil cachen er opdateret. Løngrundlaget følger fortsat sin egen model: v4 bruger ikke opskriften, men `level1` (#9003, §2.1) gør. Er begge tændt, flytter kontakten også løngrundlaget og dermed lønnen i nye aftaler, aldrig i løbende kontrakter.

**Ejer-beslutninger 22/9 (#5443 + #5435), designretning, ikke godkendt til build:** Typen skal ikke sætte prisen. Grundværdien skal bygge på evner og forventet præstation, inklusive hjælperbidrag uden dobbelttælling, under fælles løbs- og udviklingsvilkår. Den nye v4-løbsmotor bruges hvor muligt; en typefri prognose for fremtidige evner hører kun til værdiberegningen og ændrer ikke faktisk træning. Potentiale bevares indtil den særskilt validerede overgang til træningsscore. Et særskilt fast elitegulv er fravalgt i den nye model. Ratingen på kortet viser fortsat bedste rolle nu, mens badget viser naturlig rolle; værdi og visning skiftes koordineret.

**Markedet er med fra første aktivering og får større indflydelse over tid.** Fælles markedsestimat og lokale forskelle er valgt, men dette ophæver ikke i sig selv den eksisterende ramme i §9.2: simuleringen forankrer først krone-niveauet, markedet påvirker relativ prissætning. Hverken en historisk sum eller dagens samlede rytterværdi er godkendt kalibreringsmål. Nye vægte og den konkrete beregning kræver målinger og ejerens godkendelse. Samlet ændringsforslag og kilder: [ability-market-valuation-proposal](superpowers/specs/2026-09-22-ability-market-valuation-proposal.md).

Tabellen nedenfor beskriver den eksisterende v5-beregning, ikke det valgte slutdesign. Det gamle best-role-re-fit er diagnostik og må ikke fortsættes som løsningen. Ingen modelkontakt eller produktion er ændret af designvalgene.

**Datakontrakt (1a):** `riders.best_role` og `best_role_rating` caches af `riderValueRefresh.js` fra maksimum af de afrundede `displayRecipes`-ratings. Ved lighed vælges rytterens naturlige rolle (`primary_type`), så `secondary_type`, og først derefter første rolle i opskrifternes faste rækkefølge (#7560; kun etiketten, aldrig tallet, og samme regel i frontendens `riderBestRole`); ingen brugbare evner giver NULL, mens nul er en gyldig rating. Naturlig identitet, priser og løngrundlag bruger fortsat deres eksisterende input. Cachen følger den eksisterende refresh-kadence i §9.1, ikke en ny natlig værdikørsel. Rolleændringer alene skriver kun de to cachefelter. Den ekstraordinære kørsels backup/rollback medtager dem også.

Migration: `database/2026-09-22-5443-best-role-data.sql`, nullable kolonner uden populationsskrivning. Den skal være anvendt før næste refresh. `backend/scripts/dev/bestRoleBackfill5443.mjs` beregner et read-only backfill-forslag, også før migrationen; `--compare-stored` sammenligner efter migrationen. `--out=<fil.json>` gemmer kun under gitignoreret `balance-internals/`. Scriptet har ingen apply-sti. `backend/scripts/dev/bestRoleRefresh9006.mjs` kan skrive de to cachefelter lige efter en ændring af opskrifterne (tørkørsel er standard, `--apply` kræver `--backup=`; det nægter, når kontakten er slukket, og til både server og side er udgivet med den tændt); værdierne venter stadig til søndag. Visning og `ratingGolden.5321.json` ændres først i det senere ejer-godkendte skift.

**Problemet den løser.** Værdimodellen havde sin egen vægttabel, adskilt fra den opskrift rytterens rating er bygget af. For flere roller betød det at prisen kun bevægede sig når én bestemt evne bevægede sig, mens rating-tallet spilleren så var bygget af flere. Oveni lå to midlertidige frysninger fra august: en frossen `valuation_type` (#3345) og en type-dæmpning (#4000). Nettoresultatet var ryttere hvis værdi kunne stå stille mens rytteren udviklede sig i sin egen rolle — meldt af spillerne i #5416.

**Hvad v5 ændrer, kvalitativt** (tal og fordelinger ligger i `balance-internals/`, ikke her):

| # | Ændring | Kode |
|---|---|---|
| 1 | Værdien læser rollens evner med **rating-tallets egen opskrift** — ét regnestykke, én tabel, så de to tal ikke kan skride fra hinanden | `weights/displayRecipes.js` (`roleOutputRaw`), model-felt `weights_source` |
| 2 | Den frosne `valuation_type` indgår **ikke**; rytterens faktiske primær-type bruges | model-felt `type_source` |
| 3 | Type-dæmpningen (#4000) er **ude** — den rettede en skæv stikprøve der ikke findes efter re-fittet | model-felt `type_dampening` |
| 4 | Koefficienter og skala er **genfittet** mod den nuværende typefordeling | `riderValuationModelV5.json` |
| 5 | `FROZEN_NPV_RATE_BY_POTENTIAL` **bliver stående** (uændret) | `riderCareerNpv.js` |

**Punkt 5 er en bevidst beslutning, ikke en forglemmelse.** Karriere-fremskrivningens hældning styres i dag af det skjulte potentiale gennem en frossen rate-tabel. Målt 20/9 er det en **modelfejl at fjerne den alene**: den undervurderer unge ryttere markant. Tabellen afløses først når træningsscoren kan bære fremskrivningen (#4851, #2798) — planlagt midt i S4, og den kræver score-historik for hele bestanden.

**Aktivering er ejerens ene skridt.** Modellen ligger klar i repoet, men app_config-nøglen `rider_valuation_model` seedes `v4`, og visninger falder tilbage til `v4` ved en læsefejl, mens kørsler der skriver, stopper. En merge flytter derfor ingen værdi. Tørkørsel mod hele populationen: `backend/scripts/dev/valuationV5DryRun5443.mjs` (read-only, skriver kun lokalt).

**Rækkefølge ved tænding** (hard regel, jf. §9.1): når nøglen er flippet, regner **også den førstkommende søndagskørsel** med v5 — nøglen læses pr. kørsel. Ejer-beslutning 3 (20/9 aften) gjorde selve begivenheden til én **ekstraordinær kørsel uden for søndagen**, med ejerens ordrette "kør" og spillerbeskeden ude først. Hele rækkefølgen, låsene og rollback-vejen: [`docs/runbooks/5443-ekstraordinaer-vaerdikoersel.md`](runbooks/5443-ekstraordinaer-vaerdikoersel.md). Søndags-pipelinen er uændret: værdi-refresh (markedsblendet er fjernet, #6642).

**Alle produktions-læsere går gennem ÉN kontakt.** `riderValuationModelSelect.js` er det eneste sted i `backend/lib` og `backend/routes` der kender model-filerne. Søndagskørslen, backfill/heal-stien og startruppens cap-gate læser nøglen pr. kørsel (sæson-transitionen læser den ikke længere, den regner ingen værdi, #5842); api.js's læse-flader (rytterkort, værdi-trend, scouting, admin-preview) bruger en kort cache. Vagt: `valuationModelReaders.test.js` fejler hvis en fil uden for modulet indlæser en model-JSON direkte. Det hul kostede tre oversete læsere i første omgang (#5443, 20/9 aften).

---

**Startpris-loft på auktion** (`backend/lib/auctionRules.js`, `getAuctionStartPriceIssue`): egen rytter må udbydes for **maks 1× `market_value`**; bank/AI-ryttere skal udbydes for **mindst 1× `market_value`**. Ingen ejer-lås-dato fundet i koden for netop denne grænse. Kritiseret hårdt i kilde-dokumentet §3.1 (spærrer markedet fra at sige "denne rytter er mere værd") — forslaget om 5×-loft + 2-budgiver-krav + bank-reserve på 25 % er **ikke implementeret**, kun anbefalet.

---

## 2. Løn

**Formlen der rent faktisk kører (#3989, ejer-beslutning 20/8), verificeret i `backend/lib/economyConstants.js` + `contractSeed.js`:**

| Regel | Værdi | Fil |
|---|---|---|
| Løngrundlag | `current_production_value` (CPV), IKKE `market_value` | `contractSeed.computeFrozenSalary` |
| Hvilken model CPV regnes af | `rider_production_value_model`, seedet `v4`. `level1` vælges først efter ejerens godkendelse | `riderValuationModelSelect.js` |
| Sats | `SALARY_RATE_PRODUCTION = 0.35`, ét globalt tal | `economyConstants.js` |
| Divisions-skalering | **Ingen** — bevidst fjernet 20/8 (den gamle per-division-sats gjorde samme rytter dobbelt så dyr i D2 som D3) | samme fil |
| Gulv | 1 (aldrig 0) | `computeFrozenSalary` |
| Loft | Intet | — |
| Frysning | Ved signering/erhvervelse (auktion, transfer, akademi-promote, seed); rører sig ikke før forlængelse | #1309 |
| Fri agent (visning) | Samme formel som ved køb, kun UI-estimat, når `salary` er NULL, eller når kontrakten er udløbet (`contract_end_season` før den aktive sæson) eller mangler et slut. Løber kontrakten stadig, vises den gemte løn | `isSalaryEstimate` + `getRiderSalary` i frontend `marketValues.js`; søgningens filter og sortering: `salaryBranches` i `salaryFilter.js` (parity-test `salaryRateParity.test.js`). Samme regel som `contractRanOut` i backend `auctionSeasonChange8875.ts` |
| Undtagelser i visningen | En stoppet rytter beholder sin gemte løn. Er sæsonen ukendt, eller har siden ikke hentet `team_id` og `contract_end_season`, vises den gemte løn | `isSalaryEstimate` |
| Akademi/ungdom | **Samme `computeFrozenSalary`-formel som senior** siden #3989 (verificeret: `academyIntake.js`, `academyTransfer.js` importerer `computeFrozenSalary`, ikke `ACADEMY.SALARY_RATE`) | — |

**Fælles kontraktloft (#7138, ejer 23/10 + 26/11, valg A).** Enhver ny kontrakt løber
højst til udgangen af indeværende sæson + 1 (`maxAllowedContractEndSeason`, gulv S6),
uanset vej: starttrup, ungdomsauktion, akademioptag og -nedrykning, køb, bytte,
auto-køb, admin-flyt og seed (`cappedContractTerm` i `contractSeed.js`). Hver vej beder om
sin egen længde, men slutsæsonen klippes til loftet, og `contract_length` følger med.
Forlængelse har samme loft (#7187). Eksisterende kontrakter røres ikke og arves uændret.

**Sæsonpausen (#5847, #7138 ejer 26/11).** Når den forrige sæson er afsluttet og den
næste ikke er startet, tæller den **kommende** sæson som indeværende for kontrakter og
fyringsgebyr: aktiv → første `upcoming` → seneste `completed` + 1
(`resolveContractSeasonNumber`; ved kortvarigt to aktive sæsoner tages den nyeste).
Gælder auktion, handel, bytte, akademi, trupflyt, auto-køb, admin-flyt, starttrup,
forlængelse og fyringsgebyr; aldrig sæson 1. Finanspostens `season_id` er stadig kun
den faktisk aktive sæson og kan være NULL i pausen.

**Separat lønmodel (#5443, ejer 20/9).** `rider_production_value_model` styrer
grundlaget for ny signering og forlængelse. Prisen følger
`rider_valuation_model`. `valuationWageModelSplit.test.js` dækker at v4-løngrundlaget
er bit-identisk, når prisen skifter til v5 på samme fixture-population.

### 2.1 Løn efter bedste rolle (#9003, ejer 31/12/2026)

`level1` bruger rytterens højeste uafrundede rolletal fra kortets
`weights/displayRecipes.js`. Evnerne alene bestemmer lønkravet på tværs af typer,
aldre og potentiale. Det sædvanlige løngrundlag og den fælles kontraktberegning
bruges også her. Den afrundede løn omsættes til et heltalsgrundlag, så
`computeFrozenSalary` giver præcis det samme beløb ved signering og forlængelse.
Ryttere uden beregnelige evner følger de eksisterende spring-over- og fallback-regler.
Løbende kontrakter, også i akademiet, beholder den aftalte løn under værdikørsel,
backfill og tilbagevej.

`app_config.rider_production_value_model` vælger modellen.
`private_config.rider_production_value_level1_params` indeholder den private
løntabel. Koden slår kun op i den.
Skrivende kald genlæser tallene før kørsel. Ejerens forhåndsvisning følger
den fælles korte cache for private indstillinger. Et ugyldigt eller manglende
level1-grundlag stopper skrivning af løngrundlag og oprettelse af ryttere.
Søndagens job kan stadig publicere priser og alarmerer, når det springer løn over.
Jobbet publicerer de beregnede felter og markerer dagen færdig i én transaktion.

**Tænding:** Skift nøglen søndag lige før kl. 14 dansk tid på en søndag,
hvor sæsonskiftet ikke blokerer kørslen. Oprettelse læser modellen straks,
mens eksisterende ryttere får grundlaget ved publicering. Vent med oprettelse,
signeringer og forlængelser i skiftevinduet. Se
[tændingsopskriften for #9003](runbooks/9003-loen-efter-niveau.md).

**To ting der IKKE længere er lønformlen, selvom de står andre steder:**
- `SALARY_RATE = 0.067 × market_value` (den gamle formel) er stadig i `economyConstants.js`, men markeret i kodens egen kommentar som **"kun reference/legacy"**. `ACADEMY.SALARY_RATE` peger stadig på den, men er ubrugt af den faktiske akademi-signering (se test-kommentar i `academyTransfer.test.js`: "ikke længere ACADEMY.SALARY_RATE").
- `loen = A × (market_value/100.000)^eksponent` (#3393-formlen fra begge 14/8-specs, med `market_value` som grundlag) blev **eksplicit afvist** 20/8: kommentaren i `economyConstants.js` viser at den formel genindfører præcis den alders-/evne-inversion løn-decouplingen (#2428, juli) skulle fjerne, målt på konkrete eksempler. **#3393 står parkeret.**

Begge 14/8-specs (`vaerdi-og-loen-fundament-design.md` §5, `oekonomi-designkritik.md` §5.5) foreslår altså en lønformel der **ikke er den der kører**. De er historisk kontekst for hvorfor #3989 blev besluttet, ikke en beskrivelse af nutiden.

---

## 3. Sponsor, upkeep, gæld, præmie

**Køb og salg med gæld (#9670).** Gæld over loftet og tidligere nødlån, også gentagne,
må ikke alene forhindre et køb (ejer 21/12) eller et salg, hverken på auktion eller
transferlisten, eller et bytte (ejer 23/12). Bundne midler tæller fortsat ikke som fri dækning.
Gæld, afdrag, tvangssalg og spærringen for nye lån består.
Se [markedsreglerne §11.5](TRANSFER_MARKET_RULES.md#115-gæld-og-pause).

**Udækket løn, uden nødlån (#9670, ejer 23/12 og 24/12).** Kan et hold ikke betale lønnen ved
sæsonstart, får det intet lån. Saldoen går under nul, holdet betaler 10 % i rente af det, der
mangler efter lønnen, og det kan ikke købe ryttere, før saldoen er over nul. Udækket løn spærrer
aldrig et hold; det gør kun gæld over loftet. Reglen følger ingen kontakt. Renten tages én gang og
måles før de senere træk (akademi, drift, faciliteter, stab): er et af dem bogført, har en stoppet
kørsel været forbi renten, og en genkørsel tager den ikke igen. Gamle nødlån (`loan_type = 'emergency'`)
løber videre med rente og kan betales tilbage. `teams.emergency_loan_streak` og databasefunktionen
`create_emergency_loan_atomic` bruges ikke længere og ligger, til de fjernes i en egen migration.

**Genoptaget sæsonstart (#9566).** Ved gældskontrollen tæller tidligere sæsoners
renter med. Den aktuelle sæsons bogførte rente holdes udenfor, også når en
tidligere kørsel har bogført den eller et automatisk afdrag har indfriet lånet.
Rapporten tæller kun nye renteposteringer. Efter et afbrudt tvangssalg fortsætter
afdragene fra de bogførte salgs- og afdragsbilag. Den oprindelige afgørelse og
den tilhørende gældsbesked bevares ved genoptagelse. En genkørsel må aldrig
medføre endnu et salg, afdrag eller en ekstra besked for samme hændelse.

Pengene fra et tvangssalg går direkte til lånene, ældste først (ejer 10/7, #2303),
også når lønnen har bragt kassen i minus. Kassen bliver ikke lavere, end den var
før salget. Et afdrag fra manageren kræver stadig dækning.

Kendt afgrænsning ved et stop midt i et tvangssalg: betaler manageren selv ned
under loftet, før kørslen genoptages, falder bruddet væk, og salget gøres ikke
færdigt, og salgsbeskeden sendes ikke. Optager manageren et nyt lån, mens salget er
stoppet, kan resten af salgets penge gå til det. Stopper samme sæsonstart to gange,
anden gang lige efter en rytter er flyttet, afdrages hans beløb ikke, og der kan blive
solgt én rytter for meget. Kommer en krediteret, men ikke flyttet rytter i etapeløb
under stoppet, sælges en anden i stedet, og en senere genkørsel kan standse med
"Incomplete forced sale history".

**Præmieberettigelse (ejer præciseret 9/9, #4753/#5066):** AI- og bank-hold modtager
ingen kontant præmie, heller ikke når `race_results.team_id` er udfyldt. `prizePayoutEngine`
filtrerer dem før balance-RPC'en. Løb med kun ikke-berettigede resultater afsluttes som
afregnet uden pengeoverførsel. Historiske finansposteringer og resultater ændres ikke;
rytterens præmiebaserede værdi følger fortsat GAME_INVARIANTS. Lokalt verificeret i PR'en;
prod har historiske AI-udbetalinger, så tidligere tekst om ingen udbetaling var ikke håndhævet.

> **Sponsoren har fået sit eget SSOT-dokument 29/8: [`SPONSOR_RULES.md`](SPONSOR_RULES.md).** Kontrakternes
> tilstandsmaskine, de fem arketyper, divisions-tillægget (ejer-besluttet 29/8) og de seks op-/nedryknings-tilfælde
> står dér, ikke her. Dette afsnit dækker kun konstanterne.
>
**Upkeep pr. seniorløbsdag (#4385, ejer-beslutning 26/9, fire låste valg).** Bag app_config-flaget
`upkeep_per_race_day` (default `off`; `beta` læses som `off`; fail-safe `off`). Flippes af ejeren FØR
sæsonskiftets "Udfør sæsonskifte", ellers har holdene allerede betalt det flade beløb for sæsonen.

| Regel | Med flaget `on` |
|---|---|
| Sats | `UPKEEP_PER_RACE_DAY_BY_DIVISION` i `economyConstants.js`. Samme sæsonsum som `UPKEEP_BY_DIVISION`, spredt over divisionens reference-antal løbsdage (`UPKEEP_REFERENCE_RACE_DAYS_BY_DIVISION`). Ingen skjult prisstigning. D4 er gratis. |
| Hvilke løb | Kun seniorløb (`races.squad` null eller `senior`). U23-/juniorløb er gratis. Parkerede hold kører ingen løb og betaler intet. |
| Hvilke dage | En løbsdag = én etape. Den koster kun når holdet har mindst én rytter til start: en `stage`-række i `race_results` for etapen (etapeløb) eller en `gc`-række (endagsløb, som ikke har `stage`-rækker). |
| Hvornår | Ved løbets afregning i auto-prize-sweepen, samme tick som præmien og sponsorens løbsdags-indtægt (`upkeepPerRaceDay.chargeRaceDayTravelStaffToDate`). Intet nyt dagligt job. |
| Bogføring | Én `finance_transactions`-linje pr. hold pr. løbsdag, type `travel_staff`, reason `race_day_travel_staff`, label "Travel & staff" / "Rejse og personale". Idempotent på `travel_staff:<race>:<etape>:<hold>`. |
| Sæsonstart | `processTeamSeasonPayroll` trækker INTET fladt upkeep og skriver ingen `upkeep`-post. |
| Dobbelt-træk-vagt | Et hold der allerede har en `upkeep`-post i sæsonen (flip midt i sæsonen), trækkes ikke pr. løbsdag. |
| Prognose | `projected_upkeep` = sats × løbsdage (reference-antallet, da næste sæsons kalender ikke findes endnu); `projected_upkeep_at_season_start` = 0, og sæsonskifte-kvitteringen viser derfor ingen upkeep-linje. |

Med flaget `off` er alt som før: fladt `UPKEEP_BY_DIVISION` ved sæsonstart. `UPKEEP_BY_DIVISION` bliver
som sæsonsum-reference (compressPyramid, scorecards, flag-off-stien).

**Ingen upkeep, akademi-drift eller facilitets-upkeep (#6936, ejer-beslutning 20/10, låst, ingen kompensation).**
Bag app_config-flaget `economy_no_upkeep_v1` (`backend/lib/economyNoUpkeepFlag.ts`; default `off`; `beta`
læses som `off`; fail-safe `off`). Gælder fra og med sæsonskiftet til sæson 5.

| Regel | Med flaget `on` |
|---|---|
| Forrang | Overstyrer BEGGE upkeep-modeller: hverken fladt sæsonstart-upkeep (`upkeep`) eller rejse og personale pr. seniorløbsdag (`travel_staff`) trækkes, uanset `upkeep_per_race_day`. |
| Sæsonstart | `processTeamSeasonPayroll` springer trin 4 (akademi-drift), trin 5 (upkeep) og trin 6a (facilitets-upkeep) over. Trin 7 (stabsløn), rytterløn og renter er uændrede. |
| Løbsdage | `chargeRaceDayTravelStaffToDate` returnerer `skipped: "no_upkeep"` og trækker intet. |
| Ikke omfattet | Facilitetskøb (`facility_purchase`), scout-rejser (`scout_travel`), rytter- og stabsløn. |
| Prognose og flader | `computeFinanceForecast`/`computeMultiSeasonForecast` (`noUpkeep`) regner de tre som 0 og sætter `inputs.no_upkeep`; prognose-kortet viser "—" i næste sæsons kolonne, sæsonskifte-kvitteringen udelader trinnene, Klub-siden skjuler drift (`seasonCost.upkeepCharged=false`), admin-previewet viser upkeep 0. Historiske posteringer og sæsonrapporten er uændrede. |
| Tænding | Claude på ejer-go, EFTER at sæsonens sidste seniorløb er afregnet og FØR "Udfør sæsonskifte" (12c). |
| Rollback | Bør ske ved et sæsonskifte. Slås flaget fra midt i en sæson, trækker næste afregning rejse og personale for alle sæsonens afsluttede seniorløbsdage på én gang (nøglerne findes ikke). |

Disse konstanter bor i `backend/lib/economyConstants.js` og er dokumenteret i `docs/GAME_INVARIANTS.md` — **denne fil duplikerer dem ikke**. To afvigelser fundet ved verifikation 25/8, begge nyere end GAME_INVARIANTS' tekst:

| Konstant | GAME_INVARIANTS.md siger | Kode siger i dag |
|---|---|---|
| `UPKEEP_BY_DIVISION` | `{1: 440_000, 2: 140_000, 3: 40_000}` | `{1: 220_000, 2: 70_000, 3: 20_000, 4: 0}` — halveret ejer-beslutning 23/8 |
| Akademi-lønprocent på `/rules`+`/help` | (ikke nævnt) | `rulesNumbers.js: academySalaryPct = 6.7` — viser den GAMLE 0,067-sats, ikke den reelle CPV×0,35-formel (§2) |

`SPONSOR_INCOME_BY_DIVISION`, `PRIZE_PER_POINT`, `DEBT_CEILING_BY_DIVISION`, `INITIAL_BALANCE` og `STAR_RIDER_MARKET_VALUE` stemmer overens mellem kode og GAME_INVARIANTS.md — verificeret, ingen afvigelse fundet.

---

## 4. Auktion og marked

| Mekanik | Status | Fil |
|---|---|---|
| Egen-rytter-loft 1×, bank/AI-gulv 1× | Live | `auctionRules.js` |
| Fair-play prisbånd (gulv+loft på spiller-til-spiller-handler) | Kode live, **konfig deaktiveret som default** (`floor_pct=0, cap_multiple=null`) — kræver ejeren sætter tal i `app_config` | `transferPriceBand.js`, #3133 |
| Søndags-markedssweep (marked blandet ind i modelværdi) | **Fjernet 15/10 (#6642)**, afløst af v6; kørte aldrig | (slettet) app_config `market_value_sweep_enabled` står tilbage som `off` |
| Bank-reserve 25 % i stedet for dikteret gulv | **Kun forslag** (designkritik §5.3b) | ikke implementeret |
| 23 spiller-til-spiller-handler nogensinde konkurrenceprissat (målt 14/8) | Historisk måling, ikke en løbende metrik | designkritik §3.1 |

`app_config`-nøgler fundet ved grep der styrer økonomi (ingen prod-værdier læst eller gengivet her): `market_value_sweep_enabled`, `market_value_global_weight`, `market_value_weekly_cap`, `transfer_price_floor_pct`, `transfer_price_cap_multiple`, `wage_deduction_mode`, `board_mandate_model_enabled`, `academy_enabled`.

---

## 5. Kontraktudløb (design besluttet 23/8, IKKE implementeret)

`docs/superpowers/specs/2026-08-23-kontraktudloeb-tvangsauktion-design.md` beskriver en tvangsauktion ved kontraktudløb (sælger krediteres, K1-K15). **Verificeret i kode 25/8: den kører ikke.** Live er stadig den tavse frigivelse:

| Regel | Live adfærd | Fil |
|---|---|---|
| Kontrakt udløber | `team_id`, `salary`, kontraktfelter nulstilles, **ingen kreditering** til den tidligere ejer | `contractExpiryRelease.js` (#2744) |
| Midt i et etapeløb (#9258) | Han beholder hold og kontraktfelter, til løbet er slut, og frigives så én gang. Den nye sæsons løn trækkes ikke, han tvangssælges ikke, og kontrakten kan ikke forlænges imens | `stageRaceTransferDefer.js` |
| Solgt eller byttet og venter på holdskiftet (#9258) | Handlen leveres efter løbet, og sælgeren får pengene én gang. Kontrakten følger uændret med, så han frigives først ved næste skifte, nu hos køberen. Stopper han karrieren, kan han ikke leveres: køberen får pengene tilbage én gang. Er den ene rytter i et bytte allerede flyttet, afgøres et låst kontantbeløb af admin (#6181) | `contractExpiryRelease.js`, `stageRaceTransferDefer.js` |
| Rækkefølge (bevares i BEGGE modeller) | Kontraktudløb kører FØR payroll — man betaler aldrig løn for en rytter man har mistet | `seasonTransition.js` fase 5c før 6 |
| `wage_deduction_mode` | `season_upfront` (default) — `daily` findes i kode men flip er gated til en sæsongrænse | `wageDeductionConfig.js`, #2840 |

`contractExpiryAuction.js` (modulet designet i spec'en) **findes ikke i repoet**. Design ≠ implementering her.

---

## 6. Bestyrelsens økonomiske dele (Mandat-modellen)

> **Bestyrelsen har fået sit eget SSOT-dokument 29/8: [`BOARD_RULES.md`](BOARD_RULES.md)** — inkl.
> adskillelses-kontrakten mellem bestyrelse og sponsor (§5), som er forudsætningen for
> [#4265](https://github.com/NicolaiDolmer/CyclingZone/issues/4265). Tabellen herunder er stadig gyldig,
> men den fulde ansvarsfordeling og konsekvens-lagenes tærskler står dér.
>
> **Verificeret 29/8 (var åbent i §6's sidste linje):** `board_mandate_model_enabled = 'off'` i prod
> siden 17/8 12:35. Migrationen kørte alligevel 23/8, og skyggetabellerne har ikke været opdateret siden.

Kun de dele af `2026-08-07-board-mandate-rework-design.md` der rører penge:

| Regel | Beslutning | Kilde |
|---|---|---|
| Mål-bonus/straf-valuta | **Kun tillid (confidence)**, ingen ny pengestrøm | ejer 7/8, §3.1 |
| Penge-effekt af bestyrelsen | Forbliver i lag 6-bonustilbud + `MAX_BOARD_MODIFIER = 1.20` på sponsor-loftet — uændret mekanik, se `docs/GAME_INVARIANTS.md` | ejer 7/8 |
| Sponsor-vækstmål | Re-pointes til `sponsor_contracts`-udbetalinger, ALDRIG det døde felt `teams.sponsor_income` | ejer 7/8, #3494 |
| Kill-switch | `board_mandate_model_enabled` i `app_config`, default OFF = gammel 3-tals-model er sandheden | `boardMandateFlag.js`, #3514 |

Om flaget faktisk står `true` i prod pr. 25/8 er **ikke verificeret** i denne opgave (ingen `app_config`-værdilæsning).

---

## 7. Hvad der håndhæver hvad

| Niveau | Hvad det fanger | Hvor |
|---|---|---|
| DB-constraint / GENERATED-kolonne | `market_value` kan ikke afvige fra `base_value + prize_earnings_bonus` | `database/2026-06-10-value-cutover-base-value.sql` |
| Frontend/backend paritets-test | Løn-satsen kan ikke drifte mellem de to codebaser | `frontend/src/lib/salaryRateParity.test.js` (bygget 31/8, #4479 — tabellen lovede den fra #3989 og frem, men filen fandtes ikke) |
| /rules- og /help-tallenes drift-guard | Player-facing lønprocent er pinnet til `SALARY_RATE_PRODUCTION`, altså den konstant der faktisk fryser kontrakten | `frontend/src/lib/rulesNumbers.test.js` (#4479 repinnede den fra legacy-`SALARY_RATE`) |
| Løftede-vagter-guard | Ingen SSOT-doc eller kodekommentar må navngive en testfil der ikke findes | `backend/lib/promisedTestFilesExist.test.js` (#4479) |
| Route-gate | Auktions-startpris uden for [gulv,loft] afvises | `auctionRules.getAuctionStartPriceIssue` |
| Fail-safe app_config-læsning | DB-fejl på et økonomi-flag falder ALTID til den nuværende, ikke en ny, adfærd | `wageDeductionConfig.js`, `transferPriceBand.js` — samme mønster i begge (`marketValueSweepConfig.js` blev slettet 15/10, #6642) |
| Simulér-før-ship-harness | Ingen løn-/værdiændring ships uden dry-run scorecard mod ægte population | `salaryDecouplingScorecard.js`-mønsteret, gentaget for hver økonomi-ændring siden |
| v4-scorecardets sum-kontinuitet (#5445) | Median-drift-gaten (skala-kontinuitet) fangede IKKE at kandidat-modeller kunne flytte den **samlede** rytterværdi (Σ base_value) på menneskehold voldsomt op eller ned og stadig bestå alle gates (se #5443 for den målte evidens). Scorecardet har nu to ekstra hårde gates: Σ base_value før/efter (menneskehold + hele populationen, rapporteret hver for sig) og top-1 %-elite-andel af Σ (kontrol for omfordeling). Båndets bredde er en PARAMETER (`DEFAULT_SUM_DRIFT_PCT`), ikke fastlåst — ejer-beslutning ligesom pengemængde-båndet i §9 | `backend/lib/valuationV4Scorecard.js` (`sumContinuityGate`, `eliteShareGate`) |
| ~~Intet i dag~~ | ~~Der findes **ingen** CI/prod-invariant der fanger at et player-facing tal (fx `academySalaryPct`) driver fra den formel der faktisk kører~~ — **lukket 31/8 (#4479)** for løn-tallene: `salaryRatePct` og `academySalaryPct` er nu pinnet til `SALARY_RATE_PRODUCTION`. Gapet består stadig for de player-facing tal der slet ikke ligger i `RULES_NUMBERS` | `rulesNumbers.test.js` |

---

## 8. Kendte åbne modsigelser

| # | Modsigelse | Hvor |
|---|---|---|
| 1 | `SEASON_VALUE_RECALC_ENABLED = false` — GAME_INVARIANTS.md siger værdier genberegnes ved sæson-slut OG præmie-udbetaling; kun det sidste er sandt i dag | `economyConstants.js:198`, `economyEngine.js:1429` |
| 2 | ~~`/rules` og `/help` viser `academySalaryPct = 6.7` — den formel akademi-signering faktisk bruger siden #3989 er `CPV × 0,35`, ikke `market_value × 0,067`~~ — **lukket 31/8 (#4479):** både `salaryRatePct` og `academySalaryPct` er sat til 35 og pinnet til `SALARY_RATE_PRODUCTION`, og `rules.json` (en+da) siger nu "current production value" / "nuværende produktionsværdi" i stedet for markedsværdi. Rod-årsagen var at drift-guarden pinnede til den døde `SALARY_RATE` og derfor var grøn hele vejen | `rulesNumbers.js`, `academyTransfer.js` |
| 3 | `UPKEEP_BY_DIVISION` i GAME_INVARIANTS.md er den gamle værdi fra før 23/8-halveringen | `economyConstants.js:51` |
| 4 | To 14/8-specs (`vaerdi-og-loen-fundament`, `oekonomi-designkritik`) foreslår hver sin `market_value`-baserede lønformel; ingen af dem er den der endte med at ship'e (#3989 valgte CPV, ikke market_value) | §2 |
| 5 | Egen-rytter-auktionsloftet (1× værdi) findes stadig, selvom designkritikken (§3.1) kalder det roden til at "spillerdrevne værdier" ikke kan opstå — intet ejer-svar fundet i kode eller commits på om 5×-forslaget er accepteret eller afvist | `auctionRules.js` |
| 6 | Kontraktudløb→tvangsauktion er ejer-besluttet 23/8 men ikke bygget; hvornår den lander er ikke i `docs/NOW.md` | §5 |
| 7 | ~~NOW.md's "Værdier/løn"-sektion ikke fundet~~ — **afklaret 25/8:** NOW.md blev omskrevet mens denne fil blev researchet. Sektionen findes som "💰 Værdier/løn S3" og er den skriftlige bekræftelse af nuværende tilstand |
| 8 | ~~Søndags-markedssweepets on/off-status i prod er ikke verificeret~~ , **afklaret 30/8:** flaget står `off`, vægten `0`, og log-tabellen er tom. Sweepen har aldrig kørt i prod. Se §9 | §1, §4, §9 |

---

## 9. Værdiernes kadence + alle åbne værdi-planer

> **Tilføjet 30/8 på ejer-anmodning:** "vi gennemgår alle vores planer, issues mv. angående værdierne, sådan vi sikrer at intet af det planlagte gemmes". Alt herunder er verificeret mod kode + prod 30/8, ikke gættet.

### 9.1 Hvornår rytterværdier flytter sig (udtømmende liste)

| # | Hvad | Hvornår | Kode | Status |
|---|---|---|---|---|
| 1 | **Søndagens værdi-pipeline**: genberegning af `base_value`/CPV/typer for hele populationen (markedsblendet fjernet 15/10, #6642) | Søndag **kl. 14:00** dansk tid (ejer 18/10, #6858; vægur-planlagt, genforsøg hver hele time til midnat, Sentry-crontab `0 14 * * 0`), ét persisteret dato-claim pr. søndag. IKKE gated af træning. **Skiftedagen:** springer over uden at claime dagen, mens sæsonskiftet kører eller ikke er fuldført (sidste løbsdag, afsluttet sæson uden ny aktiv sæson, eller et `started`/`failed`-fase-anker det seneste døgn); kører straks efter det fuldførte skifte: skifte-ruten kalder samme kørsel lige efter et fuldført (ikke dry-run) skifte (`runValuesAfterTransition`, ejer 25/10). Fejler det kald, tager første hele time efter skiftet den (timetikket er sikkerhedsnettet). Samme dato-claim, så højst én skrivning pr. søndag. Bliver skiftet ikke fuldført samme søndag, tager næste søndag opdateringen | `sundayValueSweep.js` (#4419, #5842), skifte-ruten i `routes/api.js` | Live |
| 1a | ~~Sæsonskiftets progression genberegnede `base_value`/CPV for hele populationen~~ | ~~Ved sæsonskiftet~~ | ~~`riderProgressionEngine.developRidersForSeason`~~ | **Fjernet (#5842, ejer 27/9).** Skiftet skriver kun evner, `is_u25` og pension. Payroll og kontraktfornyelser i samme skifte kører før progressionen og læste aldrig den nye værdi |
| 2 | `prize_earnings_bonus` (3-sæsons-vindue) genberegnes | Ved **præmie-udbetaling**, ubetinget, enhver ugedag | `prizePayoutEngine.js` | Live, se §1 |
| 3 | Nye ryttere får `base_value` ved oprettelse | Akademi-intake, startrup-allokering | `academyIntakePull.js`, `starterSquadAllocator.js` | Live (oprettelse, ikke opdatering) |
| 4 | Heal-sweep re-deriverer ryttere med `base_value` NULL | Løbende, kun strandede rækker | `riderDeriveHealSweep` (#1673) | Live |
| 5 | Ejer-kørt engangs-niveaukorrektion | Manuelt script, ejer-gated, aldrig automatisk | `scripts/marketValueLevelCorrectionApply.js` | Kørt 2 gange 23/8, se 9.3 |
| 6 | ~~Manuel "Træn i dag" opdaterede holdets egne rytterværdier med det samme~~ | ~~Enhver ugedag~~ | ~~`POST /api/training/run-today`~~ | **Fjernet 30/8 (#4419)** |
| 7 | Genberegning ved sæson-slut | `SEASON_VALUE_RECALC_ENABLED` | `economyEngine.processTeamSeasonEnd` | **Slukket** (`false`, #1155), se §8 punkt 1 |
| 8 | **Den ekstraordinære værdikørsel ved model-skiftet** — én engangs-undtagelse fra søndagsreglen | Ejer-gatet script, uden for søndagen, ejerens ordrette "kør" | `backend/scripts/riderValueExtraordinaryRun5443.js` + [runbook](runbooks/5443-ekstraordinaer-vaerdikoersel.md) | Bygget, ikke kørt. Ejer-beslutning 3 (#5443, 20/9 aften). Tørkørsel som default; `--apply` kræver bekræftelses-sætning + miljø-ack + at nøglen står på `v5`; backup før skrivning; dagen claimes i `rider_value_sunday_log`; `--rollback` fra backuppen |

**Punkt 6 var reelt et hul i søndags-reglen.** Kaldet stammede fra #1364 (25/7), altså før søndags-kadencen blev besluttet 6/8 (#3448), og blev ikke omfattet af omlægningen. Med ca. 50 manuelle træninger i døgnet betød det at værdier stadig flyttede sig midt i ugen, men kun for de hold der trykkede på knappen.

**Højst én publicering pr. søndag.** Kørslen reserverer dagen i
`rider_value_sunday_log` før beregningen. Ved en fejl frigives dens lås.
Efter et hårdt stop kan et senere timetick overtage en gammel ufærdig
lås. Kun låsens aktuelle ejer må publicere. Rytterændringer, eventuelt
pris-trin og markeringen af den afsluttede dag gemmes samlet.

**Punkt 8 er en undtagelse, ikke en ny kadence.** Søndagsreglen står ved magt. Kørslen kan kun bruges én gang: backup-tabellen skal være tom, og dagen skal kunne claimes i den samme `rider_value_sunday_log` som søndagen bruger — begge dele gør et gentaget kald til en fejl. Den skriver gennem `refreshChangedRiderValues`, altså præcis søndagens egen funktion; der findes ingen formel i scriptet.

**Punkt 1 er bevidst IKKE gated af `daily_training_enabled`** (ejer-beslutning 31/8). Træning og værdiopdatering er to uafhængige systemer: der skal kunne trænes hver dag, og værdier skal opdateres hver søndag — aldrig andre dage — uanset træningens tilstand. Et review foreslog gaten, fordi værdi-refresh'en historisk lå bag trænings-sweepens flag-gate, men den kobling var et artefakt af hvor koden lå, ikke en spilregel. På sigt skal træningsscoren indgå i selve værdiberegningen; det bliver en input-afhængighed i modellen, ikke en gate på om jobbet kører. **Sæsonskiftet er derimod en gate (#5842, ejer 28/9).** Den tidligere regel (31/8) om at `no_active_season` ikke måtte gate, er erstattet: ejeren vil have én værdiskrivning efter det fuldførte skifte, også selvom det koster en uges opdatering, når en søndag falder mellem "Afslut sæson" og et skifte der først kører senere. Reglerne står i §9.1 punkt 1.

### 9.2 Markedsblendet (historik, afløst af værdimodel v6, fjernet 15/10)

**Lovet spillerne** (ejerens Discord-besked 11/8, #the-roadbook): næste værdiopdatering bruger 75 % gammel formel og 25 % ny, derefter gradvist mod 100 % spillerdrevne værdier. Retningen genåbnes ikke; den er bindende forudsætning.

**Bygget** (#3448/#3449, merged 23/8): blend-sweep med support-guard pr. rytter og ugentligt ændringsloft, kill-switch, dato-dedup. `marketValueModelV1.json` var den fittede markedsmodel.

**Fjernet 15/10 (#6642).** Ejeren lukkede #4449 12/10 som afløst af værdimodel v6, så sweepen, dens config, `marketValueModel.js` og V1-artefaktet er slettet. Historikken nedenfor står som dokumentation. app_config-nøglerne og `market_value_sunday_sweep_log` ligger stadig i prod; en migration der sletter dem kræver ejer-go.

**Historik (gælder ikke længere; intet her er et åbent skridt):** Ejer-go 30/8 lød på søndag 6/9 med 15 % global markedsvægt (uændret ugeloft ±25 %, derefter i skridt med scorecard + ejer-go pr. skridt). **Rettet 20/9 (#5443): det flip skete aldrig.** Verificeret read-only mod prod 20/9 — `market_value_sweep_ran = false` for både 6/9, 13/9 og 20/9, og blokkeren fra #4449 (runtime læser V1-artefaktet, ikke den nyere fittede markedsmodel) står stadig. Dokumentet lovede en tilstand der ikke findes; markedet har aldrig flyttet en eneste rytterværdi. #4449 blev lukket 12/10 som afløst af v6; en gen-fittet markedsmodel er ikke planlagt. Tilstand i prod 30/8 (nøglerne står stadig, ubrugte):

| Nøgle | Værdi |
|---|---|
| `market_value_sweep_enabled` | `off` |
| `market_value_global_weight` | `0` |
| `market_value_weekly_cap` | `0.25` |
| `market_value_sunday_sweep_log` | 0 rækker (aldrig kørt) |

**De to målte grunde til at "bare tænde den" ikke er svaret** (begge fra `docs/superpowers/specs/2026-08-14-vaerdi-og-loen-fundament-design.md`, målt mod prod):

1. Markedsmodel v1.1 ramte faktiske handler DÅRLIGERE end den simuleringsbaserede v4 (MAE 38.176 vs. 28.968 CZ$ på tidsbaseret holdout 10/8). Mere marked ville her have betydet mindre præcision. **Rensningen af datagrundlaget hjalp, men vendte det ikke:** v2-artefaktets eget holdout (78 handler, 17/8) giver v4 20.572 CZ$ / 14,5 % MAPE mod markedsmodellens 29.831 / 33,8 %.
2. Der er 128,9 mio. CZ$ i kontanter mod 360,3 mio. i rytterværdi (målt 14/8). Et marked med for få penge finder ikke den rigtige pris, det finder loftet for hvad nogen kan betale.

**Skelnen der løser det** (ejerens egen ramme 14/8): spillerdata er stærke til *præferencer* (rangorden, nationalitet, ryttertype) og svage til *kroneniveauet*. Markedsvægten bør derfor styre relativ prissætning, mens niveauet forbliver forankret.

### 9.3 Niveaukorrektionen (#3449/#3750)

Søndags-**gaten** måler den forhandlede kanal (accepterede transfer-tilbud mellem menneskehold) og foreslår en niveau-faktor `c`. Den **skriver aldrig værdier**. Selve korrektionen er et ejer-gatet engangs-script.

| Dato | Hændelse | Tal |
|---|---|---|
| 22/8 | Gate rød (`unstable_channel`) | spænd 0,225 over bånd ±0,15 |
| 23/8 | Gate grøn, `c = 0,811` | 80 kvalificerede handler |
| 23/8 | Korrektion anvendt 2 gange (ejer-kørt) | 6.775 ryttere: 425,7 mio. til 345,2 mio. CZ$ · 3.933 ryttere: 400,8 mio. til 325,0 mio. |
| 30/8 | Gate grøn, `c_candidate = 1,017` | 97 handler, rullende medianer 1,214 / 1,092 / 1,017 |

Læsningen 30/8: den forhandlede kanal ligger nu meget tæt på 1,0 mod de korrigerede værdier, altså managers betaler cirka det spillet vurderer. Kanalen er stadig i faldende drift (1,21 til 1,02 over tre vinduer), så niveauet har ikke sat sig endnu.

### 9.4 Åbne planer og issues om værdier (intet af det er tabt)

| Issue | Hvad | Status 30/8 |
|---|---|---|
| [#3448](https://github.com/NicolaiDolmer/CyclingZone/issues/3448) | Markedsdrevne værdier: blend-kadence og vej mod 100 % spillerdrevet | Lukket 3/10. Historik: 15 % global vægt fra 6/9 blev besluttet 30/8, men aldrig tændt; afløst af v6 (#4449 lukket 12/10, kode fjernet i #6642) |
| [#4449](https://github.com/NicolaiDolmer/CyclingZone/issues/4449) | Tænd markedsblendet 6/9 med 15 % vægt | **Lukket 12/10 af ejeren som afløst af værdimodel v6.** Sweep-koden er fjernet (#6642); må ikke genoplives uden ny ejer-beslutning |
| [#3750](https://github.com/NicolaiDolmer/CyclingZone/issues/3750) | 739 bank-salg til mekanisk 25 % indgår som "markedsevidens", så modellen trænes delvist på sit eget tal | Lukket 31/8. Historik: `marketValueModelV2.json` (fittet 17/8) trænes kun på kvalificeret evidens, 391 af 1.288 handler overlevede filteret. Runtime-delen bortfaldt med #4449 (afløst af v6) |
| [#3353](https://github.com/NicolaiDolmer/CyclingZone/issues/3353) | Re-fit af v4 mod den caps-baserede ryttertype-klassifikation, fjerner #3345's frysning | Åben |
| [#4000](https://github.com/NicolaiDolmer/CyclingZone/issues/4000) | Typen skal fylde mindre i værdiformlen (regulariseret offset-tabel + alpha) | `claude:done`, flippet 23/8 sammen med niveaukorrektionen (PR #4135) |
| [#4195](https://github.com/NicolaiDolmer/CyclingZone/issues/4195) | Værdimodellen er så stejl i toppen at ét overall-point giver +20 mio.; 40-mio.-loftet brydes på 44 % af seeds | Åben, `needs-decision` |
| [#4417](https://github.com/NicolaiDolmer/CyclingZone/issues/4417) | Spiller-rapport: markedsværdi står uændret i 14 dage mens rytteren udvikler sig | Åben. Skal vurderes mod søndags-kadencen: én ugentlig opdatering forklarer trin på op til 7 dage, ikke 14 |
| [#4263](https://github.com/NicolaiDolmer/CyclingZone/issues/4263) | Spiller-rapport: værdi falder 240k på to måneder mens evnerne stiger, uden forklaring i UI | Åben. Delvist forklaret af niveaukorrektionen 23/8, men UI siger det ikke |
| [#4128](https://github.com/NicolaiDolmer/CyclingZone/issues/4128) | Evne står stille under sit loft; spilleren aflæser aktuel værdi som loftet | Åben |
| [#4001](https://github.com/NicolaiDolmer/CyclingZone/issues/4001) | Akademi-salg prissættes på symbolsk intake-værdi i op til 6 dage | Åben |
| [#3656](https://github.com/NicolaiDolmer/CyclingZone/issues/3656) | Lønnormalisering (absurd lave og absurd høje lønninger) | Åben, betinget: hænger på at værdierne har sat sig |
| [#4419](https://github.com/NicolaiDolmer/CyclingZone/issues/4419) | Søndag kl. 06 i eget job, ingen værdiopdatering ved manuel træning | Denne ændring |

**Historik:** branchen `feat/3448-level-anchor` (tip `e3dd70f5`, aldrig merget) implementerede `a_floor_shift` i den nu slettede markedsmodel. Den er forældet efter #6642 og skal ikke genoptages.

---

## Kildedokumenter (afløst af denne fil som regelkilde)

- `docs/superpowers/specs/2026-08-14-vaerdi-og-loen-fundament-design.md` — lønformlen her (§5) er IKKE den der kører; resten (gate-tænkning, 75/25-blanding) er historisk kontekst for #3989.
- `docs/superpowers/specs/2026-08-14-oekonomi-designkritik.md` — kritikken og målingerne (§3, §6) er stadig gyldig evidens, men §5's reviderede design er **ikke** implementeret. Brug den som baggrund, ikke som beskrivelse af live adfærd.
- `docs/superpowers/specs/2026-07-14-salary-decoupling-design.md` — **historisk**: Slice A af dette design blev implementeret og senere overhalet af #3989 (20/8), som fjernede divisions-skaleringen designet her indførte.
- `docs/superpowers/specs/2026-08-23-kontraktudloeb-tvangsauktion-design.md` — gyldig plan, ikke bygget endnu. Brug som implementerings-spec når arbejdet starter, ikke som status.
- `docs/superpowers/specs/2026-08-07-board-mandate-rework-design.md` — de økonomiske dele er dækket i §6 her; resten af dokumentet (UI, tillids-model) er uden for denne fils scope.
- `docs/GAME_INVARIANTS.md` — fortsat SSOT for konstanterne selv; denne fil peger på den og lister kun de punkter hvor kode har flyttet sig siden.

### 1b development measurement (22 September)

The development-only `backend/scripts/dev/bestRoleRefitReport5443.mjs` fits role offsets from a season simulation using the same rounded best-role selection as 1a. It evaluates the candidate through the existing career-NPV engine with an explicit development adapter; production valuation dispatch and the committed v5 model are unchanged. Candidate files and per-rider reports remain under ignored `balance-internals/`.

The report distinguishes team cash balances from the sum of rider valuations. It records coverage, unsampled roles, losses and synthetic one-point role transitions. A one-point sensitivity probe is not a measured training strategy: time, training costs and ability caps are not simulated by that probe. The current run is uncalibrated and is not approval for activation. A calibration target and the response to role-switch discontinuities remain owner decisions.

## Præmieprognosens interval (#5940, 5/10)

[Ejerens valg 5/10 kl. 22](https://github.com/NicolaiDolmer/CyclingZone/pull/6215#issuecomment-6001921688)
er et fast, proportionalt spænd omkring holdets eget estimat, med bunden klemt
til nul. Intervallet bruger den eksisterende band-konstant; divisionens kvartiler
og peer-stikprøve er fjernet. Nettoets confidence-grænser følger samme spredning.
Punktestimat, præmieregler og udbetalinger er uændrede. Båndets størrelse er et
ejer-valg, ikke en målt historisk kvalitet eller statistisk garanti. Historiske
sammenligninger må derfor ikke bruges som kalibreringsgodkendelse. SSOT for
sponsorvisning: `SPONSOR_RULES.md`.
### Markedsbeta: bindingsbeskyttelse (#2176, ejer A 10/11)

M3-beta følger TRANSFER_MARKET_RULES §5.1/8.1. Beta-hold og hold med binding fra en aktiv auto-accept-auktion beskyttes ved øvrige køb og gebyrer, også når deltageren ikke er beta. Første deltagelse og øvrige markedsbetalinger serialiseres under den eksisterende hold-/balancelås, og rækkevidden gentjekkes i transaktionen. Almindelige ikke-beta-hold uden binding får ingen nye finansielle gates.

Ungdomsauktionens kanoniske vinderbetaling afregner en eksisterende forpligtelse og beholder sin hidtidige betalingsregel i begge placeringer. Posteringstypen deles med intake, men en ny intake-betaling er fortsat et diskretionært køb under bindingsbeskyttelsen.

Transfer, kontantbytte, frigivelse med gebyr og scouting-oprettelse flytter aktiv og betaling atomisk i beta. En endelig betalingsafvisning efterlader intet gratis aktiv; audit-nøgler, escrow og refusion bevares. Anlæg og staff-fratrædelse ændrer først aktivet efter accepteret debit. Obligatoriske løn-/driftsbetalinger er uændrede, og staff-ansættelse får ingen ny betaling. Off/on-kontrakten og kontaktværdier ændres ikke.
