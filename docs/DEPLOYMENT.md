# DEPLOYMENT — Live Targets & Verification

---

## Platformer

| Del | Platform | Bemærkning |
|-----|----------|------------|
| Frontend | Vercel | GitHub-connected projekt |
| Backend | Railway | GitHub-connected service |
| Database/Auth | Supabase | Cloud-hosted |

### Backend ser kun `backend/` (#6367)

Railway-servicen bygger med root directory `/backend`. Alt uden for `backend/` (fx `docs/`, `scripts/`, `database/`) findes ikke i prod. Data, som backend-kode læser ved runtime, skal derfor ligge under `backend/` (typisk `backend/lib/__fixtures__/`), aldrig via `join(__dirname, "..", "..", ...)`. Lokalt og i CI virker den forkerte sti, fordi hele repoet er tjekket ud, så fejlen viser sig først i prod. Vagt: `backend/railway.backendOnlyFiles.test.js` følger importgrafen fra Railways `startCommand` (server.js, instrument.mjs, cron.js, routes, dynamiske imports og de `backend/scripts/`-moduler runtime importerer) og fejler, hvis et modul importerer eller bygger en sti uden for `backend/`. CLI-scripts som `backend/scripts/dev/` må gerne læse uden for `backend/`, så længe runtime ikke importerer dem. Undtagelser gælder pr. sti (aldrig hele modulet) og kræver en begrundelse i testens `ALLOWED`.

---

## Aktuelle live-targets

Brug disse som nuværende reference, indtil setup ændres:

- Frontend projekt: `cycling-zone` på Vercel
- Frontend production alias: `https://cycling-zone-git-main-nicolai-dolmers-projects.vercel.app`
- Backend production URL: `https://cyclingzone-production.up.railway.app`
- Backend deploy-liveness: `GET /health` (ingen DB); DB-smoke: `GET /health/ready`
- Backend auth-check route: `GET /api/auctions` bør returnere `401 Unauthorized` uden token

Hvis Vercel-projekt, Railway-service eller domæner ændres, skal denne fil opdateres i samme arbejdsgang.

---

## Skew Protection (#2423)

> **⚠️ Status 4/9: SLÅET FRA i koden.** Hotfix 057622162 fjernede kaldet af
> `installSkewProtection()` fra `frontend/src/main.jsx`, efter at cookie-pinnen
> viste sig at pinne asset-requests men IKKE browser-navigationer i Vercels
> edge — se
> `.claude/learnings/2026-09-04-vercel-vdpl-cookie-pinner-assets-men-ikke-dokumentet.md`.
> Vercel-projektets egen Skew Protection-indstilling (Settings → Advanced) kan
> stadig stå slået TIL — det er koden herunder der bevidst ikke bruger den.
> SSOT for tilstanden er `SKEW_PROTECTION_ENABLED` i
> `frontend/src/lib/skewProtection.js` (i dag `false`); genaktivering er
> ejer-only. Resten af dette afsnit beskriver mekanikken SOM DEN VIRKER NÅR
> flaget er `true`.

