function Get-LeagueCheckExitCode {
  param([object[]] $Checks)
  $league = @($Checks | Where-Object { $_.name -eq 'league-size-invariant' })
  if ($league.Count -ne 1) { return 1 }
  if ($league[0].bucket -eq 'pass') { return 0 }
  if ($league[0].bucket -eq 'pending') { return 8 }
  return 1
}

# #6654 (rule 35): review-gate stopper merge-koeen ogsaa foer ejeren goer den
# required. Seneste koersel gaelder (en koersel uden startedAt, eller med
# GitHubs nul-dato, er endnu ikke startet og regnes som nyest). Rod, skippet og
# MANGLENDE check = stop (1): en PR uden gate-koersel har intet review-bevis.
# Afventer = vent (8).
# Kun den raekke scripts/lib/pr-checks.mjs har efterproevet taeller (#9055, Codex-fund #6657):
# commit-statussen `review-gate` skrevet af mains workflow_run-koersel, hvis gate-job hedder
# `review-gate PR#<N> <HEAD>` (review-gate.mjs readTrustedGateStatus). Event-feltet er da
# 'review-gate-status-verified', som intet GitHub-event hedder; et raat check med samme navn fra en
# PR-styret workflow kan derfor ikke efterligne gaten. Inputtet er pr-checks.mjs' `all`-liste.
function Test-TrustedReviewGateCheck($Check) {
  if ($Check.name -ne 'review-gate') { return $false }
  $eventProp = $Check.PSObject.Properties['event']
  return [bool]($eventProp -and $eventProp.Value -eq 'review-gate-status-verified')
}

function Get-ReviewGateCheckExitCode {
  param([object[]] $Checks)
  $runs = @($Checks | Where-Object { Test-TrustedReviewGateCheck $_ })
  if ($runs.Count -eq 0) { return 1 }
  $gate = @($runs | Sort-Object -Descending {
      $at = $_.startedAt
      if ($at) { $dt = [datetime]$at; if ($dt.Year -gt 1) { return $dt } }
      [datetime]::MaxValue
    })
  if ($gate[0].bucket -eq 'pass') { return 0 }
  if ($gate[0].bucket -eq 'pending') { return 8 }
  return 1
}

# #8944 punkt 1 (ejer 30/11): check-status alene er ikke nok. En groen review-gate-koersel kan
# vaere foraeldet (Codex-fund paa samme HEAD, refresh i Actions-koe), saa koeen evaluerer gaten
# LIVE lige foer merget: `node scripts/review-gate.mjs merge-check --pr N --head <sha>`.
# Kun exit 0 + praecis een JSON-linje med ok=true for det pinnede hoved giver 0; alt andet = 1.
function Get-LiveReviewGateVerdict {
  param([object[]] $Output, [int] $ExitCode, [string] $HeadSha)
  $fail = { param($why) [pscustomobject]@{ code = 1; reason = $why } }
  if ($HeadSha -notmatch "^[0-9a-f]{40}$") { return (& $fail "review-gate: PR-hovedet er ukendt") }
  $lines = @($Output | Where-Object { $null -ne $_ -and ([string]$_).Trim() } | ForEach-Object { ([string]$_).Trim() })
  $verdict = $null
  if ($lines.Count -eq 1) { try { $verdict = $lines[0] | ConvertFrom-Json -ErrorAction Stop } catch { $verdict = $null } }
  if ($null -eq $verdict -or -not $verdict.PSObject.Properties["ok"]) {
    return (& $fail "review-gate: live-evalueringen gav intet laesbart svar (exit $ExitCode)")
  }
  $reason = if ($verdict.PSObject.Properties["reason"] -and $verdict.reason) { [string]$verdict.reason } else { "review-gate roed" }
  $liveHead = if ($verdict.PSObject.Properties["headSha"]) { [string]$verdict.headSha } else { "" }
  if ($ExitCode -ne 0 -or -not ($verdict.ok -is [bool] -and $verdict.ok)) { return (& $fail $reason) }
  if ($liveHead -ne $HeadSha) { return (& $fail "review-gate: live-evalueringen gaelder $liveHead, ikke HEAD $HeadSha") }
  return [pscustomobject]@{ code = 0; reason = $reason }
}

# #7312: gh pr checks omits a green audit inside a skipped Actions suite.
# Read the actual checks on the pinned PR head; never infer success from the suite.
function Get-LeagueRestCheckExitCode {
  param([object[]] $Checks, [string] $HeadSha)
  if ($HeadSha -notmatch '^[0-9a-f]{40}$' -or $Checks.Count -ne 1) { return 1 }
  try {
    $check = $Checks[0]
    if ($check.name -ne 'league-size-invariant' -or $check.head_sha -ne $HeadSha -or
        $check.external_id -ne "league-audit:$HeadSha" -or $check.app.slug -ne 'github-actions') { return 1 }
    if ($check.status -in @('queued', 'in_progress')) { return 8 }
    if ($check.status -eq 'completed' -and $check.conclusion -eq 'success') { return 0 }
  } catch { return 1 }
  return 1
}
