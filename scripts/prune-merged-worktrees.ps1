# prune-merged-worktrees.ps1 — bulk-oprydning af merged worktrees + branches.
#
# Hvorfor: både Claude Code-sessioner og new-worktree.ps1 OPRETTER worktrees,
# men close-out fjerner dem aldrig, så de hober sig op (43 stk. observeret
# 2026-06-03). remove-worktree.ps1 rydder ÉN branch ad gangen og antager
# layoutet C:\dev\CyclingZone-worktrees\<slug> — den ser derfor ikke Claude
# Codes auto-worktrees under .claude/worktrees/<random-name>. Dette script er
# sweep'et: det enumererer ALLE worktrees via 'git worktree list' (autoritativt,
# layout-uafhængigt) og genbruger den delte, unit-testede merge-detektion fra
# scripts/lib/git-merge-detection.ps1 — så squash-merges fanges korrekt.
#
# Sikkerhed (sletter ALDRIG noget vi ikke kan bekræfte er merged):
#   - Default = dry-run. Intet slettes uden -Execute.
#   - Springer over: primær checkout, det worktree scriptet selv kører i,
#     locked worktrees, detached HEAD, og branches der stadig lever på origin.
#   - Springer over worktrees med uncommitted changes (medmindre -Force).
#   - Springer over FRISKE worktrees uden egne commits ift. base (ahead==0) — et
#     netop oprettet fleet-worktree ser ancestry-merged ud, men er ikke merged
#     (issue #1271). -Force kan rydde dem alligevel.
#   - Fjerner junctions/symlinks (fx node_modules -> hovedcheckoutens) FOER
#     'git worktree remove', uden at foelge dem, og NAEGTER at fjerne worktreet
#     hvis et link ikke kunne fjernes (#6687, scripts/close-out-cleanup-junctions.ps1).
#   - Sletter kun med positivt merge-bevis: en merged PR (gh), eller en
#     ancestry-merge MED egne commits. Er gh ubestemt for en squash-branch →
#     branchen BEHOLDES.
#
# Brug:
#   pwsh -File scripts/prune-merged-worktrees.ps1            # dry-run (rapportér)
#   pwsh -File scripts/prune-merged-worktrees.ps1 -Execute   # udfør oprydning
#   pwsh -File scripts/prune-merged-worktrees.ps1 -Execute -Force  # også uncommitted

param(
  [string] $RepoRoot = "C:\Dev\CyclingZone",
  [string] $BaseRef = "origin/main",
  [switch] $Execute,
  [switch] $SessionStart,
  [switch] $Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot 'lib\git-merge-detection.ps1')
. (Join-Path $PSScriptRoot 'lib\claude-project-paths.ps1')
. (Join-Path $PSScriptRoot 'close-out-cleanup-junctions.ps1')
. (Join-Path $PSScriptRoot 'lib\archive-worktree-unversioned.ps1')

$dry = -not $Execute
$mode = if ($dry) { "DRY-RUN (intet slettes — kør med -Execute)" } else { "EXECUTE" }
Write-Host "=== prune-merged-worktrees [$mode] ===" -ForegroundColor Cyan
if ($SessionStart) {
  if ($Force) { throw 'Startup cleanup cannot force-remove worktrees.' }
  $originUrl = & git -C $RepoRoot remote get-url origin
  if ($LASTEXITCODE -ne 0 -or $originUrl -notmatch '^(https://github\.com/|git@github\.com:)NicolaiDolmer/CyclingZone(\.git)?$') {
    throw 'Startup cleanup is scoped to the CyclingZone GitHub repository.'
  }
}

# Hold remote-tracking refs friske, så 'lever på origin' og ancestry er korrekte.
& git -C $RepoRoot fetch --prune origin --quiet 2>$null
if ($SessionStart -and $LASTEXITCODE -ne 0) { throw 'Remote refs could not be refreshed; startup cleanup skipped.' }

function Get-StartupBranchHead([string]$branch) {
  $localHead = & git -C $RepoRoot rev-parse --verify "refs/heads/$branch" 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $localHead) { return $null }
  $repo = 'NicolaiDolmer/CyclingZone'
  $pulls = & gh pr list --repo $repo --head $branch --state merged --base main --json headRefOid 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $pulls) { return $null }
  foreach ($pull in @($pulls | ConvertFrom-Json)) {
    if ($pull -and $pull.headRefOid -eq $localHead) { return $localHead }
  }
  return $null
}