Vite-SPA'en serverer content-hashede chunks. Deployer vi mens en bruger har appen
åben, forsvinder de gamle chunk-filnavne, og næste lazy `import()` rammer en 404
→ fejlskærm (#4595/#4545). **Skew Protection** er slået TIL i Vercel-projektet
(Settings → Advanced) og var det allerede før koden her blev skrevet.

**Mekanikken er en cookie, ikke en query-string.** Ved app-boot sætter
`frontend/src/lib/skewProtection.js` Vercels cookie `__vdpl=<deployment-id>`.
Vercels edge ruter så både dokumentet og alle assets til netop det deployment
klienten kører. Deployment-id og build-tidspunkt bages ind via `define` i
`frontend/vite.config.js` fra `VERCEL_DEPLOYMENT_ID` — kun når **kode-flaget**
`SKEW_PROTECTION_ENABLED` er `true` **og** `VERCEL_SKEW_PROTECTION_ENABLED === "1"`
**og** `VERCEL_ENV === "production"`. Uden alle betingelser er buildet
bit-for-bit uændret og cookien sættes aldrig.

> **#5170 (11/9):** kode-flaget blev tilføjet som betingelse her. Før det gatede
> `vite.config.js` kun på env'en — og da Vercels dashboard-toggle stadig står TIL,
> blev `Date.now()` + deployment-id bagt ind i modulindholdet på hvert
> production-build selvom koden aldrig brugte værdien. Rollup hasher chunkene før
> dead-code-elimineringen, så 77 af 200 JS-chunks skiftede filnavn pr. deploy uden
> en eneste linje frontend-diff (CYCLINGZONE-56). Beregningen ligger nu i den rene,
> unit-testede `frontend/vite-plugins/skew-defines.js`, og CI-jobbet
> `build-determinism-two-builds` bygger to gange MED skew-env og hver sit
> deployment-id, så regressionen ikke kan komme tilbage ubemærket.

**Kun production pinnes.** Preview-deploys må aldrig sætte cookien: ejeren tester
rettelser på samme branch-alias, og en pinnet klient ville hænge fast på det
gamle preview-build. Værre er at previews fjernes af retention — en cookie mod et
slettet deployment giver hård 404. Vagten håndhæver begge retninger: den fejler
hvis et production-build mangler id'et, OG hvis et preview-build har det med.

**Asset-URL'er må ALDRIG stemples med `?dpl=`.** Første forsøg (PR #4745) brugte
Vites `experimental.renderBuiltUrl` og knækkede hele appen i prod: entry-HTML og
dynamiske imports fik query-strengen, men Vites statiske chunk-imports
(`from "./react-XXXX.js"`) gør ikke — samme fil blev loadet under to URL'er,
React og ConsentProvider blev instantieret to gange, React #418 på alle sider.
Postmortem: `.claude/learnings/2026-09-04-skew-protection-dpl-query-brak-hele-appen.md`.

- **Pin-vindue: 30 minutter.** Cookiens `Max-Age` er "resten af 30 minutter efter
  build-tidspunktet" og kan ikke forlænges ved reload. Vercels **Maximum Age** på
  projektet er målt til **12 timer** (ejerens screenshot 4/9), så en pinnet
  request kan aldrig nå at blive for gammel. Konstanten er `PIN_WINDOW_MS` i
  `frontend/src/lib/skewProtection.js`; sættes Maximum Age nogensinde under 30
  minutter, skal konstanten under den.
- **Hvorfor kun 30 min:** `__vdpl` pinner også **dokument-navigationer**. En
  spiller der har loadet et ødelagt build bliver på det ved både reload og ny
  fane, indtil cookien udløber. Pin-vinduet er derfor lig med "hvor længe et
  dårligt deploy overlever sin egen rettelse". 30 minutter dækker det reelle
  stale-chunk-vindue (minutter efter et deploy) uden at gøre en revert
  virkningsløs i timevis. Lange sessioner dækkes af selvhelingen i #4595.
- **⚠️ Hotfix-vejen er IKKE at fjerne deployments.** *Custom Skew Protection
  Threshold*, sletning af et deployment, eller en Maximum Age under pin-vinduet
  giver pinnede klienter en **hård 404 uden selvheling** — appen svarer ikke,
  og der er ingen JS til at rette op på det. Brug det aldrig som hotfix-vej.
  **Rigtig vej:** deploy fixet og vent maks. 30 minutter (pin-vinduet), så er
  alle klienter selv rullet over.
- **Forward-guard:** `npm run check:skew-protection`
  (`scripts/check-skew-protection.mjs`) kører i CI's `frontend-build`-job og
  fejler HÅRDT, altid, hvis NOGEN bygget URL i `frontend/dist/` bærer `?dpl=`
  (gate 1 — kører uafhængigt af om Skew Protection er slået til i koden).
  Gate 2 (id + `__vdpl`-cookiekoden faktisk bagt ind i en JS-chunk) og gate 2b
  (preview-builds må ALDRIG bage id'et ind) kører KUN når
  `SKEW_PROTECTION_ENABLED` i `frontend/src/lib/skewProtection.js` er `true`
  — vagten læser flaget statisk fra kildefilen. Er flaget `false` (den
  nuværende tilstand, se boksen øverst i dette afsnit), printer vagten
  `[skip] Skew Protection er slået fra i koden (#2423) — gate 2 springes over;
  gate 1 kørt: OK` og bliver grøn, fordi koden aldrig kalder
  `installSkewProtection()` — intet id kan nogensinde blive bagt ind, og det
  er tilsigtet, ikke en regression. CI bygger desuden eksplicit med
  `VERCEL_SKEW_PROTECTION_ENABLED=1 VERCEL_DEPLOYMENT_ID=dpl_ci_test
  VERCEL_ENV=production` og kører vagten mod DET build (og til sidst et
  tilsvarende build med `VERCEL_ENV=preview`), så gate 2/2b måler noget den
  dag flaget flippes til `true` igen — uden det ville #4745's regressionsklasse
  kunne passere ubemærket.
- `frontend/vercel.json`s rewrites/headers matcher på sti og er upåvirkede —
  cookien ændrer ingen URL.
- **Effekt måles:** deploy-verifys chunk-fejl-rate-gate (budget 25/24 t,
  `.github/workflows/deploy-verify.yml`) + Sentry CYCLINGZONE-56.

---

## Carry-forward og retention af gamle assets (#5162)

`/assets/(.*)` får `public, max-age=31536000, immutable` (`frontend/vercel.json`),
og et Vercel-deploy erstatter hele `dist/`. Uden mere ville en fane fra deploy A
få 404 på A's chunks efter deploy B. **Carry-forward** lukker hullet på samme
origin: hvert production-build kopierer de aktive, tidligere releases' hashede
filer ind i sit eget `dist/assets/`, så A's URL'er stadig svarer 200 på B med de
samme headere. Ingen Skew Protection (slukket, se ovenfor), ingen service worker,
intet separat origin, ingen ændring i `chunkFileNames`. Spilleren ser ingen
forskel; selvhelingen (#5159) er stadig nødnettet.

**Build-kæden** (`frontend/package.json` `build`):
`vite build` → `../scripts/carry-forward-assets.mjs` → SSR-build → prerender →
`../scripts/upload-release-assets.mjs`. Prerender kører efter carry-forward, og
`app.html` afhænger ikke af det. Scripts i repo-roden bruger kun Node-builtins +
`fetch`: Vercel bygger med root directory `frontend/` (med "Include files outside
the root directory" slået til) og installerer kun frontendens pakker.

**Lageret** er den private Supabase Storage-bucket `frontend-release-assets` i
prod-projektet. Layout (SSOT: `scripts/lib/releaseAssetsStore.mjs`):

| Objekt | Indhold |
|---|---|
| `assets/<filnavn>` | én kopi pr. hashet filnavn (dedup på navn; Rollup-hashen ER indholdet) |
| `manifests/<frontend-id>.json` | pr. release: filnavne + sha256 + bytes + `built_at`. Skrives SIDST |
| `retention.json` | hvilke release-id'er der bæres videre |

Release-nøglen er frontendens indholds-id (`<meta name="cz-frontend">` /
`dist/version.json`), ikke git-sha'en: et docs-deploy giver samme id, og
manifestet findes allerede (no-op). Source maps (`.map`) bæres ikke.

**Hvornår hvad sker:**

| Miljø | Carry-forward | Upload |
|---|---|---|
| Vercel production (`VERCEL=1` + `VERCEL_ENV=production`) | ja; lager-fejl **fejler buildet** | ja; manglende nøgle eller upload-fejl **fejler buildet** |
| Vercel preview | ja hvis nøglen findes; fejl logges, buildet fortsætter | nej (preview-releases må ikke optage gulvets pladser); `CZ_RELEASE_ASSETS_UPLOAD=1` tvinger |
| Lokalt / CI uden nøgle | springer over med en tydelig linje | springer over med en tydelig linje |
| `CZ_RELEASE_ASSETS_LOCAL_DIR=<mappe>` | lokal mappe som lager (CI-kontrakt, tests) | samme |

Nøglen læses fra `SUPABASE_SECRET_KEY`, som Supabase-koblingen hos Vercel holder
opdateret (fallback `SUPABASE_SERVICE_ROLE_KEY`, derefter `SUPABASE_SERVICE_KEY`),
URL'en fra `SUPABASE_URL` (fallback `VITE_SUPABASE_URL`). Begge findes i Vercels
production-env (verificeret 7/10, kun nøgle-navne). En sha256-afvigelse på en
båret fil, eller et manifest med ugyldige stier, stopper buildet i ALLE miljøer:
en forkert fil bag `immutable` selvheler aldrig.

**Nødventiler:** `CZ_CARRY_FORWARD_ALLOW_FAILURE=1` (lageret er nede og et hotfix
skal ud: buildet fortsætter uden gamle assets). `CZ_RELEASE_ASSETS_DISABLE=1`
slår lageret helt fra; i production fejler upload så bevidst, så den kan ikke
glemmes slået til.

**Retention efter målt klient-alder** (`scripts/measure-client-release-age.mjs`,
kørt af `deploy-verify.yml` efter hvert deploy til main):

- Kilde: PostHog, read-only HogQL. Hvert event bærer `cz_frontend`
  (`frontend/src/lib/posthogClient.js`).
- Alder = hvor længe efter en release blev afløst af den næste, en klient
  stadig kører den. Vinduet er **max(72 t, p99 + 24 t)**: alle releases set inden
  for vinduet beholdes, plus altid de **3 nyeste** (gulv). Loft **30 releases**:
  overskrides det, beholdes de 30 nyeste og der rejses en alarm (GitHub-warning
  + `alarms` i `retention.json`), aldrig stille beskæring.
- Tom telemetri = kun gulvet + alarm. Mangler secrets, springer trinnet over;
  carry-forward bruger så den seneste `retention.json` forenet med gulvene.
- **Tidsgulvet (11/10, `timeFloorReleaseIds` i `carry-forward-assets.mjs`)**
  gælder uanset måling: alle releases **afløst** inden for vinduet bæres
  (afløst-tidspunkt = næste manifests oprettelse). Vinduet er **72 t** når
  `retention.json` er frisk (skrevet inden for 72 t, ikke-tom liste), ellers
  **7 døgn** (hele målevinduet), begge med loftet 30 og en advarsel i build-loggen
  over det. Baggrund: indtil 11/10 var `retention.json` aldrig skrevet
  (`POSTHOG_PERSONAL_API_KEY` mangler i GitHub), så kun "3 nyeste" blev båret;
  på en dag med 7 frontend-releases dækkede det få timer, og en auktionsfane
  fra en release afløst ca. 21 t før fik 404 (filen lå i lageret, ikke på
  deployet). PostHog ser desuden kun spillere med analytics-samtykke, så
  målingen alene kan undervurdere gamle faner.
- Kræver i GitHub: secret `POSTHOG_PERSONAL_API_KEY` (personlig nøgle med
  `query:read`) og variabel `POSTHOG_PROJECT_ID`. `SUPABASE_URL` +
  `SUPABASE_SERVICE_KEY` findes allerede.

**Beviser:** `build-determinism-two-builds` i `ci.yml` uploader build A til et
lokalt lager, tømmer en kopi af build B for egne assets og kræver efter
carry-forward at B indeholder alle A's assets med samme sha256
(`compare-build-manifests.mjs --expect-superset`). Enhedstests:
`scripts/{upload-release-assets,carry-forward-assets,measure-client-release-age,compare-build-manifests}.test.mjs`
og `frontend/vite-plugins/frontend-content-id.test.js` (id'et ændrer sig ikke af
båret-videre filer).

**Første deploy efter merge bærer intet** (der findes endnu ingen manifester):
første deploy skriver kun sit manifest, først det andet beskytter det første.

### Bevis og måling pr. deploy (K4)

- **Carry-forward-probe** (`deploy-verify.yml`, efter asset-miss-proben,
  `continue-on-error`): `node scripts/check-asset-miss-behaviour.mjs --carry-forward`
  læser read-only de to nyeste manifester, vælger op til 5 JS/CSS-filer fra den
  forrige release som den nuværende ikke selv har, og henter dem på
  `cyclingzone.org/assets/<navn>`. 200 + `text/javascript`/`text/css` = OK;
  200 + `text/html` (SPA-rewriten) eller 404 = FEJL. Advarer hvis live
  `version.json` ikke er det nyeste manifest. Uden `SUPABASE_URL` +
  service-nøgle eller med under to manifester: springer over med en tydelig linje.
- **Chunk-fejl pr. release** (`scripts/chunk-errors-per-release.mjs`, samme sted,
  `continue-on-error`): Sentry-events med `frontend_error_kind:chunk_load_error`
  pr. release over 72 t + pr. døgn, og en dom over ejerens stopregel (under 3
  events pr. døgn over 72 t, målt fra det andet prod-deploy med carry-forward).
  Kun advisory, altid exit 0; den hårde grænse står i trinnet "Chunk-fejl-rate".
- **Manuel A→B-prøve** (`frontend/tests/e2e/release-carry-forward.spec.js`,
  sprunget over uden env): åbner en fane på A, lader fanens `/assets/*` besvares
  af B og navigerer klient-side til en route hvis chunk ikke var hentet. Kræver
  200 + JS/CSS fra B, ingen reload og ingen chunk-fejl. A skal være uploadet til
  lageret (et preview kræver `CZ_RELEASE_ASSETS_UPLOAD=1`), ellers bærer B den
  ikke med. Kør fra `frontend/`:
  `CZ_CARRY_FORWARD_A_URL=<A> CZ_CARRY_FORWARD_B_URL=<B> npx playwright test tests/e2e/release-carry-forward.spec.js --project=desktop-chromium --project=mobile-webkit`.
  Playwright-configens lokale webServer starter stadig, selv om prøven kun
  bruger de to URL'er. Resultatet skrives i PR-body.

---

## Observability env vars

Sentry er canonical error-tracking for browser- og Node-runtime errors. GitHub Actions er canonical for CI/deploy/audit-status, og Supabase audits er canonical for DB/RLS/liveness drift.

| Platform | Env vars |
|---|---|
| Railway backend | `SENTRY_DSN`, `SENTRY_ENVIRONMENT=production`, `SENTRY_RELEASE` eller Railway commit SHA, `SENTRY_TRACES_SAMPLE_RATE` |
| Vercel frontend runtime | `VITE_SENTRY_DSN`, `VITE_SENTRY_ENVIRONMENT=production`, `VITE_SENTRY_RELEASE`, `VITE_SENTRY_TRACES_SAMPLE_RATE`, `VITE_SENTRY_REPLAY_SAMPLE_RATE`, `VITE_SENTRY_REPLAY_ON_ERROR_SAMPLE_RATE` |
| Vercel build/source maps | `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT`, optional `SENTRY_RELEASE` |

Source maps uploades kun når alle tre build-secrets (`SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT`) er sat. Ellers bygges frontend uden sourcemaps-upload.

---

## Forventet release-path

1. Kør `pwsh -File scripts/verify-local.ps1 -Full` fra repo-root (hele backend-pakken; uden `-Full` kun de berørte tests)
2. Commit ændringerne
3. Push til `origin/main`
4. Kør `pwsh -File scripts/verify-deploy.ps1`
   - Scriptet bekræfter at `HEAD` er `origin/main`
   - Poller GitHub Actions for den aktuelle commit
   - Poller GitHub deployments for Railway success; Vercel success kræves ved frontend/byggeinputs eller ukendt sammenligningsgrundlag (#6202). Kendte uafhængige ændringer beholder seneste frontend-deploy
   - Smoke-tester backend `/health/ready` med afgrænsede retries og `/api/auctions`
   - Tjekker at frontend-aliaset svarer (Vercel kan være auth-protected)

Denne fil beskriver den nuværende praksis. Hvis release-flowet flyttes væk fra GitHub-connected auto-deploys, er denne fil stale og skal opdateres.

---

## Lokal verifikation

- `pwsh -File scripts/verify-local.ps1`
- `pwsh -File scripts/agent-doctor.ps1`
- `npm run check:warnings`
- Scriptet stopper hvis mappen ikke er en rigtig git-worktree
- Scriptet kører de backend-tests, ændringerne mod `origin/main` kan ramme (#9303); `-Full` kører alle. GitHub kører altid alle før merge
- Scriptet bygger frontend hvis `frontend/node_modules` findes lokalt
- Hvis frontend-dependencies ikke er installeret lokalt, er GitHub Actions den kanoniske build-gate

---

## Hurtig live-verifikation

Standardkommando:

```powershell
pwsh -File scripts\verify-deploy.ps1
```

Brug `-Sha <commit>` hvis en ældre production-commit skal verificeres eksplicit.

### Frontend
- Find seneste production deployment for Vercel-projektet `cycling-zone`
- Bekræft commit SHA og commit message matcher den push, der lige er lavet
- Bekræft deployment state = `READY`
- Bekræft at frontend-build job i GitHub Actions er grønt for samme commit

### Backend
- `GET https://cyclingzone-production.up.railway.app/health` giver 200 for en levende proces, også ved DB-udfald.
- `GET https://cyclingzone-production.up.railway.app/health/ready` skal give 200 med `status=ok, db=ok`; DB-fejl/timeouts giver 503.
- Health-kontrakten er beskrevet i `ARCHITECTURE.md`. CI og lokalt deploy-tjek deler samme readiness-probe, højst 55s inklusive retries. Eksterne DB-monitorer på `/health` skal flyttes til `/health/ready`; deres aktuelle konfiguration er ikke runtime-verificeret i repoet.
- `GET https://cyclingzone-production.up.railway.app/api/auctions` uden auth bør returnere `401 Unauthorized`
- Hvis en auth-gatet route returnerer `404` eller `5xx`, er deploy ikke godkendt
- Bekræft at backend-test job i GitHub Actions er grønt for samme commit

### App smoke
- Frontend loader uden blank page
- Login virker
- Minst ét berørt flow kan sanity-checkes mod live backend

---

## Standard noter ved deploy

- Vercel fortæller typisk hurtigst, om frontend-committen er live
- Railway skal verificeres separat; en vellykket Vercel-deploy er ikke bevis for at backend-fixet er live
- For backend-bugfixes bør en live deploy først betragtes som verificeret, når Railway svarer som forventet

### Berørte cron-jobs efter Railway READY (#6318)

`deploy-verify.yml` er gaten før LIVE-kommentaren. Checkout matcher target SHA;
`scripts/ci/cron-deploy-verification.mjs --impact` læser hele commit-diffen med
rename-oprindelser. Ukendt, tom eller trunkeret diff fejler. `cron-source-map.json`
ejer callback-/injection-rødder; relative imports udvides transitivt, også `.ts`.
Common cron-/runtime-filer og ukendte runtime-filer kræver alle jobs. Et jobs
uopløselige importgraph gør altid dette job potentielt berørt ved runtime-diffs;
usikkerheden smitter ikke de andre kendte graphs eller inline-only jobs.
Nye registry-slugs kræver samtidig mapping; ukomplet mapping fejler.

Kadence og margin kommer udelukkende fra `backend/lib/cronMonitorRegistry.js`
`ALL_CRON_MONITORS`. Efter positiv Railway-observation gemmes en konservativ UTC
`cron_since`, ikke workflowets starttid. Read-only PostgREST GET bruger de
eksisterende Actions secrets `SUPABASE_URL` og `SUPABASE_SERVICE_KEY`. Ingen
mutationer eller rå API-bodies logges. Job, sidste check-in og deadline skrives
til log/summary. Rækken skal have korrekt kadence og et check-in strengt efter
grænsen, inden kadence plus margin; manglende, ulæselig, forældet eller fremtidig række
fejler straks, udeblevet tick fejler ved deadline.

Boot-prime er ikke tick-bevis: første snapshot tæller aldrig som succes, og
observerede fælles timestamps udelukkes gennem hele polling-forløbet. Rækken
skal avancere fra snapshot. Dette er konservativt: samtidige legitime ticks kan
også blive afvist. En senere observeret boot-kohorte tilbagekalder cachet bevis
med samme timestamp og kræver et særskilt tick.
Tabellen har hverken release-ID eller tick/boot-markør, så
read-only bevis kan ikke entydigt tilskrive en senere individuel skrivning en
proces ved genstarts-klynger; ingen migration indgår i denne leverance.

Korte kadencer poller indtil deres deadline.
Et accepteret første tick fastholdes, mens øvrige jobs afventes; senere upserts
må ikke overskrive dette bevis. Kun ændret job-status og slutresultatet logges.

**Railway-drain:** den gamle proces kører videre i `deploy.drainingSeconds`
(`backend/railway.json`) efter det nye deploy er READY, og et igangværende tick
dér kan stadig skrive et check-in. Beviset tæller derfor kun check-ins strengt
efter grænsen **plus** drain, og deadlinen regnes fra samme punkt. Værdien læses
fra Railway-configen; en ugyldig værdi fejler lukket.

**Genstart efter grænsen (#6799):** ses en boot-kohorte (fælles tidsstempel) for et
job efter grænsen, regnes jobbets deadline fra kohorten i stedet, dog højst
`MAX_COHORT_SHIFT_SECONDS` (30 min) senere. Beviset kan derfor tage op til ca. 80 min.
En forbigående læsefejl mod `cron_checkins` giver nyt forsøg indtil jobbets deadline,
ikke en rød dom.

Kun **korte kadencer (≤ 30 min) kræves** for at et deploy er bevist. Kadencer
over 30 minutter må give **AFVENTER CHECK-IN**, når de korte jobs er bevist.
Det er `deferred`, aldrig `verified`: ingen LIVE-kommentar, men en
AFVENTER CHECK-IN-kommentar med jobs og deadlines, og merge-køen **fortsætter**
(den viser kun status). Begrundelse: næsten enhver backend-ændring rører en
fælles fil (`server.js`, `cron.js`, package-filer) og dermed alle jobs, også
time- og døgn-jobs; skulle de blokere, ville køen stå stille i timevis efter
hver backend-PR. De lange jobs dækkes af cron-heartbeat-vagten, der alarmerer i
Discord, hvis et job misser kadence plus margin. Køen genkører ikke deferred
attempts, da det ville skabe en ny READY-grænse. Overskredne eller ulæselige
check-ins fejler stadig rødt. Almindelig deployment `pending` beholder den
eksisterende bounded rerun-adfærd.

**Eget job, alarm i stedet for stop (#6859, ejer 18/10):** `deploy-verify.yml` er
delt i jobs. Merge-køen venter kun på `Deploy live + smoke`. Cron-beviset kører
siden #7582 i sit eget workflow, `cron-proof.yml` (job `Cron proof (non-blocking)`),
som release-jobbet starter lige efter smoke, så Deploy verify-koerslen ikke holdes
åben af beviset. Jobbet har kun inputvalidering, et shallow checkout og Node før
første læsning, så det når grænsen. Ingen berørte cron-jobs = intet bevis at
starte. Et rødt bevis skriver sin egen PR-kommentar og alarmerer Discord-ops, men
stopper **ikke** køen; kan beviset ikke startes, alarmerer `report`-jobbet.
`Release checks` (CDN-headers, asset-miss, carry-forward, Sentry m.fl.) kører
efter release; røde release checks stopper køen før næste merge. Starter
cron-jobbet mere end 5 min efter READY, skriver det en advarsel: et rødt 1-min-job
kan da skyldes den sene start, ikke en død cron.

**Nyere deploy der indeholder SHA'en er bevis (#6859, ejer 18/10):** Vercel og
Railway bygger ikke altid hver main-SHA. Målt 18/10: Vercel lavede aldrig et
production-deploy af netop den verificerede SHA; det næste deploy indeholdt den,
men verify ventede 40 min til timeout. `Wait for Vercel + Railway deployments`
godtager derfor også et READY production-deploy af en nyere main-SHA, der
indeholder target-SHA'en (`git merge-base --is-ancestor`, kandidaten skal ligge
på `origin/main`; checkoutet henter main én gang, hvis kandidaten mangler).
Vercel og Railway uden token: `scripts/ci/deploy-coverage.mjs` (tjekkes ca. hvert
minut for at spare API-kvoten). Railway med token: `scripts/railway-deploy-status.mjs`
(et afløst `REMOVED`-deploy er dækket). En fejlet build af target-SHA'en selv er
stadig rød. Output `vercel_sha` er SHA'en hvis build er live; Sentry-source-map-
tjekket bruger den, fordi et dækkende deploy uploader under sin egen SHA.

Heartbeat-læsningen filtrerer på registry-slugs (`job_slug=in.(…)`), sorterer
og begrænser til registry-størrelse + 1, så fremmede eller forældede rækker
aldrig kan skubbe et berørt job ud af svaret. Søskende-rækkerne bevares bevidst,
fordi en boot-prime-kohorte kun kan genkendes på tværs af jobs.

En tom commit (ingen filer i GitHub-API'et **og** tom diff mod første parent i
target-checkoutet) deployer intet og har ingen cron-påvirkning; uenighed mellem
de to kilder fejler lukket. Fejler scriptet på topniveau, logges årsagen uden
secrets (kendte secret-værdier og Bearer-tokens maskeres, JSON-fejl citeres ikke).

Merge-køens `-DeployVerifyTimeoutMinutes` (140) ligger over release-jobbets
`timeout-minutes` (50), så flere pending-attempts kan nå at blive færdige; en test
holder de to tal afstemt. Cron-jobbet har sin egen grænse (90 min, trinnet 80).

---

## Hvornår Railway deployer (watch paths, #4150)

Alt styres fra `backend/railway.json`. Før 30/8 stod der ingen filtrering, så **hver** commit på main rev backenden ned og byggede den igen. Målt på de 25 seneste produktions-deploys 30/8 rørte 16 af dem ikke én fil under `backend/`.

`build.watchPatterns` er gitignore-lignende mønstre. De evalueres fra **repo-roden**, også selvom servicens root directory er `/backend` (Railways egen dokumentation: "if a Root Directory is provided, patterns still operate from `/`").

| Mønster | Betydning |
|---------|-----------|
| `**` | Deploy på alt. Skal stå **først** |
| `!/docs/**` | Ikke deploy på docs |
| `!/pr-screens/**` | Ikke deploy på PR-screenshots |
| `!/superpowers/**` | Ikke deploy på planer og specs |
| `!/.claude/**` | Ikke deploy på agent-config og learnings |
| `!/*.md` | Ikke deploy på markdown i repo-roden (AGENTS.md, CLAUDE.md, README.md ...) |

To regler der ikke må brydes:

1. **`**` skal blive stående som første mønster.** Railway: "negations will only work if you include files in a preceding rule". Fjernes den, matcher intet, og backenden deployer aldrig igen.
2. **Exclude-listen udvides kun med stier der beviseligt ikke læses af backend-runtime.** Er du i tvivl, så lad være. En manglende deploy koster mere end en overflødig. Frontend-ændringer er bevidst **ikke** ekskluderet.

Begge regler er testdækket i `backend/railway.deployConfig.test.js`, som også afviser mønster-former den ikke kender.

### Hvis en deploy udebliver

Symptom: en backend-ændring er merget til main, men Railway viser ingen ny deployment.

1. Se om der overhovedet er en ny deployment (Railway, service CyclingZone, fanen Deployments). Ingen ny betyder at watch paths har filtreret den fra.
2. Rollback: fjern `build`-blokken fra `backend/railway.json` og push. Så er adfærden præcis som før 30/8, altså deploy på alt.
3. Hastende alternativ uden kode-ændring: tryk Redeploy på servicen i Railway. Dashboard-feltet Settings, Build, Watch Paths bruges kun når `railway.json` ikke sætter feltet, så det skal ikke bruges til at overstyre.

---

## Nedlukningsvindue ved deploy (#4150)

Ved et deploy sender Railway SIGTERM til den gamle proces, så snart den nye er aktiv. To tal styrer hvor længe den gamle må gøre sit arbejde færdigt:

| Tal | Sted | Værdi |
|-----|------|-------|
| `deploy.drainingSeconds` | `backend/railway.json` | 150 sekunder, fra SIGTERM til SIGKILL |
| `SHUTDOWN_TIMEOUT_MS` | `backend/server.js` | 120 sekunder, hvor længe koden venter på cron-ticks |

Railways default for drain er **0 sekunder**: SIGTERM blev fulgt af SIGKILL uden ophold, så de 30 sekunder server.js ventede på cron-ticks aldrig nåede at betyde noget. Et løb tager 90 til 110 sekunder at afslutte, derfor 120 i koden, og 150 hos Railway så processens eget `process.exit(0)` altid vinder over SIGKILL. Beviset i deploy-loggen er linjen `[shutdown] alle cron-ticks afsluttet`.

De 150 sekunder er samtidig et vindue hvor den gamle og den nye proces kører side om side. Derfor stopper `gracefulShutdown` planlægningen af nye cron-ticks (`stopCronScheduling()` i `backend/cron.js`) **før** den venter. Igangværende ticks gøres færdige, nye startes ikke. Rækkefølgen er testdækket i `backend/cron.shutdownGuard.test.js`.

**Kendt gæld:** Railways config-as-code (`railway.json`) er markeret deprecated med udløb 2026-12-01 til fordel for Infrastructure as Code. Begge felter ovenfor skal migreres inden da, ellers falder de tilbage til dashboard-værdierne.
