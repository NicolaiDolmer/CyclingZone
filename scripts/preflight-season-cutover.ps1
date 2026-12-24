# preflight-season-cutover.ps1
#
# GO/NO-GO-gate for et saesonskifte (default S2 -> S3, 23/8/2026). Moenster laant fra
# scripts/preflight-night-wave.ps1: [ok]/[warn]/[NO-GO] pr. check + samlet GO/NO-GO,
# JSON-state til .codex.local/. FORSKELLEN: dette script kan IKKE spoerge prod-DB'en
# selv (READ-ONLY-mandat, ingen service-role-secrets i scriptet) -- prod-tilstand
# verificeres i stedet ved at scriptet UDSKRIVER de praecise SELECT-statements en
# operatoer koerer via Supabase MCP (execute_sql) lige foer cutover. Det scriptet KAN
# verificere maskinelt: kode-tilstedevaerelse, migrationer, unit-tests for hele
# saesonskifte-kaeden, og live GitHub-issue-state for kendte aabne risici.
#
# Kaeden der daekkes (kilder verificeret i backend/lib/ 3-4/8/2026):
#   - fatigue-reset            backend/lib/seasonFatigueReset.js       (#2910)
#   - form-reset / decay       backend/lib/seasonFormReset.js          (#3232)
#   - MANAGER_SETUP_REGISTRY   backend/lib/seasonCarryOver.js          (#2916)
#   - honours-tildeling        backend/scripts/backfillSeasonAchievements.js (#2917/#2863)
#   - wage-mode                backend/lib/wageDeductionConfig.js      (#2840)
#   - pension (afsluttet-sæsons alder) backend/lib/riderProgression.js + riderSeasonAge.js
#   - op/nedrykning + #1688-gate       backend/lib/economyEngine.js processDivisionEnd (LAESES, ROERES IKKE)
#   - S3-kalender               backend/lib/tierCalendarMaterializer.js + autoCalendarFlag.js
#
# GO her betyder: "koden + tests + tooling er klar til at KOERE cutoveren" -- IKKE
# "prod-data er verificeret grøn". Sektionen "MANUELLE PROD-TJEK" SKAL koeres via MCP
# og eyeballes af operatoeren FOER "Afslut sæson" klikkes, ligesom compressPyramid.js'
# dry-run skulle eyeballes ved S1->S2 (docs/SEASON_TRANSITION_CHECKLIST.md).
#
# Brug:
#   pwsh -File scripts/preflight-season-cutover.ps1                      # default S2->S3
#   pwsh -File scripts/preflight-season-cutover.ps1 -FromSeasonNumber 3 -ToSeasonNumber 4
#   pwsh -File scripts/preflight-season-cutover.ps1 -SkipTests           # spring node --test over (hurtigere iteration)
#   pwsh -File scripts/preflight-season-cutover.ps1 -SkipGh              # spring GitHub-issue-tjek over (offline)

param(
  [int] $FromSeasonNumber = 2,
  [int] $ToSeasonNumber = 3,
  [switch] $SkipTests,
  [switch] $SkipGh
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $false

. (Join-Path $PSScriptRoot 'lib\gh-retry.ps1')

$ok = @()
$warn = @()
$fail = @()
$manual = @()   # kraever live prod-SELECT via MCP -- tæller IKKE mod GO/NO-GO

function Write-Section($title) {
  Write-Host ""
  Write-Host "=== $title ===" -ForegroundColor Cyan
}

# --- Repo root (script koeres fra en worktree paa cutover-natten) ---
$repoRoot = (& git -C $PSScriptRoot rev-parse --show-toplevel 2>$null)
if (-not $repoRoot) {
  Write-Host "[NO-GO] Ikke i et git-repo." -ForegroundColor Red
  exit 1
}
$repoRoot = $repoRoot.Trim() -replace "/", "\"
$backendRoot = Join-Path $repoRoot "backend"

# Sæson-UUIDs foelger computeSeasonUuid(n) i seasonTransition.js: hex(n).padStart(12,'0').
function Get-SeasonUuid([int] $n) {
  $hex = [Convert]::ToString($n, 16).PadLeft(12, '0')
  return "00000000-0000-0000-0000-$hex"
}
$fromSeasonId = Get-SeasonUuid $FromSeasonNumber
$toSeasonId = Get-SeasonUuid $ToSeasonNumber
# ageForSeason(bd, N) = LAUNCH_REFERENCE_YEAR(2026) + (N-1) - fødselsår (riderSeasonAge.js).
$launchRefYear = 2026
$fromSeasonRefYear = $launchRefYear + ($FromSeasonNumber - 1)
$toSeasonRefYear = $launchRefYear + ($ToSeasonNumber - 1)

Write-Host "Saesonskifte-preflight: S$FromSeasonNumber -> S$ToSeasonNumber" -ForegroundColor White
Write-Host "  fromSeasonId = $fromSeasonId   toSeasonId = $toSeasonId"
Write-Host "  Pension maales paa AFSLUTTET saesons alder -> referenceaar $fromSeasonRefYear (S$FromSeasonNumber)"

# --- 1. Toolchain ---
Write-Section "Toolchain"
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
  $ok += "node $((& $nodeCmd.Source --version).Trim())"
  Write-Host "  [ok] node $((& $nodeCmd.Source --version).Trim())"
} else {
  $fail += "node ikke fundet paa PATH."
  Write-Host "  [NO-GO] node ikke fundet" -ForegroundColor Red
}
$backendNodeModules = Join-Path $backendRoot "node_modules"
if ((Test-Path $backendNodeModules) -and (@(Get-ChildItem $backendNodeModules -Directory -ErrorAction SilentlyContinue).Count -gt 0)) {
  $ok += "backend/node_modules findes"
} else {
  $warn += "backend/node_modules mangler/tom -- koer 'npm run sync-deps' foer unit-test-sektionen."
  Write-Host "  [warn] backend/node_modules mangler eller tom" -ForegroundColor Yellow
}

