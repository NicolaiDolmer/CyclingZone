# archive-worktree-unversioned.ps1 - et worktree fjernes aldrig, foer alt i det er gemt (#7837).
#
# Hvorfor (haendelse 7/11, PC1, tredje gang efter 15/10 #6687 og 1/11 #7446): 178 worktrees
# blev slettet uden om repoets scripts. Bundlen daekkede commits, men ikke ignorerede og
# ikke-versionerede filer (PR-tekster, maalinger, billeder, undersoegelses-noter), og
# `git status --porcelain` viser ikke ignorerede filer. Ejer 7/11: nul tolerance for slettet
# arbejde, der ikke er faerdigt og live.
#
# Remove-WorktreeSafely er den ENESTE vej til at fjerne et worktree. Raekkefoelgen er fast,
# og hvert trin skal lykkes, foer det naeste koerer:
#   1. Fjern links (junctions/symlinks) uden at foelge dem (close-out-cleanup-junctions.ps1).
#      Ellers foelger sletningen dem ind i node_modules-caches og OneDrive.
#   2. Arkivér til OneDrive private-recovery/worktree-archive/<dato>/<slug>-<tid>/:
#      - files.tar: ALLE ikke-versionerede filer, ogsaa ignorerede (git ls-files --others),
#        undtagen afhaengigheder/build-output og secrets (.env-hardlinks, .mcp.json),
#      - staged-changes.patch og unstaged-changes.patch: index og working tree hver for sig,
#        verificeret ved omvendt anvendelse (git apply --check -R),
#      - commits.bundle: commits der ikke findes paa nogen remote-ref (uafhaengigt af BaseRef),
#      - manifest.json: hvad der er gemt og sprunget over.
#      Arkivet verificeres (praecise filnavne i tar, patches, bundle verify), foer der slettes; enhver ukendt git-status giver Ok=false.
#   3. git worktree remove (uden --force; --force kun naar 1 og 2 er lykkedes).
# Fejler et trin, returneres Ok=$false, og worktreet roeres ikke.
#
# Claude-transcripts i ~/.claude/projects/<worktree>/ slettes ALDRIG her: de er det, man
# genskaber fra, hvis noget alligevel mangler (7/11 blev 83 filer genskabt fra dem).

. (Join-Path $PSScriptRoot '..\close-out-cleanup-junctions.ps1')

$script:ArchiveSkip = '(^|/)(node_modules|\.vite|dist|coverage|\.turbo|\.next|\.cache)(/|$)|(^|/)\.env($|\.)|(^|/)\.mcp\.json$|^balance-internals(/|$)'

# Vores egne laase kendes paa maerket i aarsagen; alle andre laase tilhoerer et andet program.
$script:SessionLockTag = 'cz-session'
$script:SessionLockReason = 'cz-session: en levende session arbejder i mappen (#8331)'

function Get-WorktreeArchiveRoot {
  if ($env:CZ_WORKTREE_ARCHIVE_ROOT) { return $env:CZ_WORKTREE_ARCHIVE_ROOT }
  $od = Join-Path $env:USERPROFILE 'OneDrive\CyclingZone-context'
  if (-not (Test-Path -LiteralPath $od)) { return $null }
  return Join-Path $od 'private-recovery\worktree-archive'
}

