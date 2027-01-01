# AI Ops — Reference (WARM, on-demand)

_Udfaset fra `AGENTS.md` 2026-05-29 per [#733](https://github.com/NicolaiDolmer/CyclingZone/issues/733) for at reducere Codex cold-start (AGENTS.md auto-loades hver Codex-session; denne fil gør ikke). Læs on-demand. Lean core (hard rules, start-sekvens, delt handoff-format, worktree-disciplin) ligger fortsat i [`AGENTS.md`](../AGENTS.md)._

> **Hard rules** (regel 1-8) bor i [`AGENTS.md`](../AGENTS.md#hard-rules-gælder-alle-aier--claude-codex-fremtidige). Denne fil dækker rolle-matrix, AI-ejerskab, cross-PC setup, session-rytme og loops quick-ref.

---

## Token-effektiv kontekst

| Doc | Læs hvornår |
|---|---|
| `docs/GUARDRAILS.md` (fuld) | Nye datakontrakter, IA/naming-valg, shared runtime-refactors |
| GitHub issues (`gh issue list --label "claude:todo"`) | Slice-start, close-out, status-afstemning (task-lag — backlog-fil arkiveret 2026-05-06) |
| `docs/FEATURE_STATUS.md` | Slice-close, og når runtime-state er usikker |
| `docs/ARCHITECTURE.md` | Cross-domain refactors |
| `docs/DOMAIN_REFERENCE.md` | Domænegrænse-spørgsmål |
| `docs/CONVENTIONS.md` | Naming/style-spørgsmål |
| `docs/TEST_SCENARIOS.md` | Skriver tests |
| `docs/DEPLOYMENT.md` | Deploy-relateret arbejde |
| `docs/archive/LAUNCH_ROADMAP.md` | Historisk pre-launch-roadmap (arkiveret 8/9 2026): viser P0/P1/P2-prioritering |
| `docs/AI_LOOPS.md` | Implementerer en loop-slice |
| `docs/CROSS_PC_SETUP.md` | Cross-PC migration, OneDrive-context, drift-håndtering |
| `docs/HOOKS.md` | Project-level + user-level hooks (SessionStart/Stop/PreToolUse) |
| `docs/GITHUB_WORKFLOW.md` | Issue-state-maskine, `claude:todo`/`claude:done`-labels, Refs vs Closes |

Supabase-inspektion: start med målrettede `npm run db:ai:*` frem for brede dumps.

---

## PR-preflight og verifikations-tiers

_Flyttet hertil fra `CLAUDE.md` 2026-08-31 per [#2682](https://github.com/NicolaiDolmer/CyclingZone/issues/2682) (token-trim). Reglerne er uændrede — CLAUDE.md holder den korte version og peger herhen._

Merge-køens main-CI-status (#6081): kun observeret completed/failure er rød. queued/in_progress og midlertidigt ulæselige svar afventes. Timeout, STALL og øvrige afslutninger uden success stopper fortsat køen uden at udpege en CI-fejl; kun success frigiver næste merge.

Stablede PR'er (#7911): før en base-PR merges, finder køen åbne PR'er med dens head-branch som base, flytter dem til main og genlæser baserne. Ukendt/ufuldstændig liste, fejlet flytning eller resterende børn stopper køen; en delvis flytning kan genoptages. Dry-run viser kun flytningerne. Børnenes checks/review skal vurderes mod den nye base, før de selv merges. Ingen atomisk GitHub-lås dækker nye børn oprettet efter sidste kontrol.

**Altid, på alle PR'er:** `pwsh -File scripts/preflight-pr.ps1` FØR push. Den spejler CI's billige vagter lokalt (i18n-keys, swallowed-catch, dropped-supabase-error, unchecked-mutation, unguarded-fetch); PR-body-kravene står i scriptets header.

**Rørte du `frontend/`:** build + warning-budget + i18n-keys + `npm run lint` + frontend unit-tests (`node --test` kørt i `frontend/`). Genvej for berørte backend-tests, alle frontend-tests og build i ét: `scripts/verify-local.ps1` (`-Full` = hele backend-pakken).

- `node --test` i `frontend/` er **obligatorisk**: Vite/esbuild tilgiver extensionless imports, Node's ESM-loader (som CI bruger) gør ikke, så en manglende `.js` fejler først i CI ([#803](https://github.com/NicolaiDolmer/CyclingZone/issues/803)).
- `npm run lint` er også obligatorisk: hverken `verify-local` eller vite-build kører ESLint, men CI's frontend-build gør (react-hooks/purity + refs), oveni warning-budget, perf-gate (bundle) og `check-verification`.

Automatisk låsning på Windows kræver PowerShell 7 (`pwsh` på PATH), også når indgangen startes fra Windows PowerShell 5.1. På Windows tager backend-testpakken, `npm test --prefix frontend`, frontend-lint, build og Playwright, `npm run check:i18n`, `verify-local.ps1` og `preflight-pr.ps1` automatisk et fælles verifikationsslot. Underkommandoer arver slottet. Git common-dir samler alle repoets worktrees, også `~/.codex/worktrees`. Se `pwsh -File scripts/verify-lock.ps1 -Status` for aktive slots, ventende job og årsagen til ventetiden. Nye køposter udløber efter 30 sekunder uden heartbeat. Et job, der genoptager ventetiden, kommer bagest i køen med sin oprindelige frist. `scripts/verify-capacity.json` sætter maskinloftet (1 eller 2, default 2). CI springer den automatiske lås over. Den lokale nødudgang for en enkelt shell er `$env:VERIFY_LOCK = 'off'`. Brug `npm test --prefix frontend` til hele frontend-suiten, så den rå `node --test`-kommando køres under låsen.

**Verifikations-tiers (#3556, ejer-godkendt 8/8) — lagdelt, ikke valgfrit:**

| Tier | Hvornår | Lokalt krav |
|---|---|---|
| TARGETED | Små UI-diffs | `node scripts/verify-affected.mjs` finder de relevante specs; CI bærer den fulde suite |
| FULL | Backend, delte lib-hooks, i18n, config eller >6 filer | `scripts/verify-local.ps1`: de backend-tests, diffen kan ramme (`npm test --prefix backend -- --affected`), alle frontend-tests og build. GitHub kører hele backend-pakken før merge (ejer 22/12, #9303). `-Full` kører hele pakken lokalt |
| E2E FULD | Frontend/i18n-PR'er | HELE `npm run test:e2e` (alle 3 projekter) lokalt før push — ejer-krav 7/8, CI kører ALLE specs |
| **WAVE** (ejer 6/9) | Workers i en bølge (natbølge, byg-bølge med orkestrator) | Kun målrettede tests for de rørte filer + `tsc` + `preflight-pr.ps1`; `verify-affected.mjs` for UI. **CI er den fulde gate**, intet merges uden grøn CI. Harness: én baseline pr. main (orkestratoren), laner kører kun egen branch. Fuld e2e lokalt kun ved markup/snapshot-ændringer. **Loft (opdateret 11/9, #5142): 4 laner + verifikations-semafor 2** (`scripts/verify-lock.ps1`) — afløser "maks 3 samtidige byg-workers pr. PC". Detaljer: `NIGHT_WAVE_RUNBOOK.md` §Agent-regler |

**Tier følger diffen, ikke opgaven (#9289, 8/12):** ingen diff = ingen testsuite. En ren verifikation (fx "er sårbarheden allerede lukket på main?") kører kun det, der beviser påstanden (audit, én målrettet test); main er testet af CI. `playwright.config.js` stopper selv en fuld lokal e2e uden ændring under `frontend/` (`playwright.noDiffGate.ts`); målrettede specs er altid tilladt, bevidst baseline sætter `E2E_ALLOW_NO_DIFF=1`.

Visuelle ændringer eller snapshot-refresh: kør ALLE 3 Playwright-projekter, ellers fejler CI på mobile (#536, 21/5).

**Billedstationen (#5565): ægte-data-billeder af enhver PR fra én fast lokal origin med ét login.** Hver UI-PR får billederne (desktop 1440 + mobil 390, før/efter) FØR ejeren spørges om go; go-kortet vedhæfter `before-after.png` og linker til Vercel-previewet (billederne aldrig på GitHub: ægte spillernavne).

```
node scripts/pr-shots.mjs login                                   # ejeren, én gang (taster selv)
node scripts/pr-shots.mjs shoot main C:\Dev\CyclingZone /dashboard /team            # "før", én gang pr. dag
node scripts/pr-shots.mjs shoot <label> <worktree> /dashboard /team --pr=<N>       # "efter" pr. PR
node scripts/pr-shots.mjs compose <label>                         # ét samlet før/efter-billede
```

- **Én origin, ét login:** hver PR's frontend bygges i sin egen worktree (`npm run build` med cwd = `<worktree>/frontend`) og serveres af scriptet selv på `http://localhost:5173` (i backendens CORS-liste) mod prod-API'et. Supabase-sessionen ligger pr. origin, så login i profilen `%LOCALAPPDATA%\cz-pr-shots-profile` gælder alle PR'er og alle worktrees. Porten er kontrakten: er 5173 optaget (på 127.0.0.1 eller ::1), stopper scriptet i stedet for at bruge en anden port, og en nonce bekræfter at browseren rammer netop denne kørsels server.
- **Sikkerhedskontrakt (læring 24/9):** hver serie kører i en KOPI af profilen, som slettes bagefter (kopier efterladt af en dræbt kørsel ryddes ved næste shoot). Alle skrivende kald (API, Supabase REST/RPC, PostHog, Sentry) besvares lokalt med 204, undtagen Supabase' token-refresh; et `signOut` tælles i rapporten uden at ramme mesterprofilen; service workers blokeres. Login-proben (`/dashboard` lander ikke på `/login`, intet 401 fra API'et) kører før serien. Scriptet læser aldrig tokens, cookies eller storage og skruer aldrig browser-uret (`--shot-at` afvises); en anden tilstand fremkaldes med `--mock=<sti>=<json-fil>` (kun GET) eller `--mock-rpc=<funktion>=<json-fil>` (se næste punkt); begge markeres "MOCK" i rapport, log og før/efter-billede.
- **RPC-mocks (`--mock-rpc`, 26/9):** supabase-js' `.rpc()` sender ALTID POST, også for læsende (STABLE) funktioner som `get_season_recap`, `get_season_honours`, `get_season_documentary_facts` og `dashboard_rider_ranking`. En almindelig `--mock` matcher kun GET, så kaldet ramte skrive-vagten og fik et tomt 204: siden viste sin "ingen data"-tilstand, og "har data"-renderingen kunne ikke fotograferes (set 26/9 på SeasonEndPage, #5390: `POST .../rpc/get_season_recap` stod under `blockedWrites` trods en registreret `--mock`). `--mock-rpc=get_season_recap=recap.json` svarer på `POST|GET /rest/v1/rpc/get_season_recap` med filen (eller `=status:<kode>`) FØR vagten ser kaldet; kaldet når aldrig prod. Vagten selv er uændret (`isWriteRequest` siger stadig "skrivning"); rækkefølgen af Playwright-routes (mocks registreres sidst, sidste vinder) er mekanismen. Tag kun funktionsnavnet, ikke stien. JSON-filen skal have PostgREST-svarets form (typisk et objekt for `RETURNS json`, en liste for `RETURNS TABLE/SETOF`); tag den fra et rigtigt svar i Network-fanen, aldrig opfundet data. Build-miljøet renses for `VITE_*`/`SENTRY_*`, så worktreets egne `.env`-filer afgør API'et, og intet PR-build uploader til Sentry.
- **Valg:** `--widths=1440,390`, `--click=<tekst>` eller `--click=css:<selector>` (rapporten skriver hvad hvert klik ramte), `--wait-for=<selector>`, `--mock=<sti>=<json-fil>`, `--mock-rpc=<funktion>=<json-fil>` (begge gentagelige, begge også `=status:<kode>`), `--no-build`, `--headed`, `--dry-run` (plan uden build/browser; viser mocks som `MOCK GET <sti>` / `MOCK RPC <funktion>`). Kør fra PowerShell (Git Bash omskriver `/ruter`; scriptet reparerer det med en advarsel).
- **Output:** `%OneDrive%\CyclingZone-context\private-handoffs\pr-shots\<label>\<route>-<bredde>.png` + `report.json` (build-sha, API-host, blokerede skrivninger, klik-log, mocks) og `before-after.png`. Uden OneDrive-context: `pr-screens/live/` (gitignoreret; `pr-screens/` selv er IKKE). I en bølge wrappes `shoot` i `scripts/verify-lock.ps1` (build + browser er tungt). Tests: `node --test scripts/lib/prShots.test.mjs`.

**E2E-kommandoerne er uændrede efter #4647, kun hastigheden er det.** `npm run test:e2e` kører stadig alle specs i alle 3 projekter, men nu parallelt: `workers` er `"50%"` lokalt (halvdelen af kernerne, så maskinen kan bruges imens) og `"100%"` i CI. `PW_WORKERS=1 npm run test:e2e` isolerer en enkelt flaky test igen.

**Sådan ser e2e ud i CI efter #4647, omlagt i #5309:**

| Del | Job | Note |
|---|---|---|
| Planen | `plan` | udfolder [`frontend/tests/e2e/shard-plan.json`](../frontend/tests/e2e/shard-plan.json) til matrixen. **Antal laner ændres ved at rette ét tal i den fil** — aldrig i workflowet |
| Kørslen | `e2e-shard (<projekt>-<i>of<n>)` | én lane pr. post i planen, windows-latest (snapshots er Windows-baselines). Playwright `--shard` deler projektets testliste efter grep-filteret |
| Dommen | `frontend-smoke` | required check på main. Samle-job, `if: always()`. Rødt hvis en lane fejlede, hvis en lane brød **loftet pr. lane** (`ceilingSecondsPerShard`, i dag 10 min), eller hvis en tidsmåling mangler |
| Vækst-alarmen | `frontend-smoke` på **schedule** | kun den natlige main-kørsel kører `--enforce-plan`. Er et projekts samlede tid vokset forbi `targetSecondsPerShard × laner`, bliver natten rød med det præcise nye lanetal. På PR'er står anbefalingen i job-summary som info |
| Flake-sporing | artifact `e2e-flakes` | tests der fejlede første forsøg og bestod ved retry (#4292s klasse). Rapporten er IKKE en gate |
| Karantæne | tag en test `@flaky` | den blokerende kørsel ekskluderer den (`--grep-invert @flaky`), et separat ikke-blokerende step kører den på projektets FØRSTE lane. Listen skal være tom for at #4647 kan lukkes |

**Hvorfor loftet har så meget luft:** de samme 323 tests har målt fra 514 s til 961 s på GitHubs delte runnere (33 kørsler 15.–16/9). En grænse man kører tæt på er et møntkast — #5308 blev blokeret af 3 sekunder uden selv at fejle noget, og gaten var allerede rød dagen før på uændret testantal. Luft er kuren; loftet er sikkerhedsnettet mod ÉN løbsk test, ikke vækst-alarmen.

**Vokser suiten?** Det er ventet — hver bugfix får sin regressionstest (207 → 335 tests pr. projekt på 14 dage, målt 16/9). Svaret er en lane mere i planen, aldrig en test mindre. Overforsyning er gratis på et public repo og er tavs; underforsyning koster ventetid og melder sig selv om natten.

Omdøb aldrig `frontend-smoke`-jobbet: navnet er en kontrakt med branch protection (`scripts/ci-required-checks.json`), og et matrix-job kan aldrig bære et required check-navn (GitHub suffikser det med matrix-værdien).

**Loop-guard:** 2 CI-fails på samme symptom → STOP + spørg brugeren. Se `.claude/learnings/2026-05-17-symptom-patching-loop-vs-root-cause.md`.

**Natbølger:** der er ét serielt e2e-slot pr. maskine, og orkestratoren ejer det — parallelle workers kører aldrig fuld lokal suite samtidig.

### Kladde-PR'er kører ingen tung CI ([#8802](https://github.com/NicolaiDolmer/CyclingZone/issues/8802), ejer 26/11)

Målt 26/11: 130 kørsler i kø, hver lane-push startede 15-20 workflows, og main's CI efter en merge ventede bag dem. Nu:

- **Kladde = ingen tunge jobs.** Hvert job i et `pull_request`-workflow har `!github.event.pull_request.draft` i sin `if` (job-niveau, aldrig workflow-niveau). Et oversprunget job er "skipped", som GitHub regner som grønt for et required check; et workflow der slet ikke starter, efterlader checket som "expected" og blokerer køen. Kladder kan ikke merges.
- **Klar = hele suiten på samme HEAD.** Alle workflows har `ready_for_review` i `pull_request.types`, så `gh pr ready <N>` starter alt. Concurrency (`cancel-in-progress` pr. PR, #7582) annullerer en kørende kladde-kørsel.
- **Undtaget (kører også på kladder):** `registry-freshness` (sekunder), `actionlint` (kun ved workflow-ændringer), `gitleaks` (offentligt repo: en lækket nøgle fanges ved første push) og `review-gate.yml` (røres ikke). Listen står i `DRAFT_ALLOWED` i [`scripts/check-workflow-draft-skip.mjs`](../scripts/check-workflow-draft-skip.mjs) med grund; nye undtagelser skal være under 1 minut og give besked, preflight ikke giver lokalt.
- **Auto-toget merger aldrig på kladdens skipped:** lige efter `gh pr ready` er kladdens kørsel den nyeste, til ready-kørslen er oprettet. [`scripts/lib/pr-checks.mjs`](../scripts/lib/pr-checks.mjs) slår PR'ens seneste `ready_for_review` op og gør et oversprunget required check fra en ældre `pull_request`-kørsel `pending` (merge-autotrain og merge-queue.ps1 bruger begge den). Et check der faktisk kørte på kladden (fx `gitleaks`), målte samme HEAD og står ved magt. Tørt gennemløb mod en rigtig kladde-PR med et syntetisk ready-event: alle 29 required checks blev `pending`.
- **Vagten:** `node scripts/check-workflow-draft-skip.mjs` (preflight + `ops-script-tests`) fejler, hvis et PR-workflow mangler `ready_for_review` eller har et job der kan køre på en kladde. Et job der kun `needs` et oversprunget job, arver skip; et job med `always()`/`!cancelled()` gør ikke og skal selv have draft-betingelsen.
- **Lanerne verificerer stadig lokalt** (preflight + `verify-lock.ps1`): CI er gaten, når PR'en er klar, ikke lanens feedback undervejs.

---

## Supabase security-advisors — 7-dages regel

_Ejer-krav 11/9 ([#5153](https://github.com/NicolaiDolmer/CyclingZone/issues/5153))._

**Tjek ved hver session-start:** `get_advisors(type: "security")` på projekt
`ghwvkxzhsbbltzfnuhhz` (Supabase MCP, read-only — koster ét kald). Er der nye
WARN siden sidst, så noter dem i `docs/NOW.md` sammen med den dato de dukkede op.

**Reglen:** en WARN må **aldrig** stå åben i mere end 7 dage. Bliver den ikke
lukket inden for et par sessioner, er valget ikke "lad den ligge" men ét af to:
luk den, eller skriv den ind i [`SUPABASE_SECURITY_ADVISORS.md`](SUPABASE_SECURITY_ADVISORS.md)
som **bevidst åben** med begrundelse, blokerende afhængighed og issue-nummer.
En udokumenteret WARN over 7 dage er et brud, ikke en prioritering — #4870 lukkede
uden fix og lod fire matview-WARN stå i seks uger, præcis det mønster reglen
findes for.

INFO-fund er ikke omfattet af 7-dages reglen, men skal være klassificeret i
samme fil (de 117 `rls_enabled_no_policy` er det).

Migrationer der lukker advisor-fund kører som alle andre: idempotent fil i
`database/`, applied af `auto-migrate.yml` ved merge, post-verify bagefter.

---

## CodeRabbit — review-allowance (målt 7/9)

**CodeRabbit er valgfri** jf. [den gældende review-gate](GITHUB_WORKFLOW.md#review-gate-6654) og hard rule 35 (#6654). Den tidligere kvotemåling fra 7/9 forklarer historikken bag draft-flowet; den er hverken et ekstra review-krav eller dokumentation for den aktuelle kvote.

PR'er oprettes som draft ved første push, og WIP-commits pushes løbende, jf. regel 39. `gh pr ready <N>` starter fuld CI og automatisk Codex-review. Før merge skal review-gaten være opfyldt på aktuelt HEAD: Codex på alle PR'er og også Claudes markør ved høj risiko.

Hvis valgfri CodeRabbit CLI-review bruges, kan det fx køres med `coderabbit review --base main --committed`; ret ægte fund på den endelige diff. CLI-login eller manglende CLI-review blokerer ikke ready. Spending cap og planvalg tilhører ejeren; agenten ændrer dem ikke.

---

## Backend-tests: fordeling efter målt køretid ([#6864](https://github.com/NicolaiDolmer/CyclingZone/issues/6864))

Det påkrævede check `backend-tests` er et samle-job over syv dele (`backend-test-shard 1/7`..`7/7`). Filerne fordeles ikke efter antal, men efter en committet tidsliste:

- **Tidslisten** er `scripts/ci/backend-test-durations.json` (ms pr. testfil, `defaultMs` til filer uden post, `overheadMs` for de ekstra CI-trin pr. del, `parallelism` = hvor mange filer node:test kører ad gangen, når tiderne er rå CI-målinger). Fordelingen er en simpel, deterministisk greedy i `scripts/ci/backend-test-assign.mjs`: tungeste fil først til den letteste del (node:test sorterer selv filerne i en del efter navn, så rækkefølgen inden for en del styres ikke).
- **Nye og ukendte filer** får `defaultMs` (gennemsnittet) og falder aldrig ud: alle dele udregner den samme fordeling af hele listen af testfiler.
- **Beviset** står på hver kørsel: `backend-tests` er rødt, hvis en testfil mangler, kører to gange, kører i en anden del end tidslisten tildeler den, eller hvis en del-log mangler. Job-summary viser forventet og målt filtid pr. del.
- **Fornyelse:** hent artefakterne `backend-test-files-*` fra en grøn main-kørsel (de bærer nu filtiden) og kør `node scripts/ci/backend-test-shards.mjs durations --logs-dir <mappe> --write`. Gør det, når job-summary viser, at en del afviger tydeligt fra de andre, eller når mange nye testfiler er kommet til. En forældet liste er aldrig farlig, kun mindre balanceret.
- **Lokalt:** `npm test` kører hele suiten som før; `npm test -- --backend-shard=2/7` kører kun del 2 (samme fordeling som CI).

---

## Dependency-sync efter git pull

_Flyttet hertil fra `CLAUDE.md` 2026-08-31 per [#2682](https://github.com/NicolaiDolmer/CyclingZone/issues/2682)._

Efter et `git pull` der rører ved en `*package-lock.json`: kør `npm run sync-deps` (eller `npm run doctor` → tjek `install-parity`-rækken). `npm install` kan lyve med "up to date" mens direkte dependencies er bagud lockfilen ([#616](https://github.com/NicolaiDolmer/CyclingZone/issues/616)/[#618](https://github.com/NicolaiDolmer/CyclingZone/issues/618)); `npm ci` er den eneste pålidelige sync.

---

Liga-audit i merge-køen (#7312): `league-size-invariant` læses fra pagineret REST `check-runs` på PR'ens HEAD, fordi `gh pr checks` kan skjule et grønt check i en skipped Actions-suite. Præcis ét check med korrekt SHA, audit-identitet og GitHub Actions-afsender skal være `completed/success`; manglende, tvetydigt eller ugyldigt bevis stopper køen. Øvrige required checks, review-gate og HEAD-kontrol før merge gælder fortsat.
## SQL migrations mandat detaljer

_Flyttet hertil fra `AGENTS.md` regel 9 den 2026-09-17 per [#5331](https://github.com/NicolaiDolmer/CyclingZone/issues/5331) (token-trim). Reglen er uændret — AGENTS.md holder kun perioden og peger herhen._

**SQL/migrations-mandat (ejer 18/7, [#2642](https://github.com/NicolaiDolmer/CyclingZone/issues/2642)) — afløser "ejer applier"-reglen:** Claude kører selv SQL/migrationer mod prod (`apply_migration`/`execute_sql`) under disse rammer:

- **Rækkefølge:** migration committes i PR → PR merges → apply. Aldrig apply af u-merget SQL (eneste undtagelse: additiv/idempotent fil hvor featuren ellers er brudt live — dokumentér i issue/PR).
- **Tidsgrænse på alle opslag (ejer-ja 31/12):** `execute_sql` skal begynde med `set local statement_timeout='10s';` (højst 15s). `scripts/hooks/guard-prod-sql-timeout.mjs` afviser resten. Kør `EXPLAIN` først på store tabeller, og afgræns til én sæson.
- **Idempotens:** alle filer følger `IF NOT EXISTS`/`DROP POLICY IF EXISTS`-mønstret (håndhævet af migration-idempotency-CI).
- **Post-apply-verifikation:** read-only-tjek (`information_schema`/`pg_*`) + notér resultatet i issue- eller PR-kommentar. ⚠️ Skaber migrationen en NY tabel/kolonne der tilgås via supabase-js/PostgREST: kør OGSÅ `NOTIFY pgrst, 'reload schema';` — API'ets schema-cache genindlæser IKKE selv efter MCP-apply (bidt 19/7: drip-boot fandt ikke `academy_intake_ticks` trods verificeret CREATE; auto-migrate/psql-stien har samme hul).
- **Destruktive klasser er FORTSAT ejer-gated pr. tilfælde:** `DROP TABLE`/kolonne, masse-DELETE/UPDATE af spillerdata, RLS-lempelser — jf. "ejer ser live-tilstand før atombomber".
- **Mekanik:** filer i `database/YYYY-*.sql` (top-niveau) auto-applies desuden af `auto-migrate.yml` ved push til main (~3 min delay). MCP-apply bruges til at fremrykke/verificere en merged migration samt til one-off data-SQL under rammerne ovenfor — begge veje er idempotente via `schema_migrations`-tracking hhv. filkonventionen. ⚠️ **"Forberedt-men-ikke-kørt" SQL må derfor ALDRIG committes som `database/YYYY-*.sql`** — den KØRER ved merge uanset kommentarer i filen (bidt 18/7: backfill-2623 auto-applied trods "IKKE KØRT"-header). Udkast/forslag til ejer-review → `database/proposals/` (uden for auto-migrate-globben). **Anvender du en fil derfra i hånden, SKAL den flyttes til top-niveau bagefter** — ellers er den ikke længere til at skelne fra et uanvendt udkast (kostede #3765). Håndhæves hver 6. time af `scripts/proposals-reconcile.mjs`.
- **Backup-forudsætning:** Supabase-org er på Pro-plan (daglige automatiske backups) — verificeret 2026-07-18. PITR-add-on-status kan ikke aflæses via MCP; ejer bekræfter i dashboard.

---

## Private indstillinger (`private_config`, [#7390](https://github.com/NicolaiDolmer/CyclingZone/issues/7390))

**`app_config` er LÆSBAR for alle indloggede** (policy `app_config_select_authenticated`): flag og stadier hører til dér, aldrig balance-tal. Private motor- og træningstal (kurve B's params, drift-rapportens grænser) ligger i `private_config`: RLS uden policies, kun `service_role`, og hver ændring logges med gammel og ny værdi i `private_config_history` (trigger). Rækker, hvis nøgle begynder med `rider_cohort_`, er låse for et kuld ryttere (#9835) og ikke indstillinger: de har ingen parser og må ikke slettes.

- **Nøgler + skema:** registret i `backend/lib/privateConfig.ts` (`PRIVATE_CONFIG_KEYS`). En ny nøgle = en parser dér + test. Læs med `readPrivateConfig(supabase, key, { strict })` (60 s cache; ugyldig = null + advarsel, `strict` kaster).
- **Sæt en værdi, kun på ejerens ordrette go:** læg JSON-filen uden for repoet (`balance-internals/`, gitignoreret), kør fra `backend/` `infisical run --env=prod -- node scripts/ops/setPrivateConfig.mjs --key <nøgle> --file <fil> --dry-run`, vis ejeren hash + felterne der ændres, og kør igen uden `--dry-run` efter "kør". Scriptet validerer, skriver med service-rollen, læser tilbage og bekræfter hashen. Værdierne skrives aldrig i chat, issues, PR'er eller logs.
- **Talentmærker (#7879):** læser `talent_marks_params` (andele, vinduer, vægt; form i `backend/lib/talentMarksParams.js`). Mangler rækken eller er den ugyldig, beregnes der ingen mærker, og loggen advarer uden at nævne tallene. Værdierne sættes af dirigenten efter merge, aldrig i repoet.
- **Nye ungdomskuld (#8521):** læser `potential_p_params` (fordelingen af potentiale), og kun når kontakten `development_xp_model` også er tændt. Virker inden for 60 sekunder, når rækken er skrevet. Slettes rækken, trækkes nye kuld igen med den gamle fordeling; ryttere, der allerede er skabt, ændres ikke. Er rækken ugyldig, eller fejler læsningen, stopper hentningen, før noget er skrevet, og den kan prøves igen.
- **Kurve B:** læser KUN `development_curve_b_params` (#7390). Railway-reserven `DEVELOPMENT_CURVE_B_PARAMS` er fjernet fra koden; variablen kan slettes i Railway (ejer). Mangler rækken eller er den ugyldig: dagens model + advarsel i loggen.

---

## Direkte databaselinje og måleprøven ([#8143](https://github.com/NicolaiDolmer/CyclingZone/issues/8143))

Serverens anden vej til databasen (`backend/lib/directDb.ts`), ved siden af web-adgangen. Trin 1: kun måleprøven bruger den. Design: [`superpowers/specs/2026-11-13-8143-direkte-databaselinje-design.md`](superpowers/specs/2026-11-13-8143-direkte-databaselinje-design.md).

- **Hemmeligheden:** `DIRECT_DB_URL` (forbindelsen for rollen `cz_direct` gennem databasens fælles fordeler, den tilstand der er til servere, som kører hele tiden). Bor KUN i Infisical (prod) og hos serverens udbyder (Railway). Aldrig i repo, chat, issues eller logs; vis aldrig værdien (ingen `railway variables`, ingen `infisical secrets`). Mangler den, er linjen slukket. Valgfri, ikke hemmelig: `DIRECT_DB_CA_PEM` (udbyderens offentlige rod-certifikat), hvis tjekket af modpartens bevis ellers fejler.
- **Første gang (ejer):** sæt adgangskoden med `\password cz_direct` i psql som `postgres`, byg adressen, gem den i Infisical og hos Railway som `DIRECT_DB_URL`, og udrul. Rollen oprettes uden adgangskode af `database/2026-11-13-8143-direct-db-role.sql` og kan ikke logge ind før dette.
- **Udskiftning:** ny adgangskode med `\password cz_direct`, opdatér værdien begge steder, udrul. Den gamle virker ikke længere i det øjeblik, `\password` er kørt, så gør det i ét stræk; prøven tæller fejl imens, spillerne mærker intet.
- **Tænd prøven (ejerens "kør"):** `UPDATE public.app_config SET value = '"on"' WHERE key = 'direct_db_probe_8143';` Prøven læser kontakten hvert minut; uden `DIRECT_DB_URL` starter den slet ikke.
- **Læs:** `DIRECT_DB_PROBE_READOUT_SQL` i `backend/lib/directDbProbe.ts` (én SELECT: midterværdi, 95 % og fejl pr. vej pr. time fra `public.direct_db_probe_samples`). Kriterium: den direkte linje mindst tre gange hurtigere pr. spørgsmål (`median_ms`) og stabil i syv dage; ellers vej B.
- **Sluk:** `UPDATE public.app_config SET value = '"off"' WHERE key = 'direct_db_probe_8143';` Rækker ældre end 14 dage slettes af prøven selv. Linjen helt fra: fjern `DIRECT_DB_URL` hos Railway og udrul.

---

## Masterplan artifact sync

_Flyttet hertil fra `AGENTS.md` regel 34 den 2026-09-17 per [#5331](https://github.com/NicolaiDolmer/CyclingZone/issues/5331) (token-trim). Reglen er uændret — AGENTS.md holder kun perioden og peger herhen._

**Masterplan-ændring → artifacten opdateres i samme omgang.** Ændres `docs/MASTERPLAN.md` (rækkefølge, status, nye spor), republiceres artifacten *"Cycling Zone — Masterplan"* (find den med `Artifact action=list`; samme URL, aldrig en ny) FØR sessionen lukker, og commit-beskeden nævner det. Artifacten er ejerens læseflade; en plan der kun er rettet i markdown er en parallel plan (samme princip som hard rule 30). Ejeren 25/8: *"hver gang masterplanen opdateres, så opdateres artifacten også."*

---

## Guard commit branch dir parameter

_Flyttet hertil fra `AGENTS.md` regel 18 den 2026-09-17 per [#5331](https://github.com/NicolaiDolmer/CyclingZone/issues/5331) (token-trim). Reglen selv er uændret — dette er kun hændelses-historikken bag `<dir>`-parameteren._

Uden `<dir>` tjekker `guard-commit-branch.sh` shell-cwd'en, som agent-shells nulstiller mellem kald — det gav en **falsk blokering 2/9** ([#4658](https://github.com/NicolaiDolmer/CyclingZone/issues/4658)): en worktree-worker committede korrekt via `git -C <dir>`, men guarden så main-checkoutets cwd og blokerede et gyldigt commit. Fixet ved at guarden nu tager samme `<dir>` som `git -C` og tjekker DEN mappes branch i stedet for shell-cwd.

---

## Rolle-fordeling mellem AI-assistenter

Codex og Claude Code kan begge eje arkitektur, orkestrering, implementation og review. Manus er udfaset; Clarity er UX-data. Roller/claims: [AGENT_ARCHITECTURE.md](AGENT_ARCHITECTURE.md). Kanalvalg: [AI_CHANNEL_ROUTING.md](AI_CHANNEL_ROUTING.md). Codex-resultatansvar og pilot: [CODEX_WORKFLOWS.md](CODEX_WORKFLOWS.md). Ingen særskilt council-kontrakt.

---

## Cross-PC setup

**Kanonisk repo-placering:** `C:\dev\CyclingZone` på alle PC'er. Aldrig under `OneDrive/` eller anden filsync (filsync må ikke røre `.git/`).

**Synk-arkitektur (siden 2026-05-07):**
- Kode + repo-docs sync'er via Git (`git push` / `git pull`)
- Memory og `.codex.local/SUPABASE_CONTEXT.md` + `supabase-readonly.env` sync'er via **OneDrive-context hardlinks** mod `~/OneDrive/CyclingZone-context/`
- Varigt handoff sync'er via GitHub (`docs/NOW.md`, issues, slice-docs). `.codex.local/SESSION_CONTEXT.md` er per-PC cache af GitHub-data og må gerne slettes/regenereres.

**Daglig flow:**
- Session-start: `git fetch --prune origin && git status -sb` (user-hook gør det automatisk). Hvis `[behind N]` → `git pull --ff-only`
- Session-end: user-hook `cross-pc-stop-check.sh` advarer ved uncommitted/unpushed work, men kun når en anden PC reelt har synket indenfor de sidste 14 dage (#3654; `CROSS_PC_STOP_CHECK=always` tvinger den gamle altid-tændte adfærd frem)
- Efter manuel edit af hardlinkede filer: `pwsh -File scripts/link-onedrive-context.ps1` for at re-etablere link

**Drift-protokol** ved konflikt mellem lokal og OneDrive-version:
1. Læs INDHOLDET af begge — antag ikke "nyeste timestamp vinder"
2. Pure additive (én side er strict superset) → tag den længere
3. Sletning af noget meningsfuldt → STOP, fortæl bruger HVAD der forsvinder, lad bruger beslutte
4. Default ved tvivl: OneDrive vinder (den anden PC's seneste arbejde)

**Ny PC (engangs-setup):** følg `docs/CROSS_PC_SETUP.md` — preflight + migrate-script + `install-user-hooks.ps1` + `link-onedrive-context.ps1`.

**Ikke-rør for Codex:** `~/.claude/settings.json` (Claude's user-hooks), `.claude/settings.json` (project-hooks ændres kun via PR), Claude's auto-memory (`~/.claude/projects/<encoded>/memory/`). Codex memories er per-PC og må ikke bruges til projekt-sandhed; flyt relevante facts til GitHub/OneDrive.

---

## Railway-adgang (headless, incident-beredskab) — #2092

Prod-backenden (service **CyclingZone**, projekt **fantastic-connection**, environment **production**) hostes på Railway. For at læse prod-logs ved incidents uden dagligt interaktivt `railway login` findes en **permanent project-token i Infisical**:

- **Hvor tokenen bor:** Infisical, **dev**-environment, secret-navn `RAILWAY_TOKEN` (project-scoped → kun `fantastic-connection`/production, minimal blast radius). Aldrig i repo/transcripts.
- **Læs prod-logs headless (incident-brug):**
  ```bash
  infisical run --env=dev -- railway logs           # live container-logs
  infisical run --env=dev -- railway logs | grep -i 'stage-scheduler\|error\|stall'
  infisical run --env=dev -- railway status          # bekræft projekt/environment
  ```
- **Kør en engangskommando med prod-service-vars injiceret** (fx verificér env-drevet routing uden at læse secret-værdier):
  ```bash
  infisical run --env=dev -- railway run -s CyclingZone -- node <script.mjs>
  ```
- **Gotcha:** `railway whoami` returnerer `Unauthorized` med en project-token — det er **forventet** (tokenen har ingen user-kontekst). Brug `railway status`/`railway logs` som liveness-tjek, ikke `whoami`.
- **Railway MCP** (`railway mcp`, user-scope) bruger CLI'ens `railway login` og fornyer selv tokenet ved hvert kald fra CLI 5.30.3. Ældre CLI frøs tokenet og gav `Unauthorized` efter ~1 time (#2409, se `docs/CROSS_PC_SETUP.md` → Troubleshooting). Infisical-token-vejen ovenfor er stadig fallback, hvis CLI-login er væk.
- **Gotcha (HTTP-logs ser tomme ud) — bidt 17/9 under #5312:** docs-only commits giver **SKIPPED** deploys, så den ØVERSTE række i `list-deployments` er typisk en deploy der aldrig kørte. Kald der peger på én død deployment svarer så `No HTTP logs found`. Det ligner et nedbrud, men er et tomt opslag. Fra CLI v5 (kebab-case-værktøjer) er det nemmest at læse på service-niveau eller filtrere på `SUCCESS`:
  ```
  get-logs projectId=<id> serviceId=<id> types=["http"] startDate=<ISO>   → på tværs af seneste deploys
  list-deployments projectId=<id> status=SUCCESS limit=1                  → nyeste kørende deploy-id
  ```
  Deploy-logs (`log_type=deploy`) er også den hurtigste måde at afgøre om processen levede i et givent vindue: de periodiske sweeps (prize-sweep hvert 5. min, board auto-accept) er et livstegn man kan aflæse direkte.
- **Kendt begrænsning:** `until` sammen med `log_type=http` fejler med `Problem processing request`. Brug `since` + `path`/`status`-filtre i stedet; et vindue langt tilbage i tiden kan ikke nås præcist ad den vej.
- **Secret-hygiejne:** dump aldrig tokenen. `railway logs`/`status` er sikre; undgå `railway variables` (dumper alle secret-værdier — jf. secret-leak-reglerne).

---

## Session-rytme & token-effektivitet

_AI'en skal proaktivt signalere session-tilstand. Brugeren behøver ikke selv huske at lukke en session — AI'en forslår det ved naturlige break-points._

### Signaler AI'en skal give brugeren under en session

| Signal | Hvornår | Hvad AI'en siger |
|---|---|---|
| 🟢 **Klar til close-out** | Slicens verification-path er gennemført | "Slicen er klar til at lukkes — tjekliste:" + checklist nedenfor |
| 🟡 **Naturligt break-point** | Logisk underopgave færdig (research, design, kode-blok), men slice ikke helt færdig | "Delresultatet er verificeret; næste autoriserede skridt er ..." |
| 🔴 **Kontekst-vinduet tungt** | Mange tool-resultater af kode-læsning der ikke længere er relevant | "Kontekst-vinduet bliver tungt af X. Anbefaler vi lukker her og starter ny session for Y" |
| 🆕 **Scope-skift** | Brugeren får idé/bug-fund der ikke hører til aktiv slice | "Det nye scope kræver en prioritering; jeg bevarer ansvaret for det igangværende arbejde og forelægger næste valg." |

### Tjekliste — kode-slice klar til close-out

Alle skal være ✅ før commit + push:
1. Verification-path fra `docs/slices/<slug>.md` gennemført (tests grønne, manuel smoke kørt)
2. `frontend/src/pages/PatchNotesPage.jsx` opdateret med ny version (eller eksplicit hvorfor ikke)
3. `docs/NOW.md` opdateret: budget **~1.200 tokens (primær gate, jf. #1275)**, ≤30 linjer sekundært; close-out-blokke cappet til 5 entries à ≤2 sætninger. Over budget → trim gamle blokke **direkte** før commit (historik bevares i git-log + issue-tråde; opret IKKE `docs/archive/NOW-*.md`, jf. #750). Kør `pwsh -File scripts/check-agent-token-hygiene.ps1` ved tvivl
4. `docs/FEATURE_STATUS.md` opdateret hvis kontrakter/features ændret
5. Relevante GitHub-issues lukket eller opdateret med kommentar (task-lag — backlog-fil arkiveret 2026-05-06)
6. Hvis bug-fix: postmortem-entry i `.claude/learnings/<dato>-<slug>.md`
7. Slice-doc i `docs/slices/` markeret done (flyt IKKE filer til `docs/archive/` — mappen er #684-deny-beskyttet, jf. #750)
8. Doc-drift sweep: nye env vars, deploy-targets, route-navne, tabel-navne afstemt mod ARCHITECTURE og åbne issues

### Tjekliste — planlægnings-/audit-session klar til close-out

1. Output-doc(s) skrevet (roadmap, audit-rapport, design)
2. `docs/NOW.md` opdateret med næste session's konkrete startpunkt
3. Eventuelle nye memory-entries oprettet for læringer
4. Commit + push

### Hvornår man bør STARTE en ny session (kold start)

| Signal | Hvorfor |
|---|---|
| Godkendt leverance afsluttet | Nyt selvstændigt scope kan få ren kontekst; commit alene kræver ikke ny chat |
| Brugeren skifter emne mid-session | Bevarer fokus, undgår scope-creep |
| Kontekst-vindue er fyldt med uddateret kode-læsning | Kostbart at re-læse, billigere at /clear |
| Soak-gate kvitteres | Smoke-test deserves cold start med fokus |
| Tids-skift (timer/dage mellem) | Friske øjne ved næste tilgang |
| Slice-doc kræver subagent-orkestrering | Hovedagent kan starte med ren context |

**Tommelfingerregel:** Ét issue pr. worker; hovedsessionen følger godkendt scope til afslutning. En commit kræver ikke en ny chat. Nyt scope afklares uden automatisk at lukke det eksisterende arbejde; reelt handoff gemmes på GitHub.

### Hvad AI'en gør AKTIVT i close-out

I rækkefølge før jeg foreslår commit:
1. Verificer alle tjekliste-punkter ovenfor
2. Læs NOW.md, opdater hvis ikke gjort
3. Tjek `git status` for orphaned filer eller forglemte ændringer
4. Foreslå commit-message i projektets stil
5. Guard-commit + push inden for godkendt scope; spørg kun ved en faktisk beslutningsgrænse
6. Foreslå "Næste session starter med..."-linje for næste cold start

### Token-effektivitet pr. session

- Læs kun `slice-doc + 2-3 kerne-filer` ved start — ikke hele FEATURE_STATUS
- Brug `Explore`-subagent til store search/audit-tasks (75%+ token-besparelse)
- Skriv NOW-update sidst, ikke undervejs
- Hvis NOW.md er over budget (~1.200 tok / 30 linjer): trim historik direkte FØR push — git-log + issue-tråde ER arkivet (#750)
- Memory-filer læses kun ved første session eller eksplicit behov

### Cold-start-recipe (ny session)

```
1. git rev-parse --show-toplevel  → bekræft repo
2. Read AGENTS.md + NOW.md (fast par). GUARDRAILS_CORE.md KUN ved
   needs-contract/shared-refactor-issues (samme regel som CLAUDE.md Start
   trin 3 — ~80% af sessioner skipper og sparer ~1.100 tok)
3. Hvis næste session-prioritet matcher en slice-doc:
   Read docs/slices/<slug>.md  (komplet kontrakt)
4. Read 2-3 specifikke kode-filer slice-doc citerer
5. Begynd arbejde — ingen bredere læsning før konkret behov opstår
```

**Anti-pattern:** Læs FEATURE_STATUS, GUARDRAILS-fuld, PRODUCT_BACKLOG ved hver session — det spiser 30%+ af kontekstvinduet før første kode-linje.

---

## Metrik-brud-log (læs FØR du sammenligner traffic_events/Clarity på tværs af en periode)

> **1/9 2026 — `traffic_events`/Clarity brud, ikke brugerfald** (Refs [#4963](https://github.com/NicolaiDolmer/CyclingZone/issues/4963), [#4960](https://github.com/NicolaiDolmer/CyclingZone/issues/4960), [#4547](https://github.com/NicolaiDolmer/CyclingZone/issues/4547), [#2040](https://github.com/NicolaiDolmer/CyclingZone/issues/2040)):
> `traffic_events` og Microsoft Clarity er usammenlignelige hen over 1/9 2026. **Ny baseline fra 2/9.**
> Serien FØR 1/9 tæller indloggede spilleres ruteskift med — `TrafficBeacon` fyrede i et kort vindue
> før sessionen var afgjort; PR #4547 (React 19 + react-router 8) lukkede det vindue, og Clarity blev
> ramt af samme deploy. De gamle tal var oppustede, de nye er ikke undertrykte.
> **Beslutning:** beaconens nuværende definition (kun offentlige, udloggede sider — den oprindelige
> hensigt i #2040) er accepteret som den rigtige. Ingen kodeændring af beaconen.
> **Ved triage:** brug `player_events`/`growth_metric_snapshots` til **hvor mange** spiller (serverside,
> kan ikke knække af et frontend-deploy); brug Clarity til **hvordan** de klikker. Sammenlign aldrig en
> uge før 1/9 med en uge efter på `traffic_events` eller Clarity alene.

---

## Reference til loops

Se `docs/AI_LOOPS.md` for fuld spec på alle 9 loops (A-I).

Quick reference:
- **A:** Drift-monitor cron — fanger økonomi/state-drift indenfor 24t
- **B:** Pre-push hook — håndhæver PatchNotes-disciplin
- **C:** Postmortem-loop — hver bug-fix → læring i `.claude/learnings/`
- **D:** Auto-PR-review — `/review`-skill før merge
- **E:** AGENTS.md (live koordinerings-fil) — vedligeholdes live
- **F:** Subagent-orkestrering — parallel research ved store features
- **G:** Visuel regression — Playwright-screenshots på PR
- **H:** SQL drift detection — schema vs schema.sql
- **I:** Clarity weekly — UX-data → slice-input

---

_Sidst opdateret: 2026-09-07 — Metrik-brud-log tilføjet (1/9-telemetribrud, [#4963](https://github.com/NicolaiDolmer/CyclingZone/issues/4963)). Forrige: 2026-08-31 — PR-preflight/verifikations-tiers + dependency-sync flyttet hertil fra `CLAUDE.md` per [#2682](https://github.com/NicolaiDolmer/CyclingZone/issues/2682) (token-trim). Oprettet 2026-05-29 ved split af `AGENTS.md` per [#733](https://github.com/NicolaiDolmer/CyclingZone/issues/733); indhold flyttet fra AGENTS.md (delt context-disciplin: GitHub/OneDrive er sandhed, lokale agent-filer er kun caches)._

## Worktree-disciplin (detaljer)

Flyttet fra AGENTS.md 16/10 (token-budget); reglerne er uændrede.

- Worktrees i `.claude/worktrees/<navn>/` cleanes efter ship via SessionStart-hook
- Manuel fallback hvis hook fejler: `git worktree remove <path>` + `git branch -D <branch>` på PC'en der oprettede worktreen
- Per-PC handling — gentages på den anden PC ved næste session der
- **Parallel-sessions samme PC:** se [`docs/AGENT_ARCHITECTURE.md §Parallel-session-safety`](docs/AGENT_ARCHITECTURE.md#parallel-session-safety-samme-pc-flere-claude-sessions-samtidigt) for kollisions-matrix + worktree-recipe
- ⚠️ **Sti-baserede hard-blocks SKAL stå i `permissions.deny`, ikke kun hooks (#684):** På Claude Code ≥2.1.154 bypasser `permissions.allow` PreToolUse-hookenes `exit 2` OG JSON-`permissionDecision: deny` ([anthropics/claude-code#18312](https://github.com/anthropics/claude-code/issues/18312)). Fix D (verificeret 2026-05-29 i frisk acceptEdits-session): statiske `permissions.deny`-globs overlever allow-listen (`deny > allow`-precedence) — `Write`/`Edit`/`NotebookEdit(docs/archive/**)` er nu i `permissions.deny`, så arkiv-beskyttelsen håndhæves selvom de tre tools er allow-listede (#591). **Tilbageværende gap:** indholds-baserede guardrails (NOW.md 30-linjers-grænse, dynamisk secret-pattern) kan ikke udtrykkes som deny-globs → stadig hook-only og afvæbnede for allow-listede tools indtil #18312. Hold dem i menneske-review ved autonome parallel-runs — se [`docs/PARALLEL_WORKTREE_ORCHESTRATION.md`](docs/PARALLEL_WORKTREE_ORCHESTRATION.md) top-note.

Ejer-undtagelse fornyet 28/10 (chatmandat, #7313): `merge-queue.ps1 -CodeRabbitNight` understøttes kun for #7313 i NicolaiDolmer/CyclingZone og udløber 29/10 kl. 23 dansk tid. Den kræver en OWNER-beslutning på præcis PR-HEAD, Codex-review på HEAD samt CodeRabbits officielle completed/success-check med fuldført review og separat review-kvittering på samme HEAD. Ved nul fund accepteres også CodeRabbits dokumenterede bot-summary med eksakt review-HEAD og tidsstempel bundet til checkets kørsel; app-check alene er utilstrækkeligt. Alle review-kvitteringer på HEAD kontrolleres; tråde knyttes til deres oprindelige review. Body-fund uden klassificeret tråd og uløste blokerende/ukendt-graderede CodeRabbit-tråde stopper. P2/P3 samles i opfølgning efter den eksisterende ejerregel. Den laver ingen Claude-markør og ændrer ikke standardgaten. Required checks, liga-audit, HEAD-genkontrol, deploy- og migrationskontrol gælder fortsat. Det oprindelige mandat (#7153 kommentar 6455527845) er udløbet. Fornyelsen kræver den særskilte OWNER-markør `coderabbit-substitute-renewed-20261028` med PR-nummer og fuld HEAD-SHA; gamle markører accepteres ikke. Efter udløb kan undtagelsen ikke bruges.
