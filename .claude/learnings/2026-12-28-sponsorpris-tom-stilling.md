# Postmortem · 2026-12-28 · Sponsortilbud regnet på en tom stilling

## Hvad skete der?
Efter sæsonskiftet fik hold tilbud til næste sæson til grundpris, selv om de klarede sig godt i sidste sæson.

## Root cause
Ejerens regel (#4860) siger, at sidste sæson gælder, når den igangværende endnu ikke har en stilling.
`loadRenownTargetValue` spurgte kun, om rækken fandtes. `seasonStandingsBootstrap.js` opretter nu en række med
0 løb og 0 point til alle hold ved sæsonens start, så reservevejen blev aldrig brugt.

## Fix
`loadStandingsForSeasonNumber` i `backend/lib/sponsorContractsService.js` markerer en række uden kørte løb i en
igangværende sæson som "ingen stilling". Afsluttede sæsoner er uændrede.
Sæsonskiftet fornyer, mens den gamle sæson stadig er `active`. Fornyelsen siger derfor selv, at sæsonen er slut
(`seasonOver`). Den uafhængige læser fandt det, før rettelsen kom ud.

## Forhindret-fremover
Prøverne bruger nu tomme rækker for alle hold, som driften har, og ikke kun en tom tabel.
Samme fejltype: #9950.

## Læring
Når noget begynder at oprette rækker på forhånd, skal alle steder, der tolker "rækken mangler", findes og rettes.