function Save-WorktreeUnversioned {
  # Returnerer [pscustomobject] { Ok; Dir; Files; Skipped; Errors }.
  param(
    [Parameter(Mandatory)][string]$WorktreePath,
    [string]$BaseRef = 'refs/remotes/origin/main',
    [switch]$DryRun
  )
  $errors = @()
  $root = Get-WorktreeArchiveRoot
  if (-not $root) { return [pscustomobject]@{ Ok = $false; Dir = $null; Files = 0; Skipped = 0; Errors = @('OneDrive CyclingZone-context findes ikke - intet sted at arkivere, worktreet beholdes') } }
  $slug = Split-Path -Leaf $WorktreePath
  $dir = Join-Path $root ((Get-Date -Format 'yyyy-MM-dd') + '\' + $slug + '-' + (Get-Date -Format 'HHmmss'))

  # #7839-review (Codex P1): enhver ukendt git-status giver Ok=false; intet antages.
  $fail = { param($m) [pscustomobject]@{ Ok = $false; Dir = $dir; Files = 0; Skipped = 0; Errors = @($m) } }
  $raw = & git -C $WorktreePath ls-files --others -z 2>$null
  if ($LASTEXITCODE -ne 0) { return (& $fail "git ls-files fejlede i $WorktreePath") }
  $all = @(([string]$raw) -split "`0" | Where-Object { $_ })
  $keep = @($all | Where-Object { $_ -notmatch $script:ArchiveSkip })
  $skipped = @($all | Where-Object { $_ -match $script:ArchiveSkip })
  $head = (& git -C $WorktreePath rev-parse --verify HEAD 2>$null)
  if ($LASTEXITCODE -ne 0 -or -not $head) { return (& $fail "git rev-parse HEAD fejlede i $WorktreePath") }
  $branch = (& git -C $WorktreePath branch --show-current 2>$null)
  if ($LASTEXITCODE -ne 0) { return (& $fail "git branch --show-current fejlede i $WorktreePath") }
  # Staged (HEAD->index) og ikke-staged (index->working tree) hver for sig (#7839-review P1).
  & git -C $WorktreePath diff --cached --quiet 2>$null; $stagedRc = $LASTEXITCODE
  & git -C $WorktreePath diff --quiet 2>$null; $unstagedRc = $LASTEXITCODE
  if ($stagedRc -gt 1 -or $unstagedRc -gt 1) { return (& $fail "git diff fejlede i $WorktreePath") }
  $hasStaged = $stagedRc -eq 1; $hasUnstaged = $unstagedRc -eq 1
  # Commits der ikke findes paa nogen remote-ref gemmes altid, uanset BaseRef (#7839-review P1).
  $unpushed = [string](& git -C $WorktreePath rev-list --count HEAD --not --remotes 2>$null)
  if ($LASTEXITCODE -ne 0 -or $unpushed -notmatch '^\d+$') { return (& $fail "git rev-list (upushede commits) fejlede i $WorktreePath") }
  $unpushed = [int]$unpushed
  $ahead = $null
  & git -C $WorktreePath rev-parse --verify --quiet $BaseRef *> $null
  if ($LASTEXITCODE -eq 0) { $ahead = [int](& git -C $WorktreePath rev-list --count "$BaseRef..HEAD" 2>$null) }

  if ($DryRun) {
    return [pscustomobject]@{ Ok = $true; Dir = $dir; Files = $keep.Count; Skipped = $skipped.Count; Errors = @() }
  }
  New-Item -ItemType Directory -Force -Path $dir | Out-Null

  if ($keep.Count -gt 0) {
    $list = Join-Path $dir 'files.txt'
    [IO.File]::WriteAllLines($list, [string[]]$keep, (New-Object Text.UTF8Encoding $false))
    $tarExe = if ($env:SystemRoot) { Join-Path $env:SystemRoot 'System32\tar.exe' } else { 'tar' }
    if ($env:SystemRoot -and -not (Test-Path -LiteralPath $tarExe)) { $tarExe = 'tar' }
    $tar = Join-Path $dir 'files.tar'
    & $tarExe -cf $tar -C $WorktreePath -T $list 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { $errors += "tar fejlede ($LASTEXITCODE)" }
    else {
      # Praecis navnesammenligning, ikke kun antal (#7839-review P2).
      $listed = @(& $tarExe -tf $tar 2>$null)
      if ($LASTEXITCODE -ne 0) { $errors += 'tar -tf fejlede' }
      else {
        $got = [System.Collections.Generic.HashSet[string]]::new([string[]]@($listed | Where-Object { $_ -and -not $_.EndsWith('/') } | ForEach-Object { $_.Replace([char]92, [char]47) }))
        $missing = @($keep | Where-Object { -not $got.Contains($_.Replace([char]92, [char]47)) })
        if ($missing.Count -gt 0) { $errors += "arkivet mangler $($missing.Count) filer (fx $($missing[0]))" }
      }
    }
  }
  # Patches skrives af git selv (binaert korrekt) og verificeres ved omvendt anvendelse paa
  # den nuvaerende tilstand: kan de ikke traekkes fra, er de ikke en tro kopi.
  if ($hasStaged) {
    $sp = Join-Path $dir 'staged-changes.patch'
    & git -C $WorktreePath diff --cached --binary "--output=$sp" 2>$null
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $sp) -or (Get-Item -LiteralPath $sp).Length -eq 0) { $errors += 'staged patch kunne ikke skrives' }
    else {
      & git -C $WorktreePath apply --check --cached -R $sp 2>$null
      if ($LASTEXITCODE -ne 0) { $errors += 'staged patch matcher ikke index' }
    }
  }
  if ($hasUnstaged) {
    $up = Join-Path $dir 'unstaged-changes.patch'
    & git -C $WorktreePath diff --binary "--output=$up" 2>$null
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $up) -or (Get-Item -LiteralPath $up).Length -eq 0) { $errors += 'unstaged patch kunne ikke skrives' }
    else {
      & git -C $WorktreePath apply --check -R $up 2>$null
      if ($LASTEXITCODE -ne 0) { $errors += 'unstaged patch matcher ikke working tree' }
    }
  }
  if ($unpushed -gt 0) {
    $bundle = Join-Path $dir 'commits.bundle'
    & git -C $WorktreePath bundle create $bundle HEAD --not --remotes 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { $errors += 'git bundle create fejlede' }
    else {
      & git -C $WorktreePath bundle verify $bundle *> $null
      if ($LASTEXITCODE -ne 0) { $errors += 'git bundle verify fejlede' }
    }
  }
  $manifest = [ordered]@{
    worktree = $WorktreePath; branch = $branch; head = $head; baseRef = $BaseRef; aheadOfBase = $ahead; unpushedCommits = $unpushed
    archivedFiles = $keep.Count; stagedChanges = $hasStaged; unstagedChanges = $hasUnstaged; skipped = $skipped
    created = (Get-Date).ToString('o')
    restore = 'git fetch commits.bundle HEAD:refs/heads/<branch> (hvis den findes); git worktree add <sti> <branch>; git apply --index staged-changes.patch; git apply unstaged-changes.patch; tar -xf files.tar -C <sti>'
  }
  [IO.File]::WriteAllText((Join-Path $dir 'manifest.json'), ($manifest | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding $false))
  return [pscustomobject]@{ Ok = ($errors.Count -eq 0); Dir = $dir; Files = $keep.Count; Skipped = $skipped.Count; Errors = $errors }
}