# --- 2. Unit-test-gate: hele saesonskifte-kaedens moduler (read-only, ingen DB) ---
Write-Section "Unit-tests -- saesonskifte-kaeden (node --test, ingen DB)"

$cutoverTestFiles = @(
  "lib/seasonFatigueReset.test.js",       # #2910 fatigue-reset
  "lib/seasonFormReset.test.js",          # #3232 form-reset/decay
  "lib/seasonCarryOver.test.js",          # #2916 MANAGER_SETUP_REGISTRY-handlers
  "lib/seasonCarryOverRegistry.test.js",  # #2916 -- scanner database/*.sql for uregistrerede season+team/rider-tabeller
  "lib/seasonStartHooks.test.js",         # samlepunkt: fatigue+form+akademi
  "lib/seasonTransitionReadiness.test.js",# readiness-gaten (#1346/#2361)
  "lib/riderSeasonAge.test.js",           # ageForSeason SSOT (pension)
  "lib/riderProgression.test.js",         # retirementDecision(age-1, ...) -- afsluttet-saesons-alder-reglen
  "lib/seasonAchievements.test.js",       # #2863/#2917 honours-kriterier
  "lib/tierCalendarMaterializer.test.js", # S-kalender-materialisering
  "lib/divisionCalendarGenerator.test.js",
  "lib/autoCalendarFlag.test.js",         # auto_calendar_enabled-gaten
  "lib/seasonTransition.test.js"          # selve orkestratoren (LAESES, roeres ikke)
)

if ($SkipTests) {
  Write-Host "  [skip] -SkipTests sat -- sprunget over" -ForegroundColor Yellow
  $warn += "Unit-tests sprunget over (-SkipTests) -- koer uden flaget foer den rigtige cutover."
} elseif (-not $nodeCmd) {
  $warn += "Unit-tests sprunget over -- node mangler."
} else {
  $missing = @($cutoverTestFiles | Where-Object { -not (Test-Path (Join-Path $backendRoot $_)) })
  if ($missing.Count -gt 0) {
    $warn += "Test-filer mangler (moduler omdoebt/flyttet?): $($missing -join ', ')"
    Write-Host "  [warn] $($missing.Count) test-fil(er) mangler: $($missing -join ', ')" -ForegroundColor Yellow
  }
  $present = @($cutoverTestFiles | Where-Object { Test-Path (Join-Path $backendRoot $_) })
  if ($present.Count -gt 0) {
    # Samme dummy-env som CI (ci.yml): moduler som discordNotifier.js opretter en
    # Supabase-klient ved import og crasher uden URL. Uden dette gav en lokal koersel
    # falsk NO-GO paa seasonTransition.test.js (22/10). Eksisterende vaerdier roeres ikke,
    # og intet af det rammer en database (testene er DB-frie).
    $dummyEnv = @{ SUPABASE_URL = "https://example.supabase.co"; SUPABASE_SERVICE_KEY = "test-service-key"; SUPABASE_ANON_KEY = "test-anon-key" }
    $setDummy = @($dummyEnv.Keys | Where-Object { -not [Environment]::GetEnvironmentVariable($_) })
    foreach ($k in $setDummy) { [Environment]::SetEnvironmentVariable($k, $dummyEnv[$k]) }
    Push-Location $backendRoot
    try {
      $testOut = & $nodeCmd.Source --test @present 2>&1
      $testExit = $LASTEXITCODE
    } finally {
      Pop-Location
      foreach ($k in $setDummy) { [Environment]::SetEnvironmentVariable($k, $null) }
    }
    $summaryLine = @($testOut) | Where-Object { $_ -match '^ℹ (tests|pass|fail) ' }
    $summaryLine | ForEach-Object { Write-Host "  $_" }
    if ($testExit -eq 0) {
      $ok += "Saesonskifte-kaedens unit-tests groenne ($($present.Count) filer)"
      Write-Host "  [ok] $($present.Count) test-filer groenne" -ForegroundColor Green
    } else {
      $failLines = @($testOut) | Where-Object { $_ -match '(?i)^not ok|✖|AssertionError' } | Select-Object -First 6
      $fail += "Saesonskifte-kaedens unit-tests FEJLER. Foerste fejl: $([string]::Join(' | ', @($failLines)))"
      Write-Host "  [NO-GO] unit-tests fejler:" -ForegroundColor Red
      @($testOut) | Select-Object -Last 20 | ForEach-Object { Write-Host "    $_" -ForegroundColor Red }
    }
  }
}

