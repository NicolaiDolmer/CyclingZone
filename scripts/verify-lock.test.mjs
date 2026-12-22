// scripts/verify-lock.test.mjs
// ============================================================
// Beviser at scripts/verify-lock.ps1 rent faktisk begraenser samtidighed (#5142)
// og at en wrapper aldrig kan laase semaforen med sine egne slot-filer (#5566).
//
// De foerste tests starter 3 parallelle kommandoer gennem semaforen med -Max 2
// og maaler hvor mange der var inde SAMTIDIG. De maaler ikke paa exit-koder
// alene: en semafor der ved en fejl slap alle tre igennem ville stadig give
// 3 x exit 0. Derfor registrerer hver dummy-kommando sin egen tilstedevaerelse
// i en fil og observerer selv hvor mange andre der er inde imens.
//
// #5566-testene daekker slot-oprydningen: en laeser der holder slot-filer aabne
// uden FileShare.Delete (kun Windows, hvor det blokerer en sletning), PID-genbrug
// via starttid, slot-filer i det gamle format, og retry/udskudt sletning via en
// testsoem (CZ_VERIFY_LOCK_TEST_FAIL_DELETES) saa logikken ogsaa koerer paa Linux.
// Alle tests bruger en temp-slotmappe, aldrig den delte .claude/run/verify-slots.
//
// Run: node --test scripts/verify-lock.test.mjs
// Kraever pwsh paa PATH (springes over hvis den mangler).
//
// Refs #5142, #5566.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync, mkdirSync, existsSync, unlinkSync, utimesSync, statSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "verify-lock.ps1");
const hasPwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"], { shell: false }).status === 0;
const isWindows = process.platform === "win32";

// Wrapperen skriver denne tekst paa stderr naar en egen slot-fil ikke kunne
// slettes og er lagt i ko til et senere forsoeg.
const DEFERRED = "sletning udskudt";

// Ingen arvet testsoem eller slot-mappe fra kalderens miljoe.
const baseEnv = { ...process.env };
delete baseEnv.CZ_VERIFY_LOCK_TEST_FAIL_DELETES;
delete baseEnv.CZ_VERIFY_SLOT_DIR;
delete baseEnv.CZ_VERIFY_LOCK_HELD_SLOT;
delete baseEnv.CZ_VERIFY_LANE;
baseEnv.CZ_VERIFY_RUNTIME = 'claude';

let work;
let slotDir;
let markerDir;
let dummy;
let holdScript;
let listScript;
let openHelper;

before(() => {
  work = mkdtempSync(join(tmpdir(), "verify-lock-test-"));
  slotDir = join(work, "slots");
  markerDir = join(work, "markers");
  mkdirSync(slotDir, { recursive: true });
  mkdirSync(markerDir, { recursive: true });

  // Dummy-kommando: markér at jeg koerer, hold slottet i ~1,2 s mens jeg
  // observerer hvor mange andre der er inde, ryd op, og skriv mit maksimum.
  dummy = join(work, "dummy.mjs");
  writeFileSync(
    dummy,
    [
      'import { writeFileSync, unlinkSync, readdirSync } from "node:fs";',
      'import { join } from "node:path";',
      "const [id, dir] = process.argv.slice(2);",
      'const me = join(dir, `run-${id}`);',
      'writeFileSync(me, "1");',
      "let max = 0;",
      "const until = Date.now() + 1200;",
      "while (Date.now() < until) {",
      '  const n = readdirSync(dir).filter((f) => f.startsWith("run-")).length;',
      "  if (n > max) max = n;",
      "}",
      "unlinkSync(me);",
      'writeFileSync(join(dir, `max-${id}`), String(max));',
      "",
    ].join("\n"),
    "utf8",
  );

  // Holder-kommando: markér at slottet er taget, hold det til stop-filen findes
  // (+500 ms, saa laeser-hjaelperen er lukket foer wrapperen rydder op).
  holdScript = join(work, "hold.mjs");
  writeFileSync(
    holdScript,
    [
      'import { writeFileSync, existsSync } from "node:fs";',
      "const [marker, stop] = process.argv.slice(2);",
      'writeFileSync(marker, "1");',
      "const cap = setTimeout(() => process.exit(0), 90000);",
      "const poll = setInterval(() => {",
      "  if (!existsSync(stop)) return;",
      "  clearInterval(poll);",
      "  clearTimeout(cap);",
      "  setTimeout(() => process.exit(0), 500);",
      "}, 50);",
      "",
    ].join("\n"),
    "utf8",
  );

  // List-kommando: skriv navn + indhold af alle slot-filer mens slottet holdes.
  listScript = join(work, "list.mjs");
  writeFileSync(
    listScript,
    [
      'import { writeFileSync, readdirSync, readFileSync } from "node:fs";',
      'import { join } from "node:path";',
      "const [dir, out] = process.argv.slice(2);",
      "const seen = readdirSync(dir)",
      '  .filter((f) => f.startsWith("slot-") && f.endsWith(".json"))',
      "  .sort()",
      '  .map((name) => ({ name, content: readFileSync(join(dir, name), "utf8") }));',
      "writeFileSync(out, JSON.stringify(seen));",
      "",
    ].join("\n"),
    "utf8",
  );

  // Laeser-hjaelper (Windows): aabner hver slot-fil med FileShare.Read UDEN
  // Delete, som Get-Content i en aeldre wrapper, og holder den aaben til
  // stop-filen findes. Saalaenge kan ejeren ikke slette filen.
  openHelper = join(work, "hold-open.ps1");
  writeFileSync(
    openHelper,
    [
      "param([string]$Dir, [string]$Stop, [string]$Ready)",
      "$held = @{}",
      "Set-Content -LiteralPath $Ready -Value '1'",
      "$until = (Get-Date).AddSeconds(90)",
      "while (-not (Test-Path -LiteralPath $Stop) -and (Get-Date) -lt $until) {",
      "  foreach ($f in [System.IO.Directory]::GetFiles($Dir, 'slot-*.json')) {",
      "    if (-not $held.ContainsKey($f)) {",
      "      try { $held[$f] = [System.IO.File]::Open($f, 'Open', 'Read', 'Read') } catch { $null = $_ }",
      "    }",
      "  }",
      "  [System.Threading.Thread]::Sleep(1)",
      "}",
      "foreach ($h in $held.Values) { $h.Dispose() }",
      "",
    ].join("\n"),
    "utf8",
  );
});

