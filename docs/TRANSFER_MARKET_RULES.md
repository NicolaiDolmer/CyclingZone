# Transfermarkedets regler - SSOT

> **GDD-retning, ejer 10/9 (D-033):** ingen udlån af ryttere, hverken unge eller seniorer;
> markedets veje er behold, salg og bytte. Ejeren fravalgte designerens anbefaling om
> udlån af unge; se [D-033](design/gdd/DECISIONS.md). Ingen transferimplementation er ændret.

> **GDD-retning, ejer 10/9 (D-025):** fremtidigt samspil mellem konkrete ryttere
> følger dem ved transfer. Købes et etableret makkerpar, bevarer de deres
> indbyrdes samspil, ikke en relation til alle nye holdkammerater. Domænereglen
> står i [RACE_ENGINE_RULES](RACE_ENGINE_RULES.md); ingen ny værdi-/prisformel
> eller transferimplementation er vedtaget. [D-025](design/gdd/DECISIONS.md).

> **GDD-retning, ejer 10/9 2026:** Hyppigere besøg må give flere chancer for gode
> handler, men en manager med 2-3 ugentlige besøg skal stadig kunne konkurrere på
> markedet og drive en talentfabrik. Se [GDD](GAME_DESIGN_DOCUMENT.md) og
> [D-007 + bevis E-002](design/gdd/DECISIONS.md). Det er et kvalitativt designkrav,
> ikke en måling af at markedet allerede opfylder det. Konkrete tider er uændrede.
> **Statusafstemning 10/9:** #4177 er lukket efter tekstrettelsen i #4674;
> det resterende tidsvalg ligger i åbne #4714 og afventer spillerafstemning
> efter ejerbeslutningen 3/9. Ældre issue-status og prod-tal nedenfor er historiske.

