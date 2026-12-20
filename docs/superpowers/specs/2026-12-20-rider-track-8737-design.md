# Positionsspor for hver rytter (#8737 trin 1) — teknisk design

Ejer-ja 20/12 (#8737, #5113): "Byg den nu (Anbefalet)" og "2,5D-trackeren først (Anbefalet)".
AGENTS regel 36: design og målt baseline før første PR. Regel 43: bevis mod PGlite/PG17.

## Problem

2,5D-trackeren (og senere 3D-filmen) skal vise hver rytter på vejen. I dag gemmer vi kun
tidslinjen (`race_stage_timelines.events`). Løbsfilmen og `replayFrames` (raceStory.js) bygger
ca. 52 frames pr. etape af den, men kun med grupper (størrelse og hul), ikke hvilke ryttere der
er hvor, og kun ved tjekpunkter og hver km de sidste 5 km.

## Hvad motoren faktisk ved (målt)

Motoren (engine/v4) regner i rutesegmenter, ikke i meter. Ved hver segmentgrænse kender den
hver rytters gruppe og gruppens hul til fronten (`groupSnapshots`, allerede i output, aldrig
gemt) og frontens race-tid (`frontElapsedSeconds`, kun internt). Mellem grænserne kører hver
linje med konstant tempo (exactPlace.ts, raceStory.js).

Rute-adapteren (`routeFromStageProfileRow`) deler de gemte segmenter yderligere op, før motoren
kører, så motorens egne grænser er lidt tættere end kolonnen `race_stage_profiles.segments`.
Begge er målt 20/12:

| | Gemt kolonne (2.000 tilfældige prod-etaper) | Motorens segmenter (129 rigtige etaper, baseline-sættet) |
|---|---|---|
| Segmenter pr. etape | 8,4 | 13,6 |
| Segmenter, der rører de sidste 10 km | 1,51 | 1,67 |
| Etaper med kun ét segment de sidste 10 km | 65 % | 50 % |
| Sidste segments længde | median 14,8 km | median 9,9 km |

**Konsekvens:** "hver rytters position hver 100 m" findes ikke i motoren. De sidste 10 km er
typisk én eller to tilstande: indgangen til sidste segment og målstregen. Gemmer vi 100 m-punkter, gemmer vi
interpolation, ikke ny viden, og det koster ca. 9 gange pladsen (se tal).

## Beslutning

Gem motorens egne grænse-tilstande tabsfrit, og udfold til 100 m ved læsning.

1. **Motor (kun observation):** `runSegmentLoop` lægger frontens race-tid ved hvert snapshot i
   en separat liste. Den returneres i tracen (`simulateStageV4WithTrace().trace.snapshot_front_seconds`),
   ikke i `StageOutput`. Motorens input, tilstand, tilfældighed og output er urørte; input-
   checksummen og #1857-genafspilningen ændres ikke.
2. **Spor (`backend/lib/riderTrack8737.ts`, ren):** `buildRiderTrack` laver et kompakt spor:
   startlisten én gang, derefter én frame pr. grænse `{km, t, groups:[{id, kind, gap, r:[indeks]}]}`,
   plus en startframe (hele feltet ved km 0). Hænger tallene ikke sammen, returneres null.
3. **Udfoldning (ren, samme modul):** `riderPositionsAt(track, frontKm)` og
   `riderTrackSamples(track, {windowKm: 10, stepKm: 0.1})` giver hver rytters km, hul og gruppe
   ved et vilkårligt punkt, med motorens konstante tempo. Trackeren bruger den i browseren.
4. **Lager:** ny kolonne `race_stage_timelines.rider_track jsonb` (nullable). Samme række,
   samme RLS, samme idempotente delete-then-insert. Ingen ny tabel.
5. **Kontakt:** `app_config.rider_track_8737` = "on" skriver sporet. Alt andet (mangler, "off",
   fejl) = intet spor. Kontakten ændrer aldrig et resultat, kun om sporet gemmes. Den er slukket.
6. **Tidskørsler:** enkeltstart og holdtidskørsel får intet spor i v1 (de har deres egen kerne
   uden fælles front). Trackeren viser dem ikke.

Ærlig grænse: et angreb midt i det sidste segment ses i sporet som forskellige huller ved
målstregen. Hvor det skete, står allerede i tidslinjen (`finale_attack`, `peloton_splits` med
`exact_km`); trackeren kan bruge det. Finere sandhed kræver, at motoren regner finalen i kortere
stykker. Det ændrer resultater og er en separat beslutning.

Samme grænse gælder tidstab: et uheld eller hul, der opstår midt i et segment, fordeles jævnt over
hele segmentet, fordi sporet kun kender hullet ved grænserne. Undtagelsen er en udgået rytter
(#7639): motoren parkerer ham med et kunstigt hul (`abandonedGapSeconds`), så hans linje
slutter ved udgåelsens km (fra tidslinjens `incident`), med hullet fra gruppen før uheldet.

## Baseline og tal

Målt 20/12. Plads med ægte Postgres-komprimering (PGlite, `pg_column_size`), 120 ryttere med
UUID-id'er, 13 rigtige etaper × 2 seeds. Køretid: gammel motor (HEAD 112bd694) mod ny, 13 etaper
× 3 seeds × 5 gentagelser, 60 ryttere.

| | Pr. etape | Pr. sæson (1.350 etaper) |
|---|---|---|
| I dag: tidslinjen (prod snit, `pg_column_size`) | 12,5 KB (max 84 KB) | ca. 17 MB |
| **Nyt: positionssporet** | **6,9 KB** (max 9,3 KB), 17 KB som tekst | **ca. 9,3 MB** |
| Fravalgt: 100 m-punkter de sidste 10 km gemt | 61,8 KB | ca. 83 MB |

Prod i dag: `race_stage_timelines` 5.196 rækker, 67 MB, 124 ryttere i snit (max 192), ca. 1.350
etaper pr. sæson (sæson 3-5: 1.238 / 1.316 / 1.358).

| Køretid | Før | Efter |
|---|---|---|
| Motor pr. etape, median | 26,53 ms | 26,50 ms |
| Motor pr. etape, snit | 26,95 ms | 28,03 ms (støj, medianen er uændret) |
| Byg sporet | — | 0,18 ms |
| Udfold 101 punkter (100 m, 10 km), i browseren | — | 3,5 ms |

Bit-identitet: 39 af 39 kørsler gav byte-identisk `StageOutput` og samme udbrudsdom før og efter.
Sporets frames følger motorens grænser: Giro dell'Irpinia etape 1 (175 km, kuperet) har 16
gemte segmenter, 20 grænser i motoren og dermed 21 frames i sporet (med startframen).

## Bevis (regel 43)

- Motor: prøve, der kører de frosne etaper med og uden, og kræver byte-identisk output.
  De frosne fixtures (`fixtures.test.ts`, deepEqual mod `expected.json`) består uændret.
- Database: PGlite med den rigtige migration (to gange, idempotent), raceRunners persist-sti
  med kontakten tændt og slukket, genkørsel af samme etape (delete-then-insert), og sporet
  læst tilbage og udfoldet.

## Udrulning

Merge med kontakten slukket. Migrationen applies efter merge (#2642). Kontakten tændes først,
når trackeren (trin 2) skal have data; fra da gemmes spor for nye etaper. Gamle etaper får
intet spor (motoren kan genafspille dem via #1857, men det er et separat valg).

## Skridt 2: finere finale (ikke bygget, kræver ejerens ja)

Ejeren 20/12: "Ja det skal vi på sigt have lavet. Step by step skal vi den vej." Skridt 1 (denne PR)
gemmer det, motoren ved i dag, uden at røre et resultat. Skridt 2 giver motoren mere at vide i
finalen. Det ændrer resultater og er derfor en motorændring bag en ny `rules_revision`, ikke en
del af sporet. Eget issue med "Refs #8737".

**Hvad der skal til**
1. Rute-adapteren deler de sidste ca. 10 km i kortere motorsegmenter (fx 1 km, de sidste 2 km i
   500 m). I dag er sidste segment median 9,9 km, og halvdelen af etaperne har kun én grænse i
   de sidste 10 km.
2. Hver ny grænse er en ny chance for split, angreb og indhentning i `runSegmentLoop`. Det flytter
   tilfældighedens rækkefølge, så alle resultater for nye etaper ændrer sig, også hvor finalen
   ellers ville ende ens.
3. Kun bag en ny `rules_revision`. Gamle revisioner skal give bit-identisk output, så #1857-
   genafspilning og de frosne fixtures er urørte.
4. Sporet fra skridt 1 virker uændret og bliver automatisk finere (flere frames i finalen).

**Målinger før tænding (regel 36, samme korpus som baseline: 129 rigtige etaper, flere seeds)**
- **Resultatdrift:** vinder, top 10 og hul-fordeling før/efter pr. etapetype. Hvor mange vindere
  skifter, og er skiftet forklarligt (fx angreb, der nu kan lykkes)?
- **Køretid:** motorens median og p95 pr. etape (i dag median 26,5 ms). Flere segmenter betyder
  flere skridt; mål også hele finaliseringen.
- **Balance:** sejrsandele for sprintere, puncheurs, klatrere og rullere på flad, kuperet og
  bjergterræn, plus udbrudssejre. Ingen rytter- eller terræntype må flytte sig uden en
  begrundelse, ejeren har set.
- **Sporets størrelse:** frames pr. etape og KB pr. sæson efter opdelingen.

**Port:** design og målinger vises ejeren som tal og billeder (før/efter). Tænding af den nye
revision kræver ejerens ja. Opus-dom før merge (regel 46e).
