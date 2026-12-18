# Natbølge-runbook — multiagent-fleet om natten

## ⚠️ Eneste indgang siden 2026-09-11: `.claude/workflows/wave.js` ([#5142](https://github.com/NicolaiDolmer/CyclingZone/issues/5142))

Bølgen startes med `Workflow({ scriptPath: "C:\Dev\CyclingZone\.claude\workflows\wave.js", args: { tracks: [...] } })` — aldrig med håndskrevne Agent-spawns. Workflowet gør selv det denne runbook beskriver: skriver `.claude/run/wave-active.json`, opretter worktrees, genererer briefs med `scripts/make-wave-brief.mjs`, kører lane-poolen, starter `wave-lane-watch.ps1`, reviewer hvert spor og rydder op til sidst. Runbooken er stadig kilden til **hvorfor** hvert trin findes, og trin 1-2 (preflight + ejer-go) er stadig menneskets.

- **4 laner** hele døgnet (ejer-beslutning 11/9, dimensioneret efter DOLMERPC: 8 kerner, 32 GB). Afløser "maks 3 samtidige byg-workers pr. PC" i TIER WAVE-punktet nedenfor.
- **Verifikations-semafor: maks 2 tunge kørsler ad gangen** på tværs af alle worktrees, via `scripts/verify-lock.ps1`. Den afløser "maks 3 tunge verifikationer samtidig" (AGENTS.md hard rule 24). Reglen "kun ÉN fuld e2e-suite ad gangen" står uændret og gælder oven i semaforen: to tunge kørsler må gerne være i gang, men kun den ene af dem må være en fuld e2e-suite. Semaforen virker kun for kommandoer der faktisk wrappes i `verify-lock.ps1` — den kan ikke fange en tung kørsel der starter udenom.
- **Håndhævelse i indgangen:** `scripts/hooks/guard-agent-spawn.sh` afviser Agent-spawns mens en bølge kører. Igennem slipper kun bølgens egne præfikser (`WAVE-LANE:`, `WAVE-REVIEW:`, `WAVE-FOLLOWUP:`, `WAVE-SETUP:`, `WAVE-CLEANUP:`), read-only-agenter (`READ-ONLY:` eller subagent_type `Explore`/`Plan`) og selve `Workflow({ scriptPath: ".claude/workflows/wave.js" })`. Håndskrevet byggearbejde: kun ÉN opfølgning ad gangen, med præfikset `WAVE-FOLLOWUP:`.
- **Dry-run:** `Workflow({ scriptPath: "C:\Dev\CyclingZone\.claude\workflows\wave.js", args: { dryRun: true, tracks: [...] } })` printer bølgeplanen uden at starte noget — brug den til trin 2's ejer-go.
- **ÉT Workflow-kald pr. bølge.** Mønstret fra natbølgen 2-3/9 med to parallelle workflow-kald (for at nå 8 samtidige spor forbi concurrency-cappen på CPU-2) er stadig historisk korrekt, men er ikke længere den gældende form: loftet er 4 laner, og de får plads i ét kald.
- **Frys stopper bølgen.** En per-spor-timeout afbryder ikke agenten: den frosne holder sin plads i workflowets samtidighedsloft. Ved første bekræftede frys stopper `wave.js` derfor bølgen og rapporterer alle spor der aldrig nåede en lane som `unstarted`. De relanceres i en ny, ren bølge; worktrees og PR'er står urørt. Baggrund: `.claude/learnings/2026-09-06-frozen-workflow-agents-hold-concurrency-slots.md`.
- **Resume er ikke sikkert alene.** Lane-poolens rækkefølge er ikke deterministisk, så `resumeFromRunId` kan gen-spawne et spor der allerede er færdigt. Fase 0 tjekker derfor `gh pr list --head <branch>` og springer spor med en åben PR over (`skipped: existing-pr`). Skal et sådant spor alligevel køres, sættes `args.allowExistingPr = true`.

> **On-demand doc.** Auto-loader IKKE (bevidst: 0 cold-start-tokens — derfor doc, ikke skill/saved workflow; orkestreringen er konversationel med ejer-go pr. bølge). Læs FØR enhver natbølge claims. Kanonisk kilde for bølge-protokollen; memory `project_multiagent_fleet_playbook.md` peger hertil. Oprettet efter natbølge 3-postmortem (PC i Modern Standby 4 min efter claim → 0 agenter kørte).

## Pipeline (7 trin — rækkefølgen er ikke valgfri)

