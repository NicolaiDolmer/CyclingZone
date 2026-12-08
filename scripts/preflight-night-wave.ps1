# preflight-night-wave.ps1
#
# GO/NO-GO-gate foer en natbolge (multiagent-fleet om natten) launches.
# Baggrund: natbolge 3 (11/6) blev claimet men aldrig koert — Windows Modern
# Standby suspenderede PC'en 4 min efter claim. Dette script goer "PC'en
# overlever natten + fleet kan koere" til en maskinel kontrol i stedet for
# huskeregler. Runbook: docs/NIGHT_WAVE_RUNBOOK.md
#
# Checks:
#   1. Windows standby/hibernate AC-timeout = 0 (ellers NO-GO; -Fix retter)
#   2. gh auth + GraphQL-probe m. retry (kalibrerer kendt ~40% 401-rate)
#   3. Frisk origin/main (fetch --prune; dirty tree = warn, fetch-fail = NO-GO)
#   4. Worktree-hygiejne (dry-run prune-rapport) + ledig disk (< MinFreeDiskGB = NO-GO)
#   5. Toolchain: node + gh + node_modules i main-checkout
#   6. origin/main test-sanity: frontend 'node --test' mod basen (roed base = NO-GO)
#      — forhindrer at en hel fleet brancher fra en roed origin/main (natbolge 23/6)
#   7. -StartKeepAwake (#4918): starter scripts/keep-awake.ps1 i eget vindue ved GO,
#      idempotent (PID-fil i .codex.local/keep-awake.pid) - ingen ny proces hvis en
#      allerede koerer. Springes over ved NO-GO.
#
# Idempotent og read-only som default; -Fix aendrer KUN powercfg-timeouts.
# Skriver JSON-summary til .codex.local/night-wave-preflight.json.
#
# Exit 0 = GO (launch bolgen i SAMME tur som ejer-go), Exit 1 = NO-GO.
#
# Brug:
#   pwsh -File scripts/preflight-night-wave.ps1          # read-only kontrol
#   pwsh -File scripts/preflight-night-wave.ps1 -Fix     # ret standby/hibernate + re-check
#   pwsh -File scripts/preflight-night-wave.ps1 -SkipPrune  # spring worktree-dry-run over (hurtigere)
#   pwsh -File scripts/preflight-night-wave.ps1 -Fix -StartKeepAwake  # + auto-start keep-awake ved GO

