# Postmortem · 2026-12-29 · Underskriftsbonus kunne gå tabt, når serveren stoppede

## Hvad skete der?
Fundet ved gennemlæsning, ikke i drift. Vælger et hold sponsor midt i sæsonen, og stopper serveren lige efter, at aftalen er aktiv, får holdet aldrig sin underskriftsbonus.

## Root cause
`acceptOfferImmediately` gemmer aftalen som aktiv og udbetaler bonussen bagefter i to skrivninger. Intet undersøgte senere, om bonussen var kommet.

## Fix
`payMissingSigningBonuses` i `backend/lib/sponsorContractsService.js` kører med hver udbetalingskørsel. Den finder gældende aftaler, hvor bonussen mangler, og udbetaler den. Nøglen `sponsor_signing:<aftale-id>` er unik i databasen og holder det til én gang (#10011). Selve sæsonskiftet blev rettet i #9948 ved at udbetale før aktivering.

## Forhindret-fremover
Databaseprøven stopper serveren mellem aftale og bonus og kører udbetalingen flere gange bagefter.

## Læring
To skrivninger, der hører sammen, skal enten ske samlet eller have en kørsel, der finder den halve tilstand og gør den færdig. En unik nøgle forhindrer dobbelt udbetaling, men ikke en manglende.
