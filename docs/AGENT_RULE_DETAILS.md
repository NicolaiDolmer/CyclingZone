# Agentregler: detaljer og begrundelser

Bindende uddybning af [AGENTS.md](../AGENTS.md), flyttet 18/10/2026 (Refs #605). Læs kun den relevante regel ved behov. AGENTS.md er indgangen; detaljerne lemper ingen gates. Ved sessionsspecifikke mandater gælder ejerens seneste besked.

## Hard rules

> **Håndhævelse:** 🔒 = mekanisk håndhævet (hook/CI — kan ikke glemmes). ✍️ = honor-system (prosa; afhænger af disciplin — disse er dem der drifter, hold dem korte).
> Pr. regel nedenfor: 1 ✍️ · 2 ✍️ · 3 ✍️ · 4 ✍️ · 5 ✍️ (patch-notes-dækning; secret-/versions-vagter: se [bevisregister](GUARD_INVENTORY.md)) · 6 ✍️ · 7 ✍️ (auto-push hook hvis installeret) · 8 ✍️ · 9 ✍️ (idempotens-delen 🔒 via migration-idempotency-CI) · 10-13 + 15 ✍️ (orkestrering) · 14 🔒 (worktree-isolation, [#3367](https://github.com/NicolaiDolmer/CyclingZone/issues/3367)) · 16 🔒 (nightly `clock-drift-test-check.yml`, detektor på frontend + backend, ikke pr.-PR-gate) · 18 🔒 (`scripts/guard-commit-branch.sh`, blokerende) · 19-23 ✍️ (kvalitetsproces-regler, ejer-godkendt 18/8 pr. [#3661](https://github.com/NicolaiDolmer/CyclingZone/issues/3661)) · 31-32 ✍️ (build-konventioner, [#4329](https://github.com/NicolaiDolmer/CyclingZone/issues/4329)).

<a id="regel-1"></a>

1. **Repo-root verification:** Brug kun den aktuelle bekræftede repo-root fra `git rev-parse --show-toplevel`. Aldrig andre lokale kopier, sync-kopier eller zip-udpakninger. Hvis repo-root ikke matcher den workspace-mappe brugeren aktuelt har angivet → stop og bed om realignment.

<a id="regel-2"></a>

2. **Delt context er GitHub/OneDrive — aldrig lokal-only.** Varig projekt-state, handoff, beslutninger, næste skridt og læringer skal ligge i GitHub (issues, `docs/NOW.md`, `docs/slices/`, repo-docs) eller i OneDrive-context-hardlinks. Lokale agent-filer (`.codex.local/SESSION_CONTEXT.md`, Claude transcripts, Codex memories, tool caches) er kun regenererbare caches/pointers og må aldrig være eneste sted et fremskridt findes. Hvis du opdager lokal-only context, migrér den til GitHub/OneDrive før session-slut.

<a id="regel-3"></a>

3. **Verificér runtime FØR du listet noget som TODO/bug/mangler.** Dokumenter (Noter-til-spiller.txt, gamle session-notater, brugerens hukommelse) kan være måneder forældede mens koden er rettet. Grep mindst én relevant fil eller tjek `git log --grep=<keyword>` før du committer påstanden til en plan. Markér eksplicit "❓ ikke runtime-verificeret" på antagede status-stempler. Etableret 2026-05-04 efter Noter-fil-stale-incidenten.

<a id="regel-4"></a>

4. **Undersøg teknisk tvivl; spørg ved en beslutningsgrænse** (ejer 29/9). Træf reversible tekniske valg inden for godkendt scope efter opslag/test. Spørg ved uafklaret spilleroplevelse, balance, prioritet eller manglende mandat; med bevis, anbefaling og konsekvens. Genbrug givne godkendelser. Hovedsessionen følger leverancen til verificeret afslutning, jf. [Codex-workflow](CODEX_WORKFLOWS.md); øvrige ejer-gates består.

<a id="regel-5"></a>

5. **Patch notes er obligatoriske ved enhver brugerrettet ændring.** Opdatér `frontend/src/pages/PatchNotesPage.jsx` ELLER skriv eksplicit hvorfor det ikke er nødvendigt. Bølge-PR'er samler patch noten ved close-out (PR-body siger det); det er ikke et review-fund. Git-hooks er aktive efter installation: pre-commit scanner secrets, pre-push scanner secret-stier/diffs og PatchNotes-versioner. Versionskontrol beviser ikke patch-notes-dækning. Lokalt secret-lag positivt bevist 9/9; CI og øvrige vagter har separat bevisstatus i `docs/GUARD_INVENTORY.md`.

<a id="regel-6"></a>

6. **Slice close-out kræver:**
   - `docs/NOW.md` opdateret + relevante GitHub-issues lukket eller opdateret med status (`gh issue comment N --body "..."` / `gh issue close N --reason completed`)
   - `docs/FEATURE_REGISTRY.yml` afstemt (FEATURE_STATUS.md genereres: `node scripts/generate-feature-status.mjs`)
   - PatchNotesPage opdateret
   - Postmortem-entry i `.claude/learnings/` hvis slice fiksede en bug (loop C)
   - Doc-drift sweep: grep for nye env vars, deploy-targets, route-navne, tabel-navne mod `ARCHITECTURE.md` og åbne issues

<a id="regel-7"></a>

7. **Auto-push efter commit:** Push til GitHub automatisk efter hvert commit (Vercel deployer kun ved push).

<a id="regel-8"></a>

8. **OneDrive-context hardlinks (siden 2026-05-07, scope reduceret 2026-05-12 per #327):** Memory og `.codex.local/SUPABASEPC_SETUP.md` + `docs/HOOKS.md`.

<a id="regel-9"></a>

9. **SQL/migrations-mandat (ejer 18/7, [#2642](https://github.com/NicolaiDolmer/CyclingZone/issues/2642)) — afløser "ejer applier"-reglen:** Claude kører selv SQL/migrationer mod prod (`apply_migration`/`execute_sql`) under faste rammer (merge-før-apply, idempotens, post-apply-verifikation; destruktivt fortsat ejer-gated). Fuld tekst: [`docs/AI_OPS_REFERENCE.md#sql-migrations-mandat-detaljer`](AI_OPS_REFERENCE.md#sql-migrations-mandat-detaljer).

### Orkestrering af parallelle agenter (ejer-godkendt 2026-08-05)

Gælder når en session kører flere agenter/spor ad gangen (natbølger, dagbølger, fleets).

> **Hændelserne bag reglerne 10-30 står i [`docs/NIGHT_WAVE_RUNBOOK.md`](NIGHT_WAVE_RUNBOOK.md) under "Hændelserne bag hard rules 10-30".** De blev flyttet dertil 31/8 ([#4502](https://github.com/NicolaiDolmer/CyclingZone/issues/4502)) fordi denne fil brød sit token-loft. **Reglen uden hændelsen bliver til prosa der drifter** — læs dem når du skal forstå hvorfor en regel er skarp, eller når du overvejer at bøje den. Reglerne selv er låst af `agents-md-required-rules` i `scripts/check-agent-token-hygiene.ps1`: en fremtidig trim kan ikke købe tokens ved at slette et krav.

<a id="regel-10"></a>

10. **Enhver agent har en terminal-tilstand du har SET.** En agent er ikke færdig fordi dens arbejde er reddet — den er færdig når du har set den stoppe. Redning af et spor SKAL afsluttes med `TaskStop`.

<a id="regel-11"></a>

11. **Påstande om systemtilstand kræver en positiv observation.** "Jeg fandt ingen" er ikke "der er ingen". Brug det værktøj der ser den tilstand du udtaler dig om, og sig hvilket.

<a id="regel-12"></a>

12. **PR-loftet er fjernet (ejer-beslutning 22/9, variant B, #5510).** Bremsen på igangværende arbejde er lanerne (pr. maskine) og verifikations-semaforen (2), ikke et antal åbne PR'er.

<a id="regel-13"></a>

13. **Ingen påstand uden en måling. Issue-tal ældre end en uge GENMÅLES, de citeres ikke.**

<a id="regel-14"></a>

14. **Isolation er infrastruktur, ikke disciplin.** Et spor må ikke kunne ødelægge et andet ved et uheld. **Lukket 5/8 ([#3367](https://github.com/NicolaiDolmer/CyclingZone/issues/3367)):** worktrees junctioner nu til en lockfile-hashet cache i `%LOCALAPPDATA%`, ikke til hoved-checkoutet — der findes ingen sti fra et worktree ind i mains `node_modules`. `preflight-night-wave.ps1` advarer hvis en legacy-junction alligevel dukker op. _Delt `node_modules` ramte 4 af 20 spor og kostede verifikations-dækning på en sikkerheds-PR. `npm ci` gennem en junction tømte hoved-checkoutets install midt i bølgen._

<a id="regel-15"></a>

15. **Mennesket beslutter, AI'en fremskaffer beviset.** Bed aldrig om godkendelse af et gæt — mål først, præsentér så.

<a id="regel-16"></a>

16. **En test må aldrig læse vægur-tiden.** Injicér altid et eksplicit `now`/`today` til produktionskoden i stedet for at stole på en `now = new Date()`-default. Nightly `clock-drift-test-check.yml` kører **både frontend- og backend-testene** med klokken skubbet 6 måneder frem og fanger drift ([#3385](https://github.com/NicolaiDolmer/CyclingZone/issues/3385): main blev rød uden en commit, fordi en fast test-konstant passerede vægur-tiden). Detektoren var frontend-only indtil 25/8, hvor præcis samme klasse ramte backend uset ([#4222](https://github.com/NicolaiDolmer/CyclingZone/issues/4222): en hardkodet `firstRaceDate` lod `resolveCalendarFrom` falde tilbage på vægur-tiden og gjorde 6 tests røde på selve datoen).

<a id="regel-17"></a>

17. **Offentlighedspolitik for balance-tal (ejer-godkendt 6/8, jf. [#3436](https://github.com/NicolaiDolmer/CyclingZone/issues/3436)).** Repoet er offentligt. Kvalitativ omtale af mekanikker er OK overalt ("nedkørsel vægter for tungt", "lønnen skaleres med markedsværdi"). Præcise vægte, formler, eksponenter, konstanter og motor-interne tærskler må ALDRIG stå i issues, PR-bodies, kommentarer, patch notes eller Discord — de hører hjemme i private filer (`balance-internals/`, chat-sessioner, `database/proposals/`-headere er også offentlige!). En agent der skal dele et balance-tal med ejeren gør det i chatten, aldrig på GitHub.

<a id="regel-18"></a>

18. **Commit i hoved-checkoutet kun bag den blokerende branch-guard.** Kør `bash scripts/guard-commit-branch.sh <forventet-branch> && git commit ...`. Committer du via `git -C <dir>` (worktree-workers), så giv guarden SAMME mappe: `bash scripts/guard-commit-branch.sh <branch> <dir> && git -C <dir> commit ...`; uden `<dir>` tjekker den shell-cwd, som agent-shells nulstiller mellem kald — hændelsen bag: [`docs/AI_OPS_REFERENCE.md#guard-commit-branch-dir-parameter`](AI_OPS_REFERENCE.md#guard-commit-branch-dir-parameter). Guarden exiter 1 ved mismatch og ved detached HEAD. `git branch --show-current` er IKKE en guard: den printer branchen og exiter altid 0, så en `&&`-kæde fortsætter uanset hvad. Blokerer guarden, så gentag ALDRIG uden den; en blokeret guard er signalet om at checkoutet står forkert. Er der fremmed ucommitteret arbejde i træet, så skift ikke branch (et `checkout` bærer deres filer med) men commit via `git worktree add <tmp> <branch>`.

<a id="regel-19"></a>

19. **skip-logik på prod-deploy** (#6202): main følger sidste succesfulde deploy; frontend/afhængigheder eller ukendt grundlag bygger. Kontrakt: `docs/VERCEL_BUILD_RULES.md`.

<a id="regel-20"></a>

20. **Deploy-verify er en del af merge-handlingen.** Railway success kræves efter hver salve; Vercel READY kræves ved frontend/byggeinputs eller ukendt grundlag. Rene uafhængige ændringer kan beholde seneste frontend-deploy. `docs/VERCEL_BUILD_RULES.md`.

<a id="regel-21"></a>

21. **Per-agent-timeout dimensioneres efter samtidighed.** En timeout der er rimelig for én agent alene er forkert under fuldt tryk: skalér med antal samtidige agenter eller launch i forskudte chunks.

<a id="regel-22"></a>

22. **Dispatch-forfilter før HVER spawn.** `gh issue view N --json state,labels` + tjek om en merged PR allerede dækker scopet. Masterplan-/NOW-/promptlinjer er KILDER, ikke facts.

<a id="regel-23"></a>

23. **Post-merge guard-tjek af main.** Efter en salve verificeres at required checks OG de bløde vagter (warning-budget, feature-liveness, patch-note-guard) stadig er grønne på main-HEAD — en PR kan være grøn på egen base og alligevel knække main i kombination.

<a id="regel-24"></a>

24. **Orkestratoren ejer e2e-slottet ved parallelle workers** (ejer 18/8, KS3). Spawn-prompter tildeler verifikations-niveau eksplicit; ingen worker kører fuld lokal e2e-suite på egen hånd. **Loftet er siden 11/9 (#5142) maks 2 tunge verifikationer samtidig (var 3), håndhævet af `scripts/verify-lock.ps1`; parallelt byggearbejde startes via `.claude/workflows/wave.js` eller Codex' `scripts/codex-wave.mjs` (#5467), maks laner pr. maskine (`scripts/wave-capacity.json`, #6615) og faelles eksklusiv boelgemarkoer. Semaforen tæller kun kommandoer der faktisk wrappes i `verify-lock.ps1`; starter en kørsel udenom, er den usynlig for loftet, og disciplinen er stadig din.**

<a id="regel-25"></a>

25. **Design-gate før build** (ejer-mandat 13/8, [#3661](https://github.com/NicolaiDolmer/CyclingZone/issues/3661)). En ny spillervendt funktion implementeres ALDRIG uden forudgående design-blok med ejeren: problem, løsningsskitse (mockup/show_widget/artboard/preview) og et eksplicit "godkendt til build". Godkendelsen refereres i PR-body ("Design-go: dato/link"). **Skærpet 8/10 (ejer: "sådan vil jeg arbejde fast"):** gælder også rettelser, der ændrer hvad spilleren ser, læser eller oplever (tekst, tal, layout, regler) — problem + løsning godkendes FØR byg. Kun refactors, ops og rettelser uden synlig ændring er undtaget. Bølgen afviser et spillervendt spor uden registreret design-go på issuet (håndhævelse i `wave.js`, bølge 2 8/10).

<a id="regel-26"></a>

26. **Visuelt bevis før release** (#3661). Alt brugerrettet vises visuelt for ejeren FØR merge: rigtige screenshots (`pr-screens/`) eller preview-link, mobil OG desktop ved layoutændringer. Ingen tekst-beskrivelser som godkendelsesgrundlag — dette skærper UI-merge-reglen til også at gælde små ændringer (copy-only undtaget når teksten er citeret ordret).
    **Dev-/preview-serveren hentes ALDRIG over HTTP** ([#3024](https://github.com/NicolaiDolmer/CyclingZone/issues/3024)): Vite injicerer `import.meta.env` — inkl. `VITE_SUPABASE_ANON_KEY` — i hvert modul den serverer, så `curl`/`fetch`/`Invoke-WebRequest` mod localhost:5173/5174 lækker nøglen til transcriptet uanset hvilket modul du henter. Screenshots og `read_page` er fine; skal du inspicere kode, læs kildefilen fra disk. Se tabel H i [`docs/SECRET_LEAK_VECTORS.md`](SECRET_LEAK_VECTORS.md).

<a id="regel-27"></a>

27. **Spørgsmål med anbefaling FØR udarbejdelse** (#3661). Valg med spilleroplevelses-konsekvens forelægges ejeren som beslutningskort (ét ad gangen, kontekst i kortet, A/B + anbefaling) FØR der bygges — ikke efter. Rent tekniske valg uden oplevelses-konsekvens træffes selv.

<a id="regel-28"></a>

28. **Testplan er en del af designet** (#3661). Design-blokken afsluttes med en eksplicit verifikationsplan: test-tier (#3556), hvad ejeren skal se på preview/staging, og for store pakker en tester-runde på staging som norm (som trin 7 20/8). En funktion uden testplan er ikke "godkendt til build".

<a id="regel-29"></a>

29. **`docs/NOW.md` læses FØR enhver udtalelse om projektets tilstand, tidsplan eller prioritet.** Blokken "Aktiv styring" (🎯 Next action + 🤖 Working agent) er source of truth for hvad der sker hvornår — ikke DB-kolonner, ikke fil-datoer, ikke din egen udledning. Udled ALDRIG en tidsplan af data når NOW.md udtaler sig om den. Viser "Working agent" en anden aktiv session → STOP og spørg før pick-up ([#559](https://github.com/NicolaiDolmer/CyclingZone/issues/559)). Reglen gælder også når opgaven virker uafhængig af tidsplanen: en forkert tidsakse forgifter enhver anbefaling der bygges ovenpå den. _23/8: en session læste `seasons.start_date = 2026-08-24` og konkluderede at sæsonskiftet var "i morgen", mens NOW.md's første linje sagde "CUTOVER S2→S3 I AFTEN 23/8". Hele designsessionen blev bygget på den forkerte tidsakse, og der blev foreslået en implementeringsplan 70 minutter før cutover-vinduet åbnede._ **CI-håndhævet (ejer-valg 18/9, [#5093](https://github.com/NicolaiDolmer/CyclingZone/issues/5093)):** en PR der rører `docs/NOW.md` fejler i det required check `frontend-build` (`scripts/check-now-md-sidecar.mjs`), medmindre PR-titlen starter med `docs(now)`/`docs(close-out)` — close-out-commits direkte på main er upåvirkede.

<a id="regel-30"></a>

30. **Områdets SSOT læses, citeres og opdateres i samme PR** (ejer-mandat 25/8, [#4221](https://github.com/NicolaiDolmer/CyclingZone/issues/4221)). Rører opgaven et område med et SSOT-dokument, gælder fire ting: **(a)** dokumentet læses FØR der røres kode, data, prod eller design; **(b)** ethvert nyt design-dokument citerer sit områdes SSOT eksplicit — et design uden citat er ikke godkendt til build; **(c)** ændrer arbejdet en regel, en konstant eller en kontrakt, opdateres SSOT'en i SAMME PR som ændringen; **(d) et nyt område eller en ny kernefunktion fødes med sit SSOT-dokument** — dokumentet er en betingelse for at feature'en må lukkes, ikke et efterslæb (ejer-direktiv 25/8, [#4266](https://github.com/NicolaiDolmer/CyclingZone/issues/4266)). En regel der kun står i en spec er en parallel plan. **(e) Flag-flip, feature-luk/retire eller ny kernefunktion opdaterer `docs/FEATURE_REGISTRY.yml` i SAMME PR** ([#4921](https://github.com/NicolaiDolmer/CyclingZone/issues/4921)); `docs/FEATURE_STATUS.md` er GENERERET og redigeres aldrig i hånden (`node scripts/generate-feature-status.mjs`).
    **Områder og deres SSOT:** kalender → [`docs/CALENDAR_RULES.md`](CALENDAR_RULES.md) · race-motor, ruter og taktik → [`docs/RACE_ENGINE_RULES.md`](RACE_ENGINE_RULES.md) · planlægningscenter → [`docs/PLANNING_CENTER_RULES.md`](PLANNING_CENTER_RULES.md) · økonomi, værdi og løn → [`docs/ECONOMY_RULES.md`](ECONOMY_RULES.md) · sponsor → [`docs/SPONSOR_RULES.md`](SPONSOR_RULES.md) · bestyrelse → [`docs/BOARD_RULES.md`](BOARD_RULES.md) · progression → [`docs/PROGRESSION_RULES.md`](PROGRESSION_RULES.md) · rytter-generering → [`docs/RIDER_GENERATION.md`](RIDER_GENERATION.md) · forum → [`docs/FORUM_RULES.md`](FORUM_RULES.md) · dashboard → [`docs/DASHBOARD_RULES.md`](DASHBOARD_RULES.md) · spil-invarianter → [`docs/GAME_INVARIANTS.md`](GAME_INVARIANTS.md) · delte kontrakter → [`docs/GUARDRAILS_CORE.md`](GUARDRAILS_CORE.md) · **assistenten → [`docs/ASSISTANT_RULES.md`](ASSISTANT_RULES.md)** · **træning → [`docs/TRAINING_RULES.md`](TRAINING_RULES.md)** · **transfermarked → [`docs/TRANSFER_MARKET_RULES.md`](TRANSFER_MARKET_RULES.md)** · **sociale features → [`docs/SOCIAL_RULES.md`](SOCIAL_RULES.md)** · **ungdom, akademi og trupper (junior/U23/senior) → [`docs/YOUTH_RULES.md`](YOUTH_RULES.md)** · **vækst → [`docs/GROWTH_STACK.md`](GROWTH_STACK.md)** · **måling og analytics → [`docs/ANALYTICS_STACK.md`](ANALYTICS_STACK.md)** · **mail → [`docs/EMAIL_STACK.md`](EMAIL_STACK.md)** · **spillerkommunikation → [`docs/COMMS_PLAYBOOK.md`](COMMS_PLAYBOOK.md)**.
    **Et gulv er aldrig en godkendelse.** Rapporteres et tal som OK, skal det stå hvilken regel det måles mod, og om det er et ejer-godkendt MÅL eller et regressions-GULV. Findes der intet godkendt mål, siges det eksplicit og spørges — det rapporteres aldrig grønt. _25/8: `CALENDAR_RULES.md` fandtes, var opdateret samme dag og indeholdt ordret advarslen "gulvene er regressionsværn, ikke kvalitetsmål". Linjen var læst. Alligevel blev "1 fritstående enkeltstart OK" rapporteret, hvor 1 kun var et gulv. Ejeren opdagede det selv — ingen gate gjorde. Samme dag blev et Z1-design tegnet med et rollesæt der ville have kollideret med `TeamOrder`-kontrakten, fordi motorens SSOT ikke fandtes endnu._

### Build-konventioner ([#4329](https://github.com/NicolaiDolmer/CyclingZone/issues/4329))

<a id="regel-31"></a>

31. **Nye frontend-filer skrives i `.ts`/`.tsx`.** Konventionen gælder kun NYE filer; ingen big-bang-migrering af de eksisterende ca. 880 `.js`/`.jsx`. Gælder også testfiler: nye i `.ts`/`.tsx`, eksisterende `.js`-tests urørt (#5428). `check-anti-slop.mjs` advarer, blokerer ikke.

Nye public-tabeller: følg [DATA_API_GRANTS.md](DATA_API_GRANTS.md) og [migration-skabelonen](../database/templates/new-public-table.sql); RLS erstatter ikke grants.

<a id="regel-32"></a>

32. **"Kan en type fange det?" — spørg FØR du foreslår en ny CI-guard.** `.github/workflows/ci.yml` har allerede ca. 15 håndbyggede ratchet-guard-jobs. Kan compileren fange fejlen (forkert felt-navn, manglende case, forkert type), tilføj typen i stedet. Guards reserveres til det compileren IKKE kan se: invarianter, RLS, paginerings-lofter, patch-notes-dækning, feature-liveness.

### Backlog-disciplin (ejer-direktiv 25/8, [#4267](https://github.com/NicolaiDolmer/CyclingZone/issues/4267))

<a id="regel-33"></a>

33. **Dublet-tjek er obligatorisk FØR `gh issue create`.** Søg mindst to gange på nøgleord fra titlen (`gh issue list --search "<ord>" --state all` og `gh search issues --repo NicolaiDolmer/CyclingZone --match title,body "<ord>"`) og læs hits'ene før du opretter. Findes emnet allerede (åbent ELLER lukket-uden-leverance), så kommentér på det eksisterende issue i stedet — og reopen hvis det blev lukket som dublet af noget der aldrig blev leveret. Et nyt issue nævner de beslægtede numre det tjekkede mod. Ejeren 25/8: *"Der skal aldrig oprettes en opgave til github, hvis den er der i forvejen."*

<a id="regel-34"></a>

34. **Masterplan-ændring → artifacten opdateres i samme omgang.** Ændres `docs/MASTERPLAN.md`, republiceres Masterplan-artifacten (samme URL, aldrig en ny) FØR sessionen lukker. Fuld tekst: [`docs/AI_OPS_REFERENCE.md#masterplan-artifact-sync`](AI_OPS_REFERENCE.md#masterplan-artifact-sync).

### Merge-regler (ejer 22/9 + 24/9 + 4/10, #5508)

<a id="regel-35"></a>

35. **Stående merge-regler.** Merges UDEN ejerens "merge" ved grøn CI inkl. `review-gate` (#6654, CodeRabbit valgfri), rent uafhængigt diff-tjek og merget nævnt i rapporten: **(a)** brand-fejlrettelser uden ny spillertekst, hvor fejlen og effekten er målt i prod før og efter (body-sektion `## Fejlens effekt i prod` med `Før:`/`Efter:`, der måler selve fejlen, ikke en form; #6135) · **(b)** motor-PR'er bag slukket `race_engine_v4`/regel-revision, uden spillerændring/ny rød måling (ikke #5580/#5581) · **(c)** Dependabot inkl. sikkerhed, docs/CI/hooks/test/ops uden spillertekst · **(d) ejer 8/10:** tekniske PR'er uden spillervendt tekst/UI (også værktøj, deploy-/overvågningsvagter og **additive, idempotente migrationer** uden spillervendt effekt: flag-seed `off` med `ON CONFLICT DO NOTHING`, `ADD COLUMN IF NOT EXISTS` (nullable), `CREATE INDEX IF NOT EXISTS`; ejer 4/11, #7578) ved grøn CI + grøn `review-gate` (Codex på alt; Claude/opus-review kun på højrisiko: motor, træning/udvikling, data, database, penge, sikkerhed, CI; ejer 16/10 + 30/11, #8944), og spillervendte PR'er hvis design-go blev givet FØR byg og de er bygget, testet og reviewet som aftalt; meld bagefter (spillervendte med billede). **Ejerens fortsat:** UI, spillertekst, spillervendte tal, migrationer der ikke er additive og idempotente (DROP, DELETE, UPDATE af data, TRUNCATE, ALTER der ændrer/fjerner eksisterende, RLS/policies, GRANT/REVOKE, nye tabeller, funktioner, eller spillervendt effekt; tvivl = ejer-go), flag-flips, prod-skrivninger, release/deploy/overvågning (ejer 4/10). **Ejer-go klæber:** markør på PR'en ved første ejer-go; kun ejerens "merge" løfter den. Slet aldrig markøren. Klassifikator: `scripts/merge-queue-classify.mjs`. **Review-gate er ufravigelig (ejer 30/11, #8944):** merge-køen merger aldrig en PR hvis `review-gate` er rød, afventer eller mangler på PR'ens aktuelle HEAD; køen evaluerer desuden gaten live (`node scripts/review-gate.mjs merge-check --pr N --head <sha>`) i planen, i frisk-tjekket og lige før selve merget, så et Codex-fund der lander efter seneste gate-kørsel aldrig merges. **Ejer-go bundet til version (ejer 8/12, #9289 pkt. 11):** en spillervendt PR (ejer-go og filer, som klassifikatoren regner for UI, spillertekst eller spillertal, minus tests) merges kun med ejerens `merge-autotrain: ejer-merge sha=`-markør på netop det pinnede hoved (`scripts/owner-go-check.mjs`, kaldt af køen ved live-gaten). Har et senere push ændret andet end tests, docs eller CI, er go'et ugyldigt; `owner-go-stale.yml` skriver det på PR'en, og dirigenten viser ejeren nyt før/efter. En ny markør efter en spillervendt ændring skal i samme kommentar have `Nyt før/efter: <link>` eller præcis delta-intervallet `<forrige>..<ny>`. Push, der kun rører tests, docs eller CI, og update-branch fra main bevarer go'et. **Undtagelse (dirigent 8/12):** et delta, der kun rører UI uden spillertekst og spillertal (fx en CSS-rettelse, dommeren krævede), bevarer go'et, når en uafhængig review-markør (`claude-review: clean|notes sha=<ny>`) i samme kommentar nævner præcis `<forrige>..<ny>`; tekst (locales, help.json, patch notes, index.html) og tal kræver altid nyt før/efter. Hårdkodet tekst i komponenter er spillertekst, selv om filen er UI. **Allowlist (dirigent 9/12):** go'et bæres kun over et delta fra markør til HEAD, der helt består af tests, docs og CI (ikke spillertekst, release/ops eller migrationer) eller review-dækket UI uden tekst og tal; enhver anden ændring (backend, migration, ops, spillervendt) gør go'et ugyldigt. Merge-toget (`merge-autotrain.mjs`) bruger samme dom; ejer-go af andre grunde (migration, ops) kræver i toget markøren på præcis HEAD. Det gælder også spillervendte PR'er under (d) (jf. regel 37). Claude-markøren på motor/økonomi/træning/data skrives af en uafhængig session (ikke den der byggede PR'en). **Codex-stop (ejer 16/10):** efter 2. Codex-runde blokerer kun fund om spillerdata, penge, sikkerhed eller prod-nedbrud; resten (også "P1" om tests/scripts/docs) → ét opfølgnings-issue, merge ved grøn CI.

<a id="regel-36"></a>

36. **Teknisk design + måling før byg** (ejer 12/10, #6490): DB/motor/samtidighed/ydelse kræver read-only designgennemgang + målt baseline i lokal PG17 FØR 1. PR; ingen polling. `.claude/learnings/2026-10-12-codex-6490-retro.md`.

### §LOKAL lokal-only-state

`.codex.local/`-whitelisten og `cross-pc-forensic-audit.ps1` fanger lokal-only state en agent efterlader på tværs af PC'er. Kør auditen efter hver Codex-session og ved mistænkt drift, fx efter ophold på en sekundær PC (ejerbekræftet ved review af #6874, 18/10). Codex' egen memory er lokal-only og tæller som cache, jf. hard rule 2. Detaljer: [`docs/CROSS_PC_LOCAL_STATE.md`](CROSS_PC_LOCAL_STATE.md).

---
