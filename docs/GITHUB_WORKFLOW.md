# GitHub-workflow — Nicolai ↔ Claude

> Verdens bedste Claude+GitHub-opsætning. Ambition: agent-loop hvor Nicolai åbner et issue, Claude implementerer, GitHub merger, alt logges automatisk.

## Spillerklager: måling før build (#5509)

Bugformen starter i `player-report` + `needs-repro`, aldrig automatisk `claude:todo`.
En klage om adfærd, balance eller hastighed forbliver `needs-repro`, indtil en maintainer
har læst en prod-måling, der viser klagen mod det ejer-godkendte mål. Først da må
`needs-repro` erstattes af `claude:todo`. Er førstatus allerede grøn: stop, rapportér
beviset og byg intet. Investigation (`kind: investigate`) er undtaget, fordi det bygger intet.

Issue-body skal have præcis én fenced `player-report-evidence` JSON-sektion:

```player-report-evidence
{
  "environment": "prod",
  "measuredAt": "2026-11-02T12:00:00Z",
  "source": { "kind": "endpoint", "query": "GET /health" },
  "result": { "status": "reproduces", "summary": "Den observerede tilstand afviger fra det godkendte mål; se privat evidens." },
  "evidence": { "privatePointer": "balance-internals/report-evidence.md" }
}
```

Eksemplet er syntetisk, ikke en prod-måling. `source.kind` er `sql` eller `endpoint`;
`source.query` indeholder en læsende `SELECT`/`WITH` eller `GET /sti`. Alternativt
kan `source.privatePointer` pege på den private forespørgsel. `measuredAt` er et UTC-tidspunkt.
`result.summary` beskriver det målte resultat; `result.status` er `reproduces` eller
`already-green` (sidstnævnte afvises til build). `evidence.aggregate` er et objekt med
`metric` (navn), `value` (endeligt tal) og `unit` (enhed) for et anonymiseret,
ufølsomt måleresultat, eller `evidence.privatePointer` peger på resultatet.
Private pointere har formen `balance-internals/filnavn.md`, aldrig credentials eller offentlige links til private data.
Publicér aldrig PII, identifikatorer, hemmeligheder eller private balance-tal; sådanne
forespørgsler og resultater ligger privat og refereres kun med filnavn.

Fælles admission læser labels og body fra GitHub før reservation/spawn og ved
rullende optag. Manglende indhold, ugyldig JSON, placeholders og nøgleord alene
afvises. Dette validerer struktur, ikke målingens sandhed: maintaineren skal læse
evidensen, og workeren måler førstatus før kode. Øvrige mandat-, design-, SSOT- og
byggestop-gates gælder stadig. Ikke-`player-report` følger den eksisterende admission.

## PR klar til review

