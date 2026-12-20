# 2026-12-20: gitleaks manglede på stablede PR'er (branches-filter)

**Symptom:** #9571 stod i 2 dage med det required check `gitleaks` som "Expected", og merge-toget gik i stå. #9572 og #9579 (stablet ovenpå) ramte det samme.

**Rodårsag:** `secret-scan.yml` havde `branches: [main]` på `pull_request`. En stablet PR (base = en anden PR's branch) fik aldrig en kørsel. Når basen bagefter blev skiftet til main, kom der heller ingen kørsel, fordi et baseskift er `edited`, ikke `synchronize`. De andre required workflows har intet branches-filter, og deres check sidder på HEAD-SHA'en, så de var ikke ramt.

**Rettelse (PR #9620):** Filteret er fjernet. `edited` med `if: github.event.changes.base` blev fravalgt: en titelredigering giver et "skipped"-check, som regnes som grønt og kan overskrive et rødt gitleaks-resultat på samme SHA.

**Forebyggelse:** `scripts/check-required-ci-jobs.mjs` regel (f) fejler, hvis alle PR-producenter af et required check har `branches`/`branches-ignore`/`paths`/`paths-ignore` på `pull_request`.

**Lære:** Et required check må aldrig filtreres på trigger-niveau. Filtrér på job- eller step-niveau, så checket altid rapporterer.
