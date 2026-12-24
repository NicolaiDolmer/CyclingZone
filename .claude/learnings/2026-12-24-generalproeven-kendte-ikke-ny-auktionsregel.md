# Postmortem · 2026-12-24 · Generalprøven kendte ikke en ny regel for auktioner

## Hvad skete der?
`G12` stoppede, før skiftet gik i gang. Databasen afviste en af prøvens egne auktioner. 25 minutter og en kopi gik uden svar om skiftet.

## Root cause
Den endelige udgave af #8875 afviser en auktion med et sælgerhold, når rytteren ikke har et hold, og der ikke er et første bud. Spillet lægger altid det første bud selv. `auctions.mjs` lagde det bagefter. Prøven i backend fik sin egen opsætning rettet, da reglen kom til, men generalprøvens script har samme opsætning og blev ikke rettet.

## Fix
`openAuction` i `scripts/season-rehearsal/inner/auctions.mjs` opretter en rytter uden hold med første bud, som `POST /auctions` gør.

## Forhindret-fremover
`auctionAcrossChange8875.pglite.test.js` kører nu generalprøvens egen `openAuction` mod migrationens regler. En ny regel, der afviser den, fejler i CI og ikke først på en kopi.

## Læring
Retter en PR opsætningen i en prøve, fordi en regel er blevet strengere, så søg efter andre steder med samme opsætning.