# --- 2b. Kalender-scorecard: pakkerens output mod docs/CALENDAR_RULES.md (#4215) ---
# #4176 punkt 3 kraever scorecardet TRE steder: CI mod pakkerens output (findes,
# .github/workflows/calendar-scorecard-gate.yml), saesonskifte-preflighten (HER,
# tilfoejet i denne PR) og verify-invariants mod prod (staar stadig aaben, se
# #4215-PR-body -- calendarScorecard4218.mjs kan i dag KUN maale offline/fixture,
# raceRouteRealismScorecard.js's --mod-prod fra #4219 er en anden gate).
Write-Section "Kalender-scorecard -- pakkerens output mod docs/CALENDAR_RULES.md (#4215)"

$scorecardScript = Join-Path $backendRoot "scripts\dev\calendarScorecard4218.mjs"
if ($SkipTests) {
  Write-Host "  [skip] -SkipTests sat -- sprunget over" -ForegroundColor Yellow
  $warn += "Kalender-scorecard sprunget over (-SkipTests) -- koer uden flaget foer den rigtige cutover."
} elseif (-not $nodeCmd) {
  $warn += "Kalender-scorecard sprunget over -- node mangler."
} elseif (-not (Test-Path $scorecardScript)) {
  $warn += "Kalender-scorecard ikke fundet ($scorecardScript) -- muligvis omdoebt/flyttet. Ret stien i dette script."
  Write-Host "  [warn] scriptet findes ikke: $scorecardScript" -ForegroundColor Yellow
} else {
  # 100 % offline (fixture + rene funktioner) -- ingen secrets, ingen prod-adgang,
  # samme mekanik som CI-gaten. Scriptet tager i dag INGEN --season-flag: dets
  # first-day/days-defaults er S3s ejer-besluttede parametre (25/8), saa maalingen er
  # PRAECIS relevant naar ToSeasonNumber=3 og et REGRESSIONS-tjek af selve pakkeren
  # for enhver anden overgang (parametrisering til vilkaarlig ToSeason er ikke bygget
  # her -- se PR-body).
  Push-Location $backendRoot
  try {
    $scOut = & $nodeCmd.Source $scorecardScript 2>&1
    $scExit = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  $domLinje = @($scOut) | Where-Object { $_ -match '^SAMLET:' } | Select-Object -First 1
  if ($domLinje) { Write-Host "  $domLinje" }

  if ($ToSeasonNumber -eq 3) {
    if ($scExit -eq 0) {
      $ok += "Kalender-scorecard (#4215) groent mod S3-parametrene -- den planlagte kalender overholder docs/CALENDAR_RULES.md."
      Write-Host "  [ok] scorecard groent" -ForegroundColor Green
    } else {
      $fail += "Kalender-scorecard (#4215) er ROEDT for S3: den kalender der ville blive skrevet bryder docs/CALENDAR_RULES.md. Se detaljer i den fulde koersel: node scripts/dev/calendarScorecard4218.mjs (fra backend/)."
      Write-Host "  [NO-GO] scorecard roedt -- se node scripts/dev/calendarScorecard4218.mjs for detaljer" -ForegroundColor Red
      @($scOut) | Select-Object -Last 15 | ForEach-Object { Write-Host "    $_" -ForegroundColor Red }
    }
  } else {
    # scorecardet er stadig hardkodet til S3s dato/katalog-parametre og maaler derfor
    # IKKE S$ToSeasonNumber's kommende kalender -- kun at pakkeren/generatoren selv
    # stadig producerer en gyldig kalender under de kendte parametre. Behandles derfor
    # som advisory (warn), ikke NO-GO, for enhver anden overgang end S2->S3.
    if ($scExit -eq 0) {
      $ok += "Kalender-scorecard groent mod S3s hardkodede parametre (regressions-tjek af pakkeren -- IKKE en maaling af S$ToSeasonNumber, scriptet tager endnu ingen --season-parameter for en vilkaarlig fremtidig saeson)."
      Write-Host "  [ok] scorecard groent (regressions-tjek, ikke S$ToSeasonNumber-specifik)" -ForegroundColor Green
    } else {
      $warn += "Kalender-scorecard er ROEDT mod S3s hardkodede parametre. Ikke noedvendigvis relevant for S$ToSeasonNumber, men indikerer at pakkeren/generatoren selv er i ustabil tilstand -- undersoeg FOER cutover uanset."
      Write-Host "  [warn] scorecard roedt mod S3-parametrene (se ovenfor)" -ForegroundColor Yellow
    }
  }
}

# --- 3. Statisk kode-tilstedevaerelse (scripts/migrationer kaeden kraever) ---
Write-Section "Kode-/script-tilstedevaerelse"

$requiredFiles = @(
  "backend/lib/seasonTransition.js",
  "backend/lib/seasonTransitionReadiness.js",
  "backend/lib/seasonStartHooks.js",
  "backend/lib/seasonFatigueReset.js",
  "backend/lib/seasonFormReset.js",
  "backend/lib/seasonCarryOver.js",
  "backend/lib/wageDeductionConfig.js",
  "backend/lib/riderSeasonAge.js",
  "backend/lib/riderProgression.js",
  "backend/lib/economyEngine.js",
  "backend/lib/tierCalendarMaterializer.js",
  "backend/lib/autoCalendarFlag.js",
  "backend/scripts/backfillSeasonAchievements.js",
  "backend/scripts/generateSeasonEntries.js",
  "backend/scripts/simulateSeasonTransitionDryRun.js",
  "database/2026-07-26-2863-season-honours.sql"
)
$missingFiles = @()
foreach ($f in $requiredFiles) {
  $full = Join-Path $repoRoot $f
  if (Test-Path $full) {
    Write-Host "  [ok] $f"
  } else {
    $missingFiles += $f
    Write-Host "  [NO-GO] mangler: $f" -ForegroundColor Red
  }
}
if ($missingFiles.Count -eq 0) {
  $ok += "Alle $($requiredFiles.Count) forventede filer/scripts findes"
} else {
  $fail += "Manglende fil(er) i cutover-kaeden: $($missingFiles -join ', ')"
}

# --- 4. Ikke-idempotente faser: claim-guard-check (kode-niveau, selv-opdaterende) ---
Write-Section "Idempotens-risiko: form-reset 'decay'-mode uden claim-guard (#3232)"

# seasonFormReset.js's egen modulkommentar erkender at 'decay' IKKE er idempotent og
# at en claim-tabel (samme moenster som academy_season_intake_runs, #2911) boer
# overvejes FOER 'decay' vaelges live -- men ingen saadan tabel er bygget endnu (grep
# nedenfor er selv-opdaterende: lander en claim-reference i filen senere, forsvinder
# denne advarsel automatisk).
$formResetFile = Join-Path $backendRoot "lib\seasonFormReset.js"
if (Test-Path $formResetFile) {
  $hasClaimGuard = Select-String -Path $formResetFile -Pattern "claim" -Quiet
  if ($hasClaimGuard) {
    $ok += "seasonFormReset.js refererer en claim-guard -- verificer stadig manuelt at den daekker 'decay'."
    Write-Host "  [ok] claim-reference fundet i seasonFormReset.js -- verificer manuelt at den er komplet" -ForegroundColor Green
  } else {
    $warn += "seasonFormReset.js har INGEN claim-guard. Hvis app_config.season_form_reset_mode='decay' ved cutover: en gen-koersel af 'Udfoer saesonskifte' (fx efter en fejlet fase) decayer formen EN GANG TIL (ikke idempotent, jf. filens egen modulkommentar). Verificer LIVE mode i MANUELLE PROD-TJEK nedenfor -- er den 'decay', tag eksplicit stilling (owner-go til at 'transitionen koeres kun ÉN gang' som accepteret drift, ELLER byg claim-guarden foerst, ELLER skift mode til 'off'/'baseline' for denne cutover)."
    Write-Host "  [warn] ingen claim-guard i seasonFormReset.js -- 'decay' er IKKE sikker mod gen-koersel" -ForegroundColor Yellow
  }
} else {
  $warn += "seasonFormReset.js ikke fundet -- claim-guard-check sprunget over."
}

# --- 5. Kendte aabne GitHub-issues der skaerer direkte ind i denne cutover ---
Write-Section "Kendte aabne risici (GitHub-issue-state, live)"

if ($SkipGh) {
  Write-Host "  [skip] -SkipGh sat" -ForegroundColor Yellow
  $manual += "GitHub-issue-state (#2164/#3114/#2840) ikke tjekket (-SkipGh) -- tjek manuelt: gh issue view <N>."
} else {
  $issueChecks = @(
    @{ N = 2164; Desc = "D3->D4-nedrykning: EKSPLICIT regel (ikke kun data-gate). Data 3-4/8 viser ALLE 4 D3-puljer 24/24 aegte -> poolAllReal-gaten fyrer for aegte ved denne cutover, uanset om #2164 er lukket. Destinations-D4-puljer (league_division_id 8-15) havde allerede aegte managere + fulde S2-kalendere maalt 4/8 -- lavere risiko end issuets raa tekst antyder, men acceptkriterierne er stadig utjekkede." }
    @{ N = 3114; Desc = "HISTORISK (#4075, 21/8): monument-sentinelen er fjernet -- monumenter har normal game_day og binder som alle andre loeb. Tjek kun at S3-kalenderen IKKE har game_day >= 100000-raekker." }
    @{ N = 2840; Desc = "Loen pr. dag vs. season_upfront: ejer valgte 'B - vent til foerste payroll observeret' 26/7. wage_deduction_mode='season_upfront' maalt 4/8 (sikker default). Hvis en flip til 'daily' er planlagt TIL netop denne cutover: kraever dry-run + owner-go FOERST, og skiftet maa KUN ske praecis ved saesongraensen (aldrig midt i en sæson, jf. wageDeductionConfig.js's egen advarsel)." }
    @{ N = 3266; Desc = "Claim-guard mod dobbelt decay-koersel i seasonFormReset. season_form_reset_mode='decay' maalt 4/8 (IKKE idempotent ved gen-koersel af transitionen). Er dette issue stadig aabent til cutover-dagen: se sektion 4 ('Idempotens-risiko') ovenfor -- byg guarden, skift mode, eller faa et eksplicit engangs-accept fra ejeren." }
  )
  foreach ($c in $issueChecks) {
    $issueJson = Invoke-GhWithRetry @('issue', 'view', "$($c.N)", '--json', 'state,title') -TolerateFailure
    if (-not $issueJson) {
      $manual += "#$($c.N): kunne ikke slaa op via gh (auth/netvaerk) -- tjek manuelt: gh issue view $($c.N). $($c.Desc)"
      Write-Host "  [warn] #$($c.N) kunne ikke slaas op via gh" -ForegroundColor Yellow
      continue
    }
    try { $issueObj = ($issueJson -join "`n") | ConvertFrom-Json } catch { $issueObj = $null }
    if ($issueObj -and $issueObj.state -eq "CLOSED") {
      $ok += "#$($c.N) ('$($issueObj.title)') er LUKKET -- risikoen er formentlig adresseret, men verificer at fixet daekker denne cutover."
      Write-Host "  [ok] #$($c.N) lukket: $($issueObj.title)" -ForegroundColor Green
    } elseif ($issueObj) {
      $warn += "#$($c.N) ('$($issueObj.title)') er STADIG AABENT. $($c.Desc)"
      Write-Host "  [warn] #$($c.N) aabent: $($issueObj.title)" -ForegroundColor Yellow
    }
  }
}

# --- 6. #1688 / FIRST_PROMOTION_RELEGATION_SEASON hard-gate (kode-check, ROERER intet) ---
Write-Section "Op-/nedrykningsgate (FIRST_PROMOTION_RELEGATION_SEASON, LAESES kun)"

$economyConstantsFile = Join-Path $backendRoot "lib\economyConstants.js"
$gateMatch = Select-String -Path $economyConstantsFile -Pattern "FIRST_PROMOTION_RELEGATION_SEASON\s*=\s*(\d+)" -ErrorAction SilentlyContinue
if ($gateMatch) {
  $gateSeason = [int]$gateMatch.Matches[0].Groups[1].Value
  if ($ToSeasonNumber -ge $gateSeason) {
    $ok += "FIRST_PROMOTION_RELEGATION_SEASON=$gateSeason <= toSeason $ToSeasonNumber -- normal op/nedrykning KOERER (season_end_skip_division_movement skal vaere 'off', tjek MANUELLE PROD-TJEK)."
    Write-Host "  [ok] gate=$gateSeason <= S$ToSeasonNumber -- op/nedrykning forventes at koere normalt (ikke skippet som ved S1->S2's komprimering)" -ForegroundColor Green
  } else {
    $warn += "FIRST_PROMOTION_RELEGATION_SEASON=$gateSeason > toSeason $ToSeasonNumber -- op/nedrykning springes over af koden selv for denne cutover."
  }
} else {
  $warn += "Kunne ikke laese FIRST_PROMOTION_RELEGATION_SEASON fra economyConstants.js -- verificer manuelt."
}

# --- Manuelle PROD-tjek (SELECT-only, koer via Supabase MCP FOER cutover) ---
Write-Section "MANUELLE PROD-TJEK (kopiér til Supabase MCP execute_sql -- scriptet koerer dem IKKE selv)"

$manual += "Flag-tilstand (forvent: engine-flags 'on', season_end_skip_division_movement 'off', auto_calendar_enabled fravaerende/off MEDMINDRE transitionen bevidst skal bygge S$ToSeasonNumber-kalenderen selv):"
$sqlFlags = @"
select key, value from app_config where key in (
  'stage_scheduler_enabled','race_engine_v2_enabled','auto_prize_enabled',
  'auto_entry_generator_enabled','auto_calendar_enabled',
  'season_fatigue_reset_enabled','season_academy_intake_enabled',
  'season_form_reset_mode','season_form_reset_decay_target','season_form_reset_decay_factor',
  'wage_deduction_mode','season_end_skip_division_movement'
) order by key;
"@
Write-Host $sqlFlags

$manual += "Saeson-raekker (forvent: fromSeason $FromSeasonNumber 'active', toSeason $ToSeasonNumber MANGLER helt eller er 'upcoming' -- mangler den, OPRETTER transitionen den fra bunden, ANDERLEDES end S1->S2 hvor S2 laa klar):"
$sqlSeasons = @"
select number, status, start_date, end_date from seasons order by number;
"@
Write-Host $sqlSeasons

# #6795: puljer der pensioneres ved skiftet (maalstrukturen, calendarTargetStructure.js) har
# stadig retired_at is null og ingen loeb, hvis kalenderen er bygget med --target-structure
# FOER "Afslut saeson". De maa ikke vises som huller. Reglen (tier + antal aktive puljer paa
# pool_index) laeses fra calendarTargetStructure.js via scripts/preflight-season-cutover-structure.mjs.
$seniorPoolsCte = "with senior_pools as (select d.*, false as pensioneres_ved_skiftet from league_divisions d where coalesce(d.squad, 'senior') = 'senior')"
$cteWarn = $null
if ($nodeCmd) {
  $cteOut = & $nodeCmd.Source (Join-Path $PSScriptRoot "preflight-season-cutover-structure.mjs") "$ToSeasonNumber" 2>&1
  if ($LASTEXITCODE -eq 0 -and $cteOut) {
    $seniorPoolsCte = (@($cteOut) -join "`n")
  } else {
    $cteWarn = "preflight-season-cutover-structure.mjs fejlede ($(@($cteOut) -join ' ')). Pulje-SQL'en udelader IKKE puljer der pensioneres ved maalstrukturen -- en pulje der pensioneres ved skiftet kan vises som kalenderhul."
  }
} else {
  $cteWarn = "node mangler: pulje-SQL'en udelader IKKE puljer der pensioneres ved maalstrukturen -- en pulje der pensioneres ved skiftet kan vises som kalenderhul."
}
if ($cteWarn) {
  $warn += $cteWarn
  Write-Host "  [warn] $cteWarn" -ForegroundColor Yellow
}

$manual += "S$ToSeasonNumber-kalender-status (tilstands-neutral, #6781: rapportér kun. Kalenderen kan vaere bygget foer eller bygges af transitionen. Forvent at den, naar den findes, daekker ALLE aktive seniorpuljer UNDTAGEN dem der pensioneres ved skiftet (#6795, maalstrukturen i calendarTargetStructure.js; kolonnen pensioneres_ved_skiftet) -- 'pulje' = league_divisions med retired_at is null og squad senior. en pulje med kraever_kalender = true og loeb = 0 i en ellers bygget kalender er et hul (D3 uden rigtig manager har bevidst ingen kalender, #6781); 0 loeb i alt er ogsaa gyldigt, hvis transitionen bygger den selv):"
$sqlCalendar = @"
select count(*) as loeb_i_alt from races where season_id = '$toSeasonId';
-- kraever_kalender spejler poolHasCalendar (divisionCalendarGenerator.js, CALENDAR_RULES §1f):
-- D1/D2/D4 altid; D3 kun med mindst een rigtig manager. Et hul = kraever_kalender og loeb = 0.
-- #6795: pensioneres_ved_skiftet = true (pool_index-rangen, samme regel som --target-structure) kraever
-- ingen kalender og er aldrig et hul, ogsaa selvom retired_at endnu er null.
$seniorPoolsCte
select d.id, d.label, d.tier,
       (select count(*) from teams t where t.league_division_id = d.id and t.is_ai = false and not coalesce(t.is_bank, false) and not coalesce(t.is_frozen, false) and not coalesce(t.is_test_account, false)) as rigtige_managere,
       (not d.pensioneres_ved_skiftet and (d.tier in (1, 2, 4) or (select count(*) from teams t where t.league_division_id = d.id and t.is_ai = false and not coalesce(t.is_bank, false) and not coalesce(t.is_frozen, false) and not coalesce(t.is_test_account, false)) >= 1)) as kraever_kalender,
       d.pensioneres_ved_skiftet,
       count(r.id) as loeb
from senior_pools d
left join races r on r.league_division_id = d.id and r.season_id = '$toSeasonId'
where d.retired_at is null
group by d.id, d.label, d.tier, d.pensioneres_ved_skiftet
order by d.label;
"@
Write-Host $sqlCalendar

$manual += "Udestaaende S$FromSeasonNumber-loeb / pending resultater / ubetalte praemier (alle tre SKAL vaere 0 foer 'Afslut sæson'):"
$sqlOutstanding = @"
select count(*) from races where season_id='$fromSeasonId' and status != 'completed';
select count(*) from pending_race_results p join races r on r.id=p.race_id where r.season_id='$fromSeasonId' and p.status='pending';
-- #6751: kun seniorloeb udbetaler praemie; U23/junior-loeb staar altid med prize_paid_at=null.
select count(*) from races where season_id='$fromSeasonId' and status='completed' and prize_paid_at is null
  and coalesce(squad, 'senior') = 'senior';
"@
Write-Host $sqlOutstanding

$manual += "rider_rankings_mv-afstemning (matview skal matche raa resultater FOER honours-migrationen laeses paa /seasons):"
$sqlMv = @"
select matview_group, refreshed_at, now() - refreshed_at as age
from matview_refresh_heartbeat where matview_group = 'ranking';
select
  (select sum(points) from rider_rankings_mv where season_id='$fromSeasonId') as mv_points,
  (select sum(rr.points_earned) from race_results rr join races r on r.id=rr.race_id
     where r.season_id='$fromSeasonId' and rr.rider_id is not null) as raw_points;
"@
Write-Host $sqlMv

$manual += "Pension-kandidater (maalt paa AFSLUTTET S$FromSeasonNumber-alder = referenceaar $fromSeasonRefYear, jf. riderProgression.js's age-1-regel):"
$sqlPension = @"
select
  count(*) filter (where ($fromSeasonRefYear - extract(year from r.birthdate)::int) between 36 and 39) as window_36_39,
  count(*) filter (where ($fromSeasonRefYear - extract(year from r.birthdate)::int) >= 40) as guaranteed_40plus
from riders r join teams t on t.id = r.team_id
where r.is_retired = false and r.is_academy = false
  and t.is_ai = false and not t.is_bank and not t.is_frozen and not t.is_test_account;
"@
Write-Host $sqlPension

$manual += "Divisions-/pulje-sammensaetning (D1-foerste-oprykning + D3->D4-relegations-omfang -- se #3114/#2164 ovenfor):"
$sqlDivisions = @"
select division, count(*) filter (where is_ai=false and not is_bank and not is_frozen and not is_test_account) as real_teams,
       count(*) filter (where is_ai=true) as ai_teams
from teams group by division order by 1;

select league_division_id, count(*) filter (where is_ai=false and not is_bank and not is_frozen and not is_test_account) as real,
       count(*) filter (where is_ai=true) as ai
from teams where division=3 group by 1 order by 1;
-- puljer med real=24/ai=0 relegerer for AEGTE denne cutover (poolAllReal-gaten, processDivisionEnd).
-- En D3-pulje med AI-hold relegerer INGEN til D4 (Div4-udskydelsen i processDivisionEnd).

-- #6751: senior-puljetraeet som buildPoolTree ser det (uden pensionerede puljer, ratio =
-- puljer(T+1)/puljer(T) -- S4-formen 1/2/4/4 giver D3->D4 = 1:1, ikke 1:2):
-- #6795: pensioneres_ved_skiftet = pulje der pensioneres ved maalstrukturen (retired_at er endnu null).
$seniorPoolsCte
select d.tier, d.pool_index, d.id, d.pensioneres_ved_skiftet,
       count(t.id) filter (where not t.is_ai and not coalesce(t.is_bank, false)) as real,
       count(t.id) filter (where t.is_ai) as ai,
       count(t.id) filter (where t.is_ai) = 0 and count(t.id) >= 24 as pool_all_real
