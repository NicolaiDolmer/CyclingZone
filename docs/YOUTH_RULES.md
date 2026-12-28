# Ungdommens regler: akademi, junior, U23 og senior - SSOT

## Træningsopgørelse efter ungdomsløb (#5888, 29/9)

U23 og junior bruger samme dagsaktivitetsregel som senior: endagsløbets GC er løbsaktivitet, og en gemt udtagelse uden plads i det faktiske første startfelt tvinger ikke rytteren til hvile. Kun et uforanderligt startsnapshot kan bevise den manglende start; fravær i resultatlisten kan ikke. Manglende eller ulæseligt datagrundlag frigiver aldrig en ukendt deltager. Skadereglen består. Kontrakten ejes af [TRAINING_RULES.md](TRAINING_RULES.md#integritet-i-dagsaktiviteten-5888-299).


> **GDD-retning, ejer 10/9 2026:** Egen ungdomsudvikling skal kunne vælges fra som
> klubstrategi. En købeklub med minimal egen ungdomsindsats er en fuldgyldig vej,
> ligesom talentfabrikken er et legitimt slutmål. Ungdom kan være vigtigt for den
> fælles verden uden at være et nødvendigt individuelt succeskrav. Se
> [GDD](GAME_DESIGN_DOCUMENT.md) og [D-001/D-008](design/gdd/DECISIONS.md).
> Konkrete trupregler, omkostninger og flows nedenfor ændres ikke af dette principvalg;
> deres sammenhæng med retningen skal efterprøves under designgennemgangen.
> **D-032 (Claude Code, 10/9):** ungdomstruppernes kapacitet = samme grundloft pr.
> trup for alle + købte facilitetstrin med stigende drift; aldrig af division. Se §6 pkt. 1.
> **D-039 (Claude Code, 10/9, ejerens ord):** søndagens kuld får overvægt mod klubbens
> ønskede profil (nationalitet/region + ryttertype), aldrig udelukkende; driveren er
> akademifaciliteten (samme trin som D-032), ikke scoutniveau; potentialefordelingen er ens
> for alle. §2.3/§4's intake-mekanik (2 kandidater, 7 dage, ungdomsauktion) er uændret indtil
> slice-spec. Se [D-039](design/gdd/DECISIONS.md).

> **Følg udviklede ryttere, ejer 10/9 (D-011):** Den fremtidige automatiske kreds
> skal omfatte eget akademi samt unge købt og udviklet en væsentlig del af
> karrieren hos klubben. "Fra vores akademi" og "udviklet hos os" skal være
> tydeligt adskilt. **D-012, samme dag:** "Udviklet hos os" kræver mindst tre
> sæsoners samlet ungdomstid hos klubben frem til og med U23-perioden; opholdstid,
> ikke målt evnefremgang, er grundlaget. Opgørelse af delvise sæsoner, historiske
> data, flade og begivenheder afventer design.
> [R-001/D-011/D-012](design/gdd/DECISIONS.md) bevarer intentionen;
> dette er ikke en påstand om leveret funktionalitet eller godkendelse til build.
> **D-013:** offentlig klubhistorik og eget manageroverblik; synlighedens regel
> står i [SOCIAL_RULES](SOCIAL_RULES.md), som læses sammen med denne afgrænsning.
> **D-015:** flere klubber, der opfylder kriteriet, vises som udviklingsklubber
> med opholdsperioder og kan følge rytteren automatisk. Akademioprindelsen
> bliver hos den oprindelige akademiklub; der udpeges ikke én vigtigste udvikler.

> **Læs denne FØR enhver opgave der rører akademiet, intake, ungdomsauktionen, graduering,
> flyt mellem trupper, aldersgrænser for hold og løb, eller "kommer snart"-flader for
> ungdomsholdene.** Området blev født uden SSOT: reglerne lå i tre design-specs
> (18/6, 11/7, 16/7), i `FEATURE_STATUS.md` og i kodekommentarer. Hard rule 30(d) i
> `AGENTS.md` kræver at et område har sit dokument. Dette er det. Oprettet 2/9 2026 under
> ejer-brainstormen samme dag (spec: `docs/superpowers/specs/2026-09-02-akademi-tre-trupper-design.md`).
>
> **Denne fil beskriver KLUBBENS UNGDOMSSTRUKTUR: hvem der må stå hvor, hvornår en rytter
> skal flyttes, hvad en plads koster i princippet, og hvad spilleren må se før strukturen er
> bygget.** Den beskriver IKKE hvordan unge ryttere skabes (det er
> [`RIDER_GENERATION.md`](RIDER_GENERATION.md)), hvordan de udvikler sig
> ([`PROGRESSION_RULES.md`](PROGRESSION_RULES.md) + [`TRAINING_RULES.md`](TRAINING_RULES.md)),
> eller hvad de er værd ([`ECONOMY_RULES.md`](ECONOMY_RULES.md)). De fire filer må ikke
> duplikere hinanden.
>
> **Præcise beløb, rater og lofter der er balance-følsomme står IKKE i denne fil** (hard rule
> 17, [#3436](https://github.com/NicolaiDolmer/CyclingZone/issues/3436)). Aldersgrænser,
> trupstørrelser og flag-tilstande er strukturregler og står ordret.
>
> Verificeret mod kode på `main` og mod issues **2/9 2026**, §2/§4/§6/§7 opdateret **15/9 2026**
> med slice 1 ([#4619](https://github.com/NicolaiDolmer/CyclingZone/issues/4619): `riders.squad`,
> loft pr. trup, to graduerings-overgange), og **23/9 2026** med A6-generatoren og C1-målingen
> ([#5518](https://github.com/NicolaiDolmer/CyclingZone/issues/5518)). Målbilledet (§2) er ejer-låst;
> byggestatus (§4) er hvad der faktisk kører.

---

## 1. Ordene (EN først, DA under; ejer-valgt 2/9)

| EN | DA | Hvad det er |
|---|---|---|
| Academy | Akademi | Klubbens ungdomsafdeling. Paraplyen over intake, Junior team og U23 team. **Siden "Academy" viser optag og regnskab; trupperne har egne sider** (ejer 2/9, handoff, se §2.6) |
| Intake | Intake-kuld | Kandidater tilbudt klubben (i dag hver søndag). Ikke en trup |
| Class of S{n} | Årgang S{n} | Mærke på alle ryttere der kom ind i samme sæson (`riders.generation_tag`). Ikke en trup |
| Junior team | Juniorhold | Trup med aldersloft. Sæsonalder 16-18. Løbsberettiget fra 16 (ejer 24/9; før 17, UCI junior = U19) |
| U23 team | U23-hold | Trup med aldersloft. Sæsonalder 19-22 (koden: `isU23ForSeason`, "under 23") |
| Senior team | Seniorhold | Truppen uden aldersloft. 30-cap som i dag |

Alder er altid **sæsonalder** fra `backend/lib/riderSeasonAge.js` (referenceår pr. sæson, S3 = 2028), aldrig kalenderalder. Se `PROGRESSION_RULES.md` for aldring.

---

## 2. Målbilledet (ejer-låst 16/7, præciseret 2/9)

Ejer 16/7, ordret: *"Spillet skal have Senior løb, U23 løb og Junior løb. Ligesom i virkeligheden. Hvert hold har et akademi med nye årgange der løbende kommer ind."* (addendum-spec 16/7 §1, epic [#2492](https://github.com/NicolaiDolmer/CyclingZone/issues/2492)). Brainstormen 2/9 svarede på de seks åbne parametre fra addendum §7 og præciserede strukturen:

### 2.1 Tre trupper, ét akademi

```
Intake (tilbud)  →  Junior team 16-18  →  U23 team 19-22  →  Senior team 23+
                    (juniorløb)           (U23-løb)           (senior-løb)
                    └──── Akademiet = paraplyen over de to ungdomstrupper ────┘
```

| Regel | Beslutning | Kilde |
|---|---|---|
| Akademiet er en paraply, ikke en trup | Der findes ikke en fjerde "akademi-trup". Akademi-siden viser optag og regnskab; Junior team og U23 team er egne sider i Klubhus-navigationen (§2.6, ejer 2/9 handoff, amenderer svar 1's "én side") | ejer 2/9, svar 1 (A+B) + handoff 2/9 |
| Akademi-siden har ingen rytterliste | **BYGGET (#6155, ejer 4/10 + 9/11):** sektionen "Academy roster"/"Akademihold" er fjernet. Siden viser optag, profilkort, regnskab og to links til U23-siden og Juniorsiden med antal/plads (`squadCapRows`). Flyt og fyring sker på rytterprofilen ("Move squad" + Release) | ejer 4/10 (#6155) + 9/11 (#7932) |
| Hentet talent og fuld juniortrup | **BYGGET (#6155, ejer 9/11):** et signeret intake-talent (også bestyrelsens gave-kuld) placeres efter alder (`academyPlacementSquad`). Er juniortruppen fuld, lander han på U23, når hans sæsonalder er højst U23's aldersloft og U23 har plads; manageren skal ikke først flytte en rytter. Prøve-rækkefølgen bor i `squads.js` `academyIntakePlacementSquads` (junior, så U23); `signAcademyCandidate` går kun videre ved `academy_full`, som RPC'en afviser før enhver skrivning og debitering. Ukendt fødselsdato giver kun junior (intet gæt opad); en U23-alder prøver aldrig junior. Frontend-spejlet er `academyLandingSquad` i `squadCaps.ts`: kortet spærres kun, når alle mulige trupper er fulde, og siger at han kommer på U23-holdet. Ved intake prøves senior til sidst for en kandidat med kendt alder (#8605), hvis seniortruppen og klubben har plads efter #8034, inklusive reserverede pladser. Optagelsens betaling og tilbudsstatus ændres i samme transaktion. Seniorplaceringen giver en almindelig seniorrytter og bruger intake-kontrakten | ejer 9/11 (#7932) |
| 16-årige | Alle ryttere i juniortruppen (16-18) må køre juniorløb (ejer 24/9) | ejer 24/9, #5645 |
| Junior team | Sæsonalder 16-18. Bliver rytteren 19, skal han ud | ejer 2/9, svar 2 ("junior max 18") |
| U23 team | Sæsonalder 19-22. Bliver rytteren 23, skal han ud | ejer 2/9, svar 2; matcher `isU23ForSeason` |
| Senior team | Ingen aldersgrænse, 30-cap uændret | `GAME_INVARIANTS.md` |
| En rytter tilhører præcis én trup ad gangen | Truppen afgør hvilken kalender han kører (§2.3). **BYGGET (#4619, slice 1):** `riders.squad` (`senior`/`u23`/`junior`) bærer den. Aldersgrænser + `squadForSeasonAge()` bor i `backend/lib/squads.js`, som selv kalder `riderSeasonAge.js` — aldersformlen findes ét sted og beregnes ALDRIG i SQL. `riders.is_academy` bliver stående i en overgangsperiode og vedligeholdes som `squad <> 'senior'` (35+ kaldsteder + RLS-funktionen `is_offered_intake_rider()`); de to felter skrives altid sammen | addendum 16/7 §1.1 · #4619 |
| AI-hold har også Junior team og U23 team | Tynde felter fyldes med AI. Samme maskine som verdens-influx (#2064) | addendum 16/7 §1.1, ejer-låst |
| AI-holdenes U23-trupper fødes ÉN gang | **Ryttere fødes stadig som 16-årige i akademiet.** Ved S4-cutover genereres derudover én U23-trup pr. AI-hold, så U23-kalenderens løb har køreklare felter fra dag ét (D-054 §10.4). Efter cutover fyldes truppen af akademiet, der graduerer opad — der er ingen løbende U23-fødsel. Fødslen bruger sit EGET bånd (`U23_BIRTH_BAND`), ikke akademiets: akademiets bånd er kalibreret til 16-21, hvor mætningen mod loftet er en tilsigtet invariant (G5), og lånt til U23-aldrene ville alderen holde op med at betyde noget. **Ejer-valg 18/9 (#5376), variant A:** U23-båndet arver akademiets forankring, alders-rampe og spredning og afviger KUN på loftet; akademiets bånd og G5 er urørte. Selve genereringen er en ejer-gated engangs-handling og køres aldrig som sideeffekt. Detaljer: [`RIDER_GENERATION.md` §8b2](RIDER_GENERATION.md). **Generatoren er BYGGET (#5518), ikke kørt:** `backend/scripts/generateYouthSquadsS4.js`, dry-run default, `--apply` kræver `--owner-go` og at målsæsonen er aktiv. Antallet af AI-juniorer pr. hold er et påkrævet argument uden default (ejer-valg). Regler: [`RIDER_GENERATION.md` §8b3](RIDER_GENERATION.md) | ejer 18/9, #5376 · #5518 |

### 2.2 Flyt mellem trupper (ejer 2/9, svar 2)

Ejer, ordret: *"Spilleren skal som udgangspunkt selv vælge hvor rytterne er. [...] Man kan behandle alle sine ryttere ens. Ens kontrakter, lønninger, alle kan sælges på auktioner, alle kan forlænges med, alle kan sælges på transfer mv. Og det skal være muligt selv at flytte rytterne rundt."*

| Regel | Beslutning |
|---|---|
| Opad er altid tilladt | En 17-årig må stå på U23 team, en 20-årig på Senior team. Kræver ledig plads i mål-truppen |
| Nedad kun inden for aldersloftet | En 24-årig kan ikke flyttes til U23 team. En 19-årig kan ikke flyttes til Junior team |
| Automatisk oprykning (#7323, ejer 24/11) | Ved sæsonskiftet rykkes juniorer op på U23 ved sæsonalder 19 og U23-ryttere op på senior ved 23. Kontrakt, løn og igangværende salg følger rytteren. Oprykningen gennemføres ved fuld måltrup. |
| Trup over loftet efter oprykning | Truppen kan fortsat køre løb, træne og sælge. Nye bud, køb og frivillige flytninger ind i truppen kræver en ledig plads. Ingen frist, bøde eller tvangssalg som følge af oprykningen. |
| Overgang fra S5 | Åbne gradueringsrækker lukkes som oprykket eller udløbet og beholdes som historik. Afventende oprykning fjernes. En auktion, der startede som gradueringssalg, fortsætter som et almindeligt salg med samme frist og bud. |
| Samlet sæsonbesked (#8397) | Beskeden viser, hvem der rykkede op til hvilken trup. Ved overtal linker den til den berørte trup. |
| Flyt er gratis og øjeblikkeligt | Ingen transfervindue, ingen gebyr. Rytteren beholder kontrakt og løn (§2.4). Kan ikke flyttes mens han er i aktiv auktion eller midt i et etapeløb (dagens gates i `academyTransfer.js` bevares). **En åben transferliste-annonce blokerer ikke** (#5917, ejer 4/10): listingen følger rytteren mellem senior, U23 og junior og står uændret (`database/2026-10-10-5917-demote-allow-listed.sql`). Auktionslåsen er en særskilt ejerbeslutning |
| 1 rytter = 1 løb pr. løbsdag | Urørt. Flyt midt på en løbsdag ændrer ikke dagens udtagelse. **Låst af "Træn nu" (#9499, ejer 17/12):** en rytter med plads i et løb, der ikke er startet, på låsens dato kan ikke flyttes eller fyres, før løbet er slut (409 `rider_locked_for_race_move`/`_release`, `lockedRiderRace9499.js`). En rytter uden lås må flyttes; dialogen nævner løbene, starttiden og om holdet kommer under 6. Trin 2 (planlagt flytning og fyring med reserveret plads) følger |

### 2.3 Ungdomsløb (ejer 2/9, svar 4 og 5)

| Regel | Beslutning |
|---|---|
| Egen kalender pr. tier | Junior-løb for Junior team, U23-løb for U23 team, på samme race-motor som senior. Vil du have en U23-rytter i et seniorløb, flytter du ham til Senior team |
| Udtagelse | Frivillig som i dag: assistentens auto-udtagelse er standard, manuel udtagelse når spilleren vil (`ASSISTANT_RULES.md`) |
| Alder afgør ungdomsløb ([#6964](https://github.com/NicolaiDolmer/CyclingZone/issues/6964), ejer 20/10) | Juniorløb: kun ryttere med sæsonalder inden for junior-grænsen (≤ 18). U23-løb: kun ryttere under U23-grænsen (≤ 22); en junior på U23-holdet må køre U23 (§2.2). Truppen er stadig et krav, men ikke nok: en for gammel rytter kan hverken udtages manuelt, auto-udtages eller autofyldes ved løbsstart, uanset trup. Udtagelsespanelet viser ham som ikke-udtagelig ("Over age limit"), manuel udtagelse afvises med `selection_rider_over_age`, og motoren dropper en committet entry før start (et igangværende etapeløbs felt er låst, #1825). Grænser og alder: `squads.SQUAD_MAX_AGE` + `riderSeasonAge.ageForSeason`, samme kilder som sæsonskiftet; ukendt alder = ikke berettiget. Én regel: `riderEligibility.isWithinRaceAgeLimit` / `applyRiderEligibilityFilter({ seasonNumber })` |
| Fravælg løb pr. trup ([#5944](https://github.com/NicolaiDolmer/CyclingZone/issues/5944), ejer-go 1/10) | Ét valg pr. ungdomstrup (U23, junior) pr. hold i trup-sidens sidehoved: *Enter races* (standard, uændret) / *Train only*. Train only: assistenten udtager ikke truppen, og manuel tilmelding til truppens ungdomsløb afvises server-side. Gælder fra næste ulåste løbsdag; tilmeldinger til allerede låste dage bevares, tilmeldinger til ulåste løb fjernes ved skiftet. Skift tilbage: assistenten tilmelder fra næste ulåste dag. Seniorer upåvirket. Rytterne træner på dage uden løb (løbsdagsreglen, #5267). Live for alle, intet flag. Håndhævelse: gate 17 i `ASSISTANT_RULES.md` §7; data: `team_youth_race_opt_outs` |
| Taktik | Kan vælges som i seniorløb (Planning Center, `PLANNING_CENTER_RULES.md`). Ingen ny taktikmotor |
| Præmiepenge | Ingen i v1 (ingen ny guldkilde uden økonomi-sim, addendum §7.5). Ejer 2/9: *"Ikke nødvendigvis præmiepenge fra start af"*. Kan komme senere efter sim |
| Intet ungdomsklassement ([#7031](https://github.com/NicolaiDolmer/CyclingZone/issues/7031), ejer 21/10) | U23- og juniorløb har intet ungdomsklassement og ingen ungdomstrøje: alle i feltet er i forvejen unge, så det var en kopi af det samlede. Motoren skriver ingen `young`/`young_day`-rækker for truppen `u23`/`junior` (`raceRunner.youthClassificationRanking`, begge afviklingsstier). Ældre rækker slettes ikke, men deres point nulstilles én gang (ejer 22/10: S4-stillingerne uden ungdomsklassement; `backend/scripts/zeroYouthClassificationPoints7031.mjs`, backup + restore, `rederiveSeasonRacePoints` giver dem 0), og de skjules overalt (løbsside, arkivkort, rytterens resultater og palmarès, karriere-præstationen "første trøje" for ungdomstrøjen) af én regel: `frontend/src/lib/youthClassification.ts`. Seniorløb er uændrede |
| Divisioner, grupper, ranglister | **Egen pyramide pr. tier** med op- og nedrykning på egne resultater (ejer 2/9, svar 5: B). Startform er seniorpyramidens 1/2/4/8; endeligt antal divisioner afgøres af felt-gaten nedenfor |
| S4-gruppernes fordeling (#4620) | Ved ny plan styres gruppetallet af managerantallet med `--managers-per-group=<tal>`; `--mix-junior` giver juniorer andre gruppefæller end U23, også når der kun er to grupper. Hvert styrkebånd fordeles fortsat på tværs af grupperne, og AI fylder resten. Begge flag kræver deres dokumenterede form; en genkørsel med eksisterende grupper topper op uden omfordeling. |
| S5: AI-ungdom på menneskeniveau + færre grupper ([#6668](https://github.com/NicolaiDolmer/CyclingZone/issues/6668), ejer 15/10 på #6667) | AI-holdenes ungdom får samme niveaufordeling pr. alder som menneskeholdenes ungdom: `generateYouthSquadsS4.js --lift-existing` giver hver eksisterende AI-ungdomsrytter en ny fødsels-markør (navn, kontrakt og løn urørt; løftet sænker aldrig), `--match-human-level` gør det samme for nye kuld. Grupperne lægges om med `seedYouthPools.js --regroup --managers-per-group=20`: valgt fordi det omtrent halverer AI-andelen af de startklare hold og stadig giver hver gruppe flere startklare managers plus AI-fyld, mens 24 giver tynde felter med næsten intet AI-fyld. `measureYouthFieldGate.mjs` måler gabene (tid og niveau) mod senior og virkelige bånd. S5-løftet berører kun den konkrete trups aktive ungdomsgrupper; hold uden en sådan gruppe får hverken nye ryttere eller løft. Alt er dry-run; apply er ejer-gated. Tal: `balance-internals/` |
| Felt-gate (hård) | Hvert ungdomsløb skal have et køreligt felt via AI-fyld i 100 % af simulerede løbsdage ved nuværende population (addendum Scorecard C1). Fejler den, skæres antal divisioner, aldrig antallet af løb til nul |
| Sådan måles C1 (#5518) | `backend/scripts/measureYouthFieldGate.mjs` (read-only). Pr. pyramideform (1/2/4/8, 1/2/4, 1/2, 1) og pr. løbsdag (140): hvor mange hold kan stille op i puljens ungdomsløb. Et hold stiller op med mindst `MIN_RACE_ENTRIES` raske ryttere i truppen og højst løbsklassens feltstørrelse (læst af ungdomskataloget). Populationen er målsæsonens: menneskeholdenes ungdomsryttere i truppens alder (løbsberettiget: junior fra 16, ejer 24/9) plus AI-holdenes A6-trup fra SAMME plan-funktion som generatoren. Puljetilknytning: spejlet (spec 2026-09-15 §6.1) og som hvad-hvis "AI-trupperne fordeles efter behov". Fravær pr. løbsdag kan stress-testes. Tallene skrives kun til `balance-internals/` |
| C1-resultat 23/9 (kvalitativt) | Ved spejlet puljetilknytning fejler den fulde 1/2/4/8: AI-holdene står kun i den nederste senior-tier, så de øverste ungdomspuljer har kun menneskeholdenes akademier, og mindst én pulje har ingen startende hold. Gaten holder først når pyramiden skæres, og mest robust ved de mindste former. Fordeles AI-trupperne efter behov, holder større former. For juniorer gælder at et AI-hold kun kan stille op med mindst `MIN_RACE_ENTRIES` løbsberettigede (17-18), så få AI-juniorer pr. hold giver intet AI-fyld i juniorløb. "Køreligt felt" har intet tal i denne fil; målingen viser derfor gaten ved en række gulve (startende hold), og ejeren vælger form ud fra det (§6 pkt. 3) |
| Løbsfrekvens v1 (forslag) | U23 1-2 løb pr. uge, junior 1 pr. uge (addendum §7.3). Kalibreres i kalender-SSOT'en `CALENDAR_RULES.md` når slicen bygges. Fra S5 ([#6667](https://github.com/NicolaiDolmer/CyclingZone/issues/6667), ejer 15/10): U23 får flere løbsdatoer end junior, ingen ny start dagen efter et etapeløb, sidste uge aldrig tom (`CALENDAR_RULES.md` §1f) |
| Resultater | Føder rytterens profil, årgangens side (#2493) og krøniken (#2490). Ungdomsranglister vises pr. gruppe og samlet |
| Hvor ungdomsløb vises (ejer 2/9, handoff) | To steder: i truppens egne faner (Calendar · Results · Standings · Development på Junior team- og U23 team-siden) OG på en egen side **"Youth races"** under Results (Select U23 team / Junior team, guld-knap `Set tactics`, faner Calendar · Results · Standings · Rankings). "A race is a race." Amenderer briefens antagelse om én side |

**AI-hold der forlader en ungdomspulje (#4753, ejer-go 28/9).** Et AI-hold, der er markeret til udfasning fra en overfyldt seniorpulje, bliver i sin U23- og juniorgruppe, mens det stadig kører et igangværende løb. Det må ikke forsvinde midt i etapeløbet. Når AI-holdet kan pensioneres, overtager ét andet, aktivt AI-hold med startbar trup begge ungdomspladser i samme database-transaktion. **Er der intet sikkert reservehold (også når en reserve er låst af en anden transaktion), eller har gruppen ikke præcis 24 hold, eller er gruppen lukket, forlader det pensionerede hold blot sine ungdomspladser (#7039, ejer-go 22/10).** Gruppen kører så ét hold kort til næste regroup, som genopbygger alle grupper; liga-auditten melder det som advarsel (`youth_short`), ikke som overtrædelse. Før 22/10 blev pensioneringen udskudt, men det blokerede både seniorpuljen og "Afslut sæson", fordi alle AI-hold sidder i en gruppe, og der derfor sjældent findes en reserve. Et allerede pensioneret AI-hold med gamle gruppefelter er ikke et aktivt gruppemedlem; sådan en historisk spøgelsesplads repareres kun efter read-only dry-run og ejerens særskilte prod-go. Startbar reserve tæller kun ryttere uden afventende holdskifte og uden skade på den relevante danske dato; SQL og dry-run bruger samme regel. Menneskehold flyttes aldrig af denne regel. SQL: `database/2026-09-28-4753-youth-pool-retirement-replacement.sql` + `database/2026-10-22-7039-youth-retire-vacate-fallback.sql`; audit: `backend/scripts/audit-league-size-invariant.js`.

**Fulde ungdomsfelter (#8931, ejer 30/11 + runde 2 samme dag).** Gælder U23 og junior ens.

| Regel | Beslutning |
|---|---|
| Altid plads (ejer 23/12) | Et computerhold giver altid sin plads til en manager. Har en trup 24 eller færre pladser tilbage til managere, får vi en besked i Sentry (igen ved 10, højst én samlet besked pr. døgn og uden tal), og ejeren bliver spurgt, om en reservegruppe skal åbnes. Reserver i sæson 7: 2 juniorgrupper og 1 U23-gruppe. Ingen gruppe åbner eller lukker af sig selv. Kode: `backend/lib/youthPlacesWatch.ts` |
| Gruppestørrelse | 24 hold i hver aktiv gruppe, altid. Managerhold først; AI-hold med startbar trup fylder resten og er de samme hele sæsonen |
| Startbar trup | Mindst `MIN_RACE_ENTRIES` løbsberettigede ryttere i truppen: trup og aldersgrænse som §2.3, ikke pensioneret, intet afventende holdskifte, ikke skadet på dagen. Én regel: `backend/lib/youthSeatPlan.js` (`countStartableBySquad`), samme filter som generatoren og motoren |
| Aktive managerhold | Flyttes aldrig og smides aldrig ud, heller ikke uden startbar trup. De får besked om, hvad de mangler (særskilt PR) |
| Parkering | Et parkeret hold har ingen ungdomsplads. Generatoren tilmelder aldrig et parkeret hold til et ungdomsløb, heller ikke hvis en gammel gruppe-FK hænger ved. Comeback giver plads igen ved startbar trup |
| Nyt hold og comeback | Får først en ungdomsplads, når truppen er startbar (`newTeamSeatDecision`). Et hold uden startbar trup får ingen plads, og intet AI-hold viger for det. Et startbart hold tager en AI-plads; det bytter aldrig en starter ud for en ikke-starter |
| Engangsoprydning S6 | `backend/scripts/repairYouthSeats8931.mjs` (dry-run som standard; apply kræver `--apply --owner-go`, restore-fil skrives først, `--restore=<fil>` ruller tilbage). Parkerede holds pladser byttes plads for plads i samme gruppe til startbare AI-hold. Først AI-hold der kun sidder i den ene trup; dernæst gruppeløse AI-hold (til junior: flest egne juniorer først). Gruppen med færrest startende får først. AI-hold i et startet, uafsluttet ungdomsløb vælges ikke. Parkerede holds auto-udfyldte rækker i ikke-startede ungdomsløb slettes; manuelle rækker røres ikke. Genkørsel giver 0 skrivninger |
| AI-holdenes juniorer | Et AI-hold får kun en juniorplads, hvis de manglende juniorer op til gulvet kan reserveres blandt de konkrete ledige ryttere (ejer 30/11: AI-hold har altid mindst gulvet); allerede siddende AI-hold reserverer først, og apply afvises, hvis et AI-hold ender under gulvet. AI-hold i juniorgrupper fyldes først op til gulvet for alle, derefter op til 7 juniorer (gulvet + én mod skader) fra de ledige ryttere. Rytter-tildelingen køres kun én gang. Kun ledige på juniorernes aldersloft, aldrig yngre ledige, aldrig de mest værdifulde ledige juniorer (de bliver på markedet; andelen står i koden, ikke her), aldrig i aktiv auktion, åbent intake-tilbud eller afventende holdskifte, aldrig skadede. Deterministisk rækkefølge, round-robin efter størst mangel, inden for trup- og klubloftet. Rytteren erhverves via akademiets erhvervelses-RPC (`finalize_academy_acquisition`, pris 0, ungdomskontrakt som en ungdomsauktion) med ejerskabslog, ikke via en rå opdatering. Ingen nye ryttere genereres i S6 |
| Grupper fra S7 (ejer 16/12 og 22/12) | **4 juniorgrupper og 5 U23-grupper, 24 startklare hold i hver.** Afløser reglen om ca. 15 managerhold pr. gruppe |
| Hvem har plads fra S7 (ejer 22/12) | **Kun hold, der stiller op.** Alle managerhold med mindst `MIN_RACE_ENTRIES` ryttere, der må køre truppens løb i den nye sæson, har plads, undtagen hvis truppen står på "Train only". Et managerhold uden nok ryttere eller på "Train only" giver pladsen fra sig og kommer ind igen via "Deltag", med 0 point i den nye gruppe. **Er "Deltag" tændt for alle, tilmeldes et hold uden nok ryttere af sig selv, når det har dem** (ejer 25/12: "Hvis holdene har ryttere og vil være med, så må de være med"), men ikke på "Train only", og ikke hvis manageren selv har haft en tilmelding i sæsonen, fx fortrudt den. Manageren melder fra med "Train only", både før og efter at holdet har fået pladsen. Valget læses lige efter sæsonskiftet: den, der har skiftet tilbage til løb inden da, beholder pladsen. Det afløser "Aktive managerhold" ovenfor, når grupperne lægges til en ny sæson; inden for en sæson gælder rækken stadig. En skade koster ikke et managerhold pladsen. |
| "Deltag" (kontakt `youth_join`, tændt for alle 27/12; ejer 21/12, 22/12, 23/12 og 27/12) | Et managerhold uden plads kommer ind ved selv at trykke "Deltag", junior og U23 hver for sig. **Tilmeldingen bliver stående** (ejer 23/12): man kan altid tilmelde sig, og den gælder, til holdet får en plads eller selv fortryder, også ind i en ny sæson. Kun et nedlagt hold mister den. **Krav til pladsen:** mindst `MIN_RACE_ENTRIES` ryttere, der må køre truppens løb. Skadede tæller med; en rytter på vej til et andet hold gør ikke. Et hold med færre venter, til det har nok, og beholder sin tur; imens springes det over, ligesom et hold, der er parkeret eller sat på pause af admin (`is_frozen`, ikke gæld over loftet). Det får det at vide og kan fortryde. **Hvem viger:** gruppens lavest placerede computerhold (færrest point i sæsonen, så svageste tidligere resultater), som ikke er med i et ungdomsløb i gang. Et løb afbrydes aldrig: er alle optaget, venter tilmeldingen, og holdet får pladsen, når et computerhold er færdigt. **Den, der har ventet længst i truppen, er først til den næste plads, uanset gruppe:** et hold får kun en plads med det samme, når der er flere ledige end klare hold, der har ventet længere. Et ventende hold er lovet den gruppe, der først ventes fri, men får en anden, hvis den bliver fri før. Man kan fortryde, så længe man venter. **Er alt fyldt** (en manager på eller lovet hver plads), venter holdet uden en lovet gruppe. **Gruppen** vælges af spillet: en, der kan give pladsen nu, ellers den, der først bliver fri, og ellers den med flest computerhold. Holdet starter på 0 point; computerholdets kørte løb og resultater bliver stående. Holdet står i gruppens stilling med det samme, når truppens første løb i sæsonen er kørt, og får sin placering ved det næste løb; computerholdet går ud af gruppens stilling, og ingen andre hold ændres (`youthSeatStanding.ts`). Regnes et løb ud, mens pladsen gives, retter køen de to hold ved næste gennemløb, også hvis holdet helt mangler i stillingen. Står truppen på "Train only", skifter den til løb i samme øjeblik, den får pladsen, ikke før. **Managerens sidste valg gælder:** vælges "Train only" efter tilmeldingen, slutter tilmeldingen som fortrudt, og valget bliver stående. Managerhold flyttes aldrig. Når en ny sæsons grupper lægges, tæller en ventende tilmelding som Kør løb, medmindre "Train only" er valgt efter den, og holdet får plads som alle andre, der stiller op. Nye hold og comebacks med ryttere nok bruger samme kø, når kontakten er tændt, men er holdets seneste tilmelding i sæsonen fortrudt, tilmeldes det ikke af sig selv. Kan kontakten ikke læses efter tre forsøg, får de ingen plads uden om køen; er den kun tændt for testere, kan et hold i køen stadig se og fortryde sin tilmelding. Mellem to sæsoner og mens grupperne lægges om, kan man tilmelde sig, men der gives ingen pladser, og en gruppe uden løb i sæsonen får aldrig et hold. Tændes først, når grupperne er lagt om, talt efter og godkendt: fra da af kan de ikke lægges tilbage, hvis et hold har fået en plads. Ejeren vil have den tændt før det første juniorløb i sæson 7 (ejer 23/12), og kun efter hans ja til den færdige side. **Siden:** fanen "Join" på U23 team og Junior team, først og åben, til holdet har kørt sit første løb; løbsvalget "Enter races / Train only" er skjult, mens holdet venter i køen (der fortryder manageren i stedet), og kan ellers altid ændres, også uden plads. Et hold, der har ventet, får besked i indbakken, når det får pladsen. Kode: `backend/lib/youthSeats.ts`, `frontend/src/components/squad/youthJoinModel.ts`, `database/2026-12-24-8931-youth-seat-requests.sql`, `database/2026-12-27-8931-youth-seat-standing.sql` og `database/2026-12-29-8931-youth-seat-auto-join.sql` (automatisk tilmelding sletter aldrig et "Train only") og `database/2026-12-30-8931-youth-seat-last-choice.sql` (managerens sidste valg) |
| Computerhold fra S7 | Fylder resten. Valgt efter startklar trup (raske ryttere), så færrest manglende ryttere, så styrke. Aldrig efter id. I juniorgrupperne fyldes de op til 7 juniorer, **kun med nye ryttere** (ejer 22/12): alle ledige juniorer bliver på markedet til managerne. Det afløser "fra de ledige ryttere" i rækken ovenfor. I U23 laves der kun nye ryttere, når der mangler startklare hold til pladserne (ejer 22/12): kun til de computerhold, der skal bruges, kun op til `MIN_RACE_ENTRIES`, og aldrig til managerhold. Mangler ingen, laves ingen. De nye er 19-22 år efter U23-truppens fødselsregel |
| Jævn styrke (ejer 21/12) | Styrken er truppens egne ungdomsresultater efter samme regel som ranglisten. Et hold, der aldrig har kørt, er ukendt, ikke 0 point. Grupperne udlignes, og managerhold og ukendte hold spredes hver for sig |
| Plan og kalender | Planen bruger de laveste eksisterende gruppenumre, fordi kalenderen kun kan skrives før sæsonskiftet. Kode: `backend/lib/youthSeasonGroups8931.ts` og `youthSeasonState8931.ts`; vis planen med `backend/scripts/planYouthSeason8931.mjs` (kun læsning) |
| Omlægningen (#8931) | Grupperne skrives **efter** sæsonskiftet og før første ungdomsløb, i én transaktion, kun med ejerens ja til præcis de viste grupper. Kan afbrydes, genoptages og lægges tilbage indtil første ungdomsløb. Managerens egne udtagelser stopper omlægningen, medmindre ejeren siger ja til at frigive dem. Trin: `docs/runbooks/youth-season-groups.md` |
| Lukkede grupper | Deres løb, der ikke er begyndt, bliver aldrig kørt og vises ikke for spillerne. Løb, der er kørt, bliver stående som historik |
| Åbn en lukket gruppe midt i sæsonen (ejer 23/12) | Kun når pladserne til managere er ved at slippe op, og kun med ejerens ja til de viste tal. Ingen gruppe åbner eller lukker af sig selv. Kun en lukket gruppe, hvis kalender blev skrevet sammen med de andres; en helt ny gruppe laves ved et sæsonskifte. Den åbner med 24 startklare computerhold, der ikke har plads i truppen, og de får nye ryttere, hvis de mangler. Managerne kommer ind via "Deltag" som i alle andre grupper. Løb, gruppen er gået glip af, bliver aldrig kørt og vises ikke. Trin: `docs/runbooks/youth-season-groups.md` |
| S6-undtagelse | En juniorgruppe med få startbare managerhold accepteres i S6; feltet vokser, når managerne når gulvet |

Alt med prod-tal og hold-id'er fra prøvekørslen ligger i `balance-internals/8931/` (gitignoreret), aldrig i repoet.

### 2.4 Én kontraktmodel (ejer 2/9, svar 2)

**Kontraktvarsler (#7249, design-go 26/10):** Senior, U23, junior og ejede akademiryttere
er omfattet af samme varsler. Sæsonstart og før-skifte-påmindelsen bruger den fælles,
paginerede `fetchOwnedExpiringRiders` med gameplay-ejendomsfilter. Ved intake,
auktions-/transferkøb, bytte og frivillig trupflytning kaldes
`notifyIfContractExpiresThisSeason` efter den gennemførte erhvervelse/flytning.
Den varsler kun ved udløb i indeværende sæson; leveringsfejl ændrer ikke handlens resultat.
Sæsonskiftet samler udløbsvarsler og faktisk frigivne ryttere i én besked pr. hold og type,
med navn, trup og eksisterende markedsværdi. Kontrakter-fanen omfatter alle ejede trupper,
opdelt efter udløb og trup, med samme forlængelsesflow. Intake-kontraktens længde er urørt.
Før-skifte-påmindelsen (#7250) sendes automatisk 7 dage og 48 timer før skiftet, når ejeren tænder
`season_transition_reminder_enabled` (`backend/lib/seasonTransitionReminder7250.js`). Alle trupper tæller med.

| Regel | Beslutning | Hvad der ændres |
|---|---|---|
| Samme kontrakt for alle | Ungdomsryttere signeres, forlænges, sælges og slippes efter samme regler og formler som seniorer (`TRANSFER_MARKET_RULES.md`, `ECONOMY_RULES.md`) | Dagens ungdomskontrakt, `ACADEMY.SIGNING_FEE_RATE` og akademi-lønsatsen udgår som særregler når tier-modellen bygges |
| Løn frosset ved signering | Uændret (#1309, `GAME_INVARIANTS.md`) | Intet |
| Drift pr. besat ungdomsplads | Bevares som princip: hver besat plads i Junior team og U23 team koster fast drift pr. sæson (guld-dræn). Konstanten hedder i dag `ACADEMY.DRIFT_PER_SEASON` i `backend/lib/academyFlag.js` | Beløbet pr. tier afgøres i økonomi-sim (Scorecard C3), ikke her. **S3→S4-skiftet 27/9 kører med `academy_drift_enabled`=off (ejer-beslutning 25/9, #5741) — ingen drift opkræves ved DENNE sæsonskiftekørsel; satsen fra S4 og frem er stadig åben** |
| Trup- og klubloft ved udrulning | Senior, U23 og junior har hver 30 pladser, klubben har højst 60 på tværs. Automatisk aldersoprykning kan gå over trupgrænsen. Nye bud og køb kræver plads under begge grænser, inklusive pladser til førte auktioner. En ung rytter (sæsonalder højst 22) på det almindelige marked følger ungdomsauktionens senior-først-regel (#2701): fuld seniortrup giver en reservation i hans egen ungdomstrup i stedet for et afvist bud (#9158). Et bytte én for én er tilladt ved og over lofterne, når ingen trup vokser. Vokser en trup, kræver byttet en ledig plads. Frivillig flytning kræver plads i måltruppen. | Ejer 24/11 (#8034, #7323) |
| Intake og ungdomsauktion | Uændret scope (#2456): tilbud udløber efter `INTAKE_OFFER_EXPIRY_DAYS`, afvist kandidat går på ungdomsauktion uden sælger, usolgt = forlader sporten | Signeret kandidat lander i Junior team i stedet for "akademiet" |

### 2.6 Fladerne (ejer-beslutninger i Claude Design-handoffet 2/9)

Mit hold viser det fælles JR- eller U23-mærke i Status-kolonnen efter den faktiske trup (`riders.squad`) i stedet for et aldersmærke; alderen står i sin egen kolonne, og navnecellen viser kun navnet. En seniorrytter får intet trupmærke, uanset alder. Øvrige statusmærker (skadet, akademi, 35+, udløb, ind/ud, auktion, transferliste) er uændrede. I det kompakte Trup-overblik på mobil er Status en af de tre standardkolonner (ejer 24/11). Refs #7233.

Kilde: [`design/youth-tiers/HANDOFF.md`](design/youth-tiers/HANDOFF.md) + hi-fi-artboards 3a-3k i `design/youth-tiers/Youth tiers hi-fi.html`. Disse beslutninger vinder over briefens §4 hvor de afviger.

| Regel | Beslutning |
|---|---|
| Trupperne er selvstændige områder | Klubhus-navigationen får `U23 team` og `Junior team` efter `My Team` (senior). `Academy` bliver: optag og regnskab. Ingen "squads"-blok på Academy-siden |
| Alle tre trupsider deler My Team-skabelonen | T2: PageHeader med trupnavn, faner, filterbar, DataTable. Ungdoms-faner: Squad · Calendar · Results · Standings · Development. Senior beholder sine faner. `TeamPage.jsx` genbruges med `squad`-param |
| Ét trup-Select i alle rostere | `Squad: Senior team / U23 team / Junior team / All squads`. `All squads` tilføjer en Squad-kolonne. Checkbox pr. trup afvist |
| Trupnavne | Default `[Club] U23` / `[Club] Juniors`, kan omdøbes via stille `Rename` i header-clusteret |
| Flyt mellem trupper i UI | Række-handling `Move up` / `Move down` på trupsiden (sekundær, aldrig guld) OG `Move to squad`-menu i rytterprofilens hero. Begge åbner `AcademyTransferConfirmModal`. `Move down` disabled med tooltip når sæsonalder > 18 |
| Salg fra trupsiden (#5917) | U23 team- og Junior team-tabellen har en sekundær rækkehandling `Sell` / `Edit sale`, der åbner rytterprofilens salgsformular (samme flow, ingen egen mekanik). En listet rytter har listed-badgen i status-kolonnen |
| Guld, én pr. view | `Sign` (intake-kort på Academy), `Set tactics` (Youth races + truppens Calendar-fane), `Sell / Auction` (rytterprofil som i dag) |
| Rytterens rejse | Nyt kort i `RiderHistoryTab`, venstre kolonne af 1.55fr/1fr-gridet. Kun ægte hændelser (intake, trupskifte, første sejr, automatisk oprykning). `Developed by [club]` kun ved klubskifte. Tom: EmptyState `road` |
| "Class of S{n}" | Vises IKKE som linje på Academy (ejer 2/9: ikke forstået, ikke nødvendigt før #2493). Kun som meta-label på rejse-kortet og som hændelse ("Discovered · Class of S3") |
| Mobil | Bundnav uændret; U23 team og Junior team nås via menuen |
| Slice 0 (S1b) | Bygges præcis som artboard 3b: dagens Academy-side + ét kort `Youth squads` under roster-kortet, to rækker med FacilityTrackCard-pillen "Coming soon", én sætning hver, stille handling `Roadmap`. Ingen nye nav-punkter, ingen tomme tabeller, ingen tal |

Trup-lofter vist i artboards (Junior 10, U23 12) er §2.4-forslaget, stadig afventende økonomi-sim.

### 2.5 Hvad der IKKE ændres

- Potentiale er i prod **1-6 internt, spilleren ser et scout-bånd** ("tredje vej", ejer 13/8, `PROGRESSION_RULES.md` §3). **Udvikling 2.0 (ejer 11/10 og 23/10, #6110) afløser det:** 1-99 i DB (rangbevarende omregning) og ét skønnet tal + sikkerhedsord på alle flader; søndagens unge viser intet skøn før 5 afregnede træningsdatoer. Bygges bag flag, se spec `2026-10-23-6110-potentiale-et-tal-samlet-design.md`. Rå potentiale forlader aldrig serveren (#1162).
- Ungdomsryttere træner i den daglige træning som alle andre (`TRAINING_RULES.md` §7: kun `youthMultiplier(alder)` adskiller dem).
- Straf aldrig styrke; balance er struktur (`project_no_punishment_for_strength`). Ingen handicap på store ungdomsafdelinger.
- Fair-premium (#1142): betaling giver aldrig bedre forventet ungdomsoutput.

---

## 3. "Kommer snart" (ejer 2/9, svar 6: A)

Indtil tier-modellen findes, må spillet vise strukturen, men aldrig lade som om den virker.

| Regel | Beslutning |
|---|---|
| Hvor | På Akademi-siden (`frontend/src/pages/AcademyPage.jsx`), inde i sidens eksisterende layout. Ingen nye nav-punkter, ingen tomme sider |
| Hvad | Ét section card "Youth squads" med to rækker: Junior team og U23 team. Hver række har "Coming soon"-pillen (samme komponent-mønster som `frontend/src/components/klub/FacilityTrackCard.jsx`), én sætning om hvad der kommer, og link til roadmappen |
| Dagens akademi-ryttere | Historisk: viste som én samlet trup ("Academy roster") indtil slice 1. **Afløst (#6155):** listen er fjernet; med trupsiderne tændt peger Akademi-siden på U23- og Juniorsiden (§2.1) |
| Aldrig falske data | Ingen mock-ryttere, ingen fiktive ranglister, ingen tomme tabeller med kolonner. En pille + en sætning + et link |
| Fold-disciplin | `PAGE_TEMPLATES.md`: kortet lægger sig UNDER roster-kortet, ikke over. Sidehoved + maks 2 kort før 1000 px |
| Copy | EN først, DA under, ingen em-dash. "Coming soon" bruges KUN om noget der reelt er planlagt (epic #2492), aldrig som fallback ved fejl (#2796-læringen i `AcademyPage.jsx:21`) |

---

## 4. Hvad der er bygget i dag (verificeret 2/9)

**Live** (alt gated bag `academy_enabled` i `app_config`):

| Mekanik | Hvor | Regel i dag |
|---|---|---|
| Aldersvindue for akademiet | `backend/lib/academyFlag.js` `ACADEMY.MIN_AGE`/`MAX_AGE` | 16-21 |
| Søndags-intake | `backend/lib/sundayIntakeTick.js` | 2 kandidater pr. menneske-hold hver søndag (#2064 S0) |
| Intake pull (#3550, live bag `academy_intake_pull_enabled` fra ejerens "tænd" 16/10) | `backend/lib/academyIntakePull.js` | Bygget; **ugen er søndag-lørdag (ejer 25/10): ugens kuld kan hentes fra søndag 00:00 til lørdag 23:59 (Europe/Copenhagen); claim-nøglen er ugens lørdag.** erstatter søndagsdrippet ovenfor når flaget flippes — ikke to parallelle intake-veje. #6155 (15/10): hentede kandidater gemmes med `academy_intake.source = 'pull'` (CHECK: `intake` · `board_gift` · `pull`), og kun de viser "Provisional value" indtil søndagens værdikørsel. Hent-knappen vises når ugens kuld ikke er hentet, OGSÅ hvis holdet har åbne tilbud fra før flippet: gamle `offered`-tilbud og ugens pull-kuld kan stå side om side; de gamle afvikles af udløbs-sweepet |
| Optag 2.0 (#6666, live bag samme flag fra 16/10; ejer-beslutninger 15/10 + D-039 + trappe D 16/10) | `academyIntakeProfile.ts`, `academyProspectKnowledge.ts`, `academyIntake2View.ts`, tabellen `academy_intake_profiles` | Knappen hedder "Bring in this week's intake" / "Hent ugens kandidater" (aldrig "scout"). Ved hentning ses basis (navn, alder, nationalitet, type, evner); potentialet står "Learned through training", og backend sender intet bånd for en ikke-underskrevet pull-kandidat. Efter underskrift snævrer akademi-rosterets prognose-bånd ind med træningsløbsdage på holdet (bredt, smalt, endeligt efter en sæson); træner og træningsfacilitet giver hurtigere sikkerhed, aldrig bedre talent. Akademiets profil (nationalitet/region + ryttertype) låses op af akademi-faciliteten efter trappe D (ejer 16/10, én ny ting pr. niveau: 1 nationalitet/region · 2 en kandidat mere · 3 + ryttertype · 4 + ét ekstra valg · 5 en kandidat mere; profil-andelen stiger jævnt, se `PROFILE_TIERS` i `academyIntakeProfile.ts`) til eksisterende facilitetspriser; overvægten er en blanding med normalfordelingen og aldrig 100 %; potentialefordelingen er urørt. Profilen kan ændres når som helst og virker efter 14 dage. Tal pr. niveau er start-kandidater, kalibreres privat. Ejer-brief 20/10 (#6985/#6853): egne akademiryttere hentet via Optag 2.0 bruger samme træningsbaserede prognose på akademiet, My Team (både trup og Udvikling) og rytterprofilen inklusive scouting-fanen, og Træning → Udvikling. Scouting-estimatet sender kun akademiets aktuelle enkeltbånd. Det samme gælder rosteren i `/api/academy/me`. Ved endeligt kendskab viser scouting-fanen den almindelige rollevisning med de eksisterende prognosebånd for alle roller (#8400 del 1). Rapporten viser akademiets kendskab uden stjerner eller kvalitative scout-vurderinger. Det ældre projektions-endpoint sender ingen skjult loft-projektion for disse ryttere. **Undtagelse (#7195, ejer 25/10):** den gradvise prognose gælder kun ryttere signeret via Optag 2.0, dvs. med en `academy_intake`-række for holdet med `source = 'pull'` og `status = 'signed'` (`loadPullSignedRiderIds`). Akademiryttere holdet havde før, får den normale scoutrapport med alle ryttertyper, og akademisiden regner dem som fuldt kendt. Fejler oprindelses-opslaget, kastes der (fail closed) |
| Akademisiden udgave A (#8081/#6944; permanent, kontakten fjernet 7/12 #9235) | `academyAgeFocus.ts`, `academyIntakePull.js` og `academyGenerator.js` | Fanerne er Ugens optag, Dine talenter, Akademi-regnskab og Profil og alder. Aldersfokus (Blandet eller 16, 17, 18 og 19) låses op på første profilniveau og bruger samme ikrafttræden som resten af profilen. Blandet følger grundtrækket. Et aktivt valg gør alderen mere sandsynlig for hver kandidat og bevarer alle nuværende aldre. Samme virkning pr. kandidat på tværs af hold med adgang. Tal for fokus ligger i `private_config.academy_age_focus_params`. Den private konfiguration skal være gyldig før aktivering. Den almindelige profilgemning bevarer et eventuelt aldersfokus. |
| Påmindelser om ugens kuld (#6666/#7177, 25/10, slukket bag `academy_pull_reminder_enabled`, ejer tænder) | `backend/lib/academyReminder.ts`, egen cron `academy-pull-reminder` (lør+søn fra 10:00, hver hele time) | Kører kun når BÅDE dette flag og `academy_intake_pull_enabled` er on; uden for vinduet eller med et flag slukket læses og skrives intet. Ugen er søndag-lørdag, nøglen er ugens lørdag (`currentIntakeWeekKey`). Menneskehold med aktiv manager, ikke parkeret og med sat-op akademi (`academy_intake_seeded_at`), der ikke har hentet ugens kuld, får i indbakken: søndag fra kl. 10 "Nye akademi-kandidater er klar" og lørdag fra kl. 18 "Ugens akademi-kuld udløber i nat" (dansk tid). Højst én af hver pr. hold pr. uge: hver levering claimes først i `academy_gift_claims` med batch `pull-reminder:<ready|expiring>:<ugens lørdag>`, så en påmindelse manageren har slettet i indbakken ikke sendes igen; fejler leveringen, fjernes claimet og næste time prøver igen. AI-hold får aldrig en påmindelse. Fejl for ét hold stopper ikke de andre; de samles og sendes til Sentry. |
| AI-hold henter selv (#6666, slukket bag sit eget flag `academy_ai_weekly_pull_enabled`; ejer 25/10: "Kun påmindelsen", AI-hentningen er en senere beslutning) | `backend/lib/academyWeeklyPull.ts`, kaldt fra søndagens akademi-cron (`runSundayIntakeTickCron`, søndag 00:00 og hver hele time søndagen ud) | Kører kun når BÅDE dette flag og `academy_intake_pull_enabled` er on. AI-hold (ikke bank, frosset, testkonto eller nedlagt) uden ugens hentning henter via samme `pullWeeklyAcademyIntake` og samme claim i `academy_intake_ticks` som menneskene, højst 20 pr. kørsel. Idempotent pr. (hold, uge). |
| Visning af læreperioden (#7219, præcisering 26/10) | `academyProspectKnowledge.loadTrainingDaysOnTeam` tæller `rider_training_scores` for holdet | Registrerede trænings- og løbsdage tæller, kalenderdage alene gør ikke. Ren hvile/skade uden en registreret række tæller ikke. Søndagens markedsværdi-opdatering er adskilt fra potentialeprognosen; ingen ændring af reglerne |
| Tilbudsfrist | `backend/lib/academyIntakeExpirySweep.js` `INTAKE_OFFER_EXPIRY_DAYS` | 7 dage, derefter ungdomsauktion |
| Intake-status-livscyklus (#1756, ejer-SSOT for engangsoprydninger som #4576) | `backend/lib/academyIntakeReconcile.js` | `academy_intake.status`: `offered` → `signed` (RPC finaliserer erhvervelsen), `rejected` (holdet afviste/hentede ikke, ELLER en stale `offered`-raekke opdager at rytteren blev vundet af et ANDET hold, typisk via ungdomsauktionen). En `offered`-raekke med rytter allerede ejet er stale: maal-status afgoeres af HVEM der ejer rytteren nu — ejet af det TILBUDTE hold → `signed` (sign-flippet fuldfoerte aldrig); ejet af et ANDET hold → `rejected`. `team_id IS NULL` (fri rytter) er IKKE stale — legitimt aabent tilbud, roeres aldrig |
| Signing fee | `academyIntake.js:483`, `ACADEMY.SIGNING_FEE_RATE` | andel af markedsværdi (udgår, §2.4) |
| Drift | `ACADEMY.DRIFT_PER_SEASON`, opkræves i `processSeasonStart` | pr. besat plads pr. sæson |
| Trup pr. rytter (#4619) | `riders.squad` (`senior`/`u23`/`junior`), CHECK + partielt indeks `(team_id, squad)`; `backend/lib/squads.js` er SSOT for grænser og lofter | junior ≤ 18 · u23 19-22 · senior ≥ 23 (sæsonalder). `is_academy` bevares og skrives sammen med `squad` |
| Plads-loft | `SQUAD_CAPS` og `CLUB_RIDER_CAP` i `backend/lib/squads.js` | Tre trupper med 30 pladser hver og 60 i alt fra udrulningen (#8034). |
| Automatisk oprykning | `seasonSquadPromotion.js` og `promote_season_squads_7323` | Flytter én gang ved sæsonskiftet og gemmer bevis til den samlede sæsonbesked (§2.2). |
| Vagt: fastlåst akademi-graduate (#4495) | `backend/lib/stuckAcademyGraduates.js` + `ownershipInvariantWatch` invariant G | dagligt read-only tjek, grace `STUCK_GRADUATE_GRACE_HOURS` (48t) så et åbent/nyligt override-vindue ikke alarmerer |
| Flyt op/ned uden for graduering | `backend/lib/academyTransfer.js` `promote()`/`demote()`; RPC `demote_rider_to_academy` i `database/2026-06-25-academy-promote-demote.sql` | ned kræver sæsonalder ≤ 22, ingen aktiv auktion, akademi ikke fuldt |
| U23/U25-grænser | `backend/lib/riderSeasonAge.js` `isU23ForSeason` (< 23), `isU25ForSeason` (≤ 25, UCI-regel #4587, 2/9) | ét sted for alle kopier |
| Årgangsmærke | `riders.generation_tag` ('s<sæson>') | sættes på alle ungdoms-genererede ryttere (#2493-fundament) |
| Akademi-regnskab | `backend/lib/academyPnl.ts` (#2485) | P&L pr. akademi, kun realiseret værdi |
| Akademi-regnskab pr. sæson (#8060, ejer 16/11) | `backend/lib/academyPnl.ts` (`buildAcademyRiderPool`, `buildLedgerSales`, `buildSeasonLedger`, `seasonForDate`) + `academyPnlLoad.ts`; feltet `ledger` på `GET /api/academy/pnl` | Altid med på svaret (kontakten `academy_page_v2_8081` fjernet 7/12, #9235). Se reglerne under tabellen |
| AI-holdenes ungdomstrupper (A6, #5518) | `backend/scripts/generateYouthSquadsS4.js` | **Bygget, IKKE kørt.** Engangs-kuld ved S4-cutover, dry-run default, apply ejer-gated. Se afsnittet under tabellen for hvad kuldet rører |

**Akademi-regnskabet pr. sæson (#8060, gælder `ledger`-feltet):**
- **Rytterkredsen** er alle ryttere holdet har hentet fra et akademitilbud (`academy_intake` med status `signed`) ELLER vundet på ungdomsauktion (`auctions.is_youth = true`, `current_bidder_id` = holdet). Før talte udgiften begge kilder, mens salget kun kendte tilbuddene; derfor var netto for negativ.
- **Udgift** deles efter kilde: "Hentet fra tilbud" (`finance_transactions` `academy_signing`/`academy_drift`) og "Købt på ungdomsauktion" (genkendt på metadata eller, for ældre posteringer, nøglen `youth_auction_winner:`).
- **Salg** er senior-auktioner (`is_youth = false`, `seller_team_id` = holdet) og accepterede `transfer_offers` for rytterkredsen.
- **Sæson:** en postering med `season_id` hører til den sæson. Ellers afgøres sæsonen af tidspunktet med SAMME regel som holdets handelshistorik (`buildSeasonResolver` i `teamTransferHistory.js`): slutdagen er inklusiv, en delt grænsedag hører til den gamle sæson (#984), handler i pausen før næste sæsons start hører til den KOMMENDE sæson (#7285), og en nul-bred sæson taber sin grænsedag (#1776). Ét salg står derfor i samme sæson i regnskabet og i historikken.
- **Drift** vises kun, når der er bogført drift, og mærkes "tidligere sæsoner", når der ikke er bogført drift i denne sæson.
- **Svaret** (`ledger`): rækker pr. sæson (nyeste øverst) med `offerSignings`, `youthAuctionBuys`, `drift`, `salesCount`, `salesProceeds`, `net` (= salg minus de tre udgifter), en total for alle sæsoner og listen over salg. Al historik hentes pagineret med stabil sortering.
- **Fladen** er `frontend/src/components/academy-ledger/AcademyLedgerTab.tsx` (fanen "Akademi-regnskab" i udgave A, #8081), begge tabeller bruger `DataTable`, og teksterne ligger i det route-gatede navnerum `academyLedger`.

**Hvad A6-kuldet rører på AI-holdene (tjekket 23/9 mod prod-skema og kode, read-only):**

- **RLS:** `"Public read riders"` skjuler kun ryttere hvor `is_offered_intake_rider()` er sand, og den kræver en `academy_intake`-række med status `offered`, `team_id IS NULL` og `is_academy = false`. A6-ryttere har `team_id` sat, `is_academy = true` og ingen intake-række, så de er offentligt læsbare som alle andre ejede ryttere. Ingen policy-ændring.
- **Rytterdatabasen (#9138):** SQL-viewet `rider_database_riders` anvender `offered_intake_rider_ids()` for alle roller før sortering, optælling og paginering. Potentialesortering kontrollerer også de indsendte id'er mod viewet. Admin-værktøjer, der læser direkte fra `riders`, følger den eksisterende RLS-politik.
- **Akademi-drift (penge):** `processSeasonStart` opkræver drift pr. `is_academy`-rytter, men kun for menneskehold (`applyHumanTeamFilter`). AI-hold betaler ingen drift for kuldet.
- **Akademiets livscyklus:** Automatisk oprykning ved sæsonskiftet gælder både AI-hold og managerhold (§2.2).
- **Belastning:** kuldet øger den samlede rytterbestand med en en- til lav tocifret procentdel ved nuværende antal AI-hold, afhængigt af antal juniorer (præcise tal i `balance-internals/`), altså langt fra spec §10.4's "fordobling", som regnede med flere AI-hold. Sweeps der løber over alle ryttere (derive-heal, ugentlig værdi, træning af AI-hold når motoren kører dem) vokser lineært med det. `rider_rankings_mv` bygges af `race_results` og vokser først når ungdomsløbene afvikles.

**Tabeller:** `academy_intake`, `academy_graduation` (siden #4619 med `from_squad`/`to_squad`), `academy_intake_ticks`, `academy_season_intake_runs`, `auctions.is_youth`, `riders.is_academy`, `riders.is_u25`, `riders.squad` (#4619), `rider_career_events`.

**Findes IKKE:** ungdomskalender, ungdomspyramide, ungdoms-UI (trupsider, trup-Select, Graduation Day-siden — bølge 6). `frontend/public/locales/en/help.json:1151` nævner allerede "your club's Senior/U23/Junior squad structure" i træner-forklaringen. Det er et løfte uden feature; ryd op eller lad det pege på "coming soon" i slice 0.

**Rettet 15/9 (#4619, spec §3.1):** denne fil påstod tidligere at `rider_career_events` ikke fandtes. Den findes i skemaet (`database/schema-snapshot.json`); det var faktuelt forkert.

---


## 5. Slices (epic #2492, rækkefølge ejer-godkendt 2/9)

| Slice | Indhold | Gate |
|---|---|---|
| **Wireframes** ([#4617](https://github.com/NicolaiDolmer/CyclingZone/issues/4617), ejer) | **LEVERET 2/9:** hi-fi (artboards 3a-3k), wireframes (runde 1-2) og `HANDOFF.md` ligger i `docs/design/youth-tiers/`. Ejer-beslutningerne er indarbejdet i §2.6 | Handoff gemt i `docs/design/youth-tiers/` ✅ |
| **0 · Kommer snart** ([#4618](https://github.com/NicolaiDolmer/CyclingZone/issues/4618)) | Akademi-siden får den nye ramme (§3). Bygges mod wireframe S1b | Ejer-visuelt go på screenshots før merge (UI-reglen) |
| **1 · Trup-datamodel** ([#4619](https://github.com/NicolaiDolmer/CyclingZone/issues/4619)) | `riders.squad` (senior / u23 / junior) kommer til **ved siden af** `is_academy`, som bevares og skrives sammen med den i en overgangsperiode (ikke erstattet); et Node-backfill-script mapper efter sæsonalder (16-18 → junior, 19-22 → u23, ≥ 23 med `is_academy` → u23 + pending flyt) — migrationen selv indeholder ingen backfill, fordi sæsonalder aldrig beregnes i SQL; flyt-endpoint generaliseres; Graduation Day for begge overgange; loft pr. trup; én kontraktmodel. **UI pr. handoff (§2.6):** trupsider i Klubhus-nav (ikke tabeller på Academy), trup-Select i alle rostere, `Move to squad` i rytterprofilen, Graduation Day-siden (3g/3h), rejse-kortet (3i/3j) | Idempotent migration + post-verify; snapshot før mutation; ejer ser dry-run-diff (antal ryttere pr. mål-trup pr. hold). **DATAFUNDAMENTET LEVERET 15/9 (#4619):** `riders.squad` + `academy_graduation.from_squad`/`to_squad`, `SQUAD_CAPS`, begge overgange, backfill-script (`--dry-run` default). UI'en (trupsider, trup-Select, Graduation Day, rejse-kortet) og flyt-endpointets generalisering er IKKE med — de ligger i bølge 6 |
| **2 · U23 team + U23-kalender + U23-pyramide** ([#4620](https://github.com/NicolaiDolmer/CyclingZone/issues/4620)) | Kalender, AI-fyld, udtagelse via assistent, taktik via Planning Center, ranglister, op/nedrykning | Scorecard C1-C3, C7 (addendum §5); `CALENDAR_RULES.md` opdateres i samme PR |
| **3 · Junior team + junior-kalender + junior-pyramide** ([#4621](https://github.com/NicolaiDolmer/CyclingZone/issues/4621)) | Fuld tre-tier | Samme gates, genmålt mod da-aktuel population |

Hver slice = egen spec der citerer denne fil, egen PR, egen sim hvor markeret. Ingen slice un-gater sig selv.

---

## 6. Åbne parametre (afgøres i slice-specs, ikke gættet i kode)

| # | Parameter | Afgøres af |
|---|---|---|
| 1 | Loft pr. trup — **sim-startpunkt ejer-valgt 15/9: U23 12, junior 10** (bygget i `SQUAD_CAPS`, #4619; kalibreres stadig). **Princip ejer-valgt 10/9 (D-032):** samme grundloft for alle klubber; ekstra pladser købes som facilitetstrin med anlægspris og stigende drift pr. plads; kapacitet følger aldrig division eller resultater | økonomi-sim i slice 1/2 + ejer-go (tal, trin, priser) |
| 2 | Drift pr. plads pr. tier | økonomi-sim (Scorecard C3) + ejer-go |
| 3 | Antal divisioner i ungdomspyramiderne | felt-gaten (C1) mod population + ejer-go. **C1 målt 23/9 (#5518, §2.3):** den fulde 1/2/4/8 fejler ved spejlet puljetilknytning; ejer-valget står i PR'en til #5518 |
| 4 | Løbsfrekvens pr. tier | `CALENDAR_RULES.md`-arbejdet i slice 2 |
| 6 | Tidlig oprykning "wonderkid" (addendum §7.1: fra 21) | bortfalder: opad er altid tilladt (§2.2) |
| 7 | Præmiepenge i ungdomsløb | efter slice 2-økonomidata, egen ejer-beslutning |
| 8 | U23-fødselsbåndet — **LUKKET 18/9 (#5376), variant A** | ejer-valgt; båndet lever i `backend/lib/riderBirthPriors.js`. Engangs-generatoren er bygget (#5518, `RIDER_GENERATION.md` §8b3). Stadig åbent: antal AI-juniorer pr. hold og go på `--apply` ved cutover (begge ejer-valg) |

---

## 7. Kendte modsigelser der skal rettes når slicen rører dem

| # | Modsigelse | Vinder |
|---|---|---|
| 1 | Addendum 16/7 §1.1/§2: potentiale 1-99 i DB vs. `PROGRESSION_RULES.md` §3: 1-6 internt (ejer 13/8). **Afgjort 11/10 og 23/10 (#6110): 1-99 bygges i Udvikling 2.0, bag flag** | `PROGRESSION_RULES.md` §3 + spec `2026-10-23-6110-potentiale-et-tal-samlet-design.md` |
| 2 | Addendum 16/7 §1.1: "Junior-hold (16-18)" vs. doktrin 8/6: "Junior = U19, normally 17-18" | Denne fil §2.1: trup 16-18, løb fra 16 (ejer 24/9; før 17). Begge tilfredsstilles |
| 3 | Addendum §7.1: tidlig oprykning fra 21 som undtagelse | Denne fil §2.2: opad altid tilladt |
| 4 | ~~`GAME_INVARIANTS.md`: "8-plads akademi-cap håndhæves på ENHVER akademi-tilføjelse"~~ | **LUKKET 15/9 (#4619):** `GAME_INVARIANTS.md` §Akademi siger nu loft pr. trup (`SQUAD_CAPS`, U23 12 / junior 10). Restgæld: RPC'ernes egen 8-cap i SQL |
| 5 | `help.json:1151` lover en trupstruktur der ikke findes | Slice 0 |
| 6 | ~~Akademi-promotion-spec 18/6: tvunget valg ved 22~~ | **LUKKET 15/9 (#4619):** `GRADUATE_AGE = 23`, afledt af `SQUAD_MAX_AGE.u23 + 1` i `backend/lib/squads.js`. **Restgæld:** `help.json` (en+da) `academy.graduation` siger stadig 22 — spiller-vendt copy skrives sammen med patch noten ved bølgens close-out, ikke i datamodel-PR'en |
| 7 | `academy_graduation.status='sold'` stemples når auktionen **oprettes**, ikke når den **afgøres** — status siger "listet", ikke "solgt" (#4495 punkt 2) | Indtil videre: `resolveUnsoldGraduate` retter rækken til det der faktisk skete (`promoted`/`released`) når salget ikke blev til noget. En egentlig `listed` → `sold`/`unsold`-livscyklus kræver migration + ejer-go og er ikke bygget |

---

## 8. Kildedokumenter

**Ejer-beslutninger (hensigt, dateret):**
- 8/6 doktrin: `docs/superpowers/specs/2026-06-08-living-world-product-doctrine-design.md` §Youth and generations
- 18/6 graduering: `docs/superpowers/specs/2026-06-18-academy-promotion-flow-design.md`
- 11/7 ungdomsbue: `docs/superpowers/specs/2026-07-11-training-youth-depth-design.md` §5
- 16/7 tre-tier: `docs/superpowers/specs/2026-07-16-traening-ungdom-verdensklasse-addendum-design.md` §1-2, §7
- 2/9 brainstorm: `docs/superpowers/specs/2026-09-02-akademi-tre-trupper-design.md`

**Byggestatus:** `docs/FEATURE_STATUS.md` (Academy-afsnittene) · epic [#2492](https://github.com/NicolaiDolmer/CyclingZone/issues/2492) · [#932](https://github.com/NicolaiDolmer/CyclingZone/issues/932) · [#958](https://github.com/NicolaiDolmer/CyclingZone/issues/958) (lukket, superseded)

**Kode (verificér altid mod denne):** `backend/lib/academyFlag.js` · `academyIntake.js` · `academyGraduation.js` · `academyGraduationSweep.ts` · `academyTransfer.js` · `stuckAcademyGraduates.js` · `sundayIntakeTick.js` · `academyIntakeExpirySweep.js` · `academyPnl.ts` · `riderSeasonAge.js` · `frontend/src/pages/AcademyPage.jsx` · `database/2026-06-25-academy-promote-demote.sql`

**Design:** `docs/design/PAGE_TEMPLATES.md` (bindende) · `docs/design/youth-tiers/` (wireframes + brief)


### Reference ceiling for the pending AI youth lift (#6668, owner 26/10)

Each planned lift is limited by an age-specific upper reference from human youth teams. The policy is supplied from a private `balance-internals/` file with `--level-policy`; its calibration and measurements remain private. Existing riders already above that reference stay unchanged and receive no further lift (owner clarification 26/10). No rider is lowered. Missing reference data or a changed/new rider exceeding the reference blocks apply before the first write. Dry-run reports distinguish those existing exceptions from violations. Apply still requires the owner's explicit go after reviewing the fresh private report. Wave patch notes are collected at close-out.