param(
  [switch] $Fix,
  [switch] $SkipPrune,
  [int] $MinFreeDiskGB = 10,
  [int] $GhProbeAttempts = 5,
  # #4918: start scripts/keep-awake.ps1 automatisk ved GO, i eget vindue, saa
  # keep-awake ikke er et separat manuelt trin orkestratoren kan glemme midt i
  # launch-travlheden. Eksplicit switch (ikke auto-on for S0-maskiner uden
  # spoergsmaal): S0-tellen i sektion 1 er allerede synlig i output, og at
  # starte en langtidsproces uden at blive bedt om det er en overraskelse
  # foerste gang scriptet koeres til noget andet end en natboelge (fx en
  # almindelig dagbolge-preflight uden behov for keep-awake).
  [switch] $StartKeepAwake
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
# Native non-zero exits skal IKKE kaste (vi tjekker $LASTEXITCODE selv overalt).
# Default er $false i PS 7.6, men nogle PC'er/profiler saetter den $true — saa
# en roed 'node --test' (check 6) ville afbryde scriptet i stedet for NO-GO-branchet.
$PSNativeCommandUseErrorActionPreference = $false

# Delt gh-retry-wrapper (#1285) — GraphQL-proben genbruger Test-GhGraphqlWithRetry
# i stedet for et inline retry-loop her.
. (Join-Path $PSScriptRoot 'lib\gh-retry.ps1')

$ok = @()
$warn = @()
$fail = @()

function Write-Section($title) {
  Write-Host ""
  Write-Host "=== $title ===" -ForegroundColor Cyan
}

# --- Resolve main repo root (scriptet kan koeres fra en worktree) ---
$repoRoot = (& git -C $PSScriptRoot rev-parse --show-toplevel 2>$null)
if (-not $repoRoot) {
  Write-Host "[NO-GO] Ikke i et git-repo." -ForegroundColor Red
  exit 1
}
$repoRoot = $repoRoot.Trim() -replace "/", "\"
$gitCommonDir = (& git -C $repoRoot rev-parse --git-common-dir 2>$null)
if ($gitCommonDir) {
  $gitCommonDir = $gitCommonDir.Trim() -replace "/", "\"
  if (-not [System.IO.Path]::IsPathRooted($gitCommonDir)) {
    $gitCommonDir = [System.IO.Path]::GetFullPath((Join-Path $repoRoot $gitCommonDir))
  }
  $mainRepo = Split-Path -Parent $gitCommonDir
  if ($mainRepo -and ($mainRepo -ne $repoRoot)) {
    Write-Host "[info] Koerer fra worktree; checks gaar mod hovedrepo: $mainRepo" -ForegroundColor Yellow
    $repoRoot = $mainRepo
  }
}

# --- 1. Windows standby/hibernate ---
Write-Section "Windows standby (natbolge-3-laeringen)"

function Get-AcTimeoutSeconds([string] $settingAlias) {
  # Locale-uafhaengig parsing: output-strukturen er altid
  # Minimum / Maximum / increment / ... / Current AC index / Current DC index,
  # saa AC-indekset er NAESTSIDSTE 0x-hex-match (DC er sidste) — uanset sprog.
  $out = & powercfg /query SCHEME_CURRENT SUB_SLEEP $settingAlias 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $out) { return $null }
  $hexMatches = [regex]::Matches(($out -join "`n"), '0x[0-9A-Fa-f]{1,8}')
  if ($hexMatches.Count -lt 2) { return $null }
  return [Convert]::ToInt64($hexMatches[$hexMatches.Count - 2].Value, 16)
}

function Test-StandbyConfig {
  $standby = Get-AcTimeoutSeconds "STANDBYIDLE"
  $hibernate = Get-AcTimeoutSeconds "HIBERNATEIDLE"
  return [pscustomobject]@{ StandbyAcSec = $standby; HibernateAcSec = $hibernate }
}

$power = Test-StandbyConfig
$needsFix = (($null -ne $power.StandbyAcSec -and $power.StandbyAcSec -ne 0) -or
             ($null -ne $power.HibernateAcSec -and $power.HibernateAcSec -ne 0))

if ($needsFix -and $Fix) {
  Write-Host "  [fix] Saetter standby-timeout-ac 0 + hibernate-timeout-ac 0..." -ForegroundColor Yellow
  & powercfg /change standby-timeout-ac 0
  & powercfg /change hibernate-timeout-ac 0
  $power = Test-StandbyConfig
  $needsFix = (($null -ne $power.StandbyAcSec -and $power.StandbyAcSec -ne 0) -or
               ($null -ne $power.HibernateAcSec -and $power.HibernateAcSec -ne 0))
}

$standbyDesc = if ($null -eq $power.StandbyAcSec) { "ukendt" } else { "$($power.StandbyAcSec)s" }
$hibDesc = if ($null -eq $power.HibernateAcSec) { "ukendt" } else { "$($power.HibernateAcSec)s" }
if ($needsFix) {
  $fail += "Standby/hibernate AC-timeout er ikke 0 (standby=$standbyDesc, hibernate=$hibDesc). Koer med -Fix eller: powercfg /change standby-timeout-ac 0 (evt. elevated shell)."
  Write-Host "  [NO-GO] standby AC=$standbyDesc, hibernate AC=$hibDesc — PC'en kan sove fra bolgen" -ForegroundColor Red
} elseif ($null -eq $power.StandbyAcSec -and $null -eq $power.HibernateAcSec) {
  $warn += "Kunne ikke laese powercfg-timeouts. Verificer manuelt: powercfg /query SCHEME_CURRENT SUB_SLEEP"
  Write-Host "  [warn] powercfg-output kunne ikke parses — verificer manuelt" -ForegroundColor Yellow
} else {
  $ok += "Standby/hibernate AC-timeout = 0 (standby=$standbyDesc, hibernate=$hibDesc)"
  Write-Host "  [ok] standby AC=$standbyDesc, hibernate AC=$hibDesc"
}

