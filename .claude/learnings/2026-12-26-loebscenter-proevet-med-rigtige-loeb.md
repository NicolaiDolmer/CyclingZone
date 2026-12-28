# Postmortem · 2026-12-26 · Fejl i det nye Løbscenter, som prøvedata ikke viste

## Hvad skete der?
Før tænding for alle blev siden (kontakten `race_centre_v2_9723`, slukket) gennemgået med en rigtig løbsdag og
fastlåst ur. Ingen spiller har set fejlene. De vigtigste:
- Afstanden til feltet forsvandt mellem to målinger, når en ny gruppe tog føringen.
- Manglede løbsloggen et øjeblik gruppen for nogle ryttere, blev de udeladt uden besked.
- Udgik alle holdets ryttere på en etape, røbede løbets næste etape det, mens etapen stadig blev afspillet.
- "Udtag ryttere" stod på en trup, der var låst.
- Fundet i gennemgangen af rettelserne: hentenøglen for resultater samlede løb og etapenumre hver for sig. Sluttede en etape,
  hvis løb og nummer begge allerede var hentet via andre etaper, blev resultatet ikke hentet. Nøglen er nu parrene løb:etape.

## Root cause
Prøvedata havde altid en gruppe med hul 0, alle ryttere i en gruppe og højst én etape pr. løb pr. dag.
Koden var skrevet til det billede.

## Fix
Den forreste gruppe er den med mindst hul. Kendes gruppen ikke for alle holdets ryttere, siges intet om, hvem der
kører hvor. En udgåelse skjules, til dens egen etape er vist færdig. Serverens `lineup_locked` afgør knappen.

## Forhindret-fremover
Prøver for hver tilstand i `raceCentreModel.test.ts`, `raceCentreText.test.ts` og `9723-race-centre-v2.spec.ts`.

## Læring
En side, der viser løb, skal ses med en rigtig løbsdag, før den tændes. Opdigtede data viser kun det, vi selv kom i tanker om.
