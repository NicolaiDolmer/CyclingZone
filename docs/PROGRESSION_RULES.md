# Rytterudviklingens regler — SSOT

## Forberedt kompensation #6061 (ikke live)

Ejeren godkendte 3/10 beregning med nuværende planer og motor for dokumenterede
uafregnede slots. Motorens eksisterende udvikling/lofter anvendes pr. tick;
resultater og start-snapshots afgør løb/hvile. Synlige evner må ikke reduceres.
Historisk tilstand rekonstrueres ikke. Produktionsanvendelse kræver separat
ejer-go, uændrede kilde-rækker og atomiske kvitteringer, jf. TRAINING_RULES.

## Datoens afsluttende historik (#5915, 30/9)

Beta-release styres af `training_daily_receipt` mod serverens godkendte
beta/admin-status. Off, manglende flag eller læsefejl bruger den eksisterende
kalenderhistorik. Kun den godkendte beta-gruppe får datoens nye projektion.

Udviklingsvisningen foretrækker datoens seneste dokumenterede evnevektor fra
`rider_ability_race_day_history` frem for kalenderhistoriens første gevinst.
Sæsonnummer har forrang ved sæsonskifte; inden for sæson/dato bevares
source-prioriteten, og den seneste løbsdag afgør løbsdags-snapshots.
Baseline og sæsonskiftets snapshots bevares. Læsningen ændrer ingen
historiske rækker, evner, rating eller potentiale. Ukendt daglig afregning
er ukendt i kvitteringen, ikke et målt sæsonnul.