after(() => {
  try { rmSync(work, { recursive: true, force: true }); } catch { /* best effort */ }
});

function runThroughLock(id) {
  return new Promise((resolve) => {
    const child = spawn(
      "pwsh",
      [
        "-NoProfile", "-File", SCRIPT,
        "-Max", "2",
        "-Timeout", "120",
        "-SlotDir", slotDir,
        "-Label", `test-${id}`,
        "--", "node", dummy, String(id), markerDir,
      ],
      { stdio: "ignore", env: baseEnv },
    );
    child.on("close", (code) => resolve(code));
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Monotont ur (regel 16): et vaegur-spring maa hverken forlaenge eller afkorte ventetiden.
async function waitFor(predicate, timeoutMs, stepMs = 50) {
  const until = performance.now() + timeoutMs;
  while (performance.now() < until) {
    if (predicate()) return true;
    await sleep(stepMs);
  }
  return predicate();
}

async function withTimeout(promise, ms, what) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} blev ikke faerdig inden for ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, limit]);
  } finally {
    clearTimeout(timer);
  }
}

function freshDir(name) {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function slotFiles(dir) {
  return readdirSync(dir).filter((f) => f.startsWith("slot-") && f.endsWith(".json"));
}

// PID-delen af slot-<stamp>-<pid>-<guid8>.json.
function namePid(name) {
  const m = /^slot-[^-]+-(\d+)-[^-]+\.json$/.exec(name);
  return m ? Number(m[1]) : NaN;
}

// En fremmed slot-fil med et tidligt tidsstempel, saa den sorterer foerst.
function writeFakeSlot(dir, payload) {
  const name = `slot-20000101T000000000-${payload.pid}-0badf00d.json`;
  writeFileSync(join(dir, name), JSON.stringify(payload), "utf8");
  return name;
}

// Saetter en slot-fils mtime ~60 s tilbage, altsaa aeldre end
// $UnreadableGraceSec (10 s) i verify-lock.ps1. Uden dette er den nyskrevne
// fake-fil under 10 s gammel naar wrapperen laeser den, saa den taeller som
// levende via "ung + ulaeselig = kandidat under skrivning" - ogsaa hvis
// Read-SlotInfo slet ikke kunne parse den. Testen ville saa bestaa selv med en
// parser der altid kaster (diff-tjek 24/9, #5566). Aeldre gemmer den kun
// invarianten den skal daekke: et levende slot laest korrekt via PID+startedAt.
function ageSlotFile(dir, name) {
  const past = new Date(Date.now() - 60_000);
  utimesSync(join(dir, name), past, past);
}

function lockSync(dir, flags, command, extraEnv = {}) {
  return spawnSync(
    "pwsh",
    ["-NoProfile", "-File", SCRIPT, ...flags, "-SlotDir", dir, "--", ...command],
    { encoding: "utf8", env: { ...baseEnv, ...extraEnv } },
  );
}

function startLock(dir, flags, command, extraEnv = {}) {
  const child = spawn(
    "pwsh",
    ["-NoProfile", "-File", SCRIPT, ...flags, "-SlotDir", dir, "--", ...command],
    { env: { ...baseEnv, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"] },
  );
  return trackRun(child);
}

function trackRun(child) {
  const run = { child, stdout: "", stderr: "" };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d) => { run.stdout += d; });
  child.stderr.on("data", (d) => { run.stderr += d; });
  // "close" kommer foerst naar stdout/stderr er droenet, saa fejlteksten har hele outputtet.
  // signal er sat (og code null) naar processen blev draebt udefra.
  run.ended = null;
  run.done = new Promise((resolve) => child.on("close", (code, signal) => { run.ended = { code, signal }; resolve(code); }));
  return run;
}

function describeRun(run) {
  const { code, signal } = run.ended ?? { code: run.child.exitCode, signal: run.child.signalCode };
  return `exit=${code} signal=${signal} stderr=${JSON.stringify(run.stderr)} stdout=${JSON.stringify(run.stdout)}`;
}

// Lock-timeouten skal daekke tre serielle procesventetider (PROCESS_WAIT_MS) plus margin,
// ellers kan den foerste ventende give op (exit 75) foer slottet frigives (Codex #6817).
const LOCK_TIMEOUT_S = 120;

function runtimeHolder(dir, runtime, id, max = 2) {
  const marker = join(dir, `entered-${id}`), stop = join(dir, `stop-${id}`);
  const run = startLock(dir, ['-Runtime', runtime, '-Max', String(max), '-Timeout', String(LOCK_TIMEOUT_S)], ['node', holdScript, marker, stop]);
  return Object.assign(run, { marker, stop });
}

// CI-runnere starter pwsh langsomt; tre processer i traek kan tage over 10 s.
// Graensen er kun et loft for ventetiden: raekkefoelge-tjekkene er uaendrede.
const PROCESS_WAIT_MS = 30000;

async function entered(run) {
  // Afsluttet = "close" (ogsaa ved signal); exitCode alene forbliver null for en draebt proces.
  assert.ok(await waitFor(() => existsSync(run.marker) || run.ended !== null, PROCESS_WAIT_MS), `holder neither entered nor ended: ${describeRun(run)}`);
  assert.ok(existsSync(run.marker), `holder failed: ${describeRun(run)}`);
}

async function waiting(run) {
  assert.ok(await waitFor(() => run.stdout.includes('venter paa slot') || existsSync(run.marker) || run.ended !== null, PROCESS_WAIT_MS), `holder neither queued nor ended: ${describeRun(run)}`);
  assert.ok(run.stdout.includes('venter paa slot'), `expected waiting admission: ${describeRun(run)}`);
  assert.equal(existsSync(run.marker), false);
}

async function releaseHolders(runs) {
  for (const run of runs) writeFileSync(run.stop, 'stop');
  await withTimeout(Promise.all(runs.map(run => run.done)), 40000, 'runtime holders');
}

// CI-flaken i wave-prioritetsproeven: holderen kom aldrig ind, og senere pwsh-kald i samme
// koersel endte med status null (signal). entered() saa kun exitCode, der forbliver null for
// en draebt proces, ventede 30 s og meldte ingen aarsag. Nu stopper den straks og navngiver den.
test('a holder killed by a signal fails entered() at once and names the signal', async t => {
  // Fixture uden underprocesser: SIGKILL rammer selve processen, og intet barn kan holde stdio aabent.
  const dir = freshDir('killed-holder');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const run = Object.assign(trackRun(child), { marker: join(dir, 'entered-killed') });
  t.after(() => withTimeout(run.done, 10000, 'killed holder'));
  child.kill('SIGKILL');
  const started = performance.now();
  await assert.rejects(entered(run), /signal=SIGKILL/);
  assert.ok(performance.now() - started < 10000, 'a killed holder must not be awaited for the full process wait');
});

test('Codex can use two places when no other runtime is active or waiting', { skip: !hasPwsh }, async t => {
  const dir = freshDir('codex-one'); const runs = [];
  t.after(() => releaseHolders(runs));
  const first = runtimeHolder(dir, 'codex', 'first'); runs.push(first); await entered(first);
  const second = runtimeHolder(dir, 'codex', 'second'); runs.push(second); await entered(second);
});

test('a waiting Codex gets the released place before a second Claude admission', { skip: !hasPwsh }, async t => {
  const dir = freshDir('runtime-fair'); const runs = [];
  t.after(() => releaseHolders(runs));
  const a = runtimeHolder(dir, 'claude', 'a'); runs.push(a); await entered(a);
  const b = runtimeHolder(dir, 'claude', 'b'); runs.push(b); await entered(b);
  const codex = runtimeHolder(dir, 'codex', 'codex'); runs.push(codex); await waiting(codex);
  const later = runtimeHolder(dir, 'claude', 'later'); runs.push(later); await waiting(later);
  writeFileSync(a.stop, 'stop'); await entered(codex);
  assert.equal(existsSync(later.marker), false);
  writeFileSync(b.stop, 'stop'); await entered(later);
});

test('the declared wave runtime has first admission when both wait', { skip: !hasPwsh }, async t => {
  const root = freshDir('wave-priority'), dir = join(root, 'slots'); mkdirSync(dir);
  writeFileSync(join(root, 'wave-active.json'), JSON.stringify({ runtime: 'claude', waveId: 'fixture' }));
  const runs = []; t.after(() => releaseHolders(runs));
  const holder = runtimeHolder(dir, 'claude', 'holder', 1); runs.push(holder); await entered(holder);
  const codex = runtimeHolder(dir, 'codex', 'codex', 1); runs.push(codex); await waiting(codex);
  const claude = runtimeHolder(dir, 'claude', 'claude', 1); runs.push(claude); await waiting(claude);
  writeFileSync(holder.stop, 'stop'); await entered(claude);
  assert.equal(existsSync(codex.marker), false);
  writeFileSync(claude.stop, 'stop'); await entered(codex);
});

test('nested verification in the same slot map fails immediately instead of deadlocking', { skip: !hasPwsh }, () => {
  const dir = freshDir('nested-runtime');
  const result = lockSync(dir, ['-Runtime', 'codex'], ['pwsh', '-NoProfile', '-File', SCRIPT, '-Runtime', 'codex', '-SlotDir', dir, '-Timeout', '2', '--', 'node', '-e', 'process.exit(0)']);
  assert.equal(result.status, 75);
  assert.match(result.stderr, /nested|indlejret/i);
});

test('active slot metadata and status identify runtime, worktree and age', { skip: !hasPwsh }, async t => {
  const dir = freshDir('runtime-status'); const runs = [];
  t.after(() => releaseHolders(runs));
  const holder = runtimeHolder(dir, 'codex', 'metadata'); runs.push(holder); await entered(holder);
  const slot = slotFiles(dir).map(name => JSON.parse(readFileSync(join(dir,name),'utf8'))).find(info => info.pid === holder.child.pid);
  assert.equal(slot.runtime,'codex'); assert.ok(slot.worktree);
  const status=lockSync(dir,['-Status'],[]);
  assert.equal(status.status,0);
  assert.match(status.stdout,/runtime=codex.*worktree=.*alderMin=/);
});

test("maks 2 kommandoer koerer samtidig naar 3 startes med -Max 2", { skip: !hasPwsh && "pwsh mangler" }, async () => {
  const codes = await Promise.all([0, 1, 2].map((i) => runThroughLock(i)));
  assert.deepEqual(codes, [0, 0, 0], "alle tre kommandoer skal koere og lykkes");

  const observed = readdirSync(markerDir)
    .filter((f) => f.startsWith("max-"))
    .map((f) => Number(readFileSync(join(markerDir, f), "utf8").trim()));

  assert.equal(observed.length, 3, "alle tre dummy-kommandoer skal have skrevet et maksimum");
  const peak = Math.max(...observed);
  assert.ok(peak <= 2, `semaforen slap ${peak} igennem samtidig (loft: 2)`);
  assert.ok(peak >= 1, "mindst én kommando skal have set sig selv");
});

test("slots frigives igen bagefter", { skip: !hasPwsh && "pwsh mangler" }, () => {
  const left = readdirSync(slotDir).filter((f) => f.startsWith("slot-"));
  assert.deepEqual(left, [], `slot-filer blev efterladt: ${left.join(", ")}`);
});

test("ingen kommando -> exit 2, ikke stille succes", { skip: !hasPwsh && "pwsh mangler" }, () => {
  const r = spawnSync("pwsh", ["-NoProfile", "-File", SCRIPT, "-SlotDir", slotDir], { encoding: "utf8" });
  assert.equal(r.status, 2);
});

// FUND 2 (diff-tjek 24/9, #5566): Read-SlotInfo bruger System.Text.Json, som
// ikke findes i Windows PowerShell 5.1. Uden et versionsgitter ville en 5.1-
// vaert ramme catch-all'en i Get-LiveSlots for ETHVER slot-fil og slette
// levende slots aeldre end $UnreadableGraceSec. Testen laeser kildekoden i
// stedet for at koere under 5.1 (som ikke findes i CI-miljoeet).
test("scriptet kraever PowerShell 7+, saa Windows PowerShell 5.1 aldrig kan naa Read-SlotInfo", () => {
  const lines = readFileSync(SCRIPT, "utf8").split(/\r?\n/);
  const requiresLine = lines.find((l) => l.trim().toLowerCase().startsWith("#requires"));
  assert.ok(requiresLine, "scriptet mangler et #Requires-direktiv");
  assert.match(requiresLine, /-Version\s+7/i, `#Requires skal laase til version 7+: ${requiresLine}`);

  const requiresIdx = lines.indexOf(requiresLine);
  const firstCodeIdx = lines.findIndex((l) => {
    const t = l.trim();
    return t !== "" && !t.startsWith("#");
  });
  assert.ok(
    firstCodeIdx === -1 || requiresIdx < firstCodeIdx,
    "#Requires skal staa foer al kode, ellers haandhaever PowerShell den ikke",
  );
});

test("kommandoens exit-kode gives videre", { skip: !hasPwsh && "pwsh mangler" }, () => {
  const r = spawnSync(
    "pwsh",
    ["-NoProfile", "-File", SCRIPT, "-SlotDir", slotDir, "--", "node", "-e", "process.exit(3)"],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 3, "en fejlende verifikation maa ikke maskeres af wrapperen");
});

// #6447: PowerShell splitter et script-argument der ligner et parameternavn
// ved foerste kolon, saa '--cache=C:/Dev/x.json' blev til '--cache=C' + '/Dev/x.json'.
test("argumenter efter -- gives ordret videre, ogsaa med drev-praefiks, mellemrum og apostrof (#6447)", { skip: !hasPwsh && "pwsh mangler" }, () => {
  const args = [
    "--cache=C:/Dev/x.json",
    "-x:C:/y",
    "--a=b c",
    "it's",
    'say "hi"',
    "C:\\dir with space\\",
    "-p",
  ];
  const r = spawnSync(
    "pwsh",
    ["-NoProfile", "-File", SCRIPT, "-SlotDir", slotDir, "--", "node", "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "--", ...args],
    { encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim().split("\n").pop()), args);
});

// #5566 (boelge B 23/9): en wrapper tabte rangeringen, og dens ene sletteforsoeg
// ramte en anden proces der laeste filen. Filen blev liggende med wrapperens
// LEVENDE PID og blokerede baade wrapperen selv og andre laner.
test(
  "en laeser uden FileShare.Delete kan ikke laase semaforen med en ventende wrappers egne filer (#5566)",
  { skip: (!hasPwsh && "pwsh mangler") || (!isWindows && "kun Windows: her blokerer en aaben fil sletning") },
  async () => {
    const dir = freshDir("share");
    const stop = join(work, "share-stop");
    const ready = join(work, "share-ready");
    const holderRunning = join(work, "share-holder-running");
    const helper = spawn("pwsh", ["-NoProfile", "-File", openHelper, dir, stop, ready], { stdio: "ignore" });
    const runs = [];
    try {
      assert.ok(await waitFor(() => existsSync(ready), 30000), "laeser-hjaelperen startede ikke");

      const holder = startLock(dir, ["-Max", "1", "-Timeout", "60", "-Label", "holder"], ["node", holdScript, holderRunning, stop]);
      runs.push(holder);
      assert.ok(await waitFor(() => existsSync(holderRunning), 30000), `holderen fik ikke slot: ${holder.stderr}`);

      const waiter = startLock(dir, ["-Max", "1", "-Timeout", "30", "-Label", "waiter"], ["node", "-e", "process.exit(0)"]);
      runs.push(waiter);
      // Den ventende wrapper taber hver runde mens holderen koerer; hjaelperen
      // holder dens kandidat aaben, saa sletningen skal fejle mindst een gang.
      const deferred = await waitFor(() => waiter.stderr.includes(DEFERRED), 20000);
      writeFileSync(stop, "1");

      const codes = await withTimeout(Promise.all([holder.done, waiter.done]), 90000, "holder + waiter");
      assert.deepEqual(codes, [0, 0], `begge wrappere skal faa slot og lykkes. waiter stderr: ${waiter.stderr}`);
      assert.deepEqual(slotFiles(dir), [], "ingen slot-filer maa efterlades");
      assert.ok(deferred, `testen skal have ramt en blokeret sletning. waiter stderr: ${waiter.stderr}`);

      const third = lockSync(dir, ["-Max", "1", "-Timeout", "3"], ["node", "-e", "process.exit(0)"]);
      assert.equal(third.status, 0, `et tredje kald skal faa slot straks: ${third.stderr}`);
      assert.ok(!third.stdout.includes("venter paa slot"), "det tredje kald maa ikke vente");
    } finally {
      if (!existsSync(stop)) writeFileSync(stop, "1");
      for (const r of runs) r.child.kill();
      helper.kill();
    }
  },
);

test("et slot med levende PID men forkert starttid er PID-genbrug og ryddes (#5566)", { skip: !hasPwsh && "pwsh mangler" }, () => {
  const dir = freshDir("reuse");
  const name = writeFakeSlot(dir, {
    pid: process.pid,
    startedAt: "2001-01-01T00:00:00.0000000Z",
    acquiredAt: new Date().toISOString(),
    label: "genbrugt pid",
  });
  const r = lockSync(dir, ["-Max", "1", "-Timeout", "5"], ["node", "-e", "process.exit(0)"]);
  assert.equal(r.status, 0, `wrapperen skal faa slot: ${r.stderr}`);
  assert.ok(!r.stdout.includes("venter paa slot"), "et genbrugt PID maa ikke optage et slot");
  assert.ok(!existsSync(join(dir, name)), "slot-filen med forkert starttid skal ryddes");
  assert.deepEqual(slotFiles(dir), []);
});

test("sub-sekund-drift i starttiden goer ikke et levende slot doedt (#5533-laeringen)", { skip: !hasPwsh && "pwsh mangler" }, () => {
  const dir = freshDir("drift");
  const measured = spawnSync(
    "pwsh",
    ["-NoProfile", "-Command", `(Get-Process -Id ${process.pid}).StartTime.ToUniversalTime().AddMilliseconds(400).ToString('o')`],
    { encoding: "utf8" },
  );
  assert.equal(measured.status, 0, measured.stderr);
  const name = writeFakeSlot(dir, {
    pid: process.pid,
    startedAt: measured.stdout.trim(),
    acquiredAt: new Date().toISOString(),
    label: "levende med drift",
  });
  ageSlotFile(dir, name);
  const r = lockSync(dir, ["-Max", "1", "-Timeout", "2"], ["node", "-e", "process.exit(0)"]);
  assert.equal(r.status, 75, `slottet er levende, saa -Max 1 skal give koe-timeout: ${r.stderr}`);
  assert.ok(existsSync(join(dir, name)), "et levende slot maa ikke ryddes");
});

test("slot i gammelt format (kun pid/acquiredAt/label) med levende PID taeller stadig som optaget", { skip: !hasPwsh && "pwsh mangler" }, () => {
  const dir = freshDir("legacy");
  const name = writeFakeSlot(dir, { pid: process.pid, acquiredAt: new Date().toISOString(), label: "gammelt format" });
  ageSlotFile(dir, name);
  const r = lockSync(dir, ["-Max", "1", "-Timeout", "2"], ["node", "-e", "process.exit(0)"]);
  assert.equal(r.status, 75, `et levende slot i gammelt format skal stadig optage slottet: ${r.stderr}`);
  assert.ok(existsSync(join(dir, name)), "et levende slot i gammelt format maa ikke ryddes");
});

// Paa Linux blokerer en aaben fil aldrig en sletning, saa retry- og
// udskudt-sletning-logikken testes via testsoemmen: de foerste 13 sletninger
// fejler. Forloeb med -Max 1 og en fremmed levende blokering:
//   runde 1: taber, kandidaten kan ikke slettes (6 forsoeg) -> udskudt
//   (testen fjerner blokeringen)
//   runde 2: udskudt fil proeves (1 forsoeg, fejler), ny kandidat vinder fordi
//   den egne efterladte fil ikke taeller; sidste forsoeg foer koersel (6) fejler
//   koersel: kommandoen ser BEGGE egne filer
//   finally: begge slettes.
test("udskudt sletning: egen efterladt kandidat taeller ikke mod en selv og ryddes til sidst (#5566)", { skip: !hasPwsh && "pwsh mangler" }, async () => {
  const dir = freshDir("seam");
  const seenFile = join(work, "seam-seen.json");
  const blocker = writeFakeSlot(dir, { pid: process.pid, acquiredAt: new Date().toISOString(), label: "blokering" });
  const run = startLock(
    dir,
    ["-Max", "1", "-Timeout", "30", "-Label", "seam"],
    ["node", listScript, dir, seenFile],
    { CZ_VERIFY_LOCK_TEST_FAIL_DELETES: "13" },
  );
  try {
    const deferred = await waitFor(() => run.stderr.includes(DEFERRED), 20000);
    unlinkSync(join(dir, blocker));
    const code = await withTimeout(run.done, 60000, "wrapperen");
    assert.equal(code, 0, `wrapperen skal faa slot trods sin egen efterladte fil: ${run.stderr}`);
    assert.ok(deferred, `den fejlede sletning skal udskydes, ikke sluges: ${run.stderr}`);

    const seen = JSON.parse(readFileSync(seenFile, "utf8"));
    assert.equal(seen.length, 2, `kommandoen skal koere mens den egne efterladte fil stadig findes: ${JSON.stringify(seen)}`);
    const pids = new Set(seen.map((s) => namePid(s.name)));
    assert.equal(pids.size, 1, "begge filer skal tilhoere wrapperen selv");
    assert.ok(!pids.has(process.pid), "blokeringen skal vaere vaek");
    for (const s of seen) {
      const payload = JSON.parse(s.content);
      assert.equal(payload.pid, namePid(s.name), "pid i indholdet skal matche navnet");
      assert.equal(typeof payload.startedAt, "string", "nye slot-filer skal have processens starttid");
      assert.ok(Number.isFinite(Date.parse(payload.startedAt)), `starttiden skal vaere en dato: ${payload.startedAt}`);
    }

    assert.deepEqual(slotFiles(dir), [], "finally skal rydde alle egne slot-filer");
  } finally {
    run.child.kill();
  }
});

 test('declared manual terminal can share capacity with Claude', { skip: !hasPwsh }, async t => {
  const dir = freshDir('manual-share'); const runs = [];
  t.after(() => releaseHolders(runs));
  const claude = runtimeHolder(dir, 'claude', 'claude'); runs.push(claude); await entered(claude);
  const manual = runtimeHolder(dir, 'manual', 'manual'); runs.push(manual); await entered(manual);
 });

const runner = fileURLToPath(new URL("./run-verification.mjs", import.meta.url));
const probe = "console.log(JSON.stringify({ slot: process.env.CZ_VERIFY_LOCK_HELD_SLOT, args: process.argv.slice(1) })); process.exitCode = 23;";
const args = ["a b", "", "C:/path:6379", "--shard=1/3"];

function launch(command, argv, env = {}) {
  const clean = { ...process.env, ...env };
  for (const key of ["CI", "VERIFY_LOCK", "CZ_VERIFY_SLOT_DIR", "CZ_VERIFY_LOCK_HELD_SLOT"]) {
    if (!(key in env)) delete clean[key];
  }
  return spawnSync(command, argv, { encoding: "utf8", env: clean, timeout: 20000 });
}

for (const env of [{ CI: "true" }, { VERIFY_LOCK: "off" }]) {
  test("bypasses acquisition with " + Object.keys(env)[0], () => {
    const result = launch(process.execPath, [runner, "node", "-e", probe, "--", ...args], env);
    assert.equal(result.status, 23, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { args });
  });
}

test("automatic work acquires a slot and nested work inherits it", { skip: !isWindows || !hasPwsh }, () => {
  const slots = freshDir("automatic-nested");
  const result = launch(process.execPath, [runner, "node", runner, "node", "-e", probe, "--", ...args], {
    CZ_VERIFY_SLOT_DIR: slots,
  });
  assert.equal(result.status, 23, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(output.args, args);
  assert.match(output.slot, /slot-.*\.json$/);
  assert.equal(existsSync(output.slot), false, "owner releases its slot after a failing command");
});

test("verify-lock supports a single -Status argument", { skip: !hasPwsh }, () => {
  const result = launch("pwsh", ["-NoProfile", "-File", SCRIPT, "-Status"], { CZ_VERIFY_SLOT_DIR: freshDir("single-status") });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /verify-lock status/);
});

test("four automatic commands share two slots", { skip: !isWindows || !hasPwsh }, async () => {
  const slots = freshDir("automatic-slots");
  const env = { ...baseEnv, CI: "", VERIFY_LOCK: "", CZ_VERIFY_SLOT_DIR: slots };
  const jobs = [1, 2, 3, 4].map((id) => {
    const marker = join(slots, `entered-${id}`);
    const stop = join(slots, `stop-${id}`);
    const child = spawn(process.execPath, [runner, "node", holdScript, marker, stop], { env, stdio: "ignore" });
    const done = new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    return { marker, stop, done };
  });
  const queued = () => readdirSync(slots).filter((file) => file.startsWith("waiting-")).length;
  const entered = () => jobs.filter(({ marker }) => existsSync(marker));
  try {
    assert(await waitFor(() => entered().length >= 2 && queued() === 2, 20000), "two holders and two queued callers");
    assert.equal(entered().length, 2);
    for (const { stop } of entered()) writeFileSync(stop, "stop");
    assert(await waitFor(() => entered().length === 4, 20000), "remaining callers admitted after release");
  } finally {
    for (const { stop } of jobs) writeFileSync(stop, "stop");
    assert.deepEqual(await withTimeout(Promise.all(jobs.map(({ done }) => done)), 30000, "automatic jobs"), [0, 0, 0, 0]);
  }
  assert.deepEqual(slotFiles(slots), []);
});

test("an expired waiter with a live PID cannot block admission with zero active slots", { skip: !hasPwsh }, () => {
  const slots = freshDir("expired-live-waiter");
  const file = join(slots, `waiting-20000101T000000000-${process.pid}-expired.json`);
  writeFileSync(file, JSON.stringify({
    pid: process.pid, acquiredAt: "2000-01-01T00:00:00Z", runtime: "codex", label: "expired fixture",
  }));
  const result = lockSync(slots, ["-Runtime", "claude", "-Timeout", "3"], ["node", "-e", ""]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(file), false);
});

test("den lette plads er een ekstra plads, og kun med ledig hukommelse", { skip: !hasPwsh }, () => {
  const slots = join(work, "lane-slots");
  mkdirSync(slots, { recursive: true });
  // Kommandoen svarer med mappen for det slot, den faktisk holder.
  const laneOf = (freeGb, args = []) => {
    const env = { ...baseEnv, CZ_VERIFY_TEST_FREE_GB: String(freeGb) };
    const result = spawnSync("pwsh", ["-NoProfile", "-File", SCRIPT, "-SlotDir", slots, "-Timeout", "8", ...args, "--",
      process.execPath, "-p", "require('path').basename(require('path').dirname(process.env.CZ_VERIFY_LOCK_HELD_SLOT))"], { env, encoding: "utf8" });
    return { status: result.status, lane: result.stdout.trim().split(/\r?\n/).pop() };
  };
  assert.deepEqual(laneOf(8, ["-Light"]), { status: 0, lane: "lane-slots-light" });
  assert.deepEqual(laneOf(5, ["-Light"]), { status: 0, lane: "lane-slots" }, "for lidt hukommelse: den almindelige koe");
  assert.deepEqual(laneOf(8), { status: 0, lane: "lane-slots" });
  // Kun een ad gangen: et levende slot i den lette mappe holder den naeste ude.
  writeFileSync(join(work, "lane-slots-light", `slot-20260101T000000000-${process.pid}-aaaaaaaa.json`),
    JSON.stringify({ pid: process.pid, acquiredAt: "2026-01-01T00:00:00Z", label: "holder", runtime: "claude" }));
  assert.equal(laneOf(8, ["-Light"]).status, 75);
  assert.deepEqual(laneOf(8), { status: 0, lane: "lane-slots" }, "de tunge pladser er uroerte");
  // Falder hukommelsen, mens koerslen venter, skifter den til den almindelige koe.
  assert.deepEqual(laneOf("8;8;5", ["-Light"]), { status: 0, lane: "lane-slots" }, "faldet i hukommelse flytter ventende");
  const left = (dir) => readdirSync(join(work, dir)).filter((file) => file.endsWith(".json"));
  assert.equal(left("lane-slots-light").length, 1, "kun holderen er tilbage i den lette mappe");
  assert.deepEqual(left("lane-slots"), []);
});

test("status exposes waiting jobs and their admission reason", { skip: !hasPwsh }, () => {
  const slots = freshDir("status-waiting");
  const file = join(slots, `waiting-20990101T000000000-${process.pid}-live.json`);
  writeFileSync(file, JSON.stringify({
    pid: process.pid, acquiredAt: "2099-01-01T00:00:00Z", runtime: "codex", label: "waiter fixture",
    worktree: "example linked worktree",
  }));
  const result = lockSync(slots, ["-Status"], ["node", "-e", ""]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /venter=1/);
  assert.match(result.stdout, /runtime=codex worktree=example linked worktree .*aarsag=klar til admission.*label=waiter fixture/);
});
test("machine capacity also limits explicitly wrapped commands", { skip: !hasPwsh }, () => {
  const fixture = freshDir("capacity-fixture");
  const script = join(fixture, "verify-lock.ps1");
  writeFileSync(script, readFileSync(SCRIPT));
  writeFileSync(join(fixture, "verify-capacity.json"), JSON.stringify({
    default: 2, [hostname().toUpperCase()]: 1,
  }));
  const result = launch("pwsh", [
    "-NoProfile", "-File", script, "-SlotDir", join(fixture, "slots"), "-Max", "2", "-Status",
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /0\/1 slots i brug/);
});
test("a heartbeat-aware waiter with a live PID and stale mtime cannot block the queue", { skip: !hasPwsh }, () => {
  const slots = freshDir("stale-heartbeat");
  const file = join(slots, `waiting-20000101T000000000-${process.pid}-stale.json`);
  writeFileSync(file, JSON.stringify({
    pid: process.pid, acquiredAt: "2000-01-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z",
    heartbeat: "mtime", runtime: "codex", label: "paused waiter",
  }));
  const stale = new Date("2000-01-01T00:00:00Z");
  utimesSync(file, stale, stale);
  const result = lockSync(slots, ["-Runtime", "claude", "-Timeout", "3"], ["node", "-e", ""]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(file), false);
});

function copyLockFiles(scripts) {
  for (const name of ["verify-lock.ps1", "verify-capacity.json", "run-verification.mjs", "lib/verify-entry.ps1"]) {
    const target = join(scripts, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(new URL(name, import.meta.url)));
  }
}

for (const name of ["preflight-pr.ps1", "verify-local.ps1"]) {
  const hasWindowsPowerShell = isWindows && existsSync(join(
    process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"
  ));
  for (const [shell, installed] of [["pwsh", hasPwsh], ["powershell.exe", hasWindowsPowerShell]]) {
    test(`${name} inherits one slot and preserves arguments and exit status under ${shell}`, {
      skip: !isWindows || !hasPwsh || !installed,
    }, () => {
      const fixture = freshDir(`ps-entry-${name}-${shell}`);
      copyLockFiles(fixture);
      const entry = join(fixture, name);
      const source = readFileSync(new URL(name, import.meta.url), "utf8").replace(/\r\n/g, "\n");
      const bodyStart = name === "preflight-pr.ps1" ? "\n$root = " : "\nfunction Resolve-GitPath";
      const boundary = source.indexOf(bodyStart);
      assert(boundary > 0, "fixture should replace only the heavy verification body");
      writeFileSync(entry, source.slice(0, boundary) + [
        "",
        '$title = if (Test-Path variable:PrTitle) { $PrTitle } else { "" }',
        '$body = if (Test-Path variable:PrBodyFile) { $PrBodyFile } else { "" }',
        '@{slot=$env:CZ_VERIFY_LOCK_HELD_SLOT; title=$title; body=$body; major=$PSVersionTable.PSVersion.Major} | ConvertTo-Json -Compress',
        "exit 23",
        "",
      ].join("\n"));
      const inputs = name === "preflight-pr.ps1" ? ["-PrTitle", "A: title with spaces", "-PrBodyFile", "C:/body with spaces.md"] : [];
      const slots = join(fixture, "slots");
      // Preflight koerer paa den lette plads; hele suiter bliver i den tunge koe.
      const lane = name === "preflight-pr.ps1" ? `${slots}-light` : slots;
      const result = launch(shell, ["-NoProfile", "-File", entry, ...inputs], { CZ_VERIFY_SLOT_DIR: slots, CZ_VERIFY_TEST_FREE_GB: "8" });
      assert.equal(result.status, 23, result.stderr);
      const output = JSON.parse(result.stdout);
      assert.match(output.slot, /slot-.*\.json$/);
      assert.equal(dirname(output.slot), lane);
      assert.equal(output.major, 7);
      assert.equal(output.title, inputs[1] ?? "");
      assert.equal(output.body, inputs[3] ?? "");
      assert.deepEqual(slotFiles(lane), []);
    });
  }
}

test("backend run-tests restarts under one slot and forwards Node test filters and failures", {
  skip: !isWindows || !hasPwsh,
}, () => {
  const fixture = freshDir("backend-entry");
  const backend = join(fixture, "backend");
  mkdirSync(join(backend, "scripts"), { recursive: true });
  mkdirSync(join(backend, "lib"));
  copyLockFiles(join(fixture, "scripts"));
  mkdirSync(join(fixture, "scripts/ci"), { recursive: true });
  for (const name of [
    "backend/scripts/run-tests.js", "backend/scripts/run-tests-args.mjs", "backend/scripts/affected-tests.mjs",
    "scripts/ci/backend-test-assign.mjs",
  ]) {
    writeFileSync(join(fixture, name), readFileSync(new URL(`../${name}`, import.meta.url)));
  }
  writeFileSync(join(backend, "package.json"), '{"type":"module"}');
  writeFileSync(join(backend, "test-setup.js"), "");
  writeFileSync(join(backend, "lib/economyEngine.test.js"), [
    'import { test } from "node:test";',
    'test("selected", () => {',
    '  if (!process.env.CZ_VERIFY_LOCK_HELD_SLOT) throw new Error("slot missing");',
    '  throw new Error("intentional fixture failure under a slot");',
    '});',
    'test("filtered", () => { throw new Error("filter did not reach suite"); });',
  ].join("\n"));

  const slots = join(fixture, "slots");
  const result = launch(process.execPath, [
    join(backend, "scripts/run-tests.js"), "--test-name-pattern=^selected$", "--test-reporter=spec",
  ], { CZ_VERIFY_SLOT_DIR: slots });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /intentional fixture failure under a slot/);
  assert.doesNotMatch(result.stdout, /slot missing|filter did not reach suite/);
  assert.deepEqual(slotFiles(slots), []);
});
test("an active waiter renews its heartbeat while capacity is full", { skip: !hasPwsh }, async () => {
  const slots = freshDir("renewed-heartbeat");
  const holder = runtimeHolder(slots, "claude", "heartbeat-holder", 1);
  let waiter;
  try {
    await entered(holder);
    waiter = runtimeHolder(slots, "claude", "heartbeat-waiter", 1);
    const ticket = () => readdirSync(slots).find(name => name.startsWith("waiting-") && name.includes(`-${waiter.child.pid}-`));
    assert(await waitFor(ticket, 10000), "waiter published a ticket");
    const file = join(slots, ticket());
    const initial = statSync(file).mtimeMs;
    assert(await waitFor(() => statSync(file).mtimeMs > initial, 10000), "queued waiter refreshed mtime");
    assert.equal(existsSync(waiter.marker), false, "renewing a ticket does not admit the waiter");
  } finally {
    await releaseHolders([holder, ...(waiter ? [waiter] : [])]);
  }
});