function Save-StartupBranch([string]$branch, [string]$head) {
  if ($dry) { return $true }
  $archiveRoot = Get-WorktreeArchiveRoot
  if (-not $archiveRoot) { return $false }
  try {
    $now = Get-Date -Format 'yyyy-MM-dd'
    $name = $branch -replace '[^a-zA-Z0-9._-]', '_'
    $branchKey = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($branch))).Substring(0, 12)
    $archive = Join-Path (Join-Path $archiveRoot $now) "$name-$branchKey-$head"
    New-Item -ItemType Directory -Path $archive -Force | Out-Null
    $current = & git -C $RepoRoot rev-parse --verify "refs/heads/$branch"
    if ($LASTEXITCODE -ne 0 -or $current -ne $head) { return $false }
    $base = & git -C $RepoRoot merge-base $head $BaseRef
    if ($LASTEXITCODE -ne 0 -or -not $base) { return $false }
    $bundle = $null
    if ($head -ne $base) {
      $bundle = Join-Path $archive 'branch.bundle'
      & git -C $RepoRoot bundle create $bundle "refs/heads/$branch" "^$base" 2>$null
      if ($LASTEXITCODE -ne 0) { return $false }
      & git -C $RepoRoot bundle verify $bundle 2>$null | Out-Null
      if ($LASTEXITCODE -ne 0) { return $false }
      $archivedHead = & git -C $RepoRoot bundle list-heads $bundle "refs/heads/$branch"
      if ($LASTEXITCODE -ne 0 -or $archivedHead -ne "$head refs/heads/$branch") { return $false }
    }
    $manifest = Join-Path $archive 'branch.json'
    @{ branch = $branch; head = $head; base = $base; bundle = $(if ($bundle) { 'branch.bundle' }) } |
      ConvertTo-Json -Compress | Set-Content -LiteralPath $manifest -Encoding utf8
    $saved = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
    if ($saved.head -ne $head -or $saved.branch -ne $branch) { return $false }
    Write-Host "      [branch archive] $archive"
    return $true
  } catch {
    Write-Warning "Branch archive failed for $branch. Kept locally."
    return $false
  }
}

# Branches der stadig lever på origin → rør dem aldrig (kan være aktivt arbejde).
$liveOnOrigin = [System.Collections.Generic.HashSet[string]]::new()
foreach ($line in (& git -C $RepoRoot branch -r --format='%(refname:short)' 2>$null)) {
  $b = $line.Trim()
  if ($b -and $b -notlike '*->*' -and $b.StartsWith('origin/')) {
    [void]$liveOnOrigin.Add($b.Substring('origin/'.Length))
  }
}