> **GDD-retning, ejer 10/9 2026 (D-010):** En fornuftigt udviklet ung rytter kan
> få en god hjælperkarriere uden at indfri managerens stjernedrøm. Det er et
> almindeligt acceptabelt udfald; der skal være troværdige udviklingstegn og
> brugbare muligheder undervejs. Se [GDD](GAME_DESIGN_DOCUMENT.md) og
> [beslutningen](design/gdd/DECISIONS.md). Det fastlægger ikke nye lofter,
> tilfældighed eller sandsynligheder. Den ærlige score besluttet i TRAINING_RULES
> §13 består; konkrete regler skal efterprøves mod oplevelsesmålet.
> **D-018, samme dag:** grundmodel for løbsudvikling valgt til videre design:
> passende udfordring og aftagende læring ved nye erfaringer. Se
> [TRAINING_RULES' principnote](TRAINING_RULES.md). **D-019:** erfaring udvikler
> relevante eksisterende evner; historikken styrer aftagende læring, ikke en
> ekstra skjult præstationsbonus. Præcise evnefordelinger og erfaringstyper er åbne.
> **D-020:** fælles erfaringsområder på tværs af løb; navnet alene giver ikke
> ny evneudvikling. Hårdere relevant udfordring kan give ny læring, debut kan
> fejres i historikken. Kataloget er åbent. **D-021:** Holdarbejde konkretiseres
> først blandt R-003's fire ønskede kandidater; ingen ny stat er godkendt til build.
> **D-026:** Lederskab har sit hovedformål i en udpeget mentorrolle og truppens
> udvikling over tid. **D-027:** hovedområdet er mentale færdigheder og vaner;
> mentoren skal selv have relevant kunnen. Ingen generel udviklingsbonus.
> **D-028:** kun positiv mentorindflydelse; et dårligt match giver begrænset
> udbytte, ikke dårligere vaner/evner hos den unge. **D-029:** manageren udpeger
> et navngivet mentorpar (én mentor, højst to mentees, samme klub, alle trupper);
> udbytte pr. løbsdag, kun hvor mentoren er tydeligt bedre, aftagende.
> **D-030:** Lederskab bliver en ny evne i det almindelige evnesystem (ikke et
> skjult sidelag); vokser med alder og kaptajn-/mentortid; mentor kræver tærskel
> plus tydelig overlegenhed; ingen løbsvirkning. Synlighed afgøres i fog of
> war-kapitlet. **D-031:** parret kan altid skiftes, men et nyt par bygger
> udbyttet op forfra over løbsdage; det lærte beholdes. Endelig evneliste,
> opbygningens længde, "tydeligt bedre" i tal og styrke er fortsat åbne.

> **Læs denne FØR enhver opgave der rører rytterudvikling, træning, potentiale, lofter, rating eller ryttertyper.** Ejer-direktiv 25/8 ([#4221](https://github.com/NicolaiDolmer/CyclingZone/issues/4221)):
> *"Det må ALDRIG NOGENSINDE ske, at du ikke bruger et SSOT-dokument, når vi rent faktisk har lavet et. Der skal nogle hardcore regler på det her."*
>
> Reglerne lå spredt over fem+ design-specs i `docs/superpowers/specs/` med hver sin dato, og der er lavet parallelle planer om det samme. Ejer-direktiv 24/8 ([#4192](https://github.com/NicolaiDolmer/CyclingZone/issues/4192)): *"lav en single source of truth angående træning, find alt vi har lavet og planlagt, stil spørgsmålstegn ved alt."* Denne fil er kilden til REGLERNE. **Kilden til hvad der faktisk er BYGGET er `docs/audits/2026-08-24-4192-traening-beslutningsliste.md`** — 38 beslutninger krydset mod koden og prod. Duplikér den ikke, læs den.
>
> **Præcise vægte, rater, eksponenter og tærskler står IKKE i denne fil** (repoet er offentligt, hard rule 17, [#3436](https://github.com/NicolaiDolmer/CyclingZone/issues/3436)). Hvor et tal hører til, står der "se `<fil>`".

---

## 0. Potentiale styrer FARTEN, ikke længere HØJDEN (den hyppigste fejlkilde)

> **⚠ Udvikling 2.0 vender dette, når flagene tændes (ejer 11/10 D1b + 23/10 S2, #6110):** potentialet sætter igen **niveauet** for rytterens lofter, men som **bløde** lofter: rolleklassen fordeler potentialet på evnerne (højt i signaturen, lavt i svagheden), sekundæren er altid næsthøjest, og kun signaturen kan nå verdenstoppen. **Afløst 6/11 af XP-modellen** (spec [`2026-11-06-6110-xp-udvikling-design.md`](superpowers/specs/2026-11-06-6110-xp-udvikling-design.md), B1/B4/B12): fælles prisliste, fast potentiale giver XP pr. dag, **intet loft**. Ny Udvikling 2.0-kode bygger på XP bag den slukkede kontakt (byggeplan §11; grenen i `dailyTraining.js`, #7843), og XP-grenen har forrang for kurve B, når kontakten tændes. De bløde lofter fra spec 23/10 (S2/S4/S5/S6/S8) bygges ikke. Teksten nedenfor beskriver det, der kører i prod, indtil tændingen; reglerne omskrives til XP i trin 22, når modellen er låst.

Indtil trin 7 (PR #3798, merged 20/8) betød `potentiale` (1-6, ét tal pr. rytter) **to ting på én gang**: hvor HØJT en evne kunne ende (loftet, `loftByPotential`) OG hvor HURTIGT den voksede dertil (`rateByPotential`). Trin 7 skilte dem ad.

| | Før trin 7 | Efter trin 7 (nu) |
|---|---|---|
| Loftet (hvor højt) | `loftByPotential` × rolle-faktor | `roleTags` / `ROLE_CLASS_TAG` — **uafhængig af potentiale** |
| Farten (hvor hurtigt) | samme potentiale-tal | `rateByPotential` — potentialets ENESTE rolle nu |

`loftByPotential` findes stadig i koden, markeret eksplicit **"SUPERSEDERET AF roleTags — LÆSES IKKE AF MOTOREN"** (`riderProgression.js`, kommentar ved `YOUTH_PROGRESSION_CONFIG`). Bruger du den i ny kode, bruger du den døde model.

**En rytters HØJDE afhænger i dag af rolleklasse (§1), ikke af potentiale.** Potentiale afgør kun hvor hurtigt rytteren når derhen.

---

## 1. De to knapper: tag (højde) og rate (fart)

Hver (rytter, evne)-kombination hører til én af fem rolleklasser, afgjort af `abilityRoleClass()` i `backend/lib/riderProgression.js`.

| Rolleklasse | Styrer | Konstant (tag = højde) | Konstant (rate = fart) |
|---|---|---|---|
| signatur | rytterens primære type-evner | `ROLE_CLASS_TAG.signatur` | `ROLE_CLASS_RATE.signatur` — **ankeret** til dagens ratingniveau, se §6 |
| sekundær | rytterens sekundære type-evner | `ROLE_CLASS_TAG.sekundaer` | `ROLE_CLASS_RATE.sekundaer` |
| håndværk | `positioning`, `tactics`, `teamwork`, `leadership` (`CRAFT_ABILITIES`) | `craftFactor`-løftet tag | `ROLE_CLASS_RATE.haandvaerk` |
| anden rolle | evner uden for rytterens type | `neutralFactor` | `ROLE_CLASS_RATE.andenRolle` |
| svaghed | evner rytterens type er dårlig til | `oppositeFactor` | `ROLE_CLASS_RATE.svaghed` |

Låst 14/8 (spec `2026-08-14-3659-rytterudvikling-og-traening-design.md`, beslutning 14). Rolleklassens tag afgøres af `WEIGHTS_BY_TYPE`, ikke af klassens navn — en sprinter med positioning som "reelt" håndværk kan alligevel ende i `haandvaerk` hvis håndværks-taget ligger over hans egen sekundær-klasses tag (gulv-løft, aldrig sænkning; se kommentar ved `abilityRoleClass`).

> ⚠ **Status er 🟡, ikke ✅.** Trin 4's rolle-tag blev leveret 14/8 og RULLET TILBAGE 15/8 (PR #3791), fordi 748 ryttere brød loftet. Nuværende `ROLE_CLASS_TAG` er en genopbygning via #3709/#3798, og er ikke genmålt mod de oprindelige success-kriterier siden. Se audit-filen §C1, §C6.

> 🔧 **4/9 ([#4634](https://github.com/NicolaiDolmer/CyclingZone/issues/4634)/[#4098](https://github.com/NicolaiDolmer/CyclingZone/issues/4098), ejer-beslutning, variant A3+C2 af `docs/audits/4634-cap-varianter-2026-09-04.md`):** `roleTags.svaghed` hævet — 635 ryttere/867 evne-felter stod på bund-loftet ("done") i prod, halvdelen 29+ (aldersaftrapning, urørt). Samtidig fik `gc`-ryttere et nyt gulv på `punch`-taget (`GC_PUNCH_FLOOR`, `riderProgression.js`), fordi `gc` ikke har en `punch`-post i `CAPS_SHAPING_WEIGHTS` og derfor arvede sit punch-tag alene fra sekundærtypen. `ROLE_CLASS_RATE.svaghed` er UÆNDRET — raten er en separat beslutning (egen session, se opfølger-issue). Præcise tal: se konstanterne selv (hard rule 17).

> 🔧 **15/9 ([#5268](https://github.com/NicolaiDolmer/CyclingZone/issues/5268)/[#3668](https://github.com/NicolaiDolmer/CyclingZone/issues/3668), ejer-beslutning):** to nye mentale evner, `teamwork` (Holdarbejde) og `leadership` (Lederskab), og et LOFT på de mentale evners tag (`MENTAL_ABILITY_TAG_CEILING` i `riderProgression.js`).
>
> Loftet er ikke pynt. Træningen er gap-proportional (`dailyTraining.js`: `gap = max(0, cap − current)`), så en sænket evne under et uændret loft bare får et større gap og bliver trukket op igen. `tactics` havde et fladt håndværks-tag sat dengang taktik-medianen var alder frem for kunnen, og `aggression` kunne nå signatur-taget hos en baroudeur. Begge er nu skåret ned, og de to nye evner får samme håndværks-tag. Præcise tal: se konstanten selv (hard rule 17).
>
> `teamwork`/`leadership` har KUN positive vægte i `capsShapingWeights.js`. Det er en regel, ikke et tilfælde: `abilityRoleClass` sætter klassen `svaghed` så snart primær- ELLER sekundærtypen har en negativ vægt, og en "dobbelt svaghed" på en evne alle skal kunne lære er forbudt (spec `2026-09-15-holdarbejde-og-lederskab-evner-design.md` §3.1, retning A i `TRAINING_RULES.md` §12). En test i `riderProgression.test.js` går alle 64 typepar igennem.

---

## 1.1 Taktik og aggression bygger ikke længere på alder (#5268, 15/9)

Ejer-beslutning 15/9, ordret: *"taktik og aggression må fremadrettet hverken bygge på alder eller på en anden evne; de er egne evner med egen udvikling."*

Før havde begge et additivt alders-led i `abilityDerivation.js`. Målt i prod 15/9 gjorde det taktik til et aldersmålerur: median 14 ved 16-21 år mod 57 ved 31-33 år, uden sammenhæng med rytterens kunnen — mens `descending`, der har samme kilde-kvalitet og intet alders-led, faldt pænt med alderen som man ville forvente. Aggression gav op til +15 gratis point til unge. Fuld måling: [`docs/audits/2026-09-15-3668-ability-scale-investigation.md`](audits/2026-09-15-3668-ability-scale-investigation.md) §1.2-§1.3.

Efter #5268 har hver mental evne sin EGEN prior: rytterens profil (rå stats, aldrig en anden afledt evne) plus deterministisk, centreret støj salted pr. (rytter, evne). `leadership` er den eneste undtagelse — dér er alder en lovlig faktor (GDD D-030: lederskab er lavt hos unge og topper sent), og vægten er bevidst lille, netop fordi et tungt alders-led er den fejl taktik havde.

To tests i `abilityDerivation.test.js` er forward-guarden: den ene fejler hvis nogen lægger et alders-led tilbage i taktik, aggression eller holdarbejde; den anden kræver at lederskab stadig stiger med alderen.

De eksisterende ryttere migreres som en ÉN samlet delta-migration (`backend/scripts/dry-run-5268-mental-abilities.js`, ejer-gated apply): træningsfremgangen bevares, og de point taktik/aggression afgiver flyttes til de to nye evner, så ingen rytter mister evne-masse.

---

## 2. Ryttertyper (8 arketyper)

`RIDER_TYPE_KEYS` i `backend/lib/riderTypes.js`: climber, rouleur, sprinter, puncheur, baroudeur, brosten, gc, tt. Låst i spec `2026-08-06-ryttertype-fundament-v2-design.md` (6/8), mål-fordelingen er afledt af kalenderens efterspørgselsprofil (§3295), ikke en fast kvote.

| Regel | Hvad den betyder | Fil |
|---|---|---|
| Typen skal OPDAGES, ikke pålægges | klassifikatoren skal selv finde typen fra de trukne evner (arketype-prior styrer generatoren, ikke facit) | `riderTypes.js` |
| `GUARDS.highSpeciality` | tærskel for hvornår en rytter IKKE er hjælperytter (rouleur-guard) — GC-guarden blev slettet #3570 fase 2 | `riderTypes.js` |
| To ryttere af samme type skal kunne blive forskellige | ❌ ikke bygget — `archetype_draw` har kun `{primary, secondary}`, ingen pr.-evne-hældning | audit §B10 |
| Medfødt hældning + spillerfokus | ❌ kun fokus-siden bygget | audit §B11 |

---

## 3. Potentialets skala og overskuddet

> **⚠ Afløst for Udvikling 2.0 (ejer 11/10 og 23/10, #6110):** potentiale omregnes til **1-99** (rangbevarende, remap-variant B med fredningsgulve) og sætter et **blødt loft** (fart OG højde). Spilleren ser **ét skønnet tal + et sikkerhedsord** (Usikker/Rimelig/Sikker), aldrig et interval. Spec: [`2026-10-23-6110-potentiale-et-tal-samlet-design.md`](superpowers/specs/2026-10-23-6110-potentiale-et-tal-samlet-design.md). Indtil flagene er bygget og tændt, gælder teksten nedenfor stadig for det, der kører i prod; 1-99-omregningen må nu bygges (bag flag, apply ejer-gated).

Ejer-beslutning 13/8, "tredje vej" (**historisk: potentialet vises nu altid som ét tal (#6853; gaten `potential_single_number` er fjernet fra koden, så flaget ændrer ikke længere visningen); se §11**): potentiale forbliver **1-6 internt**, UI viser potentiel RATING i evnernes point-skala. Planen om at migrere potentiale til 1-99 i DB (spec `2026-08-09-3564-progressionskaede-samlet-design.md`, beslutning 1) blev droppet 13/8 og genoptaget af ejeren 11/10 i #6110.

| Regel | Konstant | Fil | Status |
|---|---|---|---|
| Potentiale → farts-multiplikator | `rateByPotential` (lineær interpolation via `youthRateForPotential`) | `riderProgression.js` | ✅ |
| Potentiale-overskuddet i bestanden udlignes | (udligningsplan hang på migrationen) | — | ⛔ bortfaldt, overskuddet består i prod |
| Potentiale-leddet fjernes fra PUBLICERET værdi for unge uden handelsevidens | #2798 | — | ⏳ ejer-retning 23/10: potentialet ud af værdien, glidende overgang til Udviklingsscore-historikken (spec #6110 §6) |

---

## 4. Loft-aftrapning med alder (peak og decline)

| Regel | Konstant | Fil |
|---|---|---|
| Absolut loft aftrappes efter `peakAge` | `taperedAbsoluteCap`, `CAP_TAPER_CONFIG` | `riderProgression.js` |
| Peak-alder pr. type | `PROGRESSION_CONFIG.peakAge`, `peakAgeForType` | `riderProgression.js` |
| Uden alder angivet → uændret loft (sikker default) | `taperedAbsoluteCap(cap, age=null)` returnerer `cap` | `riderProgression.js` |

> ⚠ **Kendt hul (spec 14/8, hul nr. 4, stadig åbent):** arvede ryttere over deres FORMEL-loft rammes ikke af aftrapningen. Se audit §C6.

> 🔄 **Besluttet afløst (3/10, ikke bygget):** tilbagegangen skal kunne bremses af løbsdage ("kilometer i benene", D-060, #6109). Se §11.

---

## 5. Løbsdags-motoren: træning og løb på samme dag

**Reglen (variant A, S1; ejer 24/9 i [#4850](https://github.com/NicolaiDolmer/CyclingZone/issues/4850), valgt efter simuleringen i PR #5640):** på en løbsdag kører en rytter løb ELLER træner, aldrig begge dele. Kører han en etape, udvikler han sig som efter et **mellem-pas** i de evner etapens profil kræver (bjerg → klatring, flad → spurt, enkeltstart → tempo osv.), de øvrige evner får den sædvanlige off-fokus-andel, og reglen **maks +1 pr. evne pr. løbsdag** gælder med carry-over. Bag flaget `ability_cap_per_date_enabled` (tændt ved S5-skiftet 25/10 sammen med Udvikling 2.0 del 1) gælder desuden **maks +1 pr. evne pr. rytter pr. dato** på tværs af datoens løbsdage og stier ([#6210](https://github.com/NicolaiDolmer/CyclingZone/issues/6210)); et holdskifte samme dato er dækket på live-stien, reserve-stien følger i #7084. Et klippet point bæres videre til næste dato. **Planen er ikke input** (ejer-dom 24/8). Ingen ekstra faktor oven på passet. Motor-detaljer og simuleringens tal: [`TRAINING_RULES.md` §6.2](TRAINING_RULES.md). Variant B (dagens intention som modifikator, #4632) lægges ovenpå når v4 tændes.

> 🔄 **Besluttet afløst (ejer 3/10, ikke bygget):** målt 29/9-2/10 giver mellem-passet kun omkring halvdelen af en hård træningsdag, så hjemmetræning plus hvile slår løb. Ny regel D-059: hård basis + tillæg i profil-evnerne, vægtet efter rolle (#5950). Se §11.

| Regel | Konstant | Fil | Status |
|---|---|---|---|
| Løbsdagens program = etapens profil-evner ved mellem-intensitet, off-fokus med | `raceDayProgram(profileType)`, `RACE_DAY_YIELD_CONFIG` | `backend/lib/raceDayYield.js` | 🚧 PR #5640, flip 28/9 |
| Løbsprofil → hvilke evner der udvikles (ukendt profil → `rolling`) | `RACE_PROFILE_ABILITY_MAP`, `RACE_DAY_FALLBACK_PROFILE` | `backend/lib/raceDayYield.js` | 🚧 PR #5640 |
| Udbyttet går gennem den samme tick som en træningsdag, med +1-loft | `applyDailyTick({ program: raceDayProgram(profil), hardDailyCap: 1 })` | `backend/lib/dailyTrainingEngine.js` | 🚧 PR #5654 |
| Hvem kørte hvilken etape på løbsdagen: resultater ⋈ kalender, ikke bindingen (den slettes ved `completed`) | `loadRaceDayStagesByRider` | `backend/lib/raceDayStageLookup.js` | 🚧 PR #5654 |
| Den gamle model (det planlagte pas × `devMult`) står i koden men kaldes ikke af motoren; sømmen til variant B | `RACE_DEV_CONFIG`, `applyRaceDevelopmentTick` | `backend/lib/dailyTraining.js` | ⏸ variant B (#4632) |
| Restitution + AI-paritet (D3+D4) er styret af feature-flag | `race_day_engine_enabled` i `app_config` | — | ✅ on siden 7/8 |
| Løbsdags-UDVIKLINGEN er styret af sit EGET flag; off = en rytter der kørte får hvile, intet tick, score-række "løb" | `race_day_development_enabled` i `app_config` | `backend/lib/raceDayDevelopmentFlag.js` | ⛔ off i S3 (#4277); flippes off → on 28/9 sammen med `training_tick_per_race_day` på ejer-go |
| Restitution justeres når `race_day_engine_enabled` er on | `RACE_DAY_ENGINE_RECOVERY_CONFIG` | `backend/lib/riderCondition.js` | ✅ |
| Trænings-UI'ets løbsdags-badge følger UDVIKLINGS-flaget, ikke motor-flaget | `racingToday` i `GET /api/training/me` | `backend/routes/api.js` | ✅ rettet i #4375 |
| `rest`-intensitet giver ingen udvikling på en TRÆNINGSDAG; på en løbsdag er planen ikke input, så Hvile-planen giver stadig løbsdagens udbytte | `abilityMult(ability, {intensity:"rest"})` → 0 | `dailyTraining.js` | ✅ |

> ✅ **Afvigelsen A4 er afgjort (ejer 24/9).** Spec 6/8 sagde at det planlagte pas ikke udføres på en løbsdag; den gamle kode brugte alligevel det planlagte pas × `devMult` som løbets udbytte, så en rytter på Hvile fik nul udvikling af at køre løb (målt 24/8, #4192: 1.520 ryttere på 103 hold). Ejerens dom 24/8: *"Hvis man kører løb eller træner, så kan man ikke begge dele."* Reglen ovenfor erstatter den gamle model; flaget var off i hele S3, så ingen spiller har set den gamle adfærd i S3. Flip-dagens verifikation (28/9): en rytter i et afsluttet endagsløb og én på et etapeløbs sidste etape skal have `race_day: true` i `training_day_runs.report` og en `rider_ability_race_day_history`-række med `source: race_development`, og ingen `daily_training`-række samme løbsdag.

---

## 6. Rating og scouting

**Scoutingrapportens liste pr. ryttertype (#9106, ejer 3/12, retning B; afløser #8900-særreglen):** Andres ryttere og frie ryttere viser **potentiale pr. type**: holdets skøn flyttet med typens afstand til den type, der har det højeste skøn, så intet typetal overstiger potentialet. Tallet vises aldrig under niveauet i dag, og efter peak-alderen er det lig niveauet i dag. Egne ryttere viser **prognose pr. type** fra samme beregning og samme gemte række som den samlede prognose (#9230, ejer 17/12), så den højeste type altid er det store tal, fra første dag på holdet. (Kun med `prognosis_trend_8604` slukket gælder den tidligere regel: samme anker som potentialet, og uden træningsgrundlag potentiale pr. type med en forklaringslinje.) En fri rytter er altid "en andens", så tilfældet med frie ryttere fra parkerede hold (#8900) kræver ingen særregel.

**Bunden under det viste potentiale (#9230, ejer 17/12):** skønnet skrives aldrig under rytterens lavest mulige top: samme regnestykke som det sande tal, men med spillets laveste potentiale (`lowestTopRating`). Bunden bygger kun på synlige evner, alder og type, så den røber intet skjult. Den ligger i det gemte tal (`potentialEstimateWriter.js`), så alle visninger, lister, sorteringen og prognosens startfart bruger det samme. Evnerne flytter sig dagligt, så den fulde prognosekørsel løfter dagligt de skøn, der er kommet under bunden; ordet og viden ændres ikke.

**Potentialet følger ikke datoen (#8810, ejer 22/12):** fra søndag 27/12-2026 lægger det sande tal kun den træning til, der er tilbage af sæsonen. Før blev der altid lagt en hel sæson til, så tallet steg gennem sæsonen og faldt ved skiftet. Potentialet flytter sig, når spejderen ved mere, og en anelse, når rytteren træner bedre eller dårligere end normalt. Skønnet, bunden og prognosens omregning af skønnet læser sæsonens forløb samme sted (`seasonCourse8810.ts`) og skal altid ændres samtidig.

**Nyt kig på en fuldt scoutet rytter (#8878, ejer 27/11: "Ja, når den er faldet"):** På øverste scoutingniveau må et hold kun kigge igen, når sikkerhedsordet, det selv ser, er faldet (#7455). Serveren afgør det med samme beregning som visningen, og knappen følger serverens svar. Kigget koster og varer som ét almindeligt kig og nulstiller faldet resten af kiggets sæson. Niveauet stiger ikke, men kigget tæller med, så antallet af kig kan overstige niveauet. Et hold har højst ét kig i gang på samme rytter og betaler kun for det. Egne ryttere kan ikke scoutes.

**Købte ryttere og viden (#8024, ejer 7/12 + 18/12; bag `bought_keeps_knowledge_8024`, slukket):** Med kontakten tændt (`mode: on`, `from` = tændingsdatoen) giver ethvert køb efter `from` holdet mindst ét kigs viden om rytteren. Det gælder auktion, handel, bytte, kontrakt med en kontraktløs rytter og en udskudt etapeløbsoverdragelse. Højere viden fra før købet beholdes, og intet falder. Der er ingen `learnSpeed` og ingen tilbagevirkende kraft: køb før `from` ændrer intet. Egne ryttere kan ikke scoutes. Serveren og køen afviser dem med `own_rider`, før noget betales. Står et kig i køen og er endnu ikke betalt, fjernes det gratis ved købet. Et betalt kig, der allerede er i gang, lander og giver den viden, der er betalt for, uden refusion (ejer 18/12). Viden om egne ryttere vokser derefter med træningen, og spilleren ser linjen "You learn more about your own riders as they train with you." Kode: `boughtRiderKnowledge8024.js`, `potentialEstimateWriter.js`, `scoutQueue.js`; migration `database/2026-12-17-8024-acquired-basis.sql`.

**Rytterdatabasens potentialesortering (#7924):** Med det gemte holdskøn i visningen sorteres hele det filtrerede sæt efter det viste skøn inklusive ratinggulvet, før siden afgrænses. Skjulte skøn ligger sidst i begge retninger. Sorteringen bruger kun det aktuelle holds skøn.

**Nyere beslutning har afløst støjkravet nedenfor:** TRAINING_RULES §13, ejer 6/9,
fastlægger ærlig træningsscore for egen manager fra dag ét og frafalder den
tidligere privatlivs-/støj-gate. De to historiske rækker om mere dagsstøj og
scouting afhængig af denne gate må derfor ikke bruges som aktuelle byggekrav.
Dette er en afstemning af designkilder, ikke bevis for at scoreomlægningen er live.
Andre spørgsmål om scouting og fremmede ryttere afgøres ikke af afstemningen.

| Regel | Fil | Status |
|---|---|---|
| Rating har historisk kørt to skalaer samtidig (ukalibreret og kalibreret) på forskellige flader | `weights/displayRecipes.js`, `scoutingReport.js` | se spec `2026-08-13-rating-fundament-v3-design.md` §1.1 — verificér nuværende status i koden før du regner med den er løst |
| Signatur-raten (§1) er ANKERET til dagens ratingniveau, ikke til spidsen | `ROLE_CLASS_RATE.signatur`, kommentar i `riderProgression.js` | ✅ ejer-ramme 15/8 (audit §C17): alle ender lidt lavere i snit, men agens-spændet (det manageren kan påvirke) vokser |
| Scouting-bånd maskeres FØR bias/halvbredde lægges på (rækkefølgen må ikke byttes) | `scoutingReport.js`, `scoutingInversionHarness.js` | ✅ |
| Dags-/sæson-seedet støj (træning, race-dag, skade, aldring, form-nulstilling) SKAL bruge `seededUnitMixed()`, ikke rå `seededUnit()` — rå FNV-1a blander for lidt når kun nøglens hale (dato eller sæsonnummer) ændrer sig, så samme rytter sad fast i samme tredjedel af `[0,1)` i uger/sæsoner ad gangen (målt 7/9: 25 % af ryttere med 0 "over"-dage/30 dage) | `seededUnitMixed()` i `riderProgression.js` | ✅ #4987 |
| **Pensionsrullet er et LØFTE, ikke støj.** `seededUnitMixed()`-kravet ovenfor gælder kun mens svaret rulles. Varslet ("går rytteren på pension når sæson N slutter?") afgøres ÉN gang og gemmes derefter på rytteren — `riders.retirement_notice_season` (sæsonen svaret gælder), `retirement_notice_after_season` (sæsonen han stopper efter, NULL = intet varsel) og `retirement_notice_given_at`. **ALLE TRE** brugerrettede kanaler LÆSER kolonnen — rytterkortet (`/api/riders/:id/retirement-status`), cutover-stien (`developRiderSeason` → `resolveSeasonRetirement`) og sæsonstartens indbakkebesked (`backend/scripts/dev/notifyRetirement2748.mjs`, #2748). Kun når frysningen mangler beregnes svaret, og så skrives det ned med det samme (visnings-stien og cutover skriver; notifikations-sweepen læser kun). Et skift af hash-funktionen kan derfor aldrig igen flytte et varsel midt i en sæson. **Tilføjer du en fjerde kanal, skal den læse `resolveNoticeFromRow` — ikke `announcedRetirementAfterSeason` direkte** | `backend/lib/retirementNotice.js`, `riderProgression.js`, `backend/scripts/dev/notifyRetirement2748.mjs`, `database/2026-09-10-5073-retirement-notice-column.sql` | ✅ #5073 (ejer-beslutning 10/9 kl. 16:05: "genopret løftet + gem varslet") |

### Historik: privatlivs-/støjgaten (afløst af TRAINING_RULES §13, ejer 6/9)

De to rækker herunder var aktive krav før TRAINING_RULES §13. De er **ikke** gældende byggekrav —
se noten ovenfor.

| Regel | Fil | Status |
|---|---|---|
| ~~Trænings-scorens dagsstøj skal hæves mod en privatlivs-gate (median ≥ X dage før potentiale kan aflæses)~~ | `noiseSpan` i `dailyTraining.js` | Historisk — afløst af TRAINING_RULES §13 (ærlig score fra dag ét) |
| ~~Scouting afslører kun RETNINGEN, aldrig niveauet~~ | — | Historisk — afhang af privatlivs-gaten ovenfor, som ikke længere er kravet |

---


**Pensionsvarsel ved sæsonskifte (#7235).** Visningskanalen bruger varslets egen sæson, også når næste sæson allerede er aktiv, mens pensionstrinnet stadig arbejder. Et uafviklet frosset ja bevares; garanteret pension uden gemt rul læses for den afsluttede sæson. Et frosset nej bliver ikke et gammelt ja. Allerede pensionerede ryttere får intet nyt varsel. API-svaret bærer `retirement_after_season` sammen med `announced_retirement`, og profilen bruger samme svargrundlag. Cutover-resolveren og pensionsreglerne er uændrede.

## 7. Specialiserings-gabet mellem bedste og næstbedste evne

Ejeren har et mål for hvor stort gabet mellem en rytters bedste og næstbedste evne bør være ved 28 år, og fravalgte eksplicit et højere niveau fordi det gør ryttere skrøbelige og straffer små trupper (kolliderer med [[project_no_punishment_for_strength]]). **Målt i prod 24/8 er gabet et flercifret multiplum af målet** fra midt-20'erne og op — se audit-filens §B13 for de faktiske tal. Verifikations-kravet fra 11/8 (kør harnesset mod ægte population + race-motoren FØR konstanterne låses) er aldrig indfriet.

> ⚠ **Forbehold fra spec'en selv:** de 28-33-årige i prod voksede ikke op under nuværende rater — de er i vid udstrækning seedet ved lancering (stock, ikke flow). Tallene beviser derfor ikke at dagens motor PRODUCERER det gab, kun at det er hvad spilleren ser i dag.

---

## 8. Hvad der håndhæver hvad

| Niveau | Hvad det fanger | Hvor |
|---|---|---|
| **Unit-tests (required CI-check `backend-tests`)** | regressioner i selve funktionerne (rate/tag-opslag, evne-registrets konsistens) | `riderProgression.test.js`, `dailyTrainingEngine.test.js`, `abilityRegistryGuards.test.js`, `scoutingReport.test.js` |
| **Engangs-harness (kørt manuelt, IKKE i CI)** | sim-scorecard før ship af én ændring | `rytterudviklingScorecard.js`, `curveHarness3564.mjs`, `measureBestType3372.js` + søskende, `scoutingInversionHarness.js` |
| **Spillervendte gates (kørt manuelt, IKKE i CI)** | de tal SPILLEREN faktisk ser (tag-fordeling, spring pr. dag, fart-forløb) mod ejerens egne grænser fra 15/8 | `backend/scripts/spillervendteGates3709.mjs` |
| **Tilbagevendende måling mod prod** | intet i dag | — |

Det sidste niveau er nøjagtig det hul kalenderen havde før [#4176](https://github.com/NicolaiDolmer/CyclingZone/issues/4176). `spillervendteGates3709.mjs` blev bygget netop fordi et fund uden gate ikke stopper noget — gates-rapporten 14/8 MÅLTE at 751 ryttere fik en evne over den lovede tærskel, men skrev det som "nyt fund" ved siden af fem grønne gates i stedet for at være en sjette gate der fejlede. Ingen af de tre kildespecs' succeskriterier (G1-G6, portene pr. trin, S1-S5) kører tilbagevendende mod prod i dag. Der er intet natligt workflow der måler progression/træning, i modsætning til kalenderens `.github/workflows/calendar-invariant-audit.yml`.

---

## 9. Kendte åbne modsigelser

| # | Modsigelse | Kilde |
|---|---|---|
| 1 | Spec 9/8's trin 1 (potentiale migreres 1-99) er overhalet af "tredje vej" (13/8), men spec'en er ikke rettet | audit §B1, §B2, §B7 |
| 2 | Rolle-taget blev leveret 14/8, rullet tilbage 15/8, genopbygget via #3709/#3798 — ikke genmålt mod de oprindelige kriterier | audit §C1, §B4 |
| 3 | ~~Planen er stadig input på en løbsdag, selvom spec 6/8 og ejerens dom 24/8 siger den ikke skal være det (A4)~~ **Afgjort 24/9 (variant A/S1, #4850):** etapens profil som mellem-pas, +1-loft, planen er ikke input. Live fra flippet 28/9 | denne fil §5, `TRAINING_RULES.md` §6.2 |
| 4 | Specialiserings-gabet er langt over det ejeren eksplicit fravalgte, verifikationskravet er aldrig indfriet | denne fil §7, audit §B13 |
| 4b | Beslutning 4 (9/8, absolut-niveau-kurve, top omkring 27) blev aldrig bygget ind i motoren; motoren er stadig alders-drevet, og en toptalent er næsten færdig som 21-årig. **Afgjort:** kurvemodel B (D-058) er live siden 25/10 (§11) | §11, #3564, #6110 |
| 4c | Ejer-valget 6/8 (løb lidt over det pas, det erstatter) står i koden, men kaldes ikke; løbsdag ≈ normalt pas. **Plan:** D-059, byg uge 41 | §5, §11, #5950 |
| 5 | "8 type-loftprofiler" (spec 9/8) findes ikke — der er én fælles rolleklasse-tabel for alle 8 typer | audit §B4 |
| 6 | Toprytterens form ("mesterlig i primæren, jævn i resten") er princip, ikke kalibreret profil pr. type | audit §B9 |
| 7 | Ingen af de tre kildespecs' succeskriterier er en tilbagevendende gate | denne fil §8, audit "Det vigtigste at kigge på" nr. 5 |
| 8 | Staff- og facilitets-stien (spec 14/8's eget hul nr. 7) er stadig åben, ikke undersøgt i denne fil | audit, sidste linje |
| 9 | ~~§6's `seededUnitMixed()`-krav gælder også pensionsrullet, men pensionsvarslet (#2700/#2748) beregnes on-the-fly ved hver visning og har ingen frysning.~~ **LØST** — ejer-beslutning 10/9 kl. 16:05 i [#5073](https://github.com/NicolaiDolmer/CyclingZone/issues/5073) (ordret: "A: genopret loeftet + gem varslet"). Varslet er nu en gemt kendsgerning på `riders` (§6, sidste række): rullet bruges kun til at afgøre svaret første gang, og både rytterkortet, cutover og sæsonstartens indbakkebesked (#2748) læser derefter kolonnen. Kun SSOT — GDD'ens beslutningslog (D-001–D-048) er uændret, fordi designet (pension mellem 36 og 40, varslet ved sæsonstart) aldrig blev ændret; det var implementeringen der lod svaret rulle om. Målingen bag: 58 af 229 ryttere i vinduet (36-39) skiftede svar da #4987/#4990 blev merged 7/9 (36 fik, 22 mistede; 38 af dem på menneskehold). **Mekanikken er merged, men reparationen er en ejer-gated ops-kørsel** (`OWNER_GO=1 … --execute`): indtil den er kørt, fryser hver visning af et rytterkort det NUVÆRENDE svar. Kørslen overskriver derfor bevidst markører for den aktive sæson (de kan kun stamme fra lazy freeze efter dette deploy) og rapporterer hvor mange der nåede at blive frosset først | [#5073](https://github.com/NicolaiDolmer/CyclingZone/issues/5073), `backend/lib/retirementNotice.js`, `scripts/ops/retirement-notice-freeze-5073.mjs` |

---

## 10. Kildedokumenter

**Primær status-kilde (byg intet uden at læse den først):** `docs/audits/2026-08-24-4192-traening-beslutningsliste.md` — 38 beslutninger, hver med bygget-status verificeret mod kode og prod 24/8.

**Design-specs (hensigt, ikke facit — kryds altid mod audit-filen og koden):**
- `docs/superpowers/specs/2026-08-06-loebsdags-model-design.md` (Løbsdags-modellen)
- `docs/superpowers/specs/2026-08-09-3564-progressionskaede-samlet-design.md` (Progressionskæden)
- `docs/superpowers/specs/2026-08-13-rating-fundament-v3-design.md` (Rating-fundamentet)
- `docs/superpowers/specs/2026-08-14-3659-rytterudvikling-og-traening-design.md` (Rytterudvikling og træning)
- `docs/superpowers/specs/2026-08-06-ryttertype-fundament-v2-design.md` (Ryttertype-fundamentet)
- `docs/superpowers/specs/2026-07-16-traening-ungdom-verdensklasse-addendum-design.md` (Ungdoms-addendum)
- `docs/superpowers/specs/2026-10-03-udvikling-2-design.md` (Udvikling 2.0: kurve B, løbsdag, tilbagegang; §11)

**Kode (verificér altid mod denne, aldrig mod en spec alene):**
`backend/lib/riderProgression.js` · `backend/lib/dailyTraining.js` · `backend/lib/dailyTrainingEngine.js` · `backend/lib/riderCondition.js` · `backend/lib/riderTypes.js` · `backend/lib/scoutingReport.js` · `backend/lib/abilityRegistry.js` · `backend/lib/weights/displayRecipes.js` · `backend/scripts/spillervendteGates3709.mjs`

---

## 11. Udvikling 2.0: besluttet 2-3/10, del 1 live siden S5-skiftet 25/10 (#6110)

> ⚠ **Status 26/10 (læst i prod `app_config`):** del 1 er live: kurve B (`development_curve_b`), aldring og kun-managerhold (`development_v2_aging_enabled`), maks +1 pr. evne pr. dato (`ability_cap_per_date_enabled`) er `on` siden 25/10, og potentiale som ét tal (`potential_single_number`) er `on`. Opdateret 4/11: løbsdagens rolletillæg D-059 (#5950) er live siden 31/10 (variant A), og potentialet vises som ét fælles bånd (#6853), ikke som ét tal (byggetrin 2-6 ikke bygget). Endnu IKKE live: tilbagegang der kan bremses D-060 (#6109), Udviklingsscore (`development_score_v2`) og catch-up (`race_day_catchup_enabled`), begge `off`. Dér gælder §5 og §4 som de står. Denne sektion er den ejer-besluttede retning; detaljer og design-kort i [spec 3/10](superpowers/specs/2026-10-03-udvikling-2-design.md). Tal kun privat i `balance-internals/2026-10-03-udvikling-2/`.

| Regel (besluttet) | Afløser | Issue | Status |
|---|---|---|---|
| **Kurvemodel B (D-058):** fart = niveau (hvert point dyrere jo tættere på 100) × potentiale × belastningsevne. Alder er ikke længere turbo, kun belastningsevne for de helt unge. Større sværhedsforskel lav/høj end i dag. Mål: omkring 60 % ved 22, omkring 85 % ved 25, top 27-28 | afstand-til-loft × `growthFractionByAge` × `youthMultiplier` (§1) | #3564 | ✅ live 25/10 (`development_curve_b`, ejer-go #7153) |
| **Løbsdag (D-059):** hård basis + tillæg i etapens profil-evner, vægtet efter rolle (kaptajn/angriber, hjælper). Planen er fortsat ikke input | variant A's mellem-pas (§5) | #5950 | ✅ rolletillægget live 31/10 (`race_day_role_yield_enabled`); underkontakten for basisdagen (`race_day_role_base_day_enabled`) er `off`. Ejer 4/11: variant B, opgaverne genskabes fra det rytteren faktisk kørte; opgavetabellen gennemgås med ejeren før byg |
| **Tilbagegang (D-060):** løbsdage bremser faldet ved sæsonskiftet; stilstandsår overvejes | fast alderstrappe ved skiftet (§4) | #6109 | ⏳ design D4, første effekt S4→S5 |
| **Ingen udvikling uden for managerhold (D6, ejer 11/10):** AI-ryttere og frie ryttere udvikler sig ikke, hverken dagligt eller ved sæsonskiftet; de falder stadig med alderen (D4). En rytter der kommer til et managerhold, udvikler sig fra dagen efter. Afløser 3/10-retningen "én kurve for alle" | sæsonvækst for ikke-menneskehold | #6059 · #6110 D6 | ✅ live 25/10: `development_v2_aging_enabled` fjernede sæsonhoppet ved skiftet (D7, #6499) |
| **Eksisterende ryttere:** anbefalet kun fremadrettet | — | #6110 D5 | ❓ ejer-kort |

Fravalgt 3/10: model A (ren niveau-kurve uden alder). Lave niveauer er billige, så de unge ville stadig være næsten færdige som 21-årige.

### 11.1 XP-modellen: aldersforløb, aldring og datoreglen +1, undtagelsesvis +2 (bag `development_xp_model`, tændt)

XP-modellen ([spec 6/11](superpowers/specs/2026-11-06-6110-xp-udvikling-design.md), `backend/lib/developmentXp.ts`) er live siden 21/11 (model E, #6110). Disse ejervalg gælder (ejer 18-21/11, afløser R5 fra 12/11 og 14/11 og "ung" i R16). §4 og §11 beskriver modellen før XP, medmindre andet står i rækken. Tallene står kun privat i `balance-internals/6110/` (hard rule 17); dommerens prøve er `backend/lib/dommer6110.private-parametre.test.js`.

| Regel (ejer) | Hvad det betyder | Hvor |
|---|---|---|
| **E1 aldersforløb (18/11, afløser R5 fra 12/11 + 14/11):** XP er ens hele karrieren, undtagen et lille, sent sikkerhedsnet, ens for fysiske og mentale evner. Alder bestemmer ikke udviklingshastigheden; prisen gør | Kurven pr. alder er et resultat af prisen, potentialets XP og typens andel, aldrig en regel | `ageShare` i de private params |
| **E4/E5 aldring under XP (19/11, kandidat B):** kroppens fald ved sæsonskiftet begynder tidligere end dagens trappe (spillertekst: toppen sidst i 20'erne, kroppen ældes langsomt fra 29), og teknik og mentale evner får et lille, sent fald. Begge bremses af løbsdage og hårde dage som i dag, medmindre talfilen kalibrerer bremsen (se rækken om den kalibrerbare løbsbremse). Afløser under XP §4's "intet fald til og med 30" og "mentale evner falder aldrig" | Dagens model (`AGING_V2_CONFIG`) er uændret, så længe XP er slukket for skiftets dato | talfilens `aging` (`validAging`) → `xpAgingConfig` → `developRiderSeasonV2`; skiftet læser reglen for den nye sæsons startdato i dansk tid (`seasonTransitionDate`, `loadXpAgingCfg`) |
| **G3a aldring i procent + slid (ejer 20/11, afløser E4/E5 kandidat B, når talfilen bruger procent-formen):** ved sæsonskiftet taber de fysiske evner og brosten en glidende procent af deres egen værdi, stigende med kroppens alder; teknik og mentale evner mindre og senere; løbsdage bremser som i dag eller som talfilen kalibrerer. Intet fald til og med 30 (plateau). Det tabte registreres som **slid** pr. rytter pr. evne (data). Under model E (ejervalg 21/11, #6110) står talfilen uden `distance`, så sliddet ikke sænker noget XP-mål: rytteren tjener samme XP som før, og træningen kan hente noget af faldet igen. Faldet sker kun ved sæsonskiftet, aldrig ved tænding eller midt i en sæson. **Undtagelse (ejer 16/12 + 22/12, #8531, bag slukket kontakt `gradual_aging_8531`):** med kontakten tændt regnes det samme fald ved skiftet, men det falder ét point ad gangen gennem sæsonen (TRAINING_RULES §13.13). Topalder, plateau og nedgang er dommerkrav i [G3a-spec'en](superpowers/specs/2026-11-20-6110-potentiale-p-og-udvikling-g3a-design.md) §4, som er SSOT for topalderen | Talfilen understøtter både kandidat B's trin-form og procent-formen; procent-formen valideres (plateau til og med 30, satsen falder aldrig med alderen, teknik/mentale aldrig over de fysiske, loft pr. sæson) | `backend/lib/riderWear6110.js` (validering, slid, `loadRiderWear`), `riderProgression.js` (`developPercentAging`), `riderProgressionEngine.js`, tabellen `rider_wear` |
| **Kalibrerbar løbsbremse (ejervalg 21/11, #8531):** ejeren vil have en mildere løbsbremse. Talfilens `aging` (begge former) kan derfor sætte `brakeLoadDays` (antal løbsdage, der fjerner hele faldet) og `hardTrainingDayWeight` (hvor meget en hård træningsdag tæller som en løbsdag) | Udeladt felt = dagens værdi fra `AGING_V2_CONFIG`, bit-identisk. Sat felt valideres: `brakeLoadDays` over 0 og højst et loft, `hardTrainingDayWeight` mellem 0 og et loft; et ugyldigt felt afviser hele talfilen (fail-safe). Gælder kun, når XP er tændt for skiftets dato | `riderWear6110.validateXpAgingBrake` → `riderProgression.xpAgingConfig` → `agingBrake` |
| **R16 ingen store spring (12/11), løst med en datoregel pr. evne (ejervalg 16/11, afløser prisbunden fra valg A 14/11; strammet med ejervalg A på Fable-fund 4 samme aften):** en evne stiger aldrig 3 point eller mere på én dato, heller ikke på løbsdage og enkeltstart, hvor løbsdags-gulvet (R15b) lægger løftet i etapens få evner | Motoren køber som standard højst **1** point pr. evne pr. dato på tværs af datoens ticks (Træn nu, aftenkørslen, løbsdags-aksen). **+2** kun når begge gælder: rytteren er et toptalent, og evnen er meget lav ved datoens start (så tallet står fast hele datoen), uanset alder (E10, ejer 19/11; afløser kravet "ung"). Grænserne for "toptalent" og "meget lav" står kun i talfilen (`datePlus2`); en ældre talfil kan stadig have en aldersgrænse (`maxAge`, valgfri). Mangler felterne, eller er potentiale ukendt, gælder +1 for alle. XP ud over grænsen bliver stående på bjælken, omregnet til den nye pris, og købes de næste datoer. Der er ingen prisbund; en talfil med en bund afvises (motoren falder tilbage). Tændingsnattens udbetaling af gemt fremgang er undtaget (valg 2 = A), og en rytter, der ikke udviklede sig den nat (skadet, bunden hviledag), får samme undtagelse på sin første XP-dato (ejervalg B 19/11, `developmentXpFirstDate.js`). Lidt mere XP til alle og ekstra til de største talenter (valg 3 = B, tal private) | `developmentXpTick` + `xpDatePointCap` (`XP_POINTS_PER_DATE`, `XP_MAX_POINTS_PER_DATE`) + `validateDevelopmentXpParams`; standardkarrieren i `developmentXpExpectedTop.ts` |
| **Én prognose (ejer 17/12, #9230; afløser beregningen fra 27/11, #8604), bag `prognosis_trend_8604`:** én beregning giver alle otte typer og det store tal, og **det store tal er altid den højeste type**. Prognosen er toppen, før faldet, hvis rytteren træner videre, som han har gjort. Farten måles i afregnet XP (løb tæller som træning, gamle holds datoer med, skade og sygdom ikke), størst vægt på de seneste dage. Få datoer blandes med normal træning for det synlige skøn, og vægten måles pr. aldersgruppe, fordi de yngstes første datoer siger mindre om resten (en gruppe med for få ryttere beholder sin sidst gemte måling); historik fra før XP-systemet bruges ikke. En usædvanlig fart glider delvist tilbage mod normal træning. Sæsonens rigtige antal træningsdatoer, motorens trinpris, aldringen fordelt over sæsonens datoer. Før faldet har hver type sin egen top; når faldet er begyndt, aflæses alle typer på samme dato præcis én sæson frem (niveauet næste sæson; tallet falder én gang ved sæsonskiftet, ejer 18/12, #9511; er sæsonens fald lagt i en plan med gradvis aldring (#8531), sker det i stedet gennem sæsonen, og prognosen trækker kun den del, der mangler, fra det almindelige forventede fald og aldrig fra rytterens egen plan, ejer 22/12, #8810), og tallene hedder stadig bare "Prognose". Ingen lofter: prognosen må overstige potentialet (forklares kun i Hjælp, ejer 17/12). Ingen bånd. Kun egne ryttere. Vægtene måles igen på alle ryttere ved hver fuld kørsel | Påvirker aldrig værdi, løn, auktioner eller computerhold. Tændt er den den eneste prognose: en rytter uden række har ingen, indtil timekørslen har regnet den. En række fra en ældre beregning viser ingen typeliste. Slukket = den tidligere fart-prognose bit for bit (frossen golden) | `backend/lib/prognosisTrend8604.js` (beregning, læsning), `prognosisTrendSweep.js` (batch, vagt på gemte rækker), tabellen `rider_prognosis_trend` (`value`, `types`, `horizon`) |
| **Prognosens og potentialets vej gemmes (ejer 22/12, #2490 + #9664), bag slukket kontakt `rider_history_2490`:** hver ændring af det store tal, en type, horisonten eller beregningen får sin egen række med dato, også når ingen har åbnet siden. Et før og et efter er altid to tal, spillet faktisk har vist eller regnet den dag; et gammelt tal regnes aldrig baglæns med dagens model. Ny horisont, ny beregning og ny sæson kan ses på rækken, så de aldrig ligner træning. Sælges rytteren, slutter holdets prognose næste morgen, når prognoserne regnes; holdets skøn over potentialet bliver stående, som det gør i dag. Det nye hold får kun sine egne rækker | Kun lageret: intet vises endnu, og visningen hører til #9230. Hvad der gemmes, og hvem der må læse det, står i TRAINING_RULES §13.14 | `rider_prognosis_history` og `rider_potential_history` (`database/2026-12-23-2490-rider-history.sql`) |

Prøvekørslen (`backend/scripts/dev/tenSeasonSim6110.mjs`, #7757) læser dagsvariationen samme sted som motoren (`xp.variation`) og regner løbsdage som motoren, inklusive R15b, så R16 også måles på løbsdatoer og enkeltstart, før der tændes.

### Dyrere evnepoint mod toppen (#9322, forberedt)

XP-indtjeningen følger stadig rytterens medfødte potentiale. Hvert evnepoint
koster mere end det forrige. Talfilen kan lægge en jævnt voksende stigning oven
i grundprisen over et knæk. Udvikling, udviklingsscore, XP-teksten på bjælken
og prognosens fremskrivning bruger udviklingsprisen.

Potentialeskønnet, dets bund, potentialet pr. type, akademiets bånd og
oversættelsen fra vist potentiale til prognosens startfart bruger
`potentialPrice` i den private `development_xp_params`. Et prisknæk kræver en
gyldig referencepris. Ældre talfiler bruger deres hidtidige `price`.
Rytterens medfødte potentiale står fast. Skønnet kan fortsat flytte sig med
rytterens evner og spejderens viden. En fejl i XP-konfigurationen for en dato,
hvor den skal bruges, udløser en alarm og lader det gemte potentialeskøn stå.

Bjælken gemmes som en andel af næste point. Ved et filskift bliver de viste
XP-beløb beregnet til den aktuelle udviklingspris, og bjælkens fyld følger den
gemte andel med den hidtidige visningsafrunding. Ved tilbagerulning gendannes
den hidtidige talfil, før koden eventuelt rulles tilbage. I begge retninger
beholdes evner og gemte andele. Der køres ingen omregning, efterbetaling eller
genafregning.

Det valgfrie felt `raceDayXpMultiplier` skalerer løbsdagens samlede XP efter
begge løbsdagsgulve og rolletillægget. Samme faktor gælder alle roller og
etapetyper. Udelades feltet, gælder det hidtidige udbytte. Indstillingen
gælder kun løbsdage med XP-udvikling og ændrer hverken potentiale eller skøn.

#### Skal være løst før tænding

- **Potentialet må ikke synke af den nye pris.** Skønnets sande tal regnes i dag
  forfra ud fra evnerne nu og med den gamle pris resten af karrieren. En rytter,
  der har udviklet sig til den nye pris, er bagud på den beregning, så tallet kan
  falde år for år hos de største talenter. Det skal rettes og prøves over flere
  sæsoner. Prøven med potentialet på selve skiftedagen er ikke nok.
- **Spillerteksterne skal rettes i samme skridt.** `rider.json` og `help.json`
  (alle sprog) siger, at potentialet er det, han når ved fuld udvikling. Med den
  nye pris når nogle ryttere det ikke.
- **Klassementets opskrift (#9006) skal være slået igennem og målt først.**

#### Tænding og tilbagerulning

1. Deploy koden med den hidtidige talfil, og bekræft at alle instanser kører
   den nye udgave. Gem den hidtidige fil til tilbagerulning.
2. Afstem de forventede hold mod `training_date_work` for datoen. Hvert hold
   skal stå som `complete`, også efter genoptagelser og forsinkelser. Afklar
   efterslæb før skiftet, og skift inden næste dato begynder at afregne.
3. Valider den private fil med `backend/scripts/ops/setPrivateConfig.mjs` i
   dry-run. Brug den hidtidige pris som `potentialPrice` og den nye pris med
   knæk som `price`. Medtag løbsdagsfaktoren, hvis den skal tændes samtidig.
   Efter ejerens go skiftes filen. Bekræft tilbagelæsningens hash.
4. Indstillingen bliver i processernes hukommelse i op til 60 sekunder.
   Vent mindst én hel cacheperiode og bekræft, at de relevante processer har
   læst den nye konfiguration, før næste afregning.
5. Kontrollér næste dato efter skiftet. Sammenhold kvitteringer for træning og
   løb, de aktuelle XP-bjælker og potentialet. Kontrollér prognosen efter næste
   fulde prognosekørsel. Bekræft, at alle hold igen afregnes, og kontrollér
   loggen for konfigurationsfejl og oversprungne potentialeskøn.
6. Ved tilbagerulning skiftes den private talfil tilbage først. Vent igen på
   cacheudløb og bekræft den hidtidige fil på de relevante processer. Efter
   filskiftet må koden aldrig rulles tilbage forbi denne udgave, før
   talfilen er skiftet tilbage. Allerede afregnede datoer genafregnes ikke.

En godkendt kompensation, der endnu ikke er kørt, skal beregnes igen med den
gældende talfil og godkendes på ny før udførelse. Det gælder ved både tænding
og tilbagerulning.

