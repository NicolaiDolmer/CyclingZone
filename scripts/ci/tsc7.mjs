#!/usr/bin/env node
// tsc7.mjs: kør TypeScript 7 (@typescript/native) eksplicit (#5271).
//
// Både @typescript/native (7.x) og den transitive @typescript/old (6.x) registrerer
// bin-navnet `tsc` i frontend/node_modules/.bin, så `tsc`/`npx tsc` kan ramme TS6
// afhængigt af installationsrækkefølgen. Alle frontend-typetjek går derfor gennem
// denne fil: den finder compileren via pakkens manifest, skriver versionen og
// stopper, hvis det ikke er 7.x.
//
//   node ../scripts/ci/tsc7.mjs -p tsconfig.json      (fra frontend/)
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const NATIVE_PKG = join(root, 'frontend', 'node_modules', '@typescript', 'native');

/** Sti til TS7-compilerens bin og pakkens version. */
export function resolveTsc7(pkgDir = NATIVE_PKG) {
  const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.tsc;
  if (!bin) throw new Error(`${pkgDir}: package.json has no tsc bin`);
  if (!/^7\./.test(String(manifest.version))) throw new Error(`expected TypeScript 7.x in ${pkgDir}, found ${manifest.version}`);
  return { compiler: join(pkgDir, bin), version: manifest.version };
}

/** Kør TS7 med args; returnerer spawnSync-resultatet. */
export function runTsc7(args, options = {}) {
  const { compiler } = resolveTsc7(options.pkgDir);
  return spawnSync(process.execPath, [compiler, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options.spawn });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let resolved;
  try {
    resolved = resolveTsc7();
  } catch (err) {
    console.error(`tsc7: ${err.message}`);
    process.exit(2);
  }
  const version = spawnSync(process.execPath, [resolved.compiler, '--version'], { encoding: 'utf8' });
  const line = String(version.stdout).trim();
  console.log(`tsc7: ${line}`);
  if (version.status !== 0 || !/Version 7\./.test(line)) {
    console.error(`tsc7: compiler did not report TypeScript 7 (${line || version.stderr})`);
    process.exit(2);
  }
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--version') process.exit(0);
  const res = spawnSync(process.execPath, [resolved.compiler, ...args], { stdio: 'inherit' });
  process.exit(res.status ?? 1);
}
