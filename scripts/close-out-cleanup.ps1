# close-out-cleanup.ps1
#
# Finder og (valgfrit) draeber efterladte baggrundsprocesser fra en boelge/session,
# rydder rene worktrees for mergede branches (#4920), og melder forældreløse
# mapper i worktree-roden (#5391 - se scripts/report-orphan-worktree-dirs.mjs,
# ALTID read-only, uanset -Execute, jf. #4924's ejer-gated sletteflow).
#
# Baggrund: ved session-luk 6/9 stod der efterladte processer: en
# "gh pr checks --watch" 2 t 45 min efter PR'en var merget, en preview-server
# paa port 5188 fra en worker, playwright-processer, og to preview-servere
# orkestratoren selv havde startet. De aad CPU (orkestratorens eget
# maalescript naaede ikke igennem paa 2 min) og saa for ejeren ud som
# "CI tager 3 timer".
#
# Hvad den finder (via CommandLine, IKKE "alle node"-processer - workers maa
# ALDRIG selv starte disse, jf. brief-reglen i make-wave-brief.mjs):
#   - gh-processer med '--watch' (gh pr checks --watch, gh run watch)
#   - vite/preview-servere (node-processer med 'vite' i kommandolinjen)
#   - playwright-processer (test-runner + headless browsere under ms-playwright)
#   - 'node --test --watch' (watch-tilstand efterladt koerende)
#   - wave-lane-watch.ps1 fra en AFSLUTTET boelge (#5142): vagten er et evigt
#     loop startet i fase 0, og doer boelgen midtvejs overlever den. Den taeller
#     KUN som efterladt naar .claude/run/wave-active.json er vaek eller udloebet
#     - en koerende boelges egen vagt maa aldrig draebes.
#
# Rører ALDRIG (eksplicit ekskluderet, uanset match ovenfor):
#   - keep-awake.ps1 (skal koere hele boelgens levetid, jf. #4918)
#   - noget der naevner 'claude' i kommandolinje/procesnavn (Claude Codes egne
#     processer - MCP-servere, subagents; at draebe dem crasher sessionen,
#     jf. scripts/hooks/protect-claude-process.sh)
#
# Sikkerhed:
#   - Default = -DryRun (lister match, draeber intet).
#   - -Execute draeber de fundne processer (Stop-Process -Force) og koerer
#     scripts/prune-merged-worktrees.ps1 -Execute.
#   - Uden -Execute koerer worktree-delen prune-merged-worktrees.ps1 i dens
#     egen dry-run (rapport, sletter intet).
#   - Junction-sikker (#6687): prune-merged-worktrees.ps1 fjerner junctions/
#     symlinks (node_modules -> hovedcheckoutens) i et worktree FOER
#     'git worktree remove', uden at foelge dem, og naegter fjernelsen hvis et
#     link ikke kan fjernes (scripts/close-out-cleanup-junctions.ps1).
#
# Brug:
#   pwsh -File scripts/close-out-cleanup.ps1              # dry-run (rapportér)
#   pwsh -File scripts/close-out-cleanup.ps1 -Execute      # udfør oprydning
#   pwsh -File scripts/close-out-cleanup.ps1 -SkipWorktreePrune  # kun processer
#
# Refs #4920, #3855.

