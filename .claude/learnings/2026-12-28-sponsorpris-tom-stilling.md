# Postmortem · 2026-12-28 · Sponsortilbud regnet på en tom stilling

## Hvad skete der?
Efter sæsonskiftet fik hold tilbud til næste sæson til grundpris, selv om de klarede sig godt i sidste sæson.

## Root cause
Ejerens regel (#4860) siger, at sidste sæson gælder, når den igangværende endnu ikke har en stilling.
`loadRenownTargetValue` spurgte kun, om rækken fandtes. `seasonStandingsBootstrap.js` opretter nu en række med
0 løb og 0 point til alle hold ved sæsonens start, så reservevejen blev aldrig brugt.

## Fix
Ejeren valgte 28/12, at sidste afsluttede sæson gælder hele vejen gennem den igangværende. `getUpcomingOffers` i
`backend/lib/sponsorContractsService.js` er nu den ene kilde til det viste tilbud, det valgte, standardaftalen og prognosen.
Første udgave tolkede kørte løb og sæsonens status. Den ramte forkert ved sæsonskiftet, fordi fornyelsen kører, mens
den gamle sæson stadig er `active`. Reglen uden status fjernede problemet.

## Forhindret-fremover
En prøve kræver samme pris de fire steder: før løb, efter løb og når sæsonen er afsluttet.
Prøverne bruger rækker for alle hold, som driften har. Samme fejltype: #9950.

## Læring
Når noget begynder at oprette rækker på forhånd, skal alle steder, der tolker "rækken mangler", findes og rettes.
