# Postmortem · 2026-12-20 · Bestyrelsens prognose brugte en anden historik end dommen (#9603)

## Hvad skete der?
Fundet af den uafhængige dom på #9601 (#8118). Bestyrelsens hukommelse (`applyBoardMemory`) blev læst på tre forskellige måder: sæsonslut-dommen pr. hold fra tidligere sæsoner, weekend-kørslen pr. hold uden sæsonfilter, og prognosen på `/board/status` (samt `/board/request`) pr. plan (`board_id`). En ny plan ved siden af en løbende så derfor en prognose uden historik, mens dommen bagefter regnede med den løbende plans sæsoner.

## Root cause
Hver vej havde sin egen kopi af "seneste 3 snapshots". #2469 samlede kontekst-byggeren (`buildBoardEvalContext`), men `recentSnapshots` blev stadig hentet af kaldestedet, så definitionen kunne drive.

## Fix
Én definition: `loadSeasonEndRecentSnapshots` (SQL) for dom, prognose og forhandling, og JS-tvillingen `pickBoardMemorySnapshots` for weekend-prefetchen, med samme filter og rækkefølge (`created_at DESC, id DESC`). Weekend udelukker nu den igangværende sæson i koden i stedet for via timing.

## Forhindret-fremover
`boardMemoryHistory9603.pglite.test.js` holder SQL og JS ens mod ægte Postgres, kører den rigtige weekend-kørsel mod dommens historik og låser ruternes wiring. `economyEngine.test.js` kører hele sæsonslut for 1-, 3- og 5-årsplan i tre rækkefølger.

## Læring
Når flere veje regner samme spillervendte tal, skal også INPUT-udvælgelsen (ikke kun formlen) have én ejer. En kontekst-bygger, der tager historikken som parameter, flytter bare driften ud til kaldestederne.
