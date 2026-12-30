# Postmortem · 2026-12-24 · Juniorer født uden deres egen evne

## Hvad skete der?
En liste med nye juniorer (#9835) havde ryttere, der var født som én type, men var bedre til noget andet eller kun havde 1 i typens vigtigste evne. Ejeren så det på et billede, før listen blev skrevet. Ingen spiller har set det.

## Root cause
Ungdomsbåndet lægger en svag 16-årig under skalaens bund. Typens tillæg er for lille til altid at løfte den vigtigste evne fri, så den ender på 1 sammen med alt andet. For sprintere giver båndet desuden et større tillæg til acceleration end til sprint, mens spillet viser sprint som den vigtigste evne.

## Fix
`typicalBirthSeed` i `backend/lib/juniorCohort9835.ts` bruger kun en fødsel, der passer til typen, og vælger den, der ligger tættest på rytterens startniveau. Den fælles beregning i `riderBirthPriors.js` er ikke ændret.

## Forhindret-fremover
En prøve kræver reglen for alle otte typer, begge aldre og alle potentialer. Den fejler, når reglen fjernes.

## Læring
Antal, typer og potentiale var kontrolleret, men ingen havde spurgt, om den enkelte rytter lignede sin type. Vis altid ejeren hele rytteren med evner, ikke kun fordelingerne, før nye ryttere godkendes.