# Modern Standby (S0) tell — rapporteres altid, da S0-maskiner kan ignorere timeouts.
$sleepStates = (& powercfg /a 2>$null | Select-Object -First 6) -join " | "
Write-Host "  [info] Sleep-states: $sleepStates"

# --- 2. gh auth + GraphQL-probe ---
Write-Section "gh auth + GraphQL-probe (kendt ~40% 401-rate)"

$ghOk = $false
$ghProbeSucceededAt = 0
$ghAuthRaw = & gh auth status 2>&1
if ($LASTEXITCODE -ne 0) {
  $fail += "gh auth status fejlede. Koer 'gh auth login' / 'gh auth refresh' foer bolgen."
  Write-Host "  [NO-GO] gh auth status fejlede" -ForegroundColor Red
} else {
  # gh-auth-WARN (#1285): degraderet auth er IKKE NO-GO (proben afgoer faktisk
  # naabarhed), men flag det saa ejeren kan koere 'gh auth refresh' proaktivt.
  # Heuristik paa 'gh auth status'-output — ingen token-vaerdier laeses/dumpes.
  $ghAuthText = ($ghAuthRaw | Out-String)
  if ($ghAuthText -match '(?im)^\s*-?\s*Token scopes:\s*$' -or
      $ghAuthText -notmatch '(?i)Token scopes:') {
    $warn += "gh auth-token mangler synlige scopes (muligt fine-grained/ufuldstaendigt token) — koer 'gh auth refresh -s repo,read:org' hvis bolgen rammer 401-stoej."
    Write-Host "  [warn] gh auth-token uden synlige scopes — overvej 'gh auth refresh'" -ForegroundColor Yellow
  }
  if ($ghAuthText -match '(?i)Token:\s*gho_') {
    $warn += "gh bruger et OAuth-token (gho_) som historisk har flaket med 401 under last (#1285) — 'gh auth refresh' eller et PAT er mere stabilt til natboelger."
    Write-Host "  [warn] gh bruger OAuth-token (gho_) — historisk 401-flake under last" -ForegroundColor Yellow
  }

  $probe = Test-GhGraphqlWithRetry -Attempts $GhProbeAttempts -DelaySeconds 3
  $ghOk = $probe.Ok
  $ghProbeSucceededAt = $probe.Attempt
  if ($ghOk) {
    $ok += "gh GraphQL-probe ok (forsoeg $ghProbeSucceededAt/$GhProbeAttempts)"
    Write-Host "  [ok] GraphQL svarer (forsoeg $ghProbeSucceededAt af $GhProbeAttempts)"
    if ($ghProbeSucceededAt -gt 1) {
      $warn += "gh GraphQL kraevede $ghProbeSucceededAt forsoeg — forvent 401-stoej i bolgen; agenter SKAL bruge retry-wrapper (scripts/lib/gh-retry.{sh,ps1})."
    }
  } else {
    $fail += "gh GraphQL fejlede alle $GhProbeAttempts forsoeg. Koer 'gh auth refresh' og proev igen."
    Write-Host "  [NO-GO] GraphQL fejlede alle $GhProbeAttempts forsoeg" -ForegroundColor Red
  }
}

# --- 3. Frisk origin/main ---
Write-Section "Frisk origin/main"

$fetchOutput = & git -C $repoRoot fetch --prune origin 2>&1
if ($LASTEXITCODE -ne 0) {
  $fail += "git fetch fejlede — origin ikke naabar? ($fetchOutput)"
  Write-Host "  [NO-GO] fetch fejlede: $fetchOutput" -ForegroundColor Red
  $originMainSha = $null
} else {
  $originMainSha = (& git -C $repoRoot rev-parse --short origin/main).Trim()
  $ok += "origin/main fetched: $originMainSha"
  Write-Host "  [ok] origin/main = $originMainSha"
}

