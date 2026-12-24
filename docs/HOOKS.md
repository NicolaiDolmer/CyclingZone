# Hooks — Cycling Zone

Dette repo har **tre lag** af Claude Code settings/hooks (per [#385](https://github.com/NicolaiDolmer/CyclingZone/issues/385)):

| Lag | Fil | Indhold | Committed |
|---|---|---|---|
| **Project** | `.claude/settings.json` | project-hooks + `enabledPlugins` + `permissions.allow` (delt mellem alle der arbejder på repoet) | Ja |
| **User** | `~/.claude/settings.json` | PC-uafhængig user-config: `theme`, `autoUpdatesChannel`, `env.TZ`, `permissions.deny`, user-niveau hooks (kun referencer til `scripts/hooks/*.sh` — ingen hardcoded paths) | Nej (per-bruger via `scripts/install-user-hooks.ps1`) |
| **PC-local** | `.claude/settings.local.json` | per-PC overrides (fx PC-specifikke permissions). Gitignored. | Nej (per-PC) |

**Vigtigt — matcher-syntax (#385):** Claude Code's PreToolUse/PostToolUse matcher-parser håndterer IKKE regex-alternation (`"Edit|Write|NotebookEdit"`). Hooks fyrede ikke. Splittes derfor i separate entries pr. tool — én `"matcher": "Edit"`, én `"matcher": "Write"`, etc. Samme `hooks`-array kopieres til hver entry.

**Absolutte stier og cwd (#8206):** hver project-hook kaldes som `bash "$CLAUDE_PROJECT_DIR/scripts/hooks/x.sh"` (aldrig relativ sti: fra `frontend/`, et andet worktree eller scratchpad gav det exit 127, og vagten koerte ikke). Hook-processens cwd er ikke noedvendigvis kommandoens mappe (maalt 15/11: hovedmappen, mens Bash stod i et worktree), saa scripts der vurderer "hvor koerer kommandoen" bruger hook-inputtets `cwd` via `scripts/hooks/lib/hook-cwd.sh` (`hook_enter_cwd`, `hook_repo_root`). `scripts/hook-paths.test.mjs` (CI) fejler ved en relativ hook-sti. Overskrifterne nedenfor navngiver scriptet kort.

**Forward-guard:** `scripts/cross-pc-forensic-audit.ps1` scanner alle 3 settings-filer + `scripts/hooks/*.sh` + `.claude/hooks/*.sh` for hardcoded `C:\Users\<name>\` paths (både Windows-native og Git-Bash form). Fail-fast hvis fundet — kør auditen før commit.

**OneDrive-status:** `~/OneDrive/CyclingZone-context/claude-settings/` (med subfolder `skills/github-housekeeping/SKILL.md`) er en historisk leftover fra før 3-lag-modellen. Skills bor nu i `.claude/skills/` i repoet (committed). Mappen er IKKE længere kilden til settings/skills; brugeren kan slette efter manuel verifikation.

> Hooks i Claude Code: se [docs.claude.com/.../hooks](https://docs.claude.com/en/docs/claude-code/hooks). Hook-events der bruges her: `SessionStart`, `Stop`, `PreToolUse`, `PostToolUse`.

---

## Project-level hooks (`.claude/settings.json`)

### Beskeder går til Claude, aldrig til ejeren (#8331, ejer 23/12)

Skriv aldrig `systemMessage` i et hook-script. Brug `tell_agent <event>` fra `scripts/hooks/lib/tell-agent.sh`. Afprøvet 23/12 i rigtige sessioner ved `Stop`:

| Output | Claude fortsætter | Ejeren ser |
|---|---|---|
| `hookSpecificOutput.additionalContext` | ja | intet |
| `decision: block` + `reason` | ja | "Stop hook feedback" og "stop hook problem" |
| `systemMessage` | nej | hele teksten |
| exit-kode forskellig fra 0 | nej | "stop hook problem" |

Er `stop_hook_active` sat, siger scriptet intet og husker ikke punktet som vist. Det kommer så efter næste tur. Teksten beder Claude selv håndtere punktet og kun spørge ejeren med AskUserQuestion, når noget er ejerens beslutning. Codex beholder `decision: block` ved `Stop`, for dets dokumentation nævner ikke `additionalContext` dér.

**Test:** `node --test scripts/stop-hook-noise.test.mjs` fejler, hvis et hook-script igen sender `systemMessage`.

### Kun ved start, ikke når samtalen forkortes (#8331)

`SessionStart` fyrer også, når en samtale forkortes (`source: compact`). Hooks med startbeskeder, GitHub-opslag eller oprydning sourcer `scripts/hooks/lib/hook-source.sh` og stopper der. `set-active-sessions.sh` gør det **ikke**: advarslen om andre sessioner skal overleve en forkortelse. Filteret ligger i scriptet og ikke i `matcher`, så det følger repoet til alle maskiner og også gælder de user-level hooks, der kalder scripts herfra. Ny startbesked: brug filteret.

### `SessionStart` → `bash scripts/session-prefetch-issue.sh`

**Hvad:** Læser `docs/NOW.md`, finder det aktive issue (`#N` i "🎯 Next action"-linjen, med Discord-tag-filter), henter issue + comments via `gh`, og skriver et bounded struktureret resumé til `.codex.local/SESSION_CONTEXT.md`.

**Hvorfor:** Sparer en manuel `gh issue view` round-trip uden at lække hele issue-historikken ind i hver ny session. `CLAUDE.md` auto-loader filen, så outputtet skal være kort.

**Source of truth:** Filen er en lokal, regenererbar cache af GitHub-data — ikke handoff og ikke projekt-sandhed. Varig context skal ligge i GitHub (`docs/NOW.md`, issues, slice-docs) eller OneDrive-context. Codex må ikke skrive unikke session-noter her ved close-out.

**Bounds:** Default `SESSION_CONTEXT_BODY_LIMIT=900`, `SESSION_CONTEXT_COMMENT_LIMIT=450`, `SESSION_CONTEXT_MAX_COMMENTS=1`. Kan overrides i shell-env ved manuel debug.

**Fail-safe:** Exit altid 0. Filen overskrives KUN hvis et gyldigt issue blev hentet — fejl-tilfælde bevarer evt. eksisterende `SESSION_CONTEXT.md`, men den må stadig ikke behandles som canonical state.

**Edge cases håndteret:**
- `gh` ikke installeret eller ikke autentificeret → exit 0, ingen ændring
- `docs/NOW.md` mangler → exit 0
- `#N` ikke fundet i NOW.md → exit 0
- Issue 404 / network error → exit 0
- Discord-tag som `Cycling Zone#8784` → ignoreres (regex kræver non-alphanum før `#`)
- Encoding: `PYTHONIOENCODING=utf-8` så æøå overlever Windows-python

**Strategi for issue-valg (#1097-fix):**
1. Første `#N` i "🎯 Next action"-linjen (`## Aktiv styring`) — det kanoniske pointer til aktivt arbejde per CLAUDE.md Start trin 1
2. Fallback: første `#N` i de første 25 linjer af NOW.md
3. Fallback: hele filen
4. Brugeren styrer ved at opdatere Next action-linjen (den gamle første-`#N`-heuristik blev brudt af permanente top-referencer som Produktkompas-linjen → prefetchede konsekvent forkert issue)

**Verifikation:**
```bash
bash scripts/session-prefetch-issue.sh
cat .codex.local/SESSION_CONTEXT.md
```

### `Stop` → `bash scripts/check-now-md.sh`

**Hvad:** Close-out-reminder ved session-stop. Funktioner:

1. **NOW.md budget-warning** hvis >~1.200 tok (primær gate, jf. #1275) eller >30 linjer — reminder om at trimme gamle close-out-blokke direkte. Auto-archive til `docs/archive/NOW-*.md` er FJERNET per #750 (ejer-beslutning: historik bevares i git-log + issue-tråde; mappen er #684-deny-beskyttet). Hooken muterer aldrig NOW.md.
2. **CLAUDE.md / MEMORY.md budget**-warning hvis over linje-target.
3. **Close-out-detektion** hvis `origin/main` har commits nyere end `docs/NOW.md` indenfor 30 min.
4. **Refs #N reminder** (issue [#75](https://github.com/NicolaiDolmer/CyclingZone/issues/75)) — hvis seneste main-commit har `Refs #N` men det refererede issue ikke har en kommentar med commit-SHA, mindes Claude om close-out.

**Hvorfor:** Token-disciplin + sikrer at session-historik bevares som issue-comments (cross-tool tilgængelig).

**Main blev opdateret (#8331, ejer 23/12):** linjerne om close-out og manglende SHA-kommentar ser på den seneste ændring, som merge-køen ikke selv har lavet (`chore(patch-notes): nummerer ...` springes over). Mens merge-sessionen kører, får kun den linjerne. Kører den ikke, eller er sessionen ukendt, får Claude dem i alle sessioner. En merge-session, der venter (`idle`), tæller som i gang i 30 minutter efter sin seneste tur.

**PR'er på hold (#8331):** merge-vagtens linje om en PR med etiketten `hold` vises kun i merge-sessionen (navnet begynder med "Merge"), mens den kører. Kører den ikke, eller er sessionen ukendt, vises linjen for alle. Alle andre årsager vises altid. Toget melder dog kun "label hold" for en PR på hold, også når den har røde tjek, så dem ser kun merge-sessionen.

**Verifikation:** `bash scripts/hooks/__tests__/test-stop-hook.sh` (selv-cleaner; bevarer NOW.md uændret efter test) og `node --test scripts/check-now-md.test.mjs scripts/stop-hook-noise.test.mjs`.

### `PreToolUse` → `bash scripts/hooks/lint-gh-issue.sh` (matcher: `Bash`) — [#73](https://github.com/NicolaiDolmer/CyclingZone/issues/73)

**Hvad:** Scanner `gh issue ...` Bash-kommandoer for token-spildende mønstre. **Warning-only** (exit 0; tippet går kun til Claude).

Flagger:
- `gh issue view N` uden `--json` → foreslår `--json title,body,labels,state`
- `gh issue list` uden `--label` eller `--limit` → kan hente hele backloggen
- `gh issue view N --comments` uden `--jq` → foreslår `--jq ".comments[-3:]"`

**Opgradering til block-mode:** mulig efter 1-2 ugers brug — skift exit 0 til exit 2 og rute besked til stderr.

### `PreToolUse` → `bash scripts/hooks/check-now-md-edit.sh` (matcher: `Edit`, `Write`, `NotebookEdit` — split per #385) — [#76](https://github.com/NicolaiDolmer/CyclingZone/issues/76)

**Hvad:** Hard-blokerer `Edit`/`Write` på `docs/NOW.md` hvis resulterende linjeantal >30.

**Hvordan:** Læser tool-input via stdin-JSON, beregner delta (`new_string.count('\n') - old_string.count('\n')` for Edit; `content.count('\n')` for Write) og sammenligner med nuværende `wc -l`. Block-mode: exit 2 + stderr.

**Fail-safe:** Hvis `python3` ikke er tilgængeligt eller JSON er korrupt → exit 0 (ingen blokering).

### `PreToolUse` → `bash scripts/hooks/block-archived-edit.sh` (matcher: `Edit`, `Write`, `NotebookEdit` — split per #385) — [#77](https://github.com/NicolaiDolmer/CyclingZone/issues/77)

**Hvad:** Hard-blokerer skriv til paths matchende glob-mønstre i `scripts/hooks/archived-paths.txt`. Default-liste: `docs/archive/**`.

**Tilføj path:** redigér `scripts/hooks/archived-paths.txt` (én glob per linje, `#` for kommentar). Understøtter `*` (path-segment) og `**` (recursive). Absolutte Windows-paths normaliseres til repo-relativ form før match.

**Verifikation:** `bash scripts/hooks/__tests__/test-hooks.sh` dækker alle 3 PreToolUse-hooks. Startbeskederne dækkes af `node --test scripts/start-messages.test.mjs`, som også kører i CI.

### `SessionStart` → `bash scripts/hooks/ensure-scheduled-tasks.sh`

**Hvad:** Sikrer at scheduled-tasks defineret i `scripts/scheduled-tasks/*.json` er registreret på den aktuelle PC. Hvis en SKILL.md mangler under `~/.claude/scheduled-tasks/<taskId>/`, giver hook'en Claude en besked med præcise MCP-parametre — Claude registrerer dem så via `mcp__scheduled-tasks__create_scheduled_task` i sessionen.

**Hvorfor:** scheduled-tasks MCP er user-scoped (per-PC); MCP-serveren har egen state der ikke kan synces via filsystemet alene. Derfor det indirekte mønster: canonical config i repo + hook der nudge'r Claude til at registrere via MCP-tool-call. Idempotent — stille når alt er på plads.

---

## Memory audit (close-out, ikke hook)

### `node scripts/audit-memory-dir.mjs` ([#380](https://github.com/NicolaiDolmer/CyclingZone/issues/380))

**Hvad:** Scanner `~/.claude/projects/C--dev-CyclingZone/memory/*.md` for gamle entries (>=30 dage), dubletter (`description` Levenshtein ≥0.82) og frontmatter-rot. Uden flag: læselig rapport. `--json`: samme som JSON.

**Ved close-out:** `scripts/check-agent-token-hygiene.ps1` kører `--growth` og melder kun ved over 10 % vækst eller ved dubletter. Målepunktet ligger kun på maskinen (`~/.claude/memory-audit-baseline.json`) og flyttes, når det er en uge gammelt. Intet skrives på GitHub. Afløste den ugentlige opgave 23/12 (#8331).

---

## Git hooks (`.githooks/`)

Aktiveres lokalt med:

```bash
git config core.hooksPath .githooks
```

`scripts/setup-local.ps1` gør dette automatisk på ny PC.

### `pre-commit` → `npx lint-staged`

Kører kun lint for staged frontend/backend JS/JSX-filer.

### `pre-push` → `.githooks/pre-push`

Kører før push og blokerer:
- frontend/backend lint-fejl i de pushede commits
- secret-lignende filer eller diff-linjer
- PatchNotes version-duplicates eller PR-version ≤ `origin/main`

Advarer, men blokerer ikke, hvis `docs/NOW.md` er over 60 linjer.

Kører også `scripts/check-agent-token-hygiene.ps1` som warning-only. Den måler standard start-context, `MEMORY.md`, bounded issue-prefetch og seneste Claude transcript, så token-drift bliver synlig før push uden at blokere en vigtig release.

Manuel verifikation:

```bash
node scripts/check-patch-notes-version.js
pwsh -File scripts/agent-doctor.ps1
pwsh -File scripts/check-agent-token-hygiene.ps1
```

---

## User-level hooks (per-PC, ikke committet)

Installeret via `pwsh -File scripts/install-user-hooks.ps1`. Idempotent — bevarer eksisterende settings.

### `SessionStart` → `git fetch --prune origin 2>&1; git status -sb`

**Hvad:** Henter remote-state ved session-start så cross-PC-arbejde er synligt.

### `SessionStart` → `pwsh -File scripts/link-onedrive-context.ps1 ... | Where-Object { ... }`

**Hvad:** Genskaber memory-junction + codex-local AI-context hardlinks fra OneDrive-context hvis de mangler eller peger forkert. Idempotent — første hardlink-tjek afslutter med [skip] når alt er på plads.

**Scope (#327):** Dette script håndterer **kun** memory og AI-context (codex-local). Produktionskritiske secrets (backend/.env, frontend/.env, .mcp.json) administreres via Infisical — se `docs/decisions/secret-management-adr.md`.

**Output-filtrering:** Pipen `| Where-Object { $_ -match 'STOP|err|Exception' }` undertrykker [ok]/[skip]-spam og lader kun konflikter + exceptions slippe igennem til hook-output.

**Edge cases:**
- `env:OneDrive` ikke sat → exit 0 stille (ny PC uden OneDrive blokerer ikke session-start)
- `OneDrive\CyclingZone-context` ikke synket endnu → exit 0 stille
- `memory/` mappe mangler → exit 0 stille
- Lokal fil afviger fra OneDrive (hash mismatch) → throw STOP — Where-Object slipper det igennem som synlig advarsel
- Fil endnu placeholder (cloud-only) → [skip] (ikke fanget af filteret)

**Manuel debug:** `pwsh -File scripts/link-onedrive-context.ps1 -DryRun` rapporterer hvad scriptet ville gøre uden at mutere noget; samler alle konflikter i en samlet rapport ved bunden og exit'er 1 hvis nogen.

### `SessionStart` → `bash scripts/check-stale-branches.sh`

**Hvad:** Skriver én linje med antallet af lokale branches, der har "gone" upstream (origin-branchen er slettet, fx efter PR-merge). Sletter aldrig og foreslår ikke sletning; listen er `git branch -vv`. Før 23/12 var det en linje pr. branch, 22 KB ved hver start (#8331).

**Edge cases:**
- Ikke et git-repo (cwd udenfor worktree) → exit 0 tomt
- Ingen stale branches → exit 0 tomt (ingen output)
- Branch checked out i anden worktree (`+` prefix i `git branch -vv`) → strippes via sed; tælles som almindelig stale branch

### `Stop` → `bash scripts/cross-pc-stop-check.sh`

**Hvad:** Advarer (ikke-blokerende) hvis der er uncommitted/unpushed work, stash-entries eller lokal-only filer i `.codex.local/` ved session-end. Trigger desuden cross-PC transcript-sync i background (#391).

**Betinget siden [#3654](https://github.com/NicolaiDolmer/CyclingZone/issues/3654).** Advarslen er **tavs** medmindre der reelt er en cross-PC-situation: en anden PC end denne skal have synket ind i `~/OneDrive/CyclingZone-context/claude-transcripts-<PC>/` eller `codex-sessions-<PC>/` indenfor de sidste 14 dage. Det er samme sibling-PC-discovery som `scripts/time-tracker/report.mjs` bruger. Gaten spejler `AGENTS.md` §LOKAL: rutinen er ikke længere en per-session-gate, kun ad hoc ved mistanke om drift.

**Én gang pr. session (ejer 5/11).** Claude får samme slags fund kun én gang pr. `session_id`. Stop fyrer efter hver tur, og en gentaget besked vækkede en færdig session og brugte tokens. Kun en ny slags fund vises igen.

**Under forhåndstjekket (#8331):** "ikke pushet" vises ikke, mens `preflight-pr` kører eller venter i kø for samme mappe. Linjen kommer bagefter, hvis grenen stadig ikke er pushet.

Transcript-syncen kører **altid**, uafhængigt af gaten. Den er selve målingen gaten hviler på.

| Env | Default | Effekt |
|---|---|---|
| `CROSS_PC_STOP_CHECK` | `auto` | `auto` = advar kun ved aktiv anden PC · `always` = gammel altid-tændt adfærd · `off` = advar aldrig |
| `CROSS_PC_ACTIVE_DAYS` | `14` | Vindue for "anden PC er aktiv", i dage |

**Edge cases:**
- Ingen `~/OneDrive/CyclingZone-context/` → tavs (ingen delt context betyder ingen anden PC)
- Kun denne PC's egen `claude-transcripts-<COMPUTERNAME>/` → tavs
- Anden PC findes, men er ældre end vinduet → tavs
- Gate åben, men rent arbejdstræ → tavs (ingen issues at rapportere)
- Exit-koden er altid 0, så hooken aldrig blokerer session-end

**Test:** `bash scripts/hooks/__tests__/test-cross-pc-stop-check.sh` (dækker både tændt og slukket sti mod et wegwerf-repo + fake OneDrive-rod).

### `SessionStart` (separat hook) → `bash scripts/hooks/cycling-manager-cleanup.sh`

**Hvad:** Rydder flettede `claude/*`-worktrees, forældreløse mapper i `.claude/worktrees/` og flettede lokale grene. Viser aldrig en besked i samtalen; sporet står i `.claude/run/worktree-cleanup.log`.

**Rører aldrig (#8331):** en mappe, som en levende session arbejder i (`~/.claude/sessions/<pid>.json`), eller som er ændret inden for 30 min. En mappe uden `.git` fjernes kun, hvis intet program bruger den, den er lille, uden links og uden filer, der ikke må arkiveres; indholdet lægges først i arkivet og kontrolleres (regel 38). Resten bliver liggende og vises af `scripts/close-out-cleanup.ps1`. Reglerne bor i `scripts/lib/archive-worktree-unversioned.ps1` og gælder alle scripts, der fjerner worktrees.

**Lås (#8331):** en mappe, som en levende session arbejder i, låses med `git worktree lock` (årsagen starter med `cz-session`), og låsen fjernes, når sessionen er slut. Git nægter at fjerne en låst mappe, så også gamle kopier af scriptet i andre arbejdsmapper lader den stå (de kan dog fjerne dens genvej til `node_modules`). Andres låse røres aldrig. Skal en låst mappe væk: afslut sessionen. Næste sessionsstart, eller `scripts/prune-merged-worktrees.ps1 -Execute`, fjerner så låsen, og mappen ryddes, når grenen er flettet.

### `PreToolUse` (matcher: `Bash`, `PowerShell` — split per #385) → `bash scripts/hooks/protect-claude-process.sh`

**Hvad:** Blokerer kommandoer der ville dræbe Claude's eget process-træ (lært 2026-05-04 efter incident).

---

## Tilføj nyt project-level hook

1. Skriv scriptet i `scripts/`
2. `chmod +x scripts/<navn>.sh`
3. Opdatér `.claude/settings.json` (følg eksisterende mønster)
4. Test ved at køre scriptet manuelt
5. Dokumentér her i `docs/HOOKS.md`
6. Commit + push

**Vigtigt:** Advisory session-hooks kan fejle åbent, med begrundelse i koden. Secret-guards skal fejle højt med exit 2 hvis de ikke kan kontrollere input/output; runtime-fejl er aldrig bevis for sikkert input.

## Fælles Git-lag og Codex (#5065, 2026-09-09)

Bevisstatus og PC-grænser: [GUARD_INVENTORY.md](GUARD_INVENTORY.md).
Git-hooks var tracked, men lå slukket på den målte PC indtil 9/9: hooksPath
pegede på en mappe med samples. Nu er install-git-hooks.ps1 den kanoniske
installer. setup-new-pc.ps1 kalder setup-local.ps1, som installerer alle tre
npm-projekter og automatisk aktiverer/smoke-tester Git-hooks. Den gamle
install-hooks.ps1 er kun en pegepind. Eksisterende PC1: kør setup-local.ps1.

Pre-commit kontrollerer staged arkivstier og NOW-blobs (30 linjer / 1200
approx tokens, CRLF normaliseret), secret-scanner, og kører kun matchende
lint-opgaver. Ingen patchtekst-adapter. Pre-push beholder secret-/lint- og
PatchNotes-versionskontroller; versionskontrol er ikke patch-notes-dækning.

Codex bruger den trackede scripts/hooks/run-codex-hook.ps1: Git Bash findes
via git --exec-path på hver PC, aldrig via WSL eller en maskinhardkodet sti.
Barnets PATH får Gits bin/usr/bin; rå stdin/stdout/stderr og exit videresendes.
Runtime-fejl vises som CODEX HOOK STARTUP FAILED og exit 2. Policy ligger alene
i de delte scripts; deres Python-runtime verificeres før brug, og fejl blokerer. De to edit-hooks er inaktive for Codex-patchens
observerede command-payload uden file_path; deres regler håndhæves i Git-laget.

Færdiggør alle konfigurationsændringer før /hooks review/trust. Åbn derefter
en frisk session og kør T1-T3/K1 samt Git-T4 fra CODEX_PROMPTS.md. Trust-status
er ikke blokeringens bevis. Navigér med én tast ad gangen; paste aldrig ind i
en uaflæst menu. Ejeren kan bevidst bruge git commit/push --no-verify, men det
omgår lokale kontroller. Agenter må aldrig gøre det eller slukke hooks.

Windows-hookkommandoerne bevarer native exit med `; exit $LASTEXITCODE`.
Uden det blev scriptets exit 2 målt som exit 1 i ydre PowerShell -Command,
og Codex lod kaldet fortsætte. Frisk CLI 0.153.4: T1/T2/T3 blokeret, K1 tilladt
9/9; trust 23/23. Begge secret-scripts afviser WindowsApps-aliaser og fejler
med exit 2 ved manglende Python eller scanner-crash. Se inventoryens Python-audit.