from senior_pools d left join teams t on t.league_division_id = d.id
where d.retired_at is null
group by d.tier, d.pool_index, d.id, d.pensioneres_ved_skiftet order by d.tier, d.pool_index;

-- Har destinations-D4-puljerne en kalender for S$ToSeasonNumber (races har ingen division-kolonne)?
-- #6795: puljer der pensioneres ved skiftet er ikke destinationer og udelades.
$seniorPoolsCte
select d.pool_index, count(r.id) from senior_pools d
left join races r on r.league_division_id = d.id and r.season_id = '$toSeasonId'
where d.tier = 4 and d.retired_at is null and not d.pensioneres_ved_skiftet
group by 1 order by 1;
"@
Write-Host $sqlDivisions

$manual += "Aktive mennesker pr. pool (7 d) -- epic #4592 (inaktiv-manager, ejer-design 2/9). Del 2 (parkering af inaktive hold ved S4) er IKKE bygget endnu -- dette er kun rapportering, saa ejeren ser tallet foer S4-parkeringen designes/bygges. Definitionen (30 dage = inaktiv) matcher backend/lib/managerActivity.js; samme opgoerelse kan koeres read-only via 'node scripts/dormantTeamsReport.js' eller docs/audits/dormant-teams-s3-template.sql:"
$sqlActivePerPool = @"
select t.division,
       coalesce(ld.label, '(ukendt pulje ' || t.league_division_id || ')') as pool_label,
       count(*) as total_teams,
       count(*) filter (where u.last_seen is not null and now() - u.last_seen <= interval '7 days') as active_7d,
       count(*) filter (where u.last_seen is not null and now() - u.last_seen > interval '7 days' and now() - u.last_seen < interval '30 days') as away_8_30d,
       count(*) filter (where u.last_seen is null or now() - u.last_seen >= interval '30 days') as dormant_30d,
       count(*) filter (where t.is_frozen) as already_frozen