param(
  [switch] $Execute,
  [switch] $SkipWorktreePrune,
  [string] $RepoRoot = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if (-not $RepoRoot) {
  $RepoRoot = (& git rev-parse --show-toplevel 2>$null)
  if (-not $RepoRoot) { Write-Error "Ikke i et git-repo, og ingen -RepoRoot angivet."; exit 1 }
  $RepoRoot = $RepoRoot.Trim().Replace('/', '\')
}

# Koerer der en boelge lige nu? Saa er dens lane-vagt legitim og fredet.
# En udloebet wave-active.json er en efterladt fil fra en doed session - samme
# regel som i scripts/hooks/guard-agent-spawn.sh.
$script:WaveIsActive = $false
$waveActiveFile = Join-Path $RepoRoot ".claude\run\wave-active.json"
if (Test-Path $waveActiveFile) {
  $script:WaveIsActive = $true
  try {
    $waveInfo = Get-Content $waveActiveFile -Raw | ConvertFrom-Json
    if ($waveInfo.expiresAt) {
      $expires = [datetime]::Parse($waveInfo.expiresAt)
      if ($expires -lt (Get-Date)) { $script:WaveIsActive = $false }
    }
  } catch { $script:WaveIsActive = $true }
}

$dry = -not $Execute
$mode = if ($dry) { "DRY-RUN (intet draebes/slettes - koer med -Execute)" } else { "EXECUTE" }
Write-Host "=== close-out-cleanup [$mode] ===" -ForegroundColor Cyan

# --- 1. Efterladte baggrundsprocesser ---------------------------------------
Write-Host "`n--- Processer ---" -ForegroundColor Cyan

function Test-ExcludedProcess([string]$cmdLine, [string]$procName) {
  # Ekskludér ALTID - uanset hvad andre regler matcher paa.
  if ($cmdLine -and ($cmdLine -match '(?i)keep-awake\.ps1')) { return $true }
  if ($cmdLine -and ($cmdLine -match '(?i)claude')) { return $true }
  if ($procName -and ($procName -match '(?i)^claude')) { return $true }
  # @playwright/mcp er Claude Codes EGEN Playwright-MCP-server (browser-
  # automation-vaerktoejet), ikke et efterladt e2e-testkoersel. Maalt 6/9-natten
  # under udvikling af dette script: en naiv 'playwright'-regex matchede 12
  # legitime, aktivt-brugte MCP-serverprocesser (npx @playwright/mcp) og ville
  # have crashet browser-tool-forbindelsen for denne og andre sessioner. Se
  # ogsaa den generelle 'claude'-udelukkelse ovenfor - denne er MERE specifik
  # fordi MCP-serveren ikke selv naevner 'claude' i sin kommandolinje.
  if ($cmdLine -and ($cmdLine -match '(?i)playwright[\\/\s]*mcp' -or $cmdLine -match '(?i)playwright-mcp')) { return $true }
  return $false
}

function Get-MatchReason([string]$cmdLine, [string]$procName, [string]$repoRootForMatch) {
  if (-not $cmdLine) { return $null }
  if ($procName -match '(?i)^gh(\.exe)?$' -and $cmdLine -match '(?i)--watch') {
    return "gh --watch (gh pr checks --watch / gh run watch)"
  }
  if ($cmdLine -match '(?i)\bvite\b') {
    return "vite/preview-server"
  }
  if ($cmdLine -match '(?i)playwright') {
    # Kun ægte test-koersler/headless-browsere: repo-stien, .bin\playwright,
    # 'playwright test', eller browser-cachen under ms-playwright. Uden denne
    # indsnaevring matcher regex'en ogsaa vaerktoejs-infrastruktur der ikke er
    # et testkoersel (fx en fremtidig anden playwright-* pakke).
    $isRepoTest = ($repoRootForMatch -and $cmdLine.Contains($repoRootForMatch)) -or
                  ($cmdLine -match '(?i)ms-playwright') -or
                  ($cmdLine -match '(?i)playwright\s+test') -or
                  ($cmdLine -match '(?i)node_modules[\\/]\.bin[\\/]playwright')
    if ($isRepoTest) { return "playwright (test-runner eller headless browser)" }
  }
  if ($cmdLine -match '(?i)--test' -and $cmdLine -match '(?i)--watch') {
    return "node --test --watch"
  }
  # Boelge-vagten (#5142): evigt loop startet i wave.js' fase 0. Fredet saa
  # laenge boelgen koerer; efterladt naar wave-active.json er vaek/udloebet.
  if ($cmdLine -match '(?i)wave-lane-watch\.ps1') {
    if (-not $script:WaveIsActive) { return "wave-lane-watch (boelge-vagt uden aktiv boelge)" }
  }
  return $null
}

$targets = @()
try {
  $procs = Get-CimInstance Win32_Process -ErrorAction Stop
} catch {
  Write-Host "  [warn] Kunne ikke enumerere processer via Win32_Process: $($_.Exception.Message)" -ForegroundColor Yellow
  $procs = @()
}

foreach ($p in $procs) {
  $cmdLine = $p.CommandLine
  $procName = $p.Name
  if (-not $cmdLine) { continue }
  if (Test-ExcludedProcess -cmdLine $cmdLine -procName $procName) { continue }
  $reason = Get-MatchReason -cmdLine $cmdLine -procName $procName -repoRootForMatch $RepoRoot
  if (-not $reason) { continue }
  $targets += [pscustomobject]@{
    Id = $p.ProcessId; Name = $procName; Reason = $reason
    CommandLine = if ($cmdLine.Length -gt 140) { $cmdLine.Substring(0, 140) + "..." } else { $cmdLine }
  }
}

if ($targets.Count -eq 0) {
  Write-Host "  (ingen efterladte watchers/preview/playwright-processer fundet)"
} else {
  foreach ($t in $targets) {
    $verb = if ($dry) { "[would-kill]" } else { "[kill]" }
    Write-Host ("  $verb PID $($t.Id) ($($t.Name)) - $($t.Reason)") -ForegroundColor Yellow
    Write-Host ("      $($t.CommandLine)") -ForegroundColor DarkGray
    if (-not $dry) {
      try {
        Stop-Process -Id $t.Id -Force -ErrorAction Stop
        Write-Host "      draebt." -ForegroundColor Green
      } catch {
        Write-Host "      kunne ikke draebes: $($_.Exception.Message)" -ForegroundColor Red
      }
    }
  }
}

# --- 2. Rene worktrees for mergede branches ---------------------------------
if ($SkipWorktreePrune) {
  Write-Host "`n--- Worktree-prune ---" -ForegroundColor Cyan
  Write-Host "  [skip] -SkipWorktreePrune angivet"
} else {
  Write-Host "`n--- Worktree-prune (git worktree prune + prune-merged-worktrees.ps1) ---" -ForegroundColor Cyan
  try {
    & git -C $RepoRoot worktree prune -v 2>&1 | ForEach-Object { Write-Host "  $_" }
  } catch {
    Write-Host "  [warn] 'git worktree prune' fejlede: $($_.Exception.Message)" -ForegroundColor Yellow
  }

  $pruneScript = Join-Path $PSScriptRoot "prune-merged-worktrees.ps1"
  if (Test-Path $pruneScript) {
    $pruneArgs = @{ RepoRoot = $RepoRoot }
    if ($Execute) { $pruneArgs["Execute"] = $true }
    & $pruneScript @pruneArgs
  } else {
    Write-Host "  [warn] scripts/prune-merged-worktrees.ps1 ikke fundet - sprunget over" -ForegroundColor Yellow
  }
}

# --- Gamle samtaler (ALTID kun antal, ogsaa med -Execute - #8331) ----------
Write-Host "`n--- Gamle samtaler ---" -ForegroundColor Cyan
try {
  & (Join-Path $PSScriptRoot "prune-stale-project-dirs.ps1") -CountOnly
} catch {
  Write-Host "  [warn] kunne ikke taelle samtalemapper: $($_.Exception.Message)" -ForegroundColor Yellow
}

# --- 3. Orphan worktree-mapper (ALTID read-only - #5391) -------------------
# Melder mapper i worktree-roden der ikke staar i 'git worktree list' (#4924's
# 855-mappe-fund). KOERER I BEGGE TILSTANDE ens - denne sektion sletter
# ALDRIG noget, heller ikke med -Execute: sletning af de identificerede
# mapper er et separat, ejer-gated skridt (#4924 punkt 2), ikke denne
# rutines opgave. Se scripts/report-orphan-worktree-dirs.mjs for logikken +
# tests.
Write-Host "`n--- Orphan worktree-mapper (read-only rapport, se scripts/report-orphan-worktree-dirs.mjs) ---" -ForegroundColor Cyan
# Udled worktree-roden fra den PRIMÆRE checkout (git worktree list's FØRSTE
# blok) - ikke fra $RepoRoot direkte, som kan VÆRE et worktree selv (fx
# scriptet kørt fra C:\Dev\CyclingZone-worktrees\<slug>). Root = primær
# checkouts parent-mappe + "<reponavn>-worktrees" (samme konvention som
# C:\Dev\CyclingZone -> C:\Dev\CyclingZone-worktrees i hele repoets docs).
$worktreeRootsForOrphanScan = @()
try {
  $primaryLine = (& git -C $RepoRoot worktree list --porcelain 2>$null) | Select-Object -First 1
  if ($primaryLine -and $primaryLine.StartsWith('worktree ')) {
    $primaryPath = $primaryLine.Substring(9).Replace('/', '\').TrimEnd('\')
    $primaryParent = Split-Path -Parent $primaryPath
    $primaryName = Split-Path -Leaf $primaryPath
    if ($primaryParent -and $primaryName) {
      # #8331: ogsaa Claudes egne worktrees; SessionStart-oprydningen lader store eller
      # usikre mapper ligge der, og de skal ses et sted.
      $worktreeRootsForOrphanScan = @((Join-Path $primaryParent "$primaryName-worktrees"), (Join-Path $primaryPath '.claude\worktrees'))
    }
  }
} catch {
  Write-Host "  [warn] kunne ikke udlede worktree-roden: $($_.Exception.Message)" -ForegroundColor Yellow
}
foreach ($orphanRoot in $worktreeRootsForOrphanScan) {
  if (Test-Path $orphanRoot) {
    & node (Join-Path $PSScriptRoot "report-orphan-worktree-dirs.mjs") --worktree-root $orphanRoot --cwd $RepoRoot | ForEach-Object { Write-Host $_ }
  } else {
    Write-Host "  [skip] worktree-rod ikke fundet (forsøgt: $orphanRoot) - sprunget over" -ForegroundColor DarkGray
  }
}
if ($worktreeRootsForOrphanScan.Count -eq 0) { Write-Host "  [skip] ingen worktree-rod udledt - sprunget over" -ForegroundColor DarkGray }

Write-Host ""
Write-Host ("Resultat: {0} proces(ser) {1}." -f $targets.Count, ($(if ($dry) { "ville blive draebt" } else { "draebt/forsoegt draebt" }))) -ForegroundColor Green
if ($dry) { Write-Host "Koer igen med -Execute for at udfoere." -ForegroundColor Cyan }
