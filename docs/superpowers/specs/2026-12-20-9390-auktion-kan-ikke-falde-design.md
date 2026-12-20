# #9390: en auktion med en vinder kan ikke falde (teknisk design, AGENTS regel 36)

Ejerkrav 16/12 (ordret): "Det kan ikke være muligt, at starte eller deltage i en auktion,
hvis det ikke er muligt i sidste ende at købe rytteren. Det må ikke være en eneste
undtagelse, der gør denne fejl mulig".

Afgjort af ejeren 16/12: faste udgifter mod låste penge: "Udgiften venter, til der er penge
fri". Autobud: "Hvert autobud optager en plads med det samme". De store låse: "Før 26/12".

## Princip

Lukningen kan kun falde, hvis tilstanden ændrer sig mellem buddet og lukningen. Derfor
lægges reglerne i databasen som invarianter, der gælder for ALLE skrivere (ruter, cron,
admin, SQL-funktioner), i stedet for et tjek pr. rute. Alt ligger bag én kontakt,
`app_config.auction_no_fall_9390` (kun `"on"`/`true` tænder). Slukket = bit-identisk:
hver ny trigger og hver ny gren returnerer, før den gør noget.

## Målt baseline (prod, kun læsning, 20/12)

| Måling | Værdi |
|---|---|
| `market_commitment_6181` | `on` (pengelåsen tændt 12/11) |
| `upkeep_per_race_day` / `economy_no_upkeep_v1` | `on` / `on` (løbsdags-upkeep trækker reelt intet i dag) |
| Auktioner med vinder lukket `cancelled` siden 12/11 | 0 |
| Auktioner `completed` med vinder siden 12/11 | 317 |
| Aktive auktioner / aktive autobud / autobud uden føring | 25 / 1 / 0 |
| Hold med forpligtelse / hold overforpligtet nu | 6 / 0 |
| `team_market_commitment` + `team_seat_commitment` + `auction_reserved_places_8034` for 370 menneskehold | 178 ms i alt (0,48 ms pr. hold) |
| Saldotræk de sidste 7 dage | 796 (scout 301, akademi 221, transfer 110, facilitet 66, fratrædelse 37, lån 24) |
| Funktioner der skriver `teams.balance` | 3: `increment_balance_with_audit`, `repay_loan_atomic`, `finalize_academy_acquisition`. Alle skriver en `finance_transactions`-række med `after_balance`. |
| JS der skriver saldo uden om dem | 1: `betaResetService.js:265` (admin-beta-nulstilling) |
| Gamle faldne rækker (`completed` + vinder, ingen betaling, ingen levering) | 16 (se Reparation nedenfor) |

## Hullerne og lukningen

### 1. Faste udgifter bruger låste penge → "udgiften venter"
I dag tjekker kun manager-køb fri saldo. Løn (dagløn og sæsonløn), upkeep pr. løbsdag,
sæson-upkeep, akademidrift, rente, bøder og tvangskøb trækker blindt.

- **Gulv (alle træk):** BEFORE INSERT-trigger `balance_floor_9390` på `finance_transactions`.
  Et negativt træk må ikke efterlade `after_balance` under holdets auktionsforpligtelse
  (`team_auction_commitment_9390`, = den gamle `team_market_commitment`). Undtagelse: selve
  vinderbetalingen (`reason_code = auction_winner_payment`, `related_entity_type = auction`)
  måles mod forpligtelsen uden netop den auktion. Fejlkode: `market_gate_6181:insufficient_available_balance`
  (eksisterende kode, ingen ny tekst).
- **Udgiften venter:** `increment_balance_with_audit` udskyder i stedet for at fejle, når typen
  er en fast udgift (`salary`, `staff_salary`, `travel_staff`, `upkeep`, `facility_upkeep`,
  `academy_drift`, `interest`, `squad_violation_fine`, `auto_squad_purchase`,
  `sponsor_division_correction_clawback`). Rækken lægges i `team_deferred_charges_9390`
  (unik på idempotency-nøglen) og betales af `settle_deferred_charges_9390(team)`, ældste
  først, når saldoen efter trækket er mindst auktionsforpligtelsen, eller når holdet ikke
  længere fører noget. Betalingen skriver præcis den finance-række, der ville være skrevet.
- **Skylden kan ikke bydes væk:** `team_market_commitment` = auktionsforpligtelse + ventende
  skyld. Bud, autobud, start og frivillige køb bruger den allerede.
