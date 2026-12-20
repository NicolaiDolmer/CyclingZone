# merge-result-worktree.ps1 - det midlertidige worktree til merge-resultat-vagten (#5271).
#
# scripts/merge-result-guard.mjs bygger merge-resultatet (origin/main + PR-hovederne) i et
# midlertidigt, detached worktree og koerer de hurtige faste kontroller dér. Hovedcheckoutet
# skifter aldrig branch. Dette script ejer kun de to farlige skridt og bruger repoets
# eksisterende scripts til dem:
#   -Action Create : git worktree add --detach <Path> <BaseRef>, derefter
#                    scripts/setup-worktree.ps1 (node_modules som junctions til den delte,
#                    lockfile-hashede cache; aldrig til hovedcheckoutet, #3367).
#                    Findes <Path> allerede (en afbrudt koersel), fjernes det foerst sikkert.
#   -Action Remove : Remove-WorktreeSafely fra scripts/lib/archive-worktree-unversioned.ps1,
#                    den eneste godkendte vej (#7837): links ud uden at foelge dem, arkiv,
#                    foerst derefter fjernes worktreet.
#
# Exit 0 = gjort. Exit 1 = fejlet (beskeden staar paa stderr); vagten merger saa intet.
#
# Brug (kaldes af merge-result-guard.mjs, ikke manuelt):
#   pwsh -NoProfile -File scripts/merge-result-worktree.ps1 -Action Create -Path <wt> -RepoRoot <main>
#   pwsh -NoProfile -File scripts/merge-result-worktree.ps1 -Action Remove -Path <wt> -RepoRoot <main>

param(
  [Parameter(Mandatory)][ValidateSet('Create', 'Remove')][string] $Action,
  [Parameter(Mandatory)][string] $Path,
  [Parameter(Mandatory)][string] $RepoRoot,
  [string] $BaseRef = 'origin/main'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'lib\archive-worktree-unversioned.ps1')

function Remove-GuardWorktree {
  if (-not (Test-Path -LiteralPath $Path)) {
    & git -C $RepoRoot worktree prune 2>&1 | Out-Null
    return $true
  }
  $safe = Remove-WorktreeSafely -WorktreePath $Path -RepoRoot $RepoRoot
  if (-not $safe.Ok) {
    [Console]::Error.WriteLine("merge-result-worktree: $Path kunne ikke fjernes sikkert: $($safe.Errors -join '; ')")
    return $false
  }
  & git -C $RepoRoot worktree prune 2>&1 | Out-Null
  return $true
}

# Vagten maa aldrig roere hovedcheckoutet selv.
$fullPath = [IO.Path]::GetFullPath($Path).TrimEnd('\', '/')
$fullRoot = [IO.Path]::GetFullPath($RepoRoot).TrimEnd('\', '/')
if ($fullPath -ieq $fullRoot) {
  [Console]::Error.WriteLine('merge-result-worktree: stien er hovedcheckoutet; afbrudt.')
  exit 1
}

if ($Action -eq 'Remove') {
  if (Remove-GuardWorktree) { exit 0 } else { exit 1 }
}

# Create
if (-not (Remove-GuardWorktree)) { exit 1 }
$parent = Split-Path -Parent $Path
if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
$out = & git -C $RepoRoot worktree add --detach $Path $BaseRef 2>&1
if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine("merge-result-worktree: git worktree add fejlede: $($out | Select-Object -Last 3)")
  exit 1
}
& pwsh -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'setup-worktree.ps1') -WorktreeRoot $Path -MainRepoRoot $RepoRoot -Quiet
if ($LASTEXITCODE -ne 0) {
  [Console]::Error.WriteLine('merge-result-worktree: setup-worktree.ps1 fejlede; worktreet fjernes igen.')
  Remove-GuardWorktree | Out-Null
  exit 1
}
exit 0
