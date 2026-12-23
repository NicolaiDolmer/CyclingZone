# test-archive-worktree-unversioned.ps1 - regressioner for Save-WorktreeUnversioned (#7837, Codex-review #7839).
#   pwsh -NoProfile -File scripts/test-archive-worktree-unversioned.ps1
# Bygger et midlertidigt repo, arkiverer til en midlertidig mappe og sletter intet uden for dem.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\archive-worktree-unversioned.ps1')

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("cz-archive-test-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
$repo = Join-Path $tmp 'repo'; $arch = Join-Path $tmp 'archive'
New-Item -ItemType Directory -Force -Path $repo, $arch | Out-Null
$env:CZ_WORKTREE_ARCHIVE_ROOT = $arch
$fails = 0
function Check($cond, $msg) { if ($cond) { Write-Host "ok   $msg" } else { Write-Host "FAIL $msg" -ForegroundColor Red; $script:fails++ } }
function G { & git -C $repo @args 2>&1 | Out-Null }

try {
  G init -q; G config user.email t@t; G config user.name t; G config commit.gpgsign false
  Set-Content -LiteralPath (Join-Path $repo 'draft.txt') -Value 'base' -NoNewline
  G add draft.txt; G commit -q -m base

  # 1. Kun staged arbejde: index har nyt indhold, working tree er tilbage paa base.
  Set-Content -LiteralPath (Join-Path $repo 'draft.txt') -Value 'only-staged-work' -NoNewline
  G add draft.txt
  Set-Content -LiteralPath (Join-Path $repo 'draft.txt') -Value 'base' -NoNewline
  $r = Save-WorktreeUnversioned -WorktreePath $repo -BaseRef 'HEAD'
  Check $r.Ok 'staged: Ok'
  $sp = Join-Path $r.Dir 'staged-changes.patch'
  Check (Test-Path -LiteralPath $sp) 'staged: staged-changes.patch findes'
  Check ((Get-Content -LiteralPath $sp -Raw) -match 'only-staged-work') 'staged: patchen indeholder det staged arbejde'
  Check (Test-Path -LiteralPath (Join-Path $r.Dir 'unstaged-changes.patch')) 'staged: unstaged-changes.patch findes (working tree != index)'
  G reset -q --hard

  # 2. Ukendt base-ref, lokal commit uden remote: commits.bundle skal stadig laves.
  Set-Content -LiteralPath (Join-Path $repo 'more.txt') -Value 'commit' -NoNewline
  G add more.txt; G commit -q -m more
  $r = Save-WorktreeUnversioned -WorktreePath $repo -BaseRef 'refs/heads/findes-ikke'
  Check $r.Ok 'ukendt base: Ok'
  Check (Test-Path -LiteralPath (Join-Path $r.Dir 'commits.bundle')) 'ukendt base: commits.bundle findes'
  $m = Get-Content -LiteralPath (Join-Path $r.Dir 'manifest.json') -Raw | ConvertFrom-Json
  Check ($m.unpushedCommits -ge 2) 'ukendt base: manifest taeller upushede commits'

  # 3. Ignorerede og nye filer kommer med; node_modules og .env ikke.
  Set-Content -LiteralPath (Join-Path $repo '.gitignore') -Value "out/`n.env`nnode_modules/" ; G add .gitignore; G commit -q -m ignore
  New-Item -ItemType Directory -Force -Path (Join-Path $repo 'out'), (Join-Path $repo 'node_modules\x') | Out-Null
  Set-Content -LiteralPath (Join-Path $repo 'out\maaling.md') -Value 'ignoreret arbejde'
  Set-Content -LiteralPath (Join-Path $repo 'ny.md') -Value 'ny fil'
  Set-Content -LiteralPath (Join-Path $repo '.env') -Value 'SECRET=x'
  Set-Content -LiteralPath (Join-Path $repo 'node_modules\x\i.js') -Value 'x'
  $r = Save-WorktreeUnversioned -WorktreePath $repo
  Check $r.Ok 'filer: Ok'
  $list = Get-Content -LiteralPath (Join-Path $r.Dir 'files.txt')
  Check (($list -contains 'out/maaling.md') -and ($list -contains 'ny.md')) 'filer: ignoreret og ny fil arkiveret'
  Check (-not ($list -match '^\.env$|node_modules')) 'filer: .env og node_modules udeladt'

  # 4. Ikke et git-repo: Ok=false (intet antages).
  $notRepo = Join-Path $tmp 'not-a-repo'; New-Item -ItemType Directory -Force -Path $notRepo | Out-Null
  $r = Save-WorktreeUnversioned -WorktreePath $notRepo
  Check (-not $r.Ok) 'ukendt status: Ok=false'

  # 5. En levende session i mappen (eller en undermappe) stopper enhver fjernelse (#8331).
  $sessions = Join-Path $tmp 'sessions'; New-Item -ItemType Directory -Force -Path $sessions | Out-Null
  $env:CZ_CLAUDE_SESSIONS_DIR = $sessions
  function Set-Session([int]$ProcessId, [string]$Cwd) {
    [IO.File]::WriteAllText((Join-Path $sessions "$ProcessId.json"), (@{ pid = $ProcessId; cwd = $Cwd; name = 'proeve' } | ConvertTo-Json))
  }
  function Clear-Sessions { Get-ChildItem -LiteralPath $sessions -File | ForEach-Object { [IO.File]::Delete($_.FullName) } }
  $dead = 2147483600  # intet system uddeler saa hoejt et proces-id
  $now = [datetime]::new(2030, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
  $old = $now.AddHours(-3)
  function New-Orphan([string]$Name, [hashtable]$Files = @{}) {
    $o = Join-Path $tmp "orphans/$Name"; New-Item -ItemType Directory -Force -Path $o | Out-Null
    foreach ($k in $Files.Keys) {
      $f = Join-Path $o $k; New-Item -ItemType Directory -Force -Path (Split-Path -Parent $f) | Out-Null
      [IO.File]::WriteAllText($f, $Files[$k])
    }
    foreach ($e in @(Get-ChildItem -LiteralPath $o -Recurse -Force) + @(Get-Item -LiteralPath $o)) { $e.LastWriteTimeUtc = $old }
    return $o
  }
  function Get-ArchiveCount([string]$Name) { return @(Get-ChildItem -LiteralPath $arch -Recurse -Directory -Filter "$Name-*").Count }

  $wt = Join-Path $tmp 'wt-session'; G worktree add -q $wt -b claude/session
  Set-Session $PID (Join-Path $wt 'frontend')
  $r = Remove-WorktreeSafely -WorktreePath $wt -RepoRoot $repo -BaseRef 'HEAD'
  Check (-not $r.Ok -and (Test-Path -LiteralPath (Join-Path $wt '.git'))) 'worktree med levende session: beholdt og uroert'
  Clear-Sessions; Set-Session $dead $wt
  $r = Remove-WorktreeSafely -WorktreePath $wt -RepoRoot $repo -BaseRef 'HEAD'
  Check ($r.Ok -and -not (Test-Path -LiteralPath $wt)) 'worktree med afsluttet session: fjernet'
  Clear-Sessions

  # 6. Foraeldreloese mapper: arkiv foer sletning, og ved tvivl roeres intet.
  $o = New-Orphan 'indhold' @{ 'noter/æøå maaling.md' = 'vigtigt'; 'a.txt' = 'a' }
  $r = Remove-OrphanDirSafely -Path $o -NowUtc $now
  Check ($r.Ok -and -not (Test-Path -LiteralPath $o)) 'orphan med indhold: fjernet'
  $out = Join-Path $tmp 'udpakket'; Expand-Archive -LiteralPath (Join-Path $r.ArchiveDir 'files.zip') -DestinationPath $out
  Check ((Get-Content -LiteralPath (Join-Path $out 'noter/æøå maaling.md') -Raw) -eq 'vigtigt') 'orphan med indhold: filen kan hentes frem igen'

  $o = New-Orphan 'tom'; $r = Remove-OrphanDirSafely -Path $o -NowUtc $now
  Check ($r.Ok -and -not (Test-Path -LiteralPath $o) -and (Get-ArchiveCount 'tom') -eq 0) 'tom orphan: fjernet uden arkiv'

  $o = New-Orphan 'levende' @{ 'a.txt' = 'a' }; Set-Session $PID $o
  $r = Remove-OrphanDirSafely -Path $o -NowUtc $now
  Check (-not $r.Ok -and (Test-Path -LiteralPath (Join-Path $o 'a.txt'))) 'orphan med levende session: beholdt'
  Clear-Sessions; [IO.File]::WriteAllText((Join-Path $sessions "$PID.json"), '{"pid":')
  $r = Remove-OrphanDirSafely -Path $o -NowUtc $now
  Check (-not $r.Ok -and (Test-Path -LiteralPath $o)) 'ulaeselig fil for en levende session: beholdt'
  Clear-Sessions
  Check ((Get-ArchiveCount 'levende') -eq 0) 'orphan med session: intet arkiv oprettet'

  $o = New-Orphan 'frisk' @{ 'a.txt' = 'a' }; (Get-Item -LiteralPath (Join-Path $o 'a.txt')).LastWriteTimeUtc = $now.AddMinutes(-5)
  Check (-not (Remove-OrphanDirSafely -Path $o -NowUtc $now).Ok -and (Test-Path -LiteralPath $o)) 'orphan aendret for 5 min siden: beholdt'
  $o = New-Orphan 'hemmelig' @{ '.env' = 'X=1'; 'a.txt' = 'a' }
  Check (-not (Remove-OrphanDirSafely -Path $o -NowUtc $now).Ok -and (Test-Path -LiteralPath (Join-Path $o 'a.txt'))) 'orphan med fil der ikke maa arkiveres: beholdt'
  $o = New-Orphan 'stor' @{ 'a.txt' = 'a'; 'b.txt' = 'b'; 'c.txt' = 'c' }
  Check (-not (Remove-OrphanDirSafely -Path $o -NowUtc $now -MaxFiles 2).Ok -and (Test-Path -LiteralPath $o)) 'stor orphan: beholdt'

  $target = New-Orphan 'maal' @{ 'vigtig.txt' = 'v' }; $o = New-Orphan 'med-link'
  New-Item -ItemType $(if ($IsWindows) { 'Junction' } else { 'SymbolicLink' }) -Path (Join-Path $o 'link') -Target $target | Out-Null
  (Get-Item -LiteralPath $o).LastWriteTimeUtc = $old
  Check (-not (Remove-OrphanDirSafely -Path $o -NowUtc $now).Ok -and (Test-Path -LiteralPath (Join-Path $target 'vigtig.txt'))) 'orphan med link: beholdt, linkets maal uroert'

  $o = New-Orphan 'intet-arkiv' @{ 'a.txt' = 'a' }
  $spaerret = Join-Path $tmp 'spaerret'; [IO.File]::WriteAllText($spaerret, 'en fil, ikke en mappe')
  $env:CZ_WORKTREE_ARCHIVE_ROOT = $spaerret
  Check (-not (Remove-OrphanDirSafely -Path $o -NowUtc $now).Ok -and (Test-Path -LiteralPath (Join-Path $o 'a.txt'))) 'arkivet kan ikke skrives: beholdt'
  $env:CZ_WORKTREE_ARCHIVE_ROOT = $arch

  if ($IsWindows) {
    # Et program uden sessionsfil (terminal, Codex) staar i mappen: Windows naegter at flytte den.
    $o = New-Orphan 'i-brug' @{ 'a.txt' = 'a' }
    $p = Start-Process -FilePath "$env:SystemRoot\System32\ping.exe" -ArgumentList '-n', '60', '127.0.0.1' -WorkingDirectory $o -WindowStyle Hidden -PassThru
    try {
      $r = Remove-OrphanDirSafely -Path $o -NowUtc $now
      Check (-not $r.Ok -and (Test-Path -LiteralPath (Join-Path $o 'a.txt')) -and (Get-ArchiveCount 'i-brug') -eq 0) 'orphan i brug af et andet program: beholdt, intet arkiv'
    } finally { $p.Kill(); $p.WaitForExit() }
  }

  # 7. Laasen (#8331): git selv naegter at fjerne en laast mappe, ogsaa fra en gammel kopi af oprydningen.
  function New-Tree([string]$Name) {
    $p = Join-Path $repo ".claude/worktrees/$Name"; G worktree add -q $p -b "claude/$Name"
    return $p
  }
  $live = New-Tree 'laas-levende'; $idle = New-Tree 'laas-stille'; $foreign = New-Tree 'laas-fremmed'
  G worktree lock --reason 'et andet program' $foreign
  Clear-Sessions; Set-Session $PID (Join-Path $live 'frontend')
  Sync-SessionLocks -RepoRoot $repo
  Check ((Get-WorktreeLock $live) -like 'cz-session*') 'laas: mappe med levende session laast'
  Check ($null -eq (Get-WorktreeLock $idle)) 'laas: mappe uden session ikke laast'
  Check ((Get-WorktreeLock $foreign) -eq 'et andet program') 'laas: et andet programs laas uroert'

  [IO.File]::WriteAllText((Join-Path $sessions "$PID.json"), '{"pid":')
  Sync-SessionLocks -RepoRoot $repo
  Check ((Get-WorktreeLock $live) -like 'cz-session*') 'laas: bliver, naar en levende sessions fil ikke kan laeses'
  Check ($null -eq (Get-WorktreeLock $idle)) 'laas: ulaeselig sessionsfil laaser ikke alle andre mapper'
  Clear-Sessions
  $env:CZ_CLAUDE_SESSIONS_DIR = Join-Path $tmp 'findes-ikke'
  Sync-SessionLocks -RepoRoot $repo
  Check ((Get-WorktreeLock $live) -like 'cz-session*') 'laas: bliver, naar sessionslisten mangler'
  $env:CZ_CLAUDE_SESSIONS_DIR = $sessions

  $r = Remove-WorktreeSafely -WorktreePath $foreign -RepoRoot $repo -BaseRef 'HEAD'
  Check (-not $r.Ok -and (Test-Path -LiteralPath $foreign)) 'laas: et andet programs laas stopper fjernelsen'
  Check ((Get-ArchiveCount 'laas-fremmed') -eq 0) 'laas: og intet arkiv oprettes'

  # Gits egen fjernelse, som en gammel kopi af oprydningen ville kalde den.
  G worktree remove --force $live
  Check ($LASTEXITCODE -ne 0 -and (Test-Path -LiteralPath (Join-Path $live 'draft.txt'))) 'laas: git selv naegter at fjerne den laaste mappe'

  # En session starter i mappen, mens der arkiveres: laasen og mappen skal blive.
  $saveOriginal = ${function:Save-WorktreeUnversioned}
  function Save-WorktreeUnversioned([string]$WorktreePath, [string]$BaseRef, [switch]$DryRun) {
    Set-Session $PID $live
    return & $saveOriginal -WorktreePath $WorktreePath -BaseRef $BaseRef -DryRun:$DryRun
  }
  $r = Remove-WorktreeSafely -WorktreePath $live -RepoRoot $repo -BaseRef 'HEAD'
  Set-Item function:Save-WorktreeUnversioned $saveOriginal
  Check ("$($r.Errors)" -match 'en session arbejder i mappen' -and (Test-Path -LiteralPath (Join-Path $live 'draft.txt')) -and (Get-WorktreeLock $live) -like 'cz-session*') "laas: en session, der starter under arkiveringen, stopper fjernelsen ($($r.Errors))"

  if (-not (Test-Path -LiteralPath $live)) { throw 'mappen til de naeste proever er vaek' }
  Clear-Sessions; Set-Session $dead $live
  $r = Remove-WorktreeSafely -WorktreePath $live -RepoRoot $repo -BaseRef 'HEAD' -DryRun
  Check ((Get-WorktreeLock $live) -like 'cz-session*') 'laas: proevekoersel aendrer ikke laasen'
  $r = Remove-WorktreeSafely -WorktreePath $live -RepoRoot $repo -BaseRef 'HEAD'
  Check ($r.Ok -and -not (Test-Path -LiteralPath $live)) 'laas: vores egen, forladte laas stopper ikke fjernelsen'

  Clear-Sessions; Set-Session $PID $idle; Sync-SessionLocks -RepoRoot $repo
  Check ((Get-WorktreeLock $idle) -like 'cz-session*') 'laas: saettes, naar en session kommer til'
  Clear-Sessions; Sync-SessionLocks -RepoRoot $repo
  Check ($null -eq (Get-WorktreeLock $idle)) 'laas: fjernes, naar sessionen er slut'
  Check ((Get-WorktreeLock $foreign) -eq 'et andet program') 'laas: et andet programs laas stadig uroert'
} catch {
  Write-Host "FAIL undtagelse: $($_.Exception.Message) ($($_.InvocationInfo.ScriptLineNumber))" -ForegroundColor Red; $fails++
} finally {
  Remove-Item Env:\CZ_WORKTREE_ARCHIVE_ROOT -ErrorAction SilentlyContinue
  Remove-Item Env:\CZ_CLAUDE_SESSIONS_DIR -ErrorAction SilentlyContinue
  # Kun den midlertidige testmappe (.NET sletter et link, ikke dets maal); git-objekter er skrivebeskyttede.
  Get-ChildItem -LiteralPath $tmp -Recurse -Force -File | ForEach-Object { $_.IsReadOnly = $false }
  [IO.Directory]::Delete($tmp, $true)
}
if ($fails -gt 0) { Write-Host "$fails fejl" -ForegroundColor Red; exit 1 }
Write-Host 'alle arkiv-tests groenne'
