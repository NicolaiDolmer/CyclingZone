# #9395: løbslisten hentede alle resultat-id'er

**Symptom:** Resultatsidens liste over afsluttede løb tog 5,6 s i snit (max 8,0 s, 291 kald i pg_stat_statements).

**Årsag:** `CompletedRacesExplorer` hentede hele løbskataloget med `results:race_results(id)`, dvs. alle resultat-id'er, og filtrerede pulje i browseren. `raceHasReportableResults` læser kun status/etaper, så id'erne blev kun brugt til et tal.

**Fix:** `race_results(count)` + pulje- og "har resultater"-filter i databasen (samme regler som klientfiltrene, som beholdes).

**Læring:**
- PostgREST's legacy embedded count virker, selv med `db-aggregates-enabled=false`. Den genererer `SELECT "alias"."count"`, som Postgres læser som `count(alias)` (attributnotation for funktioner). Bekræftet i prod via `academyProspectKnowledge.ts`-forespørgslen i pg_stat_statements.
- Den form giver Index Scan + heap-læsning, ikke Index Only Scan. Den er billig nok pr. pulje (~176 løb: 0,9 s), men ikke gratis over hele kataloget. Filtrér først, tæl bagefter.
- Byg filtre til `.or()` som ét udtryk (`and(or(...),or(...))`), så der kun sendes én `or`-parameter.
