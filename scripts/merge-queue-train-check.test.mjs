import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// #8505: koeens side af den faelles hovedkontrol. Funktionerne koeres som de staar i
// merge-queue.ps1; GitHub og node-modulet er byttet ud med faste svar.
const queue = fileURLToPath(new URL('./merge-queue.ps1', import.meta.url)).replaceAll("'", "''");
const source = readFileSync(new URL('./merge-queue.ps1', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const stop = source.slice(source.indexOf('  try { Invoke-SharedTrainCi } catch {}'), source.indexOf('  if (-not (Wait-BatchMigrations))'));

// ci: udfald pr. SHA. answers: svar fra train-check.mjs pr. kommando ('$null' = intet svar).
function train({ ci, answers = {}, migration = false, flags = '', check = '' }) {
  const names = Object.keys(ci);
  const res = spawnSync('pwsh', ['-NoProfile', '-Command', `
    Set-StrictMode -Version Latest; $ErrorActionPreference='Stop';
    $DryRun=$false; $NoSharedCheck=$false; ${flags}
    $CiTimeoutMinutes=90; $StallMinutes=45; $batchLabel='toget'; $script:queueStall=$null; $script:ciUnverified=$false;
    $script:ciResults=@{}; $script:batchShas=@('${names.join("','")}');
    $script:trainEntries=@(${names.map((s, i) => `[pscustomobject]@{number=${i + 1};sha='${s}';needsMigration=$${migration};touchesBackend=$false;touchesRailway=$false;touchesVercel=$false}`).join(',')});
    $ci=@{${names.map((s) => `'${s}'='${ci[s]}'`).join(';')}};
    $ast=[Management.Automation.Language.Parser]::ParseFile('${queue}',[ref]$null,[ref]$null);
    foreach($name in 'Wait-BatchCi','Invoke-SharedTrainCi','Write-TrainCheckShadow'){
      $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true);
      Invoke-Expression $fn.Extent.Text }
    function Wait-ForWorkflowRun { param($WorkflowFile,$Sha,$TimeoutMinutes,$Label,$StallMinutes)
      Write-Host "WAIT=$Sha"; Write-Host "FRIST=$TimeoutMinutes"; $script:workflowRunState=$ci[$Sha];
      if($ci[$Sha] -eq 'sent groen'){ $ci[$Sha]='success'; $script:queueStall='haenger'; return $false }
      if($ci[$Sha] -eq 'kast'){ $ci[$Sha]='success'; throw 'fejl i ventetiden' }
      if($ci[$Sha] -eq 'stall'){ $script:queueStall='haenger'; return $false }
      return ($ci[$Sha] -eq 'success') }
    function Invoke-TrainCheck([string]$Command,[string[]]$Extra=@()) {
      Write-Host "CHECK=$Command $($Extra -join ' ')"; ${check}
      switch($Command){ ${Object.entries(answers).map(([k, v]) => `'${k}' { return ${v} }`).join(' ')} default { return $null } } }
    function Write-TrainCulprit { $first=@($script:trainEntries | Where-Object { $script:ciResults[$_.sha] -eq $false })[0]; Write-Host "CULPRIT=$($first.number)" }
    function Stop-QueueStall { Write-Host 'STALL'; exit 1 }
    ${stop}
    Write-Host 'CONTINUE'`], { encoding: 'utf8' });
  const lines = res.stdout.split(/\r?\n/);
  const pick = (key) => lines.filter((l) => l.startsWith(`${key}=`)).map((l) => l.slice(key.length + 1).trim());
  return { status: res.status, waits: pick('WAIT'), limits: pick('FRIST'), checks: pick('CHECK'), culprit: pick('CULPRIT')[0], go: lines.includes('CONTINUE'), out: res.stdout + res.stderr };
}
const off = { prepare: '[pscustomobject]@{shared=$false}', shadow: "[pscustomobject]@{line='SKYGGE'}" };
const on = (verify) => ({ prepare: '[pscustomobject]@{shared=$true;cancelled=2}', verify });
const GREEN = "[pscustomobject]@{green=$true;base='00000000aaaa'}";
const RED = "[pscustomobject]@{green=$false;reason='roed'}";
const S = 'success';
const F = 'failure';

test('skygge: alle togforloeb afgoeres praecis som uden skygge', () => {
  const trains = [
    { ci: { s1: S, s2: S, s3: S }, go: true, current: 'groen' },
    { ci: { s1: F, s2: F, s3: F }, culprit: '1', current: 'roed' },
    { ci: { s1: S, s2: F, s3: F }, culprit: '2', current: 'roed' },
    { ci: { s1: S, s2: S, s3: F }, culprit: '3', current: 'roed' },
    { ci: { s1: S, s2: S, s3: 'blocked' }, current: 'ukendt' },
    { ci: { s1: S, s2: S, s3: 'pending' }, current: 'ukendt' },
  ];
  for (const { ci, go = false, culprit, current } of trains) {
    const withShadow = train({ ci, answers: off });
    const without = train({ ci, flags: '$NoSharedCheck=$true;' });
    for (const run of [withShadow, without]) {
      assert.equal(run.go, go, run.out);
      assert.equal(run.status, go ? 0 : 1);
      assert.equal(run.culprit, culprit);
      assert.deepEqual(run.waits, ['s1', 's2', 's3']);
    }
    assert.deepEqual(withShadow.checks, ['prepare', `shadow --current ${current}`]);
    assert.deepEqual(without.checks, []);
  }
});

test('skygge: fejl, intet svar eller et vildledende svar aendrer intet', () => {
  for (const extra of [{ check: "throw 'node mangler';" }, { answers: {} }, { answers: { ...off, shadow: "[pscustomobject]@{line='x';verdict='roed';green=$false}" } }]) {
    const green = train({ ci: { s1: S, s2: S }, ...extra });
    assert.ok(green.go, green.out);
    const bad = train({ ci: { s1: F, s2: S }, ...extra });
    assert.equal(bad.status, 1);
    assert.equal(bad.culprit, '1');
  }
});

test('taendt: groen faelles kontrol med bevis erstatter kontrollen pr. SHA', () => {
  const run = train({ ci: { s1: 'blocked', s2: 'blocked', s3: S }, answers: on(GREEN) });
  assert.ok(run.go, run.out);
  assert.deepEqual(run.waits, ['s3', 's3']);
  assert.deepEqual(run.limits, ['60', '90'], 'den faelles ventetid aeder ikke hele koeens tid');
  const stallDefault = Number(source.match(/\[(?:int|double)\] \$StallMinutes = (\d+)/)[1]);
  assert.ok(stallDefault > 0 && stallDefault < 60, 'haenger-alarmen gaar foer den faelles frist');
});

test('taendt: bliver koerslen groen lige efter haenger-alarmen, stopper koeen ikke', () => {
  const run = train({ ci: { s1: 'blocked', s2: 'sent groen' }, answers: on(GREEN) });
  assert.ok(run.go, run.out);
  assert.doesNotMatch(run.out, /STALL/);
});

test('taendt: roedt tog kontrolleres pr. SHA, og den skyldige findes foerst, midt og sidst', () => {
  for (const [ci, culprit] of [[{ s1: F, s2: F, s3: F }, '1'], [{ s1: S, s2: F, s3: F }, '2'], [{ s1: S, s2: S, s3: F }, '3']]) {
    const run = train({ ci, answers: on(RED) });
    assert.equal(run.status, 1);
    assert.equal(run.culprit, culprit);
    assert.deepEqual(run.waits, ['s3', 's1', 's2', 's3']);
  }
});

test('taendt: afbrudt, manglende eller haengende faelles koersel stopper koeen', () => {
  for (const [state, verify] of [['blocked', RED], ['pending', RED], ['blocked', '$null']]) {
    const run = train({ ci: { s1: S, s2: S, s3: state }, answers: on(verify) });
    assert.equal(run.go, false, run.out);
    assert.equal(run.culprit, undefined, 'intet roedt bevis = ingen skyldig');
    assert.match(run.out, /endnu ikke verificeret groen/);
  }
  const stalled = train({ ci: { s1: S, s2: 'stall' }, answers: on(RED) });
  assert.equal(stalled.go, false);
  assert.match(stalled.out, /STALL/);
  assert.ok(stalled.checks.includes('verify'), 'de afbrudte koersler startes igen, foer koeen stopper');
});

test('taendt: et mistet svar paa afbrydelsen genopretter koerslerne', () => {
  const run = train({ ci: { s1: S, s2: S }, answers: { prepare: '$null' } });
  assert.ok(run.go);
  assert.deepEqual(run.checks, ['prepare', 'restore', 'shadow --current groen']);
});

test('taendt: intet svar paa beviset eller en fejl i ventetiden efterlader ikke koersler afbrudt', () => {
  const silent = train({ ci: { s1: S, s2: S }, answers: on('$null') });
  assert.ok(silent.go, silent.out);
  assert.deepEqual(silent.checks.slice(0, 3), ['prepare', 'verify', 'restore']);
  assert.deepEqual(silent.waits, ['s2', 's1', 's2']);
  const thrown = train({ ci: { s1: S, s2: 'kast' }, answers: on(RED) });
  assert.ok(thrown.go, thrown.out);
  assert.deepEqual(thrown.checks.slice(0, 2), ['prepare', 'verify']);
});

test('migration, enkeltmerge, -DryRun og -NoSharedCheck bruger altid kontrol pr. SHA', () => {
  const migration = train({ ci: { s1: S, s2: S }, migration: true, answers: on(GREEN) });
  assert.deepEqual(migration.waits, ['s1', 's2']);
  assert.deepEqual(migration.checks, ['shadow --current groen --solo']);
  assert.deepEqual(train({ ci: { s1: S }, answers: on(GREEN) }).checks, []);
  for (const flags of ['$DryRun=$true;', '$NoSharedCheck=$true;']) {
    const run = train({ ci: { s1: S, s2: S }, answers: on(GREEN), flags });
    assert.deepEqual([run.checks, run.waits], [[], ['s1', 's2']]);
  }
});

test('det rigtige kald: argumenter, sidste linje som svar, og intet svar ved fejl', () => {
  const call = (body) => {
    const res = spawnSync('pwsh', ['-NoProfile', '-Command', `
      Set-StrictMode -Version Latest; $ErrorActionPreference='Stop'; $Repo='fixture/repo'; $script:batchShas=@('s1','s2');
      $ast=[Management.Automation.Language.Parser]::ParseFile('${queue}',[ref]$null,[ref]$null);
      $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-TrainCheck'},$true);
      Invoke-Expression ($fn.Extent.Text.Replace('$PSScriptRoot',"'scripts'"));
      function node { Write-Host "ARGS=$(($args | Select-Object -Skip 1) -join ' ')"; ${body} }
      $r=Invoke-TrainCheck 'shadow' @('--current','groen');
      Write-Host "SVAR=$(if($null -eq $r){'intet'}else{$r.line})"`], { encoding: 'utf8' });
    return res.stdout.split(/\r?\n/).filter(Boolean);
  };
  assert.deepEqual(call(`$global:LASTEXITCODE=0; 'stoej'; '{"line":"ok"}'`), ['ARGS=shadow --repo fixture/repo --shas s1,s2 --current groen', 'SVAR=ok']);
  for (const bad of [`$global:LASTEXITCODE=1; '{"line":"ok"}'`, `$global:LASTEXITCODE=0; '<html>'`, '$global:LASTEXITCODE=0;', "throw 'mangler'"]) assert.equal(call(bad).at(-1), 'SVAR=intet', bad);
});

test('koeens afgoerelse laeser aldrig skyggens svar', () => {
  assert.match(source, /\n {2}try \{ Invoke-SharedTrainCi \} catch \{\}\n {2}\$ciOk = Wait-BatchCi\n {2}try \{ Write-TrainCheckShadow \$ciOk \} catch \{\}\n {2}if \(-not \$ciOk\) \{/);
  assert.equal(source.match(/Write-TrainCheckShadow/g).length, 2, 'defineret og kaldt een gang');
  const fn = source.slice(source.indexOf('function Write-TrainCheckShadow'), source.indexOf('# Review #6357 M1'));
  assert.doesNotMatch(fn, /\$script:\w+ =|exit /, 'skyggen saetter ingen tilstand og stopper intet');
});
