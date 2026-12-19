# Postmortem · 2026-12-19 · Bestyrelsens hukommelse læste samme sæson (#8118)

## Hvad skete der?
Ved S5-slut faldt et hold 79 → 78 i tillid, selvom alle 5 mål var nået. Weekend-kørslerne havde i hele slutningen af sæsonen regnet target 79. Spilleren så et fald uden forklaring, og prod-tjekket 8/12 kunne ikke forklare resten efter #8323.

## Root cause
`processTeamSeasonEnd` (economyEngine.js) evaluerer holdets planer én ad gangen og upserter hver plans `board_plan_snapshots`-række, før næste plan evalueres. Bestyrelsens hukommelse (`applyBoardMemory`, 20 % vægt) læste "holdets 3 nyeste snapshots" uden sæsonfilter. Plan nr. 2 og 3 fik derfor plan nr. 1's snapshot fra SAMME sæson med som historik. Weekend-kørslerne ser kun tidligere sæsoner, fordi der ikke skrives snapshots midt i en sæson. De to veje regnede altså forskellige målniveauer, og siden #7088 (23/10) lander sæsonslut præcist på sit eget target. Forespørgslen har fandtes siden 22/4 (2cbe04d78). Prod S3-S5: ca. 2/3 af alle sæsonslut-domme var påvirket, typisk ±1-2 point i begge retninger. Udfaldet afhang af rækkefølgen af holdets planer.

## Fix
`loadSeasonEndRecentSnapshots` (boardGoalContext.js) læser snapshots med `season_id <> sæsonen der dømmes`. Den bruges af economyEngine.js. Prøven `boardSeasonEndMemory8118.pglite.test.js` kører mod ægte Postgres, og fake-supabasen i economyEngine.test.js kræver nu sæsonfilteret.

## Forhindret-fremover
PGlite-prøven genskaber prod-mønstret (28 mod 27 med alle mål nået) og pinner, at historikken kun er tidligere sæsoner. Filteret gør også en genkørsel af sæsonslut idempotent.

## Læring
Når en løkke skriver rækker, som den selv læser i næste iteration, afhænger resultatet af rækkefølgen. Ved "seneste N"-læsninger skal det stå eksplicit, hvilken periode der er historik (her: tidligere sæsoner). Det skal være samme definition i alle veje, der regner det samme tal (weekend og sæsonslut).
