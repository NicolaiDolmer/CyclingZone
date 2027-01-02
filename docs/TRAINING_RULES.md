# Træningens regler - SSOT

## Sæsonskiftet ændrer aldrig på løbets træning (#9935, ejer 26/12/2026)

- Løbets træning afregnes efter etapen alle dage, også på sæsonens sidste dato.
- Resten af dagens træning kører ved Træn nu, ellers kl. 24. Trænes den efter skiftet, regnes den fra den nulstillede form og følger med ind i den nye sæson (ejer 18/12, fastholdt 26/12).
- Rækkefølgen følger uret: en rytter uden hold på træningstidspunktet trænes ikke. En fri rytter, der hentes senere samme dag, trænes stadig.
- Alle divisioner har de samme fem løbsdage på en dato, også en division der åbner sent på sæsonen og kun har løb på den sidste dato.

## Sidste dato før sæsonafslutning (#6898, ejer-go 19/10/2026)

Før `POST /admin/seasons/:id/end` claimer eller skriver sæsonafslutningen, kræver
`assessFinalTrainingDateSettlement` dokumenteret afregning af sæsonens sidste
planlagte løbsdato: seneste `race_stage_schedule.scheduled_at`, scoped gennem
`races.season_id`, konverteret til kalenderdato i Europe/Copenhagen.
`seasons.end_date` bruges ikke: feltet kan være null for aktiv S4 og skrives ved
sæsonskiftet. Manglende/ugyldig kalender, læsefejl eller en slutdato i fremtiden
blokerer med en konkret årsag; der gættes aldrig ud fra dagens dato eller end_date.
Alle registrerede hold skal være `complete` eller `needs_reconciliation`; sidstnævnte
er den eksisterende terminaltilstand med manuel afstemning, ikke en genafregning (undtagen automatisk heling af en forklaret karantæne, se "Sen afregning og automatisk heling").
`pending`, `partial`, ukendte tilstande og læsefejl stopper afslutningen.

Et tomt registreringsopslag er aldrig tilstrækkeligt bevis. Holdpopulationen følger
`isTrainingDateTeam` og sweepens ikke-pensionerede ryttere oprettet/anskaffet før
datoens slut. Hold med ryttere kræver en registrering, også hvis ingen hold endnu er
registreret. Registreret arbejde kontrolleres altid, også efter parkering eller tab
af ryttere. Divisionløse hold (med `training_calendar_tick_ai_only` on kun AI-hold) bruger den eksisterende kalenderdagssti: en færdig
`training_day_runs`-rapport på hold/dato med `game_day IS NULL` er deres kvittering;
en pending/loading/writing-reservation er ikke nok. Den kvittering erstatter aldrig
registreringen for et hold med division. Sæson 0 er fortsat undtaget.

Samme gate håndhæves i `transitionToNextSeason` før første write når kildesæsonen
er `active`, også for force og direkte scriptkald. Referenceuret er transitionens
normaliserede `transitionAt` (Date eller ISO-streng), uden et ekstra opslag af
maskinuret eller et separat `deps.now`-ur. Et udeladt transitionAt fastlægges af
den eksisterende standard én gang ved funktionskaldet. Dry-run er fortsat læsende;
genoptagelse fra en allerede completed sæson genmåler ikke den ændrede population.
Force-auditten (`MANUAL_OVERRIDE`) skrives først via kernens `beforeTransitionWrites`
efter samme settlement-tjek er passeret, før transitionens øvrige writes. En forventet
settlement-afvisning (`training_settlement_blocked`) returnerer HTTP 400 med vagtens
fejltekst og skriver hverken force-audit eller fejlaudit. Der foretages ikke et ekstra
route-tjek, som kunne passere før auditten og afvise ved kernens gentagne læsning.
Audit-skrivningsfejl stopper stadig transitionen før dens øvrige writes.
Gaten er read-only, kan ikke force-omgås og afregner aldrig historisk træning efter
et skifte. Admin får dato, hold og årsag før første irreversible handling. Den ændrer
ikke kl. 20-reglen eller udbyttet ved manuel træning. Faste tests bruger
25/10/2026 kl. 20 Copenhagen (19:00Z); databaseopslag er lokale syntetiske fixtures.

### Skiftet er afkoblet fra aftenkørslen (#6924, ejer-beslutning B 20/10)

Aftenkørslen (`loadTrainingDateIndex`) afregner også sidste træningsdato i den senest
afsluttede sæson (`status = completed`), som en almindelig dato og ikke som historisk
review. Vinduet er fra datoens kl. 20 til og med dagen efter; derefter gælder den
gamle regel (uafregnet arbejde går til `historical_season_requires_review`). Datoen er
den samme som gatens (`loadFinalTrainingDate`). Præcis én afregning sikres af det
varige arbejde: `complete`/`needs_reconciliation` springes over, og kvitteringer er
pr. løbsdag.

