# Postmortem · 2026-12-28 · Pilene til uge og etape flyttede sig under hurtige klik

## Hvad skete der?
Hurtige klik på ugepilen og etapepilen ramte linjen bag pilen i stedet for pilen.

## Root cause
To årsager, begge genskabt:
1. En slukket knap har `pointer-events: none`. Klikket på den slukkede pil går derfor igennem til linjen bagved.
2. Pilene stod efter en tekst, der skifter bredde. På telefon sprang hele gruppen op og ned mellem to linjer.

## Fix
`STEP_ARROW` lader den slukkede pil tage imod klikket uden at gøre noget. Ugeteksten har fast plads, og etapeteksten holder plads til løbets bredeste tekst.

## Forhindret-fremover
`8419-planning-arrows-stay-put.spec.ts` klikker samme sted 14 gange og måler pilenes plads i alle uger og alle etaper på fem sprog.

## Læring
En knap, man trykker på flere gange i træk, må ikke stå efter en tekst, der skifter bredde.
