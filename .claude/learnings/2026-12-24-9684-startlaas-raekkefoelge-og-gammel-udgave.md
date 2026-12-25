# Postmortem · 2026-12-24 · Etapens lås kunne slettes af et gammelt forsøg

## Hvad skete der?
Et forsøg på en etape, der har været tavst i 15 minutter, kan overtages af et nyt. Vågner det gamle igen, kunne det slette det nye forsøgs lås eller skrive oven i dets resultat. Den første rettelse gav hvert forsøg sin egen lås, men en uafhængig læser fandt, at den selv kunne låse to forsøg fast i hinanden, og at en gammel og en ny udgave af serveren begge kunne eje den samme etape under en udrulning.

## Root cause
- Den gamle lås er kun et tidspunkt og et maskinnavn. Den kan ikke skelne to forsøg på samme maskine.
- Det første forslag låste låsen før løbet, mens resten af systemet låser løbet først.
- Prøverne kørte med én forbindelse ad gangen og kunne ikke se nogen af delene.

## Fix
`database/2026-12-24-9684-stage-claim-lease.sql` og `backend/lib/stageClaim.js`: løbet låses altid før låsen, en gammel overtagelse fjerner den nye lås i samme skridt, og kun et tabt ejerskab standser etapen. Slukket med `CZ_STAGE_CLAIM_9684`.

## Forhindret-fremover
`backend/lib/stageClaim9684.pglite.test.js` kører på en rigtig PostgreSQL 17 i CI: ni forbindelser arbejder om det samme løb, og kontrolprøven med den forkerte rækkefølge skal finde fastlåsningen, ellers er prøven for svag. En ny tabel, som etapens egne moduler skriver til uden at være dækket, får prøven til at fejle. Længere nede i koden giver den kun en advarsel i loggen.

## Læring
En migration, der rører mange tabeller, må aldrig vente på spillet, mens den selv holder låse. En tidsgrænse er ikke nok: en skrivning, der allerede ventede, kan blive afbrudt i stedet. Tag alle låse på én gang med `NOWAIT`, slip dem alle, hvis én er optaget, og prøv igen.

En lås skal prøves med flere forbindelser på én gang, og med den gamle udgave kørende ved siden af. En prøve, der ikke først har fundet fejlen, beviser ikke, at den er væk.