$status = & git -C $repoRoot status --porcelain
if ([string]::IsNullOrWhiteSpace(($status -join ""))) {
  $ok += "Main-checkout er rent"
  Write-Host "  [ok] main-checkout rent"
} else {
  $lines = @(@($status) | Where-Object { $_ })
  $warn += "Main-checkout har $($lines.Count) aendret/untracked fil(er) — bolge-agenter brancher fra origin/main, saa det blokerer ikke, men verificer at intet skal committes foerst."
  Write-Host "  [warn] $($lines.Count) aendret/untracked fil(er) i main-checkout:" -ForegroundColor Yellow
  $lines | Select-Object -First 5 | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
}

# --- 4. Worktree-hygiejne + disk ---
Write-Section "Worktree-hygiejne + disk"

$worktreeLines = & git -C $repoRoot worktree list --porcelain 2>$null
$worktreeCount = @($worktreeLines | Where-Object { $_ -like "worktree *" }).Count
Write-Host "  [info] $worktreeCount aktive worktrees"

if (-not $SkipPrune) {
  try {
    Write-Host "  Dry-run af prune-merged-worktrees (rapport, intet slettes)..."
    $pruneOut = & pwsh -NoProfile -File (Join-Path $PSScriptRoot "prune-merged-worktrees.ps1") -RepoRoot $repoRoot 2>&1
    $pruneTail = @($pruneOut) | Select-Object -Last 4
    $pruneTail | ForEach-Object { Write-Host "    $_" }
    $ok += "Worktree-prune dry-run koert ($worktreeCount worktrees)"
  } catch {
    $warn += "prune-merged-worktrees dry-run fejlede ($($_.Exception.Message)) — ikke blokerende."
    Write-Host "  [warn] prune dry-run fejlede: $($_.Exception.Message)" -ForegroundColor Yellow
  }
} else {
  Write-Host "  [skip] prune dry-run sprunget over (-SkipPrune)"
}

$drive = Get-PSDrive -Name C
$freeGB = [math]::Round($drive.Free / 1GB, 1)
if ($freeGB -lt $MinFreeDiskGB) {
  $fail += "Kun $freeGB GB ledig paa C: (krav: $MinFreeDiskGB GB). Koer 'npm run cleanup:worktrees:run' eller ryd op foer bolgen."
  Write-Host "  [NO-GO] $freeGB GB ledig paa C: (< $MinFreeDiskGB GB)" -ForegroundColor Red
} else {
  $ok += "$freeGB GB ledig paa C:"
  Write-Host "  [ok] $freeGB GB ledig paa C:"
}

# --- 5. Toolchain ---
Write-Section "Toolchain (main-checkout)"

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
  $nodeVersion = (& $nodeCmd.Source --version).Trim()
  $ok += "node $nodeVersion"
  Write-Host "  [ok] node $nodeVersion"
} else {
  $fail += "node ikke fundet paa PATH — bolge-agenter kan ikke koere tests/builds."
  Write-Host "  [NO-GO] node ikke fundet" -ForegroundColor Red
}

# #3367: sundhed, ikke blot eksistens. En halvfaerdig eller udhulet install
# bestaar Test-Path og fejler foerst som ERR_MODULE_NOT_FOUND midt i boelgen.
# npm efterlader altid node_modules\.package-lock.json efter et fuldfoert install.
foreach ($dir in @("node_modules", "frontend\node_modules", "backend\node_modules")) {
  $full = Join-Path $repoRoot $dir
  $manifest = Join-Path $full ".package-lock.json"
  $hasPkgs = (Test-Path $full) -and (@(Get-ChildItem $full -Directory -ErrorAction SilentlyContinue).Count -gt 0)
  if ($hasPkgs -and (Test-Path $manifest)) {
    $ok += "$dir sund"
    Write-Host "  [ok] $dir sund"
  } elseif ($hasPkgs) {
    $warn += "$dir mangler .package-lock.json (ufuldstaendig install) — koer 'npm run sync-deps' i main-checkout."
    Write-Host "  [warn] $dir ufuldstaendig (ingen .package-lock.json)" -ForegroundColor Yellow
  } else {
    $warn += "$dir mangler/tom i main-checkout — koer 'npm run sync-deps' hvis orkestratoren skal koere tests lokalt."
    Write-Host "  [warn] $dir mangler eller tom" -ForegroundColor Yellow
  }
}

