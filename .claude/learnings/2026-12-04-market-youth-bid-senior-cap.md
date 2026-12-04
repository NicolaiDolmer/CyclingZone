# 2026-12-04 · Bud på unge markedsryttere blokeret af seniorloftet (#9158)

## Symptom
Spillere i #questions-and-answers 4/12: bud på frie junior-/U23-ryttere blev afvist med "squad full", selv om juniorholdet eller U23-holdet havde plads. Prod-måling samme dag: ét hold havde 23 seniorer og førte 7 almindelige auktioner (`is_youth = false`) på frie juniorer. Alle 7 havde `reservation_squad = 'senior'`, så det 8. bud ramte 23 + 7 = 30.

## Rodårsag
#8034 (trupreservationer) gav kun ungdomsauktioner (`is_youth = true`) senior-først med ungdomsfallback (#2701). En ung rytter på det almindelige marked blev altid regnet som senior, både i bud-triggeren `enforce_club_opening_bid_cap_8034`, i API-gaten `getAuctionBidRoomBlock` (kaldt uden `isYouth`) og i frontend-spejlet `computeBidRoom`. Oven i det afviste markedsgaten #6181/#2176 (`market_commitment_6181` = on i prod) buddet endnu tidligere: `market_bid_issue_scoped_2176` på `auction_bids` og start-gaten på `auctions` tæller kun senior-pladser (`team_seat_commitment` mod `market_squad_max()`), så 8034-fallbacken nåede aldrig at køre. #6920 sendte desuden en vundet fri ungdomsrytter til senior uden alternativ. Reglen "plads i en trup, rytteren kan køre for" (YOUTH_RULES, help.json) var altså kun bygget for én af de to auktionsveje.

## Rettelse
- DB: `auction_market_youth_squad_9158` (ungdomstrup efter sæsonalder, NULL ved 23+ eller ukendt alder). Bud-triggeren falder tilbage til den, når seniortruppen er fuld. `auction_effective_reservation_squad_8034` respekterer en gemt ungdomsreservation på en almindelig auktion.
- Markedsgate: `market_bid_issue_6181`, `market_bid_issue_scoped_2176` og `market_commitment_6181_start_gate` springer seat-afvisningen over, når `market_youth_seat_available_9158` finder plads i rytterens ungdomstrup (kun menneskehold, trup + reservationer < 30, klub < 60). JS-spejlet `auctionStartCommitmentResponse6181` får `youthSeatAvailable`.
- Auto-accept: `start_auto_accept_auction_bid`/`start_auto_accept_auction` havde et tredje, eget seniortjek. Fable-dommen fandt det; patchet i den installerede krop som #8034.
- API: samme fallback i oprettelse, bud og autobud (`marketYouthAuctionRoom`).
- Afvikling: en vinder med egen ungdomsreservation lander i den trup (`youthSquadPatch`, begge trupfelter), med klubloft og truploft tjekket før penge flyttes.
- Frontend: `computeBidRoom` spejler fallbacken og viser destinations-hintet, når rytteren skal på et ungdomshold.

## Forebyggelse
- PGlite-test kører den rigtige migration: 8. bud ved 23 + 7, U23-fallback, 23+ afvist, ukendt alder afvist, klubloft 60, uændret ungdomsauktion, plus 8 rigtige bud gennem #6181-bud-triggeren (junior:1, senior:7), 23+ stadig afvist og AI-hold uændret.
- Lærdom 2: en trupregel håndhæves flere steder (markedsgate, reservationstrigger, API, afvikling, frontend). Det første fix rettede kun 8034-triggeren; det uafhængige review fandt at #6181-gaten afviste før. Test reglen gennem den rigtige INSERT-vej med alle triggere på, ikke kun den funktion der rettes.
- Lærdom 3: søg efter ALLE steder der sammenligner med `p_max_riders`/`market_squad_max()` i både repo og prod (`pg_get_functiondef`), ikke kun i den gate der var i fokus. Prod-kroppe kan være patchet af senere migrationer.
- Lærdom: når en kapacitetsregel har to indgange (ungdomsauktion og almindeligt marked), skal begge stier testes mod samme regeltekst. Søg efter `is_youth`-grene i bud- og afviklingskoden, før en trupregel kaldes færdig.
