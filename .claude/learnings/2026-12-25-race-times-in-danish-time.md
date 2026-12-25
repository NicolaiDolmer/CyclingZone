# Postmortem · 2026-12-25 · Løbstider i dansk tid

## Hvad skete der?
Dashboard viste etapernes tid i spillerens egen tidszone. Løbssiden viste samme etape i dansk tid uden at skrive det, så en spiller uden for Danmark fik to forskellige tider.

## Root cause
Hver side formaterede selv sine klokkeslæt. Nogle fulgte browseren, andre var låst til Europe/Copenhagen. Ejerens valg 3/12 (alle klokkeslæt i spillerens egen tid, #9090) stod kun i et issue og var ikke bygget.

## Fix
Løbssiden, Løbscenteret, Planlægning, taktikkens frist, Næste træk, løbspausen, ranglisternes "Opdateret kl." og flyt-dialogen bruger nu spillerens egen tid. Datoer på løbsdage er stadig spillets dage.

## Forhindret-fremover
`frontend/src/lib/clockTimeZone.contract.test.ts` fejler, når en side låser et klokkeslæt til dansk tid uden en grund på listen. En browserprøve åbner løbssiden i Los Angeles-tid.

## Læring
Danske udviklere og danske prøver kan ikke se en tidszonefejl. Prøv mindst én side med klokkeslæt i en anden tidszone.

Flyt aldrig en periode med ét fælles skub: etaperne i samme løb ligger på forskellige klokkeslæt, så hver dato regnes ud fra sin egen etapes tidspunkt (`frontend/src/lib/ownRaceDates.ts`).
