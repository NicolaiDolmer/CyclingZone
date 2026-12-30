# Postmortem · 2026-12-25 · Prøven for overbudsbeskeden fejlede tilfældigt

## Hvad skete der?
"overbudsbeskeden kan lukkes, mens auktionens ark er åbent" (`8737-shared-window.spec.ts`) fejlede 6 gange på 4 grene på cirka ni timer (24/12 aften til 25/12 nat), kun på mobile-webkit. Hver gang bestod den ved det automatiske andet forsøg, så ingen kørsel blev rød.

## Root cause
Beskeden fjerner sig selv efter få sekunder på sidens ur. `clock.setFixedTime` låser kun datoen; timere løber videre. På en presset maskine nåede Playwright ikke at trykke, før beskeden var væk ("element was detached"), og så ventede trykket forgæves.

Samme timer gav også falsk grønt: `toBeHidden` venter længere, end beskeden lever. Prøven bestod derfor, selv når der slet ikke blev trykket på "Luk".

## Fix
Uret installeres med `clock.install` og sættes på pause, før beskeden kommer, og går videre, når den er lukket. Ingen ventetid er hævet. Fokus i det fælles vindue aflæses med `expect.poll`, fordi vinduet henter fokus tilbage i næste billede.

## Forhindret-fremover
Bevist begge veje: med en indlagt pause før trykket fejler den gamle prøve og den nye består. Uden trykket består den gamle og den nye fejler.

## Læring
Prøver man noget, der forsvinder af sig selv, skal uret stå stille. Ellers afgør maskinens fart udfaldet, og prøven kan ikke skelne mellem "lukket af spilleren" og "udløbet".