| # | Trin | Kommando/handling | Gate |
|---|---|---|---|
| 0 | **Spec dagen før, i cloud** (ejer 24/9) | En cloud-session (Claude Code på web, `cloud/`-grene, draft-PR'er) skriver næste bølges specs i `docs/drafts/spec-<emne>-<dato>.md`: formål i én linje, ejer-beslutninger citeret med link, fil:linje, tests, risici, spor uden fil-overlap. Den lokale maskine bygger KUN fra en færdig spec; en lane uden spec starter ikke. | Spec-PR merget eller ejer-godkendt før bølgeplanen (trin 2). |
| 1 | **Preflight** | `pwsh -File scripts/preflight-night-wave.ps1 -Fix -StartKeepAwake` | Skal printe `[GO]`. NO-GO → løs årsager, kør igen. Aldrig launch på NO-GO. `-StartKeepAwake` (#4918) starter `keep-awake.ps1` automatisk i eget vindue ved GO — idempotent, springer over ved NO-GO. |
| 2 | **Bølgeplan + ejer-go** | Orkestrator poster plan: spor, issues, merge-policy (auto-merge grønne? SQL-policy?), antal agenter | Ejer siger eksplicit go. Go til "kør bølgen" dækker IKKE merge (se trin 5). |
| 3 | **Launch i SAMME tur som go** | Workflow spawnes i samme svar som ejer-go modtages — turen må IKKE slutte mellem claim-commit og launch (natbølge 3-død) | Workflow-kald afsendt |
| 4 | **Launch-bevis** | Ejer SER "Workflow kører — N agenter aktive" på skærmen før maskinen forlades | Intet bevis = bølgen er IKKE startet. Fuld stop, ingen antagelser. |
| 4b | **Stall-watch hvert 15. min (loebende, #4918)** | `pwsh -File scripts/wave-lane-watch.ps1 -IntervalMinutes 15 -StallMinutes 45` (eller `-Once` for et enkelt kig). Maaler pr. BRANCH (push-ahead, alder siden sidste push/boelgestart, dirty filer, sidste aendrede fil, aaben PR), ikke pr. antaget mappesti — det var fejlklassen 6/9. | Flag `TAVS>45` → recovery-brief skrives automatisk (`recovery-brief-<slug>.md`) med maalt WIP + "reset aldrig, commit ucommitted foerst". Recover i SAMME worktree per §Recovery. |
| 5 | **Merge-protokol** (morgen) | **Go fra telefonen (ejer 24/9):** hvert UI-kort får Vercel-preview-link + billeder (desktop 1440 + mobil 390, `scripts/pr-shots.mjs` når #5565 er bygget), så ejeren kan sige "merge" fra mobilen uden at åbne PR'en. Kategorierne i AGENTS.md hard rule 35 (#5508) merges uden go. Ejer-go pr. bølge; >5 PR'er = eksplicit bulk-go ([fleet-playbook](../.claude/learnings/) bølge 2). **Hurtig-merge (4/8, strict=false):** godkendte PRs merges med `gh pr merge --auto --squash` og lander når DERES egen CI er grøn — ingen update-branch/omkørsler. Kryds-PR-kombinationsfejl fanges først af main-CI EFTER merge, derfor: samme-fil-PRs sekvenseres stadig, og rød main = stop-alt-fix-først (se GITHUB_WORKFLOW.md §Hurtige merges). Rækkefølge (= kø-rækkefølge): backend/lav-konflikt → store UI-PR'er → bredeste PR (med migration) sidst; snapshots refreshes i DENS worktree. `database/2026-*.sql` auto-applies på prod ved merge — review SQL FØR merge; post-merge må Claude selv apply/verificere via MCP under #2642-rammerne (AGENTS.md hard rule 9; destruktivt = ejer-gated). Mellemliggende deploy-verify-fails i en merge-salve er støj; kun SIDSTE merges deploy-verify + auto-migrate tæller. **Backend-PR'er i kaede (#4919):** brug `scripts/merge-queue.ps1` i stedet for manuelle `gh pr merge`-kald i hurtig raekkefolge - den venter paa Railway+Deploy verify mellem hver merge og undgaar etape-tick-vinduet (HH:57-HH:03). | Alle merges har ejer-go |
| 5b | **Done-flip pr. merged issue (OBLIGATORISK)** | Umiddelbart efter HVER merge: `gh issue edit <N> --add-label claude:done --remove-label claude:todo` + kort shipped-kommentar med PR-nr (via gh-retry-wrapper). Gør det PR-for-PR i merge-løkken — ikke som et separat "til sidst"-trin der glemmes. **Gælder ALLE merges, også enkelt-PR'er uden for bølger (triage-sessioner, ops-fixes): merges en PR med `#N` i titlen, flippes #N i samme tur** (ejer 6/9; #4896/#4899/#4900/#4903 stod som todo samme aften som fixet var på main). | **Nul af bølgens merged issues må stå tilbage som `claude:todo`.** Den hyppigste close-out-fejl: PR merges, issue glemmes → backlog fyldes med done-men-åbne issues (ejer-frustration 2026-06-21: ~14 done issues stod stadig som todo). |
| 6 | **Bølge-artifact + done-verifikation** | Orkestrator skriver `docs/audits/night-wave-YYYY-MM-DD.md` (template nedenfor) ved close-out — inkl. udfyldt `Issues → claude:done`-række. | Artifact committet **og** done-flip verificeret: `gh issue list --label claude:todo` viser ingen af bølgens merged issues. |
| 6b | **Process-oprydning (#4920)** | `pwsh -File scripts/close-out-cleanup.ps1` (dry-run), `-Execute` hvis den finder noget. Orkestratoren lukker desuden sine egne preview-servere (`preview_stop`) saa snart ejeren har set fladen. | Ingen efterladte `gh --watch`/vite-preview/playwright-processer tilbage; `keep-awake.ps1` og Claude Codes egne processer er urørt. |

## Preflight-detaljer

`scripts/preflight-night-wave.ps1` — idempotent, read-only default; `-Fix` retter kun powercfg-timeouts. JSON-state: `.codex.local/night-wave-preflight.json`.

| Check | NO-GO hvis | Note |
|---|---|---|
| Standby/hibernate AC-timeout | ≠ 0 | `-Fix` kører `powercfg /change standby-timeout-ac 0` + `hibernate-timeout-ac 0`. Kræver evt. elevated shell på nogle OEM-configs. `powercfg /a`-linjen i output afslører Modern Standby (S0) — S0-maskiner kan sove trods timeout 0; verificér første nat. |
| gh GraphQL-probe | Alle 5 forsøg fejler | 1. forsøg fejler ~40% af tiden (kendt) — agenter SKAL bruge 4-5× retry-wrapper med 3-4s pause på alle gh-kald. |
| `git fetch --prune origin` | Fetch fejler | Dirty main-checkout er kun warn (agenter brancher fra origin/main). |
| Ledig disk C: | < 10 GB | Kør `npm run cleanup:worktrees:run` først. |
| node på PATH | Mangler | node_modules-mangler er kun warn. |
| origin/main test-sanity (frontend `node --test`) | Basen fejler frontend `node --test` | Fanger en rød `origin/main` FØR en fleet brancher fra den (natbølge 23/6: ugyldig patch-notes-category brækkede `frontend-build` på ALLE 15 PR'er → unblocker-PR [#1772](https://github.com/NicolaiDolmer/CyclingZone/issues/1772)). Kører kun når arbejdstræets `frontend/` er identisk med `origin/main` (ellers WARN: synk checkout og kør igen). Holdt let (~2s): kun frontend `node --test` — build forbliver CI's required `frontend-build`-gate; backend udeladt (~17s). JSON-state: `originMainTest` = green/red/diverged/skip. |

## Agent-regler (fra fleet-playbook, bølge 1-3-læringer)

- **Branch fra origin/main som FØRSTE skridt:** `git checkout -b <branch> origin/main` (worktrees oprettet fra HEAD kan stå på en feature-branch).
- **Heredoc-forbud i ALLE spawn-prompter (F3-bølgen 21/8: en worker frøs PERMANENT i `<<'EOF'` og døde):** commit-beskeder og filer skrives med Write-værktøjet + `git commit -F <fil>` — aldrig heredoc/inline multi-line. Skriv forbuddet EKSPLICIT ind i hver worker-prompt; memory-reglen arver ikke af sig selv. Samme bølge: linter-/scriptkald der kan hænge (fx migrations-idempotens-linteren) køres som separat kommando med kort timeout — hænger den, skip + notér i PR-body.
- **Launch-bevis-tjek: tæl `started`-entries i workflow-journalen mod forventet antal workers** straks efter launch — en agent kan dø tavst ved spawn (transient classifier-fejl, F3-bølgen 21/8: 5/6 startede, sporet stod usynligt i kø). Manglende spor re-spawnes frisk med det samme.
- **PR-body:** `## Brugerverifikation` med mindst ét `- [x]` ELLER `backend-only`/`docs-only`-label — ellers fejler PR-checket.
- **PR'er oprettes som draft og markeres ready til sidst** (CodeRabbit-attempts, 7/9) — undgår at hvert wip-push tæller som et CodeRabbit-review-forsøg. CodeRabbit-CLI'en er valgfri (#6654): kun hvis `coderabbit` er installeret, én runde `coderabbit review --base main --committed` før `gh pr ready`; mangler den, blokerer det ikke. Review-kravet er CI-checket `review-gate` (Codex, + Claude på højrisiko).
- **PatchNotes:** agenter rører IKKE `frontend/src/data/patchNotes.js` eller `patch-notes/released/`; en note er et fragment i `patch-notes/pending/` (merge-toget nummererer).
- **Relaterede bugs (samme rod-domæne) = ÉN agent** — tjek fil-overlap før fan-out.
- **gh-retry:** alle gh-kald i 4-5× retry-loop (3-4s pause); GraphQL rammes hårdere end REST. Brug den delte wrapper i stedet for copy-paste (#1285): bash → `source scripts/lib/gh-retry.sh` + `gh_with_retry <args>`; PowerShell → `. scripts/lib/gh-retry.ps1` + `Invoke-GhWithRetry @('issue','comment','42','--body','...')`. Defaults: 5 forsøg, 3s pause (override via `GH_RETRY_ATTEMPTS`/`GH_RETRY_DELAY` i bash eller `-Attempts`/`-DelaySeconds` i PS). Preflight flagger desuden degraderet gh-auth som WARN (ikke NO-GO).
- **frontend-smoke-fejl klassificeres pr. PR:** `did not exit` = teardown-flake (advisory) vs `pixels`/`toHaveScreenshot` = ægte diff → refresh ALLE 3 playwright-projekter.
- **Semantiske kryds-PR-konflikter** (to agenter redesigner samme modul) løses centralt af orkestrator: MERGE intentionerne, vælg ikke side.
- **Agenter må IKKE selv spawne baggrunds-underagenter** — de ender i idle-vent på børn hvis notifikationer de aldrig ser (natbølge 12/7: oprydnings-agenten hang 2× sådan og skulle nudges). Skriv eksplicit "arbejd sekventielt, ingen under-agenter" i agent-prompts; orkestratoren ejer al fan-out.
- **Workers starter ALDRIG en watcher eller dev-server der overlever dem (#4920):** intet `gh pr checks --watch`/`gh run watch`, intet `npm run dev`/`vite`, ingen baggrunds-playwright, intet `node --test --watch`. CI laeses med enkelte `gh pr checks`-kald. Session-close-out 6/9 fandt en efterladt `gh pr checks --watch` 2 t 45 min efter merge + en preview-server paa port 5188 + playwright-processer, som sammen aad CPU og fik "CI tager 3 timer" til at se rigtigt ud. `scripts/close-out-cleanup.ps1` finder og (med `-Execute`) fjerner dem ved close-out; rører aldrig `keep-awake.ps1` eller Claude Codes egne processer (filtreret paa kommandolinje, ikke "alle node").
- **Verify/review-agenter: brug `gh pr diff <url>` — ALDRIG `git checkout` i hoved-checkoutet** (eller giv dem også worktree-isolation). Natbølge 19/6: en verify-agent uden isolation checkede en `review/*`-branch ud i hoved-checkoutet og efterlod det dér, så orkestratoren måtte gendanne `main`. Read-only diff-review kræver ingen lokal branch-switch.
- **TIER WAVE (ejer-godkendt 6/9 efter v4-bølgen):** bølge-workers kører LOKALT kun målrettede tests (de filer/mekanikker de rører) + `tsc` + `preflight-pr.ps1`; CI er den fulde gate (backend-suite, guards, alle 3 e2e-projekter) og intet merges uden grøn CI. Harness-ankre: ÉN baseline pr. main (orkestratoren kører 3 seeds én gang og gemmer under `backend/scripts/out/baseline/`), laner kører kun deres egen branch. Kører orkestratoren bevidst fuld e2e på main uden diff, sætter den `E2E_ALLOW_NO_DIFF=1`; ellers stopper `playwright.config.js` kørslen (#9289, 8/12). Fuld e2e lokalt KUN når PR'en ændrer markup/snapshots, aldrig for i18n-nøgler alene. _Målt 6/9: verifikation var 50-60 % af en 90-minutters lane, og CI kørte den samme fulde suite igen; 5-6 workers på én PC gjorde hver kørsel 2-3× langsommere. Maks 3 samtidige byg-workers pr. PC._ **Opdateret 11/9 (#5142): loftet er nu 4 laner + verifikations-semafor 2 (`scripts/verify-lock.ps1`) — samtidigheden er flyttet fra antallet af workers til antallet af tunge kørsler, fordi det var kørslerne og ikke lanerne der åd CPU'en.** Enkelt-sessioner uden for bølger beholder TIER FULL.
- **Livstegn (6/9, håndhævet af tooling 7/9 - #4918):** hver worker pusher inden 10 min (tom commit ok) og derefter hvert 15. min. Orkestratoren kører `scripts/wave-lane-watch.ps1` hvert 15. min — den måler på BRANCH (`origin/<branch>` push-ahead + alder, dirty filer i worktreet), ikke på en antaget mappe-sti. Tavs >45 min uden push → scriptet skriver selv en `recovery-brief-<slug>.md` med målt WIP (commits ahead, dirty filer, sidste 3 commits, sidste ændrede fil) og "reset aldrig, commit ucommitted arbejde først som wip" — klar til spawn i SAMME worktree. Briefs til nye workers genereres med `scripts/make-wave-brief.mjs` (config → selvstændig brief med LIVSTEGN- og TIER WAVE-blokkene altid inkluderet — selvtestet, kan ikke glemmes fra brief til brief). _6/9: tre agenter frøs (én i nat, to på samme lane); én blev fejlklassificeret som frossen fordi tjekket kiggede i en forkert mappe._
- **Lagdelt verifikation (ejer-godkendt 8/8, #3556):** små, isolerede UI-diffs bruger `node scripts/verify-affected.mjs` til målrettede specs lokalt; CI's required checks bærer den fulde suite. TIER FULL-diffs kræver stadig fuld lokal suite. **Kun ÉN fuld e2e-suite ad gangen pr. maskine** (serial test-slot — parallelle `npm run test:e2e`-kørsler deler port/build-artefakter og gav falske fejl, natbølgens læring 7-8/8).

## Orkestrator-regler (ejer-godkendt 5/8 efter natbølge 4.-5./8)

Kanonisk formulering: [`AGENTS.md` §Orkestrering af parallelle agenter](../AGENTS.md) (hard rules 10-15). Den operationelle udgave:

- **Luk hvert spor eksplicit.** Redder du et spors arbejde manuelt, slutter redningen med `TaskStop` — ikke med at PR'en er oprettet. _4 agenter kørte 10-12 timer efter deres arbejde var reddet; >1 mio. tokens._
- **Tjek agent-tilstand med agent-værktøjet.** `TaskList` er todo-listen, ikke baggrundsopgaverne. Skriv hvilket værktøj konklusionen bygger på. _"Ingen agenter kører" var forkert i timevis, målt med det forkerte værktøj._
- **PR-loftet er fjernet (ejer-beslutning 22/9, variant B, #5510).** Lanerne (4) og verifikations-semaforen (2) er fortsat bremsen. _Loftet kom fra en bølge hvor køen nåede 23 PR'er og `patchNotes.js`-konflikterne voksede hurtigere end de blev lukket; årsagen er fjernet — bølge-PR'er må ikke røre PatchNotesPage/patchNotes, patch notes samles ved close-out._
- **Merge-koe-guard (#4919): een merge ad gangen, vent paa deploy foer naeste.** `scripts/merge-queue.ps1 -Pr "N,M,..."` merger sekventielt, venter paa groen CI (main) + "Deploy verify" (Railway+smoke) for backend-PR'er (ellers mindst 3 min), og merger aldrig i etape-tick-vinduet HH:57-HH:03. `-DryRun` viser hvor koeen ville standse foer en rigtig koersel. _6/9 kl. 15:46: fem backend-PR'er merget paa eet minut fik Railway til at deploye fem gange i traek, og "Deploy verify" blinkede roed i afloesnings-oejeblikkene._
- **Genmål før du dispatcher.** Issue-tal >1 uge gamle er kilder, ikke facts. _247→225.947 · 807→1.399 · "grøn"→90× drift._
- **Dispatch-forfilter pr. kandidat-issue:** `gh issue view N --json state` + findes der en merged PR med `Refs #N`? _4 spor i nat var allerede løst; ét kald pr. kandidat havde fanget alle fire._
- **Isolation før skala:** ✅ lukket 5/8 ([#3367](https://github.com/NicolaiDolmer/CyclingZone/issues/3367)). Worktrees junctioner til en lockfile-hashet cache i `%LOCALAPPDATA%\CyclingZone\node-modules-cache\`, ikke til hoved-checkoutet. Preflight advarer hvis en legacy-junction ind i main dukker op igen. _Delt install ramte 4 af 20 spor; `npm ci` gennem junctionen tømte hoved-checkoutet midt i bølgen._
- **Beslutningsoplæg indeholder målinger, ikke gæt.** Mål først, præsentér så — ét spørgsmål ad gangen.

## Recovery (workflow dør med parent-session)

Detektion: `git worktree list` + `gh pr list --head <branch>` pr. spor. Genopretning i prioriteret rækkefølge:

| Tilstand | Handling |
|---|---|
| Branch pushet, ingen PR | Opret PR fra worktree'ets `.pr-body-*.md` |
| Uncommitted arbejde i worktree | Fortsæt agent i SAMME worktree (ikke ny worktree) |
| Untracked filer (agent-timeout) | Samme mønster — fortsæt i worktree'et |
| Intet spor | Re-spawn agenten fra issue (frisk) |

`resumeFromRunId` virker kun med uændret agent-rækkefølge — fortsættelser i worktrees er mere robuste.

## Anti-hang (stall-watchdog + chunking + keep-awake)

> **Indført efter natbølge 2026-07-03.** Maskinen gik i **S0 Modern Standby ~01:15** midt i kørslen (trods `standby-timeout-ac=0`) → 2 agenter frøs → `parallel()`-barrieren ventede evigt på dem → **ingen completion-notifikation**. Hanget blev først opdaget ~7 timer senere. 18/21 spor nåede i mål; de 2 frosne (+ 1 falsk-positiv) blev genoprettet manuelt. Tre lag lukker hullet:

1. **Keep-awake (rod-årsag).** `powercfg standby-timeout-ac=0` er IKKE nok på en S0-maskine. Kør `scripts/keep-awake.ps1` i sit EGET terminal-vindue for hele bølgens varighed (`SetThreadExecutionState(ES_SYSTEM_REQUIRED)` holder systemet vågent så længe processen kører). Preflightens `powercfg /a`-linje afslører om maskinen er S0 (Standby S0 Low Power Idle) — er den det, er keep-awake obligatorisk.
2. **Blast-radius: ÉT Workflow-kald, 4 laner** (opdateret 2026-09-11, [#5142](https://github.com/NicolaiDolmer/CyclingZone/issues/5142)). Bølgen startes med ét `Workflow({ scriptPath: ".claude/workflows/wave.js", ... })`-kald, og alle spor kører gennem dets lane-pool på 4. Det gamle råd her — "flere Workflow-kald på ~6-8 agenter hver" — var svaret på en 21-agent-`parallel()`-barriere og gælder ikke længere: lane-poolen har ingen barriere mellem spor, loftet er 4, og de får plads i ét kald. Blast-radiussen håndteres i stedet af `wave.js` selv: ved bekræftet frys stopper bølgen og rapporterer de ustartede spor til relancering, i stedet for at køre videre med usynligt reduceret kapacitet.
3. **Stall-watchdog (detektion).** Kør `scripts/night-wave-stall-watch.ps1` periodisk (hvert ~8-10 min) under bølgen. Den krydser to ground-truth-signaler: worktree-fremdrift (0 ahead + rent arbejdstræ = intet produceret) og transcript-mtime (frossen > StallMinutes). Flagede spor genoprettes per §Recovery **uden** at vente på barrieren. Auto-detekterer nyeste Workflow-run; `-Json` for maskinlæsbart output. Er en tynd wrapper (#3423) om `scripts/agent-stall-watch.ps1`, som bruges direkte til at overvåge almindelige (ikke-natbølge) worktree-sessioner uden for `.claude/worktrees`. **Til selve bølge-kadencen (hvert 15. min, #4918) bruges i stedet `scripts/wave-lane-watch.ps1`** — samme to grundsignaler, men lane-nummereret pr. branch og med automatisk recovery-brief ved TAVS (se pipeline-trin 4b ovenfor).

Kombinér: `status="running"` ≠ fremdrift (jf. memory `feedback_verify_background_progress`). En frossen transcript-mtime + 0 worktree-fremdrift = hang, ikke langsom agent.

> **Natbølge 17/7-læring (orkestratoren vågnede aldrig):** én frossen agent holdt chunk-barrieren åben → ingen completion-notifikation, og ScheduleWakeup-fallback-heartbeaten fyrede aldrig (tavs single point of failure). Maskinen sov IKKE (keep-awake virkede). Konsekvens: 4. lag er obligatorisk — **per-agent timeout i workflow-scriptet** så barrieren aldrig kan hænge evigt, og heartbeat må ALDRIG være eneste vækning. Keep-awake kan orkestratoren selv starte som baggrundsproces ved preflight-GO (bekræftet 17/7). Detaljer: `.claude/learnings/2026-07-17-night-wave-orchestrator-never-woke.md`.

## Reviewer-tjeklisten: input og punkt 10-12 (24/9, #5507)

Spejl af `reviewPrompt()` i `.claude/workflows/wave.js`, som er kilden; samme tekst står i `docs/PARALLEL_WORKTREE_ORCHESTRATION.md`, og `scripts/wave-freeze.test.mjs` fejler hvis et af punkterne 10-12 mangler her. Hvorfor: tre PR'er kom igennem review med en body der påstod noget koden ikke bar (#5501 en preview-parameter der kun fandtes i mocken, #5503 en kontakt uden kaldested, #5446 en kontakt som tre læsere gik udenom).

**Input før tjeklisten** (køres i forgrunden; et script-fund citeres i fundets evidence):

- a. `node scripts/check-pr-claims.mjs --pr <N>` - PR-bodyens `?param=`, kontaktnøgler, filstier, endpoints og env-navne slået op i diffen og på main (findes / findes-ikke / kun-mock-preview), med kaldesteder pr. kontakt.
- b. `node scripts/check-flag-liveness.mjs` - kontakt-vagten (læser, migration, test med kontakten tændt) mod baselinen.
- c. `gh issue view <N> --repo NicolaiDolmer/CyclingZone --comments` - issuets seneste kommentarer: målepunkt, ejer-beslutninger og rettelser.

Fejler a eller b, skriver revieweren det i summary og tjekker punkt 10-12 i hånden.

- **10. BEVIS** - hvert `- [x]` der siger verificeret/målt/testet/kørt/grøn, skal have kommando + output (eller et CI-link) i bodyen. Et flueben uden bevis er en bemærkning (category `verifikation`). En preview/prod-påstand som input a svarer `findes-ikke` eller `kun-mock-preview` til, er en bemærkning før 2026-10-01 og BLOKERENDE fra 2026-10-01 (#5501).
- **11. NY KONTAKT** - indfører diffen en kontakt (app_config-nøgle, `*_FLAG_KEY`, opts-felt), lister revieweren ALLE kaldesteder (input a eller `git grep -n <navn>`) og de filer der læser det GAMLE, som kontakten skulle erstatte (#5446). En kontakt uden læser/kaldested, eller med læsere udenom, som bodyen kalder færdig, er en bemærkning før 2026-10-01 og BLOKERENDE fra 2026-10-01 (#5503). Står hullet åbent erklæret under "Ikke dækket", er det en bemærkning.
- **12. MÅLEPUNKT** - issuets målepunkt (body + seneste kommentarer, input c) holdes op mod PR-bodyens før/efter. Flag hvis målepunktet er uændret, hvis "før" allerede var grønt, eller hvis bodyen påstår en rod-årsag som ingen måling i PR'en viser (#5503).

Dom: punkt 10 og 11 er BEMÆRKNINGER før 2026-10-01 og BLOKERENDE fra 2026-10-01 - samme dato som det planlagte skift af `.github/workflows/done-guard.yml` (trinnene står i workflowets header).

## Reviewer-tjeklisten: punkt 13-18 (3/11, #7587)

Spejl af punkt 13-18 i `reviewPrompt()`; `scripts/wave-freeze.test.mjs` fejler, hvis et af dem mangler her eller i `docs/PARALLEL_WORKTREE_ORCHESTRATION.md`. Hvorfor: bølgen 3/11 (11 spor) havde fire PR'er der ventede på røde CI-vagter lanen selv kunne rette, to golden-tests der beviste "off" mod den nye kode, og en kode-kommentar med den præcise formel.

- **13. CI-VAGTER** - revieweren kører `gh pr checks <N>` én gang. Rødt pga. diffen (fx ts-core-ratchet, frontend-typecheck-baseline, feature-registry-check) er BLOKERENDE (category `verifikation`); rødt også på main, eller stadig kørende, skrives i summary.
- **14. FROSSEN GOLDEN** - en ny kontakt i motor- eller træningskode skal bevise "off = bit-identisk" mod en fixture genereret af merge-base-koden (SHA i PR-body), ikke af den nye kodes default eller off-gren. Regenereret facit eller manglende bevis er BLOKERENDE.
- **15. HARD RULE 17** - en præcis formel, vægt, tærskel eller et parametervalg i en forklarende kode-kommentar, i docs eller i PR-body er BLOKERENDE (category `secrets`). Runtime-konstanter i selve koden er undtaget efter AGENTS.md hard rule 17.
- **16. PAGINATION** - læser diffen rækker fra Supabase/PostgREST, der kan blive flere end 1000 (loftet pr. kald), skal den pagere (`.range` i løkke) med stabil orden (`.order` på en unik nøgle). Mangler det, er det BLOKERENDE når det rører spillerdata eller penge, ellers en bemærkning.
- **17. FAIL-CLOSED** - ved fejl, timeout, manglende data eller ukendt kontaktværdi gør koden det sikre (ingen udbetaling, ingen adgang, ingen skrivning) og fejler synligt. En catch eller default der fortsætter som om alt er godt (fail-open) på penge, adgang eller prod-skrivning er BLOKERENDE.
- **18. SPILLERTEKST EN/DA** - ny eller ændret spillertekst findes på både engelsk og dansk (EN først). Mangler et sprog, er det BLOKERENDE.

## Bølge-kvalitet 2.0 (3/11, #7587)

- **Briefen kræver CI-vagterne lokalt før push** (`scripts/make-wave-brief.mjs`, `CI_GUARDS`): ts-core-ratchet ved backend/, typecheck-baseline ved frontend/ eller backend/, `generate-feature-status.mjs --check` ved registry/migrationer. Efter sidste push kører lanen selv `gh pr checks <N>` én gang og retter rødt før den melder færdig; CI-status står i slutrapporten.
- **Frossen golden:** spor der rører motor/træning (sti eller scope) får en blok med opskriften: tjek merge-base ud separat i scratch, generér fixturen dér, sammenlign den nye kode med kontakten off mod den. Reglen står i alle byggebriefs.
- **Hard rule 17 i kommentarer:** fast linje i alle byggebriefs og punkt 15 ovenfor.
- **Straks-frigivelse:** et spor der er bygget og reviewet (status `bygget`/`rettet`), frigiver sit ejerskab med det samme via `wave-policy.mjs finish` (agenttype `wave-release`), så merge-køen kan tage det. 3/11 sprang køen et færdigt spor over, fordi frigivelsen ventede på næste intake-tjek. `finishedInWave` sendes stadig med hvert tjek som sikkerhedsnet.
- **Fase 0 genbruger branchens worktree:** fase 0 slår branchen op i `git worktree list --porcelain` og bruger det eksisterende worktree, også når mappenavnet ikke er slug (3/11 blev et spor sprunget over af den grund). Briefen genereres med `worktreePath`; en sti uden for worktree-roden starter ingen lane.
- **balance-internals/ er et link:** `scripts/link-balance-internals.ps1` (kaldt af `setup-worktree.ps1`, altså også `new-worktree.ps1`, og af fase 0 for hvert spor) gør worktreets `balance-internals/` til en junction til den delte OneDrive-mappe. En lokal mappe flyttes ind uden overskrivning. Oprydningen (`close-out-cleanup-junctions.ps1`, brugt af `remove-worktree.ps1` og `prune-merged-worktrees.ps1`) nægter at fjerne et worktree, hvis dets `balance-internals/` er en rigtig mappe med filer der ikke findes i den delte mappe. Fjern aldrig et worktree med rå `git worktree remove --force`: den følger junctionen.

## Læringer 2-3/9 (den store natbølge, 29 spor, 32 PR'er, 31 merget næste formiddag)

- **Lane-pool i stedet for chunk-barrierer:** to Workflow-kald (6 + 2 laner, cap pr. workflow = CPU−2) over én prioriteret kø, hver lane tager næste spor, per-spor `Promise.race`-timeout. Ingen tomme slots; et spor der døde tavst (anti-slop 00:22) kostede kun sin lane i 90 min. Skabelon: memory `project_night_wave_lane_pool_design`. Lette spor: 45-60 min timeout, ikke 90.
- **Merge INGEN drafts i launch-timen.** Ejerens seks merges kl. 23:44 (før launch-commit) gjorde main rød på fire vagter (canary, warning-budget, bundle-budget, feature-liveness) og alle 32 PR'er røde til kl. 08:42 (#4705). Merge drafts FØR launch med CI-fixup, eller efter bølgen.
- **Session-død er normalen, ikke undtagelsen:** begge workflows døde med sessionen; intet gik tabt fordi hvert spor pushede + oprettede sin PR. Monitor-scriptet (bash `sleep`-loop) døde ved start; `gh pr checks --watch` i baggrunds-Bash er det der vækker.
- **GitHub-runner-køen mætter** ved 30+ PR'er × 3 shards + main-kørsler: annullér mellemliggende main-runs (kun nyeste HEAD tæller, jf. §Merge-protokol), opdatér frontend-PR'er først når shard-CI'en (#4665) er inde, og merge den først.
- **Dry-run-rapporter skal bruge apply'ets predikat:** bestyrelses-scriptet listede 37 kandidater, 13 var reelle; apply-guarden var korrekt, rapporten ikke.
- **Go-kort bygges på diffen:** to kort blev afvist fordi parafrasen af PR-body var forkert (#4695 "markedsværdi", #4675 "19 / 25"). Citer locale-strengene ordret (memory `feedback_present_pr_from_diff_not_body`).
- **Go-kortet siger altid "Reviewet af":** CodeRabbit ja/nej og reviewer-agent ja/nej (ejer 11/9, #5156: reviewer-agenten i wave.js er den formelle gate, CodeRabbit på Essentials er bonus med loft på ca. 5 reviews/time). Bidt 11/9 på #5134, hvor det kom som en overraskelse hvem der havde reviewet.
- **Rollback-SQL må ikke ligge i `database/2026-*.sql`** (auto-migrate ville køre den ved merge, #4677): manual-only-scripts i `database/manual/` med markøren `KOERES IKKE AUTOMATISK`.

## Læringer 17/9 (aftenbølge, 11 spor i to kald, 12 PR'er merget, 0 frys)

- **Bølge 0 "er det allerede lavet?" betaler sig (ejer-krav 17/9):** to READ-ONLY sonnet-agenter forfiltrerede 52 issues på ca. 8 min (issue-state + 3 seneste kommentarer, `gh pr list --search "#N"`, `git log --grep`, målrettet grep). 1 var lavet, 11 delvist; fire ejer-kommentarer ændrede retning. Skriv resten ind i sporets `scopeText`, og lad hver worker gentage tjekket som første trin.
- **Orkestrator-puls = Monitor, ikke cron.** `CronCreate` afvises af auto-mode-classifieren (persistence). Et `Monitor`-script der poller `gh pr list` hvert 90. sekund og kun udskriver NYE linjer (`PR #N GREEN|RED`) vækker orkestratoren præcis når der er noget at merge. Maks 30 min pr. arming: re-arm ved udløb. Det holdt PR-loftet og gav merges undervejs i stedet for en bunke til sidst.
- **Hold hook-/pre-commit-PR'er tilbage til alle laner er færdige.** Lanerne rebaser på main før push, så en ny pre-commit-hook rammer dem midt i arbejdet. #5344 blev merget sidst; ingen lane brød.
- **Et issue i en godkendt bølgeplan er ikke en godkendt løsning.** Spor 2C (#5321) viste sig at være et usynligt ratingfald for alle spillere. Lanen byggede en rimelig rettelse, men ejeren var ikke med på problem og løsning: "Du kan da ikke bare designe så vigtig en løsning uden at inddrage mig?" Når et spillervendt spor vokser ud over issuet: stop, forklar problem + A/B i klart sprog, få go, og kør rettelsen som eget ét-spors `wave.js`-kald.
- **Mål mod prod-rækken før du tror på en hypotese.** Orkestratorens første forklaring (cachet chunk) var forkert og blev afkræftet af ejerens hard reload på to minutter. Det der pegede rigtigt var at regne samme rytter med begge opskrifter (44 mod 41) og derefter med og uden nøglerne (`Number(null) === 0`, `Number(undefined)` er NaN).
- **En lanes vagt-tests kan bygge på den fejl en anden lane fjerner.** #5346's guards beviste fejlklassen via et sammenfald, som #5352 fjernede; efter `update-branch` gik PR'en rød på sine egne selvtjek. Ved to PR'er på samme issue: merge fundamentet først, og forvent et test-ret-trin på den anden (`WAVE-FOLLOWUP:` i samme worktree, kun tests).
- **Webkit-flaken (#4925) er ikke længere billig:** 4 af 12 PR'er, altid `seo-public-routes` i mobile-webkit (React #418), to reruns i træk fejlede på én PR. Evidens ligger på issuet; næste skridt er et undersøgelsesspor, ikke flere reruns.
- **Reviewer-BEMÆRKNINGER forsvinder, hvis ingen samler dem op.** 17/9 lå der 20 ikke-blokerende fund i journalen; seks var reelle og blev først til issues ved close-out tre dage senere (#5423-#5428). Gør det til et fast close-out-trin: læs `findings` for alle spor og opret issues samme aften.

## Læringer 5-6/9 (26 spor, 7 workflows, 28 PR'er; 6 frosne agenter)

- **En frossen agent holder sin plads i workflowets samtidigheds-loft.** Per-spor-timeout (hard rule 21) lader lanen gå videre, men det nye `agent()`-kald står i kø bag den frosne, så kapaciteten falder tavst (bølge A kørte 2 af 6 laner i 2,5 time). Enkelt-agenter kan ikke stoppes. **Ved bekræftet frys (transcript-mtime > 25 min + ingen worktree-fremdrift): stop hele workflowet og relancér de ustartede spor som ny bølge + recovery af de frosne i SAMME worktrees.** Vent aldrig på timeouten. Postmortem: `.claude/learnings/2026-09-06-frozen-workflow-agents-hold-concurrency-slots.md`.
- **Frys er sporadisk, ikke et kommandomønster:** de seks hang på `git push`, `sed -n`, `node --test`, `gh pr checks | grep`, `cat` og `sleep 5; cat`. Samme mønstre lykkedes 98/99 gange hos andre. Kommandodisciplin (én linje, absolutte stier, ingen `sleep`) gør recovery lettere, men forebygger ikke.
- **Recovery-brief = målt WIP-status** (commits ahead, pushet?, dirty filer, sidste kommando) + "reset aldrig". Fem af seks frosne spor havde arbejde på disk; intet gik tabt.
- **Dispatch-forfilteret skal læse sidste ejer-kommentar,** ikke kun state + merged PR'er: #4404 havde en låst beslutning 4/9 der pegede modsat briefen; #4377 var allerede rettet af tre PR'er. Workers fangede begge selv, men det kostede spor-tid.
- **Briefs må ikke referere tal fra hukommelsen:** "18 dubletpar" stod i MASTERPLAN fra 31/8-auditten, briefen pegede på 4/9-filen (0 fundet). Slå filen op før du skriver tallet ind.
- Generér bølge-scripts fra ét kildescript (`make-wave-e.js`-mønstret: KEEP-liste + recovery-note) i stedet for at genskrive prompter; backticks i indsat tekst skal escapes som `\``.

## Vercel deploy-rate-limit (høj-tempo-bølger)

**Status 2026-06-23: projektet er på Vercel Pro** — det aggressive hobby-rate-limit ("retry in 24 hours", ramt 2026-06-20 efter ~13 hurtige merges) gælder derfor ikke længere i praksis. *Historisk på hobby-tier:* en høj-tempo-bølge kunne fryse **frontend-prod på sidste gode deploy** indtil reset/manuel re-deploy; **Railway (backend) var upåvirket**. Pro kan teoretisk stadig ramme et loft ved ekstreme bølger — overvåg, men forvent ikke 24t-frys.
- **Forebyg:** Pro løfter loftet markant; kun ved ekstreme bølger er det relevant at batche frontend-merges.
- **Detektér:** `gh api repos/<repo>/commits/main/status --jq '.statuses[]|select(.context|test("Vercel"))|.state+" | "+.description'` → "rate limited".
- **Håndtér:** bloker IKKE merges på Vercel-checken (advisory) — verificér frontend via CI `frontend-build` (required) i stedet. Prioritér backend-arbejde (Railway-deploybart) under lockout. Notér tydeligt i close-out at frontend venter deploy.

## Bølge-artifact-template (`docs/audits/night-wave-YYYY-MM-DD.md`)

```markdown
# Natbølge YYYY-MM-DD

| Metrik | Værdi |
|---|---|
| Start/slut (lokal tid) | HH:MM → HH:MM |
| Agenter launched / fuldført / døde | N / N / N |
| PR'er åbnet / merged | N / N |
| Issues → claude:done | #N, #N, ... |
| gh-401-retries (preflight-probe + bølge) | N |
| Recoveries (type) | N (pushed-no-PR: N, uncommitted: N) |
| Preflight | GO kl. HH:MM (.codex.local/night-wave-preflight.json) |

## Afvigelser/læringer
- ...
```

Trend over tid = PR'er pr. bølge pr. wall-clock-time — bruges i [#605](https://github.com/NicolaiDolmer/CyclingZone/issues/605)-sporet som velocity-måling.

---

_Refs #605. Se også: [`AGENT_ARCHITECTURE.md`](AGENT_ARCHITECTURE.md) (parallel-session-safety), [`WORKTREE_WORKFLOW.md`](WORKTREE_WORKFLOW.md), `.claude/learnings/` (natbølge-postmortems)._

## Haendelserne bag hard rules 10-30 (#4502)

> Flyttet hertil fra `AGENTS.md` 31/8. **Reglerne selv staar uaendret i AGENTS.md** og er laast af
> `agents-md-required-rules`-vagten i `scripts/check-agent-token-hygiene.ps1`, som exit 1'er hvis en af
> de 22 bindende regler forsvinder. Kun hændelses-begrundelserne er flyttet, fordi AGENTS.md brød sit
> token-loft (6.574 mod 6.500) da fire nye SSOT-omraader og dev-server-linjen landede samme morgen.
>
> Hændelsen er ikke pynt: en regel uden den hændelse der udloeste den bliver til prosa der drifter.
> Laes dem naar du skal forstaa HVORFOR en regel er skarp, eller naar du overvejer at boeje den.

**Regel 5 - Patch notes er obligatoriske ved enhver brugerrettet aendring**

- _Pre-push hook (loop B i AI_LOOPS.md) håndhæver dette. **Samme rutine for Hjælp/FAQ** (#1171): ændrer eller tilføjer slicen en spilmekanik spillere skal forstå, opdatér `frontend/public/locales/{en,da}/help.json` (+ `HelpPage.jsx` SECTION_DEFS/FAQ_KEYS ved nye blokke) eller skriv hvorfor ikke. **i18n leak-guard (#1068):** `scripts/i18n-check-leaks.mjs` (CI-job `leak-check` + pre-commit via lint-staged) blokerer NYE danske strenge i EN-locale-værdier og player-facing kode. Kendte leaks ligger i `scripts/i18n-leaks-baseline.json` — en ratchet der kun må skrumpe: fix leaks og stram med `node scripts/i18n-check-leaks.mjs --update-baseline` i en dedikeret commit; udvid den ALDRIG med nye leaks. Legitimt dansk (admin-flader, dual-page privacy, PatchNotes-data, brand-termer) tilføjes i stedet til LOCALE_ALLOWLIST/EXEMPT i scriptet med begrundelse._

**Regel 8 - OneDrive-context hardlinks (siden 2026-05-07, scope reduceret 2026-05-12 per #327)**

- _Memory og `.codex.local/SUPABASE_CONTEXT.md` + `supabase-readonly.env` er HARDLINKEDE til `~/OneDrive/CyclingZone-context/`, ikke kopier. Edit-tool BRYDER hardlinket → drift på næste PC. Efter manuel edit af disse filer: kør `pwsh -File scripts/link-onedrive-context.ps1` for at re-etablere. Ved drift-konflikt: læs INDHOLDET af begge versioner — antag ikke "nyeste timestamp vinder". Pure additive → tag den længere; sletning → STOP og spørg bruger. Default: OneDrive vinder. **Produktionssecrets (`*.env`, `.mcp.json`) er IKKE længere OneDrive-hardlinked** — bootstrappes nu via Infisical (`infisical export --env=dev > backend/.env`); se `docs/decisions/secret-management-adr.md`. Detaljer: `docs/CROSS_PC_SETUP.md` + `docs/HOOKS.md`._

**Regel 10 - Enhver agent har en terminal-tilstand du har SET**

- _Natbølge 4.-5./8: fire agenter kørte videre i 10-12 timer efter deres arbejde var reddet manuelt. Over 1 mio. tokens brændt på spor der var færdige._

**Regel 11 - Paastande om systemtilstand kraever en positiv observation**

- _Samme nat: `TaskList` blev brugt til at konkludere at ingen agenter kørte. TaskList er todo-listen, ikke baggrundsopgaverne — forkert værktøj gav en forkert konklusion der holdt i timevis._

**Regel 12 - PR-loftet er fjernet (ejer-beslutning 22/9, variant B, #5510)**

- _Loftet blev indført efter en bølge hvor køen nåede 23 PR'er og konflikterne i `patchNotes.js` voksede hurtigere end de blev lukket, fordi hver ny PR konfliktede med alle de foregående. Årsagen er fjernet: bølge-PR'er må ikke røre PatchNotesPage/patchNotes, patch notes samles ved close-out. Lanerne (4) og verifikations-semaforen (2) er fortsat bremsen._

**Regel 13 - Ingen paastand uden en maaling**

- _Næsten hvert tal i natbølgens issues var forkert med faktor 10-1000: 247 → 225.947 NULL-rækker · 807 → 1.399 udløbende ryttere · "grøn" økonomi → 90× drift._

**Regel 15 - Mennesket beslutter, AI'en fremskaffer beviset**

- _Gennemgående mønster: beslutningsoplæg byggede på issue-tekster i stedet for på prod._

**Regel 18 - Commit i hoved-checkoutet kun bag branch-guarden**

- _Fejlklassen har bidt 5 gange (11/6, 12/6, 13/6, 6/8, 18/8). Sidste gang skiftede hoved-checkoutets branch tre gange inden for én session, mens en parallel session havde ucommitteret arbejde i træet. Se `.claude/learnings/2026-08-06-shared-checkout-cross-session-commit.md`._

**Regel 19 - Konservativ build-selektion efter sidste succesfulde deploy (#6202)**

- _To hændelser på to dage: 17/8 mistede prod-deploys (skip-logikken åd ægte ændringer); 18/8 stod alle prod-deploys i ERROR fordi `VERCEL_GIT_PREVIOUS_SHA` lå uden for Vercels shallow clone og exit 128 tolkes som deploy-fejl ([#3838](https://github.com/NicolaiDolmer/CyclingZone/issues/3838))._

**Regel 20 - Deploy-verify er en del af merge-handlingen**

- _18/8: prod-frontend sad fast på sidste gode deploy i timevis mens merges fortsatte ovenpå den knækkede ignoreCommand._

**Regel 21 - Per-agent-timeout dimensioneres efter samtidighed**

- _Natbølge XL 18/8: 110 min klippede 15 af 32 agenter under 26+ samtidige; e-mail-kæden blev klippet to gange ved 110/150 og leverede på 16 min da maskinen var ledig._

**Regel 22 - Dispatch-forfilter foer HVER spawn**

- _Natbølgen 4.-5./8: fire spor allerede løst. 18/8 formiddag: #3682 lukket 3 dage før. 18/8 eftermiddag: #3066 stod som priority:high-punkt i sessionsprompten men var shipped+lukket 17/8 — ét kald sparede en hel worker._

**Regel 23 - Post-merge guard-tjek af main**

- _18/8 morgen: to vagter knækkede på main efter formiddagens merges og blokerede hele merge-køen (fix `6d5a232c`)._

**Regel 24 - Orkestratoren ejer e2e-slottet**

- _KS3 18/8: workers der selv valgte fuld suite spildte timer på et delt slot._

**Regel 30 - Omraadets SSOT laeses, citeres og opdateres i samme PR**

- _25/8: `CALENDAR_RULES.md` fandtes, var opdateret samme dag og indeholdt ordret advarslen "gulvene er regressionsværn, ikke kvalitetsmål". Linjen var læst. Alligevel blev "1 fritstående enkeltstart OK" rapporteret, hvor 1 kun var et gulv. Ejeren opdagede det selv — ingen gate gjorde. Samme dag blev et Z1-design tegnet med et rollesæt der ville have kollideret med `TeamOrder`-kontrakten, fordi motorens SSOT ikke fandtes endnu._