Datoen planlægges først, når skiftet er gennemført: næste sæson er `active`, og ingen
motor-transition fra sæsonen står mellem sit start-anker og sin afslutning (audit-række
`season_transition` eller completed-anker i `admin_log`). Transitionen nulstiller form og
træthed undervejs, og arbejde registreret før det ville fryse en starttilstand fra før
nulstillingen. Sæsonafslutning alene (næste sæson endnu ikke aktiv) venter derfor på
skiftet. Arbejde på sæsonens sidste dato, der registreres efter datoens frist (næste dag
kl. 02), får intet starttilstands-snapshot og går til afstemning
(`roster_or_opening_evidence_unavailable`): transitionens nulstilling har allerede flyttet
rytterne. Sene registreringsveje med bevist starttilstand findes for brodatoer (#7282) og
almindelige datoer i den aktive sæson (#7832, se "Sent oprettede hold" nedenfor), ikke for
sæsonens sidste dato.

### Skifte før træningen med udskudte nulstillinger (#7470, ejer 27/11)

Ejer 27/11: "Træning skal være på samme tidspunkt som altid, der skal bare kunne laves et
sæsonskifte inden rytterne har trænet". Undtagelse fra reglen om, at registreret
pending/partial-arbejde på sidste dato blokerer sæsonafslutningen: står alle tre
sæsonstart-nulstillinger slukket (`season_fatigue_reset_enabled`, `season_injury_reset_mode`,
`season_form_reset_mode` = off eller mangler; `seasonStartResetsDeferred`), udskyder gaten
også registreret arbejde til aftenkørslen, for så rører skiftet ikke form, træthed eller
skader, og starttilstands-snapshottet er stadig gyldigt. En fejlet læsning holder gaten lukket.
Rækkefølgen er da: skifte (uden nulstillinger) → aftenkørslen kl. 20 afregner sidste dato på
den gamle sæsons tilstand → `backend/scripts/seasonStartResets7470.js` kører de tre
nulstillinger alene (kun på sidste dato, kun uden træningsarbejde i den nye sæson, kun når
datoen har 0 åbne registreringer) → kontakterne tændes igen. Kører skiftet stadig, når
aftenkørslen når datoen (næste sæson aktiv, intet afslutnings-anker), venter datoen på næste
kørsel i stedet for at gå til `historical_season_requires_review`. Driftsrækkefølgen står i
`docs/runbooks/2026-11-28-s5-s6-drejebog.md` §3.

Afregningen ser sæsonen, som den var ved skæringstidspunktet: det tidligste af
sæsonafslutningens claim (`season_end_claims.claimed_at`) og transitionens eget
tidspunkt (`meta.transition_at` på transitionens `admin_log`-rækker med
`meta.from_season_id`), ellers datoens slut. `seasons.end_date` kan ikke bruges: kolonnen
er en `DATE` og mister klokkeslættet.
Holdets løbsdage følger puljen i sæsonens `season_standings` (op/nedrykning skriver
`teams.league_division_id` om). Hold parkeret af sæsonafslutningen afregnes for datoen.
Ryttere oprettet efter skæringstidspunktet og hold startet eller vendt tilbage efter det
hører til den nye sæson. Ryttere, der forlader holdet ved skiftet (frigivet eller
pensioneret) før aftenkørslen, afregnes ikke på datoen.

Gaten er lempet tilsvarende: på selve sidste dato før kl. 20 blokerer hold uden
registreret arbejde (`missing_registration`) ikke længere. Resultatet er `deferred` med
dato og hold, og sæsonen kan afsluttes når som helst den dag. Registreret arbejde, der
ikke er afregnet (`pending`/`partial`, fx efter et tryk på Træn nu), blokerer fortsat:
det frøs rytternes starttilstand før sæsonstartens form- og træthedsnulstilling, og
`commit_training_date_tick` ville bagefter sætte dem i karantæne
(`unsafe_current_state`). Aftenkørslen registrerer de udskudte hold efter skiftet, så
deres starttilstand er den nulstillede, og datoens træning lægges oven på den. Fra kl. 20
og alle senere dage kræves bevis som før, fordi uafregnet arbejde så betyder en fejl i
kørslen. Læsefejl og manglende kalender fejler fortsat lukket.

## Sen afregning og automatisk heling (#6470, ejer-go 7/12/2026)

Hvorfor: en dato registreres med frosset udgangstilstand (`opening_conditions`). Blev den forrige dato afregnet senere end den næste dato blev registreret, var "nu" forskellig fra det frosne ved den næste afregning, og rytterne røg i karantæne (`unsafe_current_state`, Sentry CYCLINGZONE-A6), selv om ændringen kun var den forrige dags rigtige kvittering. Migration: `database/2026-12-08-6470-training-chain-rebaseline.sql`.

**Regel 1, re-baseline i samme transaktion** (`commit_training_date_tick`): når dato N afregner en rytter, får en senere dato i samme sæson hans nye `rider_condition` som udgangspunkt, kun når
- den senere datos frosne tilstand for ham er præcis N's frosne (fuld jsonb-lighed),
- han har ingen kvittering og ingen afregning på den senere dato og er ikke i karantæne dér,
- den senere dato står `pending`/`partial`.
Senere datorækker låses med `FOR UPDATE SKIP LOCKED`; en sprunget række dækkes af regel 2. Når kvitteringen har et `condition_before_date`-objekt, afviser commit den, hvis dets form, træthed eller skade ikke er datoens aktuelle udgangspunkt ("Training date opening changed; retry with the current opening"), så intet regnes fra en forældet tilstand.

**Regel 2, heling af forklaret karantæne** (`heal_explained_training_quarantine(p_since, p_now)`, kaldt af afregnings-sweepen (hvert 5. minut) før hver runde via `healExplainedTrainingQuarantine`): vindue 7 dage, højst én dato (ét hold) pr. kald, højst 20 kald pr. runde. En rytter heles kun når alle betingelser holder (`training_quarantine_heal_candidates`, genberegnet under låsene):
- alle hans karantæne-beviser på datoen er `unsafe_current_state` uden kvitteringer,
- hans seneste tidligere afregning i samme sæson er `complete`, dens udgangstilstand er præcis datoens frosne, og hans tilstand nu (form, træthed, skade) er præcis det, den afregning skrev,
- intet på datoen eller senere har brugt eller skadet ham (kvitteringer, afregninger, løbsstyrt), han er på et hold og ikke pensioneret, og intet andet hold har ham på datoen,
- han er ikke helet før på samme dato (én gang pr. rytter og dato, ingen løkke).
Helingen sætter udgangstilstanden til nu, ophæver karantænen, genberegner manglende bevis som `quarantine_training_date_riders` og status som `commit_training_date_tick`, lukker datoens uleverede alarm når intet mangler, og arkiverer beviset i `training_quarantine_heals` (intet slettes). Datoen står derefter `partial`, og den almindelige afregning træner rytterne.

`needs_reconciliation` forbliver terminal i alle andre tilfælde, også for en forklarlig karantæne ældre end 7 dage. Ikke dækket (bevidst): en sen afregning hen over et sæsonskifte giver karantæne som før.

## Kompensationsinfrastruktur #6061 (#6219, verificeret 6/10)

Ejeren har godkendt beregning af dokumenterede manglende slots med nuværende
planer, staff og motor. Dette er kompensation, ikke rekonstruktion af gamle
planer. Løbsresultater og oprindelige start-snapshots afgør løb/hvile, også når
belastningsregistrering mangler. Datoens frosne tilstand bruges hvis den findes,
ellers nuværende tilstand eller motorens normale førstegangstilstand.

Skriveforslaget kræver separat prod-go og præcis fil-hash. Det ændrer kun evner
og brøkfremgang; nyere condition/skader bevares. Kildeændringer og allerede
afregnede slots afviser kompensation. Træningen følger rytteren til hans
nuværende hold. En rytter uden hold kræver særskilt gennemgang. Manglende neutral
førstegangstilstand kan kun oprettes uden anvendt aktivitetshistorik; historiske
tilstandsafregninger og rapporter opfindes ikke. En separat kompensationskvittering
forhindrer både genanvendelse og efterfølgende normal træning af samme slot.
Ledgeren og triggeren ligger i `database/2026-10-05-6061-compensation-ledger.sql`;
den oprindelige slanke writer og kilde-hashes i `database/2026-10-05-6129-compensation-slim-source.sql`.
#8606 udvider kilden med de trænings- og udviklingsindstillinger, beregningen bruger, i `database/2026-11-26-8606-compensation-model-source-hashes.sql`.
De to første migrationer er registreret i prod (read-only 6/10). Det oprindelige forslag
er fjernet fra proposals, fordi dets writer er erstattet og ikke må genanvendes.
Infrastrukturen er live; en konkret kompensationskørsel kræver fortsat separat
ejer-go og præcis fil-hash. Dette er ikke en godkendelse af en ny datareparation.

## Parkerede hold træner ikke (#6536, 17/10)

- Et parkeret hold (`teams.parked_at` sat) er urørt: ingen træningstick, hverken på løbsdags-nøglen eller den gamle kalenderdags-nøgle. Arbejde der allerede var registreret for datoen før parkeringen, afregnes færdigt.
- Den gamle kalenderdags-nøgle (`game_day IS NULL`) gælder kun hold uden division, der ikke er parkeret: division-løse AI-hold og et nyt menneskehold oprettet uden division (fallback i `pickDivisionForNewTeam`).
- **Kontakten `training_calendar_tick_ai_only` (#6110, ejer 19/11: "hold uden division skal ikke træne")**, binær, seedet `off`. Slukket: som ovenfor. Tændt: kun AI-hold uden division får kalenderdags-tick'et (form, træthed, skade; ingen udvikling, D6); et menneskehold uden division træner ikke og får ingen kvittering. Sæsonslutningens kontrol (`assessFinalTrainingDateSettlement`) kræver da ingen kalenderdags-rapport fra et menneskehold uden division; registreret arbejde for datoen skal stadig være afregnet. Træn nu afviser allerede hold uden division (`409 no_race_day_today`).
- Én regel for begge writers: `isLegacyCalendarTickTeam` (`trainingDateClose.js`) og `isTrainingDateTeam` (`trainingDateReadiness.js`).
- Managerens egne tryk afviser også et parkeret hold med 409 `team_parked`: "Træn nu" (`runTrainNow`) og den gamle `POST /api/training/run-today`. `GET /api/training/me` viser gaten lukket for et parkeret hold (`enabled: false`, og `dayClose.reason: "team_parked"` når løbsdags-tick er on), så fladen ikke lover en knap, der afvises (#6811).
- **Varig parkeringsperiode (#6811):** et comeback (`returnParkedTeam`) sætter `teams.comeback_at`. En dato der sluttede før comebacket, regnes ikke med for holdet, samme regel som `created_at` for et nyt hold; comeback-dagen selv tæller. Reglen ligger i databasen, så den holder også efter en genstart, hvor sweepen gennemgår alle sæsonens datoer igen. Uden den fik et tilbagevendt hold alle de parkerede datoer på én gang. Comebacks fra før kolonnen fandtes, har `comeback_at` NULL og er ikke dækket.

## Sent oprettede hold mister aldrig datoen (#7832, ejer 7/11)

- Et hold må aldrig miste en træningsdato, heller ikke et helt nyt hold på sin første dag. "Start på næste dato" er afvist.
- **Samme proces finder holdet:** sweepens hukommelses-cache (`completedDates`) husker hvilke hold en dato så. Er datoen ikke slut, læser sweepen holdene én gang pr. kørsel og kører datoen igen, hvis der er kommet et nyt hold (`isTrainingDateTeam`). Holdet registreres så inden fristen og træner normalt. Når datoen er slut, og tjekket intet nyt har fundet, stopper tjekket for den dato. Før #7832 så sweepen først holdet efter en genstart.
- **Nås holdet først efter fristen** (fx efter en genstart), registrerer sweepen en almindelig dato via `register_late_training_date_work` (`database/2026-11-07-7832-late-team-training-date.sql`). Den gemmer starttilstanden, kun når registreringen sker efter fristen, rækken er ny og tom, holdet intet arbejde har på en senere dato, og ingen af rytterne har et tick eller en tilstands-afregning på en senere dato. Ellers er svaret som `register_training_date_work`: karantæne og alarm (alarmen dæmpes ikke). Samme princip som broen (#7282); sæsonens sidste dato er undtaget (se ovenfor).
- **Deploy-vinduet:** mangler funktionen, registreres den sene dato ikke. Holdet venter til næste kørsel, og senere datoer for holdet holdes tilbage i samme kørsel, så datoen aldrig fryses tom.

## Sent hentede ryttere mister aldrig datoen (#8606, 22/11)

- Samme princip for den enkelte rytter: en rytter, der kommer til holdet efter at datoen er registreret (nyt akademioptag, fri agent, køb fra et hold uden datoen), træner datoen. Før #8606 stod han i ingen frosset trup og mistede hele datoen; efter #7982 registreres datoen ved dagens første etape, så det ramte de fleste akademioptag om eftermiddagen.
- **Aftenkørslen tager ham ind:** for holdets nuværende ryttere uden for datoens trup kalder sweepen `admit_late_training_date_riders` (`database/2026-11-24-8606-late-rider-training-date.sql`). Den tilføjer kun en rytter, som ingen anden har på datoen: han står på holdet, er ikke pensioneret, kom før datoens slutning, står ikke i et andet holds trup (#6439 bestemmer dér), har ingen kvittering, Træn nu-lås eller etapebelastning på datoen, ingen kvittering eller tilstands-afregning senere og ingen uafsluttet tidligere dato. Hans starttilstand er hans tilstand nu. En `complete` dato bliver `partial`, og sweepen afregner ham i samme kørsel; de andres kvitteringer røres ikke. Ikke for sæsonens sidste dato, historiske sæsoner, bank-, frosne og testhold, eller efter fristen.
- **Samme proces finder ham:** cachen husker også hver rytter og hans hold fra kørslen (`riderTeams`). Mens datoen er åben, læser sweepen de ryttere, der kom til et hold på datoen, og kører datoen igen ved en ny.
- **Træn nu udvider ikke truppen** (uændret): trykker manageren før kl. 20, trænes den nye rytter af aftenkørslen.
- **Deploy-vinduet:** mangler funktionen, tages ingen ind (præcis som før), og der prøves igen næste kørsel.

### Kompensation for de tabte datoer (#8606, ejer 24/11; #8910)

- **Hvad:** de sene ryttere, der mistede en hel dato i vinduet før aftenkørslen tog dem ind (20/11-23/11), kompenseres gennem #6061-vejen (se "Kompensationsinfrastruktur #6061" ovenfor). Datoen køres ikke igen; den manglende træning beregnes og skrives som kompensation.
- **Kilden er en eksplicit rytter-dato-liste**, ikke karantæne-rækker: én række pr. rytter og dato med rytter, holdet på datoen, sæson, dato og datoens fem løbsdage. Listen laves read-only af `LATE_RIDER_LIST_SQL` i `backend/scripts/dev/8606LateRiderCompensation.mjs` og holdes privat (`balance-internals/`), aldrig i repoet.
- **Motorens egen model pr. dato:** beregningen bruger samme udviklingsmodel, som motoren brugte på datoen: max ét point pr. evne pr. dato, XP fra startdatoen (før den: dagens model), kurve B inklusive overgangen og udbetalingen af gemt fremgang på den første XP-dato. Gemt fremgang udbetales aldrig to gange.
- **Træningen følger rytteren (ejer 24/11):** en solgt rytter kompenseres på sit **nuværende** hold, og samme regel gælder for alle hold. Det gælder kun arbejde fra en rytter-dato-liste (`follows_rider`). En karantæne-række beholder den gamle regel: har rytteren skiftet hold, blokeres han (`ownership_changed`). En frigivet rytter har intet hold, der kan krediteres, og vises som blokeret.
- **Listens betingelser (SQL):** kun den aktive sæson og lukkede datoer i vinduet (før i dag); kun menneskehold (ikke AI-, bank-, frosne eller testhold); rytteren kom til holdet på datoen og stod ikke i datoens trup; han er ikke pensioneret, har evner, har ingen trænings- eller kompensationskvittering på datoens løbsdage, står ikke i et andet holds trup samme dato og er ikke skadet nu.
- **Listen valideres før noget læses:** gyldige id'er og dato, fem forskellige løbsdage, en rytter højst én gang pr. dato, ét sæt løbsdage pr. hold og dato, og ingen dato efter den lukkede grænse (`--through`).
- **Inventaret afviser hele datoen** i stedet for at fylde den op: en kvittering på datoen (træning eller kompensation) giver `receipt_on_date`, en plads i datoens trup giver `in_date_roster`, intet nuværende hold eller pensioneret giver `current_ownership_unavailable`. En gentagen kørsel, efter kvitteringerne findes, finder derfor intet nyt.
- **Beregningen blokerer:** et nuværende hold, motoren ikke udvikler (`team_without_development`), en manglende udviklingsmodel, en løbsdag (kræver etapens rolle), en skade nu (kræver gennemgang) og et resultat, der ville sænke en synlig evne.
- **Kilde-hashen binder også udviklingsmodellen (#8910):** de 26 tabeller i `training_compensation_6061_source_hashes` dækker hver `app_config`-nøgle og hver `private_config`-nøgle, tabel og kolonne, som `loadDevelopmentModel` læser. `backend/scripts/dev/compensation6061Migration.test.mjs` låser det nøgle for nøgle mod den nyeste migration; en ny indstilling i modellen uden hash gør testen rød. Udviklingsscore B og catch-up via løb henter deres params fra miljøet, som ingen database-hash kan binde: er en af dem aktiv, stopper kompensationen i stedet for at regne en payload.
- **Skrivning:** dry-run'et skriver intet og har ingen apply-flag. `apply6061Compensation.mjs` skriver payloaden efter separat ejer-go på dens præcise sha256. Skriveren genberegner kilde-hashes og sammenligner rytterens nuværende evner under lås; én kompensationskvittering pr. rytter og løbsdag gør skrivningen idempotent. Tal pr. hold vises kun anonymt (Hold A, B, ...).

## Et pas, der stod "ukendt" pga. et aflyst løb, gives tilbage (#6490/#9205, ejer-valg A 5/12)

- **Hvorfor:** 4/12 havde fem junior-løb intet felt. Løbene startede aldrig, fristen skrev løbsdag 27 som `unknown_pending` for 100 juniorer og lukkede datoen som `needs_reconciliation`. Efter #9205 er et løb uden felt aflyst (`races.cancelled_at`), og træningen venter ikke længere på det. Ejer 5/12: "Ja, giv det tilbage".
- **Hvad:** kun det ukendte slot genafregnes som et almindeligt frit træningspas. Datoens fire rigtige pas røres ikke, men de indgår i beregningen (datoens point-regel og XP-bjælke), præcis som motoren regner et pas midt på en dato. Passet regnes fra datoens starttilstand. Form, træthed og skader røres aldrig (som #5912/#6061): datoens tilstand er afregnet og har siden båret senere datoer og løb.
- **Beregningen er #6061/#8606-vejen** (nuværende planer, nuværende motor, kilde-hashes før og efter læsningen). `backend/scripts/dev/resettle6490CancelledRaceSlot.mjs` giver den kun et smallere input: det ukendte tick tages ud af kvitteringerne, datoens rigtige starttilstand bruges, og en udtagelse til et aflyst løb binder ikke slottet. Et levende løb på slottet gør det bundet, og så afviser scriptet.
- **Kun når beviset holder:** hvert manglende bevis på rytterens afregning skal pege på et løb, der er aflyst, aldrig startede (`stages_completed = 0`) og intet resultat har, og slottet skal være rytterens `unknown_pending`-tick på holdet. Alt andet bliver stående til manuel afstemning.
- **Skrivning:** `apply_training_resettlement_6490` (`database/2026-12-05-6490-resettle-cancelled-race-slot.sql`, kun service_role) skriver alt eller intet: evnerne (med vagten "uændret siden dry-run"), én kvittering pr. rytter og løbsdag i `training_compensation_receipts` med det oprindelige bevis, en markør `resettle_6490` på tick-rapporten (den oprindelige rapport bevares), afregningen til `complete` og holdets dato genberegnet som i `commit_training_date_tick`. Samme fil igen er en no-op. `applyResettlement6490.mjs` kalder den kun med `--apply --owner-go=6490-production` på payloadens præcise sha256.
- **Rækkefølge (regel 38, ejer ser live):** #9205 merget og løbene aflyst → backup (`--print-backup-sql`) → dry-run med tal → ejeren ser tallene live og giver go til netop det skridt → apply → verifikation (0 `needs_reconciliation` på datoen, kvitteringer = rytter-løbsdage).
- **Drift (Opus-dommer 5/12):** kør apply, når ingen træning kører (ikke under nattens kørsel eller en "træn nu"), for motorens commit skriver absolutte evner uden optimistisk vagt og kan overskrive gevinsten. Tjek `rider_derived_abilities` mod patchen lige efter apply og igen efter næste tick. Spejlede kopier (`training_day_runs.report`, alarm-outboxen, historik-snapshots og tickets `intensity`) opdateres ikke: gevinsten står i `report.resettle_6490.gains`. En afregning med bevis på en løbsdag uden for planen afvises (intet halvt krediteret).
- **Historik fra tidligere sæsoner (rettet i samme PR):** #6061-beregningen læste rytterens løbsbelastninger fra alle sæsoner, men løbene kun fra den beregnede sæson, så en rytter med sidste sæsons løb stoppede hele beregningen ("Canonical load/schedule mismatch"). En belastning fra en anden sæson kan aldrig fylde et slot her og er nu ikke bevis. Et misforhold i den beregnede sæson stopper stadig.

## Forbigående DB-fejl i facilitets- og træneropslaget (#6596, 17/10)

- **Forbigående fejl** (HTTP 0/502/503/504/520-524, netværksfejl, statement-timeout): træningsmotoren afregner IKKE holdet uden facilitets- og trænerbonus. Tick'et kaster, intet skrives, og holdet tages ved næste sweep. Kun motoren beder om dette (`loadTrainingStaffContext(..., { retryOnTransient: true })`).
- **Vedvarende fejl** (fx manglende rettighed, skema-drift): neutral kontekst og Sentry, så én permanent fejl ikke stopper al træning.
- **Andre læsere** (akademi-visningen, dev-scripts) får altid neutral kontekst; en kort gateway-fejl vælter ikke siden.
- **Reservationen** på den gamle kalenderdags-sti slettes efter en fejl og prøves op til 3 gange; lykkes det ikke, meldes det i Sentry (`step: reservation_cleanup`).
- **Selvrettende reservation (#6759):** reservationen bærer et stadie. `loading` (kun læsning, intet skrevet) ældre end én sweep-cyklus (5 min, cron-kadencen) er ledig: næste kørsel sletter den betinget og afregner holdet én gang. En frisk `loading` giver en retryable fejl, så sweepen prøver igen i stedet for at kalde dagen færdig. `writing` (writes i gang) og afregnede rækker frigives aldrig.
- **Managerens tryk på en holdt reservation (#6798, #6827, begge stier):** rammer `POST /api/training/run-today` en reservation som en sweep eller et andet tryk holder lige nu, svarer routen `409 { error: "training_in_progress" }` uden Sentry, og frontenden genindlæser som ved `already_trained_today`. På den gamle kalenderdags-sti er det en frisk `loading`-reservation. På løbsdags-stien er det en frisk `pending`-række (yngre end samme tærskel, dvs. phase 1 eller phase 2 i gang) eller en række der blev frigivet mellem INSERT og opslaget. Routen stopper da og kører ingen senere løbsdage. En afregnet løbsdag giver stadig `already_trained_today`, og en forældet `pending`-række (fx efter et nedbrud i phase 2) tæller som kørt som før: en blokeret løbsdag, aldrig en ledig. Sweeps beholder den retryable fejl. `trainingDayCloseTrigger` tæller en forældet `loading` som ikke kørt.

## Datoens rytterkvittering (#5915, ejer-valg A 30/9)

Rapporten samler gemte kørsler pr. dato og sæson, derefter pr. rytter. Én
løbsdags aktivitet tælles én gang, og de oprindelige aktiviteter kan foldes ud
under rytteren. Hele gevinstpoint summeres; brøkfremgang vises kun med dokumenteret
start- og slutfremdrift. Tilstanden kommer fra datoens afsluttende afregning,
aldrig fra summen af flere normaliserede tilstandsændringer.
Gemte fremdriftsmaps er sparsomme: en manglende evnenøgle betyder nul, som i
motoren. Et helt manglende snapshot eller en ugyldig eksplicit værdi er ukendt.
Det gælder både foreløbige og afregnede kvitteringer (#6971).

Alle forventede slots skal have kompatibel datokadence, før kvitteringen er
afregnet. Manglende slots er afventende; karantæne, modstridende dubletter og
blandet kadence kræver efterkontrol. Disse tilstande må ikke blive til målte
nul-gevinster, sæsontal eller en historie om en færdig træningsdag.
Ældre rapporter uden afregningsbevis beskrives som registrerede aktiviteter.
Sæsoner på samme dato holdes adskilt; sæsontotaler filtreres før sammenlægning.

Scorevisningen er godkendt til build af ejeren 30/9: oversigten viser seneste
dokumenterede træningspasscore på kvitteringens dato, og detaljerne viser hvert
pas' kvalitet fra `rider_training_scores`. Opslaget matcher dato, sæson og løbsdag;
rapportens ældre gevinst-score bruges aldrig som kvalitet. Løb, hvile, skade og
uklare kvitteringer får ikke et opdigtet tal. Score uden for læsevinduet vises
som ukendt. Visningen følger fortsat `training_score_visible` og ejerskabsfilteret.
Legacy-kvitteringer uden sæson og løbsdag kan kun få en score, hvis datoen
har præcis én matchende score uden løbsdags-id; tvetydige match er ukendte.
Farver genbruger rytterprofilens `ConditionChips`-regler for form og træthed
på hvert før-/eftertal. Dokumenteret positiv udvikling bruger den eksisterende
gevinstfarve fra `AbilityReceiptRow`. Score forbliver neutral som på de øvrige
scoreflader; ukendte værdier får ingen statusfarve (ejer-retning 30/9).
API'ets additive `trainingScore[rider_id].sessions` bevarer de indlæste slots;
den eksisterende syv-punkts sparkline og dens beregning ændres ikke.

Læsningen er en projektion af eksisterende rapporter. Den ændrer ikke motorens
regler eller historiske spillerdata. Nye rapporter gemmer også slut-fremdrift og
datoens forventede løbsdage som visningsbevis. Ejerens beta-release-go 30/9
brugte `training_daily_receipt` til at vælge mellem gammel og ny rapport.
`training_score_visible` ændres ikke.
Efter #6030 (1/10) er den gamle frontendvisning fjernet. `dailyReceiptEnabled`
bevares som API-metadata, men må ikke skifte datatypen tilbage til rå ticks,
heller ikke ved `false`, manglende felt eller fejlet flagopslag (#6314).
De nuværende frontend-hooks leverer altid dagsprojektionen; rå historik findes
kun i de eksplicitte `rawRuns`/`rawSeasonRuns`-felter. Efter en manuel kørsel
beholdes seneste gyldige kvittering indtil GET-refresh er færdig.
GET `/api/training/me` leverer altid `todayRuns` som array og `todayRun` som
første række eller `null`. Hver rå række har `game_days`: den dokumenterede
løbsdag som ét element, eller `[]` når den ikke kendes. Forventede slots
kopieres aldrig ind som registrerede aktiviteter; manglende rapportbevis
bevares som manglende. Dagsprojektionen samler stadig datoens faktiske ticks
i `trainingDailyReceipt.ts`. Ingen træningsskrivning eller flag ændres.

## Dato-loftets log og afstemning for 4.–5. december 2026 (#9240, #9231)

Et registreret spring over en løbsdag uden etape logges som info for seniorpuljer.
Databasen gemmer én logregistrering pr. dansk dato og sæt af spring, også på tværs
af genstart. En etapedag, der falder uden for datoens spænd, stopper afregningen
for datoen og rapporteres til Sentry med samme drossling som Træn nu.

Kun aktive managerhold, der var berettigede på datoen, tæller i efterkontrollen
af S6 den 4/12 og 5/12. Uafklarede afregninger på de to datoer er udelukket fra
den automatiske heling. `backend/scripts/dev/repairTrainingDates9231.mjs` bruger
#6490's beregning og writer til dokumenterede, aflyste løb. Uafklarede rækker med
andet eller manglende bevis forbliver til afstemning.

Kør dry-run for én dato ad gangen fra `backend/` med `--tick-date=YYYY-MM-DD
--as-of=<ISO-tidspunkt>`. Dirigenten viser optælling, blokerede årsager og
planens præcise SHA-256 til ejeren. Efter ejerens ordrette "kør" tages backup
med værktøjets `--print-backup-sql` og derefter apply med `--apply --owner-go=kør
--plan=<payload> --approved-hash=<SHA-256>`, mens afregningen står stille. En
ændret kilde kræver en ny dry-run. Verificér bagefter hver dato for alle
berettigede hold og deres ryttere med `--tick-date=YYYY-MM-DD --verify`.
Kontrollen omfatter manglende holdregistreringer og ryttere uden fem kvitteringer.

## Aflyste løb er aldrig træningsbevis ([#9205](https://github.com/NicolaiDolmer/CyclingZone/issues/9205) / [#6490](https://github.com/NicolaiDolmer/CyclingZone/issues/6490), ejer 5/12)

- Et aflyst løb (`races.cancelled_at` sat, se RACE_ENGINE_RULES "Et løb uden felt ved første start aflyses varigt") blev aldrig afholdt. Ingen af dets etaper er en aktivitet på datoen.
- **Readiness** (`resolveTrainingDateReadiness`) springer alle etaper i et aflyst løb over. Ingen rytter venter på bevis fra dem, og en udtaget rytter træner som normalt på datoen.
- **Dagslukningen** (`trainingDayCloseTrigger`) regner et aflyst løbs etaper for lukkede, selv om `stages_completed` står på 0. Den venter ikke til `MAX_WAIT_HOUR` med alarm.
- **"Træn nu"-frosne slots** (`training_frozen_slot_state`, [#9231](https://github.com/NicolaiDolmer/CyclingZone/issues/9231) / Sentry CYCLINGZONE-A8) springer også et aflyst løbs slots over. Et slot, der blev frosset før aflysningen, får derfor ikke `commit_training_date_tick` til at vente på løbsbevis, der aldrig kommer. Migration `2026-12-07-9231-frozen-slot-skip-cancelled.sql`.
- Før migrationen (kolonnen `cancelled_at` mangler) læses løbene uden kolonnen som før, med en advarsel i loggen.

## Startlisten ejer datoen atomisk ([#9231](https://github.com/NicolaiDolmer/CyclingZone/issues/9231) fund 3, dirigent 6/12, A+)

Autofyld og datoens afregning deler låsen `training-condition:<rytter>:<dato>` (den, `commit_training_date_tick` tager pr. rytter). To triggere i `database/2026-12-06-9231-start-list-owns-date.sql`:

- **Startlisten** (`race_entries`, indsæt eller flyt til et andet løb):
  - Hurtig sti uden lås: løbet er startet, afsluttet eller aflyst, eller ingen etape ligger på en dato til og med i dag (København).
  - Ellers try-lås pr. etapedato i datoorden; `writeRaceEntriesWithSource` skriver rækkerne i rytterorden, så rækkefølgen er (rytter, dato). Det, der udelukker deadlock, er try-låsen: indsætningen venter aldrig på noget, afregningen holder. Er datoen under afregning, svarer triggeren `selection_save_busy`; `writeRaceEntriesWithSource` prøver igen op til 3 gange, og derefter får spilleren 503 (prøv igen).
  - Løbsstarten og generatoren (`dropRejectedRiders`) tager en afvist rytter ud og skriver resten, så én rytter aldrig vælter hele batchen. Spillerens egne gem får afvisningen som 409.
  - Race Hubs udfyld og "Auto-udtag" erstatter holdets startliste for et løb i én transaktion (`replace_team_race_entries`, samme holdlås som `replace_race_selection`). En afvisning ruller hele erstatningen tilbage, så spilleren aldrig mister sin tidligere startliste. Indtil migrationen er kørt, bruges den gamle slet-og-indsæt.
  - Under låsen afvises rytteren med `selection_rider_date_settled` (409, samme tekst som manuel udtagelse), hvis han har en færdig afregning på en etapedato, eller hvis løbets slot (dato og løbsdag) allerede har en kvittering, der ikke er `race` eller `unknown_pending`. `needs_reconciliation` er åben: ledgeren tager stadig imod belastningen.
- **Kvitteringen** (`training_rider_ticks`): en kvittering, der ikke er `race` eller `unknown_pending`, afvises, hvis rytteren har en gyldig startliste-række på slottets løb, og etapen ikke er simuleret. Tick'et fejler, og næste forsøg læser startlisten igen: før fristen venter rytteren, ved fristen står slottet som ukendt.
  - Reglen er en streng delmængde af `resolveTrainingDateReadiness`: kun rækker med en rytter, der findes, ikke er pensioneret og tilhører rækkens hold, på et ikke-aflyst løb i samme sæson. Alt, readiness lader træne, træner stadig, så triggeren kan ikke stoppe et holds afregning ved en fejl.

## Et løb køres aldrig efter dets afregnede dato ([#9231](https://github.com/NicolaiDolmer/CyclingZone/issues/9231), ejer 6/12)

En rytter med en færdig afregning på en dato kan ikke længere få en løbsbelastning bogført på den dato. Motoren tager ham derfor ud af etape 1, holder et etapeløb, hvis en senere etape ville ramme en afregnet dato, og aflyser et løb, hvis felt tømmes af den grund (`missed_date`). Inden for 15 minutter før afregningsfristen (02:00 dansk tid dagen efter) behandles datoen som lukket. Reglerne for motoren står i [RACE_ENGINE_RULES.md](RACE_ENGINE_RULES.md).

## Holdt etapeløb: alarm og ejer-godkendt frigivelse ([#9248](https://github.com/NicolaiDolmer/CyclingZone/issues/9248), ejer 6/12)

En senere etape, der når sin datos afregningsfrist eller har en startende med færdig afregning, holdes (`condition_recovery_hold`, `stage_date_settled`). Intet køres automatisk efter datoen. Halv-afslutnings-vagten melder holdet i ops-kanalen (pinger ejeren). Claude frigiver løbet med `backend/scripts/releaseSettledDateHold.mjs` (dry-run først, `--apply` kun efter ejerens "kør"). Motoren kører den frigivne etape én gang, kun hvis ingen startende har en færdig afregning, og alle er afregnet som `needs_reconciliation`; ellers holdes løbet igen. En startende med færdig afregning blokerer frigivelsen (åbent ejer-valg). Fremgangsmåde: `backend/scripts/recoverRecordedRaceLoads.md`.

## Én løbsdag, én brug, i rækkefølge ([#9248](https://github.com/NicolaiDolmer/CyclingZone/issues/9248), ejer 8/12; bag slukket kontakt)

Kontakt: `training_race_slot_guard_9248` (`"on"` tænder, alt andet er slukket). Migration: `database/2026-12-17-9248-race-slot-guard.sql`. Regler i koden: `backend/lib/trainingRaceSlot9248.ts`.

- En udtaget rytter er kun bundet på den løbsdag, hans etape ligger på. Én etape på datoen giver fire træningsfelter, to etaper giver tre. En dato uden etape er ren træning. Et aflyst løb binder aldrig.
- **Databasen** afviser et træningspas på en løbsdag, hvor rytteren har en uafviklet etape, er gemt som startende eller har en løbsbelastning (`training_race_slot_reserved`), og en udtagelse, en flyttet etape eller en start på en løbsdag, hvor han har trænet (`selection_rider_date_settled`). Begge veje tager samme try-lås pr. rytter, sæson og løbsdag; ingen venter (`selection_save_busy` = prøv igen). Udgået, uden for etapens gemte startfelt og skadet hvile binder ikke. #9231's værn pr. dato gælder uændret ved siden af.
- **Rækkefølgen:** Træn nu tager kun felterne før rytterens næste uafviklede etape (slukket: alle frie felter, #7970). Felterne efter etapen tages om aftenen. Et felt mellem to etaper trænes lige før etape 2. Løbets session (#7982) skrives kun straks efter etapen, når datoens tidligere felter har en kvittering; ellers tager aftenkørslen hele datoen.
- **Stemplet bestemmer, ikke kontakten:** datoen får rækkefølgen ved åbning (`training_date_work.chronological_slots_9248`). Et skift midt på dagen gælder værnet straks, men rækkefølgen først fra næste dato, der åbnes.

**Før tænding (tjek, read-only).** En kvittering fra tiden med kontakten slukket kan ligge på samme løbsdag som en kommende etape (fx en flyttet etape), og så stopper værnet starten for hele feltet. Kør først, og ret hvert fund, før kontakten tændes (forventet: 0 rækker):

```sql
SELECT t.rider_id, t.season_id, t.game_day, s.race_id, s.stage_number
FROM training_rider_ticks t
JOIN race_entries e ON e.rider_id=t.rider_id
JOIN races r ON r.id=e.race_id AND r.season_id=t.season_id
JOIN race_stage_schedule s ON s.race_id=e.race_id AND s.game_day=t.game_day
WHERE public.is_training_slot_receipt_9248(t.report)
  AND public.race_slot_open_for_rider_9248(s.race_id, s.stage_number, t.rider_id);
```

**Drift.** Sluk: `UPDATE app_config SET value='"off"'::jsonb WHERE key='training_race_slot_guard_9248';`. Skal en åben dato også tilbage til den gamle rækkefølge: `UPDATE training_date_work SET chronological_slots_9248=false WHERE status IN ('pending','partial');`. Kun når intet Træn nu-tryk er midt i datoen (efter aftenkørslen eller før dagens første tryk); ellers læses de foreløbige felter efter den gamle regel indtil næste genoptagelse. Hele vejen tilbage: `database/rollback/9248-race-slot-guard.down.sql` (køres i hånden; flytter ingen kvitteringer). Afviser værnet en afregning om aftenen, er intet gemt, næste kørsel prøver igen, og fejlen når aftenkørslens Sentry-alarm. Bliver den ved: en etape er flyttet til en anden dato uden ny løbsdag; ret løbsdagen. Afviser værnet en start, har en startende trænet på løbsdagen; sluk kontakten og undersøg kvitteringen.

## Historisk delt løbsdag efter holdskifte (#5860, ejer-go 30/9)

Eksisterende resultater og immutable belastningssnapshots bevares ved den ejer-godkendte genopretning. Et ekstra bevis på samme rytter/sæson/løbsdag kan referere den oprindelige, tidligere afviklede aktivitet via `training_race_loads.duplicate_of_race_id/duplicate_of_stage_number`. Kun det oprindelige bidrag tæller i datoens tilstand; alle bevisrækker indgår i den atomiske afregningskvittering og forbruges samlet. Der opstår ét udviklingstick pr. rytter/løbsdag og én tilstandsafregning pr. dato. Normale nye belastninger er fortsat unikke på rytter/sæson/løbsdag.

`recover_transferred_race_loads` er service-only, sammenligner præcist snapshot og finaliseringsstatus, kræver eksisterende resultat og en tidligere, uafregnet aktivitet på samme slot og committer hele belastningsbatchen eller intet. Ukendte ekstra konflikter, ændret evidens eller allerede afregnet tilstand afviser genopretningen. Ingen resultater, programmer, evner, skader eller live-tilstand skrives af denne RPC. Fremtidige dobbeltstarter afvises før resultat/startsnapshot efter [RACE_ENGINE_RULES](RACE_ENGINE_RULES.md); aksen står i [CALENDAR_RULES §8](CALENDAR_RULES.md#8-rytterbinding-og-trupkrav). Den godkendte genopretning er gennemført 30/9 efter PR #5983. Resultatfingeraftrykket er bevaret; privat før-/efterbevis og rollback-note ligger i OneDrive-context.

## Rytter der har forladt holdet (#6504, 19/10)

En rytter i datoens frosne trup, som **nu** har `riders.team_id IS NULL` (frigivet,
pension, graduering), er ikke et afstemningsfund. Aftenafregningen
(`trainingDateClose.js`) sender ham til `depart_training_date_riders`
(`database/2026-10-19-6504-departed-training-riders.sql`), som tjekker `team_id`
server-side under datoens låse.

- Han lægges i `quarantined_rider_ids` som før. Dermed er datoens
  ejerskabs-semantik uændret: et andet hold kan registrere ham samme dato,
  og værnet for tidligere datoer springer ham over.
- Beviset (tidspunkt, `applied_receipt_days`, åbnings-tilstand) gemmes i
  `departure_evidence`, **ikke** i `quarantine_evidence`. Derfor indgår han
  ikke i `missing_evidence`, datoen kan ende `complete`, og der skrives ingen
  outbox-række (ingen Sentry, ingen Discord-ops).
- Kun almindelige hold i aktiv sæson. Bank-, frosne og testhold, historiske
  sæsoner og ryttere på et andet hold karantæneres uændret med alarm.
- Mangler funktionen i deploy-vinduet (PGRST202), departes ingen, og alle
  karantæneres som før #6504.
- En rytter frigivet mellem afregningens tjek og commit karantæneres stadig
  af commit-RPC'en (`unsafe_current_state`). Det er sjældent og ikke ændret.

## Førstegangsregistrering og driftalarmer (#5928, 29/9)

Når `training_condition_per_date` ejer træningen, springer den gamle kl. 22-sweep
over efter et strengt flagopslag. Et fejlet ejerskabsopslag må ikke genåbne den.
Datoens lukning er fortsat den fælles trænings- og restitutionsvej.

En ny registrering på selve den logiske dato materialiserer træningsmotorens
eksisterende neutrale standardtilstand for ejede, ikke-pensionerede ryttere uden
en tilstandsrække og uden tidligere gemte tilstandseffekter. Række og frossent
udgangspunkt oprettes i samme transaktion. Eksisterende tilstande, skader og
registreringer ændres aldrig af dette trin; historiske datoer og karantæner kræver
eksplicit efterregulering. Reglen omfatter alle trupper, som den fælles motor.

Forebyggelse #6061 (ejer-go 3/10): ved oprettelse af en ejet rytter eller et
reelt ejerskifte materialiseres den samme manglende førstegangstilstand i
oprettelses-/købstransaktionen, før første løbsbelastning kan blokere den.
Samme historikværn gælder; eksisterende tilstand/skade, tidligere aktiviteter
og frosne datoer ændres ikke. Funktionen er invoker og åbner ingen klientgrants.
Installation efterregulerer ingen eksisterende rytter. Tabte dage har separat
read-only recovery-manifest og kræver ejer-go til den konkrete skrivning.

Historikværnets rapportled (#6490, ejer-go 12/10): "har rytteren optrådt i en
træningsrapport" læses fra `rider_training_seen` (én række pr. rytter, btree),
ikke fra JSON-containment i `training_day_runs.report`. En trigger på rapport-
tabellen (INSERT og UPDATE af `report`) tilføjer nye ryttere, så både
dato-stien og den gamle `game_day IS NULL`-sti dækkes. Tabellen er insert-only
og glemmer ikke af sig selv: den der sletter rapporter (beta-reset, recovery-
rollback) kalder `rebuild_rider_training_seen()` bagefter. Semantikken i de tre
første-brugs-vagter er uændret. GIN-indekset på `report->'riders'` er fjernet
(ejer-go 15/10, migration `2026-10-15-6490-drop-training-report-riders-gin.sql`).
Ny kode må ikke bruge containment (`@>`) på `report->'riders'`: læs fra
`rider_training_seen`. Gendannelse: `database/manual/2026-10-15-6490-recreate-
training-report-riders-gin.sql`.

Ny rytters starttilstand (#8089, ejer 13/11): førstegangstilstanden er én fast
starttilstand, `NEW_RIDER_START_CONDITION` i `backend/lib/riderCondition.js`:
form som før og en fast lav træthed (ikke nul), så en ny rytter ikke taber form
de første dage på normal træning. Den er ens for køb fra puljen, fri agent og
akademi-optag, og fordi alle veje går gennem samme trigger, også for starttrupper
og nye AI-hold. De tre databasefunktioner (triggeren, datoens registrering og
kompensationen) og kodens reserver for en rytter uden tilstand bruger samme tal
(`database/2026-11-13-8089-ny-rytter-starttilstand.sql`). Ryttere, der allerede
har en tilstand, røres ikke; ingen bagudrettelse. Sæsonstartens træthed
(`SEASON_FATIGUE_RESET`) er en separat konstant.

Driftalarmen skelner via sit gemte bevis mellem utilgængelige ryttere/starttilstande
og manglende løbsaktivitet. Et begrænset udsnit serialiseres, så årsagen kan læses
i Sentry. Leveringens varige genforsøg består. Ingen balancerater ændres.

## Integritet i dagsaktiviteten (#5888, 29/9)

- Endagsløbets `gc`-resultat tæller som løbsaktivitet på den lagrede etapes løbsdag; etapeløbets samlede GC gør ikke. Reglen gælder senior, U23 og junior.
- En gemt udtagelse binder ikke træningen, når første etapes uforanderlige `race_simulation_runs.entrant_snapshot` beviser, at rytteren aldrig var i startfeltet. Rytteren følger sit program, med den eksisterende skadesregel. Selve udtagelsen ændres ikke.
- Manglende startfelt er ukendt og frigiver aldrig bindingen. Fejlede opslag og ugyldige snapshots stopper tick'et til genforsøg. Manglende resultater er ikke bevis for DNS: en legitim DNF må ikke blokere holdets øvrige ryttere. Proportionalt DNF-udbytte og frigivelse af senere løbsdage er et separat design, endnu ikke implementeret her.
- Med `training_condition_per_date` aktivt ejer datoens aftenafregning restitutionen. Løbsmotorens tidligere ekstra restitution for huller mellem `game_day` må hverken forudberegnes eller skrives oveni. DNS-frigivelse kobles til samme flag, så den ikke leveres med den gamle hurtige tilstandskadence. Frie slots på en etapedato følger programmet, og siden #9204 (ejer 5/12) gør en hel bundet dato uden etape det også. Flag off bevarer den gamle restitution og DNS-binding: uden dato-bogen kender motoren kun "kørte" fra `race_results`, så et bundet felt uden resultat er hvile dér (Opus-dommer 5/12; en rytter, der udgår uden skade, har ingen resultatrække). Prognoserne følger prod-stien.
- Rettelsen ændrer ingen balancerater eller formmodel. Målingernes begrænsninger står i [integritetsauditten](audits/2026-09-29-training-day-integrity.md).

## Tilstand én gang pr. dato (#5928, ejer-valg A 29/9)

Forudsætning: `training_tick_per_race_day` skal være aktivt for motoren, før `training_condition_per_date` må være aktivt. Inkonsistente flag og fejlede flagopslag afvises før skrivning i træning, løbsbelastning og cutover. Løbsdagsaksen er nulbaseret; datoen kommer fra kalenderen, aldrig fra en udledning af løbsdagsnummeret.

`training_condition_per_date` er bygget med standard `off`; ingen aktivering er godkendt. Ejerens efterfølgende build-go 29/9 normaliserer den SAMLEDE løbs- og træningsbelastning: hver etape optager ét af datoens fem slots. Evner udvikles fortsat på hver løbsdag, træningen afregner: højst 5 pr. kalenderdato (dato-loftet, §13.3b; i S6 135 af kalenderens 140 løbsdage, ejer-godkendt design A 30/11). Datoens fem trin bruger samme gemte udgangspunkt for udviklingens form-/træthedsfaktor. Kun sidste trin afregner tilstanden, efter de fire tidligere rapporter er færdige: gennemsnittet af eksisterende belastninger, én restitution, én formændring og ét datoseedet skadesrul baseret på datoens starttilstand. Løb skriver under flaget kun idempotente belastningsrækker i `training_race_loads`, med eksisterende profil og indsats. Eksisterende restitutionskonstanter følger fortsat `race_day_engine_enabled`; skadens løbsdagsvarighed består. Ny formsemantik er ikke en del af rettelsen.

**#7801 (ejer 6/11, bag `fatigue_now_7801`, kun "on" tænder; kræver `condition_model_v2`; tændt 20/11 kl. 19.20):** træthedsgrænsen (auto-hvile/let/restitution) vurderes på trætheden lige nu før feltet, altså åbningen plus datoens kørte etaper på tidligere løbsdage, i stedet for datoens starttilstand. Skadesrullet sker stadig én gang ved afregningen, men risikoen regnes pr. felt på trætheden lige nu før feltet. Prognosen ("Træthed i aften") bruger samme tal (I5). Slukket = reglen ovenfor uændret, bevist mod en frossen digest fra merge-basen. Dagens træningspas tæller først med ved afregningen, både i fladernes tal og i motoren.

Flader og assistent under `fatigue_now_7801`: Træningssiden viser trætheden lige nu (åbningen plus datoens kørte etaper, hver med sin belastning og sin restitution). Kolonnen viser kun tallet nu, eller en streg hvis det ikke kan læses; der er ingen ekstra linje med et skøn ved næste starts tidspunkt (ejervalg D 17/11, #7801). Motoren regner uændret, og serveren sender stadig `fatigue_at_start`, men træningssiden viser det ikke (feltet bruges kun som tegn på, at kontakten er tændt). Assistentens udtagelse (Race Hubs Auto-udfyld og forhåndsvisning, løbsstart) regner trætheden fra starten af løbets første etape, aldrig efter uret på det tidspunkt, knappen trykkes: kun etaper på samme dato som den start, og kun løbsdage før den, tæller med, så udtagelsen er den samme, uanset hvornår den køres. Kan det levende tal ikke læses, viser fladerne (Træningssiden, Udtagelsen, løbets Hold-fane og rytterkortet) en streg i stedet for et tal, og træningssidens skadesrisiko udelades også; assistentens udtagelse og motoren bruger åbningen. Hjælp (`dailytraining.fatigueNow` og tvillingen `fatigueLimitNow` til `fatigueLimit`) følger kontakten og kæden til `condition_model_v2` via `GET /api/feature-flags`; slukket viser Hjælp den gamle tekst om datoens start.

**#5928 (ejer 15/10, kun `s5_profiles_v1`):** etapens belastning i datoens slot vokser med etapens plads i etapeløbet og med rytterens reelle arbejde (se [RACE_ENGINE_RULES](RACE_ENGINE_RULES.md)). Afregningen, restitutionen pr. dato og managerens valg af træning på GT-datoerne er uændrede; hård træning oven på en trættende GT koster som altid (træthed, form, skaderisiko over grænsen).

Evner, historik, score, rapport, belastningsforbrug og tilstandsændring committes atomisk af `commit_training_date_tick`. Dubletter gør intet; fejl ruller hele trinnet tilbage. En ændret belastningsliste kræver genforsøg; nye løbsbelastninger efter afregning afvises. Manglende tidligere trin, blandet gammel/ny kadence eller uafsluttet tidligere dato stopper til genforsøg/recovery. Den manuelle knap og aftenens sweep bruger samme motor. Rollout sker ved en ubrugt dato eller via ejer-godkendt atomisk cutover fra dokumenteret starttilstand og faktiske etapelaster; aldrig midt i træningens fem trin. Legacy-finalisering skal være stoppet og observeret afsluttet før cutover. Skader bevares. #5926 må ikke frigives alene. Acceptmålinger og fuld verifikation afventer hovedsessionen; den historiske median-gate er midlertidigt fraveget af ejeren, og enhedstest er ikke populationsbevis. Se [implementeringsplanen](superpowers/plans/2026-09-29-training-condition-date.md).


> **GDD-retning, ejer 10/9 (D-018):** videre design bygger på passende udfordring
> og aftagende læring ved nye erfaringer. Begge dagsaktiviteter udvikler rytteren;
> målrettet træning har præcision, passende løb giver fysisk stimulus og erfaring.
> Højere kategori er ikke automatisk bedre for enhver rytter. Den eksisterende
> enten/eller-model i §13 består. Erfaringstyper, aldersvirkning, konkrete
> udviklingsfordele og forholdet til §6's ældre løbsfordel skal afstemmes før build.
> [D-018](design/gdd/DECISIONS.md) vælger grundmodellen, ikke alle detaljer i
> [researchforslaget](design/gdd/TRAINING_RACE_DEVELOPMENT_RESEARCH.md).
> **D-019:** erfaringens udbytte går til relevante eksisterende evner. Reglen
> om historik kontra selvstændig præstationsbonus står i [PROGRESSION_RULES](PROGRESSION_RULES.md).
> **D-020:** fælles erfaringsområder, ikke bonus pr. nyt løbsnavn; se samme SSOT.
> **D-026:** Lederskab konkretiseres med mentorrollen/trupudvikling som hovedformål;
> **D-027:** mentale færdigheder og vaner er hovedområdet. Se
> [PROGRESSION_RULES](PROGRESSION_RULES.md); konkrete evner og effekt afklares videre.
> **D-028:** mentorindflydelsen er kun positiv; et dårligt match giver begrænset
> udbytte og mulighedsomkostning. Det er ikke en generel ekstra fysisk bonus.
> **D-029:** mentorparret er navngivet og valgt af manageren (højst to mentees pr.
> mentor); virkningen tikker pr. løbsdag ved siden af træningen, aldrig i stedet for.

> **Læs denne FØR enhver opgave der rører træning: det daglige tick, assistent-sweepen,
> dagstyper og sessioner, ugerytme, restitution, form, skader fra træning, træner- og
> facilitets-effekt, eller løbsdages forhold til træning.** Ejer-direktiv 25/8
> ([#4221](https://github.com/NicolaiDolmer/CyclingZone/issues/4221)) · områdedokument oprettet
> under ejer-direktivet om et SSOT-dokument pr. kernefunktion (frist 1/9).
>
> **Denne fil beskriver TRÆNINGSMASKINEN: hvornår den kører, hvad den læser, og hvad den
> skriver.** Den beskriver IKKE hvor højt en rytter kan komme, hvordan lofter dannes, hvad
> potentiale gør, eller hvordan rating beregnes. Alt det bor i
> [`PROGRESSION_RULES.md`](PROGRESSION_RULES.md), og de to filer må ikke duplikere hinanden.
> Grænsen er §2: træningen leverer en daglig delta pr. evne, progressionen bestemmer hvor
> stor den delta må være og hvor den stopper.
>
> **Præcise vægte, rater, multiplikatorer og tærskler står IKKE i denne fil** - samme regel
> som `PROGRESSION_RULES.md` (hard rule 17,
> [#3436](https://github.com/NicolaiDolmer/CyclingZone/issues/3436): repoet er offentligt
> læsbart). Hvor et tal hører til, står konstant-navnet og filen med linjenummer. Kadence,
> feature-flag-tilstande, datoer og målte prod-tal er derimod ikke balance-hemmeligheder og
> står ordret.
>
> Verificeret mod kode på `main` og mod prod **30/8 2026** (Europe/Copenhagen). To åbne PR'er
> rører området lige nu - se §9. **Ejerens retning for det næste (Discord 2/9) står i §12** og er
> hensigt, ikke bygget adfærd.

---

## Instant train-now PR 1 (#7737, owner build-go 9/11)

`training_train_now_instant` is seeded off. This PR adds database/engine support;
stage consumers, player screens and the separately controlled bonus remain later
PRs. Activation requires their completion and a separate owner decision. The
legacy path without an instant stamp is preserved by the frozen golden tests.

An eligible instant press stores `training_train_now_locks.instant_at` once per
rider/date. The durable stamp governs the rest of that date, including after
the switch is turned off; switching off cannot reinterpret work already started.
The press freezes date entry membership and remaining stage slots atomically before
planning work. That immutable rider/date snapshot survives retries and preserves
existing entries during bulk role replacements. New date bindings use the same
database serialization. A missing eligibility RPC stops the instant press before growth.
An OFF retry reuses an existing frozen snapshot only; it cannot create a new freeze
or add previously unfrozen riders to that press.
The common sweep and atomic commit retain reserved stage slots until the existing
entrant, result/load or deadline rules resolve them; a completed press can then close
its remaining slots. Migration publication is atomic across the dependent functions.
Stamped riders may fill their available race-day slots out of order. Their
provisional condition changes form/fatigue only and cannot clear injury state or
replace a final date settlement. The last missing receipt settles the condition
once from frozen opening factors and the race-load ledger. Other riders retain
the existing ordered receipt/settlement rules.

Each stamped rider's report includes the exact previously observed receipt-day
set. Under the existing transaction locks, `commit_training_date_tick` checks
that snapshot before any writes and rejects stale or missing evidence for retry
from current development. Duplicate current-slot retries remain no-ops. This
prevents two different slots from acknowledging absolute ability patches based
on the same earlier state. The existing RPC signatures and try-lock forwarding
are unchanged. Local native PG17 concurrency and PGlite/golden evidence belong
in the PR; this contract does not claim production activation or verification.

### Instant train-now PR2: stage input and existing displays

For a stamped, unsettled rider/date, `trainNowInstantCondition7737.js` reconstructs
form and fatigue from `training_date_work.opening_conditions`, completed slot
receipts, frozen remaining race slots and canonical race-load evidence. It calls
the same date-condition settlement helper as PR1, including its reserved-slot
representation and receipt recovery factor. The provisional `rider_condition`
is never used as another opening, and stage input excludes loads from the current
or later slot. No extra date recovery or new balance model is introduced.

Stage entrants and existing live/next-stage displays use this shared reader.
An existing settlement makes the persisted final condition authoritative; the
date is not applied again. Injury state is preserved. Stamp/evidence failures
raise an error instead of presenting a guessed condition. Durable stamps remain
effective when switches are off; an unstamped rider keeps the legacy output.
An interrupted press has no provisional condition until its final free-slot
receipt commits. Read-only consumers return its persisted condition plus prior
canonical race loads and omit the next-stage estimate while free slots remain;
they never project uncommitted training or write during GET. Before loading
entrant abilities, the automatic stage path resumes missing free slots using
the original frozen roster/slots and the common engine/receipt CAS, including
after OFF. A retry never creates a freeze or trains a reserved stage slot.
The normal post-race date sweep closes the remaining stage receipts.
The existing next-date forecast carries the original frozen opening through the
full loader, including when a stamped rider has changed teams. With
fatigue_now_7801 OFF, only stamped riders receive outlook fields; unstamped
teammates keep the previous response with those fields absent. PR2 adds no UI or text. Claude's PR3 owns player text, Help and
patch notes before any activation. No switch is activated by this change.

### Independent bonus control, PR4 (#7737, owner build-go 10/11)

`training_train_now_bonus` is independently seeded OFF and requires instant mode
and normalized date settlement at the first press. The first rider/date lock
stores an immutable choice; an existing press or an earlier tick cannot be
upgraded. Both all-free riders and riders waiting for reserved race slots keep
that choice through partial failures, flag changes and automatic continuations.
The bonus-ON first press publishes its initial roster locks, eligible frozen entry
snapshots and instant stamps in one service-only transaction. A lost response leaves
complete work for automatic continuation with both controls OFF, without another
manager request. An internal failure rolls back the initial locks and decision.
Bonus riders receive the instant stamp only after frozen eligibility exists and
reuse the existing exact receipt snapshot CAS. A receipt trigger rejects a stale
choice inside the atomic transaction, rolling back development writes as well.

The bonus scales normal training raw growth and XP before rounding, point purchase
and existing caps. Race development, rest, injured and unknown ticks receive no
extra training. The old legacy bonus boolean remains inert. No-click training and
calendar training retain their previous yield. Claude PR3 owns player copy/help
and patch notes before activation; parent owns registry publication and review.

### Open race slot before the race (#7970, owner rule 10/11)

Example date: slots 1 training, 2 training, 3 race, 4 training, 5 training. A press before
the race applies training and fatigue from ALL training slots (1, 2, 4, 5) at once. The race
slot gives neither load nor recovery until the race has been run (`pendingRaceSlots` in
`settleDateFatigueV2`; used by the provisional count at the press and by the reconstruction).
Rest on the training slots may make the rider fresher; the open race slot never does. The
evening settlement has no open slots and is unchanged. Only condition_model_v2 (prod = on)
implements this; v1 settles the date as one block.
With `training_race_slot_guard_9248` on, the press takes only the slots BEFORE the race (1 and 2 here); see #9248 above.

### Switch stages and the player screen, PR3 (#7737, owner 10/11)

`training_train_now_instant`: `"on"` = every manager's press is instant; `"beta"` = only beta
testers' own presses (`evaluateTrainNowInstantFlag(value, { isBetaTester })`); anything else =
off. Every reader after the press follows the durable stamp, not the switch. The database
entry guard and the bonus choice treat `"beta"` like `"on"`
(`database/2026-11-10-7737-train-now-instant-beta.sql`).
The bonus switch uses the same stage rule. For both switches, `GET /api/feature-flags`
uses the same strict evaluation as the server press path, including viewer beta access.
JSON boolean `true` is off for both switches (#8959).

`status()` returns `instant` (for this viewer) and, per today's race, `stageRun: true` when
today's stage is already run. With `instant`, the page shows the instant copy and a
confirmation "Train before today's races?" only when at least one of today's races is not yet
run (`trainNowInstantConfirm`). Short-race warnings (#6740) are unchanged; when both apply,
the instant body is shown above the short-race warnings and the existing short-race title and
"Train anyway" button are kept. With `instant` off nothing on the page changes.

### Træn nu for alle: reglen spilleren møder (#7737, til dørs-pakken 14/11)

Det her er reglen, som den står i Hjælp (`dailytraining.trainNowInstant`, fem sprog), og som
gælder for alle, når `training_train_now_instant` er `"on"`. Ingen ny mekanik; sektionerne ovenfor
er den tekniske kontrakt.

- **Trykket virker straks.** Træn nu udfører dagens ledige træningsfelter i det øjeblik, manageren
  trykker. Form og træthed opdateres med det samme, og dagens løb bruger den opdaterede tilstand.
- **Et løb beholder sit felt.** Et løbsfelt afregnes først efter løbet og giver hverken belastning
  eller restitution før løbet (se "Open race slot before the race" ovenfor). Aftenens slutresultat
  for datoen er det samme, som hvis manageren ikke havde trykket.
- **Aldrig dobbelt.** Ingen rytter får træning to gange for samme felt, og aftenkørslen træner
  aldrig en rytter, trykket allerede har trænet.
- **Hvad trykket låser.** Ryttere i trykket kan ikke tilmeldes nye løb i dag og kan ikke tages ud af
  dagens løb, og dagens træningsplan er låst. Ryttere, der købes eller rykkes op efter trykket, kan
  stadig køre i dag. Senere datoer kan planlægges som normalt.
- **Uden tryk ændres intet.** Trykker manageren ikke, kører træningen automatisk efter dagens løb som
  hidtil.
- **Stemplet vinder over kontakten.** Et tryk, der er gået igennem som øjeblikkeligt, følges resten
  af datoen, også hvis kontakten slukkes bagefter.
- **Bonus kun ved eget tryk (#7741, ejervalg 16/11).** Bonussen er en separat kontakt
  (`training_train_now_bonus`), slukket indtil ejeren tænder den, og indgår ikke i teksten for
  alle. Tændt giver en rytter en lille bonus på dagens træningsfremgang, kun når spilleren selv
  trykker Træn nu, før holdets automatiske træning har kørt for datoen. Automatisk træning giver
  aldrig bonus. Der er ingen klokkeslæt-grænse i koden: afgørelsen er trykket, ikke uret. Hjælp
  (`trainNowBonus`), turens tekster (`tour.*DayCloseBonus`) og kvitteringens bonusmærke
  (`train_now_bonus` i rytterens rapport) følger kontakten; slukket viser de intet om bonussen.

**Hjælp følger kontakten selv.** `HELP_BLOCK_FLAGS.dailytraining` (`frontend/src/pages/helpFlagGates.js`)
viser `trainNowBeta` (dagens tekst med beta-forbeholdet), når kontakten er off for viewer'en, og
`trainNowInstant` (samme regel uden forbeholdet), når den er on for viewer'en: beta-testere nu,
alle ved `"on"`. Svaret kommer fra `GET /api/feature-flags`; kontakten står i
`PLAYER_VISIBLE_FLAG_KEYS`. Vogtet af `frontend/src/pages/HelpPage.trainNow.test.ts`.

**Roadmap følger kontakten selv.** Det stemte roadmap-punkt bærer `flag_key =
'training_train_now_instant'` (koblet af `database/2026-11-12-8051-roadmap-pakke.sql`; den tomme
dublet er arkiveret). Triggeren `app_config_sync_roadmap` sætter det til leveret med dato, når
kontakten sættes til `"on"`. Verificeret read-only mod prod 14/11: koblingen findes, punktet står
"i gang" med beta-dato, triggeren er aktiv. `scripts/roadmap-flip.mjs` skal derfor ikke køres for
tændingen.

**Tænding er ét skridt (ejer-go).** Forudsætningen er svartiden på trykket (#7982, eget spor). I samme
skridt: `app_config.training_train_now_instant` sættes til `"on"`; `train-now-instant` i
`docs/FEATURE_REGISTRY.yml` til live og `docs/FEATURE_STATUS.md` regenereres; patch noten "beta til
live" lægges i `frontend/src/data/patchNotes.js` (udkast EN/DA i PR'en for til dørs-pakken).
Hjælp og roadmap skifter af sig selv. Rul tilbage: kontakten til `"beta"` (Hjælp skifter tilbage
af sig selv; roadmap-punktet bliver stående som leveret, fordi triggeren aldrig flytter et leveret
punkt, og skal i så fald rettes særskilt).

## Aktuel S4-status (read-only prodmåling 28/9)

`training_tick_per_race_day` og `race_day_development_enabled` er begge `on`.
Træningen kører én gang pr. løbsdag efter dagens sidste løb, tidligst kl. 20 dansk tid
(`trainingDayCloseTrigger.js`). Managerens frivillige klik giver ingen bonus efter #5281; Træn nu-bonussen (#7741) er en separat, slukket kontakt, se "Træn nu for alle" nedenfor.
Afsnit med S3/off-status er historiske og skal læses med deres angivne dato.

## 1. Kadencen: hvornår træningen faktisk kører

Med løbsdagsflaget on er der **ét trænings-tick pr. hold og trup pr. løbsdag**. Kalenderdags-stien bruges kun når flaget er off.

| Regel | Værdi | Kilde |
|---|---|---|
| Tick-enheden | flag on: ét hold, én trup og én `game_day` i sæsonen; flag off: én `tick_date` (dansk dato) | `trainingRaceDayTick.js`, `dailyTrainingEngine.js` |
| Idempotens-lås | flag on: unik `(team_id, season_id, squad, game_day)`; flag off: unik `(team_id, tick_date)`. Reservation-first; Postgres 23505 → `alreadyRan` | `database/2026-09-15-4847-training-day-close-trigger.sql`, `dailyTrainingEngine.js` |
| Manuel udløser | `POST /api/training/run-today`, `executedBy: "manager"` | `backend/routes/api.js:2733-2760` |
| Automatisk udløser | flag on: samlet daglukning; flag off: assistent-sweep | `trainingDayCloseTrigger.js`, `trainingSweep.js` |
| Sweep-vindue | Aktiv løbsdagssti: fra kl. 20 dansk tid **efter dagens sidste løb** (fra kl. 24, når `training_midnight_from` er tændt, se §1.2). Kalenderdags-fallback (flag off): fra kl. 22. | `trainingDayCloseTrigger.js` (`SWEEP_FROM_HOUR = 20`), `trainingSweep.js` (`SWEEP_FROM_HOUR = 22`) |
| Sweep-frekvens | cron-jobbet tikker **hvert 5. minut**; den aktive løbsdagssti venter både på kl. 20 og sidste finalization, og gentagne ticks er no-op | `trainingDayCloseTrigger.js`, `backend/cron.js` |
| Hvem sweepes | hold hvor `is_bank=false`, `is_frozen=false`, `is_test_account=false`. `is_ai=false` er **fjernet** så længe `race_day_engine_enabled` er on (D4) | `trainingSweep.js:78-82` |
| Master-flag | `daily_training_enabled` i `app_config`, fail-safe off | `backend/lib/dailyTrainingFlag.js` |

**Manager-klikket er ikke en ekstra dag og giver som udgangspunkt ingen bonus** (Træn nu-bonussen, #7741, er en separat, slukket kontakt: bonus kun ved eget tryk, aldrig ved automatisk træning). Med løbsdagsflaget on
åbner den frivillige knap og assistentens sweep på samme betingelse: tidligst
kl. 20 efter dagens sidste løb. Begge bruger samme tick og udbytte.
`bonus_applied` i `training_day_runs` er et historisk audit-felt uden effekt
på udviklingen efter #5281.

**Målt i prod 30/8** (Supabase, `training_day_runs`): 2.695 kørsler de sidste 7 dage, heraf
**398 manager-udløste og 2.297 assistent-udløste**. Dagsvolumen ligger stabilt på 346-360
kørsler, hvoraf ca. 50 er manager-klik. Under 15 % af alle trænings-dage tages altså af en
spiller; resten er assistenten.

### 1.1 Rækkefølgen inde i sweepen

1. Portene: kl. 22-vinduet → `daily_training_enabled` → aktiv sæson findes.
2. `runTeamTrainingDay` kaldes **sekventielt pr. hold**, hver i sin egen try/catch, så ét
   hold der fejler ikke stopper resten (`trainingSweep.js:113-134`).
3. **Kun om søndagen** kører derefter værdi-genberegningen (`refreshChangedRiderValues`) og
   markedsblendet (`runMarketValueSundaySweep`), i den rækkefølge
   (`trainingSweep.js:154-181`). Selve træningen er uændret daglig; det er kun værdisiden der
   er søndags-gated (#3448, 6/8). **PR #4421 flytter dette skridt ud af sweepen** - se §9.

### 1.2 Automatisk træning kl. 24 (#9435, #9588; bag slukket kontakt)

Ejer 22/12: *"Spillere bestemmer selv hvornår de vil træne! Hvis de ikke træner, så træner
spillet automatisk klokken 24 om aftenen."*

**Kontakten** er `app_config.training_midnight_from`: `"off"` eller en dansk dato
`"YYYY-MM-DD"`. Datoer fra og med den dato følger kl. 24-reglen, tidligere datoer kl. 20-reglen.
En manglende række er slukket; enhver anden værdi er ugyldig og fejler lukket. Datoen sættes
altid før kl. 20 på den dag, den gælder fra, og aldrig bagud. Kode: `trainingMidnight.js`;
database: `2026-12-18-9435-training-midnight-from.sql`.

| | Slukket | Tændt, fra tændingsdatoen |
|---|---|---|
| Spilleren kan selv træne og ændre dagens plan | til den automatiske træning, tidligst kl. 20 | til kl. 24 |
| Spillet træner automatisk | samme aften fra kl. 20 | fra kl. 24, som gårsdag, i første kørsel (hvert 5. minut) |
| Frist for manglende løbsbevis | kl. 02 | kl. 02 (uændret) |
| Udbytte | ens | ens: samme motor, samme afregning, samme start på datoen |

**Aldrig dobbelt.** Har spilleren trænet hele dagen, også kl. 23.59, gør natten intet. Blev et tryk
eller en kørsel afbrudt, tager næste kørsel kun de felter, der mangler. Hver rytter får én
kvittering pr. løbsdag og én opdatering af form og træthed pr. dato.

**Den nye dag venter på gårsdagen.** `register_training_date_work` afviser en ny dato med
`training_previous_date_open`, så længe holdets kl. 24-gårsdag er åben; et tryk får 409
`previous_date_open`. Ellers ville den nye dag starte fra form og træthed før gårsdagens træning.
`training_previous_date_open(hold, dato)` afgør det for alle: gårsdagen er åben, når holdet har en
uafsluttet række for den, eller når natten stadig mangler at registrere holdet. Hold, som natten
ikke træner (ingen løbsdage, ingen ryttere, parkeret, uden division), venter aldrig.

**Nye ryttere** får den fælles start (`NEW_RIDER_START_CONDITION`), også når deres kl. 24-dato
først registreres efter midnat, men før fristen kl. 02. Det er undtagelsen fra reglen om
registrering samme dag (#8089).

**Gem venter på gårsdagen (ejer 18/12, valg A).** Gårsdagen trænes på de planer, holdregler og
ansatte, der står, når holdet afregnes. Derfor går hver rute, der ændrer dem, gennem gem-vagten
(`trainingMidnightSaveGuard.js`) eller planlåsen (`createTrainNowPlanLock`). En ny gem-rute, der
kan ændre et træningsresultat, skal have samme vagt.

| Situation | Svar på et gem |
|---|---|
| Slukket, eller gårsdagen følger kl. 20-reglen | Går igennem. Intet databasekald ud over kontakten, som læses højst én gang i minuttet |
| Tændt, holdets gårsdag er åben | 409 `previous_date_settling`: "Yesterday's training is being counted..." |
| Tændt, databasen kan ikke svare på, om gårsdagen er åben | 503 `training_state_unavailable` |
| Kontakten kan ikke læses | Læsningen prøves én gang til. Fejler den også, gælder en læsning fra samme danske dato; findes den ikke, svares 409 `previous_date_settling`. Fejlen meldes, og næste gem læser igen |

**Sæsonskiftet.** På den afsluttede sæsons sidste dato gælder samme regel: datoen afregnes for de
hold, der kørte i sæsonen, med skæringstid i sæsonslutningens claim eller skiftets
`transition_at` (se "Skiftet er afkoblet fra aftenkørslen" ovenfor). Et ugyldigt `transition_at`
springes over og må aldrig stoppe registrering eller gem
(`2026-12-22-9588-midnight-safe-read.sql`).

**Tænd og sluk (kun ejeren siger til).**

- **Tænd** før kl. 19.55, og kun når #9704 er migreret
  (`to_regprocedure('public.training_cutover_state()')` er ikke NULL). Kommandoen sætter selv dagens
  danske dato. Svarer den med 0 rækker, er der ikke tændt:

```sql
UPDATE app_config
SET value = to_jsonb(to_char(now() AT TIME ZONE 'Europe/Copenhagen', 'YYYY-MM-DD')), updated_at = now()
WHERE key = 'training_midnight_from'
  AND (now() AT TIME ZONE 'Europe/Copenhagen')::time < '19:55'
RETURNING value;
```

- **Sluk** kun mellem kl. 02.05 og kl. 19.55, når alle gårsdage er lukket. Kommandoen virker kun i
  det tidsrum. Svarer den med 0 rækker, er der ikke slukket:

```sql
UPDATE app_config
SET value = '"off"'::jsonb, updated_at = now()
WHERE key = 'training_midnight_from'
  AND (now() AT TIME ZONE 'Europe/Copenhagen')::time BETWEEN '02:05' AND '19:55'
RETURNING value;
```

  Slukkes der før, kan et gem ændre en gårsdag, som ikke er færdig. Indtil fristen kl. 02 kan en
  lukket gårsdag også åbnes igen for en rytter, der kom til holdet sent på dagen (#8606), så
  tallene nedenfor er først endelige derefter. Slukkes der efter kl. 20,
  trænes dagens dato inden for 5 minutter, selv om spillerne har fået at vide, at de har til kl. 24.
- **Alle gårsdage er lukket**, når begge tal er 0. De skal læses, mens kontakten stadig er tændt:

```sql
WITH d AS (SELECT (now() AT TIME ZONE 'Europe/Copenhagen')::date AS today)
SELECT
  (SELECT count(*) FROM teams t WHERE t.is_ai IS NOT TRUE
     AND public.training_previous_date_open(t.id, d.today)) AS hold_der_venter,
  (SELECT count(*) FROM training_date_work w
     WHERE w.status IN ('pending','partial') AND w.tick_date < d.today) AS aabne_gamle_datoer
FROM d;
```

Hjælp, ventelinjen på Træning og beskeden ved gem følger selv kontakten. Hele natten er prøvet mod
en rigtig Postgres i `trainingMidnightSweep9435.pglite.test.js`.

---

## 2. Hvad et tick gør ved én rytter

Rækkefølgen i `dailyTrainingEngine.js`'s pr-rytter-loop (linje 281-465) er bindende, fordi
flere af trinene læser en værdi fra FØR et senere trin ændrer den.

| # | Trin | Detalje | Kilde |
|---|---|---|---|
| 1 | Program opløses | `resolveProgram(plan, primary_type)`; ingen plan → `smartDefaultFocus` for rytterens type, ikke længere altid `endurance` (#1894) | `dailyTraining.js:59-66` |
| 2 | Dagens intensitet opløses | lagdelt, se §4. Rører **kun** intensiteten, aldrig fokus | `dailyTrainingEngine.js:301-307` |
| 3 | Loftet genberegnes | `buildCapsForRider(abilities, {...rider, age}, primary, secondary)` - hver tick, aldrig lazy | `riderProgression.js:591-606` |
| 4 | Skade-status | `injured_until >= tickDate` → dagens effektive intensitet bliver `"rest"`, ingen gevinst, planen røres ALDRIG (G5-invarianten) | `dailyTrainingEngine.js:334, 360` |
| 5 | Løbsdag? | kun hvis `race_day_development_enabled` er on. **Off i S3**, se §6. På løbsdags-aksen (#4850 C2) afgør etape-opslaget `raceDayStageLookup.js` hvem der kørte, ikke bindingen | `dailyTrainingEngine.js` (`rodeToday`) |
| 6 | Pre-tick snapshots | `preFatigue` og `preProgress` tages FØR tick'et, fordi skaderisikoen skal bruge gårsdagens træthed, ikke dagens resultat | `dailyTrainingEngine.js:350-357` |
| 7 | Selve tick'et | `applyDailyTick` med rytterens program **eller** `applyDailyTick` med løbsdagens program (`raceDayProgram(profil)`, §6.2), gensidigt udelukkende grene i samme if/else - dobbelt-kredit er umulig by construction. `applyRaceDevelopmentTick` kaldes ikke længere (står til variant B, #4632) | `dailyTrainingEngine.js` (`racedToday`) |
| 8 | Træthed og form | `nextFatigue` derefter `nextForm(form, nyTræthed)` | `dailyTrainingEngine.js:430-440` |
| 9 | Skade-rul | kun for raske ryttere, på `preFatigue` | `dailyTrainingEngine.js:447-459` |
| 10 | Skade ryddes | når `injured_until < tickDate` | `dailyTrainingEngine.js:462-465` |

### 2.1 Faktor-kæden i den daglige delta

Én evnes daglige tilvækst er et produkt af led der hver er 1,0 når deres feature ikke er i
brug. Rækkefølgen står i `dailyAbilityDelta` (`dailyTraining.js:113-159`):

```
base(gap, alder)  ×  fokus-multiplikator  ×  rolle-rate  ×  kondition
                  ×  ungdomsfaktor(alder) ×  potentiale-rate
                  ×  dagsstøj
                  ×  træner-bonus         ×  facilitets-multiplikator
```

- `base` er gap-proportional: `gap × growthFractionForAge(age) × dailyBudgetBoost / daysPerSeason`
  (`dailyTraining.js:123`). `gap` er afstanden til loftet, så en evne på sit loft giver nul,
  uanset resten af kæden.
- **Fokus-multiplikatoren** kommer fra `abilityMult` (`dailyTraining.js:84-100`): evner i
  dagens fokus får `TRAINING_CONFIG.focusGrowthMult[intensitet]`, resten får
  `TRAINING_CONFIG.offFocusMult` (`backend/lib/training.js:37, 57`).
- **`rest`-intensitet giver 0 for ALLE evner** (`dailyTraining.js:85`). Det er den enkelt-linje
  der forårsager afvigelsen i §6.2.
- **Aktiv restitution rører kun sessionens egen evne** (`restitution` → `recovery`); alle andre
  evner får præcis 0, ikke off-fokus-multiplikatoren (`dailyTraining.js:92-95`). Uden den gren
  var restitution bare den billigste træningsdag.
- **Rolle-raten** (`roleRateFactor`, `ROLE_CLASS_RATE` i `riderProgression.js:179-185`) hører
  til progressionen, ikke træningen - se `PROGRESSION_RULES.md` §1. Træningen forbruger den.
- **En færdighedsdag trænes ALTID til håndværks-raten**, også når evnen er rytterens signatur
  (`dailyTraining.js:135-138`, ejer-besluttet 14/8, #3762). Uden det loft var en
  lavbelastnings-færdighedsdag strengt bedre end en hård dag for de roller hvor
  færdigheds-evner bærer halvdelen af ratingen.
- **Dagsstøjen** er seeded på `(rytter, dato)` (`dtick:`-namespace), ikke tilfældig
  (`dailyTraining.js:193`). Samme rytter samme dag giver samme støj ved gen-kørsel.

### 2.1b Kurve B (D-058, [#3564](https://github.com/NicolaiDolmer/CyclingZone/issues/3564), bag flaget `development_curve_b`, **tændt 25/10**)

Reglen (gælder siden S5-skiftet 25/10, ejer-go #7153; flaget `on` i prod, læst 26/10): **udviklingen styres af niveau og potentiale, ikke af alder.** Kurve B
erstatter kun `base` i kæden ovenfor; resten af kæden er uændret.

- **Niveau:** hvert point koster mere jo tættere evnen er på toppen af skalaen. Lave niveauer er
  billige, de sidste point er dyre, og forskellen mellem lavt og højt niveau er større end i dag.
- **Blødt loft fra potentialet (D1b, S2):** rolleklassens loft fordeler niveauet over evnerne,
  potentialet skalerer det. Tæt på det bløde loft aftager fremdriften glidende (ingen mur);
  over det bløde loft går en trænet evne endnu langsommere, men står aldrig stille før
  rolleklassens hårde loft (#7316, også på løbsdage). Den falder aldrig.
- **Belastningsevne:** de helt unge tåler ikke fuld træning og går langsommere på samme niveau.
  Belastningen stiger glidende til fuld og står derefter fast. Alder giver aldrig ekstra fart.
- **Potentiale = fart:** uændret gennem træningsscorens talent-led.
- **Alderens turbo er ude:** alderstabellen og ungdomstillægget indgår ikke i udviklingen.
  Udviklingen drives af en alders-neutral træningsscore; den viste træningsscore er uændret.
- **Blød overgang ved tænding ([#7382](https://github.com/NicolaiDolmer/CyclingZone/issues/7382), ejer 30/10):**
  en evne der stod på eller over sit bløde loft, da kurve B blev tændt, glider lineært fra den
  gamle models fremdrift (med alderstabellen) til kurve B's over 14 kalenderdage fra og med
  tændingsdatoen (dansk dato). Første dag = max(kurve B, den gamle model); derefter kun kurve B.
  Fremdriften er max(kurve B, blandingen): aldrig under kurve B's (overgangen bremser aldrig)
  og aldrig negativ. Alle andre evner får kurve B fra dag 1, også en evne der først krydser
  loftet inde i vinduet.
  **Ét samlet øjebliksbillede:** første gang kurven er aktiv (flag `on` OG gyldige params) og
  `app_config`-nøglen `development_curve_b_ignited_at` mangler, gemmer motoren én række pr.
  rytter på et managerhold (managerhold-reglen: manager sat, ikke AI/bank/testkonto; rytteren
  ikke pensioneret) i `development_curve_b_transition_members` med de evner der står på eller
  over loftet lige nu, også tomme rækker. Rækkerne og stemplet (dagens danske dato, aldrig en
  efterslæbende tick-dato) skrives i ÉN transaktion af database-funktionen
  `ignite_development_curve_b_transition` under en lås: har en samtidig kørsel tændt imens,
  skriver den intet, så et lukket billede aldrig udvides. Fejler noget, står der intet stempel,
  og næste kørsel prøver igen. Står stemplet der, tages billedet aldrig igen, og nøglen
  overskrives aldrig.
  Resten af vinduet læses kun rækken. En rytter uden række får kurve B hele vejen, fx en rytter
  der kommer til et managerhold efter tændingen (fra et AI-hold, en ny akademirytter). Rækken
  følger rytteren, så et skifte mellem to managerhold beholder den. Kørsler for datoer før
  tændingsdatoen (efterslæb) får vægt 0.
  Flag off = intet opslag, intet billede og intet stempel. En ny overgang ved en senere tænding:
  slet nøglen før tændingen (nye rækker nøgles på den nye dato). På dato-stien
  (`training_condition_per_date`) kaster en fejl i stempel, billede eller medlemsopslag, så dagen
  prøves igen; ellers = kurve B fuldt for kørslen. Tabellen skal være migreret, før flaget tændes.
- **Uændret:** maks +1 pr. evne pr. løbsdag og pr. dato (§6.2), fremdriften bæres videre, loftet
  klipper, og løbsdagen går gennem samme kæde.
- **Slukket = dagens model, bit-identisk.** Kun `on` tænder (`beta` læses som slukket). Kurvens
  tal er private og ligger i den lukkede tabel `private_config` (nøglen
  `development_curve_b_params`, [#7390](https://github.com/NicolaiDolmer/CyclingZone/issues/7390)),
  ikke i koden og ikke i miljøet (den midlertidige Railway-reserve er fjernet). Tændt uden
  gyldige tal (rækken mangler, er ugyldig eller kan ikke læses) kører dagens model, med en advarsel i loggen. Blev tændt af ejeren efter en ny 10-sæsoners-kørsel med den rigtige kurve.

Kode: `developmentCurveB.ts` (kurven), `developmentCurveBFlag.ts` (flag og tal),
`developmentCurveBTransition7382.ts` (overgangen),
`dailyAbilityDelta`/`applyDailyTick` (`dailyTraining.js`). Gates: `scripts/dev/developmentCurveBHarness3564.mjs`.

### 2.2 Fra delta til point: hvordan vækst-cappet håndhæves

Deltaen er en lille float. Den lægges i en fremdrifts-bar pr. evne
(`rider_derived_abilities.ability_progress`), og hver gang baren passerer 1,0 konverteres den
til ét helt evnepoint (`dailyTraining.js:205-217`).

**Der er præcis to lofter i produktionsstien:**

| Loft | Hvad det gør | Hvor |
|---|---|---|
| `min(99, ability_caps[evne])` | while-løkken stopper med at udbetale point når evnen rammer sit livstidsloft eller 99. Baren beholder resten (klippet ved 0,999) | `dailyTraining.js:210-217` og `:295-302` |
| `gap = 0 → return 0` | en evne på sit loft får slet ingen delta beregnet | `dailyTraining.js:118-119` |

**Det daglige spring-loft findes kun på løbsdags-aksen.** `hardDailyCap` er en valgfri
parameter i signaturen. Den gamle kalenderdags-sti sender den aldrig (ingen loft, som i dag).
Med `training_tick_per_race_day` on sendes `TRAINING_RACE_DAY_CONFIG.abilityGainCapPerRaceDay`
(+1 pr. evne pr. løbsdag, #4801, `trainingRaceDayTick.js`), og på løbs-grenen sendes den
**altid**, uanset tick-enhed (#4850 C2). Binder loftet, bæres resten af baren videre til næste
tick i stedet for at blive klippet (#4750, `settleProgressBar`). Ligeledes er `academyRateMult`
(interim-knappen fra #2437) og `computeAcademySeasonCeiling` ude af produktionsstien:
`tickCaps = caps`, altså livstidsloftet for alle aldre (`dailyTrainingEngine.js:331`). Begge
blev fjernet i #3709 trin 5 (ejer 14/8) med den begrundelse at de bremsede en model der
mættede, og at trin 4 fjernede mætningen ved roden.

**Konsekvens der skal kendes:** træner- og facilitets-bonusserne kan aldrig udvide et loft.
De skalerer kun deltaen; while-løkken klipper stadig ved `ability_caps`
(`backend/lib/staffTrainingBonus.js`, invariant 3).

---

## 3. Dagstyper og sessioner (den model spilleren ser)

Ejer-besluttet 14/8 (#3762). Trin 1: hvilken slags dag. Trin 2: hvilken session - kun de
sessioner der findes på den dagstype. **Intensiteten er ikke et valg, den er en egenskab ved
sessionen** (`SESSION_INTENSITY`, `backend/lib/trainingDayTypes.js:71-83`).

| Dagstype | Sessioner | Intensitet | Note |
|---|---|---|---|
| Hvile (`rest`) | ingen | `rest` | Ingen udvikling overhovedet. Fokus bevares i kolonnen så valget ikke går tabt |
| Aktiv restitution (`recovery`) | ingen | `recovery` | Egen fokus-nøgle `restitution` → kun evnen `recovery`. Sænker træthed, men mindre end hvile |
| Færdighed (`skill`) | `technique`, `aero`, `loebslaere` | `easy` | Rammes af håndværks-loftet på raten, §2.1 |
| Træning (`training`) | `endurance` (let) · `tempo` (normal) · `vo2max`, `vo2max_climb`, `vo2max_punch`, `threshold`, `sprint` (hård) | følger sessionen | Niveauet ER intensiteten |

**Katalog v3 (#5319, flag `training_catalog_v3`, seedet off):** fem nye hårde sessioner efter `attack_repeats` (`long_climbs`, `lead_out`, `itt_short`, `itt_long`, `cobbled_classic`); `threshold` træner tempo + endurance (ikke længere enkeltstart), `sprint` får fuld hård vægtsum. Hver ryttertype har præcis to hårde sessioner, alle hårde har samme vægtsum, ingen session træner enkeltstart + tempo. Kilde: `backend/lib/trainingCatalogV3.js` + spec `docs/superpowers/specs/2026-10-29-training-catalog-v3-design.md`. Off = tabellen ovenfor, bit-identisk. Under v3 træner en tt/gc-rytter (primær eller sekundær) UDEN gemt plan `itt_long` i stedet for assistentens Tærskel (`v3SmartDefaultFocus`, samme rytter-regel som migrationen af gemte planer); `smartDefaultFocus` selv er uændret.

**Indsats pr. session (#7947, ejer 20/11, kontakt `training_effort_levels`, seedet off, ikke tændt):** med kontakten tændt kan alle trænings- og færdighedssessioner køres på Let, Mellem eller Hård, som i spillets første udgave. Tabellens intensitet er sessionens **standardniveau**: det gælder, når intet andet er valgt, og det står fortsat i cellens `intensity`. Valget gemmes som to valgfrie nøgler i programcellen (`training_week_plans.days`, `training_groups.days`): `effort` for ugedagen og `slotEfforts` for de enkelte løbsdagsfelter. Forrang: feltets egen indsats, ellers dagens, ellers sessionens standardniveau; dagens indsats gælder også et felt med en anden session, indtil feltet får sin egen. Hvile og aktiv restitution ignorerer indsatsen, et løb vinder som før, spillerens træthedsgrænse (#4854) virker på det valgte niveau som på enhver anden plan, og håndværks-loftet på færdighedsdage (§2.1) er uændret. Motoren regner på det valgte niveau med de samme regler som for ethvert andet (fokus, intensitet)-par: ingen ny formel og ingen nye tal. Slukket = nøglerne ignoreres, og alt er som før (bevist mod en frossen golden fra merge-basen, `backend/lib/trainingEffortLevels.test.js`). Skrivestierne (rytterens plan, et programfelt, et gruppefelt) tager imod `effort` og gemmer det kun med kontakten tændt; slukket ignoreres feltet som før. Med kontakten tændt gemmer motoren det **kørte** niveau på træningsscoren (`rider_training_scores.intensity`), og aldringsbremsens hårde dage (§ sæsonbelastning, `seasonDevelopmentLoad.js`) tæller det kørte niveau; uden gemt niveau tæller sessionens standardniveau som før (`backend/lib/trainingEffortLevels.pr24.test.js`). Skærmen følger i en senere PR.

### 3.1 Intervaldagen er tre pakker, ikke én (#4631, ejer 2/9)

Ejeren slog fast at climbing og punch ikke hører sammen i ét bundt, fordi de har
vidt forskellige lofter: en rytter der er færdig i den ene taber en del af hver
eneste intervaldag. Splittet er derfor **tre sessioner på samme niveau**:

| Session | Evner | Rolle |
|---|---|---|
| `vo2max` | climbing · punch · tempo | **Hybriden. Uændret.** Nøglen er bevidst ikke omdøbt: hver gemt plan i `training_plans` peger allerede på den, så der er ingen datamigration og ingen manager der vågner op til en anden session end i går |
| `vo2max_climb` | climbing · tempo | Specialiseret. Punch trænes ikke den dag |
| `vo2max_punch` | punch · tempo | Specialiseret. Climbing trænes ikke den dag |

**Hvorfor pakkerne har vægte.** Den daglige delta beregnes pr. evne og deler ikke
et budget (§2.1), så en evne på sit loft koster ingenting - den giver bare nul.
Uden et ekstra led ville hybriden derfor være svagt dominerende, og ingen ville
nogensinde vælge en specialiseret session: et valg uden forskel er ikke et valg.
`FOCUS_ABILITY_WEIGHT` (`backend/lib/training.js`) ganges derfor på fokus-evnerne;
den evne der forlader pakken efterlader sin andel til den evne pakken er opkaldt
efter, og den fælles motor-evne står uændret.

**Invarianten der holder splittet ærligt:** summen af vægte er den SAMME i alle
tre sessioner (`focusWeightSum`, pinnet i `training.test.js`). Splittet flytter
udbytte inden for en dag; det skaber ikke nyt. Fokus uden en post i
`FOCUS_ABILITY_WEIGHT` vejer 1,0 pr. evne, altså bit-identisk med før.

**Ingen automatisk omfordeling.** Rammer en evne alligevel sit loft, er svaret
stadig nul - motoren flytter ikke udbyttet et andet sted hen. Det er ejerens
princip B (§12.1), ikke en forglemmelse.

`smartDefaultFocus` er uændret: de to nye nøgler står bevidst ikke i den frosne
`SMART_DEFAULT_FOCUS_KEYS`, så assistentens valg for tusindvis af ryttere ikke
flytter sig som sideeffekt (§samme regel som #3762).

**Målt i prod 3/9** (aktiv sæson): 2.541 aktive planer, heraf **933 på hybriden**.
Af de 933 har 73 climbing på loftet og 22 punch på loftet; 63 har kun climbing
død og 12 kun punch død. Det er de rækker splittet er lavet til.

**Hvorfor modellen blev vendt om:** de gamle 6 fokus × 4 intensiteter gav 24 kombinationer,
hvoraf mindst en tredjedel var meningsløse, og spillet lod dig vælge dem. Målt 14/8 mod 4.588
planer: **623 planer (13,6 %) stod på fokus + hvile**, hvor motoren ignorerede fokusset hver
eneste dag; 178 stod på `endurance` + hård; 71 på `sprint` + let
(`trainingDayTypes.js:5-25`).

**Ingen skema-ændring:** `training_plans` bærer stadig `(focus, intensity)`. Dagstype og
session **udledes** af parret, ét sted (`dayTypeForProgram`, `sessionForProgram`), så der ikke
opstår to sandheder. Skrivestien går gennem `programForChoice`, som afviser ugyldige
kombinationer; læsestien gennem `normalizeProgram`.

**Migrations-reglen var: bevar EVNERNE, ikke intensiteten** (ejer 14/8). Målt konsekvens over
de 4.588 planer: 0 ryttere skiftede hvad de trænes med, 516 planer skiftede intensitet. Og
`migrationTargetFor` satte planer der ville rykke OP i belastning på hvile først, fordi 1.928
af 4.589 planer flyttede opad og 1.085 af de ryttere allerede havde træthed ≥ 70 (median 80)
- altså ca. 109 skader dag 1 hos managere der aldrig havde valgt hård træning
(`trainingDayTypes.js:206-232`).

**Målt fordeling i prod 30/8** (aktive `training_plans` i indeværende sæson, 2.391 rækker):

| Intensitet | Antal | Andel |
|---|---|---|
| hard | 808 | 33,8 % |
| **rest** | **750** | **31,4 %** |
| easy | 477 | 19,9 % |
| recovery | 217 | 9,1 % |
| normal | 139 | 5,8 % |

Næsten hver tredje aktive plan står på Hvile, og det er forudsætningen for at forstå §6.2.

> **Ikke samme tal som #4192.** #4192 målte 1.520 ryttere på 103 hold 24/8 på en **bredere
> definition**. Snittet her (`training_plans.intensity = 'rest'` i aktiv sæson, krydset mod mindst
> ét S3-løb) giver 656 pr. 30/8, genmålt til 657 pr. 31/8. Forskellen er en faktor 2,3, så de to
> tal må ikke bruges i flæng. Skal §8 punkt 5 afgøres på et tal, er det snittet her, fordi
> definitionen står skrevet.

---

### 3.2 Tre hårde sessioner for brosten, vifter og angreb (#5236/#5237, ejer 14/9, live 15/9)

Merget 15/9 (PR #5265): `cobbled_sectors` (cobblestone 2, durability 1, positioning 1), `echelon_drills` (flat 2, positioning 1, durability 1) og `attack_repeats` (aggression 2, punch 1, acceleration 1) som hårde sessioner. Vægtsummen er låst mod den hårde families (`focusWeightSum`, pinnet i `training.test.js`), så splittet flytter udbytte, det skaber ikke nyt. `technique`, `tempo` og `loebslaere` er uændrede hybrider (ingen datamigration); nøglerne er IKKE i `SMART_DEFAULT_FOCUS_KEYS`. Brosten, flad og aggression kan dermed trænes hårdt for første gang (#4874). Formpas før løb (Åbnere, #5238) er stadig ikke bygget.

**#5456 (ejer offentligt 23/9, retning A; ejer-beslutning 23/9: "de tre nye formers vægtsum sænkes fra 4 til vo2max-familiens 3"):** alle tre nye hårde sessioner gav markant flere flerpoint-stigninger end vo2max-familien, fordi deres vægtsum (4) lå over vo2max-familiens (3). Vægtsummen for `cobbled_sectors`, `echelon_drills` OG `attack_repeats` er sænket til at matche vo2max-familien: `cobbled_sectors` (cobblestone 1, durability 1, positioning 1), `echelon_drills` (flat 1, positioning 1, durability 1), `attack_repeats` (aggression 1, punch 1, acceleration 1). Testen der pinner dette er `training.test.js` (søg #5456).

### 3.3 Day load i I dag-fanen R5 (#7947, permanent siden #9235)

Kun en visning. Day load ændrer intet i motoren, i træthed, form eller udbytte; den siger med ét ord, hvor tung rytterens dag er, så spilleren kan læse holdet uden at regne.

- **Hviledag (#9550):** Når alle fem pas er hvile, viser Dagens belastning **Hviledag**. Pas, der går tabt på grund af skade, tæller som hvile. Går alle fem pas tabt på grund af skade, er feltet tomt.
- **Øvrige dage:** Belastningen vises med et ord fra let til meget hård (Easy, Light, Normal, Hard, Very hard), aldrig et tal. Hvert pas tæller efter sin indsats (hvile, let, mellem, hård). En etape tæller som hård. Har rytteren ingen dag på nogen felter, vises intet ord.
- **Kilde pr. felt, i denne forrang:**
  1. **Kvitteringen.** Et felt der allerede er kørt i dag, læses fra datoens afregnede kvittering (det rytteren faktisk kørte). Planen kan ændres efter kørslen og gælder så fra i morgen, så en redigering flytter hverken felter, indsats eller Day load for en kørt dag (samme regel som den gamle fanes afregnede kolonne).
  2. **Løbet.** Et felt med en etape er låst til etapen.
  3. **Dagens valg (#9173).** Har rytteren et valg, der kun gælder i dag (§13.12), viser de frie felter det. Er kun indsatsen valgt, viser de programmets pas på det niveau, uden program det faste valgs pas. Et felt, træthedsgrænsen tog, viser grænsens pas.
  4. **Programmet, ellers rytterens egen dag.** Programmets felt for i dag (rytterens program, gruppe eller egen ugeplan) vinder over rytterens gemte dag; uden begge er feltet tomt.
- **Hvor:** modellen er `frontend/src/components/training/r5/todayR5Model.ts` (`dayFields`, `settledDayFields`, `dayLoad`), pinnet i `todayR5Model.test.ts`. Båndgrænserne er en visningsregel, ikke en balancekonstant.

## 4. Ugerytme: hvem vinder når to lag siger noget forskelligt

`resolveDayIntensity` (`backend/lib/training.js:372-386`) er ÉN ren funktion, delt mellem
motoren og frontendens visning. Prioritet, højeste vinder:

| # | Lag | Kilde |
|---|---|---|
| 1 | Rytterens EGEN pr-dag-override | `training_week_plans` med `rider_id` sat |
| 2 | Rytterens egen eksplicitte plan (`hasExplicitPlan`) | `training_plans.intensity` |
| 3 | Holdets ugerytme | `training_week_plans` med `rider_id IS NULL` |
| 4 | Allerede resolvet plan-/default-intensitet | `resolveProgram` |
| 5 | `"normal"` | sidste sikkerhedsnet |

**Trin 2 er en fejlrettelse, ikke et design-valg fra starten.** Før #2438 (16/7) vandt
holdrytmen ubetinget over rytterens egen intensitet. En spiller satte holdets rytme til hård
og enkelte ryttere til hvile; alle trænede hård alligevel, og han droppede feature'en med
ordene "Now my entire racing team is dead". Ejerens præcedens: **en individuel
rytter-indstilling overtrumfer den ugentlige rutine** (postmortem:
`.claude/learnings/2026-07-16-training-routine-overrode-individual-setting.md`).

En ugeplan kræver **alle 7 ugedage** - ingen delvis rytme (`isValidWeekPlanDays`,
`training.js:333-346`).

**Målt i prod 30/8:** 23 hold har en holdrytme, og der findes 45 pr-rytter-overrides. Begge
lag er altså tyndt brugt i forhold til de 2.391 aktive planer.

**Slot-loftet er inert.** `TRAINING_CONFIG.slotsPerSeason = 3` findes stadig, men
`unlimitedSlots: true` gør at hele truppen kan have en plan (`training.js:20-24`). UI'et
skjuler slot-tælleren når `slots.total === null`.

---

## 5. Restitution, form og skader

### 5.1 Restitutionen kører KUN i det daglige tick

Dette er områdets vigtigste og mest misforståede regel.

```
recovery = recoveryBase + recoveryFromAbility × (recovery-evne / 99) + recoveryFraction × aktuel træthed
næste træthed = clamp(0, 100, aktuel + intensitets-load + løbs-load − recovery)
```

`backend/lib/riderCondition.js:11-46`. Konstanterne står i `CONDITION_CONFIG` samme sted.

**Der findes ikke noget nat-tick.** Restitutionen er hængt op på trænings-tick'et og intet
andet. De tre led er der for at træthed aldrig kan sidde fast på 100: et fast gulv alle får,
et evne-afhængigt bidrag, og et proportionalt led der giver en ligevægt UNDER 100 selv under
hård daglig belastning.

**Timings-problemet er åbent og har høj prioritet:**
[#3461](https://github.com/NicolaiDolmer/CyclingZone/issues/3461), rapporteret af tre spillere
i Discord 6/8. Etaper afvikles i faste dags-slots mellem kl. 11 og 19 og skriver
løbstrætheden med det samme (`applyRaceFatigue`, `backend/lib/raceFatigue.js:98`), mens
restitutionen kun kommer én gang i døgnet. Klikker manageren "Træn i dag" om morgenen, har
han brugt døgnets eneste restitution før etaperne, og rytterne står på 100 næste morgen.
**Issuet er åbent og ikke rettet på main 30/8.**

Undtagelser hvor træthed også flytter sig uden for det daglige tick:

| Sti | Hvad | Kilde |
|---|---|---|
| Løb | `applyRaceFatigue` skriver etapens belastning ved afvikling | `raceFatigue.js:98` |
| Grand Tour-hviledage | `restDayFatigue` / `applyGrandTourRestDayFatigue` - samme model, N dage | `raceFatigue.js:146, 175` |
| AI-hold uden løbsdags-motoren | `aiRecoverySweep` gav AI-ryttere ren restitution i samme kl. 22-vindue | `backend/lib/aiRecoverySweep.js` |
| Sæsonskifte | `applySeasonFatigueReset` | `backend/lib/seasonFatigueReset.js` |

**`aiRecoverySweep` er en no-op i dag.** Den er stadig wiret i cron
(`backend/cron.js:1447-1450`), men returnerer straks `skipped: "race_day_engine_on"`, fordi
`race_day_engine_enabled` er on og AI-hold nu kører gennem samme `dailyTrainingEngine` som
menneskehold (D4). Filen skulle slettes i en opfølgnings-PR efter 23/8-verifikationen; det er
ikke sket (`aiRecoverySweep.js:144-154`). Historikken bag den: målt 3/8 sad 61 % af
AI-rytterne på trætheds-loftet 100, fordi sweepens `is_ai=false`-filter var arvet fra
bestyrelses-notifikationer (`.claude/learnings/2026-08-03-ai-rider-recovery-filter.md`).

### 5.2 Sæsonskiftets nulstilling

| | Træthed | Form |
|---|---|---|
| Modul | `seasonFatigueReset.js` | `seasonFormReset.js` |
| Flag / mode | `season_fatigue_reset_enabled` = **on** (sat 26/7 08:59 dansk tid) | `season_form_reset_mode` = **`decay`** (sat 3/8 22:59 dansk tid) |
| Aktiv mode | `MODE: "full"` - alle ryttere på et fælles startniveau over nul (`SEASON_START_FATIGUE`, ejer 27/10, #7282) | mod `decay_target`, med `decay_factor` |
| Ejer-beslutning | 26/7: valgte "full" selvom harnesset anbefalede `rest_days`/3, fordi princippet "alle starter sæsonen lige" vejede tungere end at AI-hold vandt 3,9 procentpoint af top-10-pladserne | parametrene ligger i `app_config`, ikke i kode |
| Idempotens | "full" er idempotent (startniveau → startniveau), derfor ingen claim-tabel. Låst af test | - |

Målt i `app_config` 30/8. De øvrige `season_form_reset_*`-parametre står også i `app_config`
og blev sidst rørt 3/8.

**Skader (#5865, TÆNDT, ejer-ja 19/11):** `seasonInjuryReset.js` bag `season_injury_reset_mode`
= **`clear`**. Med `off` løber en aktiv skade eller sygdom uændret ind i den nye sæson.
Modes: `clear` (alle forsvinder, også skadefelter efter en udløbet skade), `cap` (afkortes til `season_injury_reset_cap_days` dage efter
skiftet), `light` (kun skader inden for `season_injury_reset_light_max_days` dage forsvinder).
Dagene regnes fra den nye sæsons `start_date` (skiftets dato). Rører kun skade-kolonnerne,
er idempotent, og springes over hvis den nye sæson allerede har kørt løbsdage. Ejeren valgte
`clear`; design: [2026-11-16-5865](design/reviews/2026-11-16-5865-skader-ved-saesonskiftet.md).

Bemærk at de to blev bevidst adskilt: `seasonFatigueReset` rører **ikke** form, fordi
`nextForm` kobler form til træthed, og en reset der skrev begge ville flytte to
balance-håndtag på én gang (`seasonFatigueReset.js:14-16`).

### 5.3 Form

`nextForm(form, fatigue)` (`riderCondition.js:64-76`): form bygges i en trætheds-**sweet-zone**
(`formSweetLo`–`formSweetHi`), tabes over zonen, og vokser let under den. Formen ganges
derefter ind i dagens trænings-effekt via `conditionMultiplier`
(`riderCondition.js:79-87`), som er klemt mellem et gulv og et loft, så hverken perfekt form
eller total udmattelse kan gøre en dag ekstrem.

**Målt i prod 30/8** (`rider_condition`, 6.807 rækker): gennemsnitlig træthed **38**, median
**41**. Det ligger under det 40-60-mål #4277 refererer til for menneskeholdenes median, og
under den median på 57 der blev målt efter D3-rekalibreringen. Tallet er ikke opdelt på
menneske- og AI-hold her, så det er **ikke** en verifikation af at D3-målet holder - det er
et øjebliksbillede af hele bestanden.

**Form vægter reelt ind i løbssimuleringen** via `formRaceWeightV3()` (`raceRoles.js`),
som v3-kaldet i `raceSimulator.js` bruger i stedet for den lavere `FORM_RACE_WEIGHT`-konstant
fra v1-stien — formen er altså ikke en neutral 0-stub på løbsdage.

**Formtoppe i løbsmotor v4 (#6156, `s5_profiles_v2`, aktuel fra ejerens "tænd" #6818; toppen kræver også flaget `app_config.race_form_peaks`, tændt 26/10 efter ejer-go, #7230).** Under v4
nåede formen motoren fra `official_times_v3` til og med `s5_profiles_v1` uden top. Under
`s5_profiles_v2` med flaget tændt virker formtoppe i løb igen for alle løb hvis første etape claimes efter tændingen
(løb bundet til en ældre revision kører færdig uden top): rytteren får toppens tillæg i peak-vinduet
og dykket i tilbagebetalingen bagefter, som eget led oven i formen og uden formskalaens loft (ejer
21/10); kun risikoen for en dårlig dag ser den samlede form, klampet til 0-100. Tillægget er det
samme som formplanlæggeren viser (vinduets træningskvalitet, `plannerBoard.peakValueFormPoints`).
Reglen i motoren står i [RACE_ENGINE_RULES](RACE_ENGINE_RULES.md) ("Formtoppe i v4").

### 5.3b Form og træthed 2.0 (`condition_model_v2`, #6984, **tændt med vilje siden 25/10**)

Ejer-beslutninger 20/10 (B1-B5), spec [`2026-10-20-6984-form-traethed-design.md`](superpowers/specs/2026-10-20-6984-form-traethed-design.md). Bag flaget `condition_model_v2` (ingen app_config-række = off; kræver `training_condition_per_date`). Flaget er `on` i prod (læst 26/10; tændt ved S5-skiftet 25/10, bekræftet af ejeren 26/10). Flag off = §5.1-5.3 uændret (fail-safe).

| Regel | Kode |
|---|---|
| B1: hver etape er et helt døgn: belastning lægges til og én restitution trækkes fra pr. etape i rækkefølge; de frie pladser regnes som i dag (sum/5 og en femtedel restitution pr. plads) | `conditionModelV2.settleDateFatigueV2`, kaldt fra `trainingDateCondition.settleTrainingDateCondition` (`modelV2`) |
| #7536 (ejer-valg 3/11, bag flaget `condition_v2_race_date_training_day`, oprettes **off**, kun `on` tænder, kræver `condition_model_v2`): på en dato med etaper vejer træningspassene på de frie pladser et helt træningsdøgn (gennemsnit over de frie pladser; restitutionen følger andelen af trænede frie pladser). Hvile på frie pladser, rene træningsdatoer og etapebelastninger uændrede. Værn: aldrig mindre træthed end reglen ovenfor, og et hårdere pas giver aldrig mindre træthed end et roligere | `conditionModelV2.settleDateFatigueV2` (`raceDateTrainingDay`), `conditionModelV2Flag.isRaceDateTrainingDayEnabled`, `dailyTrainingEngine.js`, `trainingWeekPlanForecast.js` |
| §5.4: recovery-evnen styrer også den proportionale andel; en middel-rytter (49,5) restituerer præcis som i dag | `conditionModelV2.recoveryV2` |
| §5.2 + B3 + §5.5: etapens belastning = profil × længde × indsats × arbejde (inkl. hentet udbrud) × etapens plads × sæsonens løbsdage; frosset ved etapen som i dag | `conditionModelV2.stageLoadV2`, `raceFatigue.raceConditionLoads(..., conditionV2)`, `raceRunner.freezeConditionLoadSnapshots`, `raceFatigue.loadSeasonRaceDaysByRider` |
| B4: inaktivitet og overbelastning koster form, passende belastning bygger den; de sidste point mod toppen kommer langsommere | `conditionModelV2.nextFormV2` |
| Ugeprognosen bruger samme v2-afregning (I5), inkl. medicin | `trainingWeekPlanForecast.js` |
| Medicin M1 (ejer 20/10): holdets medicinske afdeling forstærker rytterens recovery-evne i restitutionen (kun evne-leddene, ikke gulvet) | `medicalEffects.medicalRecoveryMultiplier`, `conditionModelV2.recoveryV2` |
| Medicin M2/M3 i træning: lavere trænings-skaderisiko og kortere skade | `conditionModelV2.settleTrainingDateConditionV2` |
| Medicin-bonus pr. hold: afdelingens niveau og chefens samlede styrke (`effectiveBonus("medical", …)`); hold uden afdeling = ingen effekt; sporet er live i klubben præcis når flaget er on | `medicalEffects.loadTeamMedicalBonus`, `facilityConstants.isTrackEffectLive` |

Sæsonstart (ejer 27/10, #7282): sæsonskiftet efterlader alle ryttere på et fælles startniveau (`SEASON_START_FATIGUE`), ikke nul, så spilleren selv bestemmer formen før første løb (hvile taber, normal holder, hård hæver). Se §5.2.

Konstanterne står i `CONDITION_V2_CONFIG`; målinger og kalibrering kun i `balance-internals/6984/` (hard rule 17). Tænding: S5-start på ordret ejer-go efter harnessen (`backend/scripts/dev/conditionModelV2Harness6984.mjs`).

### 5.4 Skader fra træning

| Regel | Kilde |
|---|---|
| Skaderisiko kræver **hård** intensitet OG træthed over `injuryFatigueFloor`. Alt andet giver præcis 0 | `riderCondition.js:88-91` |
| Risikoen er `injuryBaseRisk + (træthed − floor) × injuryRiskPerPoint` | `riderCondition.js:90` |
| Rullet er seeded på `(rytter, dato)`, ikke tilfældigt | `riderCondition.js:93-99` |
| Varighed: 1 til `injuryMaxDays` dage, også seeded | `riderCondition.js:96-98` |
| Skaden starter EFTER dagens session (`injured_until = tickDate + dage`) | `dailyTrainingEngine.js:454` |
| Årsagen skrives som `injury_cause = "training_overload"` | `dailyTrainingEngine.js:456` |
| **Ingen trænings-skaderisiko på en løbsdag**: `effectiveIntensity` bliver `"race"`, og `injuryRisk` kræver `"hard"` | `dailyTrainingEngine.js:360` + `riderCondition.js:89` |
| En skadet rytter får `"rest"`, ingen gevinst, og planen røres ALDRIG | `dailyTrainingEngine.js:360` |

`GET /api/training/me` beregner og udstiller `risk` pr. rytter med den **planlagte**
intensitet, så spilleren kan se risikoen før dagen køres (`backend/routes/api.js:2687-2696`).

**Målt i prod 30/8:** 69 ryttere har `injured_until >= i dag`. Kolonnen skelner ikke mellem
trænings- og løbsskader i denne optælling.

---

### 5.4b Sygdom af langvarig ekstrem træthed (#6938, **live**: `condition_model_v2` er tændt og motoren kører `s5_profiles_v3`)

Kun når `condition_model_v2` er on OG løbsmotoren kører `s5_profiles_v3` (tændt med v3 26/10, ejer 24/10). Ved aftenens afregning kan en rask rytter, der ikke blev skadet samme dag, blive syg, hvis hans træthed har været ekstrem flere afregnede dage i træk (inkl. dagens). Under en minimumsstime er risikoen 0; den stiger med stimens længde og med hvor langt over grænsen trætheden ligger, og har et loft pr. dag. Den medicinske afdeling sænker risikoen. Rullet er seedet pr. (rytter, dato). En syg rytter får `rider_condition.injury_cause = 'illness'` og er ude nogle løbsdage (samme løbsdagsakse som træningsskaden), uden evneskade. Han starter ikke og står som "Syg, startede ikke" (`race_incidents.kind = 'illness'`), og holdet får lægens besked i indbakken. Historikken læses fra `training_condition_settlements` på rytternes id'er (primærnøglen). Kode: `backend/lib/conditionIllness.js`, koblet i `dailyTrainingEngine.js`. Tal privat (hard rule 17).

## 6. Træning og løbsdage

### 6.1 Datosat tilstand, ikke en permanent regel

> **Løbsdags-UDVIKLINGEN er slukket i sæson 3 og planlagt tilbage i sæson 4.**
> `race_day_development_enabled` = **`off`**, sat **26/8 2026 kl. 22:46 dansk tid**
> (`app_config`, målt 30/8). Ejer-beslutning 26/8, `#4277`: *"Modellen er ikke god nok endnu."*
> Dette er en historisk S3-tilstand. Begge flag er målt `on` i `app_config` 28/9/2026; løbsdagsstien er aktiv i S4.

#3459 samlede oprindeligt fire ting bag ét flag. #4277 splittede dem:

| | Hvad | Flag efter #4277 | Tilstand 30/8 |
|---|---|---|---|
| D1 | Løbsdags-gaten: en racende rytter springer dagens pas over | `race_day_development_enabled` | **off** siden 26/8 |
| D2 | Løbet udvikler rytteren i etapens relevante evner | `race_day_development_enabled` | **off** siden 26/8 |
| D3 | Rekalibrerede restitutions-konstanter | `race_day_engine_enabled` | **on** siden 7/8 13:04 dansk tid |
| D4 | AI-hold kører samme `dailyTrainingEngine` som menneskehold | `race_day_engine_enabled` | **on** siden 7/8 |

De to flag er **bevidst uafhængige** og skal kunne stå i alle fire kombinationer. Netop
koblingen var fejlen: at slukke hele flagget ville have rullet træthedsmedianen tilbage fra
57 til 67 for alle spillere og frosset 137 AI-holds udvikling
(`backend/lib/raceDayDevelopmentFlag.js:1-30`).

**Hvad flag-off betyder konkret i S3:** motoren kender ikke løbskalenderen, løbsdags-lookuppet
kører slet ikke (ingen spildt query), en racende rytter kører sit **normale træningspas** den
dag, og løbstrætheden lægges oven i træningstrætheden. Det er S2-adfærd.

Tabellen nedenfor beskriver den GAMLE D2-model (`applyRaceDevelopmentTick`), som motoren ikke længere kalder (#4850 C2). Reglen der gælder når udviklingen tændes, står i §6.2; tabellen bliver stående som reference for variant B's søm:

| Regel | Konstant | Fil |
|---|---|---|
| Løbet udvikler mere end det pas det erstatter | `RACE_DEV_CONFIG.devMult` (bånd `devMultLo`–`devMultHi`, ejer-valgt 6/8) | `dailyTraining.js:52` |
| Kun løbsprofilens relevante evner udvikles | `RACE_PROFILE_ABILITY_MAP`, 9 profiltyper | `dailyTraining.js:35-45` |
| Ukendt profil → `rolling` | samme fallback som `raceFatigueLoad` | `dailyTrainingEngine.js:255` |
| Budgettet fordeles JÆVNT over de relevante evner | `perAbility = devTotal / relevant.length` | `dailyTraining.js:289` |
| En evne på sit loft springes over, og dens andel **går tabt** (omfordeles ikke) | `dailyTraining.js:296` |
| UI'ets løbsdags-badge følger UDVIKLINGS-flaget, ikke motor-flaget | `racingToday` udelades helt fra `/api/training/me` når off | `backend/routes/api.js:2606-2612` (rettet i #4375) |

### 6.2 Udbyttet på en løbsdag: etapens profil som et mellem-pas (variant A, ejer 24/9)

**Historik:** spec 6/8 sagde at det planlagte pas ikke udføres på løbsdage, men koden gjorde noget
andet. `applyRaceDevelopmentTick` beregnede løbets udbytte som *"det erstattede pas"* × `devMult`
med rytterens faktiske program som input, så en rytter på Hvile fik **nul udvikling af at køre
løb**. Ejerens dom 24/8: *"Hvis man kører løb eller træner, så kan man ikke begge dele."* Målt i
prod 24/8 (#4192): 1.520 ryttere på 103 hold stod på Hvile OG var tilmeldt et S3-løb; 30/8 stod
750 af 2.391 aktive planer (31,4 %) på Hvile. Afvigelsen var inaktiv, fordi
`race_day_development_enabled` var off i S3.

**Reglen nu (ejer 24/9, [#4850](https://github.com/NicolaiDolmer/CyclingZone/issues/4850), S1
valgt efter simuleringen i PR #5640):** planen er IKKE input. En rytter der kører en etape på en
løbsdag udvikler sig som efter et **mellem-pas** i de evner etapens profil kræver, under reglen
**maks +1 pr. evne pr. løbsdag**, og resten af fremdriften bæres videre. Oven på det gælder
**maks +1 pr. evne pr. rytter pr. dato** ([#6210](https://github.com/NicolaiDolmer/CyclingZone/issues/6210), bag flaget `ability_cap_per_date_enabled`, tændt ved S5-skiftet 25/10 sammen med Udvikling 2.0 del 1): på tværs af datoens løbsdage, alle stier (Train now, aftenens
kørsel, kalenderdags-faldet) og et holdskifte samme dato på live-stien (reserve-stien: #7084). Et klippet point bæres videre på
fremdriftsbaren til næste dato (`capTickGainsPerDate`, `dailyTrainingEngine.js`).

| Del | Mekanisme | Hvor |
|---|---|---|
| Programmet | `raceDayProgram(profileType)` = `{ focus: "race_day", intensity: RACE_DAY_YIELD_CONFIG.intensity, focusAbilities: RACE_PROFILE_ABILITY_MAP[profil] }`; ukendt profil → `rolling`; `itt_hilly` er tilføjet | `raceDayYield.js`, `dailyTraining.js` |
| Off-fokus | `RACE_DAY_YIELD_CONFIG.includeOffFocus` = true: de øvrige evner får `offFocusMult` som ved ethvert pas (S1). `false` = kun profil-evnerne (S2, fravalgt) | `raceDayYield.js`, `abilityMult` i `dailyTraining.js` |
| Udbyttet | `applyDailyTick({ ...sharedTickArgs, program: raceDayProgram(profil), hardDailyCap: 1 })`: løbsdagen arver alder, potentiale, rolle-rate, træningsscore-kobling, træner/facilitet, fremdrifts-bar og carry-over uden kopi af formlen. Ingen `devMult` (1,00) | `dailyTrainingEngine.js` (`racedToday`) |
| Hvem kørte | `race_results (result_type='stage')` ⋈ `race_stage_schedule` på `(race_id, stage_number)` hvor `game_day` = løbsdagen, scoped hold → division → sæsonens løb. IKKE `race_entry_days`: bindingen slettes når løbet er `completed`, og så fik racere før almindelig træning oven i løbet. Fejlet opslag kaster (som bindingen) | `raceDayStageLookup.js` |
| Træthed | uændret: `effectiveIntensity = "race"` giver 0 trænings-load; løbets træthed lægges af `raceRunner.applyRaceFatigue`. Ingen skaderisiko fra træning | `dailyTrainingEngine.js`, `raceFatigue.js` |
| Score og historik | `rider_training_scores`: `score: null, was_race_day: true, session: "race_day"`. `rider_ability_race_day_history.source = "race_development"` | `dailyTrainingEngine.js` |
| Variant B ([#6641](https://github.com/NicolaiDolmer/CyclingZone/issues/6641), live; kontakten fjernet 2/11) | dagens intention (#4632, grupetto → all-out) ganges sidst på løbsdagens udbytte (`applyDailyTick`s ekstra multiplikator-led, `raceDayIntentionYieldMultiplier` = `effortDevelopmentMultiplier`). Kilden er den samme som motoren kørte på: holdordren vinder, etape-rækken (`race_stage_roles.effort`) er fallback, en ordre på `normal` er ikke et valg (`raceDayIntentionYield.js`, `raceStageRoles.orderEffortByRiderForStage`). Ingen intention, AI-hold eller et fejlet opslag giver 1,0 = variant A (bit-identisk) | `dailyTrainingEngine.js`, `raceDayIntentionYield.js`, `raceRoles.js` |

**Flag:** `race_day_development_enabled` flippes direkte off → on 28/9 sammen med
`training_tick_per_race_day` (ejer-go). Motoren læser flaget uden `engineWrite`, så `beta` er off i
motoren, mens API'et evaluerer beta pr. bruger; derfor ingen mellemstation i beta. Off = uændret:
en rytter der kørte får hvile (intet tick, score-række "løb", kun restitution).

**Simuleret 24/9 (PR #5640, 300 seniorryttere, read-only):** median-udvikling fra løbsdage
0 → 0,61 point pr. sæson; ryttere med 31-60 løbsdage 1/5 → 2/11 (median/p90); +1-loftet bandt
0 % af rytter-dagene (sikkerhedsnet, ikke norm). Præcise vægte står ikke her (hard rule 17).

**Spillertekst:** `help.json` (`raceDaysPerRaceDay`, `raceDayIntensityPerRaceDayFaq`,
`raceDayAcademyPerRaceDayFaq`, `multipleStagesTrainingFaq`, `stageRaceRestDayFaq`) beskriver
reglen bag `training_tick_per_race_day`. `raceDayProfileMatchFaq` (ikke flag-gated) siger stadig
"planlagt til sæson 4" og skal skrives om i flip-PR'en.

### 6.3 Udviklingsscore B og catch-up via løb i motoren (#6950, bag to slukkede flag)

To flag, begge **slukket**, ejer-only, og begge kræver `ability_cap_per_date_enabled`. Uden dato-loftet,
uden gyldige tal i serverens miljø eller med flaget på `beta` kører motoren dagens model, bit-identisk.
Tallene står aldrig i repoet (hard rule 17).

- **`development_score_v2`** (`developmentScoreWiring.js`): dagens Udviklingsscore ER udviklingen (S22).
  Scorens udviklings-led erstatter rytter-leddet på både trænings- og løbsdage; form, træthed, kondition
  og alder indgår ikke (S29). Intensiteten tæller kun gennem scoren; passet afgør stadig, hvilke evner der
  vokser. Træneren og faciliteten tæller kun gennem scoren på træningsdage og aldrig
  på løbsdage (S13). Løbsdagens score bygges som en hård dag over etapens evner plus løbets tillæg;
  tillægget lander kun i etapens profil-evner, off-fokus-evnerne får basis-dagens udvikling (S14);
  afgørelses- og niveau-bonus (S14) og udgået rytter (S16) venter på data fra løbsmotoren. Træningsdagens tal gemmes uden bidrag (S10);
  løbsdagens tal skrives først med score-skrivningen for løbsdage.
  Indtil grundtalentet findes, oversættes potentialet til talent-leddet via en privat, rangbevarende tabel.
- **`race_day_catchup_enabled`** (`raceCatchUpWiring.js`, regler i `raceDayCatchup6950.js`): på en
  løbsdag tages træner og facilitet ud af tick'et (S13), og løbets ekstra lægges kun på etapens
  profil-evner, uden for scorekoblingen. Træningsdage røres ikke.
- **Sammen:** er begge tændt, ejer scoren løbsdagen, og catch-up giver intet ekstra oven i (ingen
  dobbelt-tælling). Med kurve B (#3564) bestemmer kurven hvor meget et point koster, og scoren er dagens
  kvalitetsled.
- **D6:** med et af flagene tændt udvikler AI-hold, bank, testkonti og hold uden manager sig ikke, også
  uden `development_v2_aging_enabled`. Frie ryttere har intet hold og trænes ikke.

### 6.4 Løbsdag = hård dag + tillæg efter rolle (#5950, tændt 1/11)

**Status: TÆNDT 1/11** (ejerens "kør" på tændingskortet). Flaget `race_day_role_yield_enabled` er `on`;
kun `on` tænder, og `beta` læses som slukket i motoren. Slå fra = sæt flaget `off` (gælder fra næste
træningskørsel). Tallene og den præcise model står aldrig i repoet (hard rule 17).

- **Forudsætning:** `race_day_development_enabled` skal være on (løbsdagen udvikler overhovedet), og
  gyldige params skal ligge i den lukkede tabel `private_config` (nøgle `race_day_role_yield_params`,
  kun dér; miljø-reserven er fjernet i #7423). Gælder både løbsdags-stien og kalenderdags-faldet.
- **Når tændt:** basis er en hård dag på etapens profil-evner, gennem samme `applyDailyTick`. Oven i
  kommer et tillæg, som er ens i alt for alle roller (D3 variant A). Rollen på etapen afgør kun, hvor
  tillægget lander: kaptajner og jæger mest i etapens afgørende evne, hjælpere mest i de bærende
  hjælpe-evner (holdarbejde altid med, S21), fri eller ukendt rolle en blanding (S17). Rollen afgøres
  som løbsmotoren gør det (etape-rækken vinder over basisrollen). Maks +1 pr. evne pr. løbsdag er
  uændret. Senior, U23 og junior ens. Træningsdage røres ikke.
- **Fallback:** flag off = intet opslag, bit-identisk med §6.2. Flag on uden gyldige params = dagens
  model + en værdi-fri advarsel, også på dato-afregningens strikte sti; kun en fejlet læsning af flag
  eller params stopper afregningen til næste sweep. Et fejlet rolle-opslag giver fri rolle for alle.
- **Underkontakt: rollen styrer også basis-dagen** (løsning A, ejer-valg 3/11, flag
  `race_day_role_base_day_enabled`, **off**; kun `on` tænder, `beta` = off). Læses kun når
  hovedflaget er on og params er gyldige. Når tændt: kaptajner og jæger uændret; hjælpere får basis-dagen
  i de bærende hjælpe-evner, og etapens afgørende evne får hverken basis eller tillæg (undtagen
  holdtempo, hvor den selv er en hjælpe-evne); fri eller ukendt rolle får gennemsnittet af de to
  basis-dage, evne for evne. Det samlede udbytte er det samme for alle roller. Off = modellen ovenfor,
  bit-identisk. En fejlet læsning af underkontakten kaster på dato-afregningens strikte sti, ellers off.
  Hjælpe-evnerne under underkontakten indeholder ikke tempo (ejer 4/11 + 20/11: tempo er evnen til
  mellemlange stigninger, ikke til at føre feltet); en hjælper får kun tempo, når etapen selv træner det.
  Hovedflagets fordeling med underkontakten slukket er uændret.
- **Under Udviklingsscore B (#7584):** tillægget regnes pr. evne i tick'ets faktiske enhed, også for
  off-fokus-evnerne (lederskab, aggression, hjælperens støtte-evner), så det stadig er ens i alt for
  alle roller. Med scoren slukket er regningen uændret.
- **Kode:** `raceDayRoleYield5950.js`, kaldt fra `dailyTrainingEngine.js` (`withRaceDayRoleYield`).

---

## 7. Hvad træneren og faciliteten påvirker

Begge er live: `facilities_enabled` = **on** siden 6/7 (`app_config`, målt 30/8).

De to led har bevidst forskellig semantik og ganges hver for sig ind i den daglige delta:

| Led | Hvad det er | Varierer med | Fil |
|---|---|---|---|
| `facilityTrainingMultiplier` | **magnitude**: `1 + effectiveBonus("training", tier, staff)`. Præcis den procent Klub-fladen viser | facilitets-tier og chefens samlede kvalitet - **ens for hele truppen** | `staffTrainingBonus.js:30-33` |
| `staffTrainingBonus` | **specialisering**: chefens dimension × niveau matchet mod den konkrete evne og rytterens niveaubånd (u23/senior) | **pr. rytter og pr. evne** | `staffTrainingBonus.js:54-66` |

Tre invarianter, alle bevist i test (`staffTrainingBonus.js:11-16`):

1. **Nul regression:** `staff == null` ELLER facilitets-tier 0/null → præcis 1,0.
2. **Træning straffer aldrig.** Kun en ægte specialiserings-fordel løfter; en miss giver
   præcis 1,0, aldrig under. En chef gør en rytter bedre eller neutral, aldrig værre.
   (`Math.max(0, match − 1)`.)
3. **Bonussen kan aldrig udvide et loft.** Den skalerer kun deltaen; cap-løkken klipper stadig
   ved `ability_caps`.

Rytterens niveaubånd afgøres af `riderLevelBand({ is_academy, age })`
(`dailyTrainingEngine.js:409`). Akademi-ryttere adskiller sig herefter KUN ved
`youthMultiplier(alder)`, som `dailyAbilityDelta` allerede ganger ind - alle andre
akademi-specifikke knapper er fjernet (#3709 trin 5, se §2.2).

Kalibrerings-konstanterne (`STAFF_TRAINING_BONUS_CONFIG.k`, `facilityScale` pr. tier) står i
`staffTrainingBonus.js:39-42` og er markeret som konservative startværdier der skulle
kalibreres i Task 8.

---

## 8. Hvad der IKKE er fastlagt - kræver ejer-beslutning

Hver post er ÉN ting der mangler at blive afgjort. Ingen af dem må gættes på plads i kode.

| # | Spørgsmålet | Hvorfor det er åbent |
|---|---|---|
| 1 | ~~Hvad skal bestemme en rytters udbytte på en løbsdag, når planen ikke længere må være input?~~ **Afgjort 24/9 (variant A, #4850):** etapens profil som et mellem-pas, maks +1 pr. evne pr. løbsdag, planen er ikke input. Se §6.2. **Stadig åbent:** variant B, intentionen (grupetto → all-out, #4632) som modifikator ovenpå, når v4 tændes | §6.2, #4850, #4632 |
| 2 | **Skal restitutionen have sit eget tidspunkt i døgnet, adskilt fra trænings-tick'et?** I dag er der ét tick, og et manager-klik kl. 08 bruger døgnets eneste restitution før etaperne kl. 11-19 | #3461. **Retning valgt 29/9:** træthed/form opdateres én gang pr. dato ved aftenopgørelsen (#5928), og træningen regnes fra datoens starttilstand, så et tidligt tryk ikke kan bruge restitutionen før etaperne |
| 3 | **Skal `aiRecoverySweep.js` slettes?** Den er en garanteret no-op så længe `race_day_engine_enabled` er on, men står stadig i cron og forbruger et 5-minutters slot | `aiRecoverySweep.js:144-154` lover sletning "i en opfølgnings-PR efter 23/8-verifikation". Sletningen kræver en beslutning om hvorvidt `race_day_engine_enabled` nogensinde skal kunne slukkes igen |
| 4 | **Hvad er den rigtige måldistribution for træthed, og gælder den hele bestanden eller kun menneskehold?** Målt 30/8: hele bestandens median er 41, mens D3 blev kalibreret mod en menneske-median på 57 i 40-60-båndet | §5.3. Uden en besluttet definition kan ingen vagt måle om D3 stadig holder |
| 5 | **Skal 31 % af alle aktive planer stå på Hvile?** Tallet kan være et rationelt spillervalg (friske ryttere bliver udtaget) eller et symptom på at træning ikke betaler sig nok | §3, målt 30/8. Kræver en ejer-udmelding om hvad den ønskede fordeling er, før nogen kan kalde tallet forkert |
| 6 | **Skal `slotsPerSeason` slettes?** Den er inert (`unlimitedSlots: true`) men står stadig i konfigurationen. `hardDailyCap` er IKKE længere død kode: løbsdags-aksen sender +1 pr. evne pr. løbsdag (#4801), og løbs-grenen sender den altid (#4850 C2), se §2.2 | `training.js:20-24`. Død kode eller planlagt genbrug er ikke afgjort for `slotsPerSeason` |
| 7 | **Er `STAFF_TRAINING_BONUS_CONFIG` nogensinde blevet kalibreret?** Konstanterne er selv-markeret som "konservative start-værdier; Task 8 kalibrerer dem mod scorecardet" | `staffTrainingBonus.js:35-42`. Jeg har ikke fundet evidens for at Task 8 er kørt. **Ikke verificeret negativt** - det kan findes et sted jeg ikke har set |

**Ikke undersøgt inden for tidsbudgettet** (og derfor hverken bekræftet eller afvist her):
peak-planner-stien (`peak_planner_enabled` = on siden 21/7, `POST /api/peak-plans/:id/accept-training`
skriver ind i `training_week_plans`), akademi-graduering, og trænings-UI'ets egen visning i
`TrainingPage.jsx` / `RiderTrainingTab.jsx` ud over de felter API'et leverer.

---

## 9. Kommende ændringer (åbne PR'er 30/8)

Begge er **OPEN**, ikke merged. Beskrivelsen ovenfor er `main`.

| PR | Titel | Hvad den flytter i træningen |
|---|---|---|
| [#4421](https://github.com/NicolaiDolmer/CyclingZone/pull/4421) | `feat(economy): vaerdier opdateres soendag kl. 06 i eget job, ikke ved manuel traening (#4419)` | Rører `backend/lib/trainingSweep.js` og `backend/routes/api.js`. Flytter værdi-genberegningen ud af trænings-sweepen og manager-klikket til et selvstændigt søndagsjob (`sundayValueSweep.js`). §1.1 punkt 3 ændrer sig, når den merges |
| [#4422](https://github.com/NicolaiDolmer/CyclingZone/pull/4422) | `fix(race): skadet rytter registreres som ikke-startende i stedet for bare at forsvinde (#4418)` | Rører `raceRunner.js`, `raceIncidents.js`, `riderEligibility.js`. Ændrer **ikke** trænings-motoren, men ændrer hvad en skade betyder for løbssiden. §5.4's skade-model er stadig kilden til skaden |

---

## 10. Hvad området historisk har lavet af fejl

Alle med postmortem i `.claude/learnings/` eller audit i `docs/audits/`.

| Dato | Fejl | Rod-årsag | Lære |
|---|---|---|---|
| 5/7 | Trænings-kalibreringsgaten validerede ikke det system der kørte i prod (manglende `potentiale`-param, 28 sim-dage mod ~60 reelle, intet akademi-segment) | Harnesset kaldte `applyDailyTick` med en anden kontrakt end motoren | En gate der ikke spejler produktionsstien er ikke en gate. `2026-07-05-daily-training-season-length-unbounded.md` |
| 15/7 | Akademi-ryttere udviklede sig næsten ikke midt i sæsonen | `dailyTrainingEngine` sendte SÆSON-loftet som `caps` i stedet for livstidsloftet. `gap` faldt fra ~17,9 til ~2,0 og dagsraten kollapsede ~9x | Issue-tekstens egen diagnose (pulje-udtømning) var forkert. Verificér rod-årsagen selv. `2026-07-15-academy-training-rate-collapse.md` |
| 16/7 | Holdets ugerytme overtrumfede rytterens egen indstilling; en spiller mistede hele sit hold til hård træning | `resolveDayIntensity` rangerede rytme over individuel plan ubetinget | Individuel indstilling vinder over rutine. `2026-07-16-training-routine-overrode-individual-setting.md` |
| 3/8 | 61 % af AI-rytterne sad fast på træthed 100 | `is_ai=false`-filteret blev arvet fra bestyrelses-notifikationer ind i en ren fysiologisk mekanik | En diskriminator der er rigtig ét sted er ikke automatisk rigtig et andet. `2026-08-03-ai-rider-recovery-filter.md` |
| 3/8 | Trænings-fladens "Begrænset"-label modsagde rytterens viste potentiale | `focusTrainability` brugte en model der var konsolideret væk 15/7, og kendte kun `primary_type` | UI-labels der genimplementerer motorlogik divergerer. `2026-08-03-training-trainability-legacy-model.md` |
| 11/8 | 117 ryttere trænede et fokus hvor ALLE evner stod på loftet; 741 med mindst én død evne; 110 af 197 spillerhold ramt | Fladen aggregerede fokusset til ét tal, så en død evne var usynlig. Tre spillere måtte rapportere det, og det havde stået i ugevis | Fejlen var ikke at loftet fandtes, men at ingen MÅLTE det. Vagten `trainingSlotHealthWatch.js` blev bygget som svar (`backend/cron.js:1600`) |
| 14/8 | 623 planer (13,6 %) stod på fokus + hvile og blev ignoreret hver dag | Fokus og intensitet blev præsenteret som frie akser, hvoraf en tredjedel af kombinationerne var meningsløse | Modellen blev vendt om til dagstype-før-session (#3762) |
| 24/8 | En rytter på Hvile får nul udvikling af at køre løb | Planen er stadig input på en løbsdag, i modstrid med spec 6/8 og ejerens dom | Åben, se §6.2 og §8 punkt 1 |
| 30/8 | En kadence-omlægning ramte ikke alle kaldesteder | (postmortem i PR #4421: `.claude/learnings/2026-08-30-kadence-omlaegning-ramte-ikke-alle-kaldesteder.md`) | Endnu ikke merged; læs den når PR'en lander |

**Mønsteret på tværs:** seks af de ni er *stille* fejl. Systemet kørte, skrev rækker og
returnerede 200, mens det gjorde noget andet end det designet sagde. Kun to blev fundet af en
vagt; resten blev fundet af spillere eller ved en tilfældig gennemlæsning. Det er samme hul
som `PROGRESSION_RULES.md` §8 beskriver: der er **ingen tilbagevendende måling mod prod** af
trænings-motorens output, i modsætning til kalenderens
`.github/workflows/calendar-invariant-audit.yml`. Den eneste daglige vagt i området er
`trainingSlotHealthWatch`, og den måler ét symptom (døde fokus-slots), ikke motoren.

---

## 11. Kildedokumenter og kode

**Læs FØRST, altid:**
- [`PROGRESSION_RULES.md`](PROGRESSION_RULES.md) - lofter, potentiale, rolleklasser, rating.
  Træningen forbruger dem; den definerer dem ikke.
- `docs/audits/2026-08-24-4192-traening-beslutningsliste.md` - 38 beslutninger fra de tre
  design-specs, hver med bygget-status verificeret mod kode og prod 24/8. **Kilden til hvad
  der er BYGGET.** Duplikér den ikke.

**Design-specs (hensigt, ikke facit):**
- `docs/superpowers/specs/2026-08-06-loebsdags-model-design.md` - løbsdags-modellen (D1-D4)
- `docs/superpowers/specs/2026-08-14-3659-rytterudvikling-og-traening-design.md` - dagstyper,
  rolleklasser, ejer-beslutningerne 14/8

**Kode (verificér altid mod denne, aldrig mod en spec alene):**

| Fil | Ansvar |
|---|---|
| `backend/lib/trainingSweep.js` | assistent-sweepen, kl. 22-vinduet, søndags-pipelinen |
| `backend/lib/dailyTrainingEngine.js` | orkestratoren: ét hold, én dag, alle writes |
| `backend/lib/dailyTraining.js` | ren matematik: delta pr. evne, de to tick-typer |
| `backend/lib/trainingDayTypes.js` | dagstype-stigen, session→intensitet, migrations-reglen |
| `backend/lib/training.js` | fokus→evner, `resolveDayIntensity`, ugeplan-validering, slots |
| `backend/lib/riderCondition.js` | træthed, form, konditions-multiplikator, skader |
| `backend/lib/raceFatigue.js` | løbets trætheds-belastning og Grand Tour-hviledage |
| `backend/lib/staffTrainingBonus.js` | træner-specialisering + facilitets-magnitude |
| `backend/lib/seasonFatigueReset.js` · `seasonFormReset.js` | sæsonskiftets nulstillinger |
| `backend/lib/trainingSlotHealth.js` · `trainingSlotHealthWatch.js` | den eneste daglige vagt |
| `backend/lib/dailyTrainingFlag.js` · `raceDayEngineFlag.js` · `raceDayDevelopmentFlag.js` | de tre flag |
| `backend/routes/api.js:2591-3070` | `/api/training/*` |
| `frontend/src/pages/TrainingPage.jsx` · `frontend/src/components/rider/profile/RiderTrainingTab.jsx` | fladerne |

**Tests der håndhæver reglerne** (required CI-check `backend-tests`):
`dailyTraining.test.js` · `dailyTrainingEngine.test.js` · `trainingSweep.test.js` ·
`trainingDayTypes.test.js` · `riderCondition.test.js` · `training.test.js` ·
`staffTrainingBonus.test.js` · `seasonFatigueReset.test.js` · `aiRecoverySweep.test.js` ·
`trainingSlotHealth.test.js` · `apiTrainingMeRaceDay.routes.test.js` ·
`frontend/…/TrainingPage.raceDay.test.js`

---

## 12. Ejerens retning for træningen (Discord 2/9 2026)

> **Status: retning, ikke spec.** Ejeren skrev det åbent til spillerne i #dansk-strategi 2/9 kl. 12:20-13:20
> (dansk tid) som svar på "hvad mangler I i træningen?". Alt her er hensigt der endnu ikke er bygget,
> og intet af det ændrer §1-§7 før en PR gør det. Hvert punkt har et issue; issuet er stedet
> beslutninger træffes. Spillerne har fået en engelsk udgave i #the-roadbook
> (`docs/discord/2026-09-02-roadbook-traening-en.md`). Wireframes ejeren kan sende med:
> `docs/design/wireframes-training-2026-09-02/`.

### 12.1 De fire principper ejeren slog fast

| # | Princip | Ejerens ord (ordret) | Konsekvens for design |
|---|---|---|---|
| A | **Lofter skal føles fraværende; hastighed er begrænsningen** | "Jo yngre din rytter er, jo bedre træner han. Jo længere fra rytterens 'max' i sin evne han er, jo bedre træner han. Jo lavere evnen er, jo hurtigere træner rytteren." · "Begrænsninger er tiltænkt - Hårde (låste) begrænsninger er ikke." | Bund-lofter (det hårde sikkerhedsnet ved dobbelt svaghed) hæves eller blødgøres; GC-rytterens punch-loft hæves. [#4634](https://github.com/NicolaiDolmer/CyclingZone/issues/4634). Matcher `PROGRESSION_RULES.md`: raten er det væsentlige, loftet det uvæsentlige |
| B | **Flere valg, ikke håndholdt omfordeling** | "Umiddelbart er det ikke planlagt at jeg vil 'håndholde' spillerne på den måde, fordi så synes jeg faktisk, at man gør valget af træning mindre vigtig ... Jeg vil hellere give langt flere muligheder for spilleren, selv at undgå at det sker i første omgang." | Spildt træning på en evne på loftet løses ved at splitte pakker og give flere sessioner, ALDRIG ved at motoren flytter udbyttet til en anden evne. Afviser den "overflow"-løsning tre spillere foreslog samme dag. Første split: punch og climbing, [#4631](https://github.com/NicolaiDolmer/CyclingZone/issues/4631) (refs #3705) - **bygget, se §3.1** (afventer ejerens go før merge) |
| C | **Program i stedet for dagligt klik** | "Jeg regner med, at vi på sigt går over mod, at man laver et 'træningsprogram' i stedet for at man behøver at ændre træningen hver eneste dag." · "Indenfor en månedstid, cirka." (om ugeplan med session pr. dag) | Ugeplanen bærer en SESSION pr. ugedag (ikke intensitet, som §4 beskriver i dag), og et program er en navngivet 7-dages skabelon. 10-25 default-programmer ("Sprinter", "Bakkerytter", "Brostensrytter"...). [#4629](https://github.com/NicolaiDolmer/CyclingZone/issues/4629) (lukker #4116). Egne programmer + deling i en community-workshop: [#4630](https://github.com/NicolaiDolmer/CyclingZone/issues/4630) |
| D | **Løb ELLER træning er dagens ene valg; inde i løbet vælger man hvor dybt man går** | "Fordi du vælger jo træning eller løb. Det er 1 valg. Og inde i løbet tror jeg det giver sig selv - Jeg har bjergdag og vil gerne angribe .. Eller 'jeg har flad etape idag og vil slappe af med min kaptajn'." | Ejerens skitse til dagens valg: Hvile · Træning (aktiv restitution / let-teknisk / mellem / hård) · Løb (grupetto / stille og roligt / normal / arbejd-angrib-udbrud / voldsom aggressivitet). Det er retningen for §8 punkt 1. [#4632](https://github.com/NicolaiDolmer/CyclingZone/issues/4632) (refs #3459, #4192) |

### 12.2 Øvrige tilsagn samme dag

| Tilsagn | Ejerens ord | Issue |
|---|---|---|
| Formtræning for alle, ikke kun ældre ryttere | "Det tænker jeg kommer for alle (Y)" | [#4633](https://github.com/NicolaiDolmer/CyclingZone/issues/4633) (refs #3763, #4271) |
| Evner skal kunne trænes i flere pakker | "Også noget jeg arbejder på kommer med ind i spillet (Y)" | noteret i #3705 |
| Assistenten foreslår træning, spilleren accepterer alle/udvalgte/kun ryttere uden plan | ejer-direktiv 31/8 (#feedback-from-dolmer) | [#4522](https://github.com/NicolaiDolmer/CyclingZone/issues/4522) (eksisterede) |
| 25 %-bonussen for selv at klikke "Træn i dag" forsvinder en dag | "Jeg forventer at de 25% ekstra træning ved selv at trykke på knappen, en dag bliver slettet af spillet." (#løse-informationer 26/8) | ingen dato, ingen issue. `DAILY_TRAINING_CONFIG.bonusMult` i §1 er derfor en midlertidig mekanik |

### 12.3 Hvad spillerne bad om (samme tråd), og hvad ejeren svarede

| Ønske | Fra | Ejerens svar |
|---|---|---|
| Formtræning for ryttere der ikke jager evner | thelamba | kommer for alle (12.2) |
| Færdigheder i flere pakker | thelamba | arbejdes på (12.2) |
| Overskydende træning flyder over i andre evner når én er på loftet | thelamba, knud_r_flink | **afvist**, princip B |
| Træn en ryttertype (alle relevante evner på én gang) i stedet for et sæt evner | egomadsen, knud_r_flink, robsteren | imødekommes af default-programmer navngivet efter typen (princip C), ikke af en ny fokus-akse |
| Ugeplan med komplet session pr. dag, ikke kun intensitet | egomadsen, friisisch | ja, ca. en måned (princip C) |
| De gamle tre intensitetsniveauer tilbage | robsteren | "på vej mod" flere valg, både i træning og i løbet (princip D) |
| Blødt loft: træn videre over loftet, bare 10x langsommere | robsteren | findes allerede i princippet; de hårde net er det der skal væk (princip A) |

**Hvad dette afsnit IKKE ændrer:** kadencen (§1), tick-rækkefølgen (§2), dagstype-stigen (§3),
ugerytmens prioritet (§4), restitution/form/skader (§5), løbsdags-flaget (§6), træner/facilitet (§7).
Når et af issuerne merges, flyttes indholdet ind i det relevante afsnit, og rækken her slettes.

---

## 13. Ejerens beslutninger 6/9: træning pr. løbsdag (retning, ikke bygget)

> **Status: låste beslutninger fra design-session 6/9 2026 (Claude Code, ét spørgsmål ad gangen). Intet af det er bygget; §1-§7 gælder indtil en PR ændrer dem. Mål: sæson 4 (fra 28/9), ikke midt i S3. Genåbn dem ikke.**

> **Træningsscore-delen (beslutning 4-6) er delvist leveret:** PR #5261 (merget 15/9) bygger scoren bag et beta-flag — synlig for admin og beta-testere. Flip til `on` for alle spillere er ejer-only.

**Ejerens udgangspunkt (ordret):** *"Jeg vil gerne begynde at designe spillet mod, at man træner på en løbsdag i stedet for hver irl dag. Så er det også nemmere at finde ud, om en rytter kører et løb eller træner den enkelte dag. Jeg vil også gerne have designet vores system til træningsscoren."*

| # | Beslutning | Ejerens ord | Konsekvens |
|---|---|---|---|
| 1 | **Tick-enheden er løbsdagen (`game_day`), og alle divisioner har SAMME antal løbsdage pr. sæson** | *"Det skal være samme antal dage ind i spillet. Men divisionerne behøves ikke nødvendigvis at køre lige mange løb. Altså det kan sagtens være, at divisionerne der er lidt lavere, de bare får flere muligheder for at træne."* | Kalenderpakkeren fylder et fast antal løbsdage (fx 3 pr. kalenderdag) i alle divisioner; løbsdage uden løb er rene træningsdage. En rytter enten kører løb eller træner på hver løbsdag (§6.2-afvigelsen forsvinder strukturelt). Restitutionen får sin plads efter hver løbsdag (#3461). Rater rekalibreres så en sæsons samlede udvikling ikke stiger med antallet af ticks; "+1 pr. evne pr. dag" (#4801) betyder pr. løbsdag |
| 2 | **"Træn i dag"-knappen og 25 %-bonussen fjernes** · **ÆNDRET 29/9:** bonussen forbliver fjernet, men knappen kommer tilbage som tidsuafhængig "Træn nu" (samme resultat som automatisk afregning, dagen afgøres i begge retninger). **ÆNDRET 16/11 (#7741):** en separat, slukket kontakt giver en lille bonus, kun ved spillerens eget tryk. Se [`2026-09-29-traen-nu-og-prognose-design.md`](superpowers/specs/2026-09-29-traen-nu-og-prognose-design.md) | valgt 6/9 (anbefaling: fjern begge); revideret af ejeren 29/9 efter forumtråd | Programmet kører af sig selv når løbsdagen lukker. Ingen fordel af at logge ind ofte. `DAILY_TRAINING_CONFIG.bonusMult` og `POST /api/training/run-today` udgår sammen med omlægningen; spillerens arbejde er program, dagens override og løbsdagens intention |
| 3 | **Løbsdagens intention vælges i holdudtagelsen pr. etape, sammen med rolle og taktik; standard = Normal** | valgt 6/9 (anbefaling) | Træningssiden viser intentionen read-only ("Race: attack") med link til etapen. Én kilde, tre forbrugere: løbsmotor, træthed, udvikling. Lukker #4632 punkt 1. **`race_entries` har ingen intentions-kolonne i dag** (kolonner: `race_id, rider_id, team_id, is_auto_filled, created_at, race_role, binding_span`), så det er migration + API-kontrakt + holdudtagelses-UI, ikke en aflæsning |
| 4 | **Træningsscoren måler PASSETS KVALITET (1-99), ikke udbyttet** | *"Tættest på 1 - Men det skal også være alt efter hvor hurtigt/godt han udvikler sig. Sådan store talenter har bedre score, end nær så gode talenter. Derudover skal det også stige, hvis man har bedre træner, hvis man har bedre akademi mv. Altså underforstået, fordi man træner bedre."* | Score = f(potentiale, alder, session/intensitet, form/træthed, fokus-match, træner, faciliteter/akademi), og udviklingen udledes AF scoren. Bekræfter #3564 beslutning 5 og vender kausalretningen om: i dag er `tickResult.score` summen af de deltaer motoren allerede har beregnet (`dailyTraining.js:214, 233`). Scoren må IKKE være cap-afhængig som i dag (`dailyTraining.js:118-119`), hvor en rytter med fokus-evner på loftet får 0 efter et perfekt pas. Udbyttet pr. evne vises fortsat som +point på udviklingsfanen |
| 5 | **Scoren ses KUN af rytterens egen manager og er ÆRLIG fra dag ét** | valgt 6/9 | RLS som i dag (`training_day_runs_select`-mønsteret: kun holdets ejer kan læse). **#3564 beslutning C frafalder** - ingen støj-gate, ingen "median ≥14 dage før potentialet kan aflæses". Accepteret pris: køb-træn-sælg bliver et scouting-loop. Markedsværdi og fremmede ryttere røres ikke, så #2798-sidekanalen er uændret |
| 6 | **Visning: kolonne på listen, kort på profilen** | valgt 6/9 | (a) Kolonne "Score" på træningssidens rytterliste: dagens tal + de sidste 7 løbsdage som lille monokrom sparkline (`docs/design/TASTE.md:40`, fork 5), sortérbar. (b) Kort på rytterprofilens træningsfane: dagens tal stort, gennemsnit + bedste over 30 løbsdage, kurve, én linje "hvad trækker op/ned". Kortet **erstatter** den nuværende 30-dages-boks (`RiderTrainingTab.jsx:367-398`: trænede dage/gennembrud/skarpe dage). Løbsdage viser "løb", ikke et tal; kurven har hul |

**Arkitekt-beslutninger (Claude, ikke ejeren, må udfordres):** ét tal pr. rytter pr. løbsdag, ikke pr. evne · egen tabel rytter × løbsdag (fx `rider_training_scores`) i stedet for report-JSON · støj-seed nøgles på løbsdagen, ikke på datoen (`dailyTraining.js:200` bruger i dag kalenderdatoen) · scoren driver udvikling + assistentens forslag, men IKKE AI-holdenes træning og IKKE værdi/løn i første omgang (værdi-koblingen hører til #3564 trin 4).

### 13.1 Parkeret 6/9 (genåbnes senere, ikke afgjort)

| Punkt | Ejerens ord / status |
|---|---|
| Programmets rytme når dagen er en løbsdag: 7-løbsdages-cyklus eller den rigtige uge med 3 slots | *"Det virker ikke som om noget af det der det rammer rigtigt for mig."* Ingen af de to varianter valgt |
| Træningssidens layout | **Afgjort for MOBIL 18/9 — se nedenfor. Desktop-fladen er stadig åben.** |

**Mobilstandarden for træning (ejer-valg 18/9, låst — genåbn ikke):** telefonen viser
`docs/design/mockups-training-mobile-2026-09-18/m2-table.html` (mockup 2, tabel). Rækker er ryttere,
**kolonner er dagens løbsdage** i kronologisk orden; den rytter man trykker på får sit fulde kort ÉN gang
under tabellen. Programmet står som et gitter på 7 ugedage × N løbsdage, faner er I dag / Program /
Udvikling / Historik, og der er én gold primary. Ejeren svarede samtidig ja til at **mobil har sit eget
udvalg af tal** (form, træthed, fokus, alder og fremgang ligger i kortet ét tryk væk; intet tal forsvinder
helt), og at **"Gruppér efter type" fjernes på mobil** og bliver stående på desktop.

Formen er tegnet efter realisme-reglen: enheden er løbsdagen, rytteren kører ét løb **eller** træner.
To ting er bevidst holdt adskilt her: **kalenderens tæthed** og **træningens tick-model**.
Kalendertætheden ER ejer-låst pr. division (`backend/lib/calendarTierCaps.js`, `TIER_DENSITY` = 5/4/3/3
**etaper** pr. kalenderdag for division 1-4). Tætheden er ikke løbsdags-aksen: siden #5267 (ejer-valg 20/9)
bærer hver kalenderdato 5 løbsdage (`game_day`) i alle divisioner, og de løbsdage der ikke har en etape er
rene træningsdage (§13.3b). **Træningens** tick pr. løbsdag (`training_tick_per_race_day`) er derimod OFF i
prod, og antallet af løbsdags-kolonner følger kalenderens løbsdage pr. dato. Kolonne-modellen er derfor
skrevet til at bære **1-5** løbsdage:
flag OFF giver præcis én kolonne, "I dag" (løb eller dagens session), i nøjagtig samme tabelform, og
fladen viser **aldrig** et hårdkodet sæson-tal. Modellen ligger i `frontend/src/lib/trainingMobileModel.ts`
(unit-testet), visningen i `frontend/src/components/training/mobile/`. Designbeslutningen står også i
`docs/design/PAGE_TEMPLATES.md` (T2's undtagelse) og `docs/design/TASTE.md` (P10).

"På loftet"-chippen er **beholdt som i dag** og ligger i ét udtryk i rytterkortets evne-chips, så den kan
fjernes i én rettelse når loft-modellen ændres efter S4 (#5351).

**Udrulning (ejer 19/9):** mobil-tabellen ligger bag stadie-flaget `training_mobile_table`, oprettet i stadie
**beta** af `database/2026-09-19-3643-training-mobile-table-flag.sql`. Ejerens ord: *"Jeg vil have det kun live
for beta testere i starten, sådan at vi kan snakke om det og tilpasse, hvor vi derefter gør den bedre og bedre
løbende"*. Beta-testere ser den nye flade; alle andre ser den mobil-visning der står i prod i dag (#5124's
D-047-gren, bevaret i `TrainingPage.jsx`), og desktop er uberørt i begge stadier. Flaget evalueres server-side
i `GET /api/training/me` (`backend/lib/trainingMobileTableFlag.js`) og sendes som en bar boolean. Den gamle
gren slettes først den dag flaget går til `on`.

### 13.2 Åbne punkter (ikke stillet endnu, ét ad gangen)

Løbsdagens rytme i rigtig tid (antal pr. kalenderdag, klokkeslæt, hvornår tick'et lukker) · hvad der kan nå sæson 4 · om en løbsdag med løb også får en score på samme skala · off-season-hullet mellem to sæsoner · økonomi pr. kalenderdag mod udvikling pr. løbsdag · sweep-kapacitet (ca. 3x writes pr. døgn) · ops-vagter kalibreret pr. kalenderdag · skadesvarighed i løbsdage eller kalenderdage · historikkens akse · rytter solgt mellem divisioner midt i sæsonen · Grand Tour-hviledage · hvad der sker med eksisterende `training_day_runs` uden `game_day`.

**#4848 (B5) har givet tre af punkterne et defineret svar** — off-season-hullet, ops-vagterne og peak-plannerens konsistens-signal — og dokumenteret økonomi-aksens status quo. Se §13.4. Økonomi-aksen er stadig **åben for ejeren**: status quo er beskrevet, ikke valgt.

### 13.3 Ejerens beslutninger 15/9 (design-session, 8 kort ét ad gangen; låste, genåbn ikke)

Grundlag: før/efter-billede + fakta-ark med prod-tal (kilde: [#4850, kommentar 15/9](https://github.com/NicolaiDolmer/CyclingZone/issues/4850)). Ændrer §13's beslutning 1-2 på disse punkter:

| # | Beslutning | Konsekvens |
|---|---|---|
| 1 | **Løbsdagen er tick-enheden** (bekræftet mod billedet) | uændret fra 6/9 |
| 2 | **140 løbsdage pr. sæson i alle divisioner**, ikke 80. Antal LØB pr. division er urørt ("jeg vil ikke have at dette laver om i løbskalenderen") | `SEASON_RACE_DAY_TARGET[4] = 140` (= 28 løbsdatoer × D1's 5 slots); ekstra løbsdage er rene træningsdage. Deleren i `trainingRaceDayTick.js` kalibreres til 140 (siden #6711 forankret i 5 løbsdage pr. dato, se §13.3c). Skrivetryk ≈ 5× → gate G6 er krav før flip |
| 3 | **Dagens træning kører samlet** (alle dagens løbsdage i ÉN sweep efter dagens sidste finalization) **+ frivillig knap "Kør dagens træning nu" uden bonus** | 25 %-bonussen fjernes stadig (beslutning 2, 6/9). Knappen giver ingen fordel, kun utålmodighed (16/11, #7741: undtagen den separate, slukkede Træn nu-bonus, kun ved eget tryk) |
| 4 | **Tidligst kl. 20 dansk tid** (målt: aktive spillerdage/time kl. 16 = 218, 17-20 ≈ 185-199, 21 = 127) | Træningsrapport i indbakken kl. 20 = dagens øjeblik |
| 5 | **U23-kalenderen (#4620) bygges MED i S4-cutover**; én løbsdags-akse pr. trup (senior/U23/junior), samme 140-mål | #4620 ind i Bane 1. Risiko flagget (13 dage, nul buffer) |
| 6 | Formtræning = (b), besluttet 14/9 i #4633 | Åbnere #5238 først |
| 7 | **Skadesvarighed i løbsdage. Præciseret af ejeren 21/9: 5-25 løbsdage i S4** | Det eksisterende skadesrul N skaleres med sæsonens løbsdagsakse divideret med antal løbsdatoer, læst fra `SEASON_RACE_DAY_TARGET` og `SEASON_RACE_DAYS_DEFAULT`. Ingen hardkodet faktor. Ejer-valg 22/9: dagens træning er allerede gennemført ved skaden; de næste N gange aksens tæthed træningsticks mistes. Slutdagen er start + varighed (inklusiv), ikke start + varighed - 1. UI tæller også den aktuelle skadedag med og viser "ca. <dato>". Flag off beholder kalenderdage bit-identisk. **Præciseret i #9339 (A2, ejer-beslutninger 8/12 og 9/12):** tallet skrives, når en løbsdag er afregnet, og den løbsdag tælles ikke med. Den aktuelle skadedag er da den næste, så tallet er slutdag − sidst afregnede løbsdag (`injuryRaceDaysAfterRun`). 0 = rask fra næste løbsdag, og løbsdagsmærket skjules. Udtagelsen følger stadig datoen (`injured_until`), så rytteren kan være spærret og stå som skadet dér resten af datoen. Ejerens ord 15/9 var "Løbsdage"; "samme antal ticks" var konsekvenstekst og er afløst. |
| 8 | **Program pr. løbsdag**: 7 ugedage × 5 løbsdage = 35 celler (ejeren afviste "én session pr. ugedag gælder alle løbsdage" efter at have set billedet) | Arkitekt-valg (må udfordres): ugedagens session udfylder alle 5 slots som default, spilleren overstyrer enkelte; migration af `training_week_plans` (27 hold har data) |

Løser fra §13.2: løbsdagens rytme i rigtig tid (5 pr. kalenderdag, samlet lukning ≥ kl. 20), sweep-kapacitet (én sweep/dag), skadesvarighed (løbsdage). PR #5205 (fundamentet, flag off) merget 15/9.

**Beslutning 8's forudsætning er indfriet i kalenderen (#5267, ejer-valg 20/9).** De 35 celler kræver at HVER kalenderdato faktisk bærer 5 løbsdage på aksen (`game_day`-slots, også dem uden etape; tætheden 5/4/3/3 tæller etaper, ikke løbsdage). Det gør den nu i alle fire divisioner: pakkeren fordeler de tomme løbsdage jævnt i stedet for at lægge dem i de få huller hvor intet løb kører. Reglen og prisen står i [`docs/CALENDAR_RULES.md` §1d/§1e-b](CALENDAR_RULES.md). De to ting sweepen skulle kunne for at udnytte det (drives af løbsdags-aksen, og et rytter-filter på `race_entry_days` i stedet for `race_results`) er bygget i B4 (#4847, rettet 20/9), se §13.3b. Kanterne ved sæsonens første og sidste løbsdato er lukket bag flaget (#4846, 24/9), så hver division tikker præcis 140 løbsdage; se §13.3b.

### 13.3b Ejerens realisme-regel 18/9 (låst princip; genåbn ikke)

**Ude af feltet (#7692):** en rytter er kun bundet, så længe han er i løbet. Mangler han i seneste etapes startfelt (`entrant_snapshot`), er han ude, også uden en udgåelse. Hans udgangsdag er den sidste etape med et resultat, og fra dagen efter følger han sit program igen. Mangler beviset, eller er det ulæseligt, bevares bindingen. Reglen rører kun træningen, ikke løbet.

Ejeren formulerede 18/9 aften den regel al løbsdags-mekanik skal måles mod. Fuld tekst: [#5267, kommentar 18/9](https://github.com/NicolaiDolmer/CyclingZone/issues/5267). Kort:

1. **En løbsdag er én dato i cykelåret.** Den sker kun én gang.
2. **På en løbsdag kører rytteren ét løb ELLER træner. Aldrig begge.** Misser han et samtidigt løb, kan han ikke træne "i det slot i stedet".
3. **Et etapeløb binder rytteren fra første til sidste etape** (ingen andre løb imens).
   **Ændret af ejeren 5/12 (#9204, erstatter 18/9-reglen "hviledag = hvile" og 28/9 valg A):** én regel for senior, U23 og junior. Kun et felt, hvor rytteren faktisk kører (etaperesultat eller løbsbelastning i bogen), er løb. Alle andre felter er træning efter planen, også GT-hviledagens felter og en hel dato uden etape i et udstrakt ungdomsløb (`boundRestToday`, `dailyTrainingEngine.js`). Regel 2 (løb ELLER træning) består. Rollback-stien uden `training_condition_per_date` beholder bindingen som hvile (se §-punktet om flaget).
4. **Alle divisioner får lige mange løbsdage**; løbsdage uden løb er rene træningsdage.

**Hvordan reglen er håndhævet i motoren (#4847, rettet 20/9 efter ejerens read-only gennemgang af PR #5264):**

| Regel | Mekanisme | Hvor |
|---|---|---|
| 2 + 3 | "Optaget i dag" læses fra `race_entry_days`, som siden #4217 bærer **hele** etapeløbets spænd inkl. GT-hviledage — ikke fra dagens etaperesultater. Bindingen giver ikke hvile (#9204). Kun en rytter, der KØRTE feltet uden udviklings-tick (udviklingen slukket), får hvile: intet tick, kun en løbs-række og restitution | `trainingRaceDayTick.js` (`loadBoundRiderIdsForRaceDay`), `dailyTrainingEngine.js` (`boundRestToday`) |
| 2 | Opslaget hænger **ikke** på `race_day_development_enabled`. Med kun `training_tick_per_race_day` tændt gav den gamle gate træning oven i løbet | `dailyTrainingEngine.js` |
| 2 | `racedRiderIds` (kalenderdags-nøglet via `race_results.imported_at`) skæres med bindingen (løbsdags-nøglet), så en rytter der kørte på løbsdag N ikke også tæller som racende på N+1 samme dato | `dailyTrainingEngine.js` |
| 4 | Sweepen tikker hele spændet fra divisionens sidste løbsdag **før** i dag til dagens højeste. Løbsdagene i spændet uden etape ER de rene træningsdage. Knappen "Kør dagens træning nu" bruger samme loader | `trainingDayCloseTrigger.js` (`gameDaySpansByDivision`, `loadDayCloseSpans`) |
| 4 | **Præcis 140 tickede løbsdage pr. division (#4846).** Sæsonens første løbsdato starter på løbsdag 0; sæsonens sidste løbsdato forlænges til kalenderens eget sæsonmål − 1, alt-eller-intet under ops-loftet. **Fra #8719 (design A, 30/11): højst 5 træningsdage pr. kalenderdato**, se "Dato-loftet" nedenfor; en kalender med flere løbsdage end datoer × 5 tikker derfor færre end målet (S6: 135) | `trainingDateSpans.js` (`gameDaySpansByDivision`, `MAX_TRAINING_DAYS_PER_DATE`), `trainingDayCloseTrigger.js` (`loadPriorMaxGameDayByDivision`, `loadLastRaceDateByDivision`, `loadDayCloseSpans`), `trainingRaceDayTick.js` (`resolveCalendarRaceDayTarget`) |

**En ny gruppe træner fra den dag, den bliver oprettet (ejer 22/12, #9727).** Også før gruppens første løb, og efter samme regel som alle andre: spilleren træner selv, ellers træner spillet kl. 24.

- **Reglen.** Fra sæson 7 ejer hver løbsdato fem faste løbsdage (første løbsdato = 0-4, den næste = 5-9), ens i alle grupper. Giver seniorgruppens egne etaper ikke netop datoens fem, får den datoens fem alligevel: når den ingen etape har på datoen, og på dens første løbsdato, hvor spændet ellers rakte tilbage i dage, holdet allerede har trænet. En gruppe, hvis etaper giver en fuld dato, er uændret.
- **Først fra oprettelsen.** Grænsen er den tidligste `races.created_at` i gruppen, så et hold, der flytter ind i en ny gruppe, ikke får datoer fra før gruppen fandtes. En ekstragruppe oprettet på sæsonens sidste løbsdato har ingen løb og får kun den dato.
- **En etape på en anden datos numre** er en fejl i kalenderen. Den retter reglen ikke: datoen afvises, og varslet melder den.
- **Samme svar overalt.** Kl. 24, Træn nu, sidens status og ugen frem bruger `trainingFixedDateDays9727.js`. Databasen bruger samme regel (`training_pool_has_fixed_date`), når den afgør, om gårsdagen stadig er åben. De to skal ændres sammen; `newPoolTraining9727.pglite.test.js` sammenligner dem dato for dato.
- **Varslet** godtager en ekstragruppe uden etape. En ordinær gruppe uden etape træner også, men meldes stadig som en fejl i kalenderen.

**Kanterne (#4846, bygget bag flaget 24/9).** Pakkeren lægger de tomme løbsdage *foran* datoens løb, også på løbsdag 0, og positionen efter aksens sidste løb arver den sidste dato. Uden en særregel fik netop de dage aldrig et tick, og en division endte under 140.

- **Sæsonens første løbsdato.** Opslaget "sidste løbsdag før i dag" har tre svar: et tal, *ingen* (et vellykket, tomt opslag: spændet starter på løbsdag 0) og *ved det ikke* (opslaget fejlede: fail-safe, kun dagens egne løbsdage).
- **Sæsonens sidste løbsdato.** Har divisionen ingen etaper efter i dag, forlænges spændet til sæsonens mål − 1 (løbsdag 139 i S4). Målet læses med **kalenderens egen regel** (`resolveCalendarRaceDayTarget` = `SEASON_RACE_DAY_TARGET[sæson] ?? null`, samme som `seasonTransition.js` og `buildSeasonCalendar.js`): en sæson uden eget mål har en kortere akse og forlænges ikke. Fejler opslaget, eller kan målet ikke læses, forlænges intet.
- **Forlængelsen er alt-eller-intet (rettet 24/9).** Kan aftenens spænd inklusive forlængelsen ikke være under ops-loftet `MAX_GAME_DAY_CATCH_UP`, kan forlængelsen ikke bevises (enten passer aksen ikke til målet, eller aftenen bærer et efterslæb fra en dato uden løb; loftet kan ikke skelne de to). Så droppes den helt: aftenen kører præcis som uden den, og de droppede dage logges og returneres som `droppedExtensionGameDays`. Forlængelsen kan dermed aldrig skubbe dagens egne løbsdage ud, og en akse der er markant kortere end målet giver ingen tick på løbsdage kalenderen ikke har pakket.
- **Gate G2.** Én lukning pr. kalenderdato hen over en S4-pakket kalender (4 divisioner, 28 datoer, tæthed 5/4/3/3) giver præcis løbsdag 0-139 én gang i hver division, både i den rene spænd-funktion og gennem den ægte sweep. Test: `backend/lib/trainingRaceDayG2.test.js`.

**Dato-loftet (#8719, ejer-godkendt design A 30/11; vagt og varsel #8914).** Træningens dato-registrering og dens RPC'er kræver præcis datoens kontrakt: 5 løbsdage pr. kalenderdato (`MAX_TRAINING_DAYS_PER_DATE` = `TRAINING_RACE_DAY_CONFIG.raceDaysPerDate`). S6's kalender har flere løbsdage end datoer × 5, og de overskydende lå på sæsonens første datoer; uden loft fejlede både sweepen og "Kør dagens træning nu" for alle menneskehold.

- **Reglen.** En kalenderdato giver højst 5 træningsdage pr. division. Er datoens spænd længere, springes datoens **første** løbsdage over (de har ingen etape), og de seneste beholdes. Gælder også forlængelsen på sæsonens sidste løbsdato og opsamlingen efter en dato uden løb. De oversprungne løbsdage returneres som `perDateSkippedGameDays` og logges én gang pr. (dato, indhold).
- **S6.** 135 trænede løbsdage i stedet for kalenderens 140: de 5 springes over på sæsonens første datoer, én pr. aften i senioren.
- **En etapedag må aldrig springes over.** Ville loftet ramme en løbsdag med en etape for divisionen, kastes `TrainingDateSpanError` (Sentry) i stedet for at droppe den tavst. Status-opslaget bag knappen sender fejlen til Sentry, droslet til én pr. fejlbesked pr. 10 minutter, og svarer fail-safe "ikke lukket".
- **Kalendervagten** (`trainingCalendarGuard8914.js`, samme regel som sweepen) dømmer den planlagte kalender fra S6 (`trainingDateContractApplies`): hver seniordato skal give præcis 5 træningsdage, ingen etapedag må springes over, og en seniorpulje må ikke mangle etape på en dato inde i sæsonen. `tierCalendarMaterializer.js` nægter `--apply` ved brud, og den gyldne kalender-diff (`calendarGoldenDiff.mjs --season N`) dømmer med samme prædikat (S3-S5 måles kun).
- **Dagligt varsel** (cron `training-date-forecast`, hver time og ved boot): en read-only prøve af morgendagens træningsdato med sweepens egen loader. Brud (`stage_day_dropped`, `cardinality`, `no_span`, også når ALLE divisioner mangler etape på en dato midt i sæsonen) går til Sentry og Discord-ops dagen før. Samme (dato, brud) alarmeres én gang og højst hver 6. time på tværs af deploys (`ops_alert_state`).
- **Ikke besluttet:** kompensation for de 5 løbsdage, S6 ikke træner. Afgøres efter 4/12; intet er lovet.

**Rest (dokumenteret, ikke bygget):** en kalenderdato hvor en division slet ingen løb har, giver intet tick den dag, fordi spændets ende ikke kan læses uden en etape. Dagene samles op af næste dato med løb, op til ops-loftet `MAX_GAME_DAY_CATCH_UP` og dato-loftet (5); fra S6 er en sådan dato et brud i kalendervagten og varslet. I en kalender med eksakt kvote (hver dato bærer præcis divisionens tæthed i etaper, CALENDAR_RULES §1b) opstår det ikke. Er en divisions akse markant kortere end målet, forlænges den ikke (se "alt-eller-intet" ovenfor); divisionen ender da på sin akses længde, ikke på 140. Er aksen kun lidt kortere (forlængelsen passer stadig under loftet), kan lukningen ikke skelne den fra en rigtig akse, fordi den pakkede akses længde ikke gemmes, og de sidste løbsdage efter aksens ende bliver tikket. Det lukkes i kalenderen, ikke her. Kendt risiko uden for #4846: auto-stien (`tierCalendarMaterializer.js`) bruger standardkvoten `TIER_GAME_DAY_QUOTA`, som for division 4 ikke er tæthed × datoer og på den committede katalog-fixture gav division 4 en akse langt under 140 (probe 24/9), og kalender-gaten (`seasonCalendarGate.js`) tjekker hverken at alle divisioner har lige mange løbsdage eller at aksen rammer målet. CLI-stien (`buildSeasonCalendar.js`) bruger eksakt kvote, og auto-kalenderens flag (`auto_calendar_enabled`) findes ikke i prod, så den er slukket (fail-safe, tjekket 24/9).

**"Train now" og løbsudtagelsen (#4847; pr. rytter siden #6139, ejer 8/10 valg A).** Et tryk skriver én lås pr. rytter i trykkets frosne trup (`training_train_now_locks`). Kun de ryttere er afgjort for datoen: en låst rytter kan hverken sættes ind i eller tages ud af et løb med en etape den dato. Undtagelse (#9499, ejer 17/12): stod han i løbet ved trykket (`instant_entry_snapshot.raceIds`), men har mistet pladsen, kan det hold, der trykkede, selv sætte ham ind igen før start (kun manuelt og bulk). "Ryd dag" og "Ryd alt" springer et løb med en låst, udtagen rytter over. Ryttere uden lås (købt eller flyttet efter trykket) kan stadig udtages. Låsen gælder alle veje: manuel/bulk, auto-udfyld, regenerering, "Train only", entry-sweep og løbsstartens autofyld. Regel 2 er uændret. Låsen vises på udtagelsen (banner med tidspunkt, grå ryttere) og på træningssiden. Kode: `trainNowLock.js`. **Advarsel før trykket (#6740, ejer 16/10):** status (`GET` Train now) har `shortRaces: [{ id, name, fit, entered, min, startsShort }]`, et løb pr. af dagens løb (ikke startet, ikke afmeldt, ikke ryddet) hvor holdets raske udtagne ryttere (`fit`) er under 6. `entered` er antallet af gyldige udtagne (også skadede); `0` betyder "ingen udtaget", ellers vises "kun {fit} af {min}". Efter trykket kan ingen rytter sættes ind og assistenten kan ikke fylde op. Holdet stiller da ikke op, undtagen under regel B (#6740 PR 2, ejer 16/10): havde holdet mindst 6 udtaget (`entered`), og er det kun skade der tager det under, starter det med de `fit` raske (mindst 1), og `startsShort` er `true`. Linjen siger så "starter med N" i stedet for "stiller ikke op", og bekræft-vinduet hedder "Your team starts with fewer riders". Se [RACE_ENGINE_RULES](RACE_ENGINE_RULES.md) under "Hvem stillede op". Siden viser en linje pr. løb under knappen og spørger i et bekræft-vindue før trykket; trykket blokeres ikke. Listen er kun med, mens trykket er muligt. Serveren tjekker igen ved selve trykket (`POST`): regner den listen ud igen ved hvert første tryk; står et af løbene ikke i `confirmedShortRaceIds` (de løb siden viste, og som manageren sagde ja til), svarer den `409 short_races_confirm` med den friske liste, og intet låses. Et gentaget tryk (låse findes) spørges aldrig igen. Kan tjekket ved trykket ikke læse listen, fejler trykket (500, ingen låse); kun GET-visningen er best-effort. Tællingen bruger samme filtre som motoren før gulvet: egnede ryttere i løbets trup, ikke skadede, ikke brugt på dagen i et andet løb (#5860).

**Train now under afregning (#6827/#6839, ejer-valg 18/10).** Når aftenkørslen holder holdets dato,
svarer managerens kald `409 training_in_progress`; knappen viser den godkendte igangværende tilstand og
siden opdaterer automatisk, når status er afregnet. I den normaliserede datosti bruger manageren
`try_register_training_date_work` og `try_commit_training_date_tick`: ikke-ventende advisory-locks i samme
transaktion som den eksisterende RPC. Begge bevarer cutover → hold-låserækkefølgen. Sweepens blokerende
RPC'er er uændrede. Statuspolling afbryder timeoutede kald og holder ét kald aktivt ad gangen; stop og
unmount afbryder også. Under backend-før-migration-vinduet bruges kun ved manglende try-RPC (`PGRST202`) den gamle ventende RPC; held-adfærden kræver anvendt migration og opdateret schema-cache.

**Train now = hele dagen, B fase 1 (#6461, kontakten fjernet 2/11).** Klikket afregner hele datoen for hver rytter, hvis dato er kendt: en rytter uden åbent løbsslot (intet løb, eller løbet er kørt) får alle 5 løbsdage inkl. datoens ene tilstandsafregning. En løbsrytter med et løb, der ikke er kørt, venter som før: træning før løbet ville give ham evner, som løbet læser (en fordel af klik-tidspunktet, I1). Tilstanden skrives stadig én gang pr. rytter pr. dato, og løbet køres på datoens starttilstand. Fælles lås: klikket mærker låserækken (`whole_day_at`) før afregningen, og databasen dropper en udtagelse af en mærket rytter i et løb med en etape tilbage på datoen (`database/2026-10-25-6461-train-now-whole-day.sql`). Løbsrytternes træning i klikket er fase 2 (kræver RPC og den kronologiske dagsmodel fra #6984). Før tænding: løbsstartens autofyld skal bruge de rækker, databasen faktisk skrev (en droppet række må ikke komme med i feltet). Kode: `backend/lib/trainNowWholeDay.js`.

**Trykkets egen læser (#7982, ejer-valg A 12/11).** Trykkets tre friske læsninger (før lås, efter lås, efter freeze) bruger `loadTrainNowDateContext` (`backend/lib/trainNowDateContext.js`): ét databasekald pr. læsning (`train_now_date_context`, read-only, kun service_role) med hele sæsonens kalender og kun holdets egne ryttere og deres bindinger. Samme regler og samme svar som sweepens `loadTrainingDateContext`, som er uændret. Mangler funktionen (deploy-vinduet), bruges den gamle læser; andre fejl stopper trykket. Hvert tryk logger én privat `[train-now-timing]`-linje med tid pr. trin, uden hold- eller rytter-id. Frysningen af løbspladser (`freeze_train_now_date_entries`) finder datoens etaper én gang for hele holdet (`database/2027-01-02-7982-freeze-lookup-once.sql`, ejer-ja 2/1); reglerne for, hvad der er en åben plads, er uændrede.

### 13.3c Fast udbytte pr. dato uanset sæsonens længde (#6711, ejer-go 16/10)

Plan-PR 2 i [`docs/superpowers/specs/2026-10-16-5833-foedselsdage-aldring-pension-plan.md`](superpowers/specs/2026-10-16-5833-foedselsdage-aldring-pension-plan.md).

- **Regel.** Udbyttet pr. løbsdag er det samme i alle sæsoner. Budget-deleren (`raceDayBudgetDivisor`) er forankret i kalenderens **5 løbsdage pr. dato** og kalibreret mod S4 (28 datoer × 5 = 140), ikke mod sæsonens samlede antal løbsdage.
- **Hvorfor.** Før #6711 læste deleren sæsonens mål (`SEASON_RACE_DAY_TARGET`). En længere sæson tyndede derfor hver løbsdag ud: S5 med 160 løbsdage gav 12,5 % mindre pr. dag end S4 med 140, og en sæson med 135 ville give mere.
- **Konsekvens.** Forventet udvikling pr. virkelig dato er ens for 140, 160 og 135 løbsdage. En længere sæson giver mere samlet udvikling, fordi den har flere datoer, ikke fordi hver dato giver mere.
- **S4 er bit-identisk.** Ankeret rammer S4's 140 eksakt, så S4's deler og udvikling er uændret. Bevist i `backend/lib/trainingRaceDayTick.test.js` (#6711-testene: deler, dato-kurve og `applyDailyTick`).
- **Sæsonens mål** læses stadig fra kalenderen, men kun til aksens længde (`resolveCalendarRaceDayTarget`, §13.3b "Kanterne"). `resolveRaceDayBudgetDivisor({ seasonNumber })` beholder parameteren for kald-stederne, men svaret er det samme for alle sæsoner. Trænings-slot-vagtens kalenderdags-ækvivalenter (G9, §13.4) følger med og er nu også ens pr. dato i alle sæsoner.

### 13.4 Status 28/9 (24/9 som baseline; hvad der er bygget bag flaget, og hvad der mangler)

Alt nedenfor ligger bag `training_tick_per_race_day`, som er **on** i S4 (read-only prodmåling 28/9). Flag off bruger kalenderdags-ticket, nu uden manager-klik-bonus. **Én undtagelse:** off-seasonens loglinje og returværdi (#4848, se "B5" nedenfor) gælder uanset flaget, men kun når der ingen aktiv sæson er; selve træningen er uændret.

| Del | Status | Hvor |
|---|---|---|
| Nøgle, seeds, historik-snapshot, +1-loft pr. løbsdag (B2) | **bygget** (#4846, PR #5205) | `trainingRaceDayTick.js`, `dailyTrainingEngine.js` |
| Udløser: én samlet sweep pr. kalenderdag, tidligst kl. 20 **og** først når dagens sidste finalization er færdig (B4) | **bygget** (#4847) | `trainingDayCloseTrigger.js`, cron-slug `training-day-close` |
| Løb-ELLER-træning + etapeløbets binding + tick på rene træningsdage (ejerens realisme-regel 18/9) | **bygget** (#4847, rettet 20/9) — se §13.3b | `trainingRaceDayTick.js`, `dailyTrainingEngine.js`, `trainingDayCloseTrigger.js` |
| Præcis 140 tickede løbsdage pr. division: kanterne ved første/sidste løbsdato + gate G2 | **bygget** (#4846, 24/9) — se §13.3b "Kanterne" | `trainingDayCloseTrigger.js`, `trainingRaceDayG2.test.js` |
| Dato-loftet: højst 5 træningsdage pr. kalenderdato, `TrainingDateSpanError` i stedet for tavst drop af en etapedag, kalendervagt fra S6 og dagligt varsel (#8719/#8914, design A 30/11) | **bygget** — se §13.3b "Dato-loftet" | `trainingDateSpans.js`, `trainingCalendarGuard8914.js`, `trainingDayCloseTrigger.js`, cron-slug `training-date-forecast` |
| Overlap-guard + dags-claim på sweepen (G6) | **bygget**, kode-invariant + test | `trainingDayCloseTrigger.js` |
| Maks-ventetid på hængende finalization (kl. 23) + Sentry-alarm | **bygget** | `trainingDayCloseTrigger.js`, `cron.js` |
| Frivillig knap "Run today's training now" / "Kør dagens træning nu", uden bonus som standard (Træn nu-bonussen er en separat kontakt, #7741), samme åbne-betingelse som sweepen | **bygget** | `POST /api/training/run-today`, `TrainingPage.jsx` |
| Deleren kalibreret mod S4's 140 løbsdage og **forankret i 5 løbsdage pr. dato**, ens for alle sæsoner (#6711, ejer-go 16/10). Sæsonens mål i `calendarRaceDayTargets.js` styrer kun aksens længde | **bygget** (#6711; før da læst fra sæsonens mål, #4845/#4846) — se §13.3c | `trainingRaceDayTick.js` |
| Trup-akse i nøglen (`squad`, default `senior`) til #4620's tre akser pr. hold | **bygget** | `database/2026-09-15-4847-training-day-close-trigger.sql` |
| Manager-klik-bonussen i vækstformlen (B3) | **fjernet i #5281** fra både løbsdags- og kalenderdagsstien. `bonus_applied` består som historisk audit-felt, men påvirker ikke udvikling; knappen er frivillig. Træn nu-bonussen (#7741) er en ny, separat mekanik bag `training_train_now_bonus`, ikke den gamle B3. | `dailyTraining.js`, `dailyTrainingEngine.js` |
| Skadesvarighed i løbsdage (beslutning 7) | **bygget bag flag** (PR #5465 merget). Begge skrivere bruger sæsonaksen; ukendt akse beholder kalenderfallback. En skade hen over sæsonslut bruger den konservative datofallback og genbruger aldrig en gammel akse | `injuryRaceDays.js`, `dailyTrainingEngine.js`, `raceRunner.js` |
| Program pr. løbsdag, 7 × 5 celler (beslutning 8) | **bygget, on for alle** (`training_program_cells` = on, prod 11/10; 89 af 340 ugeplaner bruger cellerne) | `training_week_plans.days[*].slots` · `trainingWeekPlanCellsFlag.js` · `TrainingPlanCard.tsx` |
| Peak-plannerens konsistens-signal tæller datoer, ikke løbsdags-rækker (B5, gate G8) | **bygget** (#4848) — se "B5" nedenfor | `racePeakPlans.js` (`summarizeLeadupTraining`) |
| Trænings-slot-vagtens spring-gate målt pr. løbsdag (B5, gate G9) | **bygget** (#4848) — se "B5" nedenfor | `trainingSlotHealth.js`, `trainingSlotHealthWatch.js` |
| Off-season-hullet: defineret, logget adfærd i begge sweeps (B5) | **bygget** (#4848) — se "B5" nedenfor | `trainingSweep.js`, `trainingDayCloseTrigger.js` |
| Økonomi-aksen (løn, akademi-indtag) | **status quo dokumenteret, ingen kodeændring — åben for ejeren** | se "Økonomi-aksen" nedenfor |

**B5 (#4848): hvad de tre vagter gør på løbsdags-ticket.** Konsistens-signalet og slot-vagten er bit-identiske med flaget off. Off-season-adfærden er IKKE flag-gated: den gælder i begge sweeps når der ingen aktiv sæson er, og det eneste nye dér er en loglinje og to felter i returværdien (ingen træning kørte før, ingen kører nu).

- **Peak-plannerens konsistens (G8).** Optaktsvinduet er målt i kalenderdatoer, men løbsdags-ticket skriver én `training_day_runs`-række pr. løbsdag, altså flere pr. dato. `summarizeLeadupTraining` grupperer derfor rytterens entries pr. dato, og hver dato bidrager med *andelen* af datoens løbsdage han trænede. Flere runs samme dato kan dermed ikke mætte signalet og gøre peak-bonussen gratis. Fokus-fordelingen vægtes på samme måde. Én run pr. dato (flag off) giver præcis den gamle optælling, og det er låst af en test mod den gamle implementering.
- **Trænings-slot-vagten (G9).** Andels-gaten måler en tilstand og er uændret. Spring-gaten var kalibreret mod én kalenderdags træning mellem to snapshots. På løbsdags-ticket tæller vagten de løbsdags-ticks der faktisk blev kørt i intervallet (medianen pr. hold, trupper talt én gang) og regner dem om til kalenderdags-ækvivalenter via G1-deleren i `trainingRaceDayTick.js`. Spring-loftet skaleres med det tal, dog aldrig under 1, så vagten aldrig bliver mere følsom end i dag. Der divideres bevidst **ikke** med det rå antal ticks: deleren holder sæsonens samlede udvikling uændret, så en normal løbsdato er omtrent én kalenderdags træning, og at dividere med antallet af løbsdage ville gøre vagten blind. Kan tick-tallet ikke læses, droppes spring-gaten for det snapshot (Sentry får besked) i stedet for at fyre en falsk alarm.
- **Off-season.** Uden en aktiv sæson er en dato **ikke** en træningsdag: intet tick, og dermed heller ikke den restitution der kører i ticket (§5.1), og ingen historik. Rytternes trænings-tilstand står stille, til sæsonskiftets nulstilling (§5.2) og planernes overførsel i `seasonTransition.js` tager over. Begge sweeps logger tilstanden én gang pr. dansk dato og returnerer `offSeason: true`. Day-close-sweepen sætter ikke sin dags-claim, så en sæson der aktiveres senere samme aften stadig kører. Løbsdags-aksen springer ingen løbsdage over hen over hullet, fordi den starter forfra i den nye sæson, og `gameDaySpansByDivision` opfinder ingen træningsdage før sæsonens første løbsdato. Adfærden med en aktiv sæson (S3) er uændret.
- **Ingen sæsonpause (ejer 26/10, #7282).** Ordret: *"Vi har aftalt, at der ikke er sæsonpause."* Dagen efter forrige sæsons sidste dato hører til den nye sæson. Datoer før den nye sæsons første løbsdato er **rene træningsdatoer**: hver dato er 5 løbsdage uden løb (`BRIDGE_SLOTS_PER_DATE`), ens for alle divisioner. Manageren eget program (slot 1-5), normal træthed og restitution, ungdom som normalt, Træn nu virker. De får negative løbsdagsnumre talt tilbage fra første løbsdato (datoen før er -5..-1), så de aldrig rammer aksen, der starter på 0. Missede brodatoer indhentes automatisk af indexet, præcis én gang pr. hold (nøglen er den samme som på løbsdage). Kvitteringen viser "Aktivitet 1-5" i stedet for løbsdagsnummer. Sæsonskifte-tjekket advarer (gult, ingen spærre) hvis der er dage uden løb mellem to sæsoner. Kode: `trainingDateReadiness.js` (`bridgeGameDays`, `loadSeasonBridgeBounds`), `trainingDateClose.js` (`loadTrainingDateIndex`). Punktet ovenfor (ingen aktiv sæson) gælder stadig kun i selve skiftet.
- **Sæsonskiftet venter ikke på træning (ejer 22/12, #9704).** Ordret: *"Spillere bestemmer selv hvornår de vil træne! Hvis de ikke træner, så træner spillet automatisk klokken 24 om aftenen."* Skiftet kl. 17 tvinger, standser og venter derfor aldrig på træning. Det afløser kravet om `complete` før skiftet ([#9302](https://github.com/NicolaiDolmer/CyclingZone/issues/9302#issuecomment-7515479482)). Søndagens træning hører stadig til den nye sæson.
  - **Lukket mens skiftet kører.** Fra skiftets claim til den nye sæson er åben, afviser databasen al træningsskrivning i den gamle sæson (`require_published_season_for_training`). Dør arbejderen, forbliver træningen lukket, til skiftet er genoptaget og åbnet. Spilleren ser "Sæson 7 åbner. Træning er tilbage om få minutter."
  - **Efter åbningen** træner "Træn nu" resten af dagen stadig den gamle sæsons sidste dato, og natten kl. 24 tager resten. Holdet ses fra den division, det kørte i, og dagens løb findes på datoen (`racesByDate`), også for et oprykket hold. Planerne er dem, spilleren retter nu, altså den nye sæsons. Hold og ryttere, der er kommet til efter skæringstidspunktet (`finalDateCutoff`), hører til den nye sæson.
  - **Udgangspunktet er den nye sæsons.** Form, træthed og skader nulstilles i skiftet, og en dato, der ikke er regnet færdig, regnes færdig fra den nulstillede tilstand (`season_cutover_training_handoff`). Kvitteringer røres ikke. En foreløbig tilstand fra "Træn nu" rulles tilbage først, så dagens belastning aldrig tæller to gange.
  - **Hverken fald eller fremgang går tabt.** Skiftets aldring læser og skriver evner, mens træningen er lukket. En træning, der begyndte før åbningen, er regnet fra evnerne før aldringen; databasen afviser den, og den regnes om fra de nye evner. Det gælder, uanset om `gradual_aging_8531` er tændt.
  - **Rækkefølgen holder.** Den nye sæsons første dato registreres først, når holdets og dets rytteres datoer i den gamle sæson er lukket (`training_previous_date_open`).
  - **Gælder først med migrationen** `2026-12-22-9704-cutover-training-apart.sql`. Indtil `training_cutover_state()` findes i databasen, venter skiftet på træningen som før, for ellers ville afregningen sætte rytterne i karantæne.
- **Fra S7 følger managerens valgte trænings- og hvileplaner med (ejer 8/12, #9302).** Overgangssøndagens pas bruger den valgte plan. Aftenkørslen bruger løbskalenderens slutdato for S6 og det fastlagte træningsvindue for S7. Hvis S7 venter, planlægges overgangssøndagen stadig kun i S7.
- **Til og med S6 fulgte hvile-planer ikke med ved sæsonskiftet (ejer 6/11, #7637).** Planernes overførsel (`carryTrainingPlans` i `seasonCarryOver.js`) springer planer med intensitet `rest` over. En hvile-plan som ingen har rørt, må ikke lade en rytter stå stille ind i en ny sæson; rytteren får standardplanen, og manageren kan vælge hvile igen bevidst. Antallet står i overførslens stats som `skipped_rest_plan`. Eksisterende planer i databasen ændres ikke.

**Økonomi-aksen (status quo, ingen kodeændring, åben for ejeren).** Kun udviklingen flytter til løbsdagen. Økonomien bliver på kalenderen:

- **Løn.** Standard-mode er `season_upfront` (`wageDeductionConfig.js`). I `daily`-mode trækkes lønnen én gang pr. hold pr. **dansk kalenderdato** (`wageDeductionSweep.js`, marker-tabellen `wage_daily_runs` med `UNIQUE(team_id, tick_date)`), og dagsraten deles med sæsonens kalender-løbsdage (`seasons.race_days_total`), ikke med antallet af løbsdage.
- **Akademi-indtag.** Ét kuld pr. hold pr. **uge**, claimet på ugens søndag (`academyIntakePull.js`, `academy_intake_ticks`). Uafhængigt af løbsdags-aksen.
- **Konsekvens.** G1-deleren holder sæsonens samlede udvikling uændret, så på sæson-niveau flytter forholdet "udvikling pr. lønkrone" sig ikke af akse-skiftet alene. Inden for sæsonen følger udviklingen løbsdagene og lønnen kalenderdatoen. Skal økonomien flytte med til løbsdagen, er det en selvstændig ejer-beslutning og et selvstændigt stykke arbejde. Dette afsnit beskriver status quo, det vælger den ikke.

**Gate G6 (målt om 20/9, harness `backend/scripts/dev/trainingDayCloseCapacity4847.mjs`):** 362 hold × 5 løbsdage × 18 ryttere = 1.810 ticks, ca. 61.600 DB-kald, ca. 134.000 skrevne rækker. Sekventielt ved 12 ms latens pr. kald: ca. 152 s mod cron-intervallets 300 s (49 % margin) — **grøn**. Ved 25 ms latens er sweepen over intervallet; knappen er `TEAM_CONCURRENCY` i `trainingDayCloseTrigger.js`. Overlap-guarden gør en langsom dag sikker: den forsinker, den fordobler aldrig. **Forældet 18/10 (#6766):** målt i prod ca. 6 s pr. hold serielt (405-408 hold, 39-50 min; spec `2026-10-15-training-10x-jobqueue-direct-pg-design.md` §1). Kapacitetskravet er nu ejerens mål < 2 min (#5911), tjekket i `backend/scripts/loadtestRaceDay.mjs` (`training_close_duration`, nedre grænse: kan afvise, ikke bevise).

Kald-tallet er hævet fra 15/9's 27.200 af to grunde, og **varigheden er uændret**: (1) hvert ability-update tælles nu som ét fysisk kald i stedet for ét pr. batch — de 25 samtidige er parallelle i tid, men de er 18 kald mod databasen, så det gamle tal undervurderede belastningen; (2) løbsdags-stien har fået to loads mere pr. tick (bindingen + `race_results`, se §13.3b). Begge ligger i motorens parallelle load-fase, derfor slår de ikke igennem på uret.

**Deadline (ejer 6/9, ordret): "skiftet til det nye træningssystem senest sker til sæson 4 starten"**, dvs. live 28/9 2026; kalender-delen skal før S4-genereringen.

**Fuldt design, faseplan og de konkrete brud pr. fil:linje:** [`docs/superpowers/specs/2026-09-06-traening-pr-loebsdag-og-traeningsscore-design.md`](superpowers/specs/2026-09-06-traening-pr-loebsdag-og-traeningsscore-design.md). Kortlægningen bag den er session-workflow 6/9 (fire lanes: tick, kalender, score, flader + kritiker), verificeret mod `main` og prod.

### 13.5 Løbets session afregnes efter etapen (#7982, ejer 15/11; tændt 20/11)

Kontakt `training_settle_race_session` (binær; kun "on" tænder, seedet "off"). **Tændt 20/11 kl. 19.20** på ejerens kør, samtidig med `fatigue_now_7801`. Design: [`docs/superpowers/specs/2026-11-15-7982-afregning-efter-etapen-design.md`](superpowers/specs/2026-11-15-7982-afregning-efter-etapen-design.md).

- **Hvad:** når en etape er afgjort, kører motoren KUN den session (løbsdag), løbet ligger i, for løbets ryttere. To etaper samme dato: efter hver etape. De andre sessioner kører kl. 20 eller ved Træn nu som i dag. Hovedkontakten `daily_training_enabled` gælder også her.
- **Uden for rækkefølgen:** løbssessionen gemmes før datoens tidligere sessioner. Datoen lukkes stadig præcis én gang, på rytterens sidste manglende session.
- **Ingen foreløbig kondition:** løbssessionen skriver ikke form og træthed i `rider_condition`; den står på datoens åbning til datoen lukker. Alle læsere (motorens etapestart, træthedsvisningen, tidsgrænse-varslet) lægger allerede datoens ubrugte etapebelastninger fra `training_race_loads` oven på åbningen, så en etape tæller præcis én gang (Fable-dom 15/11). Databasen håndhæver det (`2026-11-18-7982-race-session-no-provisional.sql`): kun en Træn nu-stemplet rytter må skrive foreløbig kondition og springe åbningstjekket over; en løbssessions-rytter med foreløbig kondition afvises, og med en kondition, der ikke er åbningen, går han i karantæne som enhver anden.
- **Holdskifte efter første etape:** løbssessionen åbner holdets dato, så truppen fryses ved første etape (som ved Træn nu). En rytter, der derefter skifter hold, afregner resten af datoen i det gamle holds frosne trup (#6439); det nye hold får ham ikke på samme dato, og delkørslen åbner ikke det nye holds dato for hans skyld.
- **Kvitteringerne:** `training_rider_ticks.settled_at` er det faktiske gemmetidspunkt. Kvitteringens `progress_before/after` og hvilken kvittering der bærer datoens form og træthed, følger gemmerækkefølgen; visningen skal tegne efter sessionsrækkefølgen. Evnepoint og datoens samlede gevinst pr. rytter og evne er ens; fremgangen mod næste point kan afvige højst 1/1000 point. Hvilken af datoens sessioner der krydser et helt point, følger også gemmerækkefølgen, så pointet kan stå på en anden sessions kvittering (`gains`, `gains_detail`, `score`) og udviklingshistorikkens række på en anden løbsdag (ejervalg 19/11, prøven #7982). Udviklingshistorikken tager det senest gemte løbsdagsbillede som datoens slut.
- **Datoregnskab:** datoen registreres ved første løbssession (som ved et Træn nu-tryk).
- **Tændes KUN sammen med `fatigue_now_7801`** (ejervalg 15/11: "Merge slukket, tænd de to sammen"), så spilleren ser løbets træthed lige efter løbet. Efterprøves på den første rigtige etape med begge tændt (lørdag 21/11 efter kl. 11-etapen).
- **Før tænding (Fable 15/11), bygget 18/11 (PR #8391):** SQL-forsvaret og holdskiftet ovenfor; kommentaren i `trainingSettleRaceSession7982.js` (den gamle migrations hovedkommentar l.11-12 står som historik, den nye migration beskriver reglen); `proRiderHistory.js` tager det senest gemte løbsdagsbillede (`created_at`) som datoens slut; Træn nu-frontend (#8213). **Prøvekørsel mod prod-billede:** `backend/scripts/dev/facit7982ProdImage.mjs` (kun læsning): `capture` efter holdets sidste etape og før kl. 20 kører "alt kl. 20" mod "tidligt" i stedfortræderen; `compare` efter aftenkørslen sammenligner "alt kl. 20" med det, prod skrev. Gjort 20/11: prøven kørt mod et prod-billede kl. 19.14 (110 hold med løbssession: evnepoint, gevinster, score, form, træthed og skade ens), og Fables gentjek gav GO. Bjælken afveg højst ca. 1/100 point, over de 1/1000 ovenfor; prøvens tolerance og sætningen ovenfor rettes til det målte (opfølgning på #7982). Mangler: efterprøvning på den første rigtige løbsafregning 21/11.

### 13.6 Aftenkørslen genbruger Træn nu-hukommelsen (#6490 B, PR #8274; bag slukket kontakt)

Ren ydelsesændring: samme afregning, færre databasekald pr. hold. Ingen ny mekanik, intet spilleren ser.

- **Kontakt:** `training_sweep_memory_6490` (binær; kun `"on"` eller gammelt `true` tænder, `"beta"` tæller som slukket; seedet `"off"` i `database/2026-11-16-6490-8143-sweep-memory-config-cache.sql`; står i `stageFlagCatalog.js` og flippes fra Admin > System). Aftenkørslen (`runNormalizedTrainingDateSweep` i `trainingDateClose.js`, `isTrainingSweepMemoryEnabled`) læser den **friskt én gang pr. kørsel**, aldrig fra en cache, og først når et hold når sine løbsdage; en kørsel uden hold at afregne spørger ikke. En fejlet læsning er slukket, så kontakten kan aldrig stoppe aftenkørslen.
- **Hvad tændt gør:** holdets løbsdage på datoen afregnes med Træn nu-trykkets hukommelse (`trainNowPressMemory.js`, #7982 trin 4a), præcis som `trainNowWholeDay.js` gør det: første løbsdag læser alt som før, de næste regnes fra den læsning og gemmes med samme `commit_training_date_tick`. Kvitteringer, gemmekald (i rækkefølge), sluttilstand, karantæne og afgang er de samme som på den gamle vej.
- **Snapshottets levetid:** én hukommelse pr. hold og dato, oprettet i holdets kald og væk med det. Aldrig delt mellem hold, mellem to kørsler eller med et Træn nu-tryk; intet ligger på modulniveau. Efter hvert gem får hukommelsen at vide, hvad databasen nu holder; tilstand (form/træthed) og løbsbelastninger huskes ikke efter et gem og læses igen, hvis en senere løbsdag skal bruge dem.
- **Fallbacks (hukommelsen træder til side, og løbsdagen læser alt som før):**
  - databasen anvendte ikke præcis de ryttere, der blev sendt (allerede kørt, karantæne), eller en senere løbsdag skal bruge en rytter, den første ikke læste;
  - en læsning i første løbsdag fejlede og gav et neutralt svar (et fejlet opslag huskes aldrig);
  - datoens løbsbelastninger, frist, dato eller løbsdage er ikke de samme som ved læsningen;
  - **afgang (#6504):** kun aftenkørslen (`executedBy: "assistant"`) spørger pr. løbsdag igen om truppens holdtilknytning og pensionering. Er en rytter frigivet siden første læsning, træder hukommelsen til side, og rytteren får afgang som før i stedet for at blive sat i karantæne af gemme-vagten. Træn nu-trykket er uændret.
  - Kørslens egen karantæne sker før holdets løbsdage, og fristen (`deadlineReached`) sammenlignes pr. kald med samme regel for ventende løbsryttere.
- **Slukket = som før, bevist:** `runDay` får nøjagtig de gamle argumenter. `trainingSweepMemory6490.test.js` kører den rigtige aftenkørsel i aften-scenarier (etape kørt, før/efter etape, frist, tryk før aften, frigivet/solgt, karantæne, frigivet midt i holdet, fejlet gemmekald) og sammenligner med en frossen golden fra merge-basen (`trainingSweepMemory6490.golden.json`, aldrig genereret med den nye kode): slukket bit for bit; tændt samme svar, skrivninger, sluttilstand og udfald med færre ventetrin.
- **Aktiveringskrav:** uafhængig dom før merge (motor/træning; model efter [AI_CHANNEL_ROUTING](AI_CHANNEL_ROUTING.md), ejer 30/11); tænding kun med ejer-go, aldrig autonomt. Første aften med kontakten tændt måles (første til sidste afregning, langsomme kald) mod baseline i `docs/audits/2026-11-16-6490-aftentraening-baseline.md`; målingerne før tænding er fra en stedfortræder-database, ikke rigtig PostgreSQL. Samspil med flere hold ad gangen (`teamConcurrency`) er kun prøvet via pariteten (hukommelsen er pr. hold).
- **Rul tilbage:** kontakten til `"off"`. Næste kørsel bruger den gamle vej (kontakten læses friskt pr. kørsel); der er intet data at rydde, fordi hukommelsen kun lever i kaldet.

### 13.7 XP-udvikling: datoreglen og tændingslisten (#6110, PR #8276; bag slukket kontakt)

Kontakt `development_xp_model` med startdato `development_xp_from_date`; slukket, intet ændrer sig for spillerne. Modellen og alle beslutninger står i [spec 6/11](superpowers/specs/2026-11-06-6110-xp-udvikling-design.md) og [`PROGRESSION_RULES.md` §11.1](PROGRESSION_RULES.md); tal kun i `balance-internals/6110/` og `private_config` (hard rule 17).

- **Datoreglen (spec §4.3), afløst af G3a 20/11 (spec 2026-11-20 §3, #8520): under XP er der ingen grænse pr. evne pr. dato, og en talfil med `datePlus2` afvises. Tidligere:** under XP stiger en evne højst +1 pr. dato på tværs af datoens ticks og stier (Træn nu, aftenkørslen, løbsdags-aksen). +2 kun for et toptalent på en meget lav evne ved datoens start, uanset alder (ejervalg A 16/11; alderen fjernet med E10 19/11). Grænserne står i talfilen (`datePlus2`); uden dem gælder +1 for alle. XP over grænsen bliver på bjælken og købes de næste datoer.
- **Tændingsnatten (spec §7.3):** gemt fremgang udbetales helt på én nat, undtaget datoreglen; dagens nye XP følger reglen. En rytter, der ikke udviklede sig den nat (skadet, bunden hviledag, uafklaret plads), får samme udbetaling på sin første XP-dato (ejervalg B 19/11, `developmentXpFirstDate.js`; kvitteringen markerer `xp_developed`).

**Tændingslisten (hårde ja/nej-tjek på tænd-kortet, Fable-dom 16/11; spec §7.2).** Et nej stopper tændingen.

1. **Talfilen er gyldig på startdatoen (fund 3b).** `development_xp_params` i `private_config` består `validateDevelopmentXpParams` for netop startdatoen, læst som motoren gør (`loadDevelopmentXp`), og har datoreglens grænser (`datePlus2`). En ugyldig talfil får motoren til at falde tilbage til dagens model (højlydt fejl i loggen), og så sker tændingsnattens udbetaling aldrig. Tjekket sker før natten, ikke i loggen bagefter.
2. **Ryttere uden udvikling på tændingsnatten (fund 3a, ejervalg B 19/11).** En skadet rytter, en bundet hviledag eller en uafklaret plads har intet udviklings-tick den nat; han får sin gemte fremgang helt ud på sin første XP-dato. Tjek: koden er merget og deployet før startdatoen, og den rulles ikke tilbage, mens XP er tændt (ellers kan en rytter få en ekstra fuld udbetaling).
3. **"Optjent i dag" skilt fra "udbetalt fra bjælken" (fund 5, #8210).** Opsparet XP købes også på hviledage og efter skift af fokus; spilleren må aldrig se et point fra bjælken som dagens træning.
4. **Dommerkørslen over 15 sæsoner** med motorens egen datoregel, kohorte og kurve B som facit er lavet på den kode, der tændes, plus ny uafhængig dom (model efter [AI_CHANNEL_ROUTING](AI_CHANNEL_ROUTING.md)) og ejerens ordrette "kør" efter at have set den live tilstand.

### 13.8 Rotation: pas 1..N med afregning pr. felt (#8548; bag slukket kontakt)

Kontakt `training_rotation` (off | beta | on), seedet off. Tænding er ejer-only. Se designet i `docs/audits/undersoegelse-docs-8548-rotation-design.md` (PR #8557), ejerens svar på #8548 og dommerens ROT-1..10.

- **Data (kopi-modellen, ejer-valg 1 26/9):** `rotation jsonb` på `training_week_plans` og `training_groups` med formen v1 `{ v, passes[2..35], rev, anchor: { rev, index, fromRev? } }` (valideres i `backend/lib/trainingRotation.js`). `plan_kind` (`week` | `rotation`, NULL = dagens felt-plan) er den ene markør for hvilken regel planen kører (afstemt med #8549); felterne i `days` bliver urørte, så et skift tilbage til Week blocks kræver ingen datamigration.
- **Pladsen** afledes fra seneste rotationsstempel i afregningsrækkefølge for rytterens aktuelle revision eller dens anker. Motoren læser rotationsstemplet for rytterens nuværende hold på tværs af sæsoner. En ny rytter i en gruppe starter på pas 1. En slettet eller ny række får en ny revision, så gammel historik ikke genbruges.
- **Rykker pladsen:** kun når rotationens pas blev kørt (almindeligt slot, Træn nu, frit slot på en etapedato, bundet felt uden etape #9204). Løb, skade, uafklaret slot, "dagen efter en etape" og træthedsgrænsen med Hvile/Aktiv restitution venter. Træthedsgrænsen gælder felt for felt som i dag (ejer svar 1); med "samme pas på let" rykker rotationen (svar 2).
- **Kvitteringsrækkefølge:** et stempel har dagens afregningsnummer `order` og det valgte pas. Flere felter kan få samme tidsstempel. Ved sen frigivelse bruger feltet næste pas efter felter, der allerede er afregnet (K-2), og passets udvikling bruger nummeret blandt datoens gennemførte rotationspas.
- **Prognose:** dagens felter genbruger afregnede kvitteringer og motorens pladsberegning. Ugen fremskriver frie felter, planlagte løb og kendte skader efter i dag.
- **Rettelser:** samme længde beholder hver rytters plads, ny længde starter fra pas 1 (svar 3); "Start fra pas 1" og "Spring til pas" sætter ankeret. Kontakten off: API'et afviser skrivning (409 `feature_disabled`), og intet læser kolonnerne.
- **Egen rotation** gælder over gruppens ugeblokke. Motor og prognose udelader ugeblokkenes kildefelt og lås for rytteren. Et planlagt Hvile-pas afregnes og rykker pladsen. Dagens prognose viser en forfalden etape som afventende efter reglen i §13.10. Feltet rykker ikke rotationen, og næste frie felt får det pas, der stadig står for tur. Kan kataloget ikke levere et pas, står pladsen stille. Løbsfeltets fokus følger den almindelige løbsafregning i Træn nu og om aftenen.

### 13.9 Den rullende uge: i dag + 7 dage (#8580 / #8550 del 3; bag slukket kontakt)

Kontakt `training_week_forecast` (off | beta | on), seedet off; tænding er ejer-only. Grundlag for dagsvælgeren i I dag R5 og Program-fanens ugegitter. Dommer-scenarier: `docs/audits/7456-program-dommer-scenarier.md` §5 (UGE-1..7). Kode: `backend/lib/trainingWeekForecast.js`, `GET /api/training/programs/forecast/week`.

- **Datoerne:** i dag + 7 dage (8 datoer). Program-gitteret bruger de første 7 (i dag + 6, UGE-1); dagsvælgeren bruger alle 8.
- **Dag 0** er `GET /forecast`'s svar uændret (feltet `today`, samme gate og samme ur), så de to aldrig kan vise hver sit.
- **Dagene frem** har pr. rytter kun `raceSlots` (felter med en etape, rytteren er udtaget til) og `restSlots` (skadet til og med skadens kendte slut-løbsdag). Forrang som i dag: etape > skade > planens pas. Bundet uden etape er planens pas (#9204). **Ingen træthed frem** (ejer K-7). Planens pas regnes i klienten med samme funktion som i dag på datoens ugedag.
- **Løb pr. dato:** divisionens løb på datoen med navn, `stage`/`oneday`, etapenumre, `ownRiders` og `autoLineup` (UGE-4b, #8580-rettelsen 22/11).
  - `ownRiders`: holdets ryttere i løbet den dato. Har løbet holdets bindinger (`race_entry_days`), tæller kun de bindinger, der står tilbage efter udgang af løb. Uden bindinger tæller holdets tilmeldinger (`race_entries`, også assistentens auto-udtagelse) med samme udgangsfilter.
  - `autoLineup: true`: holdet har ingen i løbet, løbet er ikke startet (ingen kørt etape i `race_simulation_runs`), og det er ikke slut. Assistenten udtager holdet ved løbsstart (raceRunner fylder kun på 1. etape), så datoen ER holdets løbsdag. Vælgeren viser "Løb · auto" og en note om, at rytterne kendes først ved start.
  - Holdets dag er altså `ownRiders > 0` eller `autoLineup`. `ownRiders: 0` uden `autoLineup` (startet eller slut løb uden holdet) er kun divisionens løb.
- **Løbsdagsaksen** kædes dato for dato med sweepens egen hul-udfyldning (`gameDaySpansByDivision`), og forrige løbsdag slås op over alle divisionens løb. En dato, der ikke giver præcis 5 løbsdage, er `available:false`: løbsdagen gættes aldrig ud fra datoen (UGE-5). Ved sæsonens sidste løbsdato forlænges der ikke, så den dato kan være `available:false`, selv om dagens `/forecast` den dag svarer (den sikre side).
- **Bindinger og udgang af løb** genbruger motorens regel (`forecastBindingsFromEntryDays`, #5949). Et løb i divisionen, som rytteren ikke er udtaget til, er ikke hans felt (UGE-4).
- **Kontakten off** (eller et svar uden ugen): `{ available:false, reason:"disabled", days:[] }`, og I dag-fanen er præcis som før.

### 13.10 Week blocks: prioritet pr. felt og ét låst pas pr. dag (#8549 PR 2; on for alle fra 27/11)

Kontakt `training_week_priority` (off | beta | on), seedet off; beta 26/11, on 27/11 (ejer-go). Sæt den aldrig tilbage til off, og genkør aldrig migrationen `2026-11-26-8549-ugeblokke-opt-in.sql` (den sletter ægte valg uden lås). Design: `docs/audits/undersoegelse-docs-8549-prioritet-laast-pas-design.md` §5. Dommer-scenarier: `docs/audits/7456-program-dommer-scenarier.md` §2 (WB-1..10). Kode: `backend/lib/trainingWeekBlocks.js` (kernen) og `backend/lib/trainingWeekPriority.js` (motorens og prognosens fælles indgang).

- **Gælder kun rækker med `plan_kind = 'week'`** (sættes af den nye Program-fane, K-9). **Opt-in (ejer 26/11, #8776):** kun managerens eget valg sætter mærket, dvs. en Week blocks-skrivning (prioritet/lås) eller et skift fra Rotation til Ugeblokke i Plantype. Et almindeligt felt eller et program sat på lader `plan_kind` være, som det var, også når klienten sender `planKind`. `NULL` = gammel felt-plan med dagens regel (OLD-1). `'rotation'` hører til §13.8 (OFF-2).
- **Kildefeltet omdirigeres, ikke træningsstien:** session og indsats kommer fra kildefeltet (`resolveDayProgram` med kildefeltet), træthedsgrænsen vurderes på feltets eget tidspunkt og vinder over låsen (WB-7, ejer 19/11).
- **Løb tager laveste prioritet;** pas taget af løb indhentes ikke. Låsen bliver i sit hjemmefelt, ellers flytter den til nærmeste frie, ikke-afregnede felt (lige afstand: det senere; ejer 21/11). Intet frit felt: låsen er taget.
- **Afregnede felter ligger fast:** kvitteringen får `source_slot` (hvilket pas feltet kørte). Et felt uden stempel ligger fast med sin egen plads, et løbsfelt uden kilde. Et felt, træthedsgrænsen erstattede, er afregnet MED sin kilde (WB-7-kontrakten). Det gør afregning i rækkefølge, ude af rækkefølge (Træn nu) og efter etapen ens (WB-8).
- **Løbsfelter for datoen** = afregnede løbsbelastninger (`canonicalLoadRows`) ∪ planlagte etaper (binding ∩ etapeplan, med startfelt-frigivelsen og udgang af løb #5949, som motorens binding). Opslaget sker kun med kontakten on og en 'week'-plan.
- **Ikke-starter (fund E, Fable 23/11):** Beviser første etapes `entrant_snapshot`, at rytteren ikke var i startfeltet, har han ingen planlagt etape i nogen af datoens felter, heller ikke i de senere etaper samme dato. Motoren og prognosen bruger samme frigivelse (`releaseNonStarters`) som bindingen, så prognosen viser det allerede før aftenkørslen. Mangler snapshot, tæller etapen stadig som løb (som bindingen).
- **Frie felter på etapedatoer:** Felter uden etape træner normalt, også mellem to etaper. Et låst pas med hjem i et frit felt kører dér (ejer 23/11, #8549). En hel bundet dato uden etape træner også efter planen (#9204).
- **Udtagelse i dagens prognose (#8666):** En gemt løbsudtagelse giver et løbsfelt på etapens løbsdag, også uden en række i `race_entry_days`. En eksisterende binding på samme felt har forrang. En gemt udtagelse efter afbud giver intet løbsfelt. Udtagelsen giver ingen bundne hvilefelter; startfelt, udgang af løbet, afregnede kvitteringer og registreret løbsbelastning afgør den faktiske aktivitet.
- **Forfalden etape og midnat (#8646, #8678):** Et afventende felt forbruger intet rotationspas. En udtaget rytter ser sit løbsfelt. Ved en kendt ikke-starter viser I dag, ugefelterne og rotationsprognosen status og det planlagte træningspas. Så længe dagens løbsbevis mangler, kan visningen bruge gemt træthed som skøn. Dagens felter følger den danske kalenderdato. Gårsdagens gemte træthed bruges som skøn for ryttere med uafregnet arbejde på en dato med status `pending` eller `partial`. Motorens afregning afgør, hvornår skønnet bruger dagens plan igen. En dato, der genåbnes for en sent tilkommet rytter (#8673), ændrer ikke prognosen for en allerede afregnet rytter. API-feltet `fatigue_at_start_is_forecast` markerer skønnet for en etape i nattevinduet, mens rytteren venter på gårsdagens afregning.
- **Løbsfelt uden resultat:** En afregnet `unknown_pending`-kvittering eller et felt i datoens løbsfelter uden `source_slot` tæller som løb. Feltet har intet `source_slot`, så låsen stadig kan placeres i et frit felt.
- **Planlagt etape, han ikke kørte (fund A, Fable 23/11):** Blev etapen kørt uden ham (ingen belastning, fx ikke i startfeltet), og træner feltet derfor, er det et frit felt: motoren placerer feltet uden den planlagte etape og stempler `source_slot`. Et stemplet felt ligger fast med sin kilde, også når etapeplanen havde en etape dér. Et pas køres aldrig to gange.
- **Låst pas i et skadet felt (regel B, ejer 23/11):** Lander låsen i et felt, hvor rytteren stadig er skadet, og skaden udløber senere samme dato, flytter låsen til datoens første raske felt (nærmeste raske, frie felt), og ugen viser "flyttet fra felt X" (`lockMovedFrom`). De skadede felter bruger de øvrige pas i prioritetsrækkefølge som før, så kun låsen flytter, og "Løb tog" tæller stadig kun løb. Er rytteren skadet hele datoen, gælder WB-9 (kun hvile). Motoren og prognosen bruger samme skadede felter (`isInjuredOnRaceDay` pr. løbsdag plus afregnede skadesfelter).
- **Flagopslag:** To slags fejl. (1) Kan selve kontakten (`app_config`) ikke læses, regnes den som off: motoren og prognosen bruger den almindelige ugeplan, og datoen afregnes. (2) Står kontakten på beta, og ejer-opslaget (`teams`/`users`) fejler, kaster motoren: datoen afregnes ikke, men prøves igen ved næste kørsel (som de øvrige beta-kontakter), så en dato aldrig afregnes halvt med og halvt uden reglen. Prognosen er en visning og kaster ikke her: samme fejl giver dagens felter uden Week blocks. Fejler startfelt-opslaget med kontakten on, kaster både motoren (datoen prøves igen) og prognosen, som ved udgang af løb.
- **Prognosen** bruger samme indgang (I5), så ugegitteret viser det samme som motoren.
- **Kontakten off:** intet ekstra opslag, ingen `source_slot` i rapporten, kildefeltet = feltet (bit-identisk).

- **Skrivning fra Program R5:** `PUT /api/training/programs/cell` for ryttere og `PUT /api/training/groups/:id/cell` for grupper tager valgfri `weekBlock: { slots, lockSlot, slotEfforts? }` sammen med cellens sædvanlige felter. `slots` indeholder datoens pas i prioriteret rækkefølge. `lockSlot` er et nulbaseret felt eller `null`, der fjerner låsen. Med indsatskontakten på har `slotEfforts` én gyldig indsats eller `null` pr. felt. En `weekBlock`-skrivning sætter `plan_kind = 'week'` og kopierer gruppeplanen til følgere; en skrivning uden `weekBlock` sætter aldrig mærket (#8776). Off giver 409 `feature_disabled`. Ugyldigt indhold giver 400 uden skrivning.

### 13.11 AI-hold har en fast tilstand (#8614 valg B, #8808; tændt 28/11 20:38 UTC)

Kontakt `ai_team_frozen_state_8614`, binær: kun den eksakte værdi `"on"` tænder; seedet off (`database/2026-11-26-8614-ai-team-frozen-state-flag.sql`); tænding er ejer-only. Kode: `backend/lib/aiTeamFrozenState8614.js`. Ejerens beslutning (23/11 + 26/11, valg B): AI-hold har fast træthed og form (moderat grundtræthed, neutral form), ingen udvikling, ingen skader og ingen daglig træning. Undtagelse fra §6 og registreringskravet for divisionshold: med kontakten on registrerer et AI-hold ingen dato.

- **Aftenkørslen** (`trainingDateClose.js`): et AI-hold uden registreret arbejde springes over (ingen `register_training_date_work`, ingen kvittering, intet tick, heller ikke kalenderdagens tick uden division).
- **Undtagelsen for registreret AI-arbejde (Fable 26/11):** arbejde, der allerede er registreret på en dato, som var åben da kontakten blev tændt (datoen ligger på eller før tændingsdagen, dansk kalenderdato for `app_config.updated_at`), afsluttes som før, så den dato aldrig hænger. Registreret AI-arbejde på en senere dato tickes ikke og meldes til Sentry (én gang pr. hold og dato pr. proces), for det betyder, at en sti stadig registrerer AI-hold. Et ukendt tændingstidspunkt tæller som åben dato. Tænd derfor via Admin > System (skriver `updated_at`); en SQL-tænding skal også sætte `updated_at = now()`.
- **Etape-afregningen** (§13.5, `trainingSettleRaceSession7982.js`): AI-hold springes over: ingen registrering, intet tick, ingen kvittering. Kontakten læses kun, når planen har et AI-hold.
- **Sæsonens sidste træningsdato** (`seasonTransitionReadiness.js`): et AI-hold uden registrering kræver ingen kvittering. Registreret AI-arbejde, der ikke er afsluttet, blokerer som før.
- **Engangsnulstillingen:** ved sæsonskiftet (fase `ai_team_frozen_reset_8614`, efter sæsonstartens øvrige nulstillinger) sættes aktive AI-rytteres træthed til den faste værdi, og skaderne fjernes; formen i databasen røres ikke (motoren bruger den faste form). Én gang, styret af claim-rækken `ai_team_frozen_state_8614_reset` i `app_config` (`claimed` → `done`; en forældet claim kan tages igen). Uret er altid kalderens (sæsonskiftets tidspunkt); der er intet vægur-default. Fejler den, slippes claimen, sæsonskiftet fortsætter, og fejlen meldes til Sentry. Genkørsel uden at vente på næste skifte (også ved tænding midt i en sæson): `backend/scripts/ops/aiTeamFrozenReset8614.mjs` (status som dry-run; `--apply --owner-go` kører samme idempotente nulstilling).
- **Fejlet læsning:** en fejlet læsning af kontakten tæller som off (dagens regel), men meldes altid til Sentry.
- **Udvikling:** AI-hold havde allerede ingen udvikling (D6); uden tick sker der intet.
- **Kontakten off:** bit-identisk med reglerne før #8614; eneste nye opslag er selve kontakten (én gang pr. dato i aftenkørslen, kun når planen har et AI-hold i etape-afregningen). Bevist mod frosne kopier af merge-base (goldens i `backend/lib/__fixtures__/aiTeamFrozenState8614*.golden.json`). Løbsmotorens del: RACE_ENGINE_RULES, "AI-hold fast tilstand".
- **De gemte tal er ikke dem, motoren bruger (målt 7/12, ejer: dokumentér, ret ikke):** For AI-ryttere er medianen i `rider_condition` form 63 og træthed 20. Løbsmotoren bruger altid 50/15 (`AI_FROZEN_FORM`/`AI_FROZEN_FATIGUE`, sat i `raceRunner.js` ved indlæsning og igen ved etapestart). De gemte tal er en rest fra sæsonskiftet:
  1. Til og med S5 trænede AI-hold i samme motor som menneskehold. Formen endte på loftet (median 100, træthed 36 i +2-zonen).
  2. Sæsonskiftet 28/11 19:26 UTC (decay 0,25 mod 50) regnede 100 om til 63 og satte trætheden til `SEASON_START_FATIGUE` 20.
  3. Kontakten blev tændt 72 minutter senere. Derfor kørte engangsnulstillingen ikke: der er ingen claim-række. Tallene har stået stille siden.

  Forskellen mod menneskeholdene er tilsigtet og ikke en fair-play-fejl. Spillerfladerne viser kun form for eget hold. Engangsnulstillingen kører ved næste sæsonskifte.

### 13.12 Kun denne dag: et pas på én dato (#8592; tændt for alle 28/11)

Kontakt `training_day_override_8592` (off | beta | on), seedet off; tænding er ejer-only. Ejerbeslutning 26/11 på #8592 og #8819 (to svar plus Fable-dommens fire fund). Dommer-scenarier: `docs/audits/8592-kun-denne-dag-dommer-scenarier.md` (DO-1..13). Kode: `backend/lib/trainingDayOverride8592.js`. Et tryk på I dag for en rytter med program bruger samme række fra #9173 (ejer 16/12: "gælder kun i dag"); scenarier ID-1..47: `docs/audits/9173-i-dag-vinder-i-dag-dommer-scenarier.md`.

- **Data:** `training_day_overrides`, én række pr. (hold, rytter, dato) med ét pas fra programkataloget. Ugeplanen (`training_week_plans`) røres aldrig. Datoen er i dag eller en dag i den rullende uge (i morgen til og med om 7 dage); fortiden og dag 8 giver 400 `invalid_date`. I dag kan ændres, til et tryk på Træn nu låser dagen, eller til datoen må gøres op ved automatisk træning (kl. 24, eller kl. 20 uden `training_midnight_from`); derefter svarer serveren 409 `train_now_locked`. Er gårsdagen ved at blive gjort op, svarer den 409 `previous_date_settling` (#9173). Et valg fra en tidligere dato bevares, til datoen er gjort op for holdet (`training_date_work` = `complete`), så en genkørsel bruger det; først derefter slettes det ved næste læsning eller skrivning (DO-9). Et valg på en dato uden nogen registrering for holdet ryddes først, når datoen er over 7 dage gammel og holdet har en registrering på en senere dato (motoren er forbi datoen). En fejlet læsning af kontakten i motoren kaster, så datoen prøves igen, og et valg tabes aldrig i stilhed. API og prognose afgør beta på holdets ejer ligesom motoren (#8834, Fable 27/11).
- **Indsats på dagen (#9173):** rækken kan bære `effort` (`easy`, `normal`, `hard`; tom = passets eget niveau). Har spilleren kun valgt indsatsen, står `session` som `program`: hvert felt kører programmets eget pas på det niveau, også rotationens og ugeblokkens, og et hvilepas forbliver hvile. `training_before_rest` husker dagens træning, når spilleren vælger Hvile, så Let, Mellem og Hård bagefter vender tilbage til den. Med `training_effort_levels` slukket bruges niveauet ikke, og et valg med kun indsats får udfaldet `unavailable`.
- **I dag (#9173):** har rytteren eget program (egen ugeplan, rotation eller en gruppes program), gemmer hvert tryk på I dag dagens valg her og aldrig rytterens faste valg. Uden program gemmes det faste valg som før, og et ældre valg for i dag fjernes, så det nyeste tryk gælder. Har en rytter uden program allerede et valg for i dag, ændrer Hvile, Let, Mellem og Hård i rækken, holdlinjen og gruppen netop det valg, og hans træning og faste valg står; først en ny træning bliver hans faste valg. Valgpanelet gemmer altid hans faste valg, også Hvile. Hele holdet og flere valgte ryttere deles på samme måde. Når dagen er trænet, gælder et fast valg fra i morgen, og der er ingen knap for en rytter med program. "Høj skaderisiko" og assistentens forslag regnes som motoren regner dagen: gennemsnittet af de fem felter, hvor kun hårde pas tæller, og aldrig et pas, træthedsgrænsen tager (`limitSlots` i prognosen, også uden et valg).
- **Forrang:** løb / skade > træthedsgrænsen (medmindre valget er nyere end grænsens markering) > dato-valget > rotation > ugeblok > ugedagens felt > plan.
- **Træthedsgrænsen (DO-10, nyeste information vinder):** dagsvælgeren viser grænsens markering for i morgen (dagens prognose for i aften er morgendagens start; samme regel som motoren, felt 1), og I dag viser den på et valg for i dag, som grænsen har taget (#9173). Gemmer spilleren et valg, mens markeringen er synlig, sætter serveren `beats_fatigue_rule` på rækken, og på datoen går valget forud for grænsen. Ellers bestemmer grænsen, og feltet stemples `fatigue_rule`. Klienten sender intet om grænsen, og datoer efter i morgen får aldrig markeringen. Valget gælder alle datoens frie felter, også et bundet felt uden etape (#9204); felter med løb og skade er urørte.
- **Rotation og ugeblokke:** rotationen venter på datoen (intet stempel), og næste frie felt efter datoen kører passet, der stod for tur. Ugeblokkens kildefelt og lås gælder ikke på datoen. Er kun indsatsen valgt, kører begge som ellers, og rotationen rykker (#9173).
- **Markering:** hvert felt på datoen får `date_override: { session, outcome }` på kvitteringen; `outcome` er `trained`, `race`, `bound_rest`, `injured`, `unknown`, `fatigue_rule` eller `unavailable`. Med `beats_fatigue_rule` får stemplet også `beats_fatigue_rule: true`. Spilleren ser udfaldet tre steder (DO-12): dagsvælgeren (løb og hvile som før, plus grænsens markering i morgen), I dag (prognosens `dateOverride.outcome`/`some`) og efter datoen (GET svarer `recent` for de seneste 7 datoer, fra kvitteringerne).
- **Alle hold (DO-11):** det virker også uden program. Motoren læser kontakten for alle hold (samtidig med indsats-kontakten) og tabellen kun med kontakten on. Uden program er planen den samme som i går, og valget erstatter den kun på datoen.
- **Adgang (DO-13):** spilleren må kun læse eget holds rækker (RLS SELECT); API'et skriver med service-role. Erklæret i `data-api-access` i migrationen.
- **API:** `GET|PUT|DELETE /api/training/programs/day-overrides`. PUT tager `{ riderIds?, groupId?, date, session, effort? }` eller `{ riderIds, date, levelOnly: true, effort }` (en gruppe giver én række pr. medlem på skrivetidspunktet). Mangler `effort`, beholdes rækkens niveau; `null` er passets eget. Et niveau (`effort` eller `levelOnly`) kan kun sendes for i dag, ellers 400 `invalid_effort`. DELETE er "Tilbage til planen".
- **Prognoser:** `GET /forecast` og `GET /forecast/week` får datoens valg (`dateOverride` pr. rytter i dag, `dayOverrides` pr. dag i ugen) og regner med samme forrang.
- **Kontakten off:** motoren er bit-identisk med en frossen kopi af merge-basen (`backend/lib/trainingDayOverride8592.golden.json`), og API'et afviser skrivning med 409 `feature_disabled`.

### 13.13 Gradvis aldring: ét point ad gangen gennem sæsonen (#8531)

Kontakt `gradual_aging_8531` (kun `on` tænder), tændt 26/12 før skiftet til sæson 7. En ændring er ejer-only. Ejerbeslutninger 16/12 og 22/12 på #8531. Kode: `backend/lib/gradualAging8531.ts`, `database/2026-12-22-8531-gradual-aging.sql`.

- **Skiftet:** samme beregning som før. Faldet gemmes i `rider_aging_plan` (ét point pr. række) i samme transaktion som rytterens udviklingslog; evnerne røres ikke. Lofter, pension og varsler er uændrede. Det gælder alle ryttere ens, også på AI-hold og uden kontrakt (ejer 23/12). Kun ryttere, der går på pension i skiftet, får hele faldet straks.
- **Fordelingen:** fast pr. rytter og sæson, jævnt over sæsonens løbsdatoer undtagen den sidste. Planen følger rytteren ved salg, frigivelse og kontrakt.
- **Natten:** når datoen er slut, og rytterens træning på datoen er afregnet (senest kl. 06), trækker `apply_due_rider_aging` de forfaldne point relativt og aldrig under 0, med slid og kvittering i samme transaktion. Mistede nætter indhentes. Aldrig mellem to etaper samme dag: er dagens første etape i gang, venter faldet, til dagens etaper er kørt. Løb i en gruppe uden hold køres aldrig og holder ikke faldet tilbage (samme regel som løbsplanlæggeren, `backend/lib/emptyPoolPolicy.js`; `database/2026-12-29-8531-aging-empty-groups.sql`). Et rigtigt løb, der hænger eller mangler, holder faldet tilbage natten efter sin egen dato.
- **Slid** tilskrives, når pointet falder. Holdarbejde og lederskab planlægges ikke og får intet slid, for de falder aldrig i databasen (#9681).
- **Træningen:** er et point faldet for rytteren inden for den seneste time, afviser `commit_training_date_tick` gemningen. Feltet læses og regnes om, og nyt forsøg sender de læste evner med til præcis sammenligning. Uden et nyt fald er der intet ekstra kald. Ingen kompensation: rytteren træner ud fra sit niveau den dag.
- **Næste skifte** trækker først resten af tidligere sæsoners plan, også med slukket kontakt, og et skifte med en uafsluttet plan afvises.
- **Hjælp** skifter selv med kontakten (`agingV2XpGradual`, `ceilingReachedXpGradual`, `restForDevelopedXpGradualFaq`). Løbsdage og hårde træningsdage bremser den næste sæsons fald, ikke det, der allerede er planlagt.
- **Spilleren** ser kun `rider_aging_falls`, dvs. fald, der er sket. Planen må aldrig læses af et endpoint, en fejltekst eller et adminbillede.
- **Kontakten off:** skiftet og træningen skriver som før (skiftet spørger kun ekstra, om der ligger en uafsluttet plan). Slukkes den midt i en sæson, venter resten til næste skifte.

### 13.14 Rytterens historie gemmes: potentiale, prognose og træningsvalg (#2490, #9664; bag slukket kontakt)

Kontakt `rider_history_2490` (kun `on` tænder), seedet off; tænding er ejer-only og sker tidligst efter sæsonskiftet 26/12. Ejerbeslutning 22/12 på #2490. Lageret til livshistorien; spillerne ser intet endnu. Kode: `database/2026-12-23-2490-rider-history.sql`, `backend/lib/riderHistoryCheck2490.ts`.

- **Hvad:** `rider_potential_history` (hvert nyt tal eller ord), `rider_prognosis_history` (hver ændring for holdets egne ryttere) og `training_choice_history` (fast valg, ugeprogram, dagens valg). Er intet ændret, gemmes intet. Tom `value` eller `choice` betyder, at det ikke gælder mere.
- **Hvordan:** triggere på de fem levende tabeller skriver i samme transaktion som ændringen. Kode, der gemmer et valg, skal derfor ikke huske noget. Træningen og løbene hverken læser eller skriver tabellerne.
- **En ny kolonne, der er et valg,** på `training_plans`, `training_week_plans` eller `training_day_overrides` skal også ind i `training_choice_2490`, ellers ses en ændring af den ikke. Dagens `effort` fra #9173 er med på forhånd.
- **Ikke et valg:** sæsonskiftets kopi af de faste valg, rotationens plads (`rev`, `anchor`), at dagens valg ryddes, når datoen er gjort op, og et salg: holdets valg får ingen slutrække, fordi ingen har fjernet dem.
- **Kopien kendes på,** at den er oprettet og gemt i samme øjeblik. Kode, der opretter et fast valg for en spiller, skal derfor sende sit eget `updated_at`, som alle ruter gør i dag. Ellers findes valget først af den daglige kontrol.
- **En fejl koster aldrig en gemning.** Den bliver til en advarsel i databasens log, og den daglige kontrol kl. 06.10 skriver det manglende ind med `found = true`. Manglede en ændring, giver den besked med antal. Et ophør alene giver ingen besked, for det er også det, der sker med et fast valg, som ikke fulgte med ind i en ny sæson.
- **Datoen** `valid_from` er øjeblikket, ændringen skete. På fundne rækker er den den dato, den levende række selv bærer; et fast valg følges tilbage gennem sæsonskiftets kopier til spillerens seneste gemning. `season_number` er tom på fundne rækker, så ingen sæson gættes.
- **Tændes kontakten,** gemmes det, der gælder nu, i samme transaktion. Kan det ikke gemmes, forbliver kontakten slukket.
- **Adgang:** kun serveren må læse, og rækker kan ikke rettes eller slettes. Et kommende endpoint må kun vise et hold dets egne rækker, så en køber aldrig ser det gamle holds. Loftet, usikkerheden og videnens nøgle kopieres aldrig.

## Program R5 · tildeling og gruppemedlemmer (#8608, ejer 23/11)

- **Editorer på desktop og telefon:** Ugeblokke kan omprioritere pas og låse ét felt pr. dag. Kopiér dag bruger kladdens rækkefølge. Prognosen viser pas taget af løb og låsens oprindelige felt. Rotation kan tilføje, flytte, kassere og fjerne pas, vælge Hvile, springe til et pas og bekræfte en kopi til andre ryttere. I dag viser passets session. Pladsen i rotationen vises på Program-fanen. De to editorer følger deres egne kontakter (`training_week_priority` og `training_rotation`).
- Rotationseditoren viser antallet i den redigerede liste. Genvejene udvider listen til det angivne antal. Rytterens uge læses fra dagens prognose og den rullende uge. Hver dato fortsætter fra det seneste beregnede pas. Pladsen efter syvende dato er næste uges første pas. Prognoserne frigiver kendte ikke-startere med samme startfelt som motoren, så frie felter kan rykke rotationen.
- Biblioteket starter uden valgt program og viser hele kataloget. At åbne en rytters eller gruppes uge er et visningsvalg. Kun et aktivt valg i kataloget åbner for at kopiere eller tilføje programmet. Bekræftelsen viser altid program og antal ryttere eller gruppens navn før skrivning.
- Gruppens Medlemmer-knap åbner gruppedialogen. Fra rytterens række kan spilleren flytte til en anden gruppe eller tilføje en rytter uden program. Klienten sender gruppens eksisterende medlemmer plus rytteren til `PATCH /api/training/groups/:id`. Serverens eksisterende regel om højst én gruppe pr. rytter gælder.
