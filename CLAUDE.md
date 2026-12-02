# CLAUDE.md

> **GitHub-first** (#70).

## Hard rules

Gælder også Claude Code (AGENTS.md auto-loades ikke her): verificér repo-root før edit · delt context i GitHub/OneDrive, aldrig lokal-only · verificér runtime før TODO/bug · teknisk tvivl undersøges; beslutningsgrænser: §4 · patch notes ved brugerrettet ændring · auto-push efter commit · merge-kø én ad gangen: `scripts/merge-queue.ps1` (#4919) · **stående merge-regler** (rule 35): brand-fix uden ny tekst, motor bag slukket v4/revision, Dependabot/docs/ops uden spillertekst merges ved grøn CI + review-gate + diff-tjek; deploy/regnekraft ejer, ejer-go klæber · **commit kun bag `guard-commit-branch.sh`** (hard rule 18; ved `git -C <dir>` gives guarden samme `<dir>`) · migrationer: apply post-merge per #2642 (auto-migrate.yml), Claude post-verificerer; destruktivt ejer-gated · re-link OneDrive-hardlinks efter manuel edit (`scripts/link-onedrive-context.ps1`) · intet slettes uden arkiv (rule 38). Fuld tekst: [`AGENTS.md`](AGENTS.md); cross-PC + session-rytme: [`docs/AI_OPS_REFERENCE.md`](docs/AI_OPS_REFERENCE.md).

**Byggestop slukket (ejer 25/11, #8729);** spillervendt vises ejeren før merge (AGENTS 37).

## Arbejdsform (ejer 30/11, #8944)

- **Dirigent + spor:** én dirigent-session pr. dag; ét spor pr. emne med én ejer.
- **Værktøj:** review/research/målinger = subagent · ét emne med egen PR = ny session · 3+ uafhængige issues = workflow `wave.js` · dynamisk workflow kun efter ejerens ja.
- **Beslutninger:** spørg straks, stop aldrig (sporene arbejder videre), glem aldrig: hvert svar straks i områdets issue + `docs/NOW.md`; åbne spørgsmål på synlig liste.
- **Model, indsats og Codex:** læs [`docs/AI_CHANNEL_ROUTING.md`](docs/AI_CHANNEL_ROUTING.md) før modelvalg.

## Bølger (ejer 11/9, #5142)

Claude: `Workflow({ scriptPath: "C:\Dev\CyclingZone\.claude\workflows\wave.js", args: { tracks: [...] } })` (LF, `.gitattributes`). Codex: `node scripts/codex-wave.mjs plan.json --run` (#5467). Faelles admission og boelgelaas. Ingen håndskrevne Agent-spawns; `guard-agent-spawn.sh` blokerer dem (fritaget: `WAVE-*:`-præfikser, `READ-ONLY:`, `Explore`/`Plan`). Loft: **laner pr. maskine** (`scripts/wave-capacity.json`: default 4, NICOLAIPC 6), semafor 2 (`verify-lock.ps1 -Max 2 -- <kommando>`), draft-PR 30 min, push 15 min. Bekræftet frys stopper bølgen. Frys, timeout og recovery: [`PARALLEL_WORKTREE_ORCHESTRATION.md`](docs/PARALLEL_WORKTREE_ORCHESTRATION.md).

## Page templates (binding — ejer-godkendt 23/7, #2849)

Enhver manager-app-side bruger én af de 3 kanoniske skabeloner i [`docs/design/PAGE_TEMPLATES.md`](docs/design/PAGE_TEMPLATES.md) · læs den FØR du bygger eller ændrer en side: T1 standard content (max-w-4xl), T2 wide data (cap 1600px), T3 profile/detail (hero + tabs, max-w-5xl). **Smagen** står i [`docs/design/TASTE.md`](docs/design/TASTE.md) (#4623): skabelonen er gulvet, TASTE er målet; enhver UI-PR skal kunne svare ja på tjeklisten. Brug [mobilstandarden](docs/design/MOBILE_TASTE.md) til tabeller, filtre og rækkehandlinger på telefon. Opfind ALDRIG eget sidehoved, container-bredde, padding, radius, typografi-trin eller loading/empty/error-markup. Bindende: én gold primary-knap pr. view, hairline-borders (ingen skygger), 5px card-radius, tabular figures på al numerik, stroke-ikoner (aldrig emoji).

## Auto-loaded (intet at gøre)

- `~/.claude/.../memory/MEMORY.md` — HOT-tier auto-memory (gate >3.200 tok / >54 linjer; WARM: `MEMORY_REFERENCE.md`).
- **Security-advisors** (Supabase MCP `get_advisors`) tjekkes ved session-start; en udokumenteret WARN må aldrig stå over 7 dage (#5153).

## Start (eksplicit)

1. Læs `docs/NOW.md` — kort status (**🎯 Next action** + **🤖 Working agent** øverst, aktiv slice + session-noter). Viser "Working agent" en anden aktiv session → STOP + spørg brugeren før pick-up (#559).
2. **Aktivt issue:** `SESSION_CONTEXT.md` er cache; sandheden er GitHub + `docs/NOW.md`. Stale? `gh issue list --label "claude:todo" --state open --limit 10`
3. `docs/GUARDRAILS_CORE.md` læses KUN ved labels `needs-contract` eller `shared-refactor` (~80% af sessioner skipper).
4. **PR-preflight:** `pwsh -File scripts/preflight-pr.ps1` FØR push (PR-body-krav i headeren). `frontend/` rørt: også `npm run lint`, `node --test`, build. **TIER FULL** (backend, delte libs, i18n, config, >6 filer): `scripts/verify-local.ps1`; frontend/i18n: hele `npm run test:e2e`; snapshots: alle 3 Playwright-projekter (#536); små UI-diffs: `node scripts/verify-affected.mjs`. Loop-guard: 2 CI-fails på samme symptom → STOP + spørg. Tiers: `docs/AI_OPS_REFERENCE.md`.
5. **Efter `git pull` der rør ved en `*package-lock.json`** → `npm run sync-deps`; kun `npm ci` synker pålideligt ([hvorfor](docs/AI_OPS_REFERENCE.md#dependency-sync-efter-git-pull)).

## On-demand docs

Fuld doc-index: [`docs/META_DOCS_INDEX.md`](docs/META_DOCS_INDEX.md). Top-hits:
- `docs/GAME_INVARIANTS.md` — economy-konstanter, finalization-paths, upload-grænser
- `docs/GITHUB_WORKFLOW.md` — issue-state-maskine, close-protocol, Refs vs Closes
- `docs/AGENT_ARCHITECTURE.md` — parallel-session safety, cross-agent failure-modes
- `docs/WORKTREE_WORKFLOW.md` — parallelle sessioner via `scripts/new-worktree.ps1`
- `docs/NIGHT_WAVE_RUNBOOK.md` — natbølge-protokol. Læs FØR enhver natbølge.
- `database/schema-snapshot.json` — kolonnenavne i `relations.<tabel>.columns`. Slå op FØR ad-hoc SQL via MCP; gæt fylder prod-loggen (#3769). `riders`: `firstname`/`lastname`/`birthdate`, ikke `name`/`age`.

## Close-out (per session)

1. **Issue:** `gh issue comment N --body "..."` eller `gh issue close N --reason completed` hvis verificeret. Claude/Codex lukker selv med prod-bevis (`GITHUB_WORKFLOW.md`).
2. **NOW.md:** opdatér ved hvert merge; budget **maks ~1.200 tok**. Trim gamle blokke direkte; opret IKKE `docs/archive/NOW-*.md`. **Obligatorisk:** opdatér **🎯 Next action** + nulstil **🤖 Working agent** til "Ingen aktiv session".
3. **MASTERPLAN.md:** opdatér hvis den prioriterede kø ændrede sig (budget ≤4.500 tok, #8718; rækkefølgen er ejer-godkendt — spørg før omprioritering). **FEATURE_REGISTRY.yml:** opdatér ved flag-flip, feature-luk eller ny kernefunktion, og kør `node scripts/generate-feature-status.mjs` (FEATURE_STATUS.md er genereret, aldrig håndredigeret).
4. **PatchNotesPage.jsx:** opdatér ved enhver brugerrettet ændring (eller skriv hvorfor ikke). Samme rutine for `help.json` (en+da) ved ny/ændret spilmekanik (#1171).
5. **Postmortem:** ved bugfix → `.claude/learnings/<dato>-<slug>.md`.
6. **Token-hygiejne (obligatorisk):** kør `pwsh -File scripts/check-agent-token-hygiene.ps1` (`exit 1` ved budgetbrud). Demotér nye lav-frekvens-HOT-entries til `MEMORY_REFERENCE.md` FØR du lukker.
7. **Boelge-processer:** `pwsh -File scripts/close-out-cleanup.ps1` (dry-run, `-Execute` ved fund; efterladte processer, #4920).
8. **STATUS_BOARD.md:** koer `node scripts/generate-status-board.mjs` ved close-out.

## Session-rytme

- Signalér 🟢/🟡/🔴/🆕 ved break-points
- Ét issue pr. worker; hovedsessionen ejer afslutningen ([workflow](docs/CODEX_WORKFLOWS.md))
- Handoff på issue; fortsæt efter commit
