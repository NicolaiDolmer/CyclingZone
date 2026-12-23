# Potentiale, prognose og fremgang pr. ryttertype (teknisk design)

**Status:** design 8/12 2026, ingen kode. Ejervalgene i §10.1-2 er truffet 8/12, §10.3 er åben: ejer-beslutning. Revideret efter Codex-review (2 × P2) og uafhængigt Opus-review (F1-F11). **Issue:** [#9230](https://github.com/NicolaiDolmer/CyclingZone/issues/9230). **Forudsætning for:** Udvikling-fanens tabel "Ryttertyper" og fremtidskurven (ejer-beslutninger 7/12 på #9230). **Bygger på:** #6110 (ét skøn med sikkerhedsord), #8523 (samlet prognose), #8604 (trend-prognosen), #9106 (potentiale pr. type, retning B). AGENTS 36: design og målt baseline før første PR.

**Bygget 17/12 (ejerens svar 17/12):** kun prognose-delen, fremrykket fra resten: én beregning for alle typer og det store tal (§4.1's punktregel og §5's P-regler), gemt i `rider_prognosis_trend.types` som `{ "<type>": heltal }` med én fælles horisont på rækken. `curve`, `topSeason`, `type_values` og tabellen på Udvikling-fanen er ikke bygget. Gældende regler: `docs/PROGRESSION_RULES.md`.

**Ændringer over tid (23/12, #9664), bag slukket kontakt `rider_history_2490`:** `rider_prognosis_trend` og `rider_potential_estimates` overskrives stadig. Hver ændring gemmes ved siden af i `rider_prognosis_history` og `rider_potential_history`, så den seneste ændring kan vises dage efter: den nyeste række er efter-tallet, rækken før er før-tallet, og `previous_measured_at` er den seneste dag, før-tallet vides at have gældt. Visningen er ikke bygget.

## 1. Hvad siden skal vise

Profilens Udvikling-fane får en tabel med alle 8 typer i fast rækkefølge (Sprinter, Bakkerytter, Brostensrytter, Baroudeur, Rouleur, Tidskører, Etapeløbsrytter, Bjergrytter):

| Kolonne | Egne ryttere | Andres ryttere |
|---|---|---|
| Nu | rating i typen i dag | samme |
| Potentiale | skøn pr. type, samme sikkerhedsord som det samlede tal | kun det scouting giver (som i dag) |
| Prognose | toppen i typen, hvis farten fortsætter | vises ikke |
| Fremgang | Prognose minus Nu | vises ikke |

Minimeret viser tabellen "Bedste nu", "Højeste potentiale" og "Næsthøjeste potentiale" (falder to sammen, vises typen én gang med begge mærker). Hovedet viser Nu, Denne sæson, Potentiale, Forventet top og Topper omkring. Kurven viser alle typer over hele karrieren: historik til venstre for nu, prognose til højre og hover med rating pr. type pr. sæson.

## 2. Fejlen fra 7/12: hvorfor 70 og 60 kan stå samtidig

**Rodårsag (fundet i koden, ikke gætteri):** hovedets "Forventet top" og typetabellens prognose regnes i to forskellige modeller.

- **Hovedet** læser `prognosisView`. Med `prognosis_trend_8604 = on` (prod, målt 8/12) kommer tallet fra `rider_prognosis_trend`. Det er trend-simuleringen (`simulateTrend`), som fører alle 17 evner frem med XP-fart, motorens pris og aldring, og tager **bedste rolle** på hver dato (`bestRatingRaw`).
- **Typerne** kommer fra `buildTypePrognoses` i `potentialEstimateRead.js`. Det er den gamle **fart-model** (`pacePrognosis`: rating-fart de seneste 30 dage mod et typemål ankret i skønnet, #9106).

De to modeller måler fart forskelligt (XP over karrieren mod ratingpoint over 30 dage) og har forskellige mål (frit simuleret top mod skøn-ankret typemål). Derfor kan hovedet sige 70, mens bedste types egen prognose siger 60. Begge tal er "rigtige" i hver sin model, men de modsiger hinanden for spilleren. Det er samme klasse som egomadsens 73/40 (#9230 punkt 1).

**Løsning:** én model og én kørsel for alle prognosetal (§4). Så er hovedets tal per konstruktion lig med maks. af typetallene.

## 3. Potentiale pr. type

### 3.1 Hvad der findes i dag

`buildTypePotentials` (#9106) regner allerede potentiale pr. type: spejderens prognosebånd pr. type (`buildTypePrognosisBands`, maskeret efter holdets scout-niveau) giver et midtpunkt pr. type. Typen med det højeste midtpunkt får det samlede skøn som sit tal, og de andre ligger under med deres afstand til den. Typetallet er aldrig under niveauet i dag og højst 99. Det regnes **ved hver anmodning** og vises i dag kun, når typerne falder tilbage til potentiale (`typesBasis = "potential"`).

### 3.2 Design

**Egne ryttere: gemt med skønnet.**
- Typetallene skrives af den samme writer (`potentialEstimateWriter.js`), i samme række og samme skrivning som `value`/`certainty`, i en ny kolonne `rider_potential_estimates.type_values jsonb` (`{ "climber": 72, "puncheur": 68, ... }`, kun heltal). De skrives kun for egne ryttere.
- Typetallene flytter sig **kun ved skrivning af skønnet** (nyt kig, egne træningsdatoer, søndag, holdskifte, backfill), ikke dag for dag med evnerne. Bemærk: rækken kan skrives, uden at `value` ændres (ny `knowledge_key` eller nyt loft), og så kan typetallene flytte sig med uændret samlet tal.
- Sikkerhedsordet er det samlede tals ord. Der er ingen ekstra usikkerhed pr. type (gate H4: usikkerhed og loft forlader aldrig serveren).
- "Ændret siden sidst" pr. type er ikke med i v1, fordi siden ikke viser ændringer pr. type.

**Gemt råt, gulv ved læsning (Opus F3, Codex P2).**
- `type_values[k]` er det **rå** typemål efter ankringen fra #9106 (spejderens bedste type får skønnet, de andre ligger relativt under, inden for skalaen 1-99). Det gemmes uden gulv på typens rating nu, ligesom `value` gemmes uden gulv (`potentialEstimate.js`, gulvet lægges på i `publicEstimateView`). Den præcise regning står kun i koden og i `balance-internals/` (hard rule 17).
- Ved læsning vises typen k som `max(nu_k, type_values[k])`, hvor `nu_k` er typens live-rating (P3). Det samlede tal vises som i dag: `max(ratingFloor(ratingNu), value)`.
- **P1 ved skrivning:** `max(type_values) == value` (ankeret fra #9106). Writer-test.
- **P1 på det viste:** rytterens rating nu er højeste `nu_k`, så `max_k max(nu_k, tv_k) = max(ratingNu, value)`, og det er det viste samlede tal. Læse-test: en træningsdag uden ny skrivning løfter Nu over det gemte tal, og P1 skal stadig holde.
- **Efter toppen:** i dag (`buildTypePotentials`) er en type efter toppen lig med niveauet nu, mens det samlede tal stadig kan stå over. Det bryder P1 på det viste. Åbent: ejer-beslutning (§10.3): samme formel i alle aldre (A: P1 holder altid), eller "efter toppen = nu" pr. type (B: P1 gælder kun før toppen).

**Andres ryttere: uændret, regnet ved visning (Opus F4).**
- Andres ryttere bruger fortsat `buildTypePotentials` ved hver anmodning med viewerens niveau ved visning (`level = state.levels[rider.id]`, `bandScout` = spejderen bag seneste kig), og gaten `!own && level <= 0 → ingen typer` bevares.
- `type_values` læses **kun**, når `rider.team_id === viewer` (ikke kun `row.team_id`). En tidligere egen rytter falder dermed tilbage til visnings-stien efter salget.
- Begrundelse: en række skrevet mens rytteren var egen (maks-niveau og stærkeste spejder) ville efter et salg vise typetal med egen-præcision, også uden kig. Det er mere, end holdet ser i dag. `withFormerRiderDecay` ændrer kun ordet.
- Prisen er, at andres typetal stadig kan drive lidt med evnerne. Det er status quo og lækker intet nyt.

**Writerens input (Opus F5).** Båndene regnes i dag kun i læsestien. Writeren skal for hvert hold med egne ryttere hente:
- holdets stærkeste aktive spejder som det fulde scout-objekt med `overall`, som `reportScouts.scoutFor(id, { own: true })`, ikke kun tier
- `rider.potentiale`, de synlige evner nu, alder (`scoutBandAge` med samme referencesæson som `loadRoleBands`) og primær/sekundær type
- XP-parametrene (`loadEstimateDevelopmentXp`)
- `level = maxLevel`

Der er to vidensbegreber, og de holdes adskilt:
- **Sikkerhedsordet** kommer fra `knowledge_key` (som i dag).
- **Spredningen mellem typerne** kommer fra spejderens niveau.

For egne ryttere er begge altid "fuld viden".

**Overgang med eksplicit feltbackfill (Codex P2).**
- Writerens `backfill`-trigger kan ikke fylde feltet: `planEstimateWrite` returnerer `keep/already_stored`, så snart der findes en gemt række, og søndag og holdskifte springer rækker over, når viden og loft er uændret.
- Der bygges derfor en egen idempotent kørsel `type_values_backfill_9230`. Den tager kun egne ryttere med `type_values IS NULL`, regner typemålene med det **gemte** `value` som anker og skriver kun `type_values`.
- `value`, `certainty`, `previous_*` og `changed_at` røres ikke, så backfillen ligner aldrig en ændring for spilleren.
- Dry-run med optælling før og efter, og apply post-merge (#2642).
- Indtil den har kørt, regnes rækker uden feltet ved læsning med `buildTypePotentials`. Læse-fallbacken fjernes, når en optælling i prod viser 0 egne rækker med `type_values IS NULL`. Det sker i samme PR som rydningen.

**Uafgjort (Opus F11).** Ved lige viste tal afgøres "Højeste" og "Næsthøjeste potentiale" efter samme regel som "Bedste nu" (ejervalg §10.2): primær type, derefter sekundær, derefter spillets faste typerækkefølge. Det sker ofte efter gulvet, når flere typer klemmes op til Nu.

### 3.3 Fravalgt: regne ved hver anmodning for egne ryttere (status quo)

Det er billigt (§6), men tallene driver med træningen uden at skønnet ændrer sig, og "Højeste potentiale"-mærket kan derfor skifte type uden ny viden. Det bryder ejerens regel om samme skøn og sikkerhedsord som det samlede tal.

## 4. Prognose og fremgang pr. type (kun egne ryttere)

### 4.1 Design: typerne kommer fra trend-kørslen

Trend-simuleringen fører allerede hele evne-tilstanden frem dato for dato og regner `roleOutputRaw` for alle 8 roller på hver dato for at finde den bedste (`bestRatingRaw`). Designet gemmer de 8 serier i stedet for kun maks. `simulateTrend` returnerer desuden `roleRatings[role][dateIndex]`.

**Punktreglen pr. type (Opus F1).** "Maks over datoer af maks over roller" giver kun P2, når alle bruger samme indeks-regel. Det gør de ikke efter faldets start. Derfor:
- **Før faldets start** (`horizonIndex = 0`): hver type bruger sin egen top (`topIndex_r`). Den samlede top er da maks over roller af deres tops, så P2 holder eksakt.
- **Efter faldets start** (`horizonIndex > 0`): alle typer bruger **samme indeks som den samlede prognose**, `i* = max(topIndex_best, horizonIndex)` (den eksisterende `prognosisPoint`). Typens prognose er `roleRatings[r][i*]`, og den samlede er `max_r roleRatings[r][i*]`, så P2 holder eksakt.
- Den samlede prognose og den frosne golden (`prognosisTrend8604.golden.mjs`) ændres ikke.
- Modeksemplet fra reviewet bliver en test: A topper på 70 før H og er 66 ved H, mens B er 67 ved H og topper på 68 efter. Begge typer læses ved `i*`, så samlet = 67 = max(66, 67).

**Gulve.** Samme regel som den samlede (`computeTrendPrognosis`/`trendView`):
- Ved horisont "top" er gulvet typens rating nu.
- Ved "year" er der intet gulv. Fremgang kan da være negativ og vises som et negativt tal, fx "−2" (UI-teksten skal tåle det).

**"Topper omkring" pr. type** er en separat oplysning: datoen for typens egen top (`topIndex_r`) omregnet til sæson og alder, uafhængig af punktreglen.

**Stopbetingelsen (Opus F2).** Simuleringen stopper i dag, når den bedste serie er forbi sin top + én sæson (`prognosisTrend8604.js`, løkkens `break`). En type, der topper senere, bliver skåret af. Ny regel:
- Stop først, når **alle** roller er forbi deres egen top + én sæson og forbi `horizonIndex`.
- Den samlede prognose læses stadig ved `i*`, som ikke flytter sig af flere datoer.
- Det giver flere simulerede datoer for nogle ryttere. Det er en lille CPU-ændring, men den er ikke 0 ms (§6).

**Øvrigt:**
- **Fremgang** = Prognose minus Nu pr. type, regnet ved læsning (Nu er live).
- **Kurven (Opus F8):**
  - Pr. type gemmes ét punkt pr. sæsonslut fra nu til simuleringens slut. Punktet ligger **efter** sæsonens fordelte fald, altså som rytteren står efter skiftet.
  - Antallet afhænger af alderen. En 19-årig simuleres helt til karrierens slutvindue, så der kan være op til ca. 20 punkter.
  - Kurvens punkt ved "Nu" er live Nu (P4) og ikke `roleRatings[r][0]`. For ryttere efter faldets start er sæsonens fald allerede trukket fra i dato 0.
  - Historikken til venstre bygges som i dag af `rider_derived_ability_history` med samme opskrift.
- **Lagring:** to nye kolonner på `rider_prognosis_trend`: `types jsonb` (`{ role: { value, horizon, topSeason } }`) og `curve jsonb` (`{ role: [r1, r2, ...] }`, heltal). `PROGNOSIS_TREND_VERSION` hæves til `8604-trend-v2`, så næste daglige fulde kørsel regner alle rækker om.
- **Læring:** `learning`-mærket gælder rækken og dermed alle typer. Tabellen viser samme korte tekst som hovedet (ejervalg §10.1).

### 4.2 Overgang og huller (Opus F6, F7)

- **Versionshoppet:** fra deploy til næste fulde kørsel (op til ca. et døgn) har rækkerne v1 uden `types`/`curve`. Kontakten `development_tab_types_9230` tændes derfor først, når en optælling efter den fulde v2-kørsel viser alle rækker på v2. Der er ingen "–"-periode for spilleren (ejervalg §10.1).
- **Nykøbt rytter uden række:** timekørslen tager i dag kun ryttere uden række, op til en time senere. Holdskiftet sætter derfor en øjeblikkelig `onlyMissing`-kørsel for det nye hold i gang (samme funktion som timekørslen), så rækken normalt findes inden for sekunder.
- **Indtil rækken findes, og når simuleringen returnerer `null`** (manglende evner eller alder): tabellen viser Nu og Potentiale, Prognose og Fremgang er tomme, og "lærer"-linjen står. Det er samme tilfælde, hvor hovedet i dag heller ikke har en trend-prognose.
- **Alder på tallet:** eksisterende rækker regnes kun ved den daglige fulde kørsel fra kl. 05 dansk tid. Prognosen kan altså være op til ca. et døgn gammel.
- **Solgt rytter:** hans række fjernes også kun ved den fulde kørsel. Læsningen af `types`/`curve` gater derfor på `rider.team_id === viewer` og ikke kun på `row.team_id` (P7).

### 4.3 Hvad der fjernes

`buildTypePrognoses` og typestien gennem `pacePrognosis`/`loadPaceSnapshots` i `buildScoutingReportFromView` fjernes for egne ryttere, når kontakten for denne fane er tændt. Fart-modellen bliver kun som fallback for hovedet, så længe `prognosis_trend_8604` findes som kontakt. Den er tændt i prod, så fallbacken er død kode, der ryddes i en separat oprydnings-PR efter ejer-go på at fjerne kontakten. `typesFallback: "noTrainingBasis"` (#8900) forsvinder.

## 5. Konsistens: regler, der testes

| # | Regel | Hvordan |
|---|---|---|
| P1 | Højeste viste potentiale pr. type = det viste samlede potentiale (egne ryttere) | writer-test på det gemte + læse-test med live-gulv efter en træningsdag uden ny skrivning. Efter toppen afhænger reglen af §10.3 |
| P2 | Forventet top i hovedet = højeste prognose pr. type | fælles indeks efter faldets start, egne tops før. Test inkl. modeksemplet (§4.1) |
| P3 | "Nu som X" i hovedet = Nu i typen X i tabellen | begge læser `roleOutputRaw` på live-evnerne (`rider_derived_abilities`), aldrig `riders.best_role_rating` (halter efter værdikørslen) |
| P4 | Kurvens punkt ved "Nu" = tabellens Nu | ankret i live Nu, ikke i simuleringens dato 0 |
| P5 | Prognose ≥ Nu pr. type ved horisont "top" | gulvet fra `trendView`, nu pr. type. Ved "year" intet gulv, som den samlede |
| P6 | Prognosen må gerne ligge over potentialet | ejerdefinition (#8523); ingen klemning mellem de to |
| P7 | Kun egne ryttere får `types`/`curve` og `type_values` | gate på `rider.team_id === viewer` (en solgt rytters række kan stå til næste fulde kørsel). Andres ryttere går gennem visnings-stien med gaten `!own && level <= 0`. Test som i #8523 |

**Kendt resterende afvigelse:** "Nu" er live, mens prognosen kan være op til ca. et døgn gammel (§4.2). En træningsdag kan løfte Nu over en uændret prognose. P5's gulv dækker det ved horisont "top".

## 6. Målt baseline (prod, read-only, 8/12 2026)

**Kontakter:** `potential_estimate_display`, `potential_estimate_writes`, `development_xp_model` og `prognosis_trend_8604` står alle på `on`.

**Datamængde:**

| Tabel | Rækker | Størrelse inkl. indeks |
|---|---:|---:|
| `riders` | 22.015 | 27 MB |
| `rider_derived_abilities` | 22.015 | 29 MB |
| `rider_potential_estimates` | 13.886 | 3,1 MB |
| `rider_prognosis_trend` | 2.999 | 1,2 MB |
| `rider_derived_ability_history` | 270.602 | 188 MB |
| `rider_ability_race_day_history` | 183.988 | 138 MB |

Evne-historik pr. rytter: median 5 rækker, p95 62, maks 155, ca. 410 byte pr. række. Hele karrieren for en rytter i p95 er ca. 25 KB.

**Forespørgselstid (EXPLAIN ANALYZE):**

| Læsning (det fanen bruger i dag) | Tid |
|---|---|
| Holdets skøn + trend + evner + rytter, join for ét helt hold (55 ryttere) | 2,3 ms |
| Evne-historik, én rytter, 60 dage (62 rækker) | 1,4 ms |
| Løbsdags-historik, én rytter, 60 dage (134 rækker) | **83 ms kold** (140 blokke fra disk), 1,0 ms varm |
| Evne-historik, én rytter, hele karrieren (68 rækker) | 0,7 ms |

Løbsdags-historikken bruger indekset på `rider_id` alene og filtrerer datoen bagefter (19 rækker smidt). Det er den eneste læsning med kold disk-pris.

**CPU (lokalt, node, syntetisk rytter, 468 simulerede datoer):** trend-simulering ca. 1,6 ms pr. rytter. At regne 8 rolle-ratings pr. dato separat ville koste ca. 0,7 ms ekstra, men simuleringen regner dem allerede i `bestRatingRaw`. At gemme dem i stedet for kun maks er derfor **ca. 0 ms ekstra CPU**. Den daglige fulde kørsel (ca. 3.000 rækker fra kl. 05 dansk tid, dvs. 04 UTC om vinteren og 03 UTC om sommeren, derefter kun manglende ryttere hver time) koster stadig få sekunder CPU. Den nye stopbetingelse (§4.1) forlænger nogle simuleringer. Tillægget måles på den rigtige population før første PR.

**Ikke målt endnu (skal måles før første PR, AGENTS 36):** writerens ekstra arbejde. Søndagskørslen rammer op til ca. 13.900 par (rytter, hold), men `type_values` skrives kun for egne ryttere. For hver af dem skal båndene regnes (`buildTypePrognosisBands`, to fremskrivninger med XP-parametre) sammen med spejder-opslaget pr. hold.

**Ikke målt (ingen evidens):** endpoint-tid fra Railway til klient. Antagelse: `GET /riders/:id/scouting-report` laver i dag ca. 7 sekventielle bølger af Supabase-kald (kontekst, sæson, bånd, fart-billeder i to trin, trend, aldring). Netværket dominerer, ikke SQL.

## 7. Ydelse efter designet

- **Læsning, egen rytter:** prognose, fremgang, top og kurve for alle typer kommer fra **én række** (`rider_prognosis_trend` på PK). Potentiale pr. type kommer fra **én række** (`rider_potential_estimates` på PK). Fart-billederne (de to historik-læsninger på 60 dage, inkl. den kolde på 83 ms) læses ikke længere til prognosen. Typestien sparer altså to sekventielle bølger og den eneste kolde læsning.
- **Kurvens historik** læser hele karrieren fra `rider_derived_ability_history` (0,7 ms, p95 ca. 25 KB). Det gør Udvikling-fanen allerede i dag.
- **Rækkestørrelse:** `types` + `curve` er højst ca. 8 × (3 tal + op til ca. 20 punkter) heltal, anslået 0,6-1,5 KB jsonb pr. række. Med ca. 3.000 rækker giver det højst ca. 4,5 MB ekstra. `type_values` er ca. 150 byte pr. egen rytter, altså højst ca. 0,5 MB, da kun egne rækker får feltet.
- **Skrivning:** båndene regnes i dag kun i læsestien (scouting-rapporten), ikke i writeren. For egne ryttere flyttes arbejdet til skrivningen, som sker sjældnere end visning. Writeren får nye opslag pr. hold (§3.2: spejder-objekt, potentiale, evner, XP-parametre). CPU-tillægget måles før første PR (§6).
- Ingen nye indeks er nødvendige. Valgfrit og uden for scope: et sammensat indeks `(rider_id, snapshot_date)` på `rider_ability_race_day_history` til de andre flader, der stadig læser den.

## 8. Alternativer

**Prognose pr. type**

| | Fordel | Ulempe |
|---|---|---|
| **A. Udvid trend-kørslen (anbefalet)** | Én model for alle tal (løser 70/60), lille CPU-tillæg (kun den længere stopbetingelse), én række pr. visning, kurven følger med | Migration (2 kolonner), versionshop med en tændingsgate, ny punkt- og stopregel; tallene kan være op til et døgn gamle |
| B. Kør trend-simuleringen ved hver anmodning | Altid helt frisk | Kræver hele karrierens afregnede XP (`training_rider_ticks`) og normaltræningsmålingen pr. anmodning; tunge læsninger på en profilvisning; dobbelt kode |
| C. Behold fart-modellen pr. type, og lad hovedet bruge maks af den | Ingen migration | Går imod #8604 (ejerens valgte prognose), 30-dages-fart støjer, ingen kurve, og #8900-hullet (ingen grundlag) består |

**Potentiale pr. type**

| | Fordel | Ulempe |
|---|---|---|
| **A'. Skriv `type_values` med skønnet for egne ryttere (anbefalet)** | Samme skøn, samme ord og samme tidspunkt som det samlede tal; stabilt mellem skrivninger; ét PK-opslag | Migration, writer-ændring med nye opslag og en særskilt feltbackfill. Andres ryttere forbliver på visnings-stien |
| B'. Regn ved anmodning (i dag) | Ingen migration | Driver dag for dag med evnerne; mærket "Højeste potentiale" kan skifte uden ny viden |

## 9. Byggeplan (kun til orientering; hver PR som kladde og bag ny kontakt `development_tab_types_9230` seedet `off`)

1. **Data:** migration (`type_values`, `types`, `curve`), writer skriver `type_values`, feltbackfillen `type_values_backfill_9230` (dry-run, apply post-merge), trend v2 skriver `types`/`curve`, invariant-tests P1/P2/P5/P7. Ingen spillertekst og ingen visning.
2. **Læsning:** scouting-rapport/projection svarer `types[]` med `{ key, now, potential, prognosis, progress, topSeason }` og `curve` for egne ryttere (gate `rider.team_id === viewer`) bag kontakten. Andres ryttere får kun `now` + scoutet `potential` via den eksisterende visnings-sti. Kontakten tændes først efter en komplet v2-kørsel (§4.2).
3. **UI:** tabellen, minimeret visning og kurven efter hifi (ejer-billede før merge).
4. **Oprydning:** fjern fart-typestien og læse-fallbacken, når backfill er målt komplet.

## 10. Ejervalg (8/12, ud fra A/B-billeder, står på #9230)

1. **Nykøbt egen rytter uden egne træningsdatoer: A, prognose fra start.** Trend-prognosen vises pr. type med det samme sammen med "lærer"-linjen (`learning` på rækken), også før han har trænet på holdet. Der er ingen "–"-periode.
2. **"Bedste nu" ved lige rating: A, primær type vinder.** Kun ét "Bedste nu"-mærke efter samme regel som `bestRoleForAbilities`: står flere typer lige, vinder den primære type, derefter den sekundære.

### Åbent: ejer-beslutning (ejeren tager den 9/12)

3. **Potentiale pr. type efter toppen (ikke afgjort):** A er samme formel i alle aldre. Typen vises som `max(nu, råt typemål)`, så højeste type altid er lig med det viste samlede tal (P1 holder), også når rytteren aldrig nåede sit skøn. Alternativet er "efter toppen = nu" pr. type som i dag (B). Så kan det samlede tal stå over alle typer, og P1 gælder kun før toppen.
