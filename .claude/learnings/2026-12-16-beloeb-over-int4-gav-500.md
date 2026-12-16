# Postmortem · 2026-12-16 · Beløb over int4-maks gav 500 (#9409)

## Hvad skete der?
Sentry CYCLINGZONE-BZ: `PATCH /api/transfers/offers/:id` svarede 500 i prod. Postgres afviste et modbud på 5.000.000.000 med fejl 22003 (`out of range for type integer`), og spilleren fik en fejl uden forklaring.

## Root cause
`counter_amount` blev taget råt fra `req.body` i grenene `counter` og `new_offer` og skrevet direkte til en `integer`-kolonne. Tidligere hærdning (#1554, #3495) havde tilføjet heltal og nedre grænse rute for rute, men aldrig en øvre grænse, og de to PATCH-grene var slet ikke med. Hver rute havde sin egen kopi af reglen, så hullet kunne stå åbent ét sted, uden at nogen så det.

## Fix
Én fælles regel i `backend/lib/moneyAmount.js` (heltal, nedre grænse, øvre grænse 2.000.000.000). Brugt i tilbud, modbud, listing-tilbud, listepris, auktionsbud, autobud, startpris, kontantdel i byttehandler og finanslån i `backend/routes/api.js`. Frontend-feltet `AmountInput` viser samme grænse før afsendelse.

## Forhindret-fremover
`backend/lib/transferAmountOverflow9409.routes.test.js` kører de rigtige handlere mod en database-attrap, der svarer 22003 som prod, og kræver 400 uden skrivning. `backend/lib/moneyAmount.test.js` låser, at frontend- og backend-grænsen er ens.

## Læring
En valideringsregel, der kopieres rute for rute, får huller. Et beløb fra `req.body` skal gennem `readMoneyAmount`, før det bruges. Nye ruter, der skriver et beløb til en heltalskolonne, tilføjes i rute-testen.