# Ingen worktree maa junctione ind i hoved-checkoutets node_modules (#3367).
# Findes en saadan junction, er den gamle setup-sti stadig i brug og et enkelt
# `npm ci` i det worktree kan toemme main midt i boelgen.
$legacyJunctions = @()
foreach ($line in (& git -C $repoRoot worktree list --porcelain 2>$null)) {
  if ($line -notmatch '^worktree ') { continue }
  $wtPath = $line.Substring(9).Trim() -replace '/','\'
  if ([System.IO.Path]::GetFullPath($wtPath) -eq [System.IO.Path]::GetFullPath($repoRoot)) { continue }
  foreach ($pkg in @("node_modules", "frontend\node_modules", "backend\node_modules")) {
    $nm = Join-Path $wtPath $pkg
    $item = Get-Item $nm -Force -ErrorAction SilentlyContinue
    if (-not $item) { continue }
    if (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
    $target = $item.LinkTarget
    if ($target -and ([System.IO.Path]::GetFullPath($target)).StartsWith(([System.IO.Path]::GetFullPath($repoRoot)), [StringComparison]::OrdinalIgnoreCase)) {
      $legacyJunctions += "$wtPath\$pkg -> $target"
    }
  }
}
if ($legacyJunctions.Count -gt 0) {
  $warn += "$($legacyJunctions.Count) worktree-junction(s) peger ind i hoved-checkoutet (#3367). Koer 'pwsh -File scripts/setup-worktree.ps1 -WorktreeRoot <wt> -Rebuild' i dem, eller ryd dem med 'npm run cleanup:worktrees:run'."
  Write-Host "  [warn] $($legacyJunctions.Count) legacy-junction(s) ind i main:" -ForegroundColor Yellow
  foreach ($lj in ($legacyJunctions | Select-Object -First 5)) { Write-Host "         $lj" -ForegroundColor Yellow }
} else {
  $ok += "ingen worktree-junctions ind i hoved-checkoutet"
  Write-Host "  [ok] ingen worktree-junctions ind i hoved-checkoutet"
}

# --- 6. origin/main test-sanity (forhindrer at en fleet arver en roed base) ---
Write-Section "origin/main test-sanity (frontend node --test)"

# Natbolge 2026-06-23 (wf_8f8a17e2-dc5): alle 16 fleet-agenter branchede fra en
# roed origin/main (patchNotes.js v5.97 brugte ugyldig category "added" → frontend
# node --test braek), saa den required CI-check 'frontend-build' blev roed paa ALLE
# 15 PR'er. Det lignede 15 separate regressioner og kraevede en unblocker-PR (#1772)
# + branch-rebases. Dette check koerer den hurtige, deterministiske gate (frontend
# node --test, ~2s) mod origin/main FOER launch, saa en roed base fanges som NO-GO.
#
# Holdt let bevidst: KUN frontend node --test. Build udeladt (CI's required
# 'frontend-build' daekker det; node --test fanger samme kontrakt-fejlklasse paa ~2s);
# backend node --test udeladt (~17s, og incident'en var frontend). Vi tester KUN naar
# arbejdstraeets frontend/ er identisk med origin/main (saa vi faktisk tester den base
# agenterne brancher fra) — afviger den, kan vi ikke teste basen uden at materialisere
# den (worktree-isolation), saa det downgrades til en handlingsorienteret WARN.

$mainTestStatus = "skip"
$feNodeModules = Join-Path $repoRoot "frontend\node_modules"
$mainTestSkip = $null
if (-not $originMainSha) {
  $mainTestSkip = "origin/main blev ikke fetched (se fetch-fejl ovenfor)"
} elseif (-not $nodeCmd) {
  $mainTestSkip = "node ikke paa PATH"
} elseif (-not ((Test-Path $feNodeModules) -and (@(Get-ChildItem $feNodeModules -Directory -ErrorAction SilentlyContinue).Count -gt 0))) {
  $mainTestSkip = "frontend/node_modules mangler — koer 'npm run sync-deps'"
}

if ($mainTestSkip) {
  $warn += "Kunne ikke test-sanity'e origin/main: $mainTestSkip. Verificer manuelt foer launch: cd frontend; node --test."
  Write-Host "  [warn] springer over: $mainTestSkip" -ForegroundColor Yellow
} else {
  # Er arbejdstraeets frontend/ identisk med origin/main's frontend/? (exit 0 = ja, 1 = nej)
  & git -C $repoRoot diff --quiet origin/main -- frontend 2>$null
  $diffExit = $LASTEXITCODE
  if ($diffExit -eq 0) {
    Write-Host "  [info] frontend/ er identisk med origin/main ($originMainSha) — koerer node --test (~2s)..."
    Push-Location (Join-Path $repoRoot "frontend")
    try {
      $testOut = & $nodeCmd.Source ../scripts/run-verification.mjs node --test 2>&1
      $testExit = $LASTEXITCODE
    } finally {
      Pop-Location
    }
    if ($testExit -eq 0) {
      $mainTestStatus = "green"
      $ok += "origin/main frontend node --test groen"
      Write-Host "  [ok] origin/main frontend node --test groen" -ForegroundColor Green
    } else {
      $mainTestStatus = "red"
      $failLines = @($testOut) | Where-Object { $_ -match '(?i)(not ok|fail|✖)' } | Select-Object -First 4
      $fail += "origin/main FEJLER frontend node --test — en hel fleet ville arve en roed base (jf. natbolge 2026-06-23, #1772). Fix main FOER launch. Foerste fejl: $([string]::Join(' | ', @($failLines)))"
      Write-Host "  [NO-GO] origin/main frontend node --test FEJLER (en fleet ville arve den roede base):" -ForegroundColor Red
      @($testOut) | Select-Object -Last 14 | ForEach-Object { Write-Host "    $_" -ForegroundColor Red }
    }
  } elseif ($diffExit -eq 1) {
    $mainTestStatus = "diverged"
    $warn += "Arbejdstraeets frontend/ afviger fra origin/main ($originMainSha) — sprang direkte test-sanity over for ikke at teste forkert kode. Synk hoved-checkoutet (git checkout main; git pull) og koer preflight igen, ELLER bekraeft at seneste origin/main 'frontend-build' CI-check er groen foer launch."
    Write-Host "  [warn] frontend/ afviger fra origin/main — kan ikke teste basen direkte (synk checkout og koer igen)" -ForegroundColor Yellow
  } else {
    $mainTestStatus = "error"
    $warn += "Kunne ikke sammenligne frontend/ med origin/main (git diff exit $diffExit). Verificer origin/main manuelt foer launch."
    Write-Host "  [warn] git diff mod origin/main fejlede (exit $diffExit) — verificer manuelt" -ForegroundColor Yellow
  }
}

# --- 7. Keep-awake (valgfri, -StartKeepAwake) ---
if ($StartKeepAwake) {
  Write-Section "Keep-awake (-StartKeepAwake)"
  if ($fail.Count -gt 0) {
    Write-Host "  [skip] NO-GO ovenfor - starter ikke keep-awake foer aarsagerne er loest." -ForegroundColor Yellow
  } else {
    $stateDirEarly = Join-Path $repoRoot ".codex.local"
    if (-not (Test-Path $stateDirEarly)) { New-Item -ItemType Directory -Path $stateDirEarly -Force | Out-Null }
    $keepAwakePidFile = Join-Path $stateDirEarly "keep-awake.pid"
    $alreadyRunning = $false
    $existingPid = $null
    if (Test-Path $keepAwakePidFile) {
      $existingPidRaw = (Get-Content $keepAwakePidFile -Raw -ErrorAction SilentlyContinue)
      if ($existingPidRaw) {
        $existingPidRaw = $existingPidRaw.Trim()
        $parsedPid = 0
        if ([int]::TryParse($existingPidRaw, [ref]$parsedPid)) {
          $existingPid = $parsedPid
          $existingProc = Get-Process -Id $existingPid -ErrorAction SilentlyContinue
          if ($existingProc -and ($existingProc.ProcessName -match 'pwsh|powershell')) { $alreadyRunning = $true }
        }
      }
    }
    if ($alreadyRunning) {
      $ok += "keep-awake koerer allerede (PID $existingPid)"
      Write-Host "  [ok] keep-awake koerer allerede (PID $existingPid) - starter ikke en ny (idempotent)." -ForegroundColor Green
    } else {
      $keepAwakeScript = Join-Path $PSScriptRoot "keep-awake.ps1"
      try {
        $proc = Start-Process -FilePath "pwsh" -ArgumentList @("-NoProfile", "-File", $keepAwakeScript) -WindowStyle Minimized -PassThru
        Set-Content -Path $keepAwakePidFile -Value $proc.Id -Encoding ascii
        $ok += "keep-awake startet (PID $($proc.Id))"
        Write-Host "  [ok] keep-awake startet i eget vindue (PID $($proc.Id)) - lad vinduet staa aabent hele boelgen." -ForegroundColor Green
      } catch {
        $warn += "Kunne ikke starte keep-awake automatisk ($($_.Exception.Message)) - koer manuelt: pwsh -File scripts\keep-awake.ps1"
        Write-Host "  [warn] keep-awake kunne ikke startes automatisk: $($_.Exception.Message)" -ForegroundColor Yellow
      }
    }
  }
}

# --- Summary + JSON-state ---
Write-Section "Sammenfatning"
Write-Host "  $($ok.Count) ok / $($warn.Count) advarsler / $($fail.Count) NO-GO"

if ($fail.Count -gt 0) {
  Write-Host ""
  Write-Host "NO-GO-aarsager:" -ForegroundColor Red
  $fail | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
}
if ($warn.Count -gt 0) {
  Write-Host ""
  Write-Host "Advarsler (ikke blokerende):" -ForegroundColor Yellow
  $warn | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow }
}

