# Postmortem · 2026-12-25 · Prøvernes databaser fyldte disken

## Hvad skete der?
Kl. 4.11 var pc'ens disk helt fuld, tre timer før en generalprøve. 281 stoppede prøvedatabaser fra fire dage fyldte 24 GB i brugerens Temp-mappe.

## Root cause
Prøverne på PostgreSQL 17 starter deres egen server i en ny mappe. De stoppede serveren bagefter, men slettede aldrig mappen. En tung prøve efterlader op til 800 MB. På GitHub ses det ikke, for maskinen bliver smidt væk.

## Fix
`backend/lib/testdb/openTestDb.ts` og `backend/lib/seasonInterest9566.test.js` sletter mappen, når serveren er stoppet.

## Forhindret-fremover
`backend/lib/testdb/openTestDb.pg17.test.js` kører en prøve med sin egen Temp-mappe og kræver, at den er tom bagefter.

## Læring
- Det, en prøve opretter uden for repoet, skal den selv slette igen.
- En prøve, der bliver afbrudt, efterlader stadig sin mappe. Tjek ledig plads før tunge kørsler, ikke kun hukommelse.
- Flere ældre prøver med egen server (`*.pg17.test.*`) rydder heller ikke op. De kører sjældent lokalt, men brug `openTestDb` til nye.