function ConvertTo-FolderKey {
  # Fuld sti med / og en afsluttende /, saa "ligger i mappen" er en ren sammenligning.
  param([Parameter(Mandatory)][string]$Path)
  return [IO.Path]::GetFullPath($Path).Replace('\', '/').TrimEnd('/') + '/'
}

function Get-LiveSessions {
  # Claude Code skriver en fil pr. session: <pid>.json med arbejdsmappen (cwd). Kun levende
  # processer taeller. Error er sat, naar listen ikke kan laeses, og paa den enkelte session,
  # naar dens mappe er ukendt. Found er falsk, naar maskinen ikke har en sessionsliste.
  $dir = if ($env:CZ_CLAUDE_SESSIONS_DIR) { $env:CZ_CLAUDE_SESSIONS_DIR } else { Join-Path $HOME '.claude/sessions' }
  if (-not (Test-Path -LiteralPath $dir)) { return [pscustomobject]@{ Found = $false; Error = $null; Sessions = @() } }
  try { $files = @(Get-ChildItem -LiteralPath $dir -Filter '*.json' -File -ErrorAction Stop) }
  catch { return [pscustomobject]@{ Found = $true; Error = "sessionslisten kan ikke laeses: $($_.Exception.Message)"; Sessions = @() } }
  $sessions = @(foreach ($file in $files) {
    $id = 0
    if (-not [int]::TryParse($file.BaseName, [ref]$id)) { continue }
    if (-not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { continue }
    $key = $null; $problem = $null
    try {
      $cwd = (Get-Content -LiteralPath $file.FullName -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop).cwd
      if ($cwd) { $key = ConvertTo-FolderKey $cwd } else { $problem = "ukendt arbejdsmappe for levende session (pid $id)" }
    } catch { $problem = "ulaeselig sessionsfil for levende proces (pid $id)" }
    [pscustomobject]@{ Id = $id; Folder = $key; Error = $problem }
  })
  return [pscustomobject]@{ Found = $true; Error = $null; Sessions = $sessions }
}

function Get-SessionBlockingRemoval {
  # Hvorfor mappen IKKE maa fjernes, eller $null (#8331). 22/12 fik en session toemt sit
  # worktree, mens den arbejdede i det: grenen var ny og dermed "flettet", og ingen spurgte
  # efter sessionen. Kan en levende sessions fil ikke laeses, er svaret "beholdt".
  param([Parameter(Mandatory)][string]$Path)
  $live = Get-LiveSessions
  if ($live.Error) { return $live.Error }
  $target = ConvertTo-FolderKey $Path
  foreach ($s in $live.Sessions) {
    if ($s.Error) { return $s.Error }
    if ($s.Folder.StartsWith($target, [StringComparison]::OrdinalIgnoreCase)) { return "en session arbejder i mappen (pid $($s.Id))" }
  }
  return $null
}

function Get-WorktreeLock {
  # Aarsagen til gits laas paa worktreet ('' uden aarsag), eller $null naar det ikke er laast.
  param([Parameter(Mandatory)][string]$WorktreePath)
  $gitDir = & git -C $WorktreePath rev-parse --absolute-git-dir 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $gitDir) { return $null }
  $file = Join-Path $gitDir 'locked'
  if (-not (Test-Path -LiteralPath $file)) { return $null }
  return [IO.File]::ReadAllText($file).Trim()
}

function Sync-SessionLocks {
  # Laaser hvert worktree under .claude/worktrees, som en levende session arbejder i, og
  # fjerner laasen, naar sessionen er slut (#8331). Git naegter at fjerne en laast mappe, saa
  # ogsaa gamle kopier af oprydningen i andre worktrees lader den staa. Andres laase roeres
  # aldrig, og er en levende sessions mappe ukendt, fjernes ingen laase.
  param([Parameter(Mandatory)][string]$RepoRoot)
  # Mapperne laeses FOER sessionerne: en laas, en anden start naar at saette imens, ses saa ikke
  # her og kan ikke blive fjernet paa en session, vi endnu ikke kender.
  $trees = [Collections.Generic.List[object]]::new()
  foreach ($line in @(& git -C $RepoRoot worktree list --porcelain 2>$null)) {
    if ($line.StartsWith('worktree ')) { $trees.Add([pscustomobject]@{ Path = $line.Substring(9); Lock = $null }) }
    elseif ($line -eq 'locked' -or $line.StartsWith('locked ')) { $trees[$trees.Count - 1].Lock = $line.Substring(6).Trim() }
  }
  $live = Get-LiveSessions
  if (-not $live.Found -or $live.Error) { return }
  $unsure = @($live.Sessions | Where-Object { $_.Error }).Count -gt 0
  foreach ($t in $trees) {
    if ($t.Path -notmatch '/\.claude/worktrees/[^/]+$') { continue }
    $key = ConvertTo-FolderKey $t.Path
    $inUse = @($live.Sessions | Where-Object { $_.Folder -and $_.Folder.StartsWith($key, [StringComparison]::OrdinalIgnoreCase) }).Count -gt 0
    if ($inUse -and $null -eq $t.Lock) {
      & git -C $RepoRoot worktree lock --reason $script:SessionLockReason $t.Path 2>&1 | Out-Null
    } elseif (-not $inUse -and -not $unsure -and $t.Lock -like "$($script:SessionLockTag)*") {
      & git -C $RepoRoot worktree unlock $t.Path 2>&1 | Out-Null
    }
  }
}

function Save-OrphanFiles {
  # Pakker filerne i files.zip i arkivet og sammenligner hver fil med kopien (SHA-256).
  # Kaster ved enhver afvigelse og efterlader da intet halvt arkiv.
  param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][IO.FileInfo[]]$Files)
  $root = Get-WorktreeArchiveRoot
  if (-not $root) { throw 'OneDrive CyclingZone-context findes ikke' }
  Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.ZipFile
  $now = Get-Date
  $dir = Join-Path $root (Join-Path $now.ToString('yyyy-MM-dd') ((Split-Path -Leaf $Path) + '-' + $now.ToString('HHmmssfff')))
  New-Item -ItemType Directory -Path $dir -ErrorAction Stop | Out-Null
  $zipPath = Join-Path $dir 'files.zip'
  $sha = [Security.Cryptography.SHA256]::Create()
  $hash = { param($stream) try { [Convert]::ToHexString($sha.ComputeHash($stream)) } finally { $stream.Dispose() } }
  try {
    $names = @($Files | ForEach-Object { [IO.Path]::GetRelativePath($Path, $_.FullName).Replace('\', '/') })
    $zip = [IO.Compression.ZipFile]::Open($zipPath, [IO.Compression.ZipArchiveMode]::Create)
    try { for ($i = 0; $i -lt $Files.Count; $i++) { [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $Files[$i].FullName, $names[$i]) } }
    finally { $zip.Dispose() }
    $zip = [IO.Compression.ZipFile]::OpenRead($zipPath)
    try {
      for ($i = 0; $i -lt $Files.Count; $i++) {
        if ((& $hash $zip.GetEntry($names[$i]).Open()) -ne (& $hash $Files[$i].OpenRead())) { throw "kopien af $($names[$i]) er ikke ens med originalen" }
      }
    } finally { $zip.Dispose() }
    $manifest = [ordered]@{ orphanDir = $Path; archivedFiles = $Files.Count; created = $now.ToString('o'); restore = 'udpak files.zip' }
    [IO.File]::WriteAllText((Join-Path $dir 'manifest.json'), ($manifest | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
  } catch {
    [IO.File]::Delete($zipPath); [IO.File]::Delete((Join-Path $dir 'manifest.json')); [IO.Directory]::Delete($dir, $false)
    throw
  } finally { $sha.Dispose() }
  return $dir
}

function Remove-OrphanDirSafely {
  # Fjerner en mappe, git ikke (laengere) kender som worktree (#8331, regel 38).
  # Returnerer { Ok; ArchiveDir; Errors }. Ved enhver tvivl roeres mappen ikke: session i
  # mappen, aendret for nylig, links, filer der ikke maa arkiveres (.env m.fl.), for stor
  # til en hurtig SessionStart-hook, eller i brug af et andet program.
  param(
    [Parameter(Mandatory)][string]$Path,
    [datetime]$NowUtc = [datetime]::UtcNow,
    [int]$QuietMinutes = 30,
    [int]$MaxFiles = 200,
    [long]$MaxBytes = 20MB
  )
  $keep = { param($m) [pscustomobject]@{ Ok = $false; ArchiveDir = $null; Errors = @("mappe BEHOLDT: $m") } }
  $archive = $null
  try {
    $rootInfo = [IO.DirectoryInfo]::new([IO.Path]::GetFullPath($Path).TrimEnd('\', '/'))
    if (-not $rootInfo.Exists) { return (& $keep 'findes ikke') }
    $Path = $rootInfo.FullName
    $why = Get-SessionBlockingRemoval -Path $Path
    if ($why) { return (& $keep $why) }

    $files = [Collections.Generic.List[IO.FileInfo]]::new()
    $dirs = [Collections.Generic.List[IO.DirectoryInfo]]::new()
    $dirs.Add($rootInfo)
    $bytes = 0L
    for ($i = 0; $i -lt $dirs.Count; $i++) {
      foreach ($e in @($dirs[$i]) + @($dirs[$i].GetFileSystemInfos())) {
        if ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) { return (& $keep "indeholder et link ($($e.Name))") }
        if ($e.LastWriteTimeUtc -gt $NowUtc.AddMinutes(-$QuietMinutes)) { return (& $keep "aendret for under $QuietMinutes min siden") }
        if ($e -is [IO.FileInfo]) { $files.Add($e); $bytes += $e.Length }
        elseif ($e.FullName -ne $dirs[$i].FullName) { $dirs.Add($e) }
      }
      if ($files.Count -gt $MaxFiles -or $dirs.Count -gt $MaxFiles -or $bytes -gt $MaxBytes) { return (& $keep 'for stor til automatisk oprydning') }
    }
    foreach ($e in @($files) + @($dirs)) {
      $rel = [IO.Path]::GetRelativePath($Path, $e.FullName).Replace('\', '/')
      if ($rel -match $script:ArchiveSkip) { return (& $keep "indeholder noget, der ikke arkiveres ($rel)") }
    }

    # Windows flytter ikke en mappe, som et program staar i eller har en fil aaben i.
    $probe = "$Path.i-brug-tjek"
    try { [IO.Directory]::Move($Path, $probe) } catch { return (& $keep 'i brug af et andet program') }
    [IO.Directory]::Move($probe, $Path)

    if ($files.Count -gt 0) { $archive = Save-OrphanFiles -Path $Path -Files $files.ToArray() }
    # Kun de arkiverede filer slettes, og mapper kun naar de er tomme: dukker en ny fil op, bliver den.
    foreach ($f in $files) { if ($f.IsReadOnly) { $f.IsReadOnly = $false }; $f.Delete() }
    for ($i = $dirs.Count - 1; $i -ge 0; $i--) { [IO.Directory]::Delete($dirs[$i].FullName, $false) }
    return [pscustomobject]@{ Ok = $true; ArchiveDir = $archive; Errors = @() }
  } catch {
    $r = & $keep $_.Exception.Message; $r.ArchiveDir = $archive; return $r
  }
}

function Remove-WorktreeSafely {
  # Den eneste vej til at fjerne et worktree. Returnerer { Ok; ArchiveDir; Errors }.
  param(
    [Parameter(Mandatory)][string]$WorktreePath,
    [Parameter(Mandatory)][string]$RepoRoot,
    [string]$BaseRef = 'refs/remotes/origin/main',
    [switch]$DryRun
  )
  # #8331: aldrig under en levende session, heller ikke naar grenen er flettet.
  $why = Get-SessionBlockingRemoval -Path $WorktreePath
  if ($why) { return [pscustomobject]@{ Ok = $false; ArchiveDir = $null; Errors = @("worktree BEHOLDT: $why") } }
  # Et andet programs laas betyder "lad mappen vaere". Tjekkes, foer links og arkiv roeres.
  $lock = Get-WorktreeLock -WorktreePath $WorktreePath
  if ($null -ne $lock -and $lock -notlike "$($script:SessionLockTag)*") { return [pscustomobject]@{ Ok = $false; ArchiveDir = $null; Errors = @("worktree BEHOLDT: laast af et andet program ($lock)") } }
  $links = Remove-WorktreeJunctions -WorktreePath $WorktreePath -DryRun:$DryRun
  if (-not $links.Ok) { return [pscustomobject]@{ Ok = $false; ArchiveDir = $null; Errors = @($links.Errors) } }
  try {
    $arch = Save-WorktreeUnversioned -WorktreePath $WorktreePath -BaseRef $BaseRef -DryRun:$DryRun
  } catch {
    $arch = [pscustomobject]@{ Ok = $false; Dir = $null; Files = 0; Skipped = 0; Errors = @("arkivering fejlede: $($_.Exception.Message)") }
  }
  if (-not $arch.Ok) { return [pscustomobject]@{ Ok = $false; ArchiveDir = $arch.Dir; Errors = @($arch.Errors | ForEach-Object { "arkiv: $_ (worktree BEHOLDT)" }) } }
  if ($DryRun) { return [pscustomobject]@{ Ok = $true; ArchiveDir = $arch.Dir; Errors = @() } }
  # Arkiveringen tager tid: er en session startet i mappen imens, bliver baade laas og mappe.
  $why = Get-SessionBlockingRemoval -Path $WorktreePath
  if ($why) { return [pscustomobject]@{ Ok = $false; ArchiveDir = $arch.Dir; Errors = @("worktree BEHOLDT: $why") } }
  # Links er ude, og alt er arkiveret og verificeret: nu er sletning sikker.
  if ($null -ne $lock) { & git -C $RepoRoot worktree unlock $WorktreePath 2>&1 | Out-Null }
  & git -C $RepoRoot worktree remove $WorktreePath 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) {
    $again = @(Get-WorktreeLinks -WorktreePath $WorktreePath)
    if ($again.Count -gt 0) { return [pscustomobject]@{ Ok = $false; ArchiveDir = $arch.Dir; Errors = @("links dukkede op igen i $WorktreePath - worktree BEHOLDT") } }
    & git -C $RepoRoot worktree remove --force $WorktreePath 2>&1 | Out-Null
  }
  if (Test-Path -LiteralPath $WorktreePath) { return [pscustomobject]@{ Ok = $false; ArchiveDir = $arch.Dir; Errors = @("git worktree remove fejlede for $WorktreePath") } }
  return [pscustomobject]@{ Ok = $true; ArchiveDir = $arch.Dir; Errors = @() }
}
