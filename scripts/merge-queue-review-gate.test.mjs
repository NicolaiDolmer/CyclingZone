// #8944 punkt 1 (ejer 30/11): merge-koeen maa aldrig merge en PR med roed eller manglende
// review-gate. Haendelsen: #8935 stod i koeen med groenne paakraevede checks, mens gaten var
// roed med uloeste Codex-P1-fund. Testene koerer den RIGTIGE Get-PrPlanEntry fra
// merge-queue.ps1 (samme funktion bruges i planen, i frisk-tjekket og lige foer merget) med
// GitHub og node mocket ud, og Get-LiveReviewGateVerdict fra scripts/lib/league-check.ps1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const queuePath = fileURLToPath(new URL('./merge-queue.ps1', import.meta.url));
const libPath = fileURLToPath(new URL('./lib/league-check.ps1', import.meta.url));
const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";

function pwsh(script) {
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim().split(/\r?\n/).pop());
}

function liveVerdict(lines, exitCode, head = HEAD) {
  return pwsh(`
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
. ${quote(libPath)}
$out = @(${lines.map(quote).join(',')})
Get-LiveReviewGateVerdict -Output $out -ExitCode ${exitCode} -HeadSha ${quote(head)} | ConvertTo-Json -Compress
`);
}

test('Get-LiveReviewGateVerdict: kun ok=true paa det pinnede hoved med exit 0 er groent', () => {
  const ok = JSON.stringify({ ok: true, headSha: HEAD, reason: 'review-gate groen paa HEAD aaaaaaa (hoejrisiko: Codex + Claude)' });
  assert.equal(liveVerdict([ok], 0).code, 0);
});

test('Get-LiveReviewGateVerdict: roed live-gate giver SKIP-aarsagen fra gaten', () => {
  const red = JSON.stringify({ ok: false, headSha: HEAD, reason: 'review-gate roed paa HEAD aaaaaaa: 3 uloest(e) P0/P1-fund fra Codex' });
  const v = liveVerdict([red], 1);
  assert.equal(v.code, 1);
  assert.match(v.reason, /3 uloest\(e\) P0\/P1-fund fra Codex/);
});

test('Get-LiveReviewGateVerdict: fail-closed ved andet hoved, modsigende exit, stoej eller intet svar', () => {
  const okOther = JSON.stringify({ ok: true, headSha: OTHER, reason: 'groen' });
  assert.equal(liveVerdict([okOther], 0).code, 1, 'groen for et andet commit taeller ikke');
  const ok = JSON.stringify({ ok: true, headSha: HEAD, reason: 'groen' });
  assert.equal(liveVerdict([ok], 1).code, 1, 'exit != 0 vinder over ok=true');
  assert.equal(liveVerdict([JSON.stringify({ ok: 'true', headSha: HEAD })], 0).code, 1, 'kun boolsk true godtages');
  assert.equal(liveVerdict([JSON.stringify({ ok: 1, headSha: HEAD })], 0).code, 1);
  assert.equal(liveVerdict(['noget stoej', ok], 0).code, 1, 'kun praecis een JSON-linje godtages');
  assert.equal(liveVerdict([], 0).code, 1, 'intet svar = roed');
  assert.equal(liveVerdict(['{ikke json'], 0).code, 1);
  assert.equal(liveVerdict([ok], 0, 'kort').code, 1, 'ukendt pinnet hoved = roed');
});

