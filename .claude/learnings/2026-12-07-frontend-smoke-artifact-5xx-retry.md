# frontend-smoke blev rød på GitHubs egne 5xx ved artefakt-download (#9278)

**Hvad:** #9273 havde grøn kode og alle 6 e2e-shards grønne, men `frontend-smoke` fejlede 4 gange 7/12 (run 47839199705, og run 47890560182 forsøg 1–3). Det skete i trinnet "Download shard metrics" med `gh: HTTP 503`, hver gang på et andet artefakt. GitHubs API svarede samtidig 502 på andre kald. Merge-toget stod stille, og loop-guarden (2 CI-fejl på samme symptom) stoppede sporet.

**Rodårsag:** Trinnet hentede artefaktlisten og hvert zip med ét `gh api`-kald uden retry under `set -euo pipefail`. Et forbigående 5xx hos GitHub blev derfor til et rødt required check. Den eksisterende `scripts/lib/gh-retry.sh` passede ikke: den prøver igen ved alle fejl (også 4xx), bruger fast pause og skriver direkte til stdout, så et halvt download kunne ende som en korrupt zip.

**Rettelse:** `scripts/lib/gh-api-retry.sh` (`gh_api_to_file`) prøver kun igen ved 5xx og netværksfejl, med 5/15/30/60 s ventetid, og aldrig ved 4xx. Den skriver atomisk (`.part` og så `mv`). Trinnet bruger den til både listen og zip-filerne. Testene bruger en falsk `gh` og kører i jobbets "Unit-test the gate scripts".

**Regel fremover:** Et CI-trin, der henter noget fra GitHubs API (artefakter, PR-data) under et required check, skal tåle forbigående 5xx: brug `gh_api_to_file`. En GitHub-5xx er en infrastrukturfejl, ikke et kodesymptom. Loop-guarden tæller den ikke, men den skal give en varig rettelse og ikke bare endnu en genkørsel. Kendt rest: `db-watchdog.yml` har samme zip-mønster.