- **Hvornår betales:** efter hver lukning (vinder og sælger) og i auktions-cron'en hvert minut.
- Admin-sænkning (`admin_adjustment`) og frivillige køb/afdrag udskydes ikke; de afvises af gulvet.

### 2. Admin (og alt andet) flytter/pensionerer/sletter en rytter på auktion
Trigger `rider_auction_lock_9390` (BEFORE UPDATE OF team_id, pending_team_id, is_retired og
BEFORE DELETE på `riders`): findes en aktiv auktion på rytteren, afvises ændringen med
`rider_on_auction_9390`, medmindre rytteren flyttes til auktionens førende byder (selve
afregningen). Gælder admin-override, admin-pensionering, beta-nulstilling, tvangssalg,
kontraktudløb, akademi-oprydning og SQL-funktioner. Sletning med oprydning annullerer
allerede auktionen først. Sæsonskiftet: `no_active_auctions` kan ikke forces, når kontakten
er tændt (ellers ville skiftet stoppe midtvejs på låsen). Tvangssalget/-købet filtrerer
ryttere på auktion fra. Admin-saldosænkning afvises af gulvet (1).

### 3. Kapløb
- **Låneafdrag mod bud:** gulvet (1) i samme holdlås som buddet. Begge rækkefølger giver et
  gyldigt udfald.
- **Bud i samme øjeblik som lukning:** `claim_auction_finalization_9390(auction)` låser
  auktionsrækken (`FOR UPDATE`, venter på et igangværende bud), sætter
  `calculated_end = least(calculated_end, clock_timestamp())` og returnerer om den kan
  afregnes. Bud-gaten og `place_auction_bid_6181` afviser efter rækkelåsen, når
  `clock_timestamp() >= calculated_end`. Finaliseringen læser auktionen igen efter claim.

### 4. Ungdomstruppen regnes anderledes ved lukning
Ved bud reserveres pladsen i den trup, databasen vælger (`reservation_squad`). Ved lukning
genberegnede JS truppen med en anden aldersregel. Lukningen bruger nu den reserverede trup.

### 5. Hold med handelsstop starter en auktion
`POST /auctions` mangler `assertTeamNotTransferFrozen` (bud og autobud har den). Tilføjes,
og start-gaten i databasen afviser `transfer_frozen`/`is_frozen` som startbyder.

### Autobud optager en plads med det samme
`auction_proxy_bids.reservation_squad` sættes af autobud-gaten med samme regel som et
førende bud (senior, ellers rytterens ungdomstrup, #9158). `auction_reserved_places_8034`
tæller også autobud uden føring. Autobud-gaten tjekker plads (før kun penge). Et sænket
eller uændret loft kræver stadig ingen ny plads.

## Reparation af gamle rækker
`scripts/repair-9390-fallen-auctions.mjs`: tørkørsel som standard, `--apply` er ejer-gated
og køres ikke af agenter. Kandidat = `completed`, vinder sat, ingen negativ finance-række
for vinderen på auktionen, ingen `auction_winner`-nøgle og ingen ejerskiftehændelse for
auktionen. Handling: `completed → cancelled`, `*_at_close`-snapshot nulstilles, før-tilstand
arkiveres som JSON (regel 38). Tørkørsel 20/12 (kun læsning): **16 auktioner**, juni-oktober,
ingen efter 12/11. Auktion `3430d2e8` hører med: rytteren blev solgt og betalt i en senere
auktion, så ejerskiftet tilhører den, ikke denne.

## Prøver (AGENTS regel 43)
PGlite med prod-funktionernes nuværende kroppe + migrationen, ét scenarie pr. hul, hver
prøve kører også mod den gamle tilstand og viser, at faldet dér er muligt. PG17 med to
forbindelser for kapløbet ved lukning og låneafdrag mod bud.

## Åbne ejer-spørgsmål (dommerens tvetydigheder) med valgt standard
1. Flere ventende udgifter: ældste først, hver helt. Må vente hen over et sæsonskifte.
2. Autobud på en ungdomsrytter: samme regel som et førende bud (senior, ellers hans ungdomstrup).
3. Admin-sænkning af saldo: afvises (ikke ventende udgift).
4. Kontraktudløb ved sæsonskiftet: skiftet kan ikke starte med aktive auktioner.
5. Senior først (#2701) gælder stadig; reservationen ved buddet afgør truppen ved lukning.
6. Fører, der fryses før lukning: vinder stadig (pengene er låst); kun nye bud/starter afvises.
7. Sælgerens provenu: ventende skyld betales automatisk ved næste afregning.