// Koerer merge-queue.ps1's rigtige Get-PrPlanEntry. $gateBucket = review-gate-checkets status,
// $live = merge-check-svaret (null = merge-check maa ikke kaldes).
function planEntry({ gateBucket, live, liveExit = live?.ok ? 0 : 1, required = 'pass', ownerGo = { exit: 0, out: 'PR #8935: OK: ikke ejer-go (kategori d)' } }) {
  const script = `
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
$ast=[Management.Automation.Language.Parser]::ParseFile(${quote(queuePath)},[ref]$null,[ref]$null)
$fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-PrPlanEntry'},$true)
if (-not $fn.Extent.Text.Contains('} catch { $checksExit = 1 }')) { throw 'fixture: catch-teksten i Get-PrPlanEntry er aendret; opdater testens planError-indsaetning' }
Invoke-Expression ($fn.Extent.Text.Replace('$PSScriptRoot', '$global:QueueRoot').Replace('} catch { $checksExit = 1 }', '} catch { $script:planError = "$_ @ $($_.InvocationInfo.PositionMessage)"; $checksExit = 1 }'))
$script:planError = $null
. ${quote(libPath)}
$Repo='NicolaiDolmer/CyclingZone'; $CodeRabbitNight=$false; $global:QueueRoot=${quote(fileURLToPath(new URL('.', import.meta.url)))}
$script:head=${quote(HEAD)}; $script:liveCalls=0; $script:ownerCalls=0
function Get-PrCheckSnapshot { [pscustomobject]@{
  required=@([pscustomobject]@{ name='ci'; bucket=${quote(required)} })
  all=@([pscustomobject]@{ name='ci'; bucket=${quote(required)} }, [pscustomobject]@{ name='review-gate'; bucket=${quote(gateBucket)}; startedAt='2026-11-30T13:07:00Z'; event='review-gate-status-verified' }) } }
function Invoke-GhWithRetry { param([object[]]$GhArgs, [switch]$TolerateFailure)
  $joined = $GhArgs -join ' '
  if ($joined -match '--jq \\.headRefOid') { return $script:head }
  if ($joined -match 'check-runs') { return (ConvertTo-Json -Depth 6 -Compress -InputObject @(@{ check_runs=@(@{ name='league-size-invariant'; head_sha=$script:head; external_id="league-audit:$($script:head)"; app=@{ slug='github-actions' }; status='completed'; conclusion='success' }) })) }
  if ($joined -match 'pulls/\\d+/files') { return "backend/lib/training.js\`t" }
  return (@{ title='fix(traening): x'; mergeable='MERGEABLE'; isDraft=$false; headRefOid=$script:head; mergeStateStatus='CLEAN'; changedFiles=1; files=@() } | ConvertTo-Json -Compress)
}
function node {
  if ($args[0] -match 'review-gate\\.mjs$') {
    $script:liveCalls++
    $global:LASTEXITCODE = ${liveExit}
    return ${live ? quote(JSON.stringify(live)) : "''"}
  }
  if ($args[0] -match 'owner-go-check\\.mjs$') {
    $script:ownerCalls++
    $hi = [array]::IndexOf($args, '--head')
    if ($hi -lt 0 -or $args[$hi + 1] -ne $script:head) { throw 'owner-go-check skal have det pinnede hoved' }
    $global:LASTEXITCODE = ${ownerGo.exit}
    return ${quote(ownerGo.out)}
  }
  if ($args[0] -match 'merge-queue-files\\.mjs$') { $global:LASTEXITCODE = 0; return '{"touchesBackend":true,"touchesRailway":true,"touchesVercel":false,"solo":false,"needRailway":true}' }
  throw "uventet node-kald: $($args -join ' ')"
}
$e = Get-PrPlanEntry 8935
[pscustomobject]@{ checksExit=$e.checksExit; checksSummary=$e.checksSummary; liveCalls=$script:liveCalls; ownerCalls=$script:ownerCalls; ownerGoBlocked=$e.ownerGoBlocked; planError=$script:planError } | ConvertTo-Json -Compress
`;
  return pwsh(script);
}

test('FOER/EFTER #8935: groent check men uloeste Codex-fund paa HEAD -> koeen merger IKKE', () => {
  const entry = planEntry({
    gateBucket: 'pass',
    live: { ok: false, headSha: HEAD, reason: 'review-gate roed paa HEAD aaaaaaa: 3 uloest(e) P0/P1-fund fra Codex' },
  });
  assert.equal(entry.liveCalls, 1, 'gaten evalueres live, ikke kun via check-status');
  assert.equal(entry.checksExit, 1, 'roed = ikke klar til merge (SKIP i koeen)');
  assert.match(entry.checksSummary, /ROED.*3 uloest\(e\) P0\/P1-fund fra Codex/, 'SKIP-beskeden siger hvorfor');
});

test('roedt review-gate-check stopper uden live-kald og med klar besked', () => {
  const entry = planEntry({ gateBucket: 'fail', live: null });
  assert.equal(entry.checksExit, 1);
  assert.equal(entry.liveCalls, 0);
  assert.match(entry.checksSummary, /review-gate-check roed eller mangler paa HEAD/);
});

test('review-gate-check der afventer = vent (8), ikke merge', () => {
  const entry = planEntry({ gateBucket: 'pending', live: null });
  assert.equal(entry.checksExit, 8);
  assert.match(entry.checksSummary, /AFVENTER.*review-gate-check afventer/);
});

test('live-svar for et andet hoved end det pinnede = roed', () => {
  const entry = planEntry({ gateBucket: 'pass', live: { ok: true, headSha: OTHER, reason: 'groen' } });
  assert.equal(entry.checksExit, 1);
  assert.match(entry.checksSummary, /live-evalueringen gaelder/);
});