from teams t
left join league_divisions ld on ld.id = t.league_division_id
left join users u on u.id = t.user_id
where t.is_ai = false and t.is_bank = false and t.is_test_account = false
group by t.division, pool_label
order by t.division, pool_label;
"@
Write-Host $sqlActivePerPool

$manual += "Readiness-gate (API, ikke SQL): GET /api/admin/season-transition/preview -- alle checks groenne undtagen evt. no_active_auctions (med auctions_cross_season_8875 taendt taeller kun auktioner paa pensionister; kryds-tjek mod pensions-listen ovenfor foer force=true)."

# --- Summary + JSON-state ---
Write-Section "Sammenfatning"
Write-Host "  $($ok.Count) ok / $($warn.Count) advarsler / $($fail.Count) NO-GO / $($manual.Count) manuelle prod-tjek udestaar"

if ($fail.Count -gt 0) {
  Write-Host ""
  Write-Host "NO-GO-aarsager:" -ForegroundColor Red
  $fail | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
}
if ($warn.Count -gt 0) {
  Write-Host ""
  Write-Host "Advarsler (ikke blokerende for scriptets GO, men laes dem):" -ForegroundColor Yellow
  $warn | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow }
}
Write-Host ""
Write-Host "Manuelle prod-tjek der SKAL koeres via Supabase MCP foer 'Afslut sæson':" -ForegroundColor Cyan
Write-Host "  ($($manual.Count) blokke printet ovenfor i 'MANUELLE PROD-TJEK')"

