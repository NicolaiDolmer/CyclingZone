# CodeQL-fund nåede main, fordi scanningen først kører efter merge

**Dato:** 2026-12-17 · **Alarmer:** CodeQL #400-#404 (high, `js/path-injection`) · **Indført i:** #9484 (Refs #9079)

## Symptom

Fem åbne high-fund i `scripts/perf-budget.mjs`, oprettet 13 minutter efter at #9484 blev merget.

## Årsag i koden

Fartmålingens lokale server byggede en filsti ud fra url'en og spurgte filsystemet
(`existsSync`, `statSync`, `readFileSync`). Der var et tjek mod stier uden for dist,
men url'en nåede stadig filsystemet, så sikkerheden hvilede på det ene tjek.
Serveren lytter kun på 127.0.0.1 og er ikke en del af spillet.

## Rettelse

Dist læses én gang ved start til et opslag fra url-sti til fil. Et kald slår kun op.
Url'en bliver aldrig til en filsti, så der er intet at slippe forbi.

## Hvorfor nåede det main

- `.github/workflows/codeql.yml` kører kun ved push til main og hver mandag. Den har
  ingen `pull_request`-trigger, så #9484 havde ingen CodeQL-kørsel før merge.
- Ingen af de krævede checks på main er CodeQL, og repoet har ingen rulesets.
  Selv en scanning på PR'en ville derfor ikke have stoppet merge.
- Claude- og Codex-review meldte ingen fund på PR'en. Review erstatter ikke scanningen.

## Forebyggelse

Regel for kode: en lokal filserver slår url'en op i en liste over kendte filer.
Den bygger aldrig en sti af url'en.

Mangler i opsætningen (ikke ændret her, kræver ejerens ja). Begge dele skal til:

1. `pull_request` mod main som trigger i `codeql.yml`, mindst for `javascript-typescript`.
2. En ruleset på main med "Require code scanning results", værktøj CodeQL,
   grænse "High or higher" for sikkerhedsfund.

Pas på: springer workflowet nogle PR'er over med `paths-ignore`, kan kravet vente på et
resultat, der aldrig kommer. Prøv det på en ren docs-PR, før kravet slås til.
