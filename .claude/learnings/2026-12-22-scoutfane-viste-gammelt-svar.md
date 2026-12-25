# Postmortem · 2026-12-22 · Scoutingfanen viste det gamle antal kig

## Hvad skete der?
Efter et nyt kig viste fanen stadig det gamle antal og ord, indtil siden blev genindlæst. En afvist handling viste en rå tekstnøgle i stedet for en forklaring (#9568).

## Root cause
- Fanen hentede ikke sine data igen, når opgaven var klar.
- Opslaget af fejltekster pegede på nøgler, der ikke findes. Det gav ingen fejl i bygningen.

## Fix
PR #9751, `22a25a1ce`. Fanen henter tilstand, skøn og rapport igen, og kun det nyeste svar bliver vist. Fejler genhentningen, bliver den viste rapport stående. Fejlene bruger de tekster, der findes.

## Forhindret-fremover
`frontend/tests/ui/scoutingRefresh9568.vitest.tsx` dækker nyt antal uden genindlæsning, fejltekst og fejlet genhentning.

## Læring
Alt, der vises om det samme, skal hentes igen samlet efter en handling. En tekstnøgle, der bygges i koden, skal have en prøve af, at teksten findes.
