
# Parallel Worktree Orchestration — Playbook

## Godkendte runtime-indgange (#5142, #5467)

Claude Code bruger `.claude/workflows/wave.js`; Codex bruger `scripts/codex-wave.mjs` som beskrevet nedenfor. Ejer-beslutningen 21/9 i #5467 giver begge fulde boelger. Faelles admission i `scripts/wave-policy.mjs` erstatter den gamle Workflow-undtagelse: en boelge kan ikke starte oven i en eksisterende markoer. PR-loftet paa 8 er fjernet 22/9 (variant B, ejer-beslutning, #5510) - lanerne (loft pr. maskine, se [Claude-indgangen](#claude-indgangen)) og verifikations-semaforen (2) er fortsat bremsen. Resten af det historiske playbook laeses med disse aendringer: merge kun efter mandat i AGENTS.md regel 35, ingen global cleanup, og ingen TTL-baseret overtagelse af et levende spor.

## Codex-boelger (#5467)

**Player-report (#5509):** Begge runtimes bruger den fælles evidence-gate i
`wave-policy.mjs` før reservation/spawn samt ved enqueue/intake. GitHub-issue-body
skal følge [evidenskontrakten](GITHUB_WORKFLOW.md#spillerklager-måling-før-build-5509).
Ingen måling eller allerede grøn førstatus betyder stop, ikke build. Investigation
kan fremskaffe manglende evidens, men bygger intet. Briefen kræver målt førstatus
før kode; admission er strukturel validering, ikke selvstændig prod-verifikation.
Mandat, SSOT, design og byggestop gælder uændret.

SSOT for roller og claims: [AGENT_ARCHITECTURE.md](AGENT_ARCHITECTURE.md#runtime-synlighed-og-boelger-4016-5467). Ejerens valg af issues, design-go og filansvar skal vaere afklaret foer en plan koeres.

```powershell
node scripts/codex-wave.mjs plan.json --dry-run
node scripts/codex-wave.mjs plan.json --run
```

Planen indeholder `lanes` (heltal fra 1 til værtens loft i `scripts/wave-capacity.json`, default 4 og NICOLAIPC 6; udeladt bevarer default 2) og `tracks`: `issue`, `branch`, `title`, `scopeText`, `ownership`, `tier`, `verifyCommands`, eventuelt `model`, `effort`, `reviewerModel`, `reviewerEffort`, `ownNodeModules` og `checkedMergedPrs`. Nye planer vaelger `lanes` eksplicit efter uafhaengige spor og faelles kapacitet; vaertens loft er et loft, ikke et maal. Ugyldige lane-tal/model-felttyper afvises foer admission. `checkedMergedPrs` er de merged soegeresultater arkitekten har laest og afgraenset fra scopet. Uafklarede hits stopper sporet. Dry-run skriver intet og starter ingen agent; den er ikke et live kapacitetsbevis.

**Rollespecifikke modeller (#605):** `model`/`effort` gaelder worker, fixer og permission-probe. Reviewer arver dem medmindre `reviewerModel`/`reviewerEffort` er angivet. Et eksplicit `reviewerModel` uden `reviewerEffort` sender ingen effort-override til CLI; byggerens effort overfoeres ikke til den valgte reviewer-model. Eksempel paa nye spor: `"model":"gpt-6.1-sol", "effort":"medium", "reviewerModel":"gpt-6-astra", "reviewerEffort":"high"`. Ingen global model aendres, og tilgaengelighed kontrolleres inden en rigtig boelge.

Dry-run og `report.json` indeholder `execution`: `requestedLanes`, faktisk planlagt `lanes` (hoejst antal spor), `laneSource` (`explicit`/`default`), `verifyMax` og model/effort-anmodninger pr. rolle. `null` betyder ingen CLI-override, ikke en paastand om den faktisk anvendte model. Feltet maaler hverken realiseret samtidighed eller produktivitetsgevinst. Rapporten er lokal runtime-evidens; publicer den ufølsomme opsummering paa issuet efter [pilotkontrakten](CODEX_WORKFLOWS.md#pilot-næste-fem-egnede-godkendte-opgaver).

Paa Windows finder runneren alle `codex`-kommandoer paa PATH og foretraekker desktop-appens `codex.exe` under `%LOCALAPPDATA%/OpenAI/Codex/bin/`, selv hvis en npm-shim kommer foerst. Uden den app-binary bevares PATH-fallback; PowerShell-shims startes via `pwsh -File`. Version/hash og modelindstillinger pins eller aendres ikke. Afproev valg og `--version` foer en rigtig boelge ved CLI-problemer.

Runneren optager planen under den faelles boelgelaas, klargoer worktrees sekventielt, genererer briefs via `make-wave-brief.mjs` og starter en CLI-proces pr. worker med eget cwd. Reviewer er en ny proces i read-only sandbox. Et blokerende fund giver en afgraenset rettelsesrunde i samme worktree og endnu et friskt review. Uafklarede fund efter den runde afleveres som `changes_requested`.

**Fortsæt en åben PR (#9627).** Flere spor må dele issue med hver sin branch, unikke worktree-slugs og adskilt `ownership`. Et byggespor kan fortsætte med normal `--run`, når følgende er opfyldt:

- Sporets `codex/`-branch har præcis én PR i alt. Den er åben mod `main` i samme repo, har `Refs #<issue>` til det åbne issue og en ikke-tom diff inden for `ownership` og `touches`.
- Worktreet på den forventede slug er rent, uden sessionsclaim og på rette branch i samme repo ved PR'ens HEAD. `ownNodeModules` kræver private moduler. Mangler worktreet, oprettes det fra PR'ens HEAD. En eksisterende lokal branch kan da kun bruges, hvis den er ledig, matcher HEAD og sporet ikke kræver `ownNodeModules`.

Worker pusher en ny commit til samme PR og bevarer kladdestatus. Runneren kontrollerer igen branch, ren status, hele PR-diffen og at PR'ens HEAD matcher det lokale.

**Git-metadata (#6214):** Worker/fixer bruger CLI'ens `--approve-for-me`, som
bevarer workspace-write og giver automatisk review af specifikke nødvendige
kommandoer ved en sandbox-grænse. Det erstatter `--sandbox workspace-write`;
CLI'en afviser begge flag sammen. Reviewer/undersøgelse forbliver read-only.
Der gives ingen blanketadgang til hovedcheckoutets `.git`. Efter hvert setup
skal en fast permission-probe skabe/slette egne markører i privat Git-dir,
object-store og eget branch-ref-navn og aflevere et matchende lokalt bevis,
før nogen implementerings-worker startes. Afvist/manglende bevis stopper batchen.
Proben gentages også ved genbrug af et worktree.

Tunge tests skal stadig wrappes i `verify-lock.ps1 -Max 2`; wrapperen finder hovedrepoet via git-common-dir. Frys beregnes med `wave-freeze.mjs` ud fra observeret branch-aktivitet. Afbrudte eller fejlede spor bliver aldrig meldt klar. Dirty worktrees, upushet arbejde og private proceslogs bevares til recovery; runneren resetter, stasher eller sletter dem ikke.

**Let plads (ejer 22/12):** preflight og lint før push har deres egen ene plads
(`-Light` / `CZ_VERIFY_LANE=light`, mappen `verify-slots-light`), så de ikke venter bag
hele suiter. Den bruges kun med mindst 6 GB ledig hukommelse; ellers går kørslen i den
almindelige kø. De to tunge pladser er uændrede. `-Status -Light` viser den lette plads.
Et bølgespor i kø (`pendingTracks`) holder ingen filer mod et merge, før en lane har taget det.

**Runtime-fordeling (#6226):** `verify-lock.ps1 -Runtime codex|claude|manual` registrerer
runtime/worktree i plads- og ventefiler; `-Status` viser ogsaa pladsens alder.
Codex-runneren sætter altid `CZ_VERIFY_RUNTIME=codex` på child-processer, også
hvis forælderens runtime er Claude. Manuelle Codex-kald bruger `-Runtime codex`;
ejerens terminal kan bruge `-Runtime manual`. Ingen ukendt proces gættes at være ejeren.
Runtime kan ellers arves via `CZ_VERIFY_RUNTIME` eller det kendte agentmiljø.
Hver kendt runtime kan bruge to alene, men nye optag er maks
een pr. runtime naar en anden runtime koerer eller venter. Bølgens deklarerede
runtime har køprioritet blandt berettigede ventere; kørende arbejde afbrydes ikke.
Atomisk admission bruger en vedvarende file-lock. Ukendt/legacy runtime behandles
konservativt; blandede gamle wrappers giver ingen ny runtime-garanti før de er
afsluttet/opgraderet. Nested verifikation i samme pladsmappe fejler straks med 75.
Metadata er koordinationskontrol under samme OS-bruger, ikke en sikkerheds-ACL.

| Egenskab | Haandhaevelse og graense |
|---|---|
| Gensidig boelgelaas | Atomisk filoprettelse i faelles run-mappe; eksisterende/malformed markoer blokerer |
| Samtidighed | PR-loftet er fjernet (#5510); maks laner pr. maskine (`scripts/wave-capacity.json`: default 4, NICOLAIPC 6, #6615) og 2 tunge verifikationer |
| Filansvar | Plan-overlap afvises; Codex kontrollerer committed diff foer review. Ikke en fil-ACL |
| Worker-isolation | Eget worktree + CLI cwd/sandbox. Rettigheder skal probes i den konkrete installation |
| Reviewer | Frisk read-only CLI-proces; workerens egen godkendelse accepteres ikke |
| Semafor | Maks 2 for kommandoer gennem wrapperen. Wrapping er fortsat brief-/reviewdisciplin |
| Oprydning | Optaget ejerproces, dens levende procestrae og registreret watch-identitet; ingen global proces- eller worktree-pruning |
| Claudes setup/cleanup | Hookens admission er kode; setup-agentens rapport og terminal-observation er stadig agentdisciplin |
| Merge | Hovedsessionen anvender AGENTS.md regel 35 (staaende mandat eller konkret ejer-go), separat via `scripts/merge-queue.ps1 -Pr "N"`; runneren merger aldrig. Under en koerende boelge kun PR'er uden ownership-overlap med boelgens aktive spor, laast til det tjekkede head (`--match-head-commit`), fail-closed (#5562). Boelgens groenne PR'er gives til koeen i EET kald (`-Pr "A,B,C"`): merge-tog er standard (op til 5 pr. tog, eet deploy, een verify); koeen venter kun paa jobbet `Deploy live + smoke`, og et roedt tog stopper med den skyldige PR udpeget. `-NoBatch` kun efter et roedt tog (#6859, [GITHUB_WORKFLOW.md](GITHUB_WORKFLOW.md#merge-køen-merge-tog-og-deploy-verify-6859)) |

`ready` er overdragelse til hovedsessionen, ikke leveret status. Hovedsessionen ejer CI, godkendelsespakke, tilladt merge, deploy/main-kontrol og varigt close-out, jf. [CODEX_WORKFLOWS.md](CODEX_WORKFLOWS.md). Pilotmaaling ligger paa #605.

Rapporten ligger lokalt under `.claude/run/waves/<waveId>/report.json`; hver lane har privat scratch med brief, processtatus og output. Publicer en anonymiseret status og testbevis paa issue/PR inden close-out. Lokale logs er ikke varigt handoff. Maaling: tid til merget PR, ejerens aktive minutter (ejer-oplyst) og reviewrettelser. Ingen hastighedsgevinst paastaas ud fra fixture-tests.

**Manuel recovery.** Et bevaret worktree uden en egnet PR, en branch optaget andetsteds, lokale afvigelser eller et sessionsclaim kræver afklaring. Kontrollér markør, processtatus, WIP, pushes og PR. Bekræft at den gamle writer er stoppet før nyt skrivearbejde. Ukendt terminaltilstand bevarer markøren.

**Frigivelse pr. branch (#9627).** Codex kalder selv `finish` efter observeret stop af sporets processer. For registrerede processer kræves også en afsluttet række i bølgens `report.json` med `ready` eller `blocked` med en bekræftet åben PR (`openPr: true`). Kun bølgens ejer kan føje optagne branches til `finishedBranches`. Det frigiver deres filansvar, mens resten af bølgen kører. `enqueue` og `intake` er fortsat kun for Claude.

### Ejerskab ved release og resume (22/9, #5468)

Normal `release --wave-id ... --children-stopped` kraever det procesbevis der blev optaget ved admission: samme boot, ejer-PID og startidentitet, og kalderen skal vaere ejeren eller dens levende efterkommer. Et kendt waveId eller en paastand om stoppede boern giver ikke adgang. Manglende bevis, PID-genbrug og et fremmed procestrae bevarer markoeren med `Another session owns this wave`. Identiteten kan ikke omskrives, og startet dispatch kan ikke nulstilles.

Claude-admission kraever en entydig ejerproces i harness-registret. `Workflow({resumeFromRunId})` er ikke ny admission: den kraever en eksisterende Claude-markoer, samme session, samme procestrae og netop det run-ID der er bundet til admission. PostToolUse binder kun `tool_response.runId` fra det oprindelige `tool_use_id`; manglende eller ukendt harness-metadata holder resume lukket. Uden aktiv admission afvises resume; start i stedet en ny normal boelge efter lovlig recovery. Recovery efter genstart og ejerens interaktive genvej har deres egne beviskrav nedenfor. Dette er koordinationskontrol, ikke en fil-ACL mod vilkaarlig kode under samme OS-bruger.

Merge-koeen kalder `assert-merge-allowed` foer planen og `assert-merge-allowed --pr N` efter ventepunktet og igen umiddelbart foer merge (#5562). Uden markoer er alt som foer. En legacy- eller ulaeselig markoer, eller en markoer uden ownership, blokerer stadig alt, ogsaa dry-run. Med en moderne markoer maa en PR kun merges, hvis INGEN af dens filer (ved rename ogsaa den gamle sti) overlapper boelgens aktive ownership: markoerens spor minus `finishedBranches`, plus ventende spor. Fejlbeskeden naevner filen og sporets issue. Fil-listen hentes med `gh api repos/<repo>/pulls/<N>/files --paginate` og skal have praecis PR'ens `changed_files`; enhver fejl, et svar der ikke er et array eller en kort liste blokerer (fail-closed). `guarded-merge` laeser head, filer og head igen (uaendret) FOER state-laasen; under samme state-laas som admission og intake genlaeses markoeren, overlap tjekkes, og der merges med `--match-head-commit <sha>`, saa et push efter tjekket ikke kan smugle nye filer ind. Selve merge-kaldet og alle gh-retries koeres under laasen; en boelge kan derfor ikke starte mellem sidste tjek og merge, og en boelge der startede mens merget blev forberedt, blokerer det. Fordi en merge nu kan holde laasen midt i en boelge, venter `enqueue`, `intake`, `release` og `watch` op til ca. 2 min paa laasen, og hookens foerste dispatch-skrivning og dens binding af `workflowRunId` (PostToolUse) ca. 1 min, inden for hookens 90 sek (#5602; andre kaldere som foer ca. 5 sek). Fejlbeskeden ved optaget laas siger nu foerst "proev igen"; genstart af Windows er kun for en ejer der er gaaet ned. `assert-idle` findes stadig uaendret. Et hard-crash mens state-laasen holdes kraever samme genstartsvej som anden state-lock-recovery.

### Recovery-kommando (Windows, #5468)

Laes foerst `node scripts/wave-policy.mjs inspect` og brug markoerens PRAECISE `waveId` og `owner`. Frigiv en doed boelge med een kommando:

```powershell
node scripts/wave-policy.mjs recover --wave-id "<waveId>" --owner "<owner>"
```

Kommandoen kontrollerer ejerskab og Windows-boot-identitet. Naar arbejde har vaeret startet, kraever automatisk recovery en KONSTATERET GENSTART AF WINDOWS: et aktuelt procestrae kan ikke bevise, at gamle efterkommere er vaek, naar mellemprocesserne er afsluttet. Genstart Windows og koer samme kommando igen. Ingen filer skal slettes i haanden.

Foer nogen dispatch kan samme-boot recovery frigive efter et frisk procesoverblik, hvis ejeren og kendte efterkommere er doede. Ukendt boot/PID, ufuldstaendig spawn, fejlet maaling eller aendret markoer bevarer laasen. Efter genstart roeres ingen gammel watch-PID, som kan vaere genbrugt af en anden proces. Recovery-laasen er boot-kvalificeret, saa et crash under recovery ikke blokerer naeste boot. Bevis gemmes under `waves/<waveId>/recovery.json`. Worktrees og dirty/ikke-pushet arbejde roeres ikke.

Windows CIM-proben bruger op til tre forsoeg ved en midlertidig CIM-undtagelse eller et PowerShell-timeout (#8986). Hvert forsoeg skal levere frisk, komplet dokumentation. Hvis alle forsoeg fejler, bevares markoeren.

Alle markoer-skrivere serialiserer read/modify/replace med samme boot-kvalificerede state-laas; temp + rename beskytter laesere mod halve JSON-filer. En state-laas efter et hard-crash overtages ikke paa tid eller PID-gaet. Naeste boot bruger en ny laas, og recovery kan frigive den gamle boelge med ovenstaaende kommando.

Claude-ejerens PID hentes fra harness-registret ved admission. Begge indgange registrerer boot-identitet og om dispatch er begyndt. Codex registrerer child-spawn foer start og PID/terminaltilstand bagefter. Manglende procesidentitet kan ikke bruges som bevis paa ophoer; en ny boot er det konservative bevis ved et hard-crash. Processer startet uden om indgangen er ikke registreret her.

Legacy-markoerer uden `waveId`, `runtime` eller `owner` afvises tydeligt af inspect/release/recover. Der findes ingen automatisk force- eller TTL-genvej. Lad den oprindelige Claude-boelge afslutte dem; skriv aldrig det nye format oven paa en koerende gammel boelge.

### Ejerens interaktive genvej (21/9, #5468)

Ejeren kan i sin egen interaktive terminal koere:

```powershell
node scripts/wave-policy.mjs recover --owner-override
```

Kommandoen afviser redirected/non-TTY stdin eller stdout. Den viser waveId/owner og et frisk procesoverblik med registrerede PID'er, worktree-match, lane-watch og kendte efterkommere. Fuld command line udskrives eller logges ikke, da den kan indeholde credentials. Ejeren kontrollerer selv, at skrivende arbejde er stoppet, og indtaster praecis `FRIGIV BOELGE <waveId>`. Forkert svar, nye matchende processer eller en aendret markoer afbryder. Der findes ingen `--yes`, bekraeftelse via miljovariabel eller pipet genvej.

Kun markoeren frigives; genvejen draeber ingen processer og sletter ingen worktrees. OS-brugernavn, vaertsnavn, tidspunkt og procesoverblik gemmes foer frigivelsen i `waves/<waveId>/owner-override-<id>.json`. En optaget state-laas overtages ikke; automatisk recovery efter genstart bevares.

Agenter maa ALDRIG allokere en PTY eller indtaste saetningen for ejeren. TTY-kontrollen blokerer ikke-interaktive kald, men er ikke et identitetsbevis: et program med PTY-adgang kan teknisk emulere en terminal. Den eksplicitte ejerbetjening er derfor fortsat en del af kontrakten.

### Foerste Claude-proeve efter merge (#5468)

Merge kraever ejerens ordrette `merge`. Under en koerende boelge kraever det desuden, at PR'en ikke overlapper boelgens aktive ownership (#5562): koer `node scripts/wave-policy.mjs assert-merge-allowed --pr <N>` fra det bekraeftede repo/worktree umiddelbart foer merge, og merge kun via `scripts/merge-queue.ps1`, der gentager tjekket under state-laasen og merger med `--match-head-commit`. Kommandoen udleder faelles run-mappe fra Git's common directory. En legacy- eller ulaeselig markoer stopper handlingen uanset alder, og enhver tvivl om fil-listen blokerer (fail-closed).

Hook-timeout er 90 sekunder, med plads til GitHub-, boot- og procesidentitetsmaalingerne. Foerste rigtige Claude-boelge efter merge er praecis eet ejer-valgt, ufarligt docs-spor i eget worktree, ingen produktkode/prod. Sporet SKAL have en konkret, ejer-valgt fil i ownership, `ownership: ["docs/audits/5468-first-wave-smoke.md"]`; ingen tom ownership-liste eller generel docs-glob. Kontroller i den rigtige session: Workflow med `scriptPath` leverer `session_id`, markoeren har korrekt runtime/owner/PID/bootId, egne `WAVE-LANE:` og `WAVE-REVIEW:` passerer, og markerfrigivelse sker efter observeret stop. Fixture-tests erstatter ikke denne klientproeve.

Fejler proeven: stop og observer alle egne agenter, behold ukendte claims, og brug ovenstaaende recovery naar kriterierne er opfyldt. Rollback sker i en ny isoleret branch med `git revert --no-commit <merge-SHA-for-5468>`, guard-commit, push og en ejer-godkendt revert-PR. Det konkrete merge-SHA og hele rollback-kommandoen skal staa i PR-body ved merge. Main eller hoved-checkoutet resettes aldrig.

### Claude-indgangen

Parallelt byggearbejde startes med `Workflow({ scriptPath: "C:\Dev\CyclingZone\.claude\workflows\wave.js", args: { tracks: [...] } })`, aldrig med håndskrevne Agent-spawns. Resten af dette dokument beskriver **hvorfor** protokollen ser ud som den gør; workflowet er **hvordan** den udføres, og det håndhæver den selv.

- **Lane-loftet er pr. maskine** og ens hele døgnet: `scripts/wave-capacity.json` (`{ "NICOLAIPC": 6, "default": 4 }`, nøgle = værtsnavn i versaler; ukendt vært får `default`). DOLMERPC (8 kerner, 32 GB) bruger default 4, indtil den er målt. NICOLAIPC fik 6 efter måling 14/10 ([#6615](https://github.com/NicolaiDolmer/CyclingZone/issues/6615)): med 4 spor var flaskehalsen verifikation, ikke antal spor, og den bremser semaforen. Begge admissions (`scripts/wave-policy.mjs` for `wave.js`, `scripts/codex-wave.mjs`) læser samme fil via `scripts/wave-capacity.mjs` og afviser lanes over værtens loft; fejlteksten nævner værten. `wave.js` kan ikke læse disk, så orkestratoren sender `args.lanes: 6` på NICOLAIPC (udeladt = 4). Ny maskine eller nyt loft: ret JSON-filen efter en måling. Det oprindelige loft på 4 erstattede det tidligere "3 parallelle subagents" i TL;DR nedenfor — tallet var dimensioneret efter en ældre maskine og en ældre arbejdsform.
- **Verifikations-semafor: maks 2 tunge kørsler ad gangen** på tværs af alle worktrees (`scripts/verify-lock.ps1`). Erstatter "maks 3 tunge verifikationer samtidig" i AGENTS.md hard rule 24. Målt 11/9 på DOLMERPC: 9 workers uden semafor = 100 % CPU i timevis, 6 = 83 %. Semaforen tæller kun kommandoer der faktisk wrappes i `verify-lock.ps1`; brief-generatoren er det eneste sted der håndhæver wrappingen, så en kørsel der starter udenom er usynlig for loftet.
- **Håndhævelse:** `scripts/hooks/guard-agent-spawn.sh` (PreToolUse på `Agent`/`Workflow`) afviser spawns mens `.claude/run/wave-active.json` findes, og mere end 4 spawns pr. 45 min uden for bølger. Igennem slipper bølgens egne præfikser (`WAVE-LANE:`, `WAVE-REVIEW:`, `WAVE-FOLLOWUP:`, `WAVE-SETUP:` - også den delte intake-agent `WAVE-SETUP: intake` ved rullende optag, #5562 - og `WAVE-CLEANUP:`), read-only-agenter (`READ-ONLY:` eller subagent_type `Explore`/`Plan`) og `Workflow({ scriptPath: ".claude/workflows/wave.js" })` selv. Håndskrevet byggearbejde: kun én opfølgning ad gangen med præfikset `WAVE-FOLLOWUP:`.
- **Livstegn måles på branchen, ikke på tavshed** (#5178, se [Livstegn og frys](#livstegn-og-frys) nedenfor): spor-vindue 120 min, hårdt loft 180, frys først når branchen har stået stille i 45 min.
- **Dry-run før en rigtig bølge:** `Workflow({ scriptPath: "C:\Dev\CyclingZone\.claude\workflows\wave.js", args: { dryRun: true, tracks: [...] } })` printer planen uden at starte noget (i **tungeste foerst**-raekkefoelge med hvert spors vaegt, se [Fem regler tilfoejet 23-24/9](#fem-regler-tilfoejet-23-249-5562-5567)).
- **Fire regler tilføjet 14/9** (#5220): investigate-spor (fast 60-min-vindue), maks 1 CodeRabbit CLI-runde/spor, livstegn-prik ved 15 min. Den blandede koe (lette spor forrest) er erstattet af tungeste foerst 23/9. Se [Fire regler tilfoejet 14/9](#fire-regler-tilfoejet-149-5220) nedenfor.
- **Fem regler tilføjet 23-24/9** (#5562, #5567): tungeste spor foerst, rullende optag, merge uden ownership-overlap under en boelge, reviewer paa opus med skema-bevisregel, hale-tomgang i rapporten. Se [Fem regler tilfoejet 23-24/9](#fem-regler-tilfoejet-23-249-5562-5567) nedenfor.
- **Model, effort og design-gate** (#6344, ejer 8/10; [AI_CHANNEL_ROUTING.md](AI_CHANNEL_ROUTING.md) §Model og effort + AGENTS.md hard rule 25): hvert spor kan have `effort` (`low`/`medium`/`high`, default `medium`; en ukendt vaerdi afvises af `normalizeTrack` og `enqueue`), som sendes med til lane-, recovery- og ret-agenten. Rammer `ownership`/`touches` motor (`backend/lib/engine/`), migrationer/RLS (`database/`, `supabase/migrations/`), penge (`backend/lib/billing*`, `backend/lib/economy*`) eller sikkerhed (auth/RLS/grants/security i stien, ikke docs), koerer sporet som opus/high uanset args, og planen logger aarsagen. Et spor med `ownership` i `frontend/src/`, `frontend/public/locales/` eller `help.json` afvises i admission og `enqueue` (`wave-policy.mjs`, begge runtimes) uden `designGo: "<dato/link>"`, medmindre det er `kind: 'investigate'` eller `noVisibleChange: true` med `noVisibleReason`. `touches` udloeser ikke design-gaten. `wave.js` spejler reglerne; en drift-vagt i `wave-policy.test.mjs` holder dem ens.

> Etableret 2026-05-23 efter Session K (3 PRs merged i én parallel run, ~30 min wall-clock vs. 2-3h sekventielt).
> Postmortem: [`.claude/learnings/2026-05-23-parallel-orchestration.md`](../.claude/learnings/2026-05-23-parallel-orchestration.md)
> Setup: [`docs/WORKTREE_WORKFLOW.md`](WORKTREE_WORKFLOW.md)

## TL;DR

Master-session kører `wave.js` med op til værtens lane-loft (default 4, NICOLAIPC 6 siden 14/10, #6615; 1 worktree pr. lane, semafor 2 på tunge kørsler, opdateret 11/9 pr. #5142 — tallet var 3 indtil da) → PRs merges sekventielt med rebase → én samlet close-out. Effektivitet maales paa de reelle pilotopgaver i [CODEX_WORKFLOWS.md](CODEX_WORKFLOWS.md); ingen aktuel hastigheds- eller tokengevinst er dokumenteret.

## ⚠️ KRITISK forudsætning (2026-05-29, #684): brug `permissions.deny` til hard-blocks — ikke hooks alene

PreToolUse hard-block-hooks (`block-archived-edit`, `check-now-md-edit`, `block-dangerous-secret`) håndhæves **ikke** for tools der står i `permissions.allow`. På Claude Code ≥2.1.154 bypasser en allow-entry hookens `exit 2` ([anthropics/claude-code#18312](https://github.com/anthropics/claude-code/issues/18312)) — hooken fyrer, men blokeringen ignoreres. Verificeret på DolmerPC: både hook-`exit 2` (fix A) og JSON-`permissionDecision: deny` (fix B) bypasses i `acceptEdits`-mode når tool'et er allow-listet.

**LØSNING (fix D, verificeret 2026-05-29):** statiske `permissions.deny`-regler **overlever** allow-listen og `acceptEdits` — `deny > allow` i precedence håndhæves af permission-laget (ikke hooks). Modtest i frisk acceptEdits-session: `Write → docs/archive/_probe-deny.md` blev blokeret med *"File is in a directory that is denied by your permission settings"*, filen nåede aldrig disken. `.claude/settings.json` har nu `Write`/`Edit`/`NotebookEdit(docs/archive/**)` i `permissions.deny` (begge sti-former, med og uden `./`-præfiks). Derfor er `Write`/`Edit`/`NotebookEdit` igen i `permissions.allow` (autonomi for subagents) **samtidig med** at arkiverede docs er hard-beskyttede.

**Tilbageværende gap (upstream-blokeret, #18312):** guardrails der afhænger af *indhold* frem for *sti* kan ikke udtrykkes som statiske deny-globs — konkret NOW.md's 30-linjers-grænse (`check-now-md-edit`) og dynamisk secret-pattern-detektion (`block-dangerous-secret`). De forbliver hook-only og dermed afvæbnede for allow-listede tools indtil #18312 er fixet upstream. **Konsekvens for parallel-orchestration:** arkiv-skrivning er nu sikker, men en autonom subagent kan stadig sprænge NOW.md-grænsen eller dumpe secrets uden at hard-blocken griber. Hold disse to i menneske-review ved autonome runs.

## Hvornår bruge denne workflow

✅ **JA** når der ligger 3+ åbne `claude:todo` issues der opfylder:
- NUL filoverlap mellem touch-areas (vis tabel før spawn)
- Ingen `cat:user-feature` (kræver Chrome MCP UI-verify — ikke parallel-friendly)
- Ingen `shared-refactor` / `needs-contract` labels (kræver GUARDRAILS_CORE)
- Klart scoped (acceptance criteria + ~1-2h estimat pr. issue)
- Backend-only / docs-only / cleanup foretrækkes
- Lav-risk: `risk:low` eller `risk:med`

❌ **NEJ** når:
- Issues rører samme filer (NOW.md, frontend/src/data/patchNotes.js, MEMORY.md er typisk fælles)
- Issues kræver `npm install` med forskellige deps (delte node_modules)
- Issues har høj risiko / `risk:high`
- Du har <3 candidates der opfylder constraints (brug normal sekventiel)
- Subagent permission-status er ukendt (test først med dry-run hvis usikker)

## 7-step protokol



### 1. Candidate-selection

Brug `scripts/find-parallel-candidates.ps1` (auto-rank + greedy bundle-selection, ~5-10 min sparet vs. manuel gennemgang):

```powershell
pwsh -File scripts/find-parallel-candidates.ps1
# Optional: tune
pwsh -File scripts/find-parallel-candidates.ps1 -Limit 30 -BundleSize 3 -NumBundles 5
# Vis ogsaa hard-blocked issues (cat:user-feature etc.)
pwsh -File scripts/find-parallel-candidates.ps1 -IncludeFiltered
```

Scriptet henter aabne `claude:todo` issues via `gh`, scorer hver paa parallel-safety (penalty for `cat:user-feature` / `shared-refactor` / `needs-contract` / `risk:high`; bonus for `docs-only` / `backend-only` / `cleanup` / `risk:low`), foreslaar touch-area pr. issue og genererer top-3 bundles med NUL overlap. Output er markdown - pipe til fil eller laes direkte.

Eller manuelt (fallback hvis scriptet fejler):

```powershell
gh issue list --label "claude:todo" --state open --limit 20 --json number,title,labels,updatedAt
```

Filter paa constraints ovenfor. Vis touch-area-tabel:




| # | Issue | Touch-area | Konflikt-risiko |
|---|---|---|---|
| 1 | #N | `<paths>` | LOW/MED/HIGH |

Få brugeren til at godkende inden spawn.

### 2. Master claim NOW.md

```markdown
> **🤖 Working agent:** Claude · Code (Opus 4.7) · PC1 · YYYY-MM-DD — orchestrating 3 parallelle worktree-sessions: #N1 + #N2 + #N3.
```

Commit + push til main. Multi-AI safety per [#559](https://github.com/NicolaiDolmer/CyclingZone/issues/559).

### 3. Worktree-setup (SEKVENTIELT — git race condition)

```powershell
pwsh -File scripts/new-worktree.ps1 -Branch <type>/<N>-<slug>
# Gentag 3x — sekventielt, IKKE parallelt
```

Branch-navne følger projektets convention: `chore/`, `docs/`, `fix/`, `feat/` prefix.

**Pre-condition:** `.claude/settings.json` SKAL have `permissions.additionalDirectories` der whitelist'er `../CyclingZone-worktrees/`. Uden den får subagents silent-deny på enhver Read/Glob/Grep/Write/Edit/Bash-cd mod worktree-path (sibling-path udenfor project root). Verificér med `grep additionalDirectories .claude/settings.json` før parallel-spawn. Fix postmortem: [`.claude/learnings/2026-05-24-subagent-worktree-sandbox-boundary.md`](../.claude/learnings/2026-05-24-subagent-worktree-sandbox-boundary.md) ([#617](https://github.com/NicolaiDolmer/CyclingZone/issues/617)).

### 4. Spawn subagents (PARALLELT — single message)

Send 3 `Agent`-kald i samme message for ægte parallel-execution.

Brug `run_in_background: true` så master får completion-notifikation.

**✅ Write-restriktion LØST (2026-05-23, Session N, [#591](https://github.com/NicolaiDolmer/CyclingZone/issues/591)):** `Write` / `Edit` / `NotebookEdit` er nu i `.claude/settings.json` `permissions.allow`. Subagents kan skrive filer normalt — ingen fallback-instruktion nødvendig. Hvis du ser denial efter en Claude Code update: tjek at allow-entries stadig findes. Postmortem: [`.claude/learnings/2026-05-23-subagent-write-restriction.md`](../.claude/learnings/2026-05-23-subagent-write-restriction.md).

### 5. Vent på notifikationer

Master må IKKE poll subagent-output. Notifikation kommer automatisk når hver er færdig.

Mens du venter: kan du arbejde på andet, eller bare give brugeren status og slut turn.

### 6. Sekventiel merge (lavest risk først)

Rækkefølge-heuristik:
- Docs-only / metadata først (ingen kode-konflikt potentiale)
- Cleanup / backend-only næst
- Kompleks docs eller mixed sidst

```bash
gh pr merge <N> --squash
# Vent på success, fetch main
# Gentag for næste
```

Squash holder main-historik flad. Hver merge auto-skubber main → næste PR rebases automatisk på GitHub.

### 7. Close-out (én commit)

Kombinér i én commit:
- NOW.md Session-X bullet (kort: hvilke 3 PRs + hovedfund)
- NOW.md trimmes **direkte** når den overstiger token-budget (historik bevares i git-log + issue-tråde); opret IKKE separate `docs/archive/NOW-*.md` — `docs/archive/**` er hard-beskyttet af #684-deny ([#750](https://github.com/NicolaiDolmer/CyclingZone/issues/750))
- Reset `🤖 Working agent` til `_Ingen aktiv session._`

Derefter:
- `gh issue edit <N> --add-label claude:done --remove-label claude:todo` for hver
- Optional: `gh issue comment <N> --body-file ...` hvis scope-korrektion eller out-of-scope-fund
- Efterladte processer: `pwsh -File scripts/close-out-cleanup.ps1` (dry-run) og `-Execute` hvis der er fund - draeber efterladte `gh --watch`/vite-preview/playwright-processer (#4920)
- Worktree cleanup: `pwsh -File scripts/remove-worktree.ps1 -Branch <branch>` x3
- Force-delete local branches (squash-merge artifact): `git branch -D <branch> <branch> <branch>`
- Remote branches auto-slettes typisk af GitHub merge-settings

## Fire spoergsmaal FOER spawn (#4250, 25/8)

Besvar alle fire, foer prompten skrives. Kan et af dem ikke besvares, er opgaven ikke klar til en worker. Reglerne fandtes som erfaring i forvejen den 25/8 og blev brudt alligevel, fordi de kun laa i orkestratorens hukommelse mens prompten blev skrevet fra bunden.

### 1. Verifikationsniveau - hvem ejer e2e-slottet?

Kun **een** worker ad gangen maa koere fuld `npm run test:e2e`. Den tager ~23 min, og to samtidige suiter paa samme maskine sulter hinanden.

| Niveau | Hvornaar | Worker koerer |
|---|---|---|
| `TARGETED` (default) | smaa UI-diffs, isolerede frontend-aendringer | `node scripts/verify-affected.mjs` + `npm run lint` + frontend `node --test` |
| `FULL` | backend, delte lib-hooks, i18n, config, >6 filer | alt ovenstaaende + hele e2e-suiten |

Vaelger du `FULL` til mere end een samtidig worker, har du lavet fejlen fra 25/8. CI baerer altid fuld suite; orkestratoren koerer den een gang foer merge.

### 2. Filkonflikt-kort - hvem roerer hvad?

List de filer hver aktiv branch roerer. Ved overlap: enten **sekventielt** (den ene venter), eller **eksplicit ejerskab** (prompten navngiver hvem der ejer filen, og hvad den anden ikke maa roere). Naevn altid hvilke PR'er der er undervejs i samme filer.

Filer der naesten altid konflikter: i18n-namespaces, `Layout.jsx`, `docs/NOW.md`.

### 3. Kadence - og retten til at committe rod

Prompten SKAL sige: commit efter hvert delfix, push mindst hvert 30. minut, **ogsaa ufaerdigt arbejde**. En `wip(...)`-commit er uendeligt meget bedre end ucommitted arbejde; commit gerne foer testene er koert.

Den sidste saetning er ikke pynt. Den 25/8 stod en worker med 190 linjers faerdigt arbejde ucommitted, fordi den ventede paa at vaere "faerdig nok" til en paen commit.

### 4. Hvad maa worker IKKE roere?

Se "DU MAA IKKE"-listen i template'en nedenfor, og udvid den pr. opgave med filer ejet af en parallel PR.

## Under koersel

```
pwsh -File scripts/worker-status.ps1
```

Eet kald viser alle worktrees: minutter siden sidste commit, **antal ucommitted filer**, upushede commits, aaben PR. Koer den hver gang du alligevel tjekker ind - den fanger den farlige tilstand (ucommitted arbejde), som en tavs worker ikke selv rapporterer.

Eskalering ved haandholdt opfoelgning: 30 min uden push -> krav om status og oejeblikkeligt push. Yderligere 15 min -> `TaskStop`, red arbejdet med en `wip`-commit, overtag selv.

### Livstegn og frys

`wave.js` haandhaever dette selv siden 13/9 ([#5178](https://github.com/NicolaiDolmer/CyclingZone/issues/5178)). **En timeout er ikke et frys.** Indtil da var frys-signalet alene "ingen agent-svar inden for 60 min", og begge boelger 11/9 stoppede paa levende spor: #4845 havde committet 12 min foer stoppet, #5159 seks minutter foer. Fordi et bekraeftet frys pr. design stopper HELE boelgen, naaede fire spor i boelge 1 aldrig at starte, og boelge 2 efterlod ucommittet arbejde i to worktrees. Postmortem: [`.claude/learnings/2026-09-11-wave-timeout-er-ikke-frys.md`](../.claude/learnings/2026-09-11-wave-timeout-er-ikke-frys.md).

| Maaling | Vaerdi | Hvad der sker |
|---|---|---|
| Foerste spor-vindue | 120 min (`args.trackTimeoutMinutes`, klemmes til 10-180) | Naar det loeber ud, **maales branchen** - der doemmes ikke paa tavshed |
| Branch-stall | 45 min uden commit | Commit yngre end det = sporet lever, vinduet forlaenges paa SAMME agent |
| Haardt loft | 180 min | Naaet med en levende branch: sporet stoppes, men **boelgen koerer videre** (stort spor, ikke frossent) |
| Reviewer | 30 min, **opus** | Praecis **eet** automatisk gen-spawn foer sporet meldes uden review. Et blokerende data-/skema-fund uden opslag i `database/schema-snapshot.json`, en read-only `SELECT ... FROM` eller fil:linje fra diffen nedgraderes til bemaerkning (#5567, #5602) |
| Draft-PR / push | 30 min / 15 min | Uaendret - brief-generatoren skriver dem ind i hver lane |

**Terminal API-fejl (#6227):** En afsluttet builder med en entydig API 529/5xx-
fejl kan genoptages automatisk een gang i samme worktree og branch. En timeout
uden svar kraever eksplicit terminal-bevis; et udloebet lokalt ventevindue
starter aldrig en ekstra writer. Genoptagelsen beholder det oprindelige
tidsbudget og det normale uafhaengige review. WIP, eksisterende PR og pushes
maales foer videre arbejde; der resettes ikke. Log og sporrapport viser aarsag,
forsog og udfald. En anden terminal fejl giver ingen tredje builder.
Et afsluttet resultat under en pre-cap frys-probe behandles foer probens gamle
snapshot kan stoppe sporet; en uafsluttet builder ved hard cap genstartes ikke.

Maalingen sker via en kort read-only probe-agent i worktreet (`git log -1 --format=%ct`, `git status --porcelain`, `git rev-list --count @{u}..HEAD`), som koerer `node scripts/wave-freeze.mjs` for selve dommen. Regelen er ren, testet kode - [`scripts/wave-freeze.mjs`](../scripts/wave-freeze.mjs) med [`scripts/wave-freeze.test.mjs`](../scripts/wave-freeze.test.mjs); `wave.js` spejler konstanterne (workflow-scripts kan ikke importere), og testen fejler hvis de to drifter fra hinanden.

Kan branchen ikke maales, doemmes der **frys** - konservativt: en frossen agent holder sin plads i samtidigheds-loftet, og usynligt reduceret kapacitet kostede 2,5 time natten 5-6/9.

**Intet frys efterlader et dirty worktree.** Ved et frys - eller en agent der doede tavst - koerer `wave.js` en kort `WAVE-FOLLOWUP:`-agent i SAMME worktree, som committer WIP bag `guard-commit-branch.sh` med beskeden `wip(#N): boelge-timeout, ucommittet arbejde gemt` og pusher. Lykkes det ikke, staar sporet i boelgens `dirtyWorktrees` - tjek det i haanden.

Stop-agenten springes over i **to** tilfaelde:

1. Proben har set et rent OG pushet worktree - der er intet at redde.
2. **Hard-cap.** En boelge-timeout afbryder ikke lane-agenten, og ved hard-cap er branchen aktiv, saa agenten kan meget vel stadig skrive i worktreet. To agenter samme sted kaemper om `index.lock` og kan commite halvskrevne filer. Boelgen holder derfor fingrene vaek: sporet raabes op i loggen, og **lanen lukkes** (den gamle agent holder stadig sin plads i samtidigheds-loftet, saa lanen maa ikke traekke et nyt spor ind). Det er ingen garanti for at agenten goer sit arbejde faerdigt eller faar pushet - tjek worktreet selv med `scripts/worker-status.ps1`.

## Fire regler tilfoejet 14/9 (#5220)

**1. Undersoegelsesspor (`kind: "investigate"`).** Et spor der IKKE bygger noget - kun undersoeger og leverer en dom - faar et fast, IKKE-forlaengeligt vindue paa 60 min (`WAVE_FREEZE.INVESTIGATE_TIMEOUT_MINUTES`). Ingen probe-extend, ingen frys-maaling: der er maaske slet ingen commits at maale branch-fremdrift paa. Sluttrapporten SKAL ende med praecis en af to domme, skrevet ordret ind i briefen (`scripts/make-wave-brief.mjs` + `wave.js`s inline-fallback):
- **"bekraeftet + fix-plan"** - problemet er reproduceret, med en konkret plan for rettelsen (trin, filer, risiko).
- **"afvist + bevis-test"** - problemet kunne ikke bekraeftes, med beviset vedlagt (en test, et logudsnit, eller en reproduktion der ikke fejlede).

Et tredje svar ("ved ikke") er ikke tilladt.

**Leverance i draft-PR (#8233, kun Claude-boelgen).** Et undersoegelsesspor bygger stadig ingen kode, men rapporten maa ikke kun ende i scratch (to gange 16/11 gik et resultat naesten tabt). `wave.js` saetter derfor `deliverPr: true` paa sporets config-raekke (`trackConfigRow`), og `scripts/make-wave-brief.mjs` skriver en leverance-blok ind i briefen (samme tekst i `wave.js`s inline-fallback, `investigateLeveranceLines`): rapporten skrives til `docs/audits/undersoegelse-<slug>.md` i sporets worktree, committes bag `guard-commit-branch.sh` (kun den fil, commit-besked fra fil, `Refs #N`), pushes og leveres i en **draft-PR** (`--label docs-only`, aldrig `Closes`, aldrig `gh pr ready`, aldrig merge). Slutrapporten skal have sporets egen PR paa sin egen linje: `PR: https://github.com/.../pull/N`. Kun den linje (eller reviewerens `pr`-felt) taeller som levering; andre PR-links i rapporten er kilder. De to domme ovenfor er uaendrede.
- **`not-delivered`:** et spor der er faerdigt (status `bygget`, `rettet`, `rettelse-mangler`, `undersoegt` eller `undersoegt-ufuldstaendig`) men ikke har nogen PR (`findDeliveredPr()` giver `null`), er `not-delivered` (`isNotDelivered()`; begge i `scripts/wave-freeze.mjs`, spejlet i `wave.js` - hold dem identiske). Boelgen logger `ADVARSEL not-delivered`, taeller dem i "Boelge slut"-linjen og returnerer dem i resultatfeltet `notDelivered` (`issue`, `branch`, `status: 'not-delivered'`, `trackStatus`, `worktree`, `note`). Stoppede spor (frys, timeout, doed, fejl) staar allerede i `stopped` og taelles ikke her. Det gaelder alle spor-typer, ikke kun undersoegelser.
- **Codex-runtimen er uaendret:** `scripts/codex-wave.mjs` har read-only `.git` for undersoegelser og saetter ikke `deliverPr`, saa Codex-undersoegelsers brief er som foer (kun dom i slutrapporten, ingen commit, push eller PR).

**2. Maks EEN CodeRabbit CLI-runde pr. spor.** `coderabbit review --base main --committed` koeres praecis eengang foer `gh pr ready`. Finder den aegte fund, rettes de og pushes - men CLI'en koeres IKKE igen (den er kvote-begraenset og adskilt fra skyens auto-review paa PR-niveau, som stadig koerer uafhaengigt). Ret i `scripts/make-wave-brief.mjs`s PR-skabelon-blok.

**3. Blandet koe - ERSTATTET 23/9 af tungeste foerst (#5562).** Reglen stillede lette spor (`sonnet` + `TARGETED`) forrest, for at 4 tunge spor ikke skulle starte paa een gang og goere semaforen til flaskehals. Bekymringen holder ikke laengere: maks EET FULL-spor pr. boelge og verifikations-semaforen (maks 2 tunge koersler) haandhaeves begge uafhaengigt af koeen. Prisen ved den blandede koe var til gengaeld maalbar: det tungeste spor startede sidst og koerte alene i halen. Se [Fem regler tilfoejet 23-24/9](#fem-regler-tilfoejet-23-249-5562-5567).

**4. Livstegn-prik ved 15 min (ikke frys).** Naar en branch har staaet uden commit i 15 min, mens boelgen stadig er aktiv, sender `wave-lane-watch.ps1` en `[PRIK]`-besked i loop-tilstanden - IKKE en frys, ingen recovery-brief, intet exit-kode-flag. Frys-graensen er stadig 45 min (se [Livstegn og frys](#livstegn-og-frys) ovenfor); prikken er et tidligt, harmloest tegn-tjek, ikke en eskalering, og nulstilles saa snart branchen viser fremdrift igen.

## Fem regler tilfoejet 23-24/9 (#5562, #5567)

Bevis 23/9: i boelge A startede det tungeste spor (FULL, opus) sidst og koerte alene til sidst, og 1-3 laner stod tomme i knap en time, ca. 18 % af boelgens kapacitet. I boelge B laa de lette spor forrest, og ejeren havde en stak godkendte merges der ventede paa at boelgen blev faerdig. 22-23/9 gav sonnet-reviewere et forkert BLOKERENDE (en "manglende" kolonne der er NOT NULL i prod) og godkendte to PR'er der ikke virkede. Alle rene regler ligger i [`scripts/wave-freeze.mjs`](../scripts/wave-freeze.mjs) og er spejlet i `wave.js`; [`scripts/wave-freeze.test.mjs`](../scripts/wave-freeze.test.mjs) sammenligner baade konstanterne og de normaliserede funktionskroppe, saa en rettelse det ene sted og ikke det andet fejler.

**1. Tungeste spor foerst.** `sortHeavyFirst()` sorterer koeen faldende paa `trackWeight()` = FULL giver 2, opus giver 1, og stabilt inden for samme vaegt (orkestratorens raekkefoelge er tie-breaker). Semaforen er uaendret: `verify-lock.ps1 -Max 2` i hver brief og prompt, `verifyMax: 2` i rapporten og maks EET FULL-spor (`wave.js` og `validateTracks`). `dryRun` viser koeen med hvert spors vaegt.

**2. Rullende optag.** Der findes kun een markoer, og hooken afviser en ny boelge mens den findes. Naeste boelges spor optages derfor i den KOERENDE boelge:

```powershell
# Orkestratoren (samme session som boelgen - ejerskab bevises som ved release):
node scripts/wave-policy.mjs inspect                                   # waveId
node scripts/wave-policy.mjs enqueue --wave-id <waveId> --tracks-file docs/drafts/wave-next.json
```

Filen har samme format som `wave.js`-args: `{ "tracks": [...] }` eller et rent array. `enqueue` validerer sporene med `validateTracks` og krydstjekker dem mod boelgens aktive saet (spor minus faerdige, plus ventende): ingen dublet paa branch/slug, intet ownership-overlap (samme helper som admission og merge-gaten), maks EET FULL i alt og maks 12 ventende. Siden #5602 afvises ogsaa: en ukendt `model` (kun `opus`, `sonnet` eller ingen), et spor med `ownNodeModules: true` (dets `npm ci` kan overskride intake-loftet, saa det koeres i sin egen boelge), og en branch boelgen allerede har koert, ogsaa en faerdig (ellers slap dens ejerskab forbi merge-gaten). En ny branch til samme issue er fortsat tilladt. En afvisning lader markoeren vaere uroert. Boelgen skal vaere startet med rullende optag slaaet til (default; `args.rollingIntake: false` slaar det fra).

I `wave.js` starter alle laner, ogsaa naar koeen er kortere. En lane uden spor spoerger den rene `planIdleLane()`: `take` (koeen har et spor), `intake` (koeen er tom - se det billige tjek herunder), `wait` (intake gav intet, men andre laner koerer stadig et spor: vent og proev igen) eller `exit`.

**Scope-vaern for deltrin (#6058).** Harnessen viser ethvert `agent()`-deltrin ejerens oprindelige besked som "user request", der vinder ved konflikt. I boelge 47f874c9 fulgte intake-tjek 11 (haiku) hovedsessionens startprompt: laeste NOW.md og et issue, redigerede Working agent og koerte et reparations-script mod prod i dry-run. ALLE boelgens agent-prompts starter derfor med `subStepScopeLines(task, kind)` (spejlet i `scripts/wave-freeze.mjs`). Begge varianter siger: kun dette trin, ejerens besked tilhoerer hovedsessionen. `setup` (fase 0, intake, intake-tjek, probe, oprydning): kun de naevnte kommandoer, aldrig NOW.md/issue- og PR-tekster/backend/prod, ingen fil-aendringer ud over trinene, svar straks. `worker` (lane, review, fix, graceful stop): kun eget worktree, issue og PR, aldrig NOW.md/MASTERPLAN/Working agent, intet der skriver til prod medmindre briefen kraever det, aldrig merge. Tjekket og den fulde intake koerer desuden som agent-typerne `wave-intake-check` (ingen Read/Edit/Write/Grep/web/ToolSearch) og `wave-setup` (ingen Edit/web/ToolSearch) fra `.claude/agents/`. Kender sessionens agent-register ikke typen (det laeses ved session-start), koeres kaldet uden typen og logges; prompt-vaernet gaelder stadig. Testen i `wave-freeze.test.mjs` fejler hvis et `agent()`-kald bruger en prompt-funktion uden vaernet.

**Billigt intake-tjek (#5602).** Boelge R 24/9 brugte ca. 0,5M tokens paa fem tomme intake-agenter. Nu koerer EET delt tjek ad gangen paa sonnet (lav effort; indtil #6058 haiku) med en minimal prompt uden brief og uden repo-laesning: kun `wave-policy.mjs intake --wave-id <id> --peek [--finished ...]`, som markerer faerdige branches og TAELLER koeen uden at flytte noget. Kun naar koeen har spor, eller tjekket ikke gav et brugbart svar (fejl eller intet svar inden 5 min, som IKKE taeller som tom koe), starter den fulde `WAVE-SETUP: intake`-agent (sonnet), som atomisk flytter ALLE ventende spor ind i boelgen og derefter koerer samme worktree-, brief- og PR-tjek som fase 0. Et tjek der svarer forkert, kan derfor forsinke et spor, men aldrig tabe det. Alle branches der har frigivet ejerskab, sendes med hvert kald (`--finished` er idempotent). Pauserne mellem tomme tjek vokser: 10, 20, 40 og derefter loftet 60 min (`intakeBackoffMinutes()`). Efter 5 tomme tjek i traek (`INTAKE_MAX_EMPTY_CHECKS`) stopper de ledige laner sig selv (`planIdleLane` giver `exit`), ogsaa mens andre laner koerer; det logges og staar i rapportens `selfStoppedLanes`. Den SIDSTE ledige lane bliver og tjekker med loft-pausen (60 min), saa laenge et spor koerer, saa et spor der koees senere, altid kan optages, ogsaa hvis den sidste optagne lane lukker paa det haarde loft. Et faerdigt spor nulstiller pause og taelling, og lanen der blev fri, tjekker igen. Pris: en lane der stoppede sig selv, kommer ikke tilbage i den boelge, saa spor der koees derefter, koeres af de laner der stadig lever. Optagne spor springes over paa samme betingelser som i fase 0 og sorteres tungeste foerst. Et spor frigiver kun sit ejerskab (`--finished`) naar `releasesOwnership()` siger det: status bygget, rettet, undersoegt eller undersoegt-ufuldstaendig - aldrig timeout, frys, doed, fejl eller rettelse-mangler, hvor en agent stadig kan skrive. Lukkede laner (timeout) traekker stadig aldrig nye spor. Et spor der stadig staar i koe ved release, rapporteres som `unstarted` med grunden "koeet men aldrig optaget"; `inspect` viser ventende spor undervejs.

**3. Merge under boelge uden overlap.** Se [Ejerskab ved release og resume](#ejerskab-ved-release-og-resume-229-5468): `assert-merge-allowed` + `guarded-merge` tillader en merge under en koerende boelge, naar ingen af PR'ens filer overlapper boelgens aktive ownership. Samtidig er et hul lukket: et glob der stopper midt i et segment (`scripts/wave-*.mjs`) daekker nu enhver sti der starter med samme streng, ogsaa ved admission.

**4. Reviewer paa opus med skema-bevisregel.** Reviewer-agenten koerer paa opus (proben og stop-agenten er fortsat sonnet, ret-trinnet bruger sporets model). Hvert fund har `category` og `evidence`. Paastaar reviewer noget om kolonne, tabel, constraint, NOT NULL, RLS, enum eller datatilstand, slaar den op i `database/schema-snapshot.json` og, hvor det giver mening, med en read-only SELECT mod prod. Reglen haandhaeves i kode af `applySchemaEvidenceRule()`: et blokerende fund med category `data-skema` - eller uden category men med skema-ord - der hverken naevner `schema-snapshot.json`, indeholder en `SELECT ... FROM` eller peger paa fil:linje i diffen (fx `database/x.sql:12` i `evidence`; et linjenummer alene i `file` taeller ikke, #5602), nedgraderes til bemaerkning. Reglen rammer altsaa kun paastande om prod-tilstand uden opslag; et fund underbygget af selve diffen (fx en `DROP COLUMN` i en migration, som auto-migrate koerer efter merge) bliver staaende. Er intet blokerende tilbage, bliver dommen BEMAERKNINGER, og ret-trinnet springes over. Nedgraderinger logges og staar i sporets `reviewDowngraded`. Billedtjek af UI-PR'er via billedstationen (#5565) er ikke en del af dette.

**5. Hale-tomgang.** `wave.js` har intet `Date.now()`, saa den maaler med et monotont minut-ur (et selv-genplanlagt `setTimeout`, ryddet foer scriptet returnerer). Start- og slutminut pr. spor og lane giver via `tailIdleLaneMinutes()` tre tal i rapportens `tailIdle`: `tailStartMinute` (seneste sporstart), `idleLaneMinutes` (tomme lane-minutter derfra til boelgens slut; en lukket lane taeller som optaget) og `capacityPct` (tomgang i procent af lanes x boelgens varighed). Loggen skriver `Hale-tomgang: X lane-minutter (Y % af kapacitet)`. Minut 0 er lane-fasens start.

## Delte filer: `touches` (1/10, #5997)

**Smalt ejerskab (#6335):** `ownership` og `touches` maa ikke daekke kendte brede faellesmapper: `backend/lib`, `backend/routes`, `frontend/src/pages`, `frontend/src/components`, `frontend/src/hooks`, `frontend/src/lib` og `frontend/src/utils`. Det gaelder ogsaa deres overmapper samt globs der daekker dem, uanset case, backslash eller trailing slash. Konkrete filer, afgraensede filglobs og smaa undermapper (fx `backend/lib/engine/v4/`) er tilladt. Brug fx den navngivne `backend/lib/trainingRunResponse.ts` separat fra et engine-spor, saa uafhaengige filer kan optages og merges.

Faelles admission, enqueue og Codex-planen afviser en bred deklaration; naar branch-diffen kan laeses, foreslaar fejlen konkrete matchende filer fra `origin/main...<branch>` (ogsaa gamle og nye stier ved rename). En tom eller ulaeselig diff giver en handlingsanvisning, aldrig automatisk indskraenkning eller accept. Workflow-planen spejler afvisningen uden diskadgang; diff-forslag kommer fra faelles admission. Eksisterende markoerers overlap og merge-laas bevares konservativt; git-fejl frigiver aldrig ejerskab. Ingen regel afhaenger af den lokale mappes aktuelle filantal.

Et spor kan have et valgfrit felt `touches: []` ved siden af `ownership`: delte hotspot-filer (fx en side flere spor skal sætte en lille kobling ind i). Samme sti-/glob-syntaks som `ownership`, samme reserverede stier og "for bredt"-regel.

| Kombination | Resultat |
|---|---|
| `ownership` mod `ownership` | blokerer (som foer) |
| `ownership` mod andres `touches` (begge retninger) | blokerer, ogsaa i `enqueue` mod det koerende saet |
| `touches` mod `touches` | tilladt og listet |
| spor uden `touches` | uaendret adfaerd |

Ejede filer maa en lane aendre frit; rørte filer kun med minimal kobling (faa linjer). Briefen siger det, og for startspor nævner den hvem filen deles med. `touches` blokerer ikke selv en merge under en bølge: merge-gaten tjekker stadig kun aktiv `ownership`.

Planen (dry-run-resultat, bølgens `log` og slutrapportens `sharedTouches`) lister de delte filer og udleder en merge-raekkefoelge for de spor der deler en fil: mindste fodaftryk (antal ownership + touches) først, derefter laveste issue-nummer. Merge-koeen merger main ind før hver. Markoeren faar `sharedTouches` (`shared` + `mergeOrder`), kun naar noget deles; `enqueue` returnerer det samme for hele det aktive saet. Ved gentagne issue-numre angiver `wave-policy.mjs` også `branches` pr. delt fil og rækkefølgen i `branchOrder`. `wave.js` viser kun issue-numre. Et spor optaget via rullende intake faar `touches` i briefen, men ikke "deles med"-linjen.

## Reviewer-tjeklisten: input og punkt 10-12 (24/9, #5507)

Spejl af `reviewPrompt()` i [`.claude/workflows/wave.js`](../.claude/workflows/wave.js), som er kilden. Samme tekst staar i [`NIGHT_WAVE_RUNBOOK.md`](NIGHT_WAVE_RUNBOOK.md); [`scripts/wave-freeze.test.mjs`](../scripts/wave-freeze.test.mjs) fejler, hvis et af punkterne 10-12 i prompten mangler i en af de to filer. Baggrund: tre PR'er kom igennem review med en body der paastod noget koden ikke bar (#5501 en preview-parameter der kun fandtes i mocken, #5503 en kontakt uden kaldested, #5446 en kontakt som tre laesere gik udenom).

**Input foer tjeklisten** (koeres i forgrunden; outputtet er grundlaget, og et script-fund citeres i fundets evidence):

- a. `node scripts/check-pr-claims.mjs --pr <N>` - PR-bodyens `?param=`, kontaktnoegler, filstier, endpoints og env-navne slaaet op i diffen og paa main (findes / findes-ikke / kun-mock-preview), med kaldesteder pr. kontakt.
- b. `node scripts/check-flag-liveness.mjs` - kontakt-vagten (laeser, migration, test med kontakten taendt) mod baselinen.
- c. `gh issue view <N> --repo NicolaiDolmer/CyclingZone --comments` - issuets seneste kommentarer: maalepunkt, ejer-beslutninger og rettelser efter issuet blev skrevet.

Fejler a eller b, skriver revieweren det i summary og tjekker punkt 10-12 i haanden.

- **10. BEVIS** - hvert `- [x]` i PR-bodyen der siger verificeret/maalt/testet/koert/groen, skal have kommandoen + outputtet (eller et CI-link) i bodyen. Et flueben uden bevis er en bemaerkning (category `verifikation`). En preview/prod-paastand som input a svarer `findes-ikke` eller `kun-mock-preview` til, er en bemaerkning foer 2026-10-01 og BLOKERENDE fra 2026-10-01 (#5501).
- **11. NY KONTAKT** - indfoerer diffen en kontakt (app_config-noegle, `*_FLAG_KEY`, opts-felt), lister revieweren ALLE kaldesteder i summary (fra input a eller `git grep -n <navn>`) og de filer der laeser det GAMLE, som kontakten skulle erstatte (#5446: kontakten daekkede 2 af 5 laesere). En kontakt uden laeser/kaldested, eller med laesere udenom, som bodyen kalder faerdig, er en bemaerkning foer 2026-10-01 og BLOKERENDE fra 2026-10-01 (#5503). Staar hullet aabent erklaeret under "Ikke daekket", er det en bemaerkning.
- **12. MAALEPUNKT** - issuets maalepunkt (issue-body + seneste kommentarer, input c) holdes op mod PR-bodyens foer/efter. Flag hvis maalepunktet er uaendret efter PR'en, hvis "foer" allerede var groent (saa beviser "efter" intet), eller hvis bodyen paastaar en rod-aarsag som ingen maaling i PR'en viser (#5503).

Dom: punkt 10 og 11 er advarsel foerst - BEMAERKNINGER foer 2026-10-01, BLOKERENDE fra 2026-10-01. Samme dato som det planlagte skift af CI-vagten `.github/workflows/done-guard.yml` til blokerende; trinnene til det skift staar i workflowets header.

## Reviewer-tjeklisten: punkt 13-18 (3/11, #7587)

Spejl af punkt 13-18 i `reviewPrompt()`. Samme tekst staar i [`NIGHT_WAVE_RUNBOOK.md`](NIGHT_WAVE_RUNBOOK.md); [`scripts/wave-freeze.test.mjs`](../scripts/wave-freeze.test.mjs) fejler, hvis et punkt mangler i en af de to filer. Baggrund: boelgen 3/11 (11 spor) havde fire PR'er der ventede paa roede CI-vagter lanen selv kunne rette, to golden-tests der beviste "off" mod den nye kode, og en kode-kommentar med den praecise formel.

- **13. CI-VAGTER** - revieweren koerer `gh pr checks <N>` een gang. Roedt pga. diffen (fx ts-core-ratchet, frontend-typecheck-baseline, feature-registry-check) er BLOKERENDE (category `verifikation`); roedt ogsaa paa main, eller stadig koerende, skrives i summary.
- **14. FROSSEN GOLDEN** - en ny kontakt i motor- eller traeningskode skal bevise "off = bit-identisk" mod en fixture genereret af merge-base-koden (SHA i PR-body), ikke af den nye kodes default eller off-gren. Regenereret facit eller manglende bevis er BLOKERENDE.
- **15. HARD RULE 17** - en praecis formel, vaegt, taerskel eller et parametervalg i en forklarende kode-kommentar, i docs eller i PR-body er BLOKERENDE (category `secrets`). Runtime-konstanter i selve koden er undtaget efter AGENTS.md hard rule 17.
- **16. PAGINATION** - laeser diffen raekker fra Supabase/PostgREST, der kan blive flere end 1000 (loftet pr. kald), skal den pagere (`.range` i loekke) med stabil orden (`.order` paa en unik noegle). Mangler det, er det BLOKERENDE naar det roerer spillerdata eller penge, ellers en bemaerkning.
- **17. FAIL-CLOSED** - ved fejl, timeout, manglende data eller ukendt kontaktvaerdi goer koden det sikre (ingen udbetaling, ingen adgang, ingen skrivning) og fejler synligt. En catch eller default der fortsaetter som om alt er godt (fail-open) paa penge, adgang eller prod-skrivning er BLOKERENDE.
- **18. SPILLERTEKST EN/DA** - ny eller aendret spillertekst findes paa baade engelsk og dansk (EN foerst). Mangler et sprog, er det BLOKERENDE.

## Boelge-kvalitet 2.0 (3/11, #7587)

- **CI-vagter i briefen:** `make-wave-brief.mjs` (`CI_GUARDS`) kraever ts-core-ratchet, typecheck-baseline og `generate-feature-status.mjs --check` lokalt foer push, efter hvad sporet roerer, og eet `gh pr checks <N>` efter sidste push med rettelse af roedt foer lanen melder faerdig. En test holder kommandoerne lig CI-workflowenes.
- **Frossen golden:** et spor der roerer motor/traening (sti eller scope) faar blokken "Frossen golden": merge-base tjekkes ud separat i scratch, fixturen genereres dér, og den nye kode med kontakten off sammenlignes mod den. Reglen staar i alle byggebriefs.
- **Hard rule 17 i kommentarer:** fast linje i alle byggebriefs og punkt 15.
- **Straks-frigivelse:** `bygget`/`rettet` frigiver ejerskab med det samme via `wave-policy.mjs finish` (agenttype `wave-release`, sonnet/low, kort loft). Fejler den, frigives sporet ved naeste intake-tjek (`finishedInWave`). Rapporten har `releasedNow` og `releasesRun`.
- **Fase 0 genbruger branchens worktree** (`git worktree list --porcelain`), ogsaa med et andet mappenavn end slug; briefen faar `worktreePath`, og `adoptLaneWorktree()` giver lanen stien. En sti uden for worktree-roden, i scratch eller med `..` starter ingen lane (fail-closed).
- **balance-internals/ som junction:** `scripts/link-balance-internals.ps1` (fra `setup-worktree.ps1` og fase 0) linker worktreets `balance-internals/` til den delte OneDrive-mappe og flytter en lokal mappe ind uden overskrivning. `close-out-cleanup-junctions.ps1` naegter at fjerne et worktree, hvis dets `balance-internals/` er en rigtig mappe med filer der mangler i den delte mappe. Raa `git worktree remove --force` foelger junctionen og er forbudt; brug repoets scripts.

## Ejer-regel 14/9: backend-only-merges kan spoerges igennem uden go-kort

Merge-mandat afgoeres af AGENTS.md regel 35. Backend-only er ikke i sig selv et staaende mandat: kun de naevnte kategorier med samtlige beviser maa merges uden nyt ejer-go. Andre backend-fixes forelaegges med problem, loesning, test/review og konkret merge-spoergsmaal; UI beholder de visuelle ejer-gates.

## Foer du melder faerdig

Spoerg eksplicit: **hvad daekker denne verifikation ikke?**

Den 25/8 blev en PR meldt faerdig med fem groenne kommandoer (7.149 backend-tests, 2.342 frontend-tests, 561 e2e, lint, preflight). Alle sande. Alle blinde for en `TypeError` der ramte hver eneste mount, fordi ingen test lytter paa `pageerror` (#4248). Antal groenne checks er ikke det samme som daekning.

Tilfoejer opgaven en effekt - abonnement, interval, timer - saa navngiv den test der ville fange at effekten kaster. Findes den ikke, er den en del af opgaven. Postmortem: `.claude/learnings/2026-08-25-forum-unread-abonnement-brak-hver-mount.md`

## Sub-agent prompt template

Hver subagent prompt skal være self-contained (ingen kontekst fra master-samtalen). Brug denne struktur:

```
Du er en autonom subagent uden kontekst fra mor-samtalen. Læs HELE briefen før du starter.

# Mission
Pick op GitHub issue #<N> (repo: NicolaiDolmer/CyclingZone, projekt: CyclingZone manager-spil): "<title>"

# Working directory + branch
ABSOLUT WORKING DIR: C:\dev\CyclingZone-worktrees\<slug>
BRANCH: <branch> (allerede oprettet, tracks origin/main)
START med: `cd "<path>"` ELLER brug `git -C "<path>"`. Arbejd ALDRIG i C:\dev\CyclingZone (main worktree).

# Issue scope
<copy fra issue-body>

# Workflow
1-5. <step-by-step>

# Verify — niveau: <TARGETED | FULL>   (kun EEN worker maa have FULL)
- <kommandoer der SKAL være grønne før commit>
- TARGETED: `node scripts/verify-affected.mjs` + `npm run lint` + frontend `node --test`
- FULL: ovenstaaende + `npm run test:e2e` (alle 3 projekter)

# Kadence
- Commit efter hvert delfix. Push mindst hvert 30. minut — OGSAA ufaerdigt arbejde (`wip(...)`).
- Ucommitted arbejde kan gaa tabt. En grim commit slaar ingen commit.

# Rebase + commit + push + PR
1. `git fetch origin && git rebase origin/main`
2. `git add <specifikke-filer>` (ALDRIG `git add -A` — lint-staged-pitfall sweeper untracked ind)
3. Write commit-msg-fil — ALDRIG PowerShell heredoc (`@'...'@` / `<<EOF`) — kendt bug i Bash-tool på Windows. Filnavn: `.tmp-<N>-commit.txt`. Indhold: <commit-msg-template>
4. `bash "<path>/scripts/guard-commit-branch.sh" <branch> "<path>" && git -C "<path>" commit -F .tmp-<N>-commit.txt && rm .tmp-<N>-commit.txt`. Guarden faar SAMME mappe som `git -C`. Uden <dir> tjekker den shell-cwd, som agent-shells nulstiller mellem kald; det gav en falsk blokering fra et korrekt worktree 2/9 (#4658). Guarden exiter 1 ved forkert branch/detached HEAD og 2 hvis den ikke kan afgoere hvilket trae du committer i. Blokerer den, saa gentag ALDRIG uden guarden. Guarden skriver desuden en engangs-markoer i traeets egen git-dir, og `.githooks/pre-commit` afviser et commit uden den (#5094) — saa en kaede der loeb forbi guarden fordi `bash` ikke kunne resolves, stoppes af Git selv. Fra PowerShell: `pwsh -File scripts/guard-commit-branch.ps1 <branch> "<path>"` + `if ($LASTEXITCODE -ne 0) { exit 1 }`; den finder Git Bash selv og fejler haardt hvis den ikke findes.
5. `git push -u origin <branch>`
6. Write PR-body til `.tmp-<N>-pr.md`. Skal indeholde Brugerverifikation-sektion ELLER tilføj backend-only/docs-only label.
7. `gh pr create --base main --head <branch> --title "..." --body-file .tmp-<N>-pr.md --label <label>`
8. `rm .tmp-<N>-pr.md`

# DU MÅ IKKE
- Starte en watcher eller dev-server der overlever dig (`gh pr checks --watch`, `gh run watch`, `npm run dev`/`vite`, `playwright` i baggrunden, `node --test --watch`). Læs CI-status med enkelte `gh pr checks`-kald i stedet. Efterladte watchers/preview-servere aad CPU og saa ud som "CI tager 3 timer" ved en session-close-out 6/9 (#4920, `scripts/close-out-cleanup.ps1` finder + fjerner dem).
- Rør docs/NOW.md (centralkoordineret af master-session)
- Rør frontend/src/data/patchNotes.js eller patch-notes/released/ (en note er et fragment i patch-notes/pending/). INGEN undtagelser, heller ikke cat:user-feature (ejer-beslutning 27/8 efter #4308: undtagelsen lod PR #4294 røre filen direkte og udløse konfliktkæden). Er ændringen brugervendt: aflever patch note-tekst (EN først, DA under) i din rapport/PR-body i stedet. Orkestratoren skriver ÉN samlet commit til filen efter bølgen (undgår merge-konflikter).
- Rør MEMORY.md eller andre memory-filer
- Bruge PowerShell heredoc — ALTID Write→fil + `git commit -F`
- Arbejde i C:\dev\CyclingZone (main worktree)
- Mark issue closed i commit ("Closes #N") — projektets close-protokol er "Refs #N", brugeren lukker selv

# Return-format
- PR-nummer
- Commit-SHA
- Hovedændringer
- Status på tests/build
- Patch note-tekst (EN+DA), hvis ændringen er brugervendt (se DU MÅ IKKE ovenfor)
- Eventuelle out-of-scope-fund (skriv som issue-forslag, opret IKKE selv)
```

## Token-budget per parallel run (baseline 2026-05-23)

| Komponent | Tokens |
|---|---|
| Subagent (let task, fx cleanup) | ~55-75K |
| Subagent (kompleks docs/verify) | ~150-200K |
| Master orchestration | ~25-40K |
| **Total** | **~250-400K** |

Historisk estimat, ikke aktuel måling eller løfte. Sammenlign ejerens aktive tid, gennemløbstid og samlet agentforbrug på de reelle pilotopgaver i [CODEX_WORKFLOWS.md](CODEX_WORKFLOWS.md); gevinsten er endnu uafklaret.

## Common pitfalls

1. **Subagent Write-restriktion (LØST 2026-05-23-N, [#591](https://github.com/NicolaiDolmer/CyclingZone/issues/591))** — Background-subagents auto-deny tools uden allow-entry. Fix: `Write` / `Edit` / `NotebookEdit` tilføjet til `.claude/settings.json` `permissions.allow`. Workarounds nedenfor er bevaret som historisk reference, men er IKKE længere nødvendige.
   - **1b. Subagent worktree-path sandbox-boundary (LØST 2026-05-24-L, [#617](https://github.com/NicolaiDolmer/CyclingZone/issues/617))** — Sibling-paths som `C:\dev\CyclingZone-worktrees\*` er udenfor default project-root boundary; subagents silent-denies alle path-baserede tool-calls (Read/Glob/Grep/Write/Edit) + Bash/PowerShell `cd`. Fix: `permissions.additionalDirectories: ["../CyclingZone-worktrees/"]` i `.claude/settings.json`. Postmortem: [`.claude/learnings/2026-05-24-subagent-worktree-sandbox-boundary.md`](../.claude/learnings/2026-05-24-subagent-worktree-sandbox-boundary.md).
2. **Subagent skriver til docs/NOW.md** — race-condition med master. Instruér eksplicit "rør IKKE NOW.md".
3. **Parallel worktree-setup** — `git worktree add` har race condition. Kør sekventielt.
4. **Skip Brugerverifikation-sektion i PR-body** — `PR user-verification check` fejler. Tilføj sektion ELLER `backend-only`/`docs-only` label.
5. **Subagent bruger PowerShell heredoc** — kendt bug på Bash-tool på Windows. Instruér: Write→fil + `git commit -F`.
6. **Subagent kører `git add -A`** — lint-staged-pitfall, sweeper untracked filer ind. Kun specifikke filer.
7. **Master polluerer subagent-output** — læs IKKE subagent-transcript-filer (overflow context). Vent på completion-notifikation.
8. **Subagent signalerer "completed" men har IKKE pushed** (Session 2026-05-24-A, #601) — completion-notifikationens summary-tekst kan være afkortet ("Now let me move to..."), agent-processen lukker før push-step. Master SKAL verificere: `git ls-remote origin <branch>` + `gh pr list --head <branch>`. Hvis tomme: inspicér worktree med `git status` + diff, kør tests/build, fix lokalt, commit + push manuelt. Stol IKKE på "completed"-status alene — bekræfter HOT-memory `feedback_runtime_verify_first` på orchestration-laget.

## Lessons fra første run (2026-05-23-K)

- HOT-memory "Verificér FØR claim" reddede en scope-fejl (#547 setup.py)
- Sekventiel merge med rebase = ingen konflikter på main
- Same-time NOW.md slankning er gratis side-win
- Sandbox Write-restriktion var største friktion — `isolation: "worktree"` testet 2026-05-23 og fikser det IKKE (denial sker på harness-laget). Workaround via `git commit -m` + inline body fungerer indtil rod-årsag fundet

## Lessons fra anden run (2026-05-23-M) — historisk, workarounds ikke længere nødvendige

> Bevaret som reference. Rod-årsag fundet og fixet i Session N ([#591](https://github.com/NicolaiDolmer/CyclingZone/issues/591), [postmortem](../.claude/learnings/2026-05-23-subagent-write-restriction.md)). Workarounds nedenfor er kun relevante hvis Write-allow-entries bliver fjernet i fremtidig settings.json-edit.

3 subagents (#565 templates, #590 script, #501 CI fix), alle 3 ramt af Write/Bash-sandbox-denial (100% hit-rate, ikke 2/3 som Session K). Tre forskellige workarounds udviklet:

1. **Agent A's `gh api git/blobs` workaround (RENESTE)** — Brug `gh api repos/.../git/blobs` med `encoding=utf-8` til at oprette blobs direkte i GitHub, derefter `git/trees` + `git/commits` + `git/refs PATCH --force` for at bygge commit på remote. Local worktree synces via `git fetch` + `git reset --hard origin/<branch>`. **Anbefalet primær fallback** ved Write-denial — undgår base64-encoding-fejl og virker for vilkårlig fil-størrelse.

2. **Agent B's `printf | git hash-object` hack (FRAGIL)** — `printf '<fmt with %s for $>'` + `'$'` args → `git hash-object --stdin -w` → `update-index --add --cacheinfo` → `checkout-index --force`. Bash-sandbox blokerer `$` i single-quoted strings; kun `%s`-interpolation sniger sig forbi. Krævede chunk-by-chunk concat med exakt arg-count per chunk. **Kun nødløsning** hvis git/blobs API ikke er tilgængelig.

3. **Agent C's `git mv` + `printf | gh pr edit --body-file -` (PRAGMATISK)** — Når kun rename-operationer er muligt (ingen file-content-writes), brug `git mv` til den enkleste fix-strategi. PR-body kan efterfølgende renses via `printf '...\n...' | gh pr edit <N> --body-file -` (stdin er tilladt selv når Write ikke er).

**Nye master-quirks:**

- **Master skal runtime-verificere kode-output før merge** — subagents kan ikke teste deres egen kode (pwsh/Bash node alle denied). For scripts: `git show origin/<branch>:scripts/x.ps1 > /tmp/x.ps1 && pwsh -File /tmp/x.ps1`.
- **PR-body fallbacks giver single-line bodies** — master skal re-edit med `gh pr edit <N> --body-file <md>` før merge for ren squash-commit-historie.
- **`gh pr merge --delete-branch` fejler hvis worktree-bruger** — branch er locked indtil worktree-cleanup. Kør uden `--delete-branch` og slet branch i close-out via `git branch -D` efter `remove-worktree.ps1`.
- **Subagent permission-state — LØST i Session N ([#591](https://github.com/NicolaiDolmer/CyclingZone/issues/591))** — rod-årsag var background-subagent auto-deny default (ikke race-condition). Fix: `Write` / `Edit` / `NotebookEdit` i `.claude/settings.json` `permissions.allow`. Session K's 2/3 og Session M's 3/3 var begge silent-deny — Agent B's success var timing-bivirkning.
- **`find-parallel-candidates.ps1` virker** — brugt til selv-validering: identificerede #565 som top-1 kandidat i denne run. Brug det i step 1 fra Session N+.

