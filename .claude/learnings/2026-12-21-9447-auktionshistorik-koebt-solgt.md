# Postmortem · 2026-12-21 · Auktionshistorik viste Købt og Solgt forkert (#9447)

## Hvad skete der?
Auktionshistorikken havde fire fejl:
- Min auktion, der sluttede uden salg, kunne stå som Købt, når rytteren senere havde forladt mit hold.
- De fleste af mine rigtige salg stod ikke som Solgt.
- «Ingen bud» kunne stå på en rytter, der blev solgt.
- Filteret Solgt viste også mine auktioner uden salg.

Fejlene blev fundet under flytningen til tabelstandarden og rettet i PR #9477 (merget som 0555a004).

## Root cause
Siden genbrugte logikken for AKTIVE auktioner på AFSLUTTEDE auktioner:
- `getAuctionLeaderId` lader sælgeren «føre», når der ikke er bud, salget ikke er garanteret, og rytteren ikke står hos sælgeren. På en afsluttet auktion uden bud gav det sælgeren rollen som køber, så den stod som Købt.
- `isAuctionSeller` kræver, at rytteren STADIG står hos sælgeren. Efter et salg står rytteren hos køberen, så rigtige salg faldt ud.
- «Ingen bud» blev vist ud fra et tomt eller manglende bud-svar, før svaret var kommet, eller selv om auktionen havde en vinder.
- Filteret Solgt krævede ikke en vinder.

Rytterens NUVÆRENDE hold blev altså brugt som facit for, hvad der skete i en afsluttet handel.

## Fix
PR #9477: `isMyPurchase` og `isMySale` afgøres af vinderen (`current_bidder_id`) og sælgeren (`seller_team_id`), aldrig af rytterens nuværende hold.
- Filteret Solgt kræver en vinder (`.not("current_bidder_id","is",null)`).
- «Ingen bud» står kun, når bud-svaret er kommet, og auktionen ikke har en vinder.
- Desuden blev det rettet, at et sent svar ikke overskriver et nyere filter (`requestRef`), og at gamle rækker ikke står uden tegn på indlæsning.

## Forhindret-fremover
- Opdigtede prøvedata i `tests/e2e/9447-auction-history.fixture.ts` dækker hver tilstand, også dem der narrede den gamle logik: køb, hvor rytteren siden har forladt holdet; min auktion uden bud, hvor rytteren har forladt holdet; salg, hvor rytteren står hos køberen; intern handel.
- `9447-auction-history-table-standard.spec.ts` sammenligner hver række og hvert filter med dataene.
- Mutationsprøve: mains `getAuctionLeaderId` og `isAuctionSeller` sat ind igen bliver fanget af 2 og 4 prøver.

## Læring
- En afsluttet handel afgøres af handlens egne felter (vinder og sælger). Rytterens nuværende hold kan have ændret sig siden.
- Hjælpere til aktive auktioner må ikke genbruges på historik uden at tjekke, hvad de læser.
- Samme mønster står stadig i Aktivitet-sidens historik (#9690).
- Prøvedata skal indeholde de tilstande, der narrer den forkerte logik. Ellers er en grøn prøve intet bevis.
