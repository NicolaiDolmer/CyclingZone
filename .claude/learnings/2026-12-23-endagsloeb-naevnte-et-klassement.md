# Postmortem · 2026-12-23 · Taktikfanen nævnte et klassement i endagsløb

## Hvad skete der?
Under holdets valg "Vurder undervejs" stod der i alle løb: "Reagerer, hvis udbruddet truer {kaptajn}s klassement."
Et endagsløb har intet klassement, så linjen lovede en grund til at jage, som ikke findes. Fundet ved gennemlæsning
af knappernes tekster (#8355), ikke af en spiller.

## Root cause
Linjen blev valgt ud fra holdets valg og kaptajnens navn, aldrig ud fra løbets type. Udtrykket stod desuden to steder
i `RaceTacticsTab.jsx` (computer og telefon), så ingen af dem var det oplagte sted at tænke på endagsløb.

## Fix
Ny nøgle `team.reactsOneDay` på fem sprog. Begge visninger bruger nu samme funktion (`stanceNote`), som spørger om løbets type først.
Efterprøvet mod motoren: på 166 rigtige endagsløb jager hold på "Vurder undervejs" med på alle terræner undtagen de fire bjergløb,
så "hvornår det skal jage efter sejren" er sandt.

## Forhindret-fremover
- `oneDayStanceNote.test.ts`: linjen findes på fem sprog og nævner hverken klassement eller et navn.
- `RaceTacticsTab.contract.test.js`: linjen står ét sted og bruges på både computer og telefon.
- `8355-one-day-chase-line.spec.ts`: rigtig browser, endagsløb og etapeløb, computer og telefon.

## Læring
En tekst, der forklarer en ordre, skal prøves i hver løbstype, hvor den vises. Spørg altid: findes det, linjen nævner, i netop dette løb?
