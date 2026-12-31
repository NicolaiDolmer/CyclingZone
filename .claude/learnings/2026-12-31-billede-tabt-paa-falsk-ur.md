# Postmortem · 2026-12-31 · Prøve mistede et billede på det falske ur

## Hvad skete der?
"browser reconnect refreshes a still-fresh auction query" i `riderAuctionScope.vitest.tsx` fejlede ind imellem og gjorde `frontend-build` rød på PR'er, der ikke rørte koden. Den fejlende prøve var et offer. Årsagen lå i en tidligere prøve i samme fil.

## Root cause
Hjælperen `advance` gjorde `setTimeout` falsk. jsdom tegner selv sine billeder (`requestAnimationFrame`) med `setTimeout`. Blev et billede bestilt, mens uret var falsk, kom det aldrig. Datalagets `frameScheduler` venter på enten billedet eller en reserve-timer, og begge kunne gå tabt på det falske ur. Så blev ingen senere opdatering i filen leveret. En rigtig browser tegner uden om `setTimeout`, så spillet har ikke fejlen.

## Fix
`advance` holder billeder på det rigtige ur. Alle prøver i filen bruger nu samme hjælper.

## Forhindret-fremover
En ny prøve i filen bestiller en opdatering på det falske ur og kræver, at den bliver leveret. Den fejler hver gang med den gamle hjælper.

## Læring
Når en prøve kun fejler sammen med resten af filen, så led efter tilstand, som en tidligere prøve har efterladt. Falsk `setTimeout` rammer også jsdoms egne billeder.
