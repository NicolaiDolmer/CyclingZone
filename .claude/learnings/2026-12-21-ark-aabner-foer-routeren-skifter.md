# Postmortem · 2026-12-21 · Arket åbnede med det forrige løb

## Hvad skete der?
Prøverne i `9504-cleared-squad.spec.ts` fejlede af og til i mobile-webkit. Det lignede en ustabil prøve, men dækkede over to ting: en prøve, der genindlæste siden midt i den første indlæsning, og en rigtig fejl for spillere på telefon. Et tryk på et løb åbnede arket med det forrige løb, før det valgte kom ind. Et hurtigt tryk på "Afmeld" ramte det forkerte løb.

## Root cause
- `PlanningWorkbenchPage` kaldte `setSheetOpen(true)` direkte, mens løbet kommer fra `?race=`. react-router 8 opdaterer adressen i en `startTransition`. Den direkte opdatering tegnes først, så arket stod åbent med det gamle løb, indtil transitionen var færdig (målt til 200-600 ms under belastning).
- Prøven kaldte `page.goto` og straks derefter `page.reload()`. WebKit melder de afbrudte filer som fejlede, og sidens chunk-reparation genindlæste så siden en gang til. Arkets tilstand gik tabt.
- Prøvens tjek var for løst: et andet løbs flade nævner også løbets navn ("Deler løbsdage med ..."), så den gik videre på det forkerte løb.

## Fix
- Skifter løbet, åbner arket i samme transition som adressen. Skifter løbet ikke (samme løb, kø eller ugemt trup), åbner det straks som før.
- Prøvens svar sættes op, før siden åbnes, og `openRace` tjekker fladens eget navn.

## Forhindret-fremover
En prøve optager alle navne, arket når at vise, og kræver kun det valgte løb. Den fejlede 10 af 10 gange på den gamle kode (Chrome og WebKit) og består 10 af 10 nu.

## Læring
- Lokal tilstand, der hører sammen med adressen, skal opdateres i samme transition. Ellers viser siden et øjeblik den nye tilstand med de gamle data.
- En ustabil prøve kan være det eneste spor af en rigtig fejl. Find ud af, hvad siden viste, før prøven gøres mere tålmodig.
- En bestået gentagelse er ikke bevis for rettelsen: den strengere prøve alene gav 48 af 48, mens fejlen stadig var der.
