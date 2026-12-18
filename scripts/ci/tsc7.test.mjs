import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTsc7, runTsc7 } from './tsc7.mjs';

function fakePkg(version, bin = { tsc: './bin/tsc' }) {
  const dir = mkdtempSync(join(tmpdir(), 'tsc7-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'typescript', version, bin }));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'tsc'), "console.log('Version ' + process.argv.slice(2).join(' '));\n");
  return dir;
}

test('resolveTsc7: 7.x accepteres, 6.x afvises (@typescript/old tager også bin-navnet tsc)', () => {
  const ok = resolveTsc7(fakePkg('7.0.2'));
  assert.equal(ok.version, '7.0.2');
  assert.match(ok.compiler, /bin[\\/]tsc$/);
  assert.throws(() => resolveTsc7(fakePkg('6.0.3')), /expected TypeScript 7\.x .* found 6\.0\.3/);
  assert.throws(() => resolveTsc7(fakePkg('7.0.2', {})), /no tsc bin/);
});

test('runTsc7: kører compileren fra manifestet med argumenterne', () => {
  const res = runTsc7(['-p', 'x.json'], { pkgDir: fakePkg('7.1.0') });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), 'Version -p x.json');
});

test('det installerede @typescript/native er TypeScript 7, og CLI\'en viser versionen', () => {
  const cli = fileURLToPath(new URL('./tsc7.mjs', import.meta.url));
  const res = spawnSync(process.execPath, [cli, '--version'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^tsc7: Version 7\./m);
});
