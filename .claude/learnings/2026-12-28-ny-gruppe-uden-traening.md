# Postmortem · 2026-12-28 · En ny gruppe trænede ikke før sit første løb (#9727)

## Hvad skete der?
Et hold i en gruppe, der blev oprettet midt i en sæson, fik ingen træning på de dage, der lå før gruppens første løb. Træn nu svarede, at der ingen løbsdag var, og kl. 24 sprang holdet over uden fejl.

## Root cause
Datoens træningsdage blev udledt af gruppens egne etaper på datoen (`gameDaySpansByDivision`). Ingen etape gav ingen træningsdage. Alle ordinære grupper har løb hver dato, så antagelsen holdt, indtil grupper kunne åbne midt i sæsonen. Det daglige varsel så hullet, men kun som et brud i kalenderen.

## Fix
Fra sæson 7 ejer datoen sine fem løbsdage. En seniorgruppe, hvis etaper ikke giver dem, får dem fra sin oprettelsesdato (`backend/lib/trainingFixedDateDays9727.js`). Det gælder også gruppens første løbsdato: der gik spændet tilbage fra dagens sidste etape og ville have genbrugt dage, holdet nu har trænet (samme fejl som #9700).

Databasen havde sin egen kopi af den gamle antagelse i `training_previous_date_open` og `training_outgoing_season_open`. Den blev fundet i den uafhængige læsning, ikke af de første prøver: et tryk på Træn nu lige efter midnat ville have startet den nye dato, før den forrige var trænet. Migrationen `2026-12-28-9727` giver databasen samme regel.

## Forhindret-fremover
`newPoolTraining9727.pglite.test.js` kører kl. 24 og Træn nu mod ægte databasefunktioner og den ægte motor, og kræver samme løbsdage fra kl. 24, Træn nu, siden og varslet på hver dato.

## Læring
Udled ikke, om en dato findes, af om nogen kører løb på den. Når kalenderen har faste numre pr. dato, skal træningen læse dem af datoen. Ændres en regel, som databasen også kender, så søg efter den i `database/`, før koden kaldes færdig.
