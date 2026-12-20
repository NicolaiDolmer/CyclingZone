# Planlagte tjek var røde i ugevis, fordi tjekkene selv var i stykker (#8331)

**Symptom:** 32 af 211 planlagte kørsler var røde på 7 dage. CI-analysen 30/11 pegede på dem, men kun nogle blev rettet.

**Årsager:**
- Quality Inbox: `Join-Path $env:USERPROFILE` er null på Linux-runneren. Bag den fejl lå endnu en: et fund gav exit 1, før issuet blev skrevet.
- Plan-hul-tjek: workflowet installerede aldrig `@supabase/supabase-js`.
- Stale branches: label-beskrivelsen var over GitHubs loft på 100 tegn (HTTP 422).
- Security grants: fem bevidst åbnede funktioner manglede på allowlisten.

**Læring:**
- Et nyt eller ændret planlagt tjek køres én gang med `workflow_dispatch`, før opgaven kaldes færdig. En PR-test beviser ikke, at runneren har pakker, miljø og rettigheder.
- En migration, der giver `anon`/`authenticated` EXECUTE på en SECURITY DEFINER-funktion, opdaterer `scripts/security-grants.sql` i samme PR med begrundelse.
- Et tjek, der er rødt to gange i træk, skal rettes eller slettes. Ellers drukner det næste rigtige fund. Det tjekkes nu automatisk: `.github/workflows/scheduled-red-twice.yml` samler dem dagligt i ét issue (label `scheduled-red-twice`).
- Et rapport-tjek, der leverer sine fund til et issue eller digest, er grønt, når leveringen lykkes. Rødt betyder, at tjekket selv er i stykker (18/12: Weekly Engine Drift og Feature-liveness var røde hver uge af kendte fund).
