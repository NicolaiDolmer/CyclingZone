# Postmortem · 2026-12-15 · Faldet auktion lukket som `completed` (#9390)

## Hvad skete der?
En auktion, der faldt, fordi køberens trup var fuld, blev lukket som `completed` og beholdt byderen i `current_bidder_id`. Transferhistorik, rytterhistorik, auktionsstatistik, bedrifter, fair-play-flag og live-sejrsfejringen viste den derfor som et køb, selv om der hverken var betalt eller flyttet en rytter.

## Root cause
`backend/lib/auctionFinalization.js`: trup-fuld-grenen (og den nu slukkede sælger-gulv-gren, #2836/#8015) kaldte `closeAuction({ status: "completed" })`. Alle læsere af afsluttede auktioner bruger `status = "completed"` + `current_bidder_id` som "solgt til". Saldo-afslaget lige ovenover lukkede allerede korrekt som `cancelled`.

## Fix
De to faldne grene lukker nu som `cancelled`. Ingen ændring i vinder, betaling eller lukketidspunkt. Ingen migration: `cancelled` findes allerede i `auctions_status_check`, og 6181-escrow-tilbagerulningen bruger samme semantik (`completed` → `cancelled` ved ikke-leveret handel).

## Forhindret-fremover
Den eksisterende trup-fuld-test i `auctionFinalization.test.js` asserter nu `status: "cancelled"`.

## Læring
Status er en kontrakt med alle læsere. Når en gren ikke flytter penge eller ejerskab, skal den bruge den status, som læserne allerede tolker som "ingen handel", frem for at hver læser skal lære en ny undtagelse.
