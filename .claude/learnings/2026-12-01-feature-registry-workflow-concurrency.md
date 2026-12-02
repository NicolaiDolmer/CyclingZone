# Registerkontrollens PR-concurrency

På PR #8973 afviste ops-script-tests det nye workflow med [pr-cancel-missing]. Workflowet fik en pull_request-trigger uden en tilsvarende concurrency-regel.

PR-kørsler grupperes nu efter PR-nummer og annullerer forældede kørsler. Planlagte og manuelt startede kørsler bruger deres eget run-id.

Ved en ny pull_request-trigger køres node scripts/check-workflow-concurrency.mjs og node scripts/check-workflow-draft-skip.mjs fra worktreet før push.
