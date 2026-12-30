# Game invariants (stabile konstanter)

Stabile rules der sjældent ændrer sig. Hvis du redigerer økonomi-kode, race-resultat-flow eller upload-håndtering — tjek herinde først.

Flyttet fra `NOW.md` 2026-05-14 (Phase 4 af `scalable-wobbling-blossom`) for at holde NOW.md som ren ephemeral status.

## Kritiske invarianter

- **Verificér runtime før claims** — runtime > docs. Doks går stale; koden er sandheden.
- **Economy-konstanter** (backend SSOT: `backend/lib/economyConstants.js`):
  - `DEFAULT_BETA_BALANCE = 500_000` (#1717, 2026-06-22)
  - `SPONSOR_INCOME_BY_DIVISION = { 1: 600_000, 2: 400_000, 3: 340_000, 4: 315_000 }` (E2 strict_fair_v1; D3 hævet 260K→340K + D4 tilføjet i #1441 Fase 1 — rettet 4/8 efter sponsor-audit, linjen stod stale på 260K uden D4) — sponsor-base er division-skaleret og AUTORITATIV i `sponsorEngine.computeSponsorForSeason`; `SPONSOR_INCOME_BASE = 240_000` er nu kun legacy fallback-gulv (ukendt division). Sæson 2+ bruger SAMME division-base + en performance-pulje `VARIABLE_SPONSOR_POOL = 150_000` (0-150k oveni ud fra forrige sæsons point/rank). Den tidligere flade `VARIABLE_SPONSOR_BASE = 2.500.000` er fjernet 2026-06-17 ([#1439](https://github.com/NicolaiDolmer/CyclingZone/issues/1439); band-aid fra open-beta → ren inflation efter E2). **Hård grænse: maks sponsor-udbetaling = 900.000** (D1 top-gross 750k × board-modifier-loft 1,2). Fuldt økonomi-redesign: epic [#1441](https://github.com/NicolaiDolmer/CyclingZone/issues/1441).
  - `SALARY_RATE = 0.067` (E2 strict_fair_v1, ×0.67 af den gamle 0.10) — senior-kontrakter, delt SSOT i `economyConstants.js`, importeret af `contractSeed` + `marketUtils`. Akademi/ungdom har sin EGEN rate (`academyFlag.ACADEMY.SALARY_RATE = 0.10`, urørt).
  - **Rytter-værdi (#1101 cutover 2026-06-10):** `market_value = COALESCE(base_value, 1000) + prize_earnings_bonus` — GENERATED i DB (`database/2026-06-10-value-cutover-base-value.sql`). `base_value` skrives KUN af backfill/relaunch-orchestrator (model v3: `riderValuationModel.json`). `uci_points` er afkoblet og må ikke vises player-facing eller indgå i værdi-formler. Fallback-konstanten 1000 spejles i `marketUtils.RIDER_BASE_VALUE_FALLBACK` + frontend `marketValues.js`. Audit: `backend/scripts/auditValuationCutover.js`.
  - **`riders.salary` er FROSSEN ved signering (#1309 cutover 2026-06-13):** kolonnen er IKKE længere GENERATED — den skrives én gang ved erhvervelse (auktion-win, transfer-accept, seed) og ændres ikke automatisk bagefter. Formel ved signering: `max(1, round(market_value × SALARY_RATE))` (E2: 0.067). Kontraktfelter: `contract_length` (1-3 sæsoner, INTEGER) og `contract_end_season` (INTEGER). Invarianter:
    - **Ejede ryttere (team_id != null) har ALTID en kontrakt** (salary != null, contract_length != null, contract_end_season != null) — garanteret af relaunch-seed (#1309) + contract-on-acquire på alle erhvervelsespaths (auktion, transfer, swap).
    - **Free agents (team_id null) har NULL salary** — UI estimerer via `resolveRiderSalary` / `getRiderSalary` (~6,7% af market_value) udelukkende til visningsformål. *Fuldt realiseret når #1310-markedspakken lander:* erhvervelsessiden garanterer i dag at ejede ryttere altid har salary != null (seed + on-acquire), men frigivelsessiden (squadEnforcement auto-salg til fri-agentur, admin override→null) nulstiller endnu ikke salary — en netop frigivet rytter kan derfor bevare en harmløs frossen løn (identisk med hvad resolveren ville estimere, da base_value er frosset). Release-side-clearing er en del af #1310.
    - **Kontrakt arves uændret ved handel** — salary, contract_length og contract_end_season nulstilles/genberegnes ALDRIG ved transfer eller auktions-ejerskiftssalg; køber overtager eksisterende kontrakt som-er.
    - **Ny kontrakt ved auktion i sæsonpausen (#5847):** efter en sæson er afsluttet, men før den næste er aktiv, bruger erhvervelsen den kommende sæson (eller senest afsluttede + 1) til `contract_end_season`. Mangler begge, fejler finaliseringen; den må aldrig stille tilbage til sæson 1. Dette ændrer ikke arvereglen ovenfor.
    - Contract flows (fornyelse, udløb→auktion, release, re-signing-formel) er fast-follow i markedspakken (#1310).
  - **Akademi (#1308, cutover ved relaunch 2026-06-20):**
    - **Akademiryttere (`is_academy=true`) tæller ALDRIG mod senior 30-cap** og auto-sælges ALDRIG af squad-enforcement. De udelukkes fra alle senior-squad-cap-tællinger og løb-berettigelse, men INDGÅR i daglig træning (med ungdoms-multiplikator fra `ACADEMY.YOUTH_MULTIPLIER`).
    - **Trupgrænser (#8034):** 30 i hver trup og 60 i alt. Nye bud og køb kræver plads under begge grænser. En ung rytter (sæsonalder højst 22) på det almindelige marked lander senior-først med fallback til sin egen ungdomstrup, som ved ungdomsauktioner (#9158, `auction_market_youth_squad_9158`). Akademiets tilgange og frivillige flytninger tjekker måltruppens plads. Det samlede loft håndhæves på nye ejerskaber og udskudte tilgange under holdets eksisterende transaktionslås. I et atomisk bytte tæller én afgang mod én tilgang, også ved udskudt registrering. Aldersoprykning ved sæsonskifte kan bringe en trup over grænsen uden at ændre klubtallet (#7323).
    - **Ungdomsauktion (Fase B, `auctions.is_youth=true`) har INGEN sælger** (`seller_team_id=NULL`): en afvist intake-kandidat. Vinderen optager rytteren i SIT akademi (`is_academy=true`, ungdomskontrakt) og betaler sit bud som `academy_signing` — en SINK (ingen seller-payout, ingen rytter går retur til en sælger). Akademi fyldt / for lav balance → auktionen annulleres og rytteren forbliver fri ungdom. Ingen bud → fri ungdom (`team_id=NULL`). Akademiryttere bypasser transfervindue-pending (sættes direkte på vinderen).
    - **Akademi-drift = `ACADEMY.DRIFT_PER_SEASON` (5 000 CZ$) per besat akademi-slot**, opkrævet ved sæsonlønkørslen (`processSeasonStart`), idempotent per sæson+hold via `academy_drift`-finance-type. Drift gælder kun hold med `academy_enabled=true`.
    - Feature-flagget `academy_enabled` er OFF indtil relaunchen; al akademi-kode er gated bag flaget og må IKKE aktiveres uden ejer-godkendelse.
  - **Beløb fra spilleren ([#9409](https://github.com/NicolaiDolmer/CyclingZone/issues/9409), 2026-12-16):** `MAX_MONEY_AMOUNT = 2_000_000_000` (`backend/lib/moneyAmount.js`; frontend-spejl `MAX_AMOUNT` i `frontend/src/lib/amountInput.js`). Markedets beløbskolonner er Postgres `integer` (maks 2.147.483.647); grænsen ligger med vilje lavere, så beløb plus tillæg ikke løber over.
    - **Over grænsen = 400 `amount_too_large`** (`errorParams.max`) før nogen skrivning, aldrig en 500 fra databasen (Sentry CYCLINGZONE-BZ). Gælder tilbud, modbud, nyt bud, listepris (enkelt og masse), bud, autobud-loft, startpris, mindstetillæg, byttehandlens kontantdel og lån (optag og afdrag).
    - **Fortegn:** alle beløb er positive hele tal, undtagen kontantdelen i en byttehandel (`cash_adjustment`, `counter_cash`), som må ligge i `[-2.000.000.000, 2.000.000.000]`; 0 betyder ingen kontantdel. Hvem et negativt beløb betaler til, afgøres af bytte-ruten, ikke af valideringen.
    - **Strammere tolkning end før:** kun et heltal eller en streng af cifre (valgfrit minus) er gyldig. Decimaler (`5.7`, `"5.7"`), tekst med tal (`"12abc"`), tomme værdier, booleans og lister afvises som ugyldigt beløb; de blev tidligere afkortet stiltiende eller gav en databasefejl. Frontendens `AmountInput` sender aldrig en ugyldig tekst som 0: knappen er spærret, og beskeden står under feltet.
  - `PRIZE_PER_POINT = 75` — race_results.prize_money = points × 75 i alle resultat-stier (race-motor, PCM-fallback, approve-results). Backend importerer fra `economyConstants.js`; frontend har sin egen kilde (`frontend/src/lib/expectedPrizeCalculator.js` + `rulesNumbers.js`) — de to codebaser kan ikke dele import, så hold dem i sync. **#1816 (2026-06-23): sænket 1500 → 75 (÷20).** Det gamle niveau gjorde præmie til den dominerende pengekilde (D1 ~2,2M/sæson = 3× sponsor, ~14× #1441-break-even-antagelsen); 75 gør præmie til et supplement (~30-40% af sponsor). Rolle: præmie = sekundær bonus, sponsor = primær indtægt. Eksisterende prod-præmie blev retroaktivt re-skaleret ÷20 (`database/2026-06-23-prize-money-rescale-divide-20.sql`).
  - **Stjernerytter ([#1205](https://github.com/NicolaiDolmer/CyclingZone/issues/1205)/[#1210](https://github.com/NicolaiDolmer/CyclingZone/issues/1210)):** `STAR_RIDER_MARKET_VALUE = 8_000_000` — en rytter er stjerne når `market_value >= 8M CZ$`. Tærskel for `team_star`-achievementet (beskyttelsen mod bestyrelsens tvangslistning udgik med lag 4, #9930); `transfer_bargain` = købt for `< market_value / 2`. Re-kalibreret 2026-06-10 mod fiktiv launch-population (post-#1209): ≥8M = 12 af 800 (1,5%) = superstjerne-båndets grænse (ejer valgte A på #1210; oprindelig 5M-kalibrering mod PCM-prod ramte 2,5% efter re-tunen). Ændres tærsklen skal player-facing copy følge med (`locales/en+da/achievements.json` + achievements-DB-fallback + denne fil). `uci_points` er frosset og må ikke bruges i nye live paths (eneste rest: `boardIdentity.calculateRiderStarScore`, se #1205 out-of-scope).
  - **Gældsloft pr. division** følger `DEBT_CEILING_BY_DIVISION` i `backend/lib/economyConstants.js`. Der oprettes aldrig nødlån: udækket løn sender saldoen under nul (#9670). Den generelle kontrol `debt_within_ceiling` ser bort fra samlet udestående rente (#4282, #4291). Sæsonstartens vurdering af gældsbrud og tvangssalg undtager kun den aktuelle sæsons rentetilskrivning. Tidligere renter tæller med, også ved genoptagelse. Se `ECONOMY_RULES.md` §3 og #9566.
  - **Upkeep (gold sink, #1441 Fase 1):** `UPKEEP_BY_DIVISION = { 1: 220_000, 2: 70_000, 3: 20_000, 4: 0 }` — flad løbende driftsomkostning pr. division, opkrævet ved sæsonstart (`processSeasonStart`). Idempotent pr. sæson+hold. Ikke modifier-skaleret. Finance-type `"upkeep"`, `metadata.code = "tx.upkeep"`. _Halveret + D4-fritagelse af ejeren 23/8, låst i #4151; denne linje stod på de gamle tal (440/140/40, ingen D4) indtil 25/8. Kilden er `backend/lib/economyConstants.js:56`._
  - **Upkeep pr. seniorløbsdag ([#4385](https://github.com/NicolaiDolmer/CyclingZone/issues/4385)):** med app_config-flaget `upkeep_per_race_day` = `on` trækkes intet fladt upkeep ved sæsonstart; i stedet `UPKEEP_PER_RACE_DAY_BY_DIVISION[division]` pr. seniorløbsdag holdet havde mindst én rytter til start på, ved løbsafregningen (auto-prize-sweepen). Finance-type `"travel_staff"`, `metadata.code = "tx.travelStaff"`, idempotent på `travel_staff:{race}:{etape}:{team}`. Fuld regel: `docs/ECONOMY_RULES.md` §3.
  - **Sponsor-payout-loft:** `ceiling = guaranteed_base × MAX_BOARD_MODIFIER (1,20)`, anvendt på sæsonstart-udbetalingen EFTER board_modifier × pullout (`economyEngine.processSeasonStart`). Løbsdags-indtægt, resultat- og signeringsbonusser er RÅ og ikke omfattet. Divisions-tillægget har sit eget, tilsvarende loft (`divisionAdjustment.applyModifierToAdjustment`). *Den gamle flade `FINAL_SPONSOR_PAYOUT_CEILING` (720k/900k) blev afløst af dette i #1663 og er slettet 29/8 — den havde intet kaldested, men blev stadig vist på `/rules`. Se `SPONSOR_RULES.md` §8.*
  - **D3 sponsor-base hævet:** 260K → 340K (Fase 1, [#1441](https://github.com/NicolaiDolmer/CyclingZone/issues/1441)) for at holde D3 bæredygtigt mod det nye upkeep-sink. `SPONSOR_INCOME_BY_DIVISION = { 1: 600_000, 2: 400_000, 3: 340_000, 4: 315_000 }` (D4 = 315K, tilføjet med 4-divisions-pyramiden).
  - **Eskalerende gældhåndhævelse (Fase 1):** Har et holds samlede gæld overskredet sit divisions-loft ved sæsonslut, sættes `transfer_frozen = true` (lukker kun for nye lån). Gældsmarkeringen og tidligere nødlån må ikke blokere køb med fri dækning, salg eller bytte, heller ikke på transferlisten (#9670). Holder gælden sig over loftet én sæson mere (2 på hinanden følgende sæsoner over loftet) sælges holdets dyreste rytter tvungent (`forced_debt_sale` finance-type) og tilgodehavendet krediteres holdet; ingen `metadata.code` på den transaktion (falder tilbage på description).
  - **Faciliteter/staff ([#1441](https://github.com/NicolaiDolmer/CyclingZone/issues/1441) Fase 3 A1):** `FACILITIES_ENABLED = false` (kode-konstant, `backend/lib/facilityConstants.js`) — hele featuren (køb, ansæt, payroll-sinks, API) er død indtil bølge A2-harness er grøn OG ejer siger go. Staff-tier ≤ facilitets-tier (håndhævet i `validateHire`). Kommerciel facilitet: tilbagebetalingstid ≥ 4 sæsoner (`COMMERCIAL_MIN_PAYBACK_SEASONS`, harness-gate i A2). Alle facility/staff-pengebevægelser skriver `finance_transactions`-rows via `debitTeam` med idempotency-keys (`facility_purchase:{team}:{track}:{tier}`, `staff_severance:{team}:{role}:{staffId}`, `facility_upkeep:{team}:{season}`, `staff_salary:{team}:{season}`). Alle pris-konstanter er START-KANDIDATER indtil A2-kalibrering.
  - **Tid-som-valuta (designdisciplin, spec 2026-07-05):** alle fremtidige økonomi-priser prissættes i "sæsoner af repræsentativ indkomst" for mål-segmentet og kalibreres i harness — gættes aldrig direkte i CZ$.
- **Fri/AI-ryttere & præmie:** præmie optjent af ryttere uden manager-hold tæller med i deres `market_value` (`updateRiderValues` summerer `prize_money` pr. rytter **uden** team-filter via `prize_earnings_bonus`), men **udbetales aldrig** til et hold. Det er bevidst: holdsløse ryttere stiger i værdi, men ingen modtager pengene. **Salary er ikke berørt** — salary er frossen ved signering (#1309) og genberegnes ikke fra præmier; fri/AI-rytteres salary er NULL (resolver estimerer ~6,7% af market_value til visningsformål).
- **Rytter-værdi genberegnes ved sæson-slut OG ved præmie-udbetaling** (R3, [#895](https://github.com/NicolaiDolmer/CyclingZone/issues/895)). `prize_earnings_bonus` = **progress-vægtet gennemsnit** over de op til 3 nyeste sæsoner: `round(Σ earnings_s / max(Σ w_s, 1))`, hvor en `completed` sæson vejer 1 og den aktive sæson vejer sin fremgang (`race_days_completed / race_days_total`, clamp 0..1). `max(…, 1)`-gulvet forhindrer at en alene-stående aktiv sæson (fx beta-sæson 1 uden completed-anker) annualiserer én tidlig præmie til en oppustet værdi. Uden aktiv sæson reducerer formlen bit-for-bit til den gamle "snit over completed sæsoner". Trigges fra `processDivisionEnd` (sæson-slut) **og** `paySeasonPrizesToDate` (admin-udbetaling). Design: [`docs/slices/prize-money-audit-r3-design.md`](slices/prize-money-audit-r3-design.md).
- **race_results.result_type — kanonisk for endags-løb = `gc`** (ikke `stage`). Matcher XLSX-stien ("general results"→gc) + engine-opslaget `single: {gc: "Klassiker"}`. result_type er kun en label; præmie afhænger af `race_points`-opslaget, ikke result_type.
- **Ingen systemvej fjerner en rytter fra et etapeløb, der er i gang** ([#9258](https://github.com/NicolaiDolmer/CyclingZone/issues/9258)). Pension, kontraktudløb og akademiets graduerings-frigivelser lægger frigivelsen i `pending_rider_releases` (systemets rækker: `ordered_by = null`, intet gebyr), og den udføres én gang, når løbet er slut. Imens må `is_retired` ikke sættes: løbsindlæsningen udelukker pensionerede ryttere. Et afmeldt hold er ikke i løb (#5636). Kan løbene ikke læses, frigives ingen. Er han allerede solgt og venter på holdskiftet (`pending_team_id`), leveres handlen, og kontraktudløb og akademi frigiver ham ikke; kun en pension vinder over handlen, og køberen får pengene tilbage. Databasen afgør det i én transaktion med låst rytterrække (`defer_system_release_9258`), og en vagt på `auctions` gør, at en aktiv auktion og en ventende frigivelse aldrig findes på samme rytter. En pension gøres også færdig, når det er manageren, der bestilte frigivelsen. Nye systemveje skal spørge `getActiveStageRaceByRider` og bruge `deferSystemReleaseUntilRaceEnds` (`stageRaceTransferDefer.js`).
- **Auction finalization** har parallelle paths i `api.js` og `cron.js`; begge skal delegere til `auctionFinalization.js` — ikke duplikere logik.
- **Løbs-afslutning er en KÆDE, ikke én handling** ([#4147](https://github.com/NicolaiDolmer/CyclingZone/issues/4147), 4/9). `simulateStageByIndex` kører trinnene i fast rækkefølge, og `races.finalize_state` (jsonb) markerer hvert færdigt trin for præcis den etape der afsluttes. Ingen igangværende afslutning = markeringen er `NULL`; det er den eneste tilstand et sundt løb hviler i. Bag `app_config.race_finalize_resumable_enabled` (default OFF). Kontrakt + trin-navne: `backend/lib/raceFinalizeState.js`.
  - **Hvad et SIGTERM midt i hvert trin efterlader** (drain-vinduet er 120 s i `server.js` + `drainingSeconds=150` i `railway.json`, #4150 — en afslutning tager 90-110 s målt, så den normale sag er at kæden når i mål):

    | Trin | Dør processen her | Genoptagelse |
    |---|---|---|
    | `write` | `apply_stage_result` gemmer tæller og resultater sammen (#1598). Med både genoptagelse og `race_stage_atomic_resume_9615` (standard OFF) gemmer `apply_stage_result_with_finalize_9615` også skrivemarkøren i samme transaktion. Et hold eller en tidligere uafsluttet etape blokerer skrivningen. | Markøren lader scheduleren genoptage efterforløbet uden at overskrive resultatet. På den gamle vej kan et nedbrud før markøren koste filmen. #9615 reparerer ikke historiske huller. |
    | `standings` | `race_results` er korrekte; `season_standings` er stale. | Fuld re-derivation — køres om. Markeres KUN ved succes. |
    | `matview` | Ranglister er stale; sidste færdige snapshot kan læses. Normaldriftsmålet fra #5692 er refresh senest fem minutter efter færdig finalisering; målet er ikke bevist af admission-fixet. | Idempotent REFRESH — køres om. |
    | `enrichment` | Etapen mangler helt eller delvist `race_simulation_runs`/`race_incidents`/`race_stage_moments`/tidslinjer. **Dette var det stille hul:** counteren var bumpet, så etapen kunne aldrig tages op igen. Målt i prod 4/9: 34 etaper (S1 29, S2 4, S3 1) uden ét eneste sim-run. | Alle skrivninger er delete-then-insert scopet til etapen, og simuleringen er seedet (`stableSeed(raceSeedInput(race.id, stageNumber))`) → en genkørsel skriver præcis de samme rækker. |
    | `fatigue` / `rest-day` | Trætheden er enten skrevet eller ikke — aldrig halvt (ét upsert-kald pr. felt). | **ENGANGS-trin:** markeres efter FORSØGET, ikke efter succes. De akkumulerer på `rider_condition.fatigue`; en manglende skrivning er langt billigere end en dobbelt. |
    | `board` | `race_days_completed` og board-weekend kan være halvt anvendt. | `recomputeSeasonRaceDays` er re-derivation og board-weekenden differ previous-vs-new → køres helt om. |
    | `notify` | Discord-embed og/eller in-app-besked er sendt — eller ikke. | **ENGANGS-trin.** Markeres efter forsøget, så en genoptagelse aldrig giver managere to beskeder. Uden markering (flag OFF) springes notify helt over i recovery — så et løb der crashede her fortalte aldrig nogen at det var kørt. |
    | `status-flush` | `status` er stadig ≠ `completed` — præcis Llanera-tilstanden 23/8 (resultater skrevet, præmier beregnet, status aldrig flippet). | Sidste trin, sat efter alt andet. Både den grovkornede `finalizationPending`-recovery (5-min scheduler-tick) og markeringen tager den op. |
    | efter alle trin, før rydning | Løbet er `completed` MED en efterladt markering. | Genoptagelsen ser at alle trin er færdige, rydder markeringen og rører intet andet. |

  - **Etapens egen lås ([#9684](https://github.com/NicolaiDolmer/CyclingZone/issues/9684), slukket).** Miljøvariablen `CZ_STAGE_CLAIM_9684` (`on`/`off`, alt andet er `off` med en advarsel ved start) giver hvert forsøg sit eget `race_stage_claims.lease_id`. Slukket bruges den gamle lås uændret. Tændt gælder:
    - **Rækkefølgen er altid løbet først, så låsen** (`races` → `race_stage_claims`), både i funktionerne `try_stage_claim_9684` og `stage_claim_write_9684` og i vagten på tabellerne. En ny funktion, der tager begge, skal følge den, ellers kan to forsøg låse hinanden fast. En gammel overtagelse kan ikke følge den, så den og ejeren enes først om en rådgivende lås med `try`: `SKIP LOCKED` kan alligevel vente, når rækken bliver udskiftet i samme øjeblik. Lås også løbet, før du låser andre rækker, som etapen skriver til: skrivevagten holder løbet, til skrivningen er færdig.
    - **Databasen dømmer.** Serveren mærker sine skrivninger med låsen, og `guard_stage_write_9684` afviser dem med `P9684`, når låsen er tabt. Kun det standser etapen. En netværksfejl ved en fornyelse eller en markering gør ikke, så en ENGANGS-besked bliver ikke sendt igen af den grund. `P9686` betyder, at fremdriften ikke passer, og skal ses.
    - **Gammel og ny udgave kan køre samtidig under en udrulning.** Tager en gammel arbejder over, mister den nye sin lås med det samme (`keep_stage_lease_9684`). En gammel frigivelse kan ikke slette en levende ny lås (`keep_stage_claim_9684`).
    - **En ny tabel, som etapen skriver til,** skal stå både i `STAGE_WRITE_TABLES` (`backend/lib/stageClaim.js`) og i en migration med samme vagt. `stageClaim9684.pglite.test.js` ser de moduler, `raceRunner.js` selv henter, og omdømmets. En tabel længere nede fanger prøven ikke; dér skriver `stageClaim.js` en advarsel i loggen første gang.
    - Låsen kan ikke kalde en besked tilbage, der allerede er på vej ud.
  - **Præmier kan ikke dobbeltudbetales af en genoptagelse.** Udbetalingen ligger UDEN FOR kæden (`autoPrizeSweep` → `prizePayoutEngine.paySeasonPrizesToDate`) og er dobbelt-beskyttet: `races.prize_paid_at`-CAS'en (#1573, `UPDATE … WHERE prize_paid_at IS NULL` med read-back) og `uniq_finance_idempotency_key` på `race_prize:<race>:<team>`. Et genoptaget løb bliver berettiget til den ENE udbetaling det manglede — aldrig to.
  - **Vagt:** `runHalfFinalizedRaceWatch` (`backend/lib/raceFinalizeWatch.ts`, cron hvert 15. min) alarmerer via Sentry med fast fingerprint `race-finalize-half-state` + `opsAlertDedupe` ved: markering der er gået i stå uden levende stage-claim; alle etaper kørt men status ≠ `completed`; `completed` uden `prize_paid_at` trods præmie-berettigede rækker (kun når auto-prize er tændt). De respektive tidsgrænser ejes af `HALF_FINALIZED_ALERT_AFTER_MS`, `RESULTS_WITHOUT_STATUS_ALERT_AFTER_MS` og `PRIZE_UNPAID_ALERT_AFTER_MS` i modulet. Den læser løbsdata og reparerer intet; eneste skrivning er den eksisterende alarm-dedupe i `ops_alert_state`.
  - **Watchdog-resultatmetadata (#6102, forberedt):** `stallWatchdog` bruger én opsummering pr. kandidatløb, med `MAX(imported_at)`, enhver positiv præmierække og distinkte `stage_number` fra **alle** resultattyper, inklusive NULL/0/negative legacy-nøgler. Ingen/kun NULL timestamps bevarer manglende-resultat-/præmie-anomalien; gyldigt timestamp uden positiv præmie udelader præmie-alarmen (også ungdom). Globalt seneste resultat beholder sit eksisterende `DESC LIMIT 1` inklusive NULL-sortering. Alarmregler/tidsgrænser ændres ikke. RPC `stall_watchdog_result_summary` er SECURITY INVOKER/STABLE, service_role-only, højst 300 kandidat-id'er pr. POST; manglende/ugyldigt svar kaster, aldrig et falsk rent facit. Entry-læsningen beholder PK-paginering med 100 id'er pr. URL. SQL er migrationen `database/2026-10-07-6102-watchdog-result-summary.sql` (ejer-go 7/10, applied via auto-migrate efter merge); [før/efter-bevis](audits/6102-watchdog-staging.md) viser identiske findings. Staging-bevis 7/10 før prod.
- **Beskeder mellem managers (#3200, DM v1, låst 8/9):** en besked er maks **2 000 tegn** (`DM_BODY_MAX_LENGTH` i `backend/lib/directMessages.js` OG `dm_messages_body_length`-CHECK i databasen — de to skal spejle hinanden, ellers får spilleren en rå 500 fra Postgres i stedet for en pæn 400). Afsendelse er rate-limitet til **30 beskeder pr. 10 minutter** pr. bruger (`dmSendLimiter`), sidehandlinger (blokér/anmeld/skjul/markér læst) til 60 pr. 10 minutter (`dmActionLimiter`). **Beskeder slettes ALDRIG fra databasen** — `dm_messages` har hverken UPDATE- eller DELETE-policy for nogen rolle; tabellen er loggen og evidensen i fair-play-sager (#3131), og en bruger kan kun skjule en samtale for sig selv. Admin kan kun læse en samtale der har en `dm_reports`-række, håndhævet i RLS. Regeldetaljerne: `docs/SOCIAL_RULES.md` §6a.
- **AI/bank/frozen får aldrig board-state** — board features er manager-only.
- **`board_plan_snapshots = 0` er FORVENTET, ikke en fejl (#2596):** tabellen er et sæson-slut-retrospektiv (skrives af `processTeamSeasonEnd`/`buildSeasonEndPreviewRows`), ikke spillerens live plan — den forbliver tom indtil første reelle sæson-slut for en 1yr/3yr/5yr-plan er kørt. `loadGoalContextForBoard` (`boardGoalContext.js`) håndterer tom-tabel-casen korrekt (falder tilbage til `null`-baseline → mål-evaluatorer returnerer `awaiting_data`). Forveksl den ikke med et brudt write-path (#2463 var tæt på denne fælde).
- **Admin-resultatupload** — findes ikke længere: PCM-fallbacken `/api/admin/import-results-pcm` er slettet 2026-10-24 (#7082, ejer-beslutning), race-motoren er eneste resultat-kilde. Excel- og Sheets-import + dyn_cyclist-/UCI-sync er fjernet 2026-06-12 (#1179/#1180/#1207) og må ikke genindføres (gælder også PCM-importen) — forward-guard i `backend/lib/adminRouteOwnership.test.js`.
- **Forum-billeder (#4819, ejer-valg 8/9)** — spiller-vendt upload-path er Supabase Storage-bucketen `forum-images` (public, `file_size_limit` 2 MB, mime-hvidliste `image/jpeg`/`image/png`/`image/webp`). Grænserne er **maks 3 billeder pr. indlæg** (tråd eller svar) og **2 MB pr. billede EFTER browser-nedskalering** (længste side 1600 px, kvalitet 0,85 — et 8 MB telefonbillede skal virke). Stien er `<user_id>/<uuid>.<ext>`: første mappeniveau ER ejerskabet, håndhævet både af RLS på `storage.objects` (INSERT kun i egen mappe, DELETE for ejer eller `public.is_admin()`) og af `normalizeForumImages` i `backend/lib/forum.js`. Billederne bor i `forum_posts.images`/`forum_replies.images` (jsonb, CHECK ≤ 3), ALDRIG som markup i `body` — forum-body rendres som ren tekst, og en billed-syntaks ville kræve en renderer og dermed en XSS-flade. De fire steder grænserne står (migration, `backend/lib/forum.js`, `frontend/src/lib/forumImages.js`, denne fil) rettes altid sammen. Forældreløse filer ryddes af `scripts/sweep-forum-image-orphans.mjs` (dry-run som default).
- **PostgREST's TAVSE 1000-rækkers-loft (#3331):** ethvert `supabase.from(table).select(...)` uden `.range()` returnerer stiltiende MAKS 1000 rækker — ingen fejl, ingen advarsel, bare et trunkeret resultat. Har bidt to gange: PCM rytter-matcher (2026-05-30, 88% af 8.699 ryttere usynlige for matching, `.claude/learnings/2026-05-30-pcm-matcher-1000-row-pagination.md`) og sponsor race-day-bonus (#3315, 2026-08-04, ét menneskehold underbetalt 94%, `.claude/learnings/2026-08-04-sponsor-race-results-unpaginated-query.md`). Verificerede prod-rækketal pr. 2026-08-05-audittet (#3331): `race_results` op til **16.994 rækker pr. løb** (213 løb allerede over 1000!) og op til 5.130 pr. hold; `race_entries` maks 192 pr. løb / 546 pr. hold; `race_stage_schedule`/`race_stage_profiles` maks 21 pr. løb; `riders` maks 38 pr. hold; `finance_transactions` maks 305 pr. hold (voksende — se `notifications` maks 920 pr. bruger, tæt på loftet). Deny-listede tabeller (mindst): `race_results`, `riders`, `race_entries`, `race_stage_schedule`, `race_stage_profiles`, `finance_transactions`, `notifications`.
  - **Fix (#7247):** nye opslag går gennem det fælles læselag `readAll`/`readAllIn` (`backend/lib/readAll.ts`, `frontend/src/lib/readAll.ts`). Det paginerer altid med keyset på `id` (`gt(id, sidste)`), så en række der kommer til eller forsvinder mellem to sider hverken tælles to gange eller mangler. Svaret kommer i nøglens orden; der er ingen `orderBy`, og laget sammenligner aldrig værdier i JavaScript (JavaScripts tekstorden kan afvige fra Postgres' kollation). Brug en unik nøgle uden NULL (uuid/heltal; NULL sorteres først og afvises, fordi `gt` ellers ville tabe rækken lydløst); sortér bagefter eller brug et view/RPC, når orden efter tekst skal følge databasen. `pageSize` skal være 1-1.000. `readAllIn` deler `.in()`-lister i bidder á 100 (#3030). `buildQuery` må IKKE selv sætte `.order()`/`.range()`/`.limit()`. De gamle `fetchAllRows`/`fetchAllRowsChunkedIn`/`fetchAllRowsKeyset` (`supabasePagination.js`) flyttes over gradvist; direkte kald står i `scripts/pagination-helper-baseline.json`, der kun må falde.
  - **Forward-guard:** `scripts/lint-pagination-guard.mjs` (+ test) kører i `preflight-pr.ps1` og CI (`pagination-guard`-jobbet). Flagger `.from(<deny-listet tabel>).select(...)` uden `.limit()/.single()/.maybeSingle()/.range()` og uden delegering til en `fetchAllRows*`-helper. Break-glass-escape: en `// pagination-safe: <begrundelse>`-kommentar på kald-linjen, linjen over, eller trailing på kæden — kun til queries hvor rækkeloftet BEVISLIGT ikke kan nås (fx `.eq("team_id", x)` mod `riders`, bounded af squad-cap). Baseline-ratchet (`scripts/pagination-guard-baseline.json`, samme mønster som `lint-ui-slop.mjs`) grandfathrer pre-#3331-fund — kun NYE overtrædelser fejler builden. `readAll(`/`readAllIn(` tæller som delegering, men kun for query-funktionen (et opslag i fx id-listen til `readAllIn` fanges stadig), og `--update-baseline` nægter at skrive, hvis et tal ville stige (#7247).
- **Skadet rytter kan ikke starte, uanset flade** (#4057, låst 21/8): hverken auto-fyld/-udtagelses-kandidatpuljer ELLER en manager-udtaget `race_entries`-række må sende en skadet rytter i startfeltet. Kanonisk predikat `isRiderInjured(injuredUntil, todayStr)` + SQL-siden `applyInjuredFilter` + `filterOutInjuredEntries` i `backend/lib/riderEligibility.js` — én definition i stedet for de 5 inline-varianter der stod før. `loadEntrantsForRace` (`backend/lib/raceRunner.js`) filtrerer nu OGSÅ committede manager-udtagne entries, ikke kun de auto-genererede kandidatpuljer (rod-årsagen til #3896: en rask-udtaget rytter der blev skadet før løbsstart kunne stå i feltet og score). For etape 2+ er feltet allerede frosset til etape-1-snapshottet (#1844), så eksklusionen rammer kun feltet før løbsstart.
- **Placering af nye og hjemvendte hold** (#8967, ejer 1/12; afløser #5643 Global Rank og #6650 kun-D4): ren regel i `backend/lib/comebackPlacement.js`. **Nye:** kun Division 3/4, gruppen med færrest menneskehold (D3 ved lighed). **Hjemvendte** (straks-comeback og sæsonskifte, samme kode via `returningPlacement.js`): bedste division med ≥1 kørt løb (`season_standings.races_completed > 0`), dog mindst D3, uden historik D3; under 6 egne seniorryttere (talt FØR starterfyld) aldrig D1; har målgruppen (færrest menneskehold i divisionen) ≥16 menneskehold, én division lavere, aldrig under D3, højst ét trin. Ingen plads (ingen fri AI-plads og fuld) → én ned til bunden. En gruppe har plads ved fri AI-plads ELLER occupancy < 24. Nuværende hold flyttes aldrig.
- **Occupancy-tælleregel for entry-puljer** (#4199, låst 24/8): en plads i en entry-pulje er optaget når holdet hverken er banken (`is_bank`) eller allerede markeret til fjernelse (`pending_removal_at`) — GÆLDER OGSÅ et FROSSET hold, som stadig står i puljen/kalenderen/løbene. Placeringen (`summarizePools` i `backend/lib/comebackPlacement.js`, brugt af `pickDivisionForNewTeam` og hjemvendt-placeringen) beregner pr. pulje `occupancy` (optagne pladser, samme definition som #2377-invarianten i `audit-league-size-invariant.js`) og antal menneskehold. **Entry-divisionerne er D3 og D4 (#8967, ejer 1/12; afløser #6650 kun-D4):** blandt grupper med plads vinder færrest menneskehold, D3 ved lighed, derefter laveste occupancy (en tom plads før en AI-plads), så flest frie AI-pladser, så laveste `pool_index`. `MANAGER_ENTRY_DIVISION` bruges kun som fallback uden puljer og af beta-reset. Pensionerede puljer (D4 E-H) er aldrig et mål, heller ikke i reset-allokeringen (`allocateLeaguePools`). Før #4183 brugte mætningstesten `realManagers` alene, så et frosset holds plads var usynlig for placeringen af nye tilmeldinger — målt i prod 24/8: to D3-puljer med ét frosset hold hver læste 24 i stedet for 25 og fik derfor begge dagens nye signups oveni.
  **Ungdomsundtagelse (#4753, ejer-go 28/9):** seniorpuljens occupancy trækker fortsat et AI-hold med gyldig `pending_removal_at` fra. I U23/junior tæller det samme hold, mens et igangværende løb stadig binder det; det har stadig ryttere og en fysisk plads dér. Et allerede pensioneret AI-hold tæller aldrig i en aktiv ungdomspulje, selv om en gammel gruppekolonne står tilbage. Ved sikker AI-pensionering skal begge ungdomspladser skifte til ét startbart reserve-AI-hold i samme transaktion, eller hele pensioneringen rulles tilbage. Ingen menneskehold flyttes. Se `database/2026-09-28-4753-youth-pool-retirement-replacement.sql` og `YOUTH_RULES.md` §2.3.
- **Smart signup (#9307, design-go 8/12):** Når `smart_signup_placement_enabled` er aktiveret, bevares valget af entry-division. En fysisk ledig plads i en allerede befolket seniorpulje bruges først, med den mest fyldte pulje først og laveste puljeindeks ved lighed. Blandt fulde aktive seniorpuljer med en AI-plads, der kan frigives nu efter de normale forpligtelsesregler, vælges flest AI-hold og dernæst laveste puljeindeks. Brugeren er idempotensnøglen. Låse pr. bruger og division dækker placeringen, og AI-holdet træder ud før managerholdets indsættelse i samme transaktion. Placeringen markerer opstart som uafsluttet i samme commit. Et genforsøg fortsætter opstarten af det eksisterende hold under en DB-lås, indtil starttruppen og de sædvanlige opstartstrin er behandlet. En håndteret fejl frigiver retten til genforsøg. Et samtidigt kald fra samme manager venter op til 30 sekunder på det første og svarer med det færdige hold (#9920); først derefter svares 503, og årsagen logges uden bruger, hold eller navn. Heal-sweep bruger reservationens eget tidspunkt og reserverer højst én alarm pr. hold pr. løbende døgn, også efter starttruppens markør er sat.
- **Sæsonafgrænset ekstrapulje (#9307):** Hvis ingen ordinær plads kan frigøres, publiceres managerhold, startklare AI-hold og den resterende kalender samlet. Allerede startede løb kopieres ikke. De arvede løb skal dække den ordinære resterende løbsdagsakse. Med signup-flaget tændt fordeles ekstrapuljens managerhold ved sæsonskift efter normal op- og nedrykning i de ordinære destinationsdivisioner. Med flaget slukket kører den ordinære sæsonafslutning uden ekstrapuljens kapacitetskontrol eller konsolidering. Sæsonafslutning og dens manuelle kapacitetskontrol læser flaget direkte fra databasen. Et fejlet opslag stopper før finansafvikling og holdflytninger, så kørslen kan genoptages efter et vellykket opslag. Manglende plads afbryder flytteplanen før medlemskaber ændres. Ekstrapuljen pensioneres efter sidste hold er ude, og historiske referencer bevares.

#### Manuel frigivelse af en fastlåst signup-reservation (#9307)

Dirigenten slår hold-id op fra den private alarm i en privilegeret databaseforbindelse. Læs reservationen først. Kør kun frigivelsen, når driftsværktøjet har bekræftet, at den worker, der ejede reservationen, er stoppet. Brug det token, du aflæste for netop den reservation. Læg aldrig tokenet i en kommentar eller log.

```sql
-- psql: sæt team_id til hold-id'et fra den private alarm.
SELECT id, smart_signup_bootstrap_pending, smart_signup_bootstrap_claimed_at,
       smart_signup_bootstrap_token
FROM public.teams
WHERE id = :'team_id'::uuid;

-- Sæt observed_token til det aflæste token efter bekræftet stop.
SELECT public.smart_signup_bootstrap(:'team_id'::uuid, :'observed_token'::uuid, 'release');
```

`release` betyder, at næste profilforsøg kan fortsætte samme hold. Ved `busy` skal den aktuelle reservation undersøges igen. Ved `complete` er der ingen uafsluttet opstart at frigive.

- **Empty-pool-undtagelsen** (#4182, låst 24/8): et løb i en entry-pulje uden ét eneste hold blokerer hverken season-end-gaten eller transition-gatens `all_races_completed`-tjek, men BEVARES i kalenderen — puljen kan aktiveres igen af en ny tilmelding. Fælles diskriminator `inEmptyPool` i `backend/lib/emptyPoolPolicy.js` (tidligere duplikeret i `stageScheduler.js` + `seasonTransitionReadiness.js`, og manglede helt i `all_races_completed`, som derfor kunne blokere en transition selvom season-end-gaten korrekt så bort fra samme løb). Nattens aldring (`apply_due_rider_aging`, #8531) bruger samme regel i databasen, og en prøve holder de to udgaver ens. Alt nyt, der venter på "alle dagens etaper er kørt", skal bruge reglen: lukkede ungdomsgrupper har løb i kalenderen hele sæsonen.
- **Pulje-fordeling ved pyramide-komprimering** (#4172/#4185, låst 24/8): `distributeCompression` (`backend/lib/pyramidCompression.js`) fordeler tier 4-hold over `d4PoolCount` tier 4-puljer — defaulten er `null` = ALLE eksisterende D4-puljer. Før #4172 var defaulten hardkodet til 2, hvilket ved S1→S2-komprimeringen lod alle 48 D4-hold lande i kun pulje A+B, mens C-H stod tomme med 156 uafviklelige løb i kalenderen. Et eksplicit tal skærer stadig fra toppen af puljelisten (kan bruges til bevidst at reproducere en historisk fordeling). **S4-formen (#5642):** `distributeCompression` kender ikke `retired_at`; en komprimering efter S4 SKAL sende `d4PoolCount: 4`, ellers fordeles resten også på de pensionerede D4 E-H (de har `pool_index` 4-7 og skæres fra bunden).
- **Sæsonskiftets status-kontrakt** (#4228, låst 25/8): `backend/scripts/dev/seasonRollover.mjs` ejer selv nedetids-vinduet. Kommer sæsonen ind som `active`, sætter scriptet den til `upcoming` under den destruktive ombygning og TILBAGE til `active` bagefter — i et `try/finally`, så tilbage-sætningen også sker hvis et trin undervejs fejler. Kommer sæsonen ind som `upcoming` (operatørens egen tilstand ved indgangen), efterlades den `upcoming` — scriptet tænder ALDRIG en sæson der ikke var tændt i forvejen (at gen-tænde et live system er ejer-only, se `.claude/learnings`/memory om samme regel). Forward-guard: `seasonRolloverRestoresActive.test.js` (verificeret rød mod den gamle udgave, grøn mod den nye). Udløst af 25/8-hændelsen (#4229): sæson 3 stod `upcoming` med 0 løb kørt i ca. 4 timer, fordi et menneske var systemets eneste "finally-blok".

**Aktivering af watchdog-RPC (#6102):** før et kandidatopslag kaldes, kræves en
positiv række for `database/2026-10-07-6102-watchdog-result-summary.sql` i
`schema_migrations`. Manglende marker, forkert payload eller læsefejl stopper
watchdogen med fejl; den melder ikke rent facit og kalder ikke den nye RPC.
Oprettelse, REVOKE/GRANT og schema-notify sker i én transaktion; registermarkeren
skrives først bagefter af auto-migrate. Ingen flag-flip eller tung bulk-fallback.

## AI-puljers størrelse og nedlæggelse (#2377/#4753, design-go 9/9)

Målet er præcis 24 ikke-bank-hold i aktive puljer; dormant-politikken (mål 0) gælder kun
tier 3 uden ægte managere. **S4-formen (#5642, ejer 24/9, pyramide 1/2/4/4):** tier 4 fyldes
altid med AI (som tier 1/2), også uden ægte managere; en pensioneret pulje
(`league_divisions.retired_at`, D4 E-H) har mål 0 og forventes TOM. Rækken slettes aldrig
(historiske hold, stillinger og løb peger på den). Samme regel i `targetAiCountForPool`,
`plan_ai_pool_retirements` (`database/2026-09-25-4592-d4-retire-pools.sql`) og
`audit-league-size-invariant.js`; nye hold placeres aldrig i en pensioneret pulje.
Pensioneringen selv (flyt AI E-H → A-D op til 24, nedlæg overskuddet) er ejer-gated:
`backend/scripts/retireD4PoolsS4.js --apply --owner-go`. Frosne/test-hold optager stadig en fysisk plads.
Placering af en manager og reservation af overskydende AI-hold sker i samme transaktion.
Den fælles SQL-plan vælger ubundne AI-hold først og bevarer allerede aftalte reservationer.
Efter 120 timer med samme blokering må et ubundet hold vælges i stedet (ejer 9/9);
det fastlåste hold og historikken bevares. En ny blokeringsårsag starter en ny ventetid.
Et AI-hold med løb eller levende markedsforpligtelser bliver midlertidigt;
AI-hold modtager ingen præmiepenge, så præmieafregning blokerer aldrig nedlæggelsen.
historik bevares ved nedlæggelse. Frosne/test-hold og bruger-ejede hold nedlægges aldrig her.
Puljelås og genkontrol i `retire_ai_pool_team` forhindrer gentagelser i at gå under målet.
Sweepet undersøger alle puljer, også uden markør. Begge flag (`ai_team_retire_enabled`
og `ai_pool_retirement_v2_enabled`) skal være on; fravær/off/fejl pauser fjernelse,
aldrig tilbagefald til hård sletning. Den eksplicitte relaunch-wipe er en separat ejer-gated operation;
dens AI-reset bevarer nedlagte hold og afviser aktive tilbudsreferencer før første sletning.
Audit må kun fratrække en frisk AI-markør med en konkret, levende blokering; markøren alene
er ikke bevis. Uforklaret overskud, et stallet blokerende løb eller overskredet ventefrist fejler `league-size-invariant`.
Undtagelse (#9307): et markeret AI-hold, der beviseligt er blevet frit inden for de seneste 90 minutter,
rapporteres som `cleanup_pending` og trækkes fra puljens overskud, til den timelige oprydning har fjernet det.
Fristen måles fra det seneste bevis for, at holdet endnu ikke var frit: dets eget løb sluttede, en blokering blev
først set, eller markøren blev sat. En markør ældre end 90 minutter giver altså ikke frist i sig selv, og
120-timers-grænsen gælder stadig.
Ved eksplicit slukket `stage_scheduler_enabled` må en frisk, levende løbsbinding
ikke blive til et stall-fund alene på grund af et forfaldent etapetidspunkt (#6098).
Auditten bruger schedulerens flag-semantik; fejl, manglende eller ukendt værdi er
ikke pausebevis og stopper auditen med fejl. Genstart genåbner stall-målingen.
Auditens samlede markørgrænse er fortsat 120 timer; en ny blokeringsårsag forlænger
ikke audit-fritagelsen. Langvarigt overskud kræver stadig en synlig reaktion.
Dette præciserer audit-delen af occupancy-reglen ovenfor; signup-balanceringens tæller er uændret.
Løbs-stall og den aktuelle blokerings alder overvåges fortsat af sweepet (#2434/#4828).
Kode: `database/2026-09-09-4753-ai-pool-retirement.sql`, `backend/lib/aiPoolRetirement.js`.
Marked: [`TRANSFER_MARKET_RULES.md`](TRANSFER_MARKET_RULES.md). Lokalt verificeret; prod-go udestår.

## Ranking-refresh admission (#5900)

Cron, løbsfinalisering, træningslukning og recovery bruger den samme admission
i `refreshRankingMatviews.js` / `rankingRefreshQueue.ts`. Pr. delt Supabase-klient
og proces kører én pass ad gangen; callers under en aktiv pass samles i en frisk
opfølgning. Nye requests under opfølgningen kan kræve endnu en pass. En caller må
ikke kvitteres med et snapshot, som startede før callerens nye data.
Træningsgate genlæses ved faktisk start af et ventende job; ubetinget Safe beholder
sin bypass-kontrakt. Et ventende træningslukningsjob beholder sin forespørgselsdato
over midnat. RPC-rækkefølge, `false`/`deferred`/`coalesced` og heartbeat-reglen
bevares. Samling af pending jobs bevarer datogates fra tidligere callers;
kun ubetinget Safe eller udløbet maksimal udskydelse tilsidesætter dem.
En fejl i første pass forbruger ikke opfølgningen.
Dette er et regressionsværn for process-lokal samtidighed, ikke et bevis for
#5692's ejer-godkendte friskhedsmål eller fuld load-test. Schedulerbudget, holdbare
claims/restarts og cross-process coordination er suppleret af event-kontrakten nedenfor.

### Durable ranking events (#5692, ejer 2/10 + prioritet 6/10)

Etaperesultat og aktuelt klassement publiceres efter gemning/validering uden at
vente på global beregning. Globale ranglister beregnes samlet i baggrunden,
normalt senest fem minutter efter færdig finalisering; sidste færdige data kan
læses imens. Dette er ejerens mål, ikke et regressionsgulv.

`ranking_refresh_work_state` registrerer ændringer i samme transaction som
`race_results`, `races`, `riders`, `season_standings`, `seasons`, `teams` og
`team_global_rank_points`. Statement-triggere sammenligner kun ranglisternes
projektioner; rollback, uændrede værdier og rytter-rating alene skaber ikke work.
Historiske rettelser og ændret nuværende rytterejerskab tæller også. Eksisterende
view-definitioner og alle historiske læsninger bevares.

Den holdbare claim fanger requested-versionen ved start. Kun samme ejer/token
kan kvittere netop denne version efter alle fem refreshes. Senere ændringer
forbliver pending til en opfølgning. Lease fornyes før hvert RPC; fælles DB-writer
lock beskytter hver concurrent refresh mod overlap, også ved tabt lease.
Fejl beholder work og sidste completion/heartbeat; ingen plain-refresh fallback.
Heartbeat og completed-version opdateres atomisk. De fem views publiceres stadig
i separate transaktioner, så dette lover ikke én atomisk fem-view-publicering.

Cron checker work hvert minut og kører ingen full refresh på clean state.
Finalization-hooken planlægger en samlet baggrundswakeup og returnerer straks.
Træningsprioritet må udskyde indtil to minutter fra den holdbare ældste ændring
(plus #7664-holdevinduet nedenfor, når læserne bruger skyggen);
ventetid/genstart nulstiller ikke alderen. Safe er en eksplicit forced repair og
kvitterer ikke busy som færdig. Watchdog bruger pending work, ikke alene import-
timestamp; et clean snapshot får ikke en ny beregningstid på uændrede ticks.

Sæsonskiftets mutation og sæson-start-snapshot bevarer rækkefølge og atomicitet;
den direkte globale refresh deler writer-lock og bruger CONCURRENTLY. Mutation
må ikke retries blindt. Legacy nul-argument-RPC'er er bevaret til rollback;
ukendte eksterne callers er ikke bevist af runtime-inventory.

Staging-bevis: [måling](audits/5692-event-driven-staging.md). Kun staging er
ændret af Codex; prod-apply og release tilhører Claude efter review/merge.
Sæsonskiftets særskilte [læser-/snapshot-bevis](audits/5692-season-rollover-staging.md)
viser samme snapshots og læsning under concurrent writer-lock; begge forsøg
rulles tilbage. Det er ikke en fuld løbsdagsmåling.

**Legacy-holdpoint (#7664).** Den uafhængige team_race_points_mv summerer præmier pr. løb og rytter og slår derefter rytterens nuværende hold op. Kun seniorløb tæller. NULL-summer og sæsonnøgler bevares. Migrationen bevarer viewets læsenavn, indeksnøgler og adgang for de eksisterende læsere. Den skifter navnene i én transaktion under ranglistens writerlås og afviser en aktiv lease, afvigende grants eller afhængige katalogobjekter. Den gamle definition opbevares med ejeradgang til rollback.

**Inkrementel M1-skygge (#6765, design PR #6849, build-mandat 19/10):**
De eksisterende matviews serverer læserne, medmindre #7664's betingede
læsekilde nedenfor er tændt; selve skyggen er ingen M2-aktivering.
Den særskilte `ranking_shadow_decoupled_6765` seedes off. Off, manglende
konfiguration eller opslagsfejl bevarer den hidtidige rækkefølge. On forsøger
skyggepasset efter legacy-publicering og coordinatorens finish, også efter
legacy-fejl. Cooldown, træningsudskydelse eller manglende claim tillader ligeledes
et begrænset skyggepas. Returnerer kaldet uden en køplads, starter reservepasset
kun atomisk i en ledig lokal kø; en aktiv kø springer det over til et senere tick.
Reservearbejde erstatter aldrig ventende legacy-arbejde. Clean-ticks med on bruger samme coordinator-kø og
paritet kræver et autoritativt clean-claim. Den afsluttede lease/token/version genbruges aldrig;
Den lokale køplads beholdes under skyggepasset, så næste legacy-pas ikke
konkurrerer om writerlåsen. SQL-writerlåsen og `ranking_shadow_enabled` gælder stadig.
Skyggearbejde kvitterer aldrig legacy-versionen eller heartbeatet. Returværdien
beskriver fortsat legacy-publicering; skyggefejl rapporteres særskilt. Et
selvstændigt pas sammenligner først med legacy på en senere clean tick, så
forventet legacy-lag ikke rapporteres som paritetsfejl. Versionens eksisterende
watermark-drain under lease bevares i off-stien. On bruger det eksisterende
uleasede batch-/tidsbudget og efterlader restarbejde til senere ticks; legacy
kan derfor være publiceret, mens skyggen stadig har kø. Delte queued callers
genbruger et allerede forsøgt pas frem for hver at starte et ekstra drain.
ranking_race_contrib aggregerer pr. løb/rytter/registreret hold. Summarierne
bevarer alle kolonner, NULL-summer og nullable sæsonnøgler. Senior/ungdom følger
løbets trup. Holdpoint følger fortsat rytterens nuværende hold; holdenes ekstra
tal bruger registreret hold med nuværende hold som fallback. Igangværende løb
med resultater tæller som før.

Statement-triggere tilføjer køposter uden deduplikering eller delt rækkelås,
kun når ranking_shadow_enabled tillader engineWrite. Riders-UPDATE bruger
i stedet AFTER ROW WHEN (OLD.team_id IS DISTINCT FROM NEW.team_id), uden
transition tables. Uændret hold udløser ingen M1-triggerfunktion.
Processoren deler cz-ranking-refresh-låsen og validerer coordinatorens lease,
erstatter berørte bidrag og genberegner gamle/nye nøgler transaktionelt.
Transfers (M1.5, #6765) genberegner kun hold-rollups fra ranking_race_contrib:
gammelt og nuværende hold for rytterens ejer-tilskrevne bidrag, plus alle sæsoner
hvor det gamle hold har en summary; ingen rå race_results-læsning. Repair/backfill
fordeles til samme kø. Et claim tager højst p_max_items (valgt én gang i en
MATERIALIZED CTE). En fejl ruller også claim/sletning af køposter tilbage.
DDL-backfill køres efter migrationens commit, aldrig under trigger-installationens
stærke tabellåse. Sletning, genkørsel, metadataændring og TRUNCATE er kø-hændelser.

Coordinatoren kører M1 efter et vellykket legacy-pas og på rene cron-ticks,
kun når ranking_shadow_enabled tillader engineWrite (on/beta). Flaget seedes
off; manglende/ukendt værdi og læsefejl lukker apply og paritet. Off-kildeændringer
skriver ingen deltas. Installation/off-skift kollapser køen til én rebuild-markør;
aktivering kræver altid rebuild, så oversprungne off-ændringer dækkes.
Kildetransaktioner holder en delt stage-advisory-lås indtil commit; flagskift
kræver eksklusiv stage-lås og writer-lås og fejler hurtigt med 55P03 ved aktivitet.

**Skrivevagt + selvhelbredelse (#9262, ejer 7/12):** de fem afledte tabeller (`ranking_race_contrib` og de fire `ranking_*`-summarier) kan kun skrives, når kaldstakken går gennem `apply_ranking_deltas` (statement-trigger `ranking_shadow_write_guard`, ellers 42501). Manuelle scripts retter kilden og lader køen arbejde: [`database/templates/manual-repair-script.md`](../database/templates/manual-repair-script.md). Finder paritetstjekket `different`, lægger `request_ranking_shadow_self_heal` én `rebuild`-markør (højst én pr. rullende døgn, holdt i `ranking_shadow_self_heal_log`; ingen ny, hvis en venter), og Sentry-alarmen sendes stadig.
Source-writes/apply kræver READ COMMITTED-semantik (og PG-alias READ UNCOMMITTED);
stærkere snapshots afvises med 40001 og eksplicit retry-kontrakt, så et gammelt
flag-snapshot ikke kan springe ændringer over efter en aktivering.
Normal apply rechecker flaget under stage-låsen, og SQL-paritet har også off-gate.
Kun eksplicit service-role maintenance kan kalde RPC'erne med p_maintenance=true;
runtime sender aldrig dette override. Ingen aktivering følger af maintenance.
Skyggefejl rapporteres særskilt og ændrer ikke legacy-completion/heartbeat.
Paritet bruger ét statement-snapshot og sammenligner begge EXCEPT ALL-retninger
for alle fire outputs; pending kø eller ændret generation udsætter kontrollen.
Produktion kontrolleres dagligt pr. backend-klient (og efter procesgenstart),
altid uden for kl. 19 inklusive til 22 eksklusive i Europe/Copenhagen.
Coordinatoren sender den beregnede executionNow som ISO-timestamp i p_now,
så JS- og SQL-gaten bruger samme injicerede ur. SQL's vægur er kun fallback
for manuelle kald uden p_now.
p_now er den fælles admissionstid; transport/køtid efter afsendelse flytter
ikke denne værdi. En særskilt execution-time-protokol er ikke en del af M1.
En forfalden kontrol i vinduet udsættes til næste tilladte pas. Staging kan
bruge RANKING_SHADOW_PARITY_EVERY_PASS=true, men det overstyrer aldrig flag
eller aftenvinduet. Hver kørsel logger queue_length ved start, pass_ms,
enabled og status, også mens flaget er off. Kø over 10.000 eller samlet
pass-tid over 20 sekunder udløser Sentry med begge mål. Et pas dræner op til
20 batches eller 8 sekunder med lease-fornyelse mellem batches (M1.5); resten
bliver i køen. Undtagelse (Codex P1, 31/10): et pas under coordinatorens lease
dræner først alt arbejde til og med versionens kø-vandmærke (max_id læst efter
claim, plus en rebuild-markørs udfoldning), med hårde lofter på 100 batches/45 s
(status version-pending). En rebuild-markør udfoldes kun til holdbare køposter:
én pr. løb, derefter ét sæson-sweep pr. summary-sæson, højst ét sweep pr. batch
(Codex P2). Ældste køpost over 30 minutter, mens flaget er on/beta, udløser
Sentry (queue-stall).
Supabase-branch-bevis: audits/2026-10-19-6765-operational-readiness.md.
M2 kræver stadig
staging T7 og designets særskilte observations-/ejerporte.

**Betinget læsekilde (#7664, ejer-valg 13/11, `backend/lib/rankingRead7664.js`):**
Rangliste-ruterne og forsidens top 5 læser skyggetabellerne
(`ranking_rider_season`, `ranking_youth_rider_season`, `ranking_team_season_ext`,
`ranking_team_race_points`) i stedet for de fire matviews KUN når både
`ranking_shadow_decoupled_6765` og `ranking_shadow_enabled` tillader engineWrite,
databasen har bekræftet, at seneste genopbygning er helt færdig
(`get_ranking_shadow_read_ready()`, database/2026-11-13-7664-ranking-shadow-read-ready.sql:
en `rebuild`-post nulstiller; færdig først når posten er foldet ud og alle poster
til og med vandmærket = køens max(id) i det øjeblik er behandlet), og skyggekøens
ældste post højst er 30 minutter gammel. Køens alder alene er intet bevis: de
udfoldede poster får nye tidsstempler. Under en genopbygning læses matviews, der
vises ingen "Opdateret kl.", forsiden bruger dagens RPC, og holdevinduet er 0. Ellers, og ved enhver fejl
i kildevalget, læses matviews som før. `global_rank_mv` har ingen skygge og læses
altid som før. Kildevalget huskes 10 sekunder pr. backend-klient.
Nødvej: fejler forsidens læsning i skyggen, eller tager hele den nye vej
(kildevalg + læsninger) over 1,5 sekunder, afbrydes den, fejlen rapporteres én
gang til Sentry (kun når skyggevejen var valgt; et hængende kildevalg giver
dagens RPC uden rapport), og forsiden bruger dagens `dashboard_rider_ranking`-RPC (intet
500-svar). Rækkefølge: point faldende, rækker uden point (NULL) efter 0, lige
point afgøres af rytter-id som på rytterranglisten (dagens RPC: laveste
resultat-id).
Nødvej for ruterne (#7664 opfølgning 14/11): ender en rangliste-rute i et 5xx-svar efter at have
læst en skyggetabel, sendes svaret ikke; ruten køres én gang til mod matviews, og spilleren får
det svar. Efter en skyggefejl (ruter eller forsiden) læses matviews i 5 minutter (ingen
"Opdateret kl." i vinduet), og Sentry får højst én rapport pr. vindue pr. backend-proces.
Slukket kontakt: routeren køres direkte som før; intet svar opfanges.
Holdevindue: mens kilden er skyggen, kører cron/vækkeur ikke den fulde
matview-genberegning, før den ældste ventende ændring er 15 minutter gammel;
træningens udskydelsesloft forlænges med samme 15 minutter. Tvungne
genberegninger (Safe) holdes ikke. Watchdoggens matview-grænse (5 minutter) får
samme 15 minutter lagt til, kun mens kilden er skyggen. Med kontakten slukket er
holdevinduet 0, og alle grænser er som ovenfor. `/api/rankings/freshness`
returnerer `current_as_of` (nu ved tom kø, ellers den ældste ventende ændrings
tidspunkt) kun når kilden er skyggen; frontendens "Opdateret kl." vises kun da,
på rytterranglisten og (ejer-valg 14/11) holdranglisten, hvor det beskriver
holdkonkurrence, podier, præmier og forløbsgrafen (pointkolonnen kommer fra
`season_standings`, som skrives ved finaliseringen), i Europe/Copenhagen-tid, og kun når opslaget,
der startes før tallene læses, har svaret, inden tallene er hentet.
Alt i dette afsnit beskriver kontakten `ranking_reserve_guard_6765` slukket. Tændt gælder
afsnittet herunder, hvor det afviger.

**Reservens vagt (#6765 PR 1, kontakt `ranking_reserve_guard_6765`, seedet slukket; `backend/lib/rankingRead7664.js`, database/2026-12-15-6765-ranking-reserve-guard.sql):**
Reserven er de fire matviews ovenfor. Slukket (default, også når kontaktopslaget fejler): kildevalg,
tidsstempler, nødvej og grænser er præcis som ovenfor, og ingen af de nye SQL-funktioner kaldes.
Tændt, og kun mens læseskiftet ovenfor også er tændt (ellers matviews som i dag):
- **Kildevalg.** `get_ranking_reserve_state_6765(p_now)` giver i ét låsefrit kald: om reserven er
  kvitteret ren (ingen ventende ændringer siden sidste fuldførte refresh, samme definition som
  `get_ranking_refresh_work_state`), alderen på den ældste ventende ændring (mangler `dirty_since`,
  regnes den fra sidste fuldførte refresh, så tidspunktet aldrig lover mere end reserven indeholder),
  og om et læsefejl-hold er aktivt. Skyggen sund (genopbygning færdig, kø højst 30 minutter):
  skyggen. Skyggen ulæselig (genopbygning ikke færdig, fejlet opslag, læsefejl-hold i processen
  eller i databasen): reserven. Skyggen halter over 30 minutter: reserven kun, når den er kvitteret
  ren; ellers skyggen med sit eget, ældre tidsstempel. Den ubetingede fallback til matviews ved
  skygge-lag over 30 minutter gælder altså kun med vagten slukket. Kan reservens tilstand ikke
  læses: kildevalget som med vagten slukket. Valget huskes 10 sekunder pr. backend-klient; et
  nødvejs-hold sat under opslaget vinder.
- **Tidsstempler for begge kilder.** `/api/rankings/freshness` returnerer `current_as_of` også, når
  reserven serveres: nu, hvis den er kvitteret ren, ellers den ældste ventende ændrings tidspunkt.
  En forældet reserve serveres aldrig uden tidspunkt, og "Opdateret kl." vises derfor også da.
- **Varigt læsefejl-signal.** Den første skyggefejl pr. vindue pr. backend-klient (ruter eller
  forsiden) kalder `note_ranking_shadow_read_failure_6765`, som skriver én række i
  `ranking_shadow_read_failures_6765` (kun service_role). Cron og andre processer ser derfor holdet
  og læser reserven i samme 5-minutters vindue. Et senere kald forkorter aldrig et aktivt hold.
  `hold_until` slutter aldrig senere end databasens eget ur + 1 time, uanset klientens `p_now` og
  hold-længde, så et forkert klient-ur ikke kan låse reserven fast. Fejler skrivningen, gælder
  processens eget hold stadig, og fejlen rapporteres til Sentry.
- **Batch-læserne** (mestertitlerne og sæsonslut-beskeden) vælger kilde via
  `resolveRankingBatchSource6765` uden cache. En kilde er komplet, når skyggens kø beviseligt er tom
  (længde 0, ikke blot alder 0) eller reserven er kvitteret ren; mangler skyggen ændringer, men er
  reserven ren, læses reserven. Mestertitlerne kører kun på en komplet kilde og springer ellers over
  (`ranking_refresh_pending`). Sæsonslut-beskeden læser aldrig en reserve, der ikke er kvitteret ren;
  så får alle den generiske besked.
- **Watchdog.** Mens kilden er skyggen, er matview-grænsen 5 minutter + 36 timer i stedet for + 15
  minutter: reserven må vente på sin daglige refresh, mens skyggen serverer. Læses reserven (skyggen
  ulæselig), gælder de normale grænser. Cron-holdevinduet (15 minutter) og træningens
  udskydelsesloft er uændrede.

**Skrivefri readiness (#6765).** Rebuild-state publiceres som del af den eksisterende `apply_ranking_deltas`-transaktion efter batchens ændringer. `get_ranking_shadow_read_ready()` læser udelukkende den committede publicering. Læseren venter derfor ikke på checkpointets rækkelås. Mens checkpointet mangler eller er under rebuild, bruger kildevalget de samme uafhængige materialiserede visninger og deres eksisterende refresh-kontrakt.

**Concurrent RPC-overloads (#5692, separat SQL-forberedelse):**
`database/2026-10-05-5692-ranking-refresh.sql` tilfoejer de fem refresh-funktioners
boolean-overloads paa den eksisterende RPC-transport. Kun service_role maa kalde
dem; alle fem SECURITY DEFINER-overloads bruger `SET search_path = public, pg_temp`,
med `pg_temp` eksplicit sidst. Katalogtesten kontrollerer dette efter foerste og
gentagen apply. Argumentet skal vaere `p_concurrently = true`. False/NULL og manglende
populated view/egnet UNIQUE-indeks fejler uden plain-refresh-fallback. De gamle
nul-argument-funktioner bevares. Migrationen er additiv og aktiverer ingen Node-
kaldesti eller scheduler. SQL er lagt i prod og post-verificeret (5 signatures, 4/10). Node-PR #6153
frigives efter ejer-go 5/10 uden at vente paa staging; reel staging-transport
maales bagefter som separat accept i #5904. Dette er en deploy-kontrakt, ikke et prod-/load- eller
femminutters-friskhedsbevis. Heartbeat kraever stadig fem vellykkede commits.

## Matviews eksponeret i API (fog of war-gennemgang 6/9, [#4870](https://github.com/NicolaiDolmer/CyclingZone/issues/4870))

Fire materialized views indeholder offentlige resultataggregater. #5176 flytter klientlæsningen bag `/api/rankings/*` med eksisterende login-kontrol, validerede filtre, eksplicitte kolonner og stabil server-paginering. Ejeren har godkendt to trin: PR #5183 udgiver læsningen; revoke-SQL ligger i `database/proposals/` og aktiveres først i en særskilt godkendt PR efter deploy- og klientkontrol. Første merge ændrer ingen database-rettigheder. Se [SUPABASE_SECURITY_ADVISORS.md](SUPABASE_SECURITY_ADVISORS.md). **Et matview kender ikke RLS**. Reglen er fortsat: et felt i API-kontrakten må kun være noget spilleren må se; et service_role-endpoint skal håndhæve denne kontrakt selv.

Gennemgang 6/9 mod fog of war-listen (skjult = potentiale, løn, skjulte stats som dagsform-stabilitet/vejr-teknik/højde-tolerance, interne multiplikatorer, procenter og tærskler — `docs/RACE_ENGINE_RULES.md` §4 + §"Fog of war"): **ingen skjulte tal fundet.** Alle kolonner er aggregater af `race_results` / `season_standings` / `teams`, som spilleren i forvejen ser i resultater og ranglister.

| Matview | Kolonner | Dom |
|---|---|---|
| `rider_rankings_mv` | `season_id`, `rider_id`, `points`, `prize_earned`, `stage_wins`, `gc_wins`, `classic_wins`, `pts_wins`, `mtn_wins`, `young_wins`, `yellow_days`, `green_days`, `polka_days`, `white_days`, `top3`, `top10` | ok — alt er COUNT/SUM over `race_results` (offentlige resultater). Ingen rytter-attributter: ingen potentiale, ingen løn, ingen form. |
| `team_standings_ext_mv` | `season_id`, `team_id`, `comp_wins`, `comp_podiums`, `podiums`, `prize_earned` | ok — samme klasse. Præmiesummen er point × `PRIZE_PER_POINT`, ikke holdets balance eller gæld. |
| `team_race_points_mv` | `season_id`, `team_id`, `race_id`, `race_name`, `race_points` | ok. Bemærk navnet: `race_points` er `SUM(prize_money)` pr. løb, ikke point — proportionalt (præmie = point × 75), så progressionsgrafen er korrekt, men navnet lyver. |
| `global_rank_mv` | `team_id`, `name`, `division`, `is_ai`, `banked_points`, `season_points`, `global_points`, `active_recent`, `is_rookie`, `global_rank` | ok — alle vises eller filtreres på af Global Rank-siden. `is_ai` er degenereret: basen filtrerer AI-hold fra (`WHERE ... t.is_ai = false`), så kolonnen er altid `false`. Ingen læk, men kolonnen kan fjernes næste gang matview'et alligevel bygges om. |

Konsekvens for nye kolonner efter #5176: de eksponeres ikke automatisk gennem backendens eksplicitte SELECT-lister. Udvidelse af API-feltlisten kræver samme fog of war-gennemgang. Skal et nyt tal kun ses af rytterens/holdets ejer, bruges en RLS-beskyttet tabel eller et backend-endpoint med eksplicit ejerskabskontrol. Indtil revoken er verificeret, har authenticated stadig direkte adgang til matview-kolonnerne.

## Ved ændring

Hvis nogen invariant skal ændres: opdatér både her, relevant kode-fil, og `docs/decisions/` ADR hvis det er en strategisk beslutning (fx sponsor-niveau).