test('groent check + groen live-gate paa HEAD = klar til merge', () => {
  const entry = planEntry({ gateBucket: 'pass', live: { ok: true, headSha: HEAD, reason: 'review-gate groen paa HEAD aaaaaaa (hoejrisiko: Codex + Claude)' } });
  assert.equal(entry.planError, null);
  assert.equal(entry.checksExit, 0);
  assert.equal(entry.checksSummary, 'GROEN');
});

test('koeen genlaeser Get-PrPlanEntry (inkl. live-gaten) lige foer selve merget', () => {
  const source = readFileSync(queuePath, 'utf8').replace(/\r\n/g, '\n');
  const recheck = source.indexOf('  $recheck = Get-PrPlanEntry $n');
  const merge = source.indexOf("& node (Join-Path $PSScriptRoot 'wave-policy.mjs') assert-merge-allowed --pr \"$n\" --repo $Repo\n  if ($LASTEXITCODE -ne 0) {\n    Write-Host \"STOP: Boelgen har aendret sig siden preflight");
  assert.ok(recheck > 0 && merge > recheck, 'recheck sker efter alle ventetider og foer merge-kaldet');
  assert.match(source, /if \(\$recheck\.checksExit -ne 0 -or/);
});

// #9289 punkt 11 (ejer 8/12): ejer-go bundet til version. #9305 fik "merge" paa b42127d,
// og bagefter skulle versionen aendres visuelt. Koeen merger kun en spillervendt PR, naar
// owner-go-check.mjs godkender netop det pinnede hoved.
const GREEN = { gateBucket: 'pass', live: { ok: true, headSha: HEAD, reason: 'review-gate groen' } };

test('#9289 pkt. 11: ejer-go ugyldigt paa HEAD -> roed, markeret og med aarsag', () => {
  const entry = planEntry({ ...GREEN, ownerGo: { exit: 1, out: 'PR #8935: BLOKERET: ejer-go gaelder b42127d, men hoved aaaaaaa har aendret spillervendte filer' } });
  assert.equal(entry.planError, null);
  assert.equal(entry.ownerCalls, 1);
  assert.equal(entry.checksExit, 1);
  assert.equal(entry.ownerGoBlocked, true);
  assert.match(entry.checksSummary, /ejer-go: .*spillervendte filer/);
});

test('#9289 pkt. 11: fejl i ejer-go-kontrollen = blokeret (fail-closed)', () => {
  const entry = planEntry({ ...GREEN, ownerGo: { exit: 2, out: 'owner-go-check: fejl: gh' } });
  assert.equal(entry.checksExit, 1);
  assert.equal(entry.ownerGoBlocked, true);
});

test('#9289 pkt. 11: gyldigt ejer-go (eller ikke spillervendt) = groen; roed live-gate springer kontrollen over', () => {
  const ok = planEntry(GREEN);
  assert.equal(ok.planError, null);
  assert.equal(ok.checksExit, 0);
  assert.equal(ok.ownerCalls, 1);
  assert.equal(ok.ownerGoBlocked, false);
  const red = planEntry({ gateBucket: 'pass', live: { ok: false, headSha: HEAD, reason: 'roed' } });
  assert.equal(red.ownerCalls, 0);
  assert.equal(red.ownerGoBlocked, false);
});

test('#9289 pkt. 11: koeen springer en ejer-go-blokeret PR over uden at vente', () => {
  const source = readFileSync(queuePath, 'utf8').replace(/\r\n/g, '\n');
  const skip = source.indexOf('  if ($fresh.ownerGoBlocked) {');
  const wait = source.indexOf('try { $fresh = Wait-PrGreen $n $WaitPendingMinutes }');
  assert.ok(skip > 0 && wait > skip, 'SKIP sker foer ventetiden paa groenne checks');
});

test('#9289 pkt. 11 (review): Wait-PrGreen venter ikke paa ejer-go, og recheck lige foer merge springer kun PR\'en over', () => {
  const source = readFileSync(queuePath, 'utf8').replace(/\r\n/g, '\n');
  assert.match(source, /while \(\$last\.checksExit -ne 0 -and -not \$last\.ownerGoBlocked -and/);
  const recheck = source.indexOf('  $recheck = Get-PrPlanEntry $n');
  const skip = source.indexOf('  if ($recheck.ownerGoBlocked -and $recheck.headSha -eq $fresh.headSha) {', recheck);
  const stop = source.indexOf('  if ($recheck.checksExit -ne 0 -or', recheck);
  assert.ok(recheck > 0 && skip > recheck && stop > skip, 'ejer-go-SKIP kommer foer STOP-grenen');
  assert.match(source.slice(skip, stop), /\$script:skipped \+= \$n\n    continue/);
});
