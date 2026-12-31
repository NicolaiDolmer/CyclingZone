# Postmortem · 2026-12-23 · To planlægningssider sendte spilleren frem og tilbage uden stop

## Hvad skete der?
Fundet i en kontrol, før nogen spiller ramte den. Med kontakten `planning_v2_default_8419` tændt og en læsning af kontakterne, der fejler mere end et minut efter den sidste gode, sendte `/planning` videre til den nye side, og den nye side sendte tilbage. Genskabt i en browser: 324 skift på 1,5 sekund, og et kald til serveren i hver runde.

## Root cause
`peek()` i `frontend/src/lib/featureFlagRequests.ts` regnede alderen fra den læsning, der sidst blev startet, og ikke fra den, svaret kom fra. En fejlet læsning gjorde derfor et gammelt svar nyt igen. Den ene side stolede på `peek()`, den anden på den fejlede læsning, og de gav hver sit svar.

## Fix
Starttiden gemmes sammen med svaret, og `peek()` bruger den. I samme fil: kun et svar til det login, der læste sidst, huskes, så et svar uden login ikke gør spillerens egne kontakter ukendte.

## Forhindret-fremover
En enhedsprøve med en fejlet læsning efter fristen, og `frontend/tests/e2e/9504-flag-loop.spec.ts`, som tæller sideskift, når serveren svarer med en fejl.

## Læring
Alder hører til svaret og ikke til forsøget på at hente det. Og to sider, der sender videre til hinanden, skal bygge på det samme svar, ellers kan de blive uenige.