$stateDir = Join-Path $repoRoot ".codex.local"
if (-not (Test-Path $stateDir)) { New-Item -ItemType Directory -Path $stateDir -Force | Out-Null }
$stateFile = Join-Path $stateDir "season-cutover-preflight.json"
[ordered]@{
  timestamp        = (Get-Date).ToString("o")
  hostname         = $env:COMPUTERNAME
  repoRoot         = $repoRoot
  fromSeasonNumber = $FromSeasonNumber
  toSeasonNumber   = $ToSeasonNumber
  fromSeasonId     = $fromSeasonId
  toSeasonId       = $toSeasonId
  okCount          = $ok.Count
  warnCount        = $warn.Count
  failCount        = $fail.Count
  manualCount      = $manual.Count
  ok               = $ok
  warnings         = $warn
  failures         = $fail
  manualChecks     = $manual
  go               = ($fail.Count -eq 0)
} | ConvertTo-Json -Depth 5 | Out-File -FilePath $stateFile -Encoding utf8
Write-Host ""
Write-Host "  State skrevet: $stateFile"

if ($fail.Count -gt 0) {
  Write-Host ""
  Write-Host "[NO-GO] Loes NO-GO-aarsagerne ovenfor og koer scriptet igen." -ForegroundColor Red
  exit 1
}

Write-Host ""
Write-Host "[GO] Kode + tests + tooling er klar. Koer 'MANUELLE PROD-TJEK'-blokkene via Supabase MCP og laes advarslerne FOER 'Afslut sæson' klikkes -- dette er IKKE en 'prod-data er groen'-garanti." -ForegroundColor Green
exit 0
