# Postmortem · 2026-12-30 · Slutstillingen blandede grupperne

## Hvad skete der?
Sæsonsiden viste alle hold i en division i én tabel efter point. Et hold, der blev nr. 2 i sin gruppe, kunne stå som nr. 4, og mærkerne Op og Ned kom på forkerte hold.

## Root cause
`SeasonEndPage.jsx` delte rækkerne efter `division`, fra dengang hver division kun havde én gruppe. Pladsen var rækkens nummer i listen, og Op/Ned kom af "top 2" og "bund 4" af den blandede liste. Den gemte `rank_in_division` og holdets faktiske division i næste sæson blev ikke brugt.

## Fix
Rækkerne deles efter `league_division_id`. Pladsen er den gemte `rank_in_division`, og Op/Ned følger holdets division i næste sæson. Før første løb, hvor ingen placering er gemt, bruges rækkefølgen efter point som hidtil. PR for #9978.

## Forhindret-fremover
`tests/ui/seasonEndStandings9978.vitest.tsx` viser flere grupper i samme division og fejler på den gamle kode.

## Læring
Når en side viser et resultat, spillet allerede har gemt, skal den læse det og ikke regne det ud igen. Den uafhængige sammenligning med i dag fandt to ting, som selve rettelsen havde gjort dårligere: tom plads ved sæsonstart og en hel side, der forsvandt ved én fejl.