# Det worktree scriptet selv kører i — må aldrig fjernes.
$selfTop = (& git -C $PSScriptRoot rev-parse --show-toplevel 2>$null)
if ($selfTop) { $selfTop = $selfTop.Replace('/', '\').TrimEnd('\') }

# #8331: frigiv vores egne laase fra sessioner, der er slut, foer laaste mapper springes over.
if (-not $dry) { Sync-SessionLocks -RepoRoot $RepoRoot }

# Parse 'git worktree list --porcelain' til blokke.
$porcelain = & git -C $RepoRoot worktree list --porcelain
$blocks = @()
$cur = @{}
foreach ($raw in $porcelain) {
  $l = $raw.TrimEnd("`r")
  if ($l -eq '') { if ($cur.Count) { $blocks += [pscustomobject]$cur; $cur = @{} }; continue }
  if ($l -like 'worktree *') { $cur = @{ path = $l.Substring(9) } }
  elseif ($l -like 'branch *')   { $cur.branch = ($l.Substring(7) -replace '^refs/heads/', '') }
  elseif ($l -eq 'locked' -or $l -like 'locked *') { $cur.locked = $true }
  elseif ($l -eq 'bare')         { $cur.bare = $true }
  elseif ($l -eq 'detached')     { $cur.detached = $true }
}
if ($cur.Count) { $blocks += [pscustomobject]$cur }

$primaryPath = if ($blocks.Count) { $blocks[0].path.Replace('/', '\').TrimEnd('\') } else { '' }

$removed = @(); $skipped = @(); $branchesToSweep = [System.Collections.Generic.HashSet[string]]::new()

function Remove-MemoryJunction([string]$wtPath) {
  # Spejler remove-worktree.ps1: fjern ~/.claude/projects/<encoded>/ (memory-junction-parent).
  # Encoding via delt Get-ClaudeProjectDirName (lib\claude-project-paths.ps1) — den
  # koder OGSÅ '.' til '-', så vi rammer den faktiske '--claude'-form on-disk.
  $encoded = Get-ClaudeProjectDirName $wtPath
  $claudeProj = Join-Path $env:USERPROFILE ".claude\projects\$encoded"
  if (-not (Test-Path $claudeProj)) { return }
  # #7837: kun memory-linket fjernes (ikke-rekursivt); transcripts bevares altid.
  if ($script:dry) { Write-Host "      [would-unlink] $claudeProj\memory (transcripts bevares)" -ForegroundColor DarkGray; return }
  $memJunc = Join-Path $claudeProj 'memory'
  $mi = Get-Item -LiteralPath $memJunc -Force -ErrorAction SilentlyContinue
  if ($mi -and ($mi.LinkType -eq 'Junction' -or $mi.LinkType -eq 'SymbolicLink')) { [IO.Directory]::Delete($memJunc, $false) }
}

Write-Host "`n--- Worktrees ---" -ForegroundColor Cyan
foreach ($b in $blocks) {
  $path = $b.path.Replace('/', '\').TrimEnd('\')
  $branch = if ($b.PSObject.Properties.Name -contains 'branch') { $b.branch } else { $null }
  $tag = if ($branch) { "$path  [$branch]" } else { "$path  [detached]" }

  if ($path -eq $primaryPath)        { $skipped += "primær checkout       : $tag"; continue }
  if ($selfTop -and $path -eq $selfTop) { $skipped += "aktiv session         : $tag"; continue }
  if ($b.PSObject.Properties.Name -contains 'locked')   { $skipped += "locked (i brug)       : $tag"; continue }
  if (-not $branch)                  { $skipped += "detached HEAD         : $tag"; continue }
  # At startup a second runtime can acquire or write to a worktree during archival.
  # Leave all checked-out refs and directories to the explicit worktree cleanup.
  if ($SessionStart)                { $skipped += "checked out (startup): $tag"; continue }
  if ($liveOnOrigin.Contains($branch)) { $skipped += "branch lever på origin: $tag"; continue }

  # Uncommitted?
  if (-not $Force) {
    $st = & git -C $path status --porcelain 2>$null
    if ($st) { $skipped += "uncommitted ($((@($st)).Count) filer): $tag"; continue }
  }

  # Merge-beslutning (genbrug delt lib). Ahead-count skelner frisk/aktiv worktree
  # fra ægte merge (issue #1271). gh-proben køres ALTID — ikke kun når ancestry
  # fejler — så et merged-PR-bevis kan vinde over zero-ahead-guarden (en --no-ff
  # PR-merge er ancestry-merged men ahead==0, og skal stadig kunne ryddes).
  $anc = Test-BranchMergedByAncestry -Branch $branch -RepoRoot $RepoRoot -BaseRef $BaseRef
  $ahead = Get-BranchAheadCount -Branch $branch -RepoRoot $RepoRoot -BaseRef $BaseRef
  $prState = Test-BranchHasMergedPr -Branch $branch -RepoRoot $RepoRoot
  $decision = Get-BranchMergeDecision -AncestryMerged $anc -MergedPrState $prState -AheadCount $ahead -BaseRef $BaseRef

  # Et frisk/aktivt worktree (Method='fresh') beholdes — medmindre -Force.
  $removeForFresh = $Force -and ($decision.Method -eq 'fresh')
  if (-not $decision.Merged -and -not $removeForFresh) { $skipped += "$($decision.Detail): $tag"; continue }

  $detail = if ($removeForFresh) { "frisk worktree, fjernet via -Force" } else { $decision.Detail }
  $forceDel = $decision.ForceDelete -or $removeForFresh
  # #6687: fjern junctions/symlinks (fx node_modules -> hovedcheckoutens) FOER
  # 'git worktree remove' - ellers foelger --force linket og toemmer maalet.
  # Kan et link ikke fjernes (eller et maal forsvinder), nægtes fjernelsen.
  # #7837: links ud -> alt ikke-versioneret arkiveret og verificeret -> foerst saa fjernelse.
  $safe = Remove-WorktreeSafely -WorktreePath $path -RepoRoot $RepoRoot -BaseRef $BaseRef -DryRun:$dry
  if (-not $safe.Ok) {
    foreach ($e in $safe.Errors) { Write-Host "      [REFUSED] $e" -ForegroundColor Red }
    $skipped += "ikke arkiveret/links ikke fjernet (worktree BEHOLDT): $tag"
    continue
  }
  Write-Host ("  {0} {1}  [{2}]  ({3})" -f ($(if ($dry) {'[would-remove]'} else {'[remove]'})), $path, $branch, $detail) -ForegroundColor Yellow
  Write-Host "      [arkiv] $($safe.ArchiveDir)" -ForegroundColor DarkGray
  Remove-MemoryJunction $path
  [void]$branchesToSweep.Add("$branch|$forceDel")
  $removed += $tag
}

# Slet branches for de fjernede worktrees + løse merged branches uden worktree.
Write-Host "`n--- Branches ---" -ForegroundColor Cyan
$wtBranches = [System.Collections.Generic.HashSet[string]]::new()
foreach ($b in $blocks) { if ($b.PSObject.Properties.Name -contains 'branch') { [void]$wtBranches.Add($b.branch) } }

$delBranches = @()
$plannedNames = [System.Collections.Generic.HashSet[string]]::new()
# (1) branches hvis worktree lige blev fjernet
foreach ($entry in $branchesToSweep) {
  $parts = $entry -split '\|', 2
  $delBranches += [pscustomobject]@{ name = $parts[0]; force = ($parts[1] -eq 'True') }
  [void]$plannedNames.Add($parts[0])
}
# (2) løse branches uden worktree
foreach ($line in (& git -C $RepoRoot branch --format='%(refname:short)' 2>$null)) {
  $n = $line.Trim()
  if (-not $n -or $n -eq 'main') { continue }
  if ($wtBranches.Contains($n)) { continue }       # stadig i et (beholdt) worktree
  if ($liveOnOrigin.Contains($n)) { continue }      # lever på origin
  if ($plannedNames.Contains($n)) { continue }      # allerede planlagt
  # Samme zero-ahead-bevidste beslutning som for worktrees: en løs branch uden
  # egne commits (ahead==0) og uden merged PR beholdes (frisk/uarbejdet).
  $anc = Test-BranchMergedByAncestry -Branch $n -RepoRoot $RepoRoot -BaseRef $BaseRef
  $ahead = Get-BranchAheadCount -Branch $n -RepoRoot $RepoRoot -BaseRef $BaseRef
  $prState = Test-BranchHasMergedPr -Branch $n -RepoRoot $RepoRoot
  $decision = Get-BranchMergeDecision -AncestryMerged $anc -MergedPrState $prState -AheadCount $ahead -BaseRef $BaseRef
  if ($decision.Merged) { $delBranches += [pscustomobject]@{ name = $n; force = $decision.ForceDelete } }
}

$branchCount = 0
foreach ($d in $delBranches) {
  if ($SessionStart) {
    $startupHead = Get-StartupBranchHead $d.name
    if (-not $startupHead -or -not (Save-StartupBranch $d.name $startupHead)) { continue }
    $ref = "refs/heads/$($d.name)"
    $checkedOut = & git -C $RepoRoot worktree list --porcelain
    if ($LASTEXITCODE -ne 0 -or $checkedOut -contains "branch $ref") { continue }
    if ($dry) {
      Write-Host "  [would-delete archived-ref] $ref"
    } else {
      & git -C $RepoRoot update-ref -d $ref $startupHead
      if ($LASTEXITCODE -ne 0) { Write-Warning "Branch changed after archive: $ref"; continue }
      Write-Host "  [deleted archived-ref] $ref"
    }
    $branchCount++
    continue
  }
  $flag = if ($d.force) { '-D' } else { '-d' }
  Write-Host ("  {0} git branch {1} {2}" -f ($(if ($dry) {'[would-run]'} else {'[run]'})), $flag, $d.name) -ForegroundColor Yellow
  if (-not $dry) {
    & git -C $RepoRoot branch $flag $d.name 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
      Write-Warning "Branch deletion did not complete for $($d.name). Kept locally."
      continue
    }
  }
  $branchCount++
}

Write-Host "`n--- Sprunget over ($($skipped.Count)) ---" -ForegroundColor DarkGray
foreach ($s in $skipped) { Write-Host "  $s" -ForegroundColor DarkGray }

Write-Host ""
Write-Host ("Resultat: {0} worktree(s), {1} branch(es) {2}." -f $removed.Count, $branchCount, ($(if ($dry) {'ville blive fjernet'} else {'fjernet'}))) -ForegroundColor Green
if ($dry) { Write-Host "Kør igen med -Execute for at udføre." -ForegroundColor Cyan }
