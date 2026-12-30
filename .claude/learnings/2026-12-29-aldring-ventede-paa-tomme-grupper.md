# Postmortem · 2026-12-29 · Nattens aldring ventede på løb, der aldrig køres

## Hvad skete der?
Det første gradvise aldersfald i sæson 7 (28/12) udeblev natten til 29/12. Databasen svarede `blocked: stages` ved hver kørsel. Intet gik tabt: punkterne står i planen og falder ved næste kørsel, der får lov.

## Root cause
`apply_due_rider_aging` venter, til alle etaper på den lukkede dato er kørt. Tre ungdomsgrupper blev lukket ved skiftet og har ingen hold, men deres løb bliver i kalenderen. Løbsplanlæggeren springer dem over med vilje (`emptyPoolPolicy.js`). Spærren blev skrevet direkte i databasen og kendte ikke den regel, så datoen blev aldrig færdig.

## Fix
`database/2026-12-29-8531-aging-empty-groups.sql`: samme funktion plus reglen fra `emptyPoolPolicy.js`, både for den lukkede dato og for, om dagens løb er begyndt.

## Forhindret-fremover
`gradualAging8531.test.js` prøver tomme grupper, et løb der hænger, et hold der kommer ind i en tom gruppe, og to datoer på én gang. En prøve sammenligner databasens svar med `loadEmptyPoolFilter`, så de to udgaver ikke kan glide fra hinanden.

## Læring
Prøverne brugte kun løb i holdets egen gruppe, så den lukkede gruppe fandtes ikke i prøvernes verden. Alt, der venter på "alle dagens etaper er kørt", skal prøves med en gruppe uden hold.