`check-verification` springer drafts over og lytter derfor paa `ready_for_review`, saa markering som klar genstarter valideringen af PR-body uden et nyt push. `review-gate` faar samme event via `Review gate signal` (`pull_request`), hvis afslutning starter gaten fra main paa `workflow_run` (#9055); unit-tests koerer direkte paa `pull_request`.

## Vision: Agent-loop

Deploy-/cron-bevis (#6318) ejes af [DEPLOYMENT.md](DEPLOYMENT.md#berørte-cron-jobs-efter-railway-ready-6318).
Et successful Deploy verify-run er ikke alene release-bevis: merge-køen læser
matching SHA/run-attempt og jobbet **Deploy live + smoke** på job-niveau
(#6859). `released` (deploy klar + smoke grøn) frigiver køen; `failed`/ukendt
bevis stopper rødt. Eksisterende deployment `pending` genkøres bounded.
LIVE-kommentaren kræver verificeret cron-bevis. Se
[Merge-køen](#merge-køen-merge-tog-og-deploy-verify-6859).

```
Nicolai opretter issue (template)
        ↓
Auto-triage workflow (labels, prioritet, første-pass-comment)
        ↓
Nicolai skriver "@claude implementer dette" i comment
        ↓
Claude GitHub Action (cloud) — laver branch + commits + PR
        ↓
Auto-review workflow (Claude reviewer egen PR for kvalitet/sikkerhed)
        ↓
CI passerer (lint + build + test)
        ↓
Auto-merge (når alt grønt)
        ↓
Nicolai får notifikation, verificerer i prod, lukker issue
```

Mål: Nicolai rører tastatur 2 gange (åbn issue, skriv `@claude`). Resten kører selv.

## Status 2026-05-08 — opbygning og drift

| # | Lag | Hvem | Status | Effekt |
|---|---|---|---|---|
| 1 | **Claude GitHub App** (`@claude`-trigger i issues/PRs) | Nicolai | ✅ LIVE | Async Claude fra browser/mobil |
| 2 | **Auto-PR-review** workflow | GitHub Actions | ✅ LIVE, advisory | Hver PR får risikobaseret Claude-review; auto-merge stopper hvis review fejler medmindre `skip-ai-review` er sat |
| 3 | **Auto-issue-triage** workflow | GitHub Actions | ✅ LIVE | Deterministiske labels først; AI-comment kun for high/investigation for at spare tokens |
| 4 | **GitHub Projects v2 board** | Claude (gh CLI + GraphQL) | ✅ LIVE 2026-05-10 | [`CyclingZone Roadmap`](https://github.com/users/NicolaiDolmer/projects/2) (#2) — 5 kolonner: 📋 Backlog · 🟢 Ready · 🟡 In Progress · 🔵 Review · ✅ Done. Auto-add via `.github/workflows/add-to-project.yml` (kræver `PROJECTS_PAT`-secret med `project`+`repo` scope; **rotér inden 2026-08-08**) |
| 5 | **Branch protection + auto-merge** | Claude (gh API) | ✅ LIVE 2026-05-08 | Main beskyttet; PR'er kan auto-merge via label eller ship-keyword |
| 6 | **Pre-commit/pre-push hooks lokalt** (`.githooks`) | Repo + `setup-local.ps1` | ✅ LIVE | Lint, secret-safety og PatchNotes-versioner fanges før push |
| 7 | **Dependabot + CodeQL + dependency review** | GitHub Actions | ✅ LIVE | Dep-PRs, code scanning og PR dependency gate |
| 8 | **MCP write-fix** (claude.ai GitHub-connector) | Nicolai (disconnect/reconnect) | 🔜 Pending | Min terminal-session skriver MCP direkte i stedet for `gh` CLI fallback |
| 9 | **Agent Dispatch Playbook** | Manus + GitHub issues | ✅ LIVE 2026-05-12 | `docs/AGENT_DISPATCH.md` gør GitHub issues til koordineringsbus, så brugeren ikke copy-paster prompts mellem Manus, Claude og Codex |


**Foundation (Lag 0) ✅ done**:
- Issue templates: `claude-task`, `claude-investigate`, `bug` + `config.yml` (disable blank issues)
- `PULL_REQUEST_TEMPLATE.md` med `Refs #X`, test plan og risk/auto-merge check
- 12 labels: `claude:{todo,in-progress,blocked,done}`, `priority:{high,med,low}`, `type:{bug,feature,refactor,docs,investigation}` _(`claude:done` er valgfri — bruger kan også lukke direkte; se Note nedenfor)_
- `.claude/settings.json`: GitHub MCP read+write perms + `gh` CLI perms
- `CLAUDE.md` "Start (eksplicit)" trin 2: tjek `claude:todo` issues ved session-start
- Demo-issue #3 oprettet (verificerer skriv-vej via `gh`)

## Health check først

Kør dette før større workflow-/AI-arbejde:

```powershell
pwsh -File scripts/agent-doctor.ps1
```

Doctoren samler på få linjer:
- repo-root og local dirty state
- `gh auth`, `core.hooksPath`, tracked secret-filer
- GitHub security flags, branch protection, rulesets
- åbne Dependabot alerts, seneste Actions failures og issue-label schema

Brug `-FailOnWarning` i dedikerede DX-sessions hvor warnings skal fail'e lokalt.

## Hurtige merges uden strict (ejer-valgt 4/8)

Main kører med `strict=false`: en godkendt PR merges med `gh pr merge --auto --squash` og lander SÅ SNART dens egen CI er grøn — ingen `gh pr update-branch`, ingen omkørsler når andre PRs merger først. Alle 16 required checks består uændret på PR'ens egen HEAD.

Trade-offet (bevidst): to hver-for-sig-grønne PRs der tilsammen er røde, fanges nu først af CI'en på main EFTER merge. Discipliner der bærer det: (1) PRs der rører samme filer SEKVENSERES stadig af orkestratoren, (2) en rød main-CI efter en merge-salve er stop-alt-fix-først, (3) lokal preflight før push er fortsat obligatorisk.

### Merge-køen: merge-tog og deploy-verify (#6859)

`scripts/merge-queue.ps1` er eneste merge-vej (#4919). Ejer-beslutning 18/10:

- **Køen venter kun på deploy + røgtest.** `deploy-verify.yml` er delt i jobs: `Deploy live + smoke` (det eneste køen venter på), `Release checks` (`needs: release`) og `Report`. Cron-beviset `Cron proof (non-blocking)` kører i sit eget workflow, `cron-proof.yml`, som release-jobbet starter lige efter smoke (#7582). Et rødt cron-bevis alarmerer (PR-kommentar + Discord-ops via `DISCORD_OPS_WEBHOOK_URL`, ellers `DISCORD_WEBHOOK`) men stopper aldrig køen. Røde `Release checks` (CDN-headers, asset-miss, Sentry m.fl.) stopper køen før NÆSTE merge. Klassifikationen ligger i `scripts/ci/deploy-verification-state.mjs`.
- **Merge-tog som standard.** Op til `-MaxBatch` (default 8, ejer 23/12) grønne PR'er merges i række, og CI (main) pr. SHA + én deploy-verifikation ventes efter toget. `-NoBatch` (én PR, ét deploy, én verify) er undtagelsen. Ejer 23/10 (auto-toget fra ejer 20/11): også PR'er der udløser et deploy (backend, Railway eller Vercel/byggeinput) kører i tog på op til `-MaxDeployBatch` (5, ejer 23/12) med ÉN deploy-verifikation efter toget (AGENTS regel 20; en nyere deploy der indeholder SHA'en er gyldigt bevis, punkt 5 nedenfor). Migrationer (`database/`, `supabase/migrations/`) og race-motoren (`backend/lib/engine/`, `raceEngine*`, `raceRunner`) kører altid alene (`mustRunAlone` i `scripts/merge-queue-files.mjs`). `-MaxDeployBatch 1` er den gamle adfærd. Efter ventetiden på release checks tjekkes etape-tick-vinduet igen lige før merget (#4919).
- **Rødt tog = stop + skyldig PR.** Køen peger selv den skyldige ud (`scripts/merge-queue-train.mjs`): eneste PR i toget, ellers første merge-SHA med rød CI, ellers den eneste PR der udløser det fejlende deploy-mål (`Failed target vercel/railway/smoke`-markører). Er det ikke entydigt, stopper køen med en mistænktliste. Ingen automatisk revert eller deploy af mellemtilstande: det er et prod-indgreb (ejer-go).
- **Patch notes som fragmenter, nummer ved merge (#8346).** En PR skriver sin patch note som ÉN ny fil `frontend/src/data/patch-notes/pending/<issue>-<slug>.json` uden `version` og `date` (format: [`frontend/src/data/patch-notes/README.md`](../frontend/src/data/patch-notes/README.md)); den rører ikke `patchNotes.js`, så to PR'er aldrig støder sammen. `check-patch-notes-version.js` validerer fragmentet med samme regler som en ny post. Efter et verificeret tog kalder close-out `scripts/patch-notes-number.mjs`, der giver ventende fragmenter nummer og dato (merge-dagen) i merge-rækkefølge og lægger dem øverst i `patchNotes.js` som ét chore-commit på main (fail-soft; `--dry-run` viser kun planen). Ventende noter vises ikke for spillerne. Manuel fallback: `node scripts/patch-notes-number.mjs plan --ref origin/main` og `... push`.
- **CI ved nummerering (#8665).** Main-CI springer de tunge build-, test- og lintjobs over, når den kan genskabe et enkelt nummereringscommit præcist fra pushens forælder. Andre pushes kører normal CI. Toget venter stadig på fuld CI for merge-SHA'erne. På nummererings-SHA'en venter det på den målrettede datatest og deploy-verifikation. Hvis datatesten mangler eller er sprunget over, venter toget på hele CI-kørslen.
- **Klar først, én opdatering ad gangen (ejer 23/10).** Er en PR ikke grøn endnu, stilles den bagerst én gang, så klare PR'er merges imens. Er den forrest igen, venter køen op til `-WaitPendingMinutes` (40). En branch-opdatering kræver, at et rødt påkrævet check på den aktuelle head eksplicit melder, at branchen er bagud. Køen reserverer højst ét forsøg pr. kørsel. Reservationen deles på tværs af maskinens worktrees. Pladsen frigives efter to timer, eller tidligere når den tidligere PR er lukket eller har en ny head med afsluttede påkrævede checks. Toget skriver en vagtlinje, når pladsen er optaget. Stadig ikke grøn, eller overlap med en kørende bølge = `SKIP` (køen fortsætter, exit 2). `-StopOnRedPr` er den gamle adfærd. Baggrund: 23/10 blev 12 PR'er opdateret på én gang, Actions-køen fyldtes (ca. 100 kørsler), og intet blev merget i over en time.
- **GitHub-observationer ved udvælgelse.** Ved ukendt mergeability bruger autotoget REST for den enkelte PR og prøver op til tre gange igen med 15 sekunders pause. Et svar skal matche den observerede PR-head og basegren. På samme PR-head tæller kun den nyeste Actions-kørsel pr. workflow og event. Hvis et påkrævet check endnu ikke er rapporteret af den nyeste kørsel, afventer toget det.

- **Uændret:** én merge ad gangen, aldrig merge i HH:57-HH:03, aldrig merge oven på rød main-CI eller et fejlet deploy, review-gate og league-check som før.
- **Runner-plads:** PR-CI (`ci.yml`, `playwright-smoke.yml`) annullerer forældede kørsler pr. PR-gren, og e2e-shards kører kun ved `frontend/`-ændringer (låst af `scripts/merge-queue-train.test.mjs`). Målt 18/10: deploy-verify-jobs startede 2-14 s efter oprettelse; de lange ventetider kom fra cron-beviset (32-47 min) og et manglende Vercel-deploy, ikke fra runner-kø.

Historik: GitHubs ægte Merge Queue blev forsøgt 4/8 men kræver et ORG-ejet repo (CyclingZone er bruger-ejet). CI'en er allerede kø-kompatibel (`merge_group`-triggere + pass-throughs, PR #3303, i dvale) — flyttes repoet til en organisation, kan køen tændes med ét ruleset (`scratchpad`-udkastet ligger i PR #3303's beskrivelse). Rollback af dagens ændring: `gh api .../branches/main/protection/required_status_checks -X PATCH -F strict=true`.

## CI-gennemstrømning (ejer 17/11, CI-plan trin 1-4)

Målt 10-17/11: flaskehalsen er GitHubs kø (gratis-kontoen: 20 samtidige jobs), ikke testene. Et push starter 50-75 jobs; 16/11 kørte 15.228 CI-kørsler. Derfor, for alle sessioner:
- **Kladder pushes samlet**, ikke for hvert lille skridt (livstegn-push hvert 15. min er nok; tunge i18n-jobs springes over på kladder og kører ved "ready for review").
- **Én merge-kø ad gangen** er håndhævet i `scripts/merge-queue.ps1`: køen tager markøren atomisk (`merge-queue-active-marker.mjs acquire`), exit 3 ved en levende markør fra en anden proces. Manuelle køer blokerer auto-toget.
- **Auto-toget kører ét samlet tog** (`scripts/merge-autotrain.mjs`): op til 8 klare PR'er (`-MaxBatch`), højst 5 deploy-PR'er og dem sidst, hvert hoved bundet med `-ExpectHead`. Køens CI-frist er 90 min (`-CiTimeoutMinutes`; 25 min gav falske timeouts, mens main-CI stod i GitHubs kø).

### Dependabot via toget (#9373, ejer 14/12)

`dependabot-auto-merge.yml` er fjernet: det holdt en runner i op til 30 min med `gh pr checks --watch` og fejlede ved lang kø. Auto-toget merger nu Dependabot-PR'er (forfatter `app/dependabot` / `dependabot[bot]`) efter rule 35 (c), ad samme merge-sti som alle andre (`merge-queue.ps1` med `-ExpectHead`):
- Påkrævede checks og review-gate grønne på HEAD (Dependabot er undtaget fra Codex-kravet, men gaten skal stå grøn), ingen hold-label.
- **Kun minor/patch:** hvert ikke-merge-commit er skrevet af `dependabot[bot]` og bærer Dependabots `updated-dependencies:`-metadata med `update-type` semver-minor/patch. Nævner titel eller body en major (`semver-major`, "from 1.x to 2.x" eller en tabelrække), er PR'en ejer-go.
- **Deterministisk diff-tjek** (`scripts/dependabot-evidence.mjs`): `package.json` og `package-lock.json` læses helt før og efter. I `package.json` må kun versionen på kendte pakker ændre sig (samme range-præfiks; 0.x-minor regnes som major). I lockfilen gælder: hver ændret pakke skal komme fra sin egen adresse i npm-registret, have integrity og ikke få et nyt install-script, og direkte pakker må ikke få major, nedgradering eller prerelease. `uses:`-linjer skal være pinnet til præcis den SHA, tagget i kommentaren peger på. Alle commits skal være signerede og lavet af GitHub. Køens egen "ukendt bump"-markør løfter aldrig en rød linje. Nye, slettede, omdøbte eller andre filer afvises, og et fejlet opslag giver ejer-go.
- **Actions med rullende tag** (fx `# v1` hos `claude-code-action`) ender ofte hos ejeren, fordi tagget når at flytte sig. Det samme gør en gruppe, der rører `deploy-verify.yml` eller har en 0.x-minor.
- Alt andet (major, fremmed fil, manglende metadata) er ejer-go og merges kun med ejerens merge-markør. Logik og tests: `dependabotClassification` i `scripts/merge-autotrain.mjs` / `scripts/merge-autotrain.test.mjs`.
- **gh API-budgettet (5000/t) deles af alle sessioner på kontoen**: ingen `gh`-polling-løkker; brug `--watch` i baggrunden eller vent på notifikationer. 17/11 kl. 08 var budgettet brugt op, og ingen session kunne merge.
- Trin 2-4 (patch notes som fragmenter, færre jobs pr. push, Linux-snapshots) og trin 5 (GitHubs merge-kø via organisation) står i CI-planen; se issuet "CI-plan".

### Merge-vagten (#8331, ejer 20/11)

PR'er med ejerens markør gik i stå i stilhed. Auto-toget kører derfor `scripts/merge-guard.mjs` efter hver vurdering:
- Hver åben PR med ejer-markør, der ikke er klar, får en årsag: markør på gammelt commit, CI ikke startet (ingen `ci.yml`-kørsel på hovedet, der er over 15 min gammelt), review mangler, konflikt, røde checks (navne), kladde, eller checks afventer (giver aldrig alarm).
- `.claude/run/merge-guard.json` tæller kørsler i træk pr. PR og årsag; tælleren nulstilles, når PR'en er klar, merget eller lukket. Efter 2 kørsler med samme årsag kommer PR'en i `alerts` med forslag, loggen får `MERGE-VAGT: #N ...`, og Stop-hooken (`scripts/check-now-md.sh`) beder Claude spørge ejeren med det samme.
- **Mærket `hold`** (ejer 23/12): en PR på hold er ikke gået i stå, og vagten beder aldrig om at spørge ejeren om den. Den, der sætter mærket, skriver hvorfor i en kommentar eller i PR-teksten: `<!-- hold: venter paa #N -->` (PR eller issue; flere numre = alle). Skriv en ny linje, hver gang mærket sættes; den seneste gælder. Når #N er færdig, melder vagten "kan fortsaette nu"; er den lukket uden merge, melder den det. Uden begrundelse melder den efter 24 timer.
- **Hvem ser advarslen:** kun merge-sessionen (navnet begynder med "Merge") og sessionen på PR'ens egen gren. Kører der ingen merge-session, vises den for alle. PR'ens status slås op lige før visning, kun for nye linjer og højst 5 sekunder; er den merget, lukket eller er mærket ændret, vises intet. Fejler opslaget, vises linjen.
- Eneste automatiske handling: ved "CI ikke startet" lukkes og genåbnes PR'en én gang pr. hoved-SHA. En markør flyttes aldrig; ejerens go gælder kun den SHA, ejeren har set.

### Ejer-go bundet til version (#9289 pkt. 11, ejer 8/12)

Merge-køen kalder `scripts/owner-go-check.mjs --pr N --head <sha>` ved live-gaten (plan, frisk-tjek, lige før merge). En spillervendt PR uden gyldigt ejer-go springes over med årsagen; der ventes ikke. Ejer-go gælder hovedet, eller et tidligere hoved hvis PR'en siden kun har ændret tests, docs eller CI. Et delta, der kun rører UI uden spillertekst og spillertal, bevarer også go'et, hvis en uafhængig review-markør på det nye hoved nævner præcis `<forrige>..<ny>` (fx `node scripts/review-gate.mjs post-claude-review --pr N --verdict clean --note "delta <forrige>..<ny>: kun CSS"`). Hårdkodet tekst i JSX/komponenter tæller teknisk som UI, men er spillertekst: rører deltaet tekst i en komponent, må review-undtagelsen ikke bruges, og ejeren skal se nyt før/efter. Det er en allowlist: kun tests, docs og CI (`isCarryable`) eller review-dækket UI uden tekst og tal kan stå mellem markøren og HEAD. Enhver anden ændring (backend, migration, ops, spillervendt) gør go'et ugyldigt; ejeren skal give nyt go på det hoved. Merge-toget bruger samme dom (`ownerGoApproved` via `checkPr`); for ejer-go af andre grunde (migration, ops) kræver toget markøren på præcis HEAD. Hvor en ændring står i filen, er en del af ændringen: samme patch-tekst et andet sted er en ny ændring. Har main ikke rørt filen, skal linjenumrene være ens. Har main ændret filen siden go'et, afgør indholdet: `git merge-file` skal vise, at det nye indhold præcis er det godkendte plus mains ændring (også når linjenumrene er ens). En fil, der ikke kan hentes, tæller som ændret. Stale-kommentaren skrives én gang pr. ejer-markør. Ved hvert push skriver `owner-go-stale.yml` på PR'en, hvis go'et er blevet ugyldigt. Dirigenten viser så ejeren nyt før/efter af netop det hoved, og efter ejerens nye "merge" skrives markøren med `Nyt før/efter: <link>` (eller delta `<forrige>..<ny>`) i samme kommentar.

## Arbejdsstandard for merges (ejer 18/10: branchens bedste praksis)

Efter 18/10, hvor intet blev merget i ca. 2 timer, gælder disse regler for alle sessioner:

1. **Merge det klare først.** En grøn, godkendt PR går i køen, FØR der rettes på andre PR'er. Push aldrig rettelser til mange PR'er samtidig, mens noget klart venter.
2. **Små PR'er, der lander hurtigt.** Hellere flere små end én stor, der venter på andre.
3. **Hængere opdages inden for 15 min.** Står et trin i køen eller CI stille i over 15 min, undersøges årsagen straks, og det meldes. Man venter ikke på timeout. Automatisk i `merge-queue.ps1` (#6859): venter CI (main), deploy-verify eller release checks i `-StallMinutes` (default 45, over det længste gyldige enkelt-trin) uden nyt fremskridt (ny kørsel, status, job- eller trinskift), skriver køen en `STALL:`-linje med årsag, sender Discord-ops-besked (`DISCORD_OPS_WEBHOOK_URL`, ellers kun konsol) og stopper med exit 1.
4. **Review-loft: maks 2 Codex-runder** på PR'er uden spillerdata, penge eller prod-skrivning. Derefter merges der, og restfund bliver til issues (`Refs #PR`). Spillerdata, penge og prod: ingen loft, alle fund rettes.
5. **Deploy-kontrol beviser at ændringen er live**, ikke at præcis én SHA blev deployet. Et nyere deploy, der indeholder SHA'en, er gyldigt bevis (#6859): `scripts/ci/deploy-coverage.mjs` (Vercel og Railway uden token) og `scripts/railway-deploy-status.mjs` (Railway-API'et) godtager et READY production-deploy af en nyere main-SHA, når `git merge-base --is-ancestor <sha> <nyere>` holder. En fejlet build af SHA'en selv er stadig rød. Se `docs/DEPLOYMENT.md`.
6. **Overvåg efter deploy i stedet for at blokere.** Fejlrate efter deploy giver alarm og (fra 26-27/10) automatisk rollback (#6865).
7. **Hurtig CI:** mål p90 under 10 min for PR-CI (#6864).
8. **Opdatér aldrig mange PR'er med main på én gang** (`gh pr update-branch` i en løkke). Det fylder Actions-køen, så ingen PR bliver grøn. Lad `merge-queue.ps1` opdatere den forreste PR, når den har brug for det (23/10).
8. **Kort status til ejeren:** hvad er merget, hvad hænger, og hvorfor. Ingen lange rapporter.

Plan: 1, 2, 4 og 8 gælder fra i dag. 3 og 5 bygges i #6859 (19/10). 7 måles 19/10 og bygges 20/10 (#6864). 6 kommer efter sæsonskiftet 26-27/10 (#6865).

## Risk-labels og auto-merge policy

Auto-merge er standard for lav-risiko PRs, men stoppes automatisk hvis en PR har en af disse labels:

- `risk:med`
- `risk:high`
- `security`
- `needs-decision`
- `manual-review`

Hvis auto-review fejler, stopper auto-merge også. Brug `skip-ai-review` kun som bevidst break-glass når fejlen er kendt og ufarlig.

Typisk label-valg:

| Ændring | Label |
|---|---|
| Copy/docs/lokal DX uden runtime | ingen risk-label eller `risk:low` |
| Normal bugfix med tests | ingen risk-label eller `risk:low` |
| Frontend/backend kontrakt, større UX-flow, shared engine | `risk:med` |
| DB migration, auth/RLS, økonomi, secrets, dependency major, deploy workflow | `risk:high` eller `security` |
| Produktvalg mangler | `needs-decision` |
| AI må ikke shippe uden menneske | `manual-review` |

## Review-gate (#6654)

CI-checket `review-gate` (`.github/workflows/review-gate.yml`, logik + tests i `scripts/review-gate.mjs`) erstatter CodeRabbit som review-krav i rule 35. Det læser PR'ens filer og labels via GitHub-API'et:

| Risiko | Hvornår | Krav ud over grøn CI |
|---|---|---|
| **Høj** | `backend/lib/engine/**`, `database/**`, motor i `backend/` (race, stage, finaliz, simulat, engine), træning/udvikling i `backend/` (train, develop, progression, potential, fatigue, injur, physiolog, dayForm … #8944), data i `backend/` (youth, academy, squad, aiTeam, starter, generator, sweep, seed, backfill, repair, cleanup, reset, retire, import … #8944), penge/økonomi i `backend/` (economy, finance, salary, wage, prize, sponsor, balance, transfer, contract, price, auction, facility …), betaling/abonnement (billing, checkout, subscription, entitlement, alunta …), webhooks, CORS/rate-limit (corsOrigin, rateLimiters), RPC-wrappere, cron/scheduler, `backend/routes/**` + `backend/api/**` + `server.js` + `*Handlers`, auth/sikkerhed (auth, authorize, token, rls, grant, admin, `frontend/src/lib/supabase.*` …), `.github/workflows/**` + CI-vagt-scripts (`scripts/ci/**`, `check-*`, `lint-*`, `audit-*`, `*-baseline.js` …), review-gaten selv (`scripts/review-gate.mjs`, `.coderabbit.yaml`, merge-køen), eller label `risk:high`/`security` | Codex-review uden uløste fund **+** Claude-review-markør uden blokerende fund |
| **Lav** | alt andet (tests er altid lav) | Codex-review uden uløste fund |

- **Codex:** reviewer automatisk når en PR åbnes eller markeres ready (ellers kommentér `@codex review`). Et fund er uløst til tråden er rettet og markeret *Resolve conversation*. **Undtagelse (ejer 27/10):** en tråd fra et *ældre* commit tæller ikke længere, når Codex har kvitteret rent ("Didn't find any major issues") på PR'ens HEAD **og** en uafhængig Claude-markør (`clean`/`notes`) gælder samme HEAD — så skal ingen klikke *Resolve* på rettede fund. Reviewet skal gælde PR'ens **aktuelle HEAD**: efter et push er det gamle review forældet, kommentér `@codex review` igen.
- **Claude-markør:** efter bølgens opus-reviewer eller `/code-review`: `node scripts/review-gate.mjs post-claude-review --pr N --verdict clean|notes|blocking`. Markøren bærer `sha=<HEAD>` og gælder kun det commit; efter et push skal der en ny. Seneste markør for HEAD fra ejer/collaborator gælder; `blocking` holder gaten rød.
- **CodeRabbit** er bonus: auto-review kun på højrisiko-stier (`.coderabbit.yaml`), aldrig et krav. Bølgernes CodeRabbit-CLI-runde er valgfri. **Dependabot** er undtaget (rule 35 c).
- **Genevaluering:** Codex-kommentarer, markører og reviews evaluerer gaten igen selv; et løst tråd-fund samles op inden for 30 min, eller straks med `node scripts/review-gate.mjs refresh --pr N` (= `gh workflow run review-gate.yml --ref main -f pr=N`). Lokalt uden at skrive status: `node scripts/review-gate.mjs evaluate --pr N`.
- **Tillid (#9055):** GitHub blokerer `pull_request_target` i offentlige repos fra 2/12-2026, så gaten kører på `workflow_run` efter `Review gate signal` (plus `issue_comment`, `schedule` og `workflow_dispatch` på main). Alle de events bruger mains YAML og script, og PR'ens kode checkes aldrig ud. Gaten skriver commit-statussen `review-gate` på PR'ens HEAD fra et job ved navn `review-gate PR#<N> <HEAD-sha>`. Tog og kø (`scripts/lib/pr-checks.mjs` → `readTrustedGateStatus`) godtager kun en grøn status skrevet af `github-actions[bot]`, hvis `target_url` er en kørsel af `review-gate.yml` med et af de events, og hvis den kørsel har et grønt job med præcis det navn. Et job med samme navn i en PR-styret workflow kan ikke efterligne gaten. Rød og afventende status blokerer uden bevis.
- **Merge-køen (#8944):** `scripts/merge-queue.ps1` kræver både en grøn, efterprøvet `review-gate`-status på HEAD **og** en grøn live-evaluering på det pinnede HEAD (`node scripts/review-gate.mjs merge-check --pr N --head <sha>`), i planen, i frisk-tjekket og lige før merget. Rød = SKIP med gatens egen begrundelse (fx "3 uløst(e) P0/P1-fund fra Codex"). Tests: `scripts/merge-queue-review-gate.test.mjs`.
- **Branch protection (ejerens sikkerhedsindstilling, Claude ændrer den ikke; ejer 30/11, #8944 punkt 1):** i dag merger både merge-køen og `auto-merge.yml` med `--admin`, og `enforce_admins` er slået fra, så GitHub håndhæver hverken required checks eller review-gaten; det gør kun scriptene (begge evaluerer nu gaten live). Luk hullet i ÉN gemning: GitHub → repoet → **Settings** → **Branches** → reglen for `main` → **Edit** → (1) under **Require status checks to pass before merging** søg `review-gate` og vælg præcis den (ikke `review-gate-tests`, `review-gate-resolve` eller `review-gate PR#…`-jobbene); (2) under **Require a pull request before merging** fjern fluebenet i **Require review from Code Owners** og sæt **Required approvals** til 0 (ejeren kan ikke godkende egne PR'er; review-gaten erstatter kravet); (3) sæt flueben i **Do not allow bypassing the above settings**; **Save changes**. (2) og (3) skal i samme gemning, ellers kan ingen PR merges. Bagefter fjernes `--admin` fra merge-køen og `auto-merge.yml` i en opfølgnings-PR.

### Fejl der slap igennem (`escaped-defect`)

Når en bug i prod viser sig at være indført af en merget PR: sæt label `escaped-defect` på bug-issuet og skriv `Indført af: #<PR>` i body eller en kommentar (`gh label create escaped-defect --color B60205 --description "Bug indført af en merget PR (review-gate-opfølgning)"` første gang). Den 1. i hver måned skriver `review-gate.yml` en rapport i job summary: pr. reviewer (Codex, Claude, CodeRabbit) antal PR'er reviewet, fund postet og fejl der slap igennem på PR'er den reviewede. Manuelt: `node scripts/review-gate.mjs escaped-report --since 2026-10-01 --until 2026-10-31`.

## Sådan samarbejder vi via issues

### Åbne spørgsmål til ejeren (ejer 1/12, #8944)

Hvert åbent spørgsmål får labelen `needs-decision` på sit issue. Dirigenten viser listen dagligt og stiller spørgsmålene i dirigent-chatten, ét ad gangen. Ejeren skal aldrig ind på GitHub. Liste: `gh issue list --label needs-decision --state open`.

### Manus-dispatch uden copy-paste

Den anbefalede arbejdsgang er nu beskrevet i [`docs/AGENT_DISPATCH.md`](AGENT_DISPATCH.md). Kort fortalt skriver brugeren korte kommandoer som `Prepare #327`, `Dispatch #327`, `Review agent queue` eller `Block #328 pending #327`. Manus omsætter derefter beslutningen til GitHub issue-comments, labels og handoff, så Claude/Codex læser GitHub i stedet for lange videresendte chatbeskeder.

| Kommando | Effekt |
|---|---|
| `Prepare #N` | Manus skriver handoff-kommentar og labels, men trigger ikke agent. |
| `Dispatch #N` | Manus poster dispatch-kommentar. For Claude betyder det en `@claude` issue-comment, som trigger GitHub Action. |
| `Dispatch #N and ship` | Kun for lavrisiko-scope; Manus kan inkludere ship-keyword, så PR auto-merger når checks er grønne. |
| `Review agent queue` | Manus læser åbne issues/labels og anbefaler næste handling uden at brugeren skal samle status manuelt. |

### Du → Claude (du opretter issue)

1. Åbn https://github.com/NicolaiDolmer/CyclingZone/issues/new/choose
2. Vælg template: **Claude task**, **Claude investigation**, eller **Bug report**
3. Udfyld required-felter. Bugformen giver `player-report` + `needs-repro`; prod-evidens kræves før `claude:todo` (se kontrakten ovenfor). Øvrige skabeloner følger deres labels.
4. Næste session: bare sig "tjek mine issues" (eller jeg gør det selv ved start). **ELLER** når Lag 1 er live: skriv `@claude` direkte i issue-body, så starter Claude med det samme i cloud.

### Claude → Dig (jeg åbner issue)
- Når jeg opdager noget out-of-scope: opretter issue med `claude:todo` i stedet for at sidetracke nuværende arbejde
- Når jeg er blokeret af en beslutning du skal træffe: kommenterer på issue, sætter `claude:blocked`

### Spor der venter på en anden PR/issue (#9289 punkt 5, ejer 8/12)

Skriv ventetiden på sporets issue med nummeret lige efter venteordet: `afventer #N`, `venter på #N`, `blokeret af #N` eller `blocked by #N`. Kun det første nummer (og en liste som `#1, #2 og #3`) tæller; efter komma, parentes eller "se" læses ikke videre. Så finder [`blocker-notify.yml`](../.github/workflows/blocker-notify.yml) den: når #N merges eller lukkes, får sporet straks en kommentar (**Blokering løst:**). Hver 2. time fanger samme workflow spor, der har ventet over 1 time på noget, der allerede er sket, uden at nogen har skrevet siden (**Venter forgæves:**, liste i job-summary). Får sporet beskeden, fortsætter det eller skriver, hvad det stadig venter på. Beskeden kommer kun, når vente-omtalen er højst 3 dage gammel og er den seneste ikke-bot-kommentar om #N. Dirigent- og samle-issues, der nævner mange PR'er, udelukkes med label `dirigent` (eller `blocker-notify:skip`). Lukkes #N som andet end udført (ikke planlagt, dublet) eller en PR uden merge, hedder overskriften **Blokeringen er lukket, ikke løst:**. Manuel kørsel: `node scripts/blocker-notify.mjs --target N --dry-run` eller `--sweep --dry-run`.

## Label-state-maskine

| Label | Hvem sætter | Betydning |
|---|---|---|
| `needs-repro` | Bugform eller maintainer | Spillerklage uden bekræftende prod-evidens; investigation tilladt, intet build |
| `claude:todo` | Bruger eller Claude efter triage | Klar til pick-up; player-report kræver bekræftende prod-evidens |
| `claude:in-progress` | Claude | Aktiv arbejdssession |
| `claude:blocked` | Claude | Venter på input fra bruger (se nyeste comment) |
| `priority:high\|med\|low` | Bruger | Pick-rækkefølge |
| `type:bug\|feature\|refactor\|docs\|investigation` | Auto via template | Filtrering |

**Claude/Codex lukker selv (ejer 25/11)** med `completed`, når PR er merget, tændt og set virke i prod, med beviset (skærmbillede eller SQL) skrevet på issuet. Mangler noget, forbliver issuet åbent med præcis hvad der mangler. Ejeren får mandagslisten over lukkede issues. Ejeren kan stadig selv lukke. Issuet kan lukkes direkte fra `claude:todo`/`claude:in-progress`, eller via `claude:done` som mellem-state ("PR merged, afventer verifikation"). Begge mønstre er gyldige.

> **Note 2026-05-22 (revideret):** En audit 2026-05-18 markerede `claude:done` som deprecated (38/100 closed issues sprang step over), men faktisk opførsel post-audit viser fortsat ~60% brug af labelen. Den er derfor **valgfri, ikke deprecated** — AI sætter den efter PR-merge som signal til brugeren om at PR er klar til verifikation, men direct-close er også gyldigt. Claude lukker fortsat kun sine egne `not_planned`-issues (fx duplikater, scope-ændringer).

## Autonom close-policy (#627, fra 2026-05-29)

`github-housekeeping`-routinen kører **dagligt 05:00 UTC** og **lukker selv** de issues den kan verificere uafhængigt — du gennemgår ikke længere alt manuelt. Den arbejder efter en 3-tier tillidsmodel (fuld spec: [`.claude/skills/github-housekeeping/routine-prompt.md`](../.claude/skills/github-housekeeping/routine-prompt.md)):

| Tier | Hvad lukkes selv | Krav |
|---|---|---|
| **1** | Backend/docs/CI/security (uden `cat:user-feature`) | merged PR (`Refs/Closes #N`) + merge-commit på `main` + ≥24t + ingen forbidden label |
| **2** | `cat:user-feature` m. STRONG prod-evidens | Tier 1 + **uafhængigt maskin-match** (Vercel deployment READY / Supabase-query / Sentry resolved). Uden match → eskaleres |
| **3** | Alt usikkert | Eskaleres i daglig digest på #627 — du afgør |

**Forbidden zones (lukkes ALDRIG automatisk):** `needs-user-action`, `manual:user`, `needs-decision`, `manual-review`, `auto-close-veto`, `epic:*`, åbne `- [ ]`/`🟡`/`⚠️` i seneste comment, eller en "leveret"-PR der stadig er OPEN.

**Sikkerhedsnet:** Hver auto-close får en evidens-comment + label `auto-closed-by-routine` og lukkes med `state_reason=completed`. **Fejlede den?** Reopen issuet — næste kørsel opdager det (stateless `search_issues label:auto-closed-by-routine state:open`), sætter `auto-close-veto` (lukkes så aldrig automatisk igen) og rapporterer det i digesten. ≥3 reopens → circuit-breaker pauser Tier 2. Cap: max 20 closes/run. Alt er reversibelt (`gh issue reopen N`).

**Daglig digest:** comment på ledger-issue [#627](https://github.com/NicolaiDolmer/CyclingZone/issues/627) (auto-lukket / reopened / eskaleret / label-drift). Scan den om morgenen; håndtér kun Tier 3. Skip-create ved 0 actions.

## Branches og worktrees (ejer 7/11, #7834)

En branch lever kun, mens den har en åben PR. Undtagelser: rørt de seneste 48 timer (en lane arbejder), eller branchens issue er åbent, og arbejdet ligger ikke på main. Alt andet fjernes, men først efter en bundle i OneDrive, så intet ubrugt arbejde går tabt. GitHub sletter selv ved merge (`delete_branch_on_merge`). Lokalt: én worktree pr. aktiv lane; hver maskine rydder sine egne ved sessionsstart. Arkiv og genskabelse 7/11: OneDrive `private-handoffs/dolmerpc-lokalt-2026-11-07/LÆS-MIG.md`.

**Et worktree fjernes kun med `scripts/remove-worktree.ps1` eller `scripts/prune-merged-worktrees.ps1 -Execute` (#7837, ejer 7/11: intet arbejde må slettes).** Begge kalder `Remove-WorktreeSafely` (`scripts/lib/archive-worktree-unversioned.ps1`): links fjernes uden at blive fulgt, alt ikke-versioneret, også ignorerede filer, arkiveres og verificeres i OneDrive `private-recovery/worktree-archive/<dato>/`, og først derefter fjernes worktreet. Fejler et trin, bliver worktreet stående. En bundle dækker kun commits, og `git status` viser ikke ignorerede filer, så en bundle alene er aldrig nok. Rå `git worktree remove`, `rm -rf`, `Remove-Item -Recurse` og `rmSync` mod worktrees, OneDrive eller de delte caches blokeres af `scripts/hooks/block-unsafe-delete.sh`, også inde i et ad hoc-script. Transcripts i `~/.claude/projects/` slettes aldrig. Hændelsen: `.claude/learnings/2026-11-07-worktree-oprydning-slettede-arbejde.md`.

## Til dørs: 8 krav pr. issue (#7336)

Færdig = spilleren har det: **1** bygget, **2** merget, **3** tændt, **4** synligt, **5** gammelt væk, **6** Hjælp, **7** patch note, **8** verificeret i prod. [`scripts/til-doers-check.mjs`](../scripts/til-doers-check.mjs) holder én kommentar pr. issue (`<!-- til-doers:v1 -->`) med status `ok`/`na`/`mangler` og udfylder 1, 2, 3, 4, 6 og 7 selv (PR/main-commit, `FEATURE_REGISTRY.yml`, `help.json`, patch note-refs). Resten markerer en collaborator i en kommentar, én linje pr. krav: `Til dørs: 5 ok <evidens>` eller `Til dørs: 4 na <begrundelse>` (na uden tekst tæller ikke, seneste linje vinder). Når alle 8 er ok/na, lukkes issuet som completed, dog aldrig ved `needs-decision`/`auto-close-veto`, et brand-issue uden krav 8 = ok, eller et genåbnet issue uden ny markering. Mandagsrapport på #7336: `claude:done` ældre end 7 dage. Lokalt er alt dry-run: `node scripts/til-doers-check.mjs --issue N`.

**Internt arbejde lukker selv (#7827):** har et `claude:done`-issue ingen åben PR, og har alle dets mergede PR'er kun rørt interne stier (`scripts/`, `.github/`, `.claude/`, `docs/`, `pr-screens/`, rod-`.md`, tests og `backend/scripts/dev/`, samt admin-fladerne `frontend/src/components/admin/`, `frontend/src/pages/admin*`/`Admin*`, `backend/routes/admin*` og måleskrankerne `frontend/bundle-budget.json` og `frontend/typecheck-baseline.json`, som kun ejeren ser, #8264), sætter scriptet selv krav 3-7 til `na`. Krav 8 bliver `ok`, når merge-køen har skrevet `Verificeret:` for issuets seneste PR. Listen er en positivliste, så en ukendt sti holder issuet åbent. En menneskelig markering vinder altid: skal et internt issue vente på en konkret hændelse, så skriv `Til dørs: 8 mangler <hvad der skal ses>`. Epics og issues uden `claude:done` røres ikke, og et brand-issue kræver stadig en menneskelig krav 8. Issue-flowet (åbne, oprettet og lukket på 7 dage, færdige men åbne) vises ved sessionsstart af `scripts/hooks/session-issue-flow.sh`.

**Forsinket auto-bevis (#7585):** en PR kan i sin body erklære et bevis (kodeblok `til-doers-proof`, se [`scripts/lib/til-doers-proof.mjs`](../scripts/lib/til-doers-proof.mjs)). Er et erklæret bevis ikke lagt som auto-bevis-kommentar på det åbne issue 24 timer efter merge, påminder [`scripts/til-doers-overdue.mjs`](../scripts/til-doers-overdue.mjs) med én kommentar på #7632 (`## Auto-bevis forsinket`, skjult markør pr. PR og issue, så et par kun rapporteres én gang). Den skelner "ikke kørt" (deklaration uden bevis, alarmen) fra "ingen deklaration" (kun en optælling, aldrig en alarm), ignorerer lukkede issues og vurderer hver PR for sig. Kommentaren er aldrig i `Til dørs:`-format og kan hverken markere eller lukke noget. Scriptet er dry-run som standard (`--apply` skriver), exit er altid 0, og det er et signal, aldrig en gate: dagligt sweep i `til-doers.yml` (fail-soft trin). Selve auto-beviset startes af `scripts/merge-queue.ps1`: efter close-out kører køen løsrevet og fail-soft `node scripts/til-doers-proof.mjs run --pr <togets PR'er> --dry-run` (dry-run den første uge; `--apply` er et separat ejer-skridt). Overdue-scriptet kobles ikke på køen.

## Priority-hygiejne (#5155, ejer-regel 11/9)

`priority:high` er "tag først" — men uden håndhævelse hober den sig op som stille støj. Ejer-regel 11/9 (#5155): en `priority:high`-issue kræver en synlig handling (en PR, en kommentar med næste skridt, eller en eksplicit ejer-beslutning) inden **14 dage**, ellers nedjusteres den til `priority:med` med en kommentar om hvorfor. Målt 11/9: 53 af 175 `priority:high`-issues (30 %) havde ikke haft aktivitet i 14+ dage (`docs/audits/2026-09-11-github-audit.md`, afsnit 4).

**Håndhævelse:** [`scripts/priority-hygiene.mjs`](../scripts/priority-hygiene.mjs) (via `gh` CLI, ingen tokens i koden) + [`.github/workflows/priority-hygiene.yml`](../.github/workflows/priority-hygiene.yml), som kører **hver mandag 07:00 UTC** som `--dry-run` og poster resultatet som job-summary + kommentar på [#5155](https://github.com/NicolaiDolmer/CyclingZone/issues/5155). Kun et eksplicit `workflow_dispatch` med `execute=true` nedjusterer og kommenterer for rigtigt — cron-kørslen rører aldrig labels, og Claude kører aldrig `--execute` selv; ejeren ser dry-run-listen og siger go.

**"Sidste aktivitet"** er ikke bare issuets `updatedAt`: scriptet scanner også issuets timeline for kommentarer, label-ændringer, og — vigtigst — **"linked PR-aktivitet"**: hvis en linket PR selv har fået nyt liv (commit, kommentar, merge) uden at kommentere på issuet, tæller PR'ens egen `updated_at` som aktivitet på issuet.

**Epic-undtagelse:** issues med label `epic` eller `epic:*` nedjusteres ALDRIG automatisk, men rapporteres separat hvis de ikke har et åbent child-issue med aktivitet inden for grænsen (native GitHub sub-issues, med fallback til tekst-søgning efter `#<nummer>`-omtaler — begge best-effort, se scriptets header). Bemærk: issues hvis TITEL starter med `[Epic]` men som IKKE har `epic:*`-labelen (fx historiske issues fra før label-konventionen) tælles IKKE som epics af dette script og kan blive nedjusteret som alle andre — det matcher hvordan `docs/audits/2026-09-11-github-audit.md` afsnit 4a selv anbefalede at nedjustere flere af dem.

**Integration med `github-housekeeping`:** denne skill rører IKKE `priority:high`/`priority:med`-nedjustering i dag. Næste gang skillen opdateres bør den kalde `node scripts/priority-hygiene.mjs --dry-run` som en del af sin daglige gennemgang i stedet for at duplikere logikken — se `.claude/skills/github-housekeeping/routine-prompt.md`.

**Grænsen** er en flag (`--days`, default 14), ikke hardcoded — juster ved behov uden kodeændring.

**Gotcha (fundet under 11/9-verifikationen, PR #5175):** GitHub auto-linker ethvert bart `#N` i en PR-body, kommentar eller commit — også når det bare optræder i en rapport-tabel. Det opretter en ægte "cross-referenced"-event, og fordi PR'en/kommentaren er frisk, ser issue N pludselig "linket PR-aktivt" ud — scriptets eget output ville forurene sit eget signal. Derfor render `formatReport()` altid issue-numre i backticks (`` `#N` ``, aldrig bart `#N`) — GitHub autolinker ikke inde i code spans. Samme regel bør følges i enhver fremtidig PR-body eller kommentar der lister issue-numre fra dette script.

## Roadmap-flip og drift (roadmap-hub, #6152)
- PR der lukker et issue: kør `node scripts/roadmap-flip.mjs --issue N` (dry-run, via `infisical run`). Et fund skrives i go-kortet som "flytter roadmap-punktet X til Done", så ejerens "merge" dækker flyttet. `--apply` køres efter merge, og først når funktionen er live for alle (ikke beta).
- `node scripts/roadmap-drift.mjs` (read-only) køres ved §Aften og i mandagens styring; fund rettes samme dag eller står i go-kortet. Rapporten viser også beta-drift (punkt ude af takt med sin kontakt, fordi triggeren springer låste rækker over), og `--resync` retter den via `roadmap_resync_flags()`.
- Ved hver ændring spillerne kan se skriver Claude et færdigt roadbook-opslag på engelsk, som ejeren selv poster (intet postes automatisk).

## Commit/PR-konvention
- Commit-besked nævner issue: `Fix: gæld vises i Min aktivitet (#42)`
- PR-body har `Refs #42` — brugeren lukker selv issuet efter manuel verifikation
- En PR = ét issue (med mindre flere er klart koblede — så `Closes #42, closes #43`)

## Skærmbilleds-snapshots: label `opdater snapshots` (#8348)
- Pixel-baselines (`toHaveScreenshot`) er `*-linux.png`, lavet og sammenlignet KUN i den låste Playwright-container (image pinnet på digest i `playwright-smoke.yml` og `update-snapshots.yml`). Lokalt og i cloud-sessioner springes snapshot-sammenligningen over; resten af hver test kører.
- Forny: sæt labelen `opdater snapshots` på PR'en. CI fornyer baselines i containeren, committer kun `frontend/tests/e2e/*-snapshots/*-linux.png` til PR'ens egen branch (aldrig forks), fjerner labelen og kommenterer resultatet. Kig billederne igennem før merge.
- Bump af `@playwright/test`: ret image-tag + digest i begge workflows og forny med labelen; `frontend/tests/e2e/snapshot-baseline.test.ts` fejler indtil de passer sammen.
- Chromium-projekterne starter med `--font-render-hinting=none` (`playwright.config.js`). Uden flaget runder headless Chromium på Linux tegnbredder til hele pixels, så tekst bliver bredere end på Windows, Android og i WebKit og kan bryde over flere linjer kun i containeren. Vagten står i `snapshot-baseline.test.ts`.

## Session-start (Claude)
Per `CLAUDE.md` "Start (eksplicit)" trin 2: Claude tjekker `gh issue list --label "claude:todo" --state open --repo NicolaiDolmer/CyclingZone` ved session-start og foreslår at tage den top-prioriterede hvis brugeren ikke selv peger på en konkret opgave.

## Cheatsheet
```bash
# Liste åbne todo-issues

gh issue list --label "claude:todo" --state open

# Læs et specifikt issue + comments
gh issue view 42 --comments

# Kommentér
gh issue comment 42 --body "..."

# Luk
gh issue close 42 --reason completed

# Trigger Claude i cloud (efter Lag 1)
# Skriv blot "@claude implementer X" i issue/PR-comment via browser eller mobil GitHub-app
```

## Mobile-first ship-loop (Lag 5 — LIVE 2026-05-08)

> **Status:** Verificeret end-to-end via demo-PR 2026-05-08. `deploy-verify` workflow kørte med `success` på første push — Vercel + Railway + smoke-test alle grønne.

**Mål:** Trigge en ændring fra mobilen og få den LIVE uden at åbne PC'en — uden manuel merge-klik.

### Sådan virker det

| Trigger | Effekt |
|---|---|
| `@claude implementer X **og ship**` | Claude opretter PR + tilføjer `auto-merge` label → PR auto-merger så snart CI grøn |
| `@claude implementer X` (uden ship-keyword) | Claude opretter PR; manuel merge påkrævet (safety-net for natlige autonome runs) |
| Tilføj `auto-merge` label til en eksisterende PR | PR sættes i auto-merge-kø — virker fra mobil GitHub-app (2 tryk) |
| Dependabot patch/minor PR | Merges af merge-toget (`scripts/merge-autotrain.mjs`, #9373), se "Dependabot via toget" ovenfor |
| Dependabot major | Ignoreres; issue oprettes af dependabot-major-issues.yml (#9374). Findes der alligevel en major-PR (fx en sikkerhedsrettelse), merger toget den aldrig uden ejerens merge-markør |

**Ship-keywords der trigger auto-merge** (case-insensitive, parsed af Claude-action fra issue/comment-body):
- ` ship` (med space foran, så det ikke matcher "shipper" osv.)
- `--ship`
- `send live`
- `auto-merge`
- `merge når grøn` / `merge naar groen`

### Workflows involveret

- `.github/workflows/claude.yml` — Claude-action; parser ship-keyword og tilføjer label efter PR-creation
- `.github/workflows/auto-merge.yml` — lytter på `pull_request: labeled` for `auto-merge`-label, stopper high-risk labels, venter på required checks + advisory AI-review, squash-merger og trigger deploy-verify
- `.github/workflows/dependency-review.yml` — blokerer PRs der introducerer high+ dependency vulnerabilities
- `.github/workflows/playwright-smoke.yml` — PR-check for frontendændringer; kører mocket Playwright smoke + desktop/mobile screenshot-baselines uden live secrets
- `.github/workflows/deploy-verify.yml` — efter merge til main, venter på Vercel + Railway deploy og upserter én verified/failed/pending-comment pr. SHA. Pending er en afsluttet observation, aldrig release-verifikation; smoke og succesmelding kræver færdige deployments. Merge-koeen genkoerer samme run, venter paa en hoejere attempt og kræver gennemfoert smoke i den aktuelle SHA/attempt før næste merge (#6228). Siden #6859 er workflowet delt i jobs (release / release-checks / report); køen venter kun på release-jobbet. Cron-beviset kører siden #7582 i `cron-proof.yml`.

### Sikkerheds-net

Auto-merge fjerner IKKE de reelle gates — required status checks (`backend-tests` + `frontend-build`), `frontend-smoke` (fuld Playwright-suite) og advisory AI-review skal stadig være grønne, og high-risk-labels (`risk:med`, `risk:high`, `security`, `needs-decision`, `manual-review`) stopper mergen — FØR selve merge-skridtet køres. Det ENESTE branch protection-krav der bypasses ved merge-skridtet er `require_code_owner_reviews`, fordi det krav strukturelt aldrig kan opfyldes på en PR under ejerens egen konto (se "Auto-merge fra mobilen" herunder for hvorfor). Auto-merge er essentielt en **conditional merge-queue**: PR parker sig selv indtil betingelser opfyldt, og merger så via ejerens egen PAT — ikke en anonym bypass.

Hvis CI fejler: PR forbliver åben, ingen merge sker, du får besked via GitHub-notifikation. Hvis prod-smoke-test fejler efter merge: `deploy-verify.yml` poster ❌-comment på den merged PR — du ved live er broken og kan rulle tilbage manuelt.

Et deploy der stadig bygger, bliver pending efter observationens ventetid, ikke
meldt fejlet. Koens samlede deploy-ventetid er afgrænset; ved udløb stopper den
med AFVENTER/exit 75 og ingen næste merge. Workflow-success alene er ikke
verificeret: koen læser GitHubs aktuelle run/attempt/job- og smoke-metadata.
Manglende eller modstridende metadata stopper fail-closed. Ingen auto-genkoersel
af en faktisk deployment-/probe-fejl.

### Auto-merge fra mobilen (PAT-setup, rettet #4404 5/9)

**Hvorfor en PAT er nødvendig:** branch protection på `main` kræver `require_code_owner_reviews`. CODEOWNER er ejeren selv, og GitHub tillader aldrig at man godkender sin egen PR — så kravet kan strukturelt aldrig opfyldes ad normal vej, uanset hvor grøn CI er. Eneste vej til main er `--admin`, som kun virker med et token der har ejerens egen admin-rettigheder på repoet. `secrets.GITHUB_TOKEN` (den automatiske Actions-token) har ikke det — derfor bruges en **personal access token under ejerens egen konto**, gemt som repo-secret `AUTO_MERGE_PAT`, og KUN til selve merge-kaldet i `auto-merge.yml`. En merge via labelen tæller dermed som ejerens egen handling — ikke en tredje merge-identitet, og ikke noget venner-med-skriveadgang kan trigge (actor-guarden i `auto-merge.yml` tjekker stadig `github.event.sender.login == 'NicolaiDolmer'`).

**Sådan opretter du PAT'en (én gang, udløber hver 90. dag):**
1. GitHub → klik dit profilbillede → **Settings**
2. Venstre menu, helt nederst → **Developer settings**
3. **Personal access tokens** → **Tokens (classic)** → **Generate new token (classic)**
4. Scope: kun `repo` (fuld repo-adgang — nødvendigt for `--admin`-merge). Udløb: **90 dage**
5. Kopiér token-værdien (vises kun én gang)
6. Repo → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**
7. Navn: `AUTO_MERGE_PAT`, værdi: den kopierede token → **Add secret**
7b. (Udgået med #9373: Dependabot-secret'en `AUTO_MERGE_PAT` blev kun brugt af det fjernede `dependabot-auto-merge.yml`; Dependabot-PR'er merges nu af merge-toget på PC1 med ejerens egen `gh`-login, så Dependabot-kopien bruges ikke længere.)
8. Sæt en kalender-reminder til fornyelse hver 90. dag — udløbet PAT fejler synligt (guard-skridtet i workflowet tjekker `AUTO_MERGE_PAT` er sat, men opdager ikke en udløbet værdi før selve merge-kaldet fejler)

**Sådan bruges labelen fra telefonen:** åbn PR'en i GitHub-mobilappen → Labels → tilføj `auto-merge` (2 tryk). Workflowet gør resten — venter på required checks + frontend-smoke + advisory review, squash-merger, trigger deploy-verify.

**Hvad stopper den:**
- `risk:med`, `risk:high`, `security`, `needs-decision` eller `manual-review` label → labelen fjernes automatisk igen + kommentar
- PR i draft → merge-skridtet fejler
- Rød required check, rød frontend-smoke, eller rød advisory AI-review (uden `skip-ai-review`) → stopper før merge, labelen fjernes
- `AUTO_MERGE_PAT` mangler eller er udløbet som repo-secret → guard-skridtet fejler tydeligt med besked på PR'en

### Mobile workflow eksempel

1. Du sidder på toilettet, ser en bug-report i Discord
2. Mobil GitHub-app: opret issue eller åben eksisterende
3. Comment: `@claude fix dette og ship`
4. Luk telefonen
5. ~5-15 min senere: notifikation fra GitHub: "Deploy verificeret LIVE for #N"
6. Hvis ❌: åben mobilen og se hvad der gik galt; rul tilbage via revert-PR (også fra mobil)

### Hvornår SKAL du IKKE bruge ship-keyword

- **Større refaktoreringer** der påvirker delt runtime — kør CI lokalt først eller manuel review
- **Migrations** der ændrer DB-skema — verificer migration-ordre og rollback-plan først. Post-merge applier Claude selv SQL under #2642-rammerne (merged+idempotent → apply → read-only-verify; destruktive klasser fortsat ejer-gated) — fuld tekst i `AGENTS.md` hard rule 9
- **Kontrakt-ændringer** mellem frontend/backend — skal koordineres
- **Nat / autonome opgaver** når du sover — eksisterende manuel-merge-pattern fra `feedback_24_7_automation` er bevidst safety-net

## Cross-PC notes
- `docs/GITHUB_WORKFLOW.md` (denne fil) er git-tracked — synkroniser via `git pull`
- `.claude/settings.json` er committed — MCP perms følger med automatisk
- På anden PC ved session-start: `git fetch --prune` for at rydde døde branches og se nye
- gh CLI auth er per-PC — kør `gh auth login` første gang

## Lag 7 — Dependabot + CodeQL

### Hvad kører og hvornår

**Dependabot** (`.github/dependabot.yml`) — opretter automatisk PRs for forældede afhængigheder:
- `npm` i `/` (rod), `/backend`, `/frontend` og `/marketing` samt `github-actions` i `/` — månedligt (#9374), én grupperet minor/patch-PR pr. område
- Major-spring ignoreres af Dependabot (`dependency-name: "*"`, semver-major). `.github/workflows/dependabot-major-issues.yml` opretter ét issue pr. pakke+major den 1. i måneden til en dagsession. Hver mandag køres kun sikkerhedsdelen; en ny advisory giver et nyt issue, også når det gamle er lukket. Sikkerhedsopdateringer har egen sti og er ikke bundet til månedsplanen (se PR #9377 om major-ignore-forbeholdet).

**Dependency Review** (`.github/workflows/dependency-review.yml`) — PR-gate:
- Kører på alle PRs
- Fejler hvis PR'en introducerer high+ vulnerabilities i dependency diff

**CodeQL** (`.github/workflows/codeql.yml`) — statisk sikkerhedsanalyse:
- Kører på hvert push til `main` og ugentligt (mandag 04:00 UTC); uploader til Code scanning (kun dette job har `security-events: write`)
- Sprog: `javascript-typescript` (backend og frontend), `actions` og `python`
- **PR'er mod `main` (#9079):** analyseres uden upload og med kun læseadgang, så det virker for Dependabot og forks. Kun sprog hvis filer er ændret (`javascript-typescript` altid); kladder springes over. Samlejobbet **`CodeQL PR gate`** rapporterer altid (også på docs-PR'er) og fejler kun ved NYE high/critical-fund (security-severity ≥ 7). "Nyt" = findes ikke i base, hvor base er merge-commit'ens første forælder. Står alle fund allerede som åbne/afviste alarmer på main (samme regel, fil og linje, uden `fixed_at`), springes base-analysen over.
- **Tre dele (#8505):** på PR'er køres `javascript-typescript` i tre samtidige job (`.github/codeql/pr-javascript-{a,b,c}.yml`). Del a og c tager hver sit mønster af regler, del b alle andre, så en ny regel altid lander i præcis én del. Gaten kræver en fund-fil fra alle tre. Main og den ugentlige kørsel er stadig samlet.
- **Varighed og status:** kode-PR ca. 11 min (målt 28/12 på #9982: 10,7 min, længste del 8,5; før 13,8 i median); ren docs-PR ca. 1½ min (#9525: ingen analyse, gaten grøn efter 1 min 18 s). `CodeQL PR gate` bliver påkrævet på `main`, når beviset er samlet (docs-, kode- og Dependabot-PR; tabel på #9079).

#### Falske positiver i PR-gaten (forslag, ikke bygget — afventer ejer-svar, #9079)

- **Hvem afgør:** ejeren. Claude/Codex må foreslå en undtagelse med begrundelse, men aldrig selv godkende den, og en PR med ny undtagelse må ikke merges automatisk.
- **Mindste sikre løsning:** en fil `.github/codeql/pr-gate-exceptions.json`, som gaten læser. Hver undtagelse = præcis `ruleId` + sti + linjens tekst (samme nøgle som gaten bruger), begrundelse, issue-nr., godkendt af og udløbsdato. Den er synlig i PR-diffen, gælder kun det ene fund og udløber af sig selv. Ingen brede mønstre (hel regel eller hel mappe).
- **Indtil da:** fejler gaten på et falsk fund, stopper PR'en, og ejeren afgør sagen. Gaten slås ikke fra, og fundet afvises ikke i GitHub for at få den grøn: en afvisning på main skjuler også fremtidige fund på samme linje.
- **Kendt udløser:** når en fil omdøbes eller flyttes, skifter stien i nøglen. Gamle fund i filen tæller derfor som nye, også når koden er uændret. Det samme gælder, hvis linjens tekst ændres. Det er en forventet falsk positiv og håndteres efter samme procedure.

### Security settings

Kan verificeres med:

```powershell
pwsh -File scripts/agent-doctor.ps1
```

Kan forsøges aktiveret via API med:

```powershell
pwsh -File scripts/enable-github-security.ps1
```

Målstatus: Dependabot security updates, secret scanning og push protection enabled. Hvis GitHub-planen ikke tillader en setting, skal doctoren vise warning fremfor at blokere produktarbejde.

### Når Dependabot åbner en PR

1. Tjek at CI (lint + build + tests) er grøn på PR'en
2. Review ændringslog for den pågældende pakke for breaking changes
3. Merge direkte hvis minor/patch og CI er grøn
4. Koordinér med Claude ved major version bumps der kræver kodeændringer
5. **Luk aldrig en major-PR med `@dependabot ignore`.** Det gemmer afvisningen i Dependabot og glemmes. Er majoren ikke klar nu, opret et issue med årsagen (hvad blokerer, hvad skal til) og luk PR'en med henvisning til issuet. `scripts/agent-doctor.ps1` advarer (`major-behind`) om direkte afhængigheder der er en major bagud.

### Når CodeQL finder et alert

1. Gå til **Security → Code scanning alerts** på GitHub
2. Vurdér severity (Critical/High skal fixes hurtigt; Medium/Low kan issues-tracktes)
3. Opret et issue med `type:bug` + `priority:high` label og vedhæft CodeQL-alert-linket
4. Claude tager issuet op i næste session

### Sådan deaktiveres midlertidigt

- **Dependabot:** kommenter den relevante sektion i `.github/dependabot.yml` ud
- **CodeQL schedule:** fjern `schedule:`-blokken i `.github/workflows/codeql.yml` (behold `push:`-triggeren)
- **CodeQL helt:** slet `.github/workflows/codeql.yml` (nemt at gendanne via git)
