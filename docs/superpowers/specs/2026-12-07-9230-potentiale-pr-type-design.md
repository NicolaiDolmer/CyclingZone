# Potentiale, prognose og fremgang pr. ryttertype (teknisk design)

**Status:** design 8/12 2026, ingen kode. Ejervalgene i §10 er truffet 8/12. **Issue:** [#9230](https://github.com/NicolaiDolmer/CyclingZone/issues/9230). **Forudsætning for:** Udvikling-fanens tabel "Ryttertyper" og fremtidskurven (ejer-beslutninger 7/12 på #9230). **Bygger på:** #6110 (ét skøn med sikkerhedsord), #8523 (samlet prognose), #8604 (trend-prognosen), #9106 (potentiale pr. type, retning B). AGENTS 36: design og målt baseline før første PR.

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

- **Samme kilde som det samlede tal.** Typetallene skrives af den samme writer (`potentialEstimateWriter.js`), i samme række og samme skrivning som `value`/`certainty`, i en ny kolonne `rider_potential_estimates.type_values jsonb` (`{ "climber": 72, "puncheur": 68, ... }`, kun heltal). De skrives kun, når skønnet skrives (nyt kig, søndag, holdskifte, backfill).
  - Det sikrer, at typetallene **kun flytter sig, når det samlede tal flytter sig**. I dag driver de lidt dag for dag, fordi båndene regnes fra evnerne nu.
  - Sikkerhedsordet er det samlede tals ord. Der er ingen ekstra usikkerhed pr. type (gate H4: usikkerhed og loft forlader aldrig serveren).
  - "Ændret siden sidst" kan følge med senere via `previous_type_values`. Den er ikke med i v1, fordi siden ikke viser ændringer pr. type.
- **Invariant P1 ved skrivning:** `max(type_values) == value`. Det sikrer ankeret fra #9106. Der skrives en test på writeren.
- **Live-gulv ved læsning (Codex P2):** det samlede tal vises i dag som `max(ratingFloor(ratingNu), value)` (`publicEstimateView`), så træning mellem to skrivninger kan løfte det viste tal uden at ændre `row.value`. Typetallene får det samme gulv pr. type ved hver læsning: vist potentiale i typen k = `max(nu_k, type_values[k])`, hvor `nu_k` er typens live-rating (§5, P3).
  - Det bevarer P1 på det viste: rytterens samlede rating nu er højeste `nu_k`, så `max_k max(nu_k, tv_k) = max(max nu, max tv) = max(ratingNu, value)`, og det er præcis det viste samlede tal.
  - En type kan dermed aldrig vise potentiale under sin rating nu.
  - Testen dækker en træningsdag uden ny skrivning af skønnet: Nu stiger over det gemte tal, og det viste samlede tal skal stadig være lig med højeste viste typetal.
- **Andres ryttere:** writeren skriver kun typetal med den viden holdet har (scout-niveau og kig, som `value`). Uscoutet eller AI-hold giver ingen typetal (`hidden` som i dag). Klienten får aldrig mere end det heltal, scouting giver.
- **Overgang med eksplicit feltbackfill (Codex P2):** writerens `backfill`-trigger kan ikke fylde feltet. `planEstimateWrite` returnerer `keep/already_stored`, så snart der findes en gemt række, og søndag og holdskifte springer rækker over, når viden og loft er uændret.
  - Der bygges derfor en egen idempotent kørsel `type_values_backfill_9230`. Den tager kun rækker med `type_values IS NULL`, regner typetallene med det **gemte** `value` som anker og samme viden, som writeren læser i dag (`knowledge_key` på rækken og kig fra `scout_actions`), og skriver kun `type_values`.
  - `value`, `certainty`, `previous_*` og `changed_at` røres ikke, så backfillen ligner aldrig en ændring for spilleren.
  - Kørslen er dry-run først, med optælling før og efter, og apply sker post-merge efter #2642.
  - Indtil den har kørt, regnes rækker uden feltet ved læsning med `buildTypePotentials`, som i dag. Læse-fallbacken fjernes, når en optælling i prod viser 0 rækker med `type_values IS NULL` blandt synlige skøn. Det sker i samme PR som rydningen (refactor og dead code i samme PR).

### 3.3 Fravalgt: regne ved hver anmodning (status quo)

Det er billigt (§6), men tallene driver med træningen uden at skønnet ændrer sig, og "Højeste potentiale"-mærket kan derfor skifte type uden ny viden. Det bryder ejerens regel om samme skøn og sikkerhedsord som det samlede tal.

## 4. Prognose og fremgang pr. type (kun egne ryttere)

### 4.1 Design: typerne kommer fra trend-kørslen

Trend-simuleringen fører allerede hele evne-tilstanden frem dato for dato og regner `roleOutputRaw` for alle 8 roller på hver dato for at finde den bedste (`bestRatingRaw`). Designet gemmer de 8 tal i stedet for kun maks.

- `simulateTrend` returnerer desuden `roleRatings[role][dateIndex]`. Prognosen pr. type er typens eget punkt efter samme regel som i dag (`prognosisPoint`: toppen, eller "om et år" efter faldets start), med samme gulv (aldrig under typens rating nu før toppen) og samme loft (1-99).
- **Invariant P2:** samlet prognose `value == max(types[*].value)`. Det gælder per konstruktion: maks over datoer af maks over roller er lig med maks over roller af maks over datoer. Der skrives en test, og den samlede værdi afledes fremover af typerne, så de ikke kan skilles ad.
- **Fremgang** = Prognose minus Nu pr. type, regnet ved læsning (Nu er live, se §5).
- **Topper omkring** pr. type: datoen for typens top omregnet til sæson og alder (`topIndex` pr. rolle).
- **Kurven:** pr. type gemmes ét punkt pr. sæsonslut fra nu til simuleringens slut (typisk 8-12 punkter). Historikken til venstre bygges som i dag af `rider_derived_ability_history` med samme opskrift (`ratingForRole`), så kurven er sammenhængende ved "Nu".
- **Lagring:** to nye kolonner på `rider_prognosis_trend`: `types jsonb` (`{ role: { value, horizon, topSeason } }`) og `curve jsonb` (`{ role: [r1, r2, ...] }`, heltal). `PROGNOSIS_TREND_VERSION` hæves til `8604-trend-v2`, så hashen ændres, og næste daglige kørsel skriver alle rækker om. Der kræves ingen særskilt backfill.
- **Læring:** `learning`-mærket gælder rækken og dermed alle typer (samme datoer). Tabellen viser samme korte tekst som hovedet.

### 4.2 Hvad der fjernes

`buildTypePrognoses` og typestien gennem `pacePrognosis`/`loadPaceSnapshots` i `buildScoutingReportFromView` fjernes for egne ryttere, når kontakten for denne fane er tændt. Fart-modellen bliver kun som fallback for hovedet, så længe `prognosis_trend_8604` findes som kontakt. Den er tændt i prod, så fallbacken er død kode, der ryddes i en separat oprydnings-PR efter ejer-go på at fjerne kontakten.

`typesFallback: "noTrainingBasis"` (#8900) forsvinder. Trend-modellen har altid en fart (egen trend, egen historik eller normal træning for potentialet), så der er altid en prognose, eventuelt med `learning`.

## 5. Konsistens: regler, der testes

| # | Regel | Hvordan |
|---|---|---|
| P1 | Højeste viste potentiale pr. type = det viste samlede potentiale | writer-test (gemt) + læse-test med live-gulv efter en træningsdag uden ny skrivning (§3.2) |
| P2 | Forventet top i hovedet = højeste prognose pr. type | afledt + test |
| P3 | "Nu som X" i hovedet = Nu i typen X i tabellen | begge læser `roleOutputRaw` på live-evnerne (`rider_derived_abilities`), aldrig `riders.best_role_rating` (halter efter værdikørslen) |
| P4 | Kurvens punkt ved "Nu" = tabellens Nu | samme opskrift, ét svar |
| P5 | Prognose ≥ Nu pr. type før toppen | gulvet fra `trendView`, nu pr. type |
| P6 | Prognosen må gerne ligge over potentialet | ejerdefinition (#8523); ingen klemning mellem de to |
| P7 | Andres ryttere får aldrig `types`/`curve` fra trend-tabellen | læsningen filtrerer på eget hold, og routen afviser andres; test som i #8523 |

**Kendt resterende afvigelse:** "Nu" er live, mens prognosen er fra seneste kørsel (højst en time gammel, eller ved næste hash-ændring). En træningsdag kan løfte Nu over en uændret prognose. P5's gulv dækker det, og ellers er tallene højst én kørsel bagud.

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

**CPU (lokalt, node, syntetisk rytter, 468 simulerede datoer):** trend-simulering ca. 1,6 ms pr. rytter. At regne 8 rolle-ratings pr. dato separat ville koste ca. 0,7 ms ekstra, men simuleringen regner dem allerede i `bestRatingRaw`. At gemme dem i stedet for kun maks er derfor **ca. 0 ms ekstra CPU**. Den daglige fulde kørsel (ca. 3.000 rækker kl. ca. 04 UTC, derefter få pr. time) koster stadig få sekunder CPU.

**Ikke målt (ingen evidens):** endpoint-tid fra Railway til klient. Antagelse: `GET /riders/:id/scouting-report` laver i dag ca. 7 sekventielle bølger af Supabase-kald (kontekst, sæson, bånd, fart-billeder i to trin, trend, aldring). Netværket dominerer, ikke SQL.

## 7. Ydelse efter designet

- **Læsning, egen rytter:** prognose, fremgang, top og kurve for alle typer kommer fra **én række** (`rider_prognosis_trend` på PK). Potentiale pr. type kommer fra **én række** (`rider_potential_estimates` på PK). Fart-billederne (de to historik-læsninger på 60 dage, inkl. den kolde på 83 ms) læses ikke længere til prognosen. Typestien sparer altså to sekventielle bølger og den eneste kolde læsning.
- **Kurvens historik** læser hele karrieren fra `rider_derived_ability_history` (0,7 ms, p95 ca. 25 KB). Det gør Udvikling-fanen allerede i dag.
- **Rækkestørrelse:** `types` + `curve` er ca. 8 × (3 tal + ca. 10 punkter) heltal, anslået 0,6-1 KB jsonb pr. række. Med ca. 3.000 rækker giver det ca. 3 MB ekstra. `type_values` er ca. 150 byte × 13.886 = ca. 2 MB.
- **Skrivning:** writeren regner allerede båndene for egne ryttere i scouting-rapporten. Det samme arbejde flyttes til skrivningen, som sker sjældnere (søndag, kig, holdskifte) end visning.
- Ingen nye indeks er nødvendige. Valgfrit og uden for scope: et sammensat indeks `(rider_id, snapshot_date)` på `rider_ability_race_day_history` til de andre flader, der stadig læser den.

## 8. Alternativer

**Prognose pr. type**

| | Fordel | Ulempe |
|---|---|---|
| **A. Udvid trend-kørslen (anbefalet)** | Én model for alle tal (løser 70/60), ca. 0 ms ekstra CPU, én række pr. visning, kurven følger med gratis | Migration (2 kolonner) og versionshop; tallene er højst én kørsel gamle |
| B. Kør trend-simuleringen ved hver anmodning | Altid helt frisk | Kræver hele karrierens afregnede XP (`training_rider_ticks`) og normaltræningsmålingen pr. anmodning; tunge læsninger på en profilvisning; dobbelt kode |
| C. Behold fart-modellen pr. type, og lad hovedet bruge maks af den | Ingen migration | Går imod #8604 (ejerens valgte prognose), 30-dages-fart støjer, ingen kurve, og #8900-hullet (ingen grundlag) består |

**Potentiale pr. type**

| | Fordel | Ulempe |
|---|---|---|
| **A'. Skriv `type_values` med skønnet (anbefalet)** | Samme skøn, samme ord og samme tidspunkt som det samlede tal; stabilt mellem kig; ét PK-opslag | Migration + writer-ændring + backfill (eksisterende trigger) |
| B'. Regn ved anmodning (i dag) | Ingen migration | Driver dag for dag med evnerne; mærket "Højeste potentiale" kan skifte uden ny viden |

## 9. Byggeplan (kun til orientering; hver PR som kladde og bag ny kontakt `development_tab_types_9230` seedet `off`)

1. **Data:** migration (`type_values`, `types`, `curve`), writer skriver `type_values`, feltbackfillen `type_values_backfill_9230` (dry-run, apply post-merge), trend v2 skriver `types`/`curve`, invariant-tests P1/P2/P5/P7. Ingen spillertekst og ingen visning.
2. **Læsning:** scouting-rapport/projection svarer `types[]` med `{ key, now, potential, prognosis, progress, topSeason }` og `curve` for egne ryttere bag kontakten; andres ryttere får kun `now` + scoutet `potential`.
3. **UI:** tabellen, minimeret visning og kurven efter hifi (ejer-billede før merge).
4. **Oprydning:** fjern fart-typestien og læse-fallbacken, når backfill er målt komplet.

## 10. Ejervalg (8/12, ud fra A/B-billeder, står på #9230)

1. **Nykøbt egen rytter uden egne træningsdatoer: A, prognose fra start.** Trend-prognosen vises pr. type med det samme sammen med "lærer"-linjen (`learning` på rækken), også før han har trænet på holdet. Der er ingen "–"-periode.
2. **"Bedste nu" ved lige rating: A, primær type vinder.** Kun ét "Bedste nu"-mærke efter samme regel som `bestRoleForAbilities`: står flere typer lige, vinder den primære type, derefter den sekundære.