$stateDir = Join-Path $repoRoot ".codex.local"
if (-not (Test-Path $stateDir)) { New-Item -ItemType Directory -Path $stateDir -Force | Out-Null }
$stateFile = Join-Path $stateDir "night-wave-preflight.json"
[ordered]@{
  timestamp           = (Get-Date).ToString("o")
  hostname            = $env:COMPUTERNAME
  repoRoot            = $repoRoot
  originMainSha       = $originMainSha
  originMainTest      = $mainTestStatus
  standbyAcSec        = $power.StandbyAcSec
  hibernateAcSec      = $power.HibernateAcSec
  ghProbeSucceededAt  = $ghProbeSucceededAt
  worktreeCount       = $worktreeCount
  freeDiskGB          = $freeGB
  okCount             = $ok.Count
  warnCount           = $warn.Count
  failCount           = $fail.Count
  failures            = $fail
  warnings            = $warn
  go                  = ($fail.Count -eq 0)
} | ConvertTo-Json -Depth 5 | Out-File -FilePath $stateFile -Encoding utf8
Write-Host ""
Write-Host "  State skrevet: $stateFile"

if ($fail.Count -gt 0) {
  Write-Host ""
  Write-Host "[NO-GO] Loes aarsagerne ovenfor og koer scriptet igen." -ForegroundColor Red
  exit 1
}

Write-Host ""
Write-Host "[GO] Preflight bestaaet. Launch bolgen i SAMME tur som ejer-go, og forlad foerst maskinen naar launch-beviset er set." -ForegroundColor Green
exit 0