> **Læs denne FØR enhver opgave der rører transfermarkedet: auktioner, bud, autobud,
> annullering, finalisering, frie agenter, trup-lofter, udskudte holdskifter eller de gates
> der forhindrer misbrug.** Ejer-direktiv 25/8 2026
> ([#4221](https://github.com/NicolaiDolmer/CyclingZone/issues/4221)).
>
> Auktioner nævnes i fire andre SSOT'er og havde indtil 30/8 intet eget dokument.
> Denne fil beskriver **hvad koden gør i dag**, ikke hvad der er besluttet.
>
> **Værdi, løn, kontrakter og prisloft-diskussionen bor i
> [`ECONOMY_RULES.md`](ECONOMY_RULES.md).** Gentag dem ikke her - denne fil handler om
> markedsmekanikken: timere, bud, gates, ejerskifte.
>
> Verificeret mod kode og prod **30/8 2026 kl. ca. 22.45 dansk tid** (20.45 UTC).
> Alle tal nedenfor er enten læst i en navngiven kodefil eller målt med den SQL der står
> ved siden af. Intet tal i dette dokument er anslået.

---

## 0. De tre veje ind på markedet

### Åbne tilbud følger faktisk ejerskab (#6115, ejerbeslutning A 3/10)

Ved en faktisk ændring af `riders.team_id` trækkes åbne `transfer_offers` og
`swap_offers` tilbage med `status='withdrawn'` i samme database-statement.
Åbent betyder `pending`, `countered` eller `awaiting_confirmation`, som i
`ACTIVE_MARKET_STATUSES` i `transferExecution.js`. Bytter rammes både via
`offered_rider_id` og `requested_rider_id`. Afsluttede tilbud bevares.
Samme ejer, også null til null, samt ændring af kun `pending_team_id` gør intet.
Skift til/fra null tæller som ejerskabsskift; udskudte handler rammes ved ankomst.

Kontrakten håndhæves af den særskilte invoker-funktion
`withdraw_open_offers_on_rider_owner_change` og trigger
`trg_withdraw_open_offers_on_rider_owner_change` i
`database/2026-10-03-6115-withdraw-offers-on-owner-change.sql`.
Den dækker auktion, transfer/bytte, AI-erhvervelse, frigivelse/kontraktudløb,
pensionering, akademi, starttrup, admin-flytning, nulstilling og udskudt ankomst.
Fejler annulleringen, rulles ejerskabet og begge tilbudstyper tilbage samlet.
Backendens `service_role` beholder sine eksisterende tabelrettigheder;
ingen frontend-rolle får nye skriverettigheder.

Eksisterende JS-oprydning er idempotent og bevares, herunder tilbudslukning ved
accepterede, parkerede handler. Direkte transfer/bytte sætter fortsat sit eget
tilbud til `accepted` efter udført ejerskabsændring. Triggerens atomicitet gælder
ejerskabs-statementet, ikke hele JS-handlens separate saldo-/notifikationskald.
`ai_team_retirement_reason` og nedlæggelsens gates er uændrede.

Migrationen skal kunne eksistere sammen med #6061/#6119's
`trg_initialize_first_use_rider_condition` / `initialize_first_use_rider_condition`.
Den hverken erstatter denne trigger eller skriver condition/skader/træning.
Begge apply-rækkefølger og gentagen apply testes mod lokal PostgreSQL.
Ingen backfill, historisk oprydning eller ny udløbsregel. Manuel oprydning er
allerede udført ifølge [ejerens kommentar](https://github.com/NicolaiDolmer/CyclingZone/issues/6115#issuecomment-5970967006);
det særskilte historiske `awaiting_confirmation`-tilbud ændres ikke.
**Release-status:** lokalt verificeret; merge og migration-apply kræver særskilt ejer-go.

### AI-hold på vej ud af puljen (#4753, design-go 9/9)

Et overskydende AI-hold nedlægges; hold, ryttere, tilbud og resultater bevares.
`pending_removal_at` betyder, at holdet færdiggør eksisterende forpligtelser, men ikke starter nye.
Transfer- og byttetilbud i `pending/countered/awaiting_confirmation`, auktioner i
`active/extended` og udskudte ejerskifter blokerer nedlæggelsen. Eksisterende forhandlinger
kan fortsat ændre pris, bekræftes og afsluttes. Døde tilbud blokerer ikke og slettes ikke.
Salgsannoncer i `open/negotiating` trækkes tilbage; nye annoncer, tilbud, bytter og bud afvises.
Nedlæggelse, pensionering og ønskelistebeskeder committer samlet eller rulles samlet tilbage.
SQL-reservation, drænings-triggere og nedlæggelse kræver både `ai_team_retire_enabled`
og den særskilte `ai_pool_retirement_v2_enabled` på on. Den nye gate var fraværende/off
ved read-only-verifikation 9/9; migrationen opretter/aktiverer ikke flaget.
Kode: `database/2026-09-09-4753-ai-pool-retirement.sql`; puljekontrakten står i
[`GAME_INVARIANTS.md`](GAME_INVARIANTS.md). Verificeret lokalt; prod-release afventer særskilt ejer-go.

| Vej | Hvem opretter | Kode |
|---|---|---|
| **Auktion** | manager (`POST /api/auctions`) eller et automatisk flow | `backend/routes/api.js:6229-6560`, `backend/lib/youthMarket.js:139`, `backend/lib/academyGraduation.js:227` |
| **Transferliste + tilbud** | manager (`transfer_listings` → `transfer_offers`) | `backend/lib/transferExecution.js` |
| **Byttehandel** | manager (`swap_offers`) | `backend/lib/transferExecution.js` |

**Transfervinduet er afskaffet.** `getTransferWindowOpen()` returnerer hardkodet `true`
(`backend/lib/marketUtils.js:196-198`, ejer-direktiv 22/6 · #1310 punkt 6 · #1996).
Handel er altid åben; der findes ingen vindue-luk længere. Det er rod-årsagen til flere
regler nedenfor: den gamle model "byd frit, ryd op ved vindue-luk" er død, så både bud-gaten
og finalize-gaten håndhæver trup-loftet **hårdt** (§7).

Målt 30/8: `transfer_windows` har 2 rækker, begge `status='closed'` med `closes_at=NULL` -
død data. Ingen kode må ankre noget i den tabel (kostede en fejlklasse, se §12).
Deadline Day-cron'en og Final Whistle-kravet i sæsonskifte-readiness er fjernet (#6120).
**Sæsonskifte-readiness (#5855, 17/10)** læser ikke `transfer_windows`. Den kræver `no_deferred_transfers` (ingen gennemførte handler der venter på flytning, `riders.pending_team_id`) og måler divisionens trupgrænser med `future_count` (udskudte indgående tæller på køberen). Seniorryttere, som sæsonskiftet har rykket op og som fortsat tilhører samme klub, giver plads i denne kontrol og i den gamle tvangshåndhævelse (#7323, YOUTH_RULES §2.2). Markedet bruger det faktiske antal ved nye bud og køb. Et vindende bud, der allerede var afgivet ved skiftet, kan afregnes med plads til de senere automatiske oprykninger i køberens måltrup. Åbne forhandlinger blokerer ikke. Vindue-markører må aldrig sættes manuelt for at få gaten grøn.

---

## 1. Auktionens livscyklus

```
active  ──(bud i sidste 10 min + lederskifte)──►  extended
   │                                                  │
   ├──────────────► cancelled  (kun admin, eller finalize-guard)
   │                                                  │
   └──────────────► completed  ◄──────────────────────┘
```

| Status | Betydning | Hvor |
|---|---|---|
| `active` | kører | `auctionRules.js:39` `ACTIVE_AUCTION_STATUSES` |
| `extended` | forlænget mindst én gang; tæller som aktiv overalt | samme |
| `completed` | afsluttet (med ELLER uden vinder) | `auctionFinalization.js:1500-1513` |
| `cancelled` | annulleret; ingen penge flyttet | `auctionCancellation.js:33` |

**Finaliseringen kører hvert 60. sekund** (`backend/cron.js:1350-1352`, job-slug `auctions`).
Målt 30/8 20.47 UTC: `cron_checkins` viser `auctions` sidst tjekket ind 20:47:20 UTC med
`expected_cadence_seconds = 60`, og **0** auktioner stod udløbet-men-ikke-finaliseret.

Målt bestand 30/8 (`select status, count(*) from auctions group by status`):
**4.314 completed · 110-112 active · 57 cancelled · 0 extended lige nu.**
Historisk har **175 af 4.483** auktioner haft mindst én forlængelse; flest forlængelser på
én auktion: **18**.

---

## 2. Timere - det faktiske tal (svar til [#4177](https://github.com/NicolaiDolmer/CyclingZone/issues/4177))

### 2.1 Den globale config

`auction_timing_config` (én række, `id=1`). **Målt i prod 30/8:**

| Felt | Prod-værdi | Kode-default | Fil |
|---|---|---|---|
| `duration_hours` | **1** | 6 | `auctionEngine.js:41` |
| `weekday_open_hour` | **8** | 16 | `auctionEngine.js:42` |
| `weekday_close_hour` | **24** | 22 | `auctionEngine.js:43` |
| `weekend_open_hour` | **8** | 8 | `auctionEngine.js:44` |
| `weekend_close_hour` | **24** | 23 | `auctionEngine.js:45` |
| `extension_minutes` | **10** | 10 | `auctionEngine.js:46` |
| `market_pause_level` | `none` | - | `marketPause.js:5` |
| `updated_at` | 2026-06-28 11:36 dansk tid (09:36 UTC) | - | - |

Målt med: `select * from auction_timing_config`.

**Prod-vinduet er altså 08.00-24.00 dansk tid, alle ugens dage** (16 aktive timer i døgnet;
døde timer 00.00-08.00 springes helt over), og **standard-varigheden er 1 aktiv time.**
Koden regner altid i `Europe/Copenhagen` og håndterer CET/CEST-skiftet eksplicit
(`auctionEngine.js:38, 62-70`).

`extension_grace_minutes` **findes ikke som kolonne i prod** (verificeret mod
`database/schema-snapshot.json` → `relations.auction_timing_config.columns`), og koden
behandler den som 0. Grace-perioden er en **afvist feature** (ejer 3/7, #1941/#3309/#2150,
dokumenteret i `auctionEngine.js:26-30, 47-51`). Konsekvens: den hårde grænse falder sammen
med lukketid, og et bud der forlænger forbi lukketid ruller over til næste dags åbning med
overskuds-minutterne (`checkBidExtension`, `auctionEngine.js:275-299`).

**Vinduet er halvåbent: åbning er med, lukketid er ikke (#6181).** En auktion kan aldrig slutte
præcis på lukketidspunktet. Med lukketid 24 ville det være kl. 00.00, starten på de døde timer,
hvor ingen kan nå at byde. Både standard-sluttiden (`calculateAuctionEnd`) og en budforlængelse
uden grace (`checkBidExtension`) behandler derfor en sluttid der lander præcis på lukketid som
uden for vinduet, og ruller den til næste vindues åbning. En forlængelse der lander lige før
lukketid bliver stående. Findes en grace-periode, er den hårde grænse lukketid + grace og
inklusiv, fordi grace er en bevidst ekstra frist.

### 2.2 De tre sluttids-veje

`api.js:6443-6447` - én af tre, i denne rækkefølge:

| Vej | Regel | Kode |
|---|---|---|
| **Flash** | fast **30 minutter** fra oprettelse, vægskur (ingen aktiv-time-model) | `api.js:6444` |
| **Valgt sluttidspunkt** (`ends_at`, #2884) | bruges **som det står**; skal ligge **1-48 timer** frem OG inde i det åbne vindue | `auctionEngine.js:175-176, 198-222` |
| **Default** | `calculateAuctionEnd` akkumulerer `duration_hours` **aktive** timer, med et **12-timers gulv hvis rytteren ikke har et hold** | `api.js:6447`, `auctionEngine.js:119, 131-164` |

`CUSTOM_END_MIN_HOURS = 1` og `CUSTOM_END_MAX_HOURS = 48` (`auctionEngine.js:175-176`,
ejer-beslutning 15/8). Natten gråtones i vælgeren og rulles bevidst **ikke** frem: et valgt
klokkeslæt der ikke er sandt bryder doktrinen om at spilleren kan stole på det han ser
(`auctionEngine.js:166-174`).

**Sæsonskifte-guard:** ingen auktion må slutte på eller efter sæson-transitionen
(`getAuctionSeasonBoundaryIssue`, `auctionEngine.js:246-256`, #4004). Ankeret er
`seasonTransitionBoundary.js` - **ikke** `transfer_windows.closes_at`, som blev målt til at
være død data 21/8 og derfor aldrig ville have fyret.

**Auktioner hen over sæsonskiftet (#8875, kontakt `auctions_cross_season_8875`, tændt 25/12):**
når kontakten er tændt, må en auktion slutte efter skiftet. Undtaget er kun ryttere, der stopper
karrieren ved skiftet (40+ og ryttere med karrierestop meldt ud). Deres auktion skal være færdig før
skiftet, og et sent bud forlænger den ikke forbi det (`auctionSeasonChange8875.ts`).
- **Pause:** fra skiftets start til den nye sæson er åben kan ingen byde, sætte autobud eller starte
  en auktion, og intet afregnes. Databasen afviser det selv (`auctions_paused_8875()`). En auktion,
  der løb ud i pausen, slutter 10 minutter efter åbningen. De andre beholder deres sluttid.
- **Penge:** bud ført ved skiftets start gælder, og sælgeren får pengene. Lønnen trækkes ved skiftet,
  og saldoen kan gå under nul med den almindelige rente. Det gælder med og uden kontakten (#9670). Holdet kan købe igen, når
  saldoen er over nul (ejer 22/12). Spillet sender ingen besked om det før skiftet (ejer 23/12).
  Udækket løn spærrer aldrig holdets transfers (ejer 23/12). Gældsloftets spærring er uændret.
- **Kontrakt:** en rytter, hvis kontrakt udløber ved skiftet, følger auktionen. Køberen får en ny
  kontrakt. Bliver han ikke solgt, er han kontraktfri og får ingen løn i den nye sæson.
- **Siderne** får pausen fra `GET /api/auctions/window` (`season_change`) og grænsen fra
  `GET /api/riders/:id/retirement-status` (`auction_must_end_before`). Slukket kontakt: felterne mangler.

**Finalisering i skiftevinduet (#5847):** en allerede startet auktion kan alligevel
blive finaliseret efter den gamle sæson er afsluttet og før den nye er aktiv.
`auctionFinalization.js` beregner da en *ny* erhvervelseskontrakt fra den tidligste
kommende sæson, eller fra senest afsluttede sæson + 1 hvis ingen kommende række
findes. Findes ingen gyldig sæson, fejler finaliseringen i stedet for at bruge
sæson 1. Finanspostens `season_id` er fortsat kun den faktisk aktive sæson og
kan være NULL i vinduet. En eksisterende kontrakt arves fortsat uændret.

**Sæson i transferhistorikken (#7285):** `buildSeasonResolver` (`teamTransferHistory.js`,
også brugt af den globale handelsliste `tradeListFeed.js`) giver hver handel en sæson ud fra
datoen. En handel inden for en sæsons `start_date`..`end_date` (slutdagen inklusiv, #984) hører
til den sæson; en nul-bred sæson følger #1776. En handel i hullet efter en sæsons slutdag og
før næste sæsons start hører til den **kommende** sæson. Efter den sidste sæson uden
efterfølger gælder den senest startede sæson, og en handel før den første sæson får ingen
sæson. Sæsonen beregnes ved visning og gemmes ikke, så en regelændring kræver ingen
datareparation.

Auktionshistorikken (#9447) åbner på spillets aktuelle referencesæson og følger
sæsonskiftet ved indlæsning eller fornyet fokus. Tidligere sæsoner og hele
historikken kan vælges. Rækker og nøgletal følger samme periode på `actual_end`
efter #7285. Nøgletallene omfatter alle sider i perioden.

### 2.3 12-timers-gulvet - hvor det gælder og hvor det ikke gælder

`FREE_AGENT_MIN_DURATION_HOURS = 12` (`auctionEngine.js:119`, ejer-beslutning 21/8, #4004,
shippet i commit `7fd165690` 21/8). Det er et **gulv**, ikke en varighed: en global config
over 12 timer overstyres ikke (`Math.max`, `auctionEngine.js:132`).

| Flow | Får 12t-gulvet? | Kode |
|---|---|---|
| Ungdomsmarkedet | **ja** | `youthMarket.js:139` |
| Akademi-graduering | **ja** | `academyGraduation.js:227` |
| Manager starter auktion på rytter **uden hold**, uden valgt sluttid | **ja** | `api.js:6447` |
| Manager starter auktion på rytter uden hold **med valgt sluttid** | **ja** (fra 25/10, #7220) | `getCustomAuctionEndIssue(..., { minHours })` i `api.js` |
| Flash-auktion på rytter uden hold | **afvises** (fra 25/10, #7220) | `api.js` (`auction_end_too_soon`, minHours 12) |
| Flash-auktion på egen rytter | nej (30 min) | `api.js` |

**Ejer-beslutning 25/10 (#7220): "Mindst 12 timer, altid".** Ingen auktion på en holdløs rytter kan slutte før 12 timer, heller ikke med valgt sluttid eller som flash. Auktioner på egne ryttere er uændrede. Målingen nedenfor er historik: det var hullet #4177 beskrev (målt igen 25/10: 50 af 779 fri-agent-auktioner på 14 dage sluttede under 12 timer, alle med valgt sluttid, 28 på præcis 1 time).

Målt 30/8 for auktioner oprettet **efter** 22/8 der endte som fri-agent-salg
(`seller_team_id` nulstilles ved finalisering af fri-agent-auktioner,
`auctionFinalization.js:551` og `:146`), ikke-ungdom, ikke-flash:

```sql
select count(*) filter (where dur_min < 720)                     as under_12t,
       count(*)                                                  as ialt,
       count(*) filter (where dur_min < 720 and sek0)            as under_12t_med_valgt_sluttid,
       min(dur_min)                                              as korteste_min
from (select round(extract(epoch from (calculated_end - created_at))/60) as dur_min,
             (extract(second from calculated_end) = 0)                    as sek0
      from auctions
      where seller_team_id is null and is_youth = false and is_flash = false
        and created_at >= '2026-08-22') s;
```

**Resultat: 161 i alt · 113 kørte under 12 timer · korteste varighed 60 minutter.**

> **106 er udledt, ikke målt.** Tallet kommer af at `calculated_end` lander på hele sekunder (`extract(second from calculated_end) = 0`), hvilket er en heuristik for et manuelt valgt sluttidspunkt. `auctions` har **ingen kolonne** der registrerer om sælgeren valgte sluttiden. De 113 under 12 timer er derimod hårdt målt. Bærer man §14 punkt 1 (skal `CUSTOM_END_MIN_HOURS` hæves fra 1 til 12?) på de 106, skal forbeholdet med.

**Det rigtige tal at skrive i copy er derfor ikke "45 minutter" og ikke "12 timer".**
Sandheden pr. 30/8:

- Automatiske fri-agent-auktioner (ungdomsmarked, akademi-graduering): **mindst 12 timer.**
  Målt medianvarighed for ungdomsauktioner de sidste 8 dage: **1.920-2.432 minutter**
  (32-40 timer), aldrig under 1.920 minutter.
- En manager-startet auktion på en fri rytter: **mindst 12 timer** fra 25/10 (#7220), både
  som standard og med valgt sluttid. Før 25/10: helt ned til 1 time frem.
- Spillerens "45 minutter" var **resttid**, ikke total varighed. Ingen auktion i prod er
  nogensinde oprettet kortere end 60 minutter (flash 30 min er aldrig brugt, se §5).

Patch-noten (`frontend/src/data/patchNotes.js:1533` EN / `:1537` DA) siger *"Free agent
auctions (from the bank or the youth market) now run for at least 12 hours instead of 1"*.
Den **afgrænsning er teknisk korrekt** for de to nævnte flows. Fejlen er at spillerne læser
"fri agent" som *enhver* rytter uden hold, og at koden faktisk **også** giver gulvet til
manager-startede auktioner på holdløse ryttere - bare ikke når sælgeren vælger sluttid.
Copy'en beskriver altså en regel der er både snævrere og bredere end koden.

---

## 3. Hvad en fri agent præcist er

**Der findes ingen `is_free_agent`-kolonne og ingen navngiven konstant.** Den operative
definition i koden er ét udtryk:

```js
rider.team_id ? {} : { minHours: FREE_AGENT_MIN_DURATION_HOURS }   // api.js:6447
```

**En fri agent = en rytter hvis `riders.team_id` er NULL på det tidspunkt auktionen
oprettes.** Alt andet (kontraktudløb, akademi-afvisning, AI-udbud) er *veje til* den
tilstand, ikke selvstændige begreber i koden.

Målt 30/8: **1.016 frie seniorryttere** (`team_id is null and is_academy=false and
is_retired=false`) ud af **7.551** ryttere i alt. **0** frie akademi-ryttere.

De fire veje ejeren spurgte om i #4177, som koden faktisk kender:

| Vej | Findes den? | Varighed | Kode |
|---|---|---|---|
| Spiller starter auktion på en rytter der er fri nu | ja | 12t-gulv **kun** uden valgt sluttid | `api.js:6447` |
| Ungdomsmarkedet udbyder en ung rytter | ja, `is_youth=true` | 12t-gulv altid | `youthMarket.js:139` |
| Akademi-graduering / intake-udløb | ja, `expired_intake_team_id` | 12t-gulv altid | `academyGraduation.js:227` |
| Kontraktudløb → tvangsauktion | **NEJ, ikke bygget** | - | `ECONOMY_RULES.md` §5: live er stadig tavs frigivelse |

Målt: **1.421** auktioner har `is_youth=true`, heraf **1.194** med `expired_intake_team_id`
sat (intake-udløbs-kompensation, #2648).

**AFGJORT 25/10 (ejer, #7220):** 12-timers-gulvet gælder også, når sælgeren vælger sit eget
sluttidspunkt på en holdløs rytter. `CUSTOM_END_MIN_HOURS` er stadig 1 for egne ryttere.

---

## 4. Bud, minimums-step og autobud

**Modulsti (#7583):** Auktionsreglerne ligger nu i `backend/lib/auctionRules.ts`.
Henvisningerne til `auctionRules.js` og dens linjenumre nedenfor er historiske;
funktioner og runtime-kontrakter er uændrede.

### 4.1 Minimumsbud

`getMinimumAuctionBid` (`auctionRules.js:141-144`):

| Situation | Minimum |
|---|---|
| Der er allerede en byder | `current_price + 1` CZ$ |
| Ingen har budt endnu (udbudspris på egen-rytter-salg) | `current_price` (match tilladt) |

På auktionslisten og i mobilkortet vises prisforskellen fra den estimerede markedsværdi først, når auktionen har en registreret byder (`current_bidder_id`). Markedsestimatet kan stadig vises som en selvstændig værdi.

**`auctions.min_increment` er dekorativ.** Kolonnen skrives fra request-body med default 1
(`api.js:6229, 6516`), men `getMinimumAuctionBid` bruger et hardkodet `+1` og læser aldrig
kolonnen. Målt 30/8: **alle 4.483 rækker har `min_increment = 1`** - så divergensen har
aldrig gjort skade, men den er reel.

Bud skal være et **positivt heltal** (`api.js:6604`).

### 4.2 Autobud (proxy)

| Regel | Værdi | Kode |
|---|---|---|
| Tabel | `auction_proxy_bids` (`auction_id`, `team_id`, `max_amount`) | schema-snapshot |
| Sæt/opdatér | `PATCH /api/auctions/:id/proxy` | `api.js:6942` |
| Slet | `DELETE /api/auctions/:id/proxy` - **sletningen ER frigivelsen af den reserverede saldo** | `api.js:7207`, `proxyBidding.js:16-41` |
| Maks iterationer pr. cascade | **30** | `proxyBidding.js:43` |
| Loft må aldrig vises | `proxy_max`/`max_amount` er hard-blokeret i bud-timelinen | `riderBidTimeline.js:14-31` |

**Fem regler der bider:**

1. **Et proxy-loft er et reelt autobud.** Sætter du proxy uden at føre, lægges
   minimumsbuddet med det samme (`getProxyOpeningBidAmount`, `auctionRules.js:229-244`).
2. **Uafgjort går til den siddende fører.** Rammer en udfordrer *præcis* førerens loft,
   matcher førerens proxy beløbet og tager føringen tilbage uden prisstigning. En udfordrer
   skal **overgå** loftet, ikke matche det (#1091, `proxyBidding.js:172-219`).
3. **En stale proxy (loft < aktuel pris) behandles som ingen proxy** (#171,
   `proxyBidding.js:88-93`), men tæller stadig `current_price` i din forpligtelse
   (`computeReservedBalance`, `auctionRules.js:250-259`).
4. **Autobud gates mod balancen ved hver eneste iteration** (#44,
   `proxyBidding.js:49-79`) - en proxy sat før en lønudbetaling kan løbe tør midt i en
   cascade og bliver da stoppet med en notifikation, uden at rækken slettes.
5. **Cascaden ejer ALLE "du er overbudt"-beskeder** (#1740, `proxyBidding.js:135-149`), så
   en fører hvis autobud generobrer føringen ikke får en falsk overbudt-besked.

**Forlængelse kræver at føreren faktisk skiftede.** `applyLeaderShiftExtension`
(`auctionEngine.js:340-391`) sammenligner lederen før og efter hele bud+cascade-hændelsen.
Samme leder → ingen forlængelse, uanset timing. Det dræber "spam +1 CZ$ for at trække
auktionen ud"-udnyttelsen (#257).

**Målt bihang 30/8:** `auction_proxy_bids` indeholder **736 rækker**, hvoraf kun **12** hører
til en `active` auktion - **708 hænger på `completed` auktioner og 16 på `cancelled`**
(`select a.status, count(*) from auction_proxy_bids p join auctions a on a.id=p.auction_id
group by a.status`). Alle forpligtelses-beregninger filtrerer på auktions-status
(`api.js:677-686`, `loanEngine.js:22-42`, `proxyBidding.js:57-75`), så pengene er **ikke**
låst. Der findes bare ingen oprydning af rækkerne.

---

## 5. Auktions-typer der findes i skemaet

| Flag | Betydning | Målt antal i prod 30/8 |
|---|---|---|
| `is_youth` | ungdomsauktion, ingen sælger, senior-først-placering | **1.421** |
| `expired_intake_team_id` | intake-udløb; budsummen krediteres den manager (#2648) | **1.194** |
| `is_flash` | fast 30-minutters auktion | **0** |
| `is_guaranteed_sale` | garanteret salg til banken ved 0 bud | **0** |

**To af de fire er død kode i praksis.** `is_flash` sendes fra frontend
(`frontend/src/pages/RiderStatsPage.jsx:1568`) og håndteres i backend, men er aldrig blevet
brugt af nogen. `is_guaranteed_sale` **sættes ingen steder i live kode** - grep over
`backend/` finder kun læsninger (`auctionFinalization.js:1398-1477`, `riderHistory.js:64`,
`teamTransferHistory.js:140`). Hele bank-salgs-grenen i finaliseringen er derfor
uudløselig i dag.

### 5.1 Auto-accept-auktioner ([#2176](https://github.com/NicolaiDolmer/CyclingZone/issues/2176), bag `auto_accept_enabled`, beta fra 11/11)

Bygget i PR 6 (backend + migration M2, `database/2026-11-07-2176-m2-auto-accept.sql`).
PR 7 følger skærm-go 9/11: https://github.com/NicolaiDolmer/CyclingZone/issues/2176#issuecomment-6752452233. Slukket kontakt = adfærden ovenfor er uændret (bevist i
`backend/lib/autoAccept2176.test.js`). Ejer-beslutninger 6/11 og 7/11 på #2176:

Migrationen opretter en manglende `auto_accept_enabled` som `off`, så registry/liveness kan
følge kontakten efter apply; den ændrer aldrig en eksisterende værdi. Aktivering er særskilt ejer-gated.

- **Pris:** sælger kan give en listing en auto-pris Y på mindst listeprisen
  (`transfer_listings.auto_accept_price`, CHECK Y >= X; Y = X tilladt fra ejer 10/11). Med `on` er prisen synlig for alle; beta-afgrænsningen nedenfor gælder før visning og forhandling. Den sættes
  kun via `PUT /api/transfers/:id/auto-accept-price` med den pris, klienten så (forskel = 409);
  klienten kan ikke selv skrive kolonnen (trigger). Alle ændringer på en listing med auto-pris
  logges i `transfer_listing_price_log` til fair play.
- **Bud under Y** forhandles som i dag. **Bud på Y eller derover** afvises på begge tilbudsruter
  og på købers nye bud (`offer_at_auto_accept_price`) og peger på knappen.
- **Modbud:** på/over den aktuelle auto-pris afvises også modbud, accept og bekræftelse.
  En database-trigger gentager grænsen under hold-/rytter-/listing-låse; den endelige transfer-claim
  gentager den før ejerskab og betaling. Afvises den endelige claim efter bekræftelse, afsluttes
  kun det uændrede, bekræftede tilbud som withdrawn via én betinget UPDATE; samtidige nye vilkår bevares. Under grænsen og med kontakten slukket er forhandlingen uændret.
  Sælger ser listepris, auto-pris og købers bud; modbud på/over grænsen får fejlmarkering og kan ikke sendes.
- **Knappen** (`POST /api/transfers/:id/auto-accept`, RPC `start_auto_accept_auction_bid`): køberen
  vælger 30 min til 24 t **aktiv tid**; sluttidspunktet regnes med `calculateAuctionEnd` (§2),
  aldrig flash-stien. I én transaktion under holdlåse tjekkes listing, pris (forventet pris,
  ellers 409), rytterstatus, købers penge (saldo minus førende bud og autobud) og plads
  (fremtidig trup plus førende auktioner). Sælgers afgang har intet minimum (#8015). Så oprettes auktionen
  (`origin = 'auto_accept'`, `source_listing_id`, `buyer_duration_minutes`) med købers bud som
  førende bud, og listingen sættes på pause (#4211). Ingen penge flyttes ved start; buddet
  binder dem som alle andre førende bud (§8).
  Kaldet medsender `expected_rider_id`, forventet auto-pris (`expected_price`) og det redigerbare
  åbningsbud (`bid_amount`, mindst auto-prisen). Forventet pris er kun konfliktkontrol; hele buddet
  bruges til prisbånd, købsbegrænsninger og atomisk pengereservation. Legacy RPC-signaturer bevares.
  Dialogens to frie felter vælger timer/minutter; preview læser kun de fire offentlige vinduestimer
  fra `GET /api/market/auto-accept-config` og følger `calculateAuctionEnd`, inklusive nat og DST.
  Både spillerflag og konfigurationsrute kræver `market_commitment_6181`; fejl skjuler startstien.
  Dobbelt-submit, intern rytternavigation og dismiss under request blokeres. Ved submit genberegnes
  sluttiden med et frisk, eksplicit ur; ændres det viste minut/dato, opdateres preview uden request,
  og køberen skal klikke igen. Ændret pris kræver tilsvarende refresh og et nyt eksplicit submit.
  Listingens rytter er fast efter
  oprettelse, sælgeren skal være aktuel ejer, og serveren anvender markedets eksisterende prisbånd.
- **Fri trupafgang (ejer 11/11, #8015):** salg, auktion, auto-accept, bytte, fyring og kontraktudløb må føre truppen til nul, også med andre udgående handler eller udløbende kontrakter. `SELLER_SQUAD_FLOOR=0` deaktiverer afgangstjekket i både JS og SQL; et senior-antal på nul må heller ikke blokere en ungdomsrytter. Løbsminimum og varsler er information, ikke handelskrav.
  Alle egne senior-, U23-, junior- og akademiryttere kan få auto-pris i beta. Akademirytteren beholder sin status ved listing/start og graduerer atomisk til senior hos køber ved salg (#3650).
  Frigivelse og transfer muterer fortsat under de samme holdlåse som auto-accept-start. Transfer-claim gentjekker køberplads, ejerskab og auktion på selve rytteren;
  kontraktarv/gradueringspatch bevares. Med pengelåsen tændt bruger kalderen
  `auto_accept_claim_transfer_paid`: ejerskab/parkering og begge betalingsben
  gennemføres i samme transaktion under holdlåsene (A7, #2176). Parkeret salg med
  `sale_escrow_enabled` bruger den eksisterende escrow i samme transaktion, så
  sælger først får pengene ved levering. Betalingsfejl ruller også ejerskabet tilbage.
  De eksisterende audit-felter og finance-nøgler bevares. Kun RPC'ens eksplicitte
  `payment_handled` springer den efterfølgende JS-betaling over. Slukket pengelås
  bevarer det hidtidige claim og efterfølgende betalingsflow.
- **Kontaktopslag:** bekræftet off/missing bevarer legacy-stien. Opslagsfejl kastes videre
  før mutation; de må ikke vælge den ulåste frigivelses-/transfersti. Hvert opslag er friskt.
  SQL-reglerne testes i PGlite; ægte samtidighed testes separat med otte PG17-forbindelser
  i `backend/lib/autoAccept2176.pg17.test.js` (lokalt opt-in via `AUTO_ACCEPT_PG_BIN`).
  Når M3 også er tændt, håndterer M3's fælles optælling de udgående auktioner;
  alle aktive sælgerauktioner reserveres da, også dem uden bud. M2's SQL genbruger
  de samme rytter-id'er til gulv og risiko-deduplikering; JS tæller kun selv som
  fallback. Uden aktiv M3 bevares M2's optælling af auktioner med en anden byder.
  De samme ryttere må ikke tælles to gange.
- **Forudsætning håndhævet i koden:** med `market_commitment_6181` slukket svarer starten 404 (`auto_accept_disabled`), også med `auto_accept_enabled` tændt, fordi almindelige bud ellers ikke tager samme holdlås. `market_commitment_6181` tændes derfor først.
- **Bytte:** et bytte gennemføres under samme holdlåse og auktionstjek som transfer og frigivelse (`claimSwapUnderTeamLock`, RPC `auto_accept_claim_swap`).

**Beta-kontrakt, ejer 10/11:** [fem regler](https://github.com/NicolaiDolmer/CyclingZone/issues/2176#issuecomment-6773218237), [A og build-go](https://github.com/NicolaiDolmer/CyclingZone/issues/2176#issuecomment-6778060269).

- Beta betyder administrator eller `users.is_beta_tester=true`, knyttet til holdet via `teams.user_id`. Serveren læser medlemskab friskt; SQL gentager kontrollen under lås.
- I auto-accept-beta kan en beta-sælger sætte prisen. Kun en beta-køber hos en beta-sælger modtager auto-prisen og kan starte. Andre par ser ingen auto-pris og bruger almindelige bud, modbud, accept og bekræftelse, også på/over den skjulte pris.
- Startede auto-accept-auktioner forbliver offentlige. Beta-rettigheder kræves ikke for bud/autobud dér; samme penge-/pladsregler gælder alle deltagere.
- M3-beta beskytter beta-hold samt sælger, førende hold og hold med positivt autobud i aktive/forlængede auto-accept-auktioner. Den aktuelle auto-auktion er også omfattet før første deltagelse. Bindingen består efter udtræden af beta eller slukning af auto-accept-oprettelse; den ophører ved ophørt føring/autobud eller inaktiv auktion, hvis holdet ikke har anden binding.
- En ikke-beta-deltagers binding respekteres ved holdets øvrige køb og gebyrer. Beta bruger samme transaktionelle holdlås for markeds-skrivere før første deltagelse og gentjekker rækkevidden under låsen. Almindelige ikke-beta-hold uden binding får ingen nye finansielle gates.
- Et eksisterende autobud må sænkes eller genindsendes med samme loft, også hvis holdet nu er overforpligtet. Det bevarer den eksisterende frigivelsesregel i både M3-beta og global M3, også gennem upsert-RPC'ens BEFORE INSERT-sti. Det stående loft læses under holdlåsen; forhøjelser får fortsat pengetjekket.
- Transfer (A7), kontantbytte, senior-/akademifrigivelse med gebyr og scouting-oprettelse gennemføres atomisk med betalingen i beta. Kun en udtrykkelig betalingskvittering springer den gamle betaling over. Afvist betaling ruller rytter-/opgaveændringen tilbage. Almindelig auktionsoprettelse gentjekker ejerskab under samme lås; afgangsgulvet er deaktiveret (#8015).
- Den beta-afgrænsede finance-trigger stopper diskretionære debiteringer, der ville bruge en eksisterende auktionsbinding. Anlæg og staff-fratrædelse debiterer før aktivændringen; obligatoriske løn-/driftsbetalinger beholder deres regler. Ansættelse får intet nyt køb/gebyr.
- Ungdomsauktionens betaling er afregning af en eksisterende binding, ikke et nyt akademikøb. Dens kanoniske auktionspostering er derfor undtaget fra den diskretionære guard i både senior- og akademiplaceringen; ny intake er stadig beskyttet.
- Direkte Data API-læsning af `transfer_listings` kræver login og er begrænset til de hidtidige seks offentlige kolonner. Anonyme har ingen læseadgang; appens direkte forbrugere ligger bag login. `auto_accept_price` læses kun af serverrollen og vises gennem den brugerafhængige API-projektion, også hvis en klient selv vælger kolonner eller filtre.
- `on` beholder den globale M3-kontrakt; `off`/manglende beholder de gamle stier. Pengevagten og de atomiske betalinger ovenfor følger `market_atomic_payments_2176()`: ved global M3 gælder de både med auto-accept `beta` og `on`, så tænding for alle fjerner ingen pengebeskyttelse; auto-accept `off` beholder de gamle stier (#2176, 14/11). Ingen migration ændrer kontaktværdier. Auto-accept kræver M3-transport (`on`/`true`/`beta`); escrow er fortsat sin egen binære kontakt.
- Liste-/tilbudsdata projiceres pr. bruger med private HTTP-cache-headere. Listing-cachen bruger præcis samme auth-header som requesten og invalideres ved ændringer; gamle requests kan ikke genfylde en ryddet cache.
- Bevis: faktiske migrationer i `marketBeta2176*.pglite.test.js`; uafhængige PG17-forbindelser i `marketBeta2176.pg17.test.js`. Lokal test er opt-in med `AUTO_ACCEPT_PG_BIN`, ikke produktionsevidens.

---

## 6. Annullering

**En manager kan ikke selv annullere sin auktion.** Der findes ingen route til det. Kun to
veje:

| Vej | Hvem | Kode |
|---|---|---|
| Admin-annullering | admin | `auctionCancellation.js:7-123` |
| Auto-annullering før rytter-sletning | admin-sletteflow | `auctionCancellation.js:136-164` (#3594) |

Annullerbare statusser: `active`, `extended` (`auctionCancellation.js:5`). Skiftet er
atomart (`.in("status", CANCELLABLE_STATUSES)` i selve UPDATE'et) for at vinde kapløbet mod
den parallelle finalizer; taber admin kapløbet returneres `race_lost`.

Ved annullering: `pending_team_id` ryddes defensivt, **alle** unikke budgivere får en
`auction_cancelled`-notifikation, sælgeren får sin egen, og der skrives til `admin_log`.
**Ingen penge bevæger sig** - bud reserverer aldrig faktisk saldo (§8), de binder kun
disponibel balance logisk.

Finaliseringen kan **også** ende i `cancelled` uden admin, i fem tilfælde (§7): #2, #4, #5, #6 og #7. En faldet handel (ingen betaling, intet ejerskifte) lukkes altid `cancelled`, aldrig `completed`. Historik og statistik læser `completed` + `current_bidder_id` som et køb (#9390).

---

## 7. Finalisering - de otte udfald

`finalizeAuctionRecord` (`auctionFinalization.js:808-1514`). Rækkefølgen er bindende;
guards ligger bevidst før pengeflytning.

| # | Udfald (`code`) | Udløser | Linje |
|---|---|---|---|
| 1 | `already_completed` / `not_finalizable` | status ikke i `["active","extended"]` | `:818-824` |
| 2 | `cancelled_retired` | rytteren blev pensioneret mens auktionen kørte (#2918) | `:852-902` |
| 3 | ungdomsgrenen | `is_youth` → `finalizeYouthAuctionRecord` | `:924-936` |
| 4 | `cancelled_stale_owner` | rytteren skiftede ejer bag om auktionen | `:947-983` |
| 5 | `cancelled_insufficient_balance` | vinderen har ikke råd ved hammerslag | `:996-1030` |
| 6 | `squad_full` | vinderens trup er fuld ved tildeling (hard cap, ingen buffer). Status `cancelled` (#9390) | `:1037-1077` |
| 7 | `seller_squad_floor` | historisk kompatibilitet for eksplicit positivt RPC-gulv; normale kald sender nul (#8015). Status `cancelled` (#9390) | `marketUtils.js` |
| 8 | `completed` / `no_bids` / `guaranteed_sale` | normalen | `:1392`, `:1510` |

**Ungdomsgrenen, senior-først (ejer-regel 19/7, #2701):** har vinderen plads på
senior-truppen og råd, lander rytteren dér med senior-kontrakt. Er senior fuldt, falder han
til **akademiet** (8-plads-cap, ungdomskontrakt). Er begge fulde **eller** vinderen mangler
råd → auktionen annulleres og rytteren **slettes** (#2456 "usolgt = væk",
`auctionFinalization.js:514-615`). Uden bud slettes rytteren også, bag en atomar
TOCTOU-claim så et sent bud altid vinder over sletningen (`:548-562`).

**Penge:** køber debiteres, sælger krediteres, begge via
`incrementBalanceWithAudit` med `idempotency_key` pr. auktion
(`:1235-1280`, reason-koder `AUCTION_WINNER_PAYMENT` / `AUCTION_SELLER_PAYOUT`). Er der
ingen menneskelig sælger, forbliver købesummen et sink.

**Ejerskabs-skrivning verificeres.** `expectMutationAffectingRows`
(`marketUtils.js:84-93`, #3580) kræver at rytter-opdateringen faktisk ramte rækker, **før**
nogen pengebevægelse kører. Uden den kunne resten af finaliseringen køre som om handlen var
sket - netop formen på Seojun Choi-hændelsen 9/8.

**Sideeffekter ved salg:** åbne `transfer_listings` sættes til `sold`
(`marketUtils.js:106-114`), åbne `transfer_offers` og `swap_offers` sættes til `withdrawn`
(`marketUtils.js:124-143`), fremtidige `race_entries` ryddes (#1906), og
`rider_ownership_events` skrives (#3582).

**Auktion sætter transferlisten på pause (#4211, ejer-regel 3/11).** Når en manager
starter en auktion på en listet rytter, sættes listingen til `paused` (usynlig på
markedet, pris og sælger bevaret). Ved auktionsslut (`finalizeAuctionById`,
admin-annullering) går den tilbage til `open`, hvis rytteren stadig står hos sælgeren uden
ventende overgang og ikke er pensioneret; ellers `withdrawn`. Mens auktionen kører,
afviser `POST /api/transfers` en ny listing (`rider_on_auction_listing`). Auktions-cronen
afgør forladte pauser (ingen aktiv auktion). Gælder `POST /api/auctions` og
graduerings-auktioner (`createGraduateAuction`; akademiryttere må listes, #3650).
Ungdomsauktioner har ingen ejer og kan derfor ikke være listet. Kode: `backend/lib/auctionTransferListPause.ts`,
migration `database/2026-11-03-4211-auction-transfer-list-pause.sql`.

**Ejerskifte-loggen dækker alle udgange fra et hold (#6504).** Overgangen hold → intet hold
(frigivelse, akademi-frigivelse, kontraktudløb, pension, graduering, beta-reset) logges af
DB-triggeren `trg_record_rider_team_exit` (`database/2026-10-19-6504-release-ownership-trigger.sql`)
med `reason = retirement` for en pensioneret rytter, ellers `release`, og `actor_type = system`,
medmindre transaktionen har sat aktøren i `cz.ownership_actor_type`/`cz.ownership_actor_id` (#9988): managerens egen
frigivelse under holdlåsen (`auto_accept_release_paid_2176`) og hans bestilling midt i et etapeløb står som `api` med hans id.
Efter #7246-migrationen gemmer samme trigger kontrakten fra rækken **før** holdskiftet
i `rider_ownership_events.meta.contract_end_season` og `.contract_length`, også når
`contractExpiryRelease.js` nulstiller felterne i samme UPDATE. Manglende kontraktfelter
gemmes som JSON-null. Ældre events får tom `meta`; allerede slettede kontrakter rekonstrueres ikke.
Kode, der flytter en rytter til intet hold, må **ikke** skrive sin egen række (dublet),
heller ikke admin-flytningen: en admin-frigivelse logges derfor som `release`/`system`
(bevidst: tilskrivning efter UPDATE'en gav race-dubletter, Codex-review #6891). Hold → hold
og fri → hold logges fortsat
af koden selv (auktion, handel, bytte, udskudt flush, fri agent).

**Tabende budgivere får ét post-hammerslag-svar** med vinderens navn og deres eget højeste
**realiserede** bud - aldrig deres proxy-loft (`auctionFinalization.js:46-133`, #3401).

---

## 8. Penge: bud reserverer ikke saldo, de binder den

Der findes **ingen fysisk spærring** af balance ved bud. I stedet regnes en
**worst-case-forpligtelse** ved hver balance-reducerende handling.

`computeWorstCaseCommitment` (`auctionRules.js:271-300`):

| Situation | Bidrag til forpligtelsen |
|---|---|
| Fører uden proxy | `current_price` |
| Fører med proxy | `MAX(current_price, proxy_max)` |
| Ikke fører, men har proxy | `proxy_max` |
| Ikke fører, ingen proxy | 0 |

`computeAvailableBalance = MAX(0, balance − forpligtelse)` (`auctionRules.js:305-309`).

Sidebjælken, dashboardet og auktionssidens hoved bruger den samme holdafgrænsede læsning af disponibel saldo. Bundne bud vises under hovedtallet, når der er en binding. Ved bekræftet nul i bundne bud vises kontobeløbet som Saldo (#8661). Salgsprovenu, der afventer et holdskifte, har sin egen linje.
Mens holdets kontosaldo genlæses, eller hvis den læsning fejler, vises det senest kendte beløb som Saldo. Til rådighed kræver en bekræftet kontosaldo og et gyldigt svar for bindingen.
Auktionshovedet reserverer plads til begge saldolinjer under indlæsning, så handlingsknapperne bliver i samme række, når saldoen vises.

**Hvor gaten sidder:** bud (`getAuctionBidIssue`, `:166-191`), proxy-sæt
(`getProxyMaxIssue`, `:197-225`), og alle faste udgifter - lånebetaling, transfer-køb,
swap-kontant - via `getSpendIssue` (`:314-325`). Fælles fetch-helper:
`api.js:691-707` og `loanEngine.js:22-42`.

**Ved bud med proxy gates `MAX(beløb, proxy_max)`** mod balancen (`:184`), så et 50K-bud
med 600K-loft kun accepteres hvis manageren også har råd til 600K.

Målt 30/8: højeste enkelte proxy-loft i basen er **932.843 CZ$**; 80 hold har på et
tidspunkt sat mindst ét autobud.

### 8.1 Atomisk bud-gate bag `market_commitment_6181` (#6181 PR 5, #7872)

Kontakten seedes **off** af `database/2026-11-07-6181-m3-market-commitment.sql`.
Off = alt ovenfor gælder uændret (tjekket i JS, så skrevet i flere kald).
  `on` (eller `true`) bruger den globale gate. `beta` følger ejer-godkendt A i §5.1.
  Et vellykket opslag uden en række er også off. Fejler selve opslaget, er tilstanden
  ukendt: operationen stopper før en markedsmutation i stedet for at vælge den gamle
  sti. Bud og PATCH proxy læser derfor kontakten før den første skrivning.

  Et gennemført manuelt bud er stadig en succes, hvis det valgfrie medsendte autobud
  afvises af M3. Svaret er HTTP 200 med `bid_placed: true` og en `proxy_rejected`-warning
  med den eksisterende fejlkode. Den delte frontend-formatter viser den eksisterende
  lokaliserede fejl som advarsel; den rapporterer ikke det gennemførte bud som fejlet.

Tændt:
- **Bud, autobud og startbud gates i databasen** under holdlåsen (samme nøgle som
  `increment_balance_with_audit`): triggere på `auction_bids` (bud og proxy-cascade),
  `auctions` (startbyder ved POST /auctions) og `auction_proxy_bids` (nyt/hævet loft).
  Penge = samme worst case-regel som tabellen ovenfor. Et bud tager føringen i samme
  transaktion, og prisen kan ikke falde. Samtidige bud fra ét hold kan derfor ikke
  overbooke.
- **Budkontekst:** `place_auction_bid_6181` og `set_auction_proxy_context_6181` returnerer
  forgænger, accepteret pris og fører fra selve skrivningen under rækkelåsen.
  Den gatede cascade bruger denne kontekst; en tidligere JS-læsning giver ingen tie-ret.
  Et berettiget match afsluttes i samme transaktion som det accepterede bud/åbningsbud,
  før resultatet publiceres. Ikke-stigende gentagelser afvises under låsen.
  Kvitteringen angiver afsluttet match eller kendt afvisning; JS gentager ikke afgørelsen.
- **Proxy-oprettelse:** `set_auction_proxy_context_6181` gemmer loft og eventuelt åbningsbud i
  samme transaktion. `set_auction_proxy_6181` bevarer den eksisterende void-signatur som wrapper.
  Fejl bevarer den foregående proxy-tilstand.
  Den gatede cascade bruger databasens føreropdatering; legacy-stien synkroniserer fortsat i JS.
- **Budgrænser:** første bud uden eksisterende fører kan ramme startprisen. Almindelig
  lighed med en eksisterende føring kræver samme førende hold, også for proxy-bud.
  Den særskilte #1091-match bruger `match_auction_proxy_tie_6181`: accepteret budkontekst,
  præcist proxy-loft samt CAS på forventet pris og fører under rækkelåsen. Penge og den
  nye plads kontrolleres før førerskiftet; skift og proxy-bud er én transaktion.
  Gyldig auktionsstatus kontrolleres under rækkelåsen; efterfølgende sync gælder kun aktive/forlængede auktioner.
  `try_auction_proxy_tie_6181` tager en eventuel ekstra holdlås uden at vente.
  Optaget lås giver rollback/retry af accepten. Kendt penge-/pladsafvisning af selve
  match-delen bevarer det accepterede bud; andre fejl ruller hele operationen tilbage.
- **Cascade-afvisninger:** ændret pris/fører genlæses før næste forsøg. En penge-/pladsafvist
  proxy udelukkes i denne kørsel, også når den forsvarer føringen; øvrige gyldige bud fortsætter.
  Inaktiv/udløbet auktion stopper forløbet, ukendte DB-fejl kastes videre. Afvist skrivning
  giver ingen match-/succesbesked. De nye RPC'er er service-only; off-stien er uændret.
- **Plads:** fremtidig senior-trup (`future_count`) + førende auktioner + 1 må ikke
  overstige loftet. Et forsvarsbud (holdet fører allerede) blokeres aldrig på plads.
  Et autobud uden føring optager ingen plads (ejer-spørgsmål 7 er ubesvaret).
- **Undtagelse, ungdomsauktioner:** pladsen tjekkes kun i ruten (akademi-loftet
  afhænger af alder); pengene gates altid.
- **POST /auctions:** startbyderen skal have penge (worst case, også autobud uden
  føring) og plads, ikke kun en advarsel.
- **Transfer-bekræftelse** tæller købers førende auktioner som pladser. Med auto-accept også tændt gentager
  transfer-claimet købers disponible saldo under holdlåsen og betaler, før låsen
  slippes (`auto_accept_claim_transfer_paid`). Det gælder både direkte og parkeret
  salg, med og uden escrow, så et samtidigt startbud og et direkte køb ikke begge
  kan bruge de samme penge. Refunderede eller allerede betalte handler genoptages ikke.
- **Fyring** (senior og akademi): frikøbsgebyret tjekkes mod disponibel saldo
  (`insufficient_available_balance`), som de andre faste køb.
- **Forlængelse** (også med kun auto-accept tændt): et sent bud forlænger aldrig auktionen forbi
  sæsonskiftet (`fetchSeasonTransitionBoundary`); sluttiden holdes på sidste hele minut før grænsen.
- **Sælgers afgang:** intet minimum (#8015). Udgående auktioner tælles fortsat til køberplads og markedets øvrige reservationer.
- Fejl bruger de eksisterende fejlkoder (`insufficient_balance_after_bids`,
  `insufficient_balance_after_proxy`, `start_bid_exceeds_balance`, `squad_full_bid`,
  409 `price_changed`).
- Andre udgifter (køb, gebyrer) tjekker stadig i JS før låsen; finalize-gaten står
  som sidste værn.

---

## 9. Trup-lofter

Fra udrulningen har hver trup 30 pladser og klubben højst 60 ryttere på tværs (#8034). Nye bud og køb kræver plads under begge grænser. En ført auktion reserverer plads under begge lofter for alle erhvervelsesveje under holdlåsen. Et førerskift frigiver den gamle reservation. Ved overdragelse bruges auktionens egen reservation, også ved afventende registrering. Et bytte én for én er tilladt ved og over lofterne, når ingen trup vokser, også mens et tidligere bytte afventer registrering. Vokser en trup, gælder loftet fortsat. Hvis en afventende rytterregistrering er årsag til afvisningen ved klubloftet, angiver beskeden, at registreringen først skal gennemføres. Begge ben ligger under samme transaktionslås. Intern flytning ændrer ikke klubtallet, men kræver plads i måltruppen. Automatisk oprykning kan overskride trupgrænsen uden at udløse sanktioner. Den gamle trupbøde og tvangssalgskørsel stopper fra sæson 6.

| Regel | Værdi | Hvor låst | Fil |
|---|---|---|---|
| `MAX_SQUAD_SIZE` (senior, alle divisioner) | **30** | #838 | `marketUtils.js:9-15` |
| Roster-gulv pr. division | **0** | fjernet 5/6 2026 | `marketUtils.js:6-15` |
| `MIN_RIDERS_FOR_RACE` | **8** | #2748 | `marketUtils.js:25` |
| `ACADEMY.SLOTS` | **8** | - | `academyFlag.js:11` |
| `TRANSFER_WINDOW_SOFT_CAP_BUFFER` | **2** | #267 - **dødt**, vinduet findes ikke | `marketUtils.js:23` |

**Pladsreservation pr. auktion man fører (#1694).** `getAuctionBidSquadBlock`
(`auctionRules.js:358-376`) reserverer én plads pr. auktion manageren fører - worst case
vinder han dem alle. Et forsvarsbud på en auktion man **allerede** fører reserverer ikke en
ekstra plads, så et forsvar blokeres aldrig.

**Ungdomsauktioner har en løsere gate.** `getAuctionBidRoomBlock`
(`auctionRules.js:387-415`, #2701) blokerer kun når **både** senior og akademi er fulde.
En ungdomsreservation følger afviklerens aktuelle sæsonalder, også når den kommende sæson bruges i sæsongabet. En ældre føring uden lagret reservation får seniorplads, hvis den stadig er ledig efter eksisterende reservationer. Ellers tæller føringen i den alderssvarende ungdomstrup.
Ved afvikling af et allerede accepteret bud tæller et udskudt bytte efter den aftalte registrering for både klub- og trupgrænsen. Det gælder også, når det indgående ben registreres først. Genkørsel efter leveret ungdomsrytter fortsætter den idempotente debitering.

**Tællegrundlaget er `future_count`** = ejede nu − på-vej-væk + på-vej-ind
(`getTeamMarketState`, `marketUtils.js:200-267`). Akademi- og pensionerede ryttere tæller
ikke mod senior-cap (#1308/#2748). **Samme tæller bruges i bud-gaten og i finalize-gaten** -
det er hele pointen efter divergensen 22/6 (§12).

**Sælgers afgang (#8015, ejer 11/11):** intet minimum. `MIN_RIDERS_FOR_RACE` tilhører løb og information; `SELLER_SQUAD_FLOOR=0` slår handelsgulvet fra. Salg, auktion, auto-accept, bytte, fyring og kontraktudløb må efterlade nul ryttere. Akademi/U23/junior må handles uden seniorryttere. Køberlofter, penge, ejerskab, etapeløbsparkering og gebyrer er uændrede.

**Restrisiko der bevidst ikke er dækket** (`auctionRules.js:354-357`): fyldes truppen via en
**anden** kanal (akademi-graduering) efter manageren allerede fører en auktion, kan finalize
stadig afvise. Finalize har sin hard-gate som defense-in-depth.

**Kontrakt-livscyklus ved sæsonskifte (#1150/#2744/#1720):** tre stier. `extend-contract`
(manuel, spilleren trykker "forlæng" i UI). `contractExpiryRelease.js` frigiver en rytter
uden kreditering når kontrakten udløber uden forlængelse (§8, `ECONOMY_RULES.md:117`).
`aiContractAutoRenewal.js` gør det samme for AI-hold, som ingen manager har til at trykke
"forlæng" — samme prissætning som extend-contract, ingen pengeomkostning.

---

## 10. Udskudte holdskifter under etapeløb

**Brugt løbsdag følger rytteren (#5860, ejer-go 30/9).** En gennemført udskudt handel overfører ejerskabet som hidtil. Køberen kan udtage rytteren på senere løbsdage, men ikke genbruge en løbsdag rytteren allerede kørte for sælgeren. Afsluttet løb og opryddede/uegnede gamle entries er ikke bevis for en fri dag; faktisk deltagelse læses uafhængigt af hold. Kontrakt og håndhævelse: [RACE_ENGINE_RULES](RACE_ENGINE_RULES.md), [CALENDAR_RULES §8](CALENDAR_RULES.md#8-rytterbinding-og-trupkrav). Ingen nye handelsfrister eller udsættelser indføres.

**Model B (ejer 29/6 2026, option c, #1995):** handel og betaling sker **straks**, men selve
holdskiftet parkeres hvis rytteren er midt i et aktivt fleretape-løb.

| Element | Regel | Fil |
|---|---|---|
| "Aktivt fleretape-løb" | `race_type='stage_race'` AND `status != 'completed'` AND `stages_completed > 0` | `stageRaceTransferDefer.js:14-17, 41-46` |
| Parkering | `riders.pending_team_id` sættes; `team_id` rører sig ikke | `auctionFinalization.js:1162` |
| Flush | ved løbs-finalisering, fra `raceRunner.js` | `stageRaceTransferDefer.js:159-197` |
| Overlap-guard | rytter i **flere** aktive etapeløb flushes først når det **sidste** finaliseres | `:180-186` |
| TOCTOU-guard | flush kun hvis `pending_team_id` stadig peger hvor kalderen læste | `:100-109` |
| Selv-heling | periodisk sweep hvert **300. sekund** | `deferredTransferHealSweep.js:29-50`, `cron_checkins` job-slug `deferred-transfer-heal` |

Hele det aktive løb krediteres sælgeren; først næste løb tilfalder køberen.

**En parkeret rytter er købers og kan ikke frigives eller handles igen (#6181, pengelås PR 1).**
Mens `pending_team_id` er sat, står `team_id` stadig på sælgeren, men køberen har betalt. I det
vindue afviser backenden med HTTP 409:

| Handling | Rute | Fejlkode |
|---|---|---|
| Fyre rytteren (og prisoverslaget for det) | `POST /riders/:id/release`, `GET /riders/:id/release-quote` | `rider_pending_transfer_release` |
| Sætte rytteren til salg | `POST /transfers` | `rider_pending_transfer_trade` |
| Give et direkte tilbud | `POST /transfers/offer` | `rider_pending_transfer_trade` |
| Give et tilbud på en salgsliste | `POST /transfers/:id/offer` | `rider_pending_transfer_trade` |

Reglen ligger i `parkedRiderGuard6181.js` og kaldes før ruten skriver noget. Bagved ligger to
skrive-værn mod kapløb: frigivelsen skriver kun hvis `pending_team_id` stadig er tom, og
`executeTransferOffer` flytter kun en rytter der ikke allerede er parkeret. Et tilbud der blev
givet før parkeringen, kan altså ikke gennemføres bagefter; det afvises med `stale_rider_state`,
og ingen penge flyttes.

**Sælgers penge låses til holdskiftet (#6181, pengelås PR 3, bag kontakten `sale_escrow_enabled`, tændt 15/11 2026).**
Med kontakten tændt betaler køberen stadig ved handlen, men ved en parkeret handel (transfer,
bytte med kontanter, auktion med en sælger) ligger beløbet i `sale_escrows`, og sælgeren
krediteres først når rytteren faktisk skifter hold. Ved øjeblikkeligt skifte er intet ændret.

| Element | Regel | Fil |
|---|---|---|
| Lås | køberen trækkes og beløbet låses i ét `hold_sale_escrow`-kald (samme finance-nøgler som i dag) | `saleEscrowFlow6181.js` `saleEscrowPayment` |
| Udbetaling | flush/heal flytter rytteren og krediterer sælgeren i ét `settle_sale_escrow`-kald; et bytte udbetales først når begge ryttere er flyttet | `releaseSaleEscrowForFlush` |
| Fejlet lås | fejler låsen efter parkering, fjerner `sale_escrow_undo_failed_hold` parkeringen igen, så rytteren aldrig flyttes uden betaling; gælder transfer, auktion og bytte | `saleEscrowPayment` |
| Refusion | frigives en solgt, ventende rytter (pension, kontraktudløb), får køberen pengene tilbage. I refusionens transaktion gendannes trup, kontrakt og graduering, tilmeldinger på et andet hold end rytterens ryddes, handlens status sættes (transfer og bytte `withdrawn`, auktion `cancelled`), og begge parter får besked præcis én gang | `refundSaleEscrowsForReleasedRiders`, triggeren `sale_escrow_restore_on_refund` |
| Sikkerhedsnet | heal-sweepet afregner enhver holdt escrow, der kan afregnes, også efter at kontakten er slukket igen; beta-reset gør det samme | `reconcileHeldSaleEscrows` |
| Vagter | sæsonskiftet venter på holdte escrows (`no_deferred_transfers`); invariant H i `ownershipInvariantWatch` melder en escrow, der ikke er afregnet efter 48 t uden et aktivt løb | `seasonTransitionReadiness.js`, `ownershipInvariantWatch.ts` |
| Fast regel: intet tvunget sæsonskifte | et sæsonskifte tvinges aldrig igennem, mens der står låste salg (ejer 13/11). `POST /api/admin/season-transition` med `force` afvises med 409 `held_sale_escrows`, så længe en escrow er holdt; kan tabellen ikke læses, afvises force også | `countHeldSaleEscrowsForForce` (`saleEscrowView6181.js`) |
| Visning (udgave A, ejer 13/11) | saldoen er det, holdet kan bruge; under den står "+X CZ$ låst" i menuen, på dashboardets saldokort og på Økonomis saldokort. Økonomi viser boksen "Låst til holdskifte" med én linje pr. salg: rytter, løb, hvor mange dage løbet har tilbage, beløb og "Udbetales, når rytteren skifter hold". Kilde: `GET /api/me/locked-sales` (eget hold). Intet låst = intet vist | `saleEscrowView6181.js`, `LockedSaleEscrows.tsx` |
| Beskeder til sælgeren | ved en låst transfer eller auktion: "X er solgt for Y CZ$. Pengene er låst og udbetales, når han skifter hold efter sit etapeløb." Ved udbetalingen: "X har skiftet hold. Y CZ$ er nu på din saldo." Samme besked sendes, når admin frigiver et fastlåst bytte (`release`), og nævner kun sælgerens ryttere, der faktisk har skiftet hold. Undtagelse: er ingen af sælgerens egne ryttere leveret, udbetales pengene uden besked (teksten ville være forkert). Refusion giver ingen udbetalingsbesked. Er handlen ikke låst, er beskederne de samme som før | `isSaleLockedForDeal`, `notifySellerSaleEscrowReleased` (`onlyDelivered`) |
| Hjælp | `transfers.midRaceTransfers` (sælger betales straks) vises med kontakten slukket, tvillingen `midRaceTransfersEscrow` med kontakten tændt | `helpFlagGates.js` |
| Gentagelse | en handel med en escrow betales aldrig igen af den gamle sti; er escrow'en refunderet, er handlen annulleret (rytteren flyttes ikke, ingen betaler). Databasen afviser en sælger-kredit efter en refusion under holdlåsen | `saleEscrowStatusForDeal`, `2026-11-07-6181-sale-escrow-m2-guards.sql` |
| Beta-nulstilling | stopper, før noget røres, hvis der findes fastlåste bytter, så en senere refusion ikke lægger gammel betaling oven i den nye startsaldo | `betaResetService.js` |
| Fastlåst bytte | én rytter leveret, den anden mistet: heal-sweepet kan ikke afregne det. Admin afgør det med `GET /api/admin/sale-escrows` og `POST /api/admin/sale-escrows/:id/resolve` (`release` krediterer modtageren, `refund` giver betaleren beløbet tilbage; ingen rytter flyttes). Efter en `release` får modtageren (sælgeren) udbetalingsbeskeden "X har skiftet hold. Y CZ$ er nu på din saldo." med kun de af sælgerens ryttere, der er leveret; er sælgerens egen rytter ikke leveret, udbetales der uden besked. Beskeden er best-effort og ændrer aldrig afgørelsen | `resolveStuckSaleEscrow`, `resolve_stuck_sale_escrow`, `notifySellerAfterAdminRelease` |

Nuværende parkeringer får ingen tilbagevirkning: sælgeren af en handel fra før kontakten blev
tændt, er allerede krediteret. Visning, beskeder og hjælp står i tabellen ovenfor.

Målt 13/11: **1 rytter står parkeret** (`select count(*) from riders where pending_team_id
is not null`; 30/8 var det 0). Heal-sweepen tjekkede sidst ind 20:46:20 UTC med forventet kadence 300 sek.

Sweepen findes fordi flushen kun kaldes fra ét sted: Vasco Fernandes stod parkeret
22/6→4/8 (over 40 dage) med en betalt, aldrig-leveret handel, og spilleren rapporterede det
selv i Discord (#3330, `deferredTransferHealSweep.js:1-22`).

### 10.1 Frigivelse midt i et etapeløb venter (#8153, bag kontakten `release_defer_8153`, tændt for alle 19/11)

Slukket (seed `off`; kun `on` tænder, `beta` tæller som slukket) frigives en rytter straks som i dag. Tændt: fyrer holdet en rytter, senior eller ungdom (#9988), der kører et aktivt etapeløb (samme afgrænsning som tabellen ovenfor, og holdet er ikke afmeldt løbet), bestilles frigivelsen i stedet. Rytteren kører løbet færdigt og forlader holdet efter sidste etape.

| Element | Regel | Fil |
|---|---|---|
| Bestilling | `POST /riders/:id/release` (senior) og `POST /riders/:id/academy-release` (ungdom, #9988) opretter én aktiv række i `pending_rider_releases`; `team_id` rører sig ikke. Prisoverslaget (`release-quote`, `academy-release-quote`) viser `pendingRace` | `riderReleaseDefer8153.js` `orderPendingRelease`, RPC `order_rider_release_8153` |
| Gebyr | samme buyout-gebyr som en almindelig frigivelse trækkes straks, i samme transaktion som rækken, med nøglen `rider_release_pending:<række-id>`. Saldo minus bundne penge skal kunne bære det | `order_rider_release_8153` |
| Endelig | en bestilling kan ikke fortrydes, og gebyret refunderes ikke. En ny bestilling på samme rytter afvises (409 `rider_release_already_pending`) | samme |
| Truppen | rytteren tæller i truppen, til han er væk. I gulvtjekket ved næste frigivelse tæller holdets ventende frigivelser som afgående. Gulvet gælder seniortruppen: en ungdomsrytter er ikke bundet af det og tæller ikke som senior-afgang (#9988) | `countPendingReleasesForTeam`, `order_rider_release_8153` |
| Udførelse | ved løbets finalisering frigives rytteren som ved en almindelig frigivelse (hold og kontrakt ryddes, han står som senior uden akademi), åbne salgsopslag lukkes, fremtidige løbstilmeldinger ryddes, og holdet får besked. Kører han et andet aktivt etapeløb, venter den til også det er slut | `executePendingReleasesForRace` (`raceRunner.js`), RPC `execute_pending_rider_release_8153` |
| Sikkerhedsnet | heal-sweepet (hvert 300. sekund) udfører enhver bestilling, hvis løb er slut, også med kontakten slukket. Har rytteren forladt holdet ad en anden vej, lukkes rækken som `cancelled_by_system` uden at røre ham | `runPendingReleaseHealSweep` |
| Låst af "Træn nu" (#9499, ejer 17/12) | har rytteren en plads i et løb, der ikke er startet, på låsens dato, venter frigivelsen, til løbet er kørt; heal-sweepet udfører den derefter. Det samme gælder et parkeret holdskifte, både når etapeløbet afsluttes og i heal-sweepet. Kan låsen ikke læses, sker intet for ham i den kørsel. Afvisningerne og mærket på Mit hold nævner det løb, han faktisk forlader holdet efter | `findTrainNowHoldRace` (`lockedRiderRace9499.js`), `flushDeferredTransfersForRace`, `raceNameHeLeavesAfter` |
| Udtagelsen imens (#9499, ejer 22/12) | står den låste rytter allerede i løbet, og er han solgt eller fyret, må holdet gemme udtagelsen både med ham og uden ham. Han kan aldrig sættes ind i et løb, han ikke stod i. En låst rytter, der bliver på holdet, kan stadig hverken ind eller ud | `leavingLockedIds` (`raceSelection.js`) |
| Spærret imens | salg, transferliste, tilbud, bytte og auktion (409 `rider_pending_release_trade`); trupskifte, fx nedrykning til akademiet (409 `rider_pending_release_squad`); udtagelse til løb efter det igangværende (409 `selection_rider_leaving`). Ved bestillingen lukkes åbne opslag og tilbud på ham | `getPendingReleaseTradeIssue`, `getPendingReleaseSquadIssue`, `getPendingReleaseSelectionIssue` |
| Hård grænse | triggeren `riders_pending_release_guard_8153` afviser ethvert skift af `team_id`, `pending_team_id`, `is_academy` eller `squad`, mens rytteren har en aktiv række, uanset sti | `database/2026-11-15-8153-pending-rider-releases.sql` |
| Uafhængigt af kontakten (#9258) | kontakten styrer kun, om manageren kan bestille. Systemets egne ventende frigivelser (pension, kontraktudløb, akademi) afviser også handel, auktion, bud, autobud, trupskifte og udtagelse til senere løb, når den er slukket | `riderReleaseDefer8153.js`, `riderRelease8153.js` |
| Auktion (#9258) | triggeren `zz_pending_release_auction_guard_9258` afviser en ny auktion på en ventende rytter, og en frigivelse oprettes ikke, mens han er på en aktiv auktion | `database/2026-12-16-9258-atomic-system-release.sql` |
| Sæsonskifte | venter på ventende frigivelser; `force` afvises med 409 `pending_rider_releases`, så længe der står nogen | `seasonTransitionReadiness.js`, `countPendingReleasesForTransition` |
| Visning | `GET /api/me/pending-releases` giver holdets ventende frigivelser med løbets navn | `loadPendingReleasesForTeam` |
| Beta-nulstilling | tømmer tabellen, før rytterne flyttes | `betaResetService.js` |

---

## 11. Gates mod misbrug

### 11.1 "Kun ÉN vej ad gangen"

Fire symmetriske gates deler samme kilde, `getActiveAuctionRiderIds`
(`marketUtils.js:150-160`):

| Gate | Blokerer | Kode |
|---|---|---|
| `getTransferAuctionConflict` | køb/tilbud på rytter med aktiv auktion | `auctionRules.js:71-79` (#1748) |
| `getSwapAuctionConflict` | byttehandel med rytter på aktiv auktion | `:49-62` (#1089) |
| `getReleaseAuctionConflict` | at **fyre** en rytter på aktiv auktion | `:90-98` (#3963) |
| `getAuctionStartSwapIssue` | auktion på rytter du selv har tilbudt i et åbent bytte | `:105-113` |

Sidstnævnte blokerer bevidst **ikke** på "rytteren er ønsket i andres byttetilbud" - ellers
kunne enhver låse andres ryttere ude af markedet ved at sende byttetilbud
(`auctionRules.js:100-104`).

Ved vinduesluk bruger `squadEnforcement.js` også `getActiveAuctionRiderIds`.
Automatiske køb og salg springer aktive og forlængede auktioner over uanset
`auction_no_fall_9390`. Manglende salgskandidater udskyder salget som ved
etapeløb. Ved tvangssalg flytter `squad_auto_sale_atomic` præcis én rytter
fra sælgeren og krediterer holdet via `increment_balance_with_audit` i samme
transaktion (#9618 F4). En afvist flytning eller postering ruller begge dele
tilbage. Nøglen `squad_auto_sale:<window_id>:<rider_id>` forhindrer dobbelt
kredit ved genkørsel. Oprydning i løbstilmeldinger og salgsannoncer følger
efter et gennemført salg.

### 11.2 Øvrige start-gates (`getAuctionStartIssue`, `auctionRules.js:12-33`)

- `rider_retired` - pensionerede ryttere kan ikke auktioneres.
- `rider_is_academy` - et **fremmed** akademi-prospekt kan ikke auktioneres; sit **eget**
  kan (ejer-direktiv 17/8, #3650). Salget graduerer atomisk til senior hos køberen.
- `rider_pending_transfer` - en rytter der allerede er på vej til et andet hold.
- Unik DB-constraint `uniq_auctions_one_active_per_rider` fanger dobbeltklik som 409
  (`api.js:6528-6530`).

### 11.3 Rate limits (`backend/lib/rateLimiters.js`)

| Limiter | Grænse | Rammer | Linje |
|---|---|---|---|
| `bidLimiter` | **60 pr. 60 sek.** | `POST /auctions/:id/bid`, `PATCH /proxy` | `:53-59` |
| `marketWriteLimiter` | **30 pr. 60 sek.** | auktions-oprettelse, transfers, swaps, lån, `DELETE /proxy` | `:64-70` |

Nøgle er bruger-id når det findes, ellers IP normaliseret til /64
(`userOrIpKey`, `:22-25`). Lageret er **in-process** - en horisontal skalering af backenden
kræver et delt lager (`:4-6`).

### 11.4 Nykonto-gates (`newAccountGates.js`) - alle SLUKKET i prod

| Nøgle | Prod-værdi 30/8 | Effekt når tændt |
|---|---|---|
| `loan_gate_min_race_days` | **0** | lån kræver X kørte løbsdage |
| `loan_gate_min_account_age_days` | **0** | lån kræver X dages konto |
| `transfer_cooldown_hours` | **0** | store udgående overførsler spærres for nye konti |
| `transfer_cooldown_amount_czk` | **0** | beløbsgrænsen for ovenstående |

Målt med `select key, value, updated_at from app_config where key in
('loan_gate_min_race_days','loan_gate_min_account_age_days',
'transfer_cooldown_hours','transfer_cooldown_amount_czk')`: rækkerne findes, alle med
`updated_at` **3/8 2026 17:53 dansk tid** (15:53 UTC), og alle på slukket-værdien.
Kontrakten er "0 på alle en gates nøgler = hele gaten slukket"
(`newAccountGates.js`).

Alle gates er **fail-open** ved infrastruktur-fejl (`newAccountGates.js`) - en
knækket config-læsning må aldrig blokere et lovligt bud.
En tredje gate (auktions-adgang for nye konti, #3134) er fjernet i #7336; dens
`app_config`-række `auction_entry_gate_enabled` findes stadig i databasen, uden læser.

### 11.5 Gæld og pause

- **Dækkede køb (#9670).** Et hold kan byde, ændre sit autobud og købe en rytter,
  også ved gæld over loftet eller gentagne nødlån. Det gælder ligeledes ved en
  eksisterende `transfer_frozen`-markering. Dækning efter reservationer, markedspause og
  øvrige uafhængige krav gælder fortsat. Holdet kan også sælge på auktion og sætte ryttere
  på transferlisten (ejer 23/12). Er kontoen også spærret (`is_frozen`), kan holdet stadig
  hverken købe eller oprette salgsopslag. Ruterne tjekker ikke `is_frozen` alene.
  Bytte er åbent, også uden egen betaling (ejer 23/12). `transfer_frozen` lukker kun
  for nye lån.
- **Markeds-pause** (`marketPause.js`): tre niveauer `none`/`auctions`/`all`. Ved genstart
  skubbes alle auktioners `calculated_end` frem med pausens varighed, så budgivere beholder
  deres resttid (`shiftCalculatedEnd`, `:31-36`). Målt 30/8: `market_pause_level = 'none'`.

### 11.6 Startpris-båndet

`getAuctionStartPriceIssue` (`auctionRules.js:120-137`): **egen rytter maks 1× værdi**;
**fri/AI-rytter mindst 1× værdi**. Detaljer og den åbne designkritik hører til
[`ECONOMY_RULES.md`](ECONOMY_RULES.md) §3.1 - gentag dem ikke her.

---

## 12. Fair play - [#3138](https://github.com/NicolaiDolmer/CyclingZone/issues/3138) er eneste værn

Ejeren fravalgte prisloftet, så der findes i dag **ét** aktivt fair-play-værn på markedet:
det daglige scoring-sweep.

| Element | Værdi | Kilde |
|---|---|---|
| Cron | dagligt, job-slug `fairplay-scoring`, kadence **86.400 sek.** | `cron_checkins`, målt 30/8 20:21 UTC |
| Tabel | `fairplay_flags` (RLS-låst, ejer-only) | `fairplayFlagsCron.js:1-10` |
| Flag-tærskel | **0,35** (`app_config.fairplay_flag_threshold`, sat 6/8) | `fairplayScoring.js:37-39` |
| Værdistrøm-gulv | **50.000 CZ$** | `fairplayScoring.js:33` |
| Værdistrøm-mætning | **250.000 CZ$** | `:36` |
| Tragt-minimum | **100.000 CZ$** | `:47` |
| Kalibreret prisbånd | gulv **10 %**, loft **2,2×** værdi | `:42-43` (#3231, P05/P95) |
| Identitets-vægte | `first_seen_at_match` 0,9 · `ip_exact_low_fanout` 0,7 · `ip_prefix` 0,5 · `signup_proximity` 0,5 · `email_username_similarity` 0,4 | `fairplayScoring.js:54-60` |
| Engangs-mail-styrke | 0,55 (kendt domæne) / 0,30 (regex-match) | `fairplayFlagsCron.js:44-50` |

**Ingen automatisk sanktion.** Systemet flagger; ejeren afgør (#3138 eksplicit ikke-mål).

> **Kommende ændringer (åben PR).** Tallene i tabellen ovenfor er målt mod `main` 30/8. PR [#4473](https://github.com/NicolaiDolmer/CyclingZone/pull/4473) (`#3818`) rører præcis `fairplayScoring.js` og `fairplayFlagsCron.js` og ændrer tre af dem: den tilføjer et retningssignal `directional_value_flow`, giver identitets-komponenten et gulv i værdi-multiplikatoren, og retter et join i `normalizeTransactions` der gjorde at detektoren **aldrig så direkte handler** (141 af 141 accepterede direkte handler i 90-dages-vinduet blev sprunget over). Lander #4473, skal denne tabel måles om i samme PR, jf. hard rule 30 led (c).

**Målt tilstand 30/8:** `fairplay_flags` indeholder **28 flag, heraf 24 med status `new`**;
seneste flag oprettet **28/8 15:49 dansk tid**. Cron'en tjekkede ind samme dag 22:21 dansk
tid, så pausen i flag-produktionen betyder "ingen nye sager over tærsklen", ikke "død cron".

**Prisbåndet ved handel er slukket.** `transferPriceBand.js` (#3133) læser to nøgler; målt
30/8: `transfer_price_floor_pct = 0` og `transfer_price_cap_multiple = null`, hvilket
er **DISABLED** (`transferPriceBand.js:40-67`). Prisbånds-gaten på egen-rytter-startpris
(`api.js:6398-6408`) og på handler er altså en no-op i dag. Læsningen er bevidst fail-safe
mod DISABLED, ikke mod aktiv (`:61-66`).

**Auktions-gebyr ([#2452](https://github.com/NicolaiDolmer/CyclingZone/issues/2452)) er
ikke bygget.** Ejer-ønske 13/7: gratis at auktionere til ≤ 50 % af værdi, gebyr derover.
Issuet er stadig åbent med `needs-decision`. Der findes ingen gebyr-kode i
`api.js`s auktions-oprettelse.

---

## 13. Rytter-udlån findes ikke

`backend/lib/loanEngine.js` handler om **pengelån**, ikke om at leje ryttere ud
(`loanEngine.js:1-8`). Udlåns-featuren er **afviklet**: `loan_agreements`-tabellen er
droppet (#1994, `betaResetService.js:435`, `exportPopulationSnapshot.js:246`). Verificeret
mod prod 30/8: de eneste lån-tabeller er `loans` og `loan_config`.

Lån påvirker holdets købekraft. Gældsmarkeringen lukker stadig for nye
lån (§11.5). Satser og
lofter hører til [`ECONOMY_RULES.md`](ECONOMY_RULES.md); de er læst i `loan_config` og
gentages ikke her.

---

## 14. Hvad der IKKE er fastlagt - kræver ejer-beslutning

Hver post er **én** ting der skal afgøres, med de målte tal indbygget.

1. ~~Skal 12-timers-gulvet også gælde spiller-valgte sluttidspunkter på holdløse ryttere?~~
   **Afgjort 25/10: ja, altid** (#7220, se §2.3).
2. **Hvad er den kanoniske definition af "fri agent" i spiller-vendt tekst?** Koden kender
   kun `rider.team_id IS NULL`. Ejerens eget spørgsmål fra 24/8 er ubesvaret, og patch-noten
   afgrænser til "banken eller ungdomsmarkedet", hvilket hverken matcher koden eller
   spillernes læsning.
3. **Skal `duration_hours = 1` blive stående?** Prod-configen har stået på 1 time siden
   28/6 mens kode-defaulten er 6. Spilleren egomadsen formulerede valget i #4177: belønne
   konstant tilstedeværelse, eller sikre at alle der er online 1-2 gange dagligt kan nå at
   byde. Ejeren har selv foreslået forum-indlæg + afstemning; det er ikke sket.
4. **Skal auktions-gebyret (#2452) bygges, og efter hvilken kurve?** Ejer-ønsket er 13/7;
   der er ingen gebyr-kode i dag, og designarbejdet (benchmark, kurve, simulering mod ægte
   population) er ikke udført.
5. **Skal prisbåndet ved handel tændes?** Nøglerne findes og er kalibreret (gulv 10 %, loft
   2,2× fra #3231), men står på `0` / `null` i prod. Ét tal-par mangler at blive sat.
6. **Skal `is_flash` og `is_guaranteed_sale` slettes?** Begge har 0 rækker i hele basen;
   flash har en frontend-indgang, garanteret salg har ingen skriver overhovedet. Enten
   færdiggøres de, eller også fjernes koden.
7. **Skal `min_increment` respekteres eller fjernes?** Kolonnen skrives men læses aldrig;
   `getMinimumAuctionBid` bruger hardkodet +1.

---

## 15. Fejl området historisk har lavet

Alle med postmortem i `.claude/learnings/`.

| Dato | Fejl | Læring |
|---|---|---|
| 7/5 | Auktions-tider regnet i UTC frem for CET | `2026-05-07-auction-timezone-utc-vs-cet.md`. Al vindue-matematik skal gå gennem `Europe/Copenhagen` |
| 8/5 | **Reserved balance ignorerede proxy-loftet.** En 200K-proxy på en 50K-auktion talte som 50K → over-forpligtelse der først fejlede ved finalisering | `2026-05-08-reserved-balance-proxy-blind-spot.md`. **Ny state-bærende feature kræver audit af ALLE eksisterende validerings-callsites** - grep alle `balance`-gates i samme PR |
| 8/5 | Stale vinder-proxy brød cascade-loopet uden modbud | `2026-05-08-proxy-bidding-stale-winner-proxy.md` |
| 12/6 | **No-bid-auktioner lignede "salg til ingen".** `current_price` nulstilles aldrig ved 0 bud, så to historik-byggere sendte events med køber=null og den umødte startpris | `2026-06-12-no-bid-auction-phantom-sale.md`. `completed` betyder **ikke** "handlet" |
| 22/6 | **Bud-gaten og finalize-gaten divergerede** efter transfervinduet blev afskaffet. UI lod dig byde (warning), finalize afviste hårdt. Spillere kunne tabe auktioner de førte | `2026-06-22-auction-gate-divergence-after-window-removal.md`. Rettet i #1694: nu deler begge `future_count` og reserverer én plads pr. ført auktion |
| 3/7 | **To accessorer til samme afskaffede state.** `getTransferWindowOpen()` blev pinnet til `true`, men `getTransferWindowStatus()` læste stadig tabellen → lån/købsoptioner ville sætte sig fast for evigt | `2026-07-03-transfer-window-two-source-divergence.md`. Afskaf aldrig en feature ved at pinne **én** læser |
| 17/7 | Solgt rytter kunne stadig udtages (pending transfer) | `2026-07-17-sold-rider-still-selectable-pending-transfer.md` |
| 18/7 | **Intake-udløb satte 16 HOLD-EJEDE ryttere på auktion.** Sweepen stolede på `academy_intake.status='offered'` som bevis for at rytteren var fri | `2026-07-18-intake-expiry-auctioned-owned-riders.md`. **Status-felt ≠ virkelighed** - verificér mod `riders.team_id` |
| 21/7 | Ungdomsauktion annulleret ved fuldt akademi | `2026-07-21-youth-auction-cancelled-on-full-academy.md`. Førte til senior-først-reglen (#2701) |
| 9/8 | Betalt auktion hvor `riders.team_id` aldrig flyttede (Seojun Choi, 40.000 CZ$). Rod-årsagen er ikke endeligt fastslået (#3582), men hullet var reelt: `expectMutation` opdager ikke en UPDATE der rammer 0 rækker | `marketUtils.js:66-93`. Lukket med `expectMutationAffectingRows` |
| 9/8 | Fire akademi-ryttere slettet med rå SQL mens de havde aktive auktioner - cascade fjernede auktionerne, ingen budgiver fik besked. Auktionen forsvandt "uden en lyd" | `auctionCancellation.js:125-135` (#3594). Lukket med `cancelActiveAuctionsForRider` |
| 22/6→4/8 | **Vasco Fernandes stod parkeret over 40 dage** med en betalt, aldrig-leveret handel; spilleren opdagede det selv | `deferredTransferHealSweep.js:1-22` (#3330). Lukket med den periodiske heal-sweep |

**Det gennemgående mønster:** markedet fejler når **to kilder til samme sandhed** driver fra
hinanden - bud-gate vs. finalize-gate, vindue-accessor vs. vindue-tabel, intake-status vs.
rytter-ejerskab, patch-note vs. varigheds-kode. Enhver ny regel her skal have præcis én
kilde, og de steder der læser den skal tælles op i samme PR.

---

## 16. Kildedokumenter

- [`ECONOMY_RULES.md`](ECONOMY_RULES.md) - værdi, løn, kontrakter, startpris-loftets
  designkritik, lånesatser. **Al pengefastsættelse hører dertil, ikke hertil.**
- [`BOARD_RULES.md`](BOARD_RULES.md) §4 - bestyrelsens lag 2-3 (lønloft, signerings-
  restriktion over 300.000 CZ$) håndhæves i transfer- og auktions-routes via
  `assertSigningAllowed`.
- `.claude/learnings/` - de 12 postmortems i §15.
- [#4177](https://github.com/NicolaiDolmer/CyclingZone/issues/4177) (åben, `priority:high`)
  · [#3138](https://github.com/NicolaiDolmer/CyclingZone/issues/3138) (lukket, `claude:done`)
  · [#2452](https://github.com/NicolaiDolmer/CyclingZone/issues/2452) (åben, `needs-decision`).

**Ikke dækket af denne fil** (kendte huller, skrevet ærligt frem for gættet):
transferliste- og byttehandels-flowets egen livscyklus (`transferExecution.js`, 
`transfer_offers.round`/`expires_at`, modbud-runder), `youthMarket.js`s udbuds-kadence og
udvælgelse, `academyIntake.js`s tilbuds-udløb, samt `squadEnforcement.js`s bøder
(`SQUAD_FINE_AMOUNT`, `SQUAD_PENALTY_POINTS`) - sidstnævnte refereres i
`getAuctionBidWarnings` men er ikke verificeret mod prod her.

## Frontend realtime ownership (#8020 / #6494)

The auction data layer applies committed server price, end, leader and terminal state synchronously to its canonical cache. It preserves unchanged joined identities and private own fields; changed relationship IDs require joined rehydration. Price/end-only events and unrelated public bids do not refetch resources. Public bid amounts do not establish proxy ceilings. Own bid events reconcile the auction-owned snapshot; own settlement also refreshes the exact viewer-team bootstrap. No optimistic balance deduction is performed. Spendable-cash context stays pending until actual fresh reads confirm the new balance and reservation/squad context, including after a failed reconcile/remount. Scope-wide invalidation for existing manual writes remains outside this realtime correction. The detailed client ownership and bounded-read journal contract is in FRONTEND_DATA_RULES.md.
