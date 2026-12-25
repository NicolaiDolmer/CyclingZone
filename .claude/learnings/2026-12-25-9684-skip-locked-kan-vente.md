# Postmortem · 2026-12-25 · "Spring over, hvis optaget" kan alligevel vente

## Hvad skete der?
Prøven med gamle og nye servere på samme etape fejlede på main (`b14c04c18f`) med én blokering (40P01) og bestod på næste commit. Kontakten `CZ_STAGE_CLAIM_9684` var slukket, så spillet blev ikke ramt. På GitHubs Linux kom blokeringen cirka én gang i minuttet, så prøven på 12 sekunder ville fejle omkring hver sjette gang.

## Root cause
Bliver en række udskiftet, kan PostgreSQL låse en gammel udgave af den og derefter vente på den nye, hvis udskiftningen bliver færdig i samme øjeblik. Det gælder også med `SKIP LOCKED`. To steder regnede med, at det ikke kunne ske:
- Den gamle overtagelse holder låsen på etapen, mens den spørger efter løbet. Den ventede på ejeren, der ventede på låsen.
- Skrivevagten tog den svageste lås på løbet (`KEY SHARE`). Den lader rækken blive udskiftet, og så kunne en skrivning og en anden låsning vente på hinanden på den samme række.

## Fix
`database/2026-12-25-9684-stage-claim-deadlock.sql`: ejer og gammel overtagelse bliver enige om en rådgivende lås først (`pg_try_advisory_xact_lock` svarer altid med det samme), og skrivevagten tager `FOR SHARE`, så rækken ikke bliver udskiftet undervejs. En skrivning uden låsens mærke kan i teorien stadig ramme det samme øjeblik gennem sin fremmednøgle til løbet. Det er ældre end #9684 og gælder hele spillet.

## Forhindret-fremover
`backend/lib/stageClaim9684.pglite.test.js` kører nu samme trængsel inde i databasen, tusindvis af gange i sekundet. Den må kun bruges til at lede efter en blokering, der ikke må være der. Om den rammer øjeblikket, er held: kontrolprøven, der skulle finde blokeringen i den første udgave, fandt den ikke på 60 sekunder på en langsom maskine og gjorde main rød 25/12 kl. 15. Kontrollen er nu to faste forløb, ét pr. årsag, hvor `SKIP LOCKED` venter hver gang, og hvert trin først starter, når det forrige vides at vente.

## Læring
- `SKIP LOCKED` og `NOWAIT` er ikke et løfte om aldrig at vente. Må en forbindelse aldrig vente, mens den holder noget, så brug en rådgivende lås med `try`.
- En sjælden fejl i en samtidighedsprøve er et fund, ikke uro. Lad blokeringen stå (`deadlock_timeout` meget højt), og lad en vagt skrive alle låse ned. Så er svaret der efter minutter.
- En kontrolprøve må ikke kræve, at noget sjældent sker. Tving øjeblikket frem i en fast rækkefølge, og vis, at den gamle udgave fejler og den nye består.
- Kan fejlen ikke fremkaldes på egen maskine, så kør jagten på samme system som prøven, før du siger, hvor tit den sker.
