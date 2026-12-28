// scripts/ci/backend-test-assign.mjs
// ============================================================
// #6864: fordeling af backend-testfiler paa CI-delene efter MAALT koeretid
// (i stedet for node:test's fordeling efter antal filer).
//
// Lille og afhaengighedsfri med vilje: backend/scripts/run-tests.js importerer
// den, og needs-backend-scanneren (backend-test-shards.mjs) laeser alt, hvad
// backend-koden importerer. Den store scanner-fil maa derfor ikke vaere en
// afhaengighed af backend-koden, ellers ville scanneren laese sig selv som en
// bred sti-reference og goere hver ops-PR backend-relevant.
//
// Enhedstestet i backend-test-shards.test.mjs. Refs #6864.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SHARD_TOTAL = 7;
export const DURATIONS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "backend-test-durations.json");

/**
 * Tidslisten: { files: {relativ sti: ms}, defaultMs, overheadMs: [ms pr. del], parallelism }.
 * overheadMs er de ekstra CI-trin, en del koerer ved siden af testene (lint,
 * type-check, launch-gate m.m.), i vaegtid. parallelism er hvor mange filer node:test
 * koerer ad gangen, naar filtiderne er rae (overlappende) maalinger fra CI-logs; 1
 * betyder, at filtiderne allerede er omregnet til vaegtid.
 */
export function loadDurations(file = DURATIONS_FILE) {
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const isMs = (n) => Number.isInteger(n) && n >= 0;
  if (!raw || typeof raw.files !== "object" || raw.files === null || Array.isArray(raw.files)) {
    throw new Error(`${file}: "files" skal vaere et objekt {sti: ms}`);
  }
  if (!Number.isInteger(raw.defaultMs) || raw.defaultMs <= 0) throw new Error(`${file}: "defaultMs" skal vaere et positivt heltal`);
  const overheadMs = raw.overheadMs ?? [];
  if (!Array.isArray(overheadMs) || !overheadMs.every(isMs)) throw new Error(`${file}: "overheadMs" skal vaere en liste af heltal >= 0`);
  const parallelism = raw.parallelism ?? 1;
  if (!Number.isInteger(parallelism) || parallelism < 1) throw new Error(`${file}: "parallelism" skal vaere et heltal >= 1`);
  return { files: raw.files, defaultMs: raw.defaultMs, overheadMs, parallelism };
}

/** "2/3" -> {index: 2, total: 3}. Alt andet er en fejl: en tavs fallback ville koere for faa eller for mange filer. */
export function parseShardSpec(spec) {
  const m = typeof spec === "string" ? /^(\d+)\/(\d+)$/u.exec(spec) : null;
  const index = m ? Number(m[1]) : 0;
  const total = m ? Number(m[2]) : 0;
  if (!m || total < 1 || index < 1 || index > total) {
    throw new Error(`BACKEND_TEST_SHARD ugyldig: ${JSON.stringify(spec)} (forventet i/N med 1 <= i <= N)`);
  }
  return { index, total };
}

export const timeOf = (durations, file) => (Object.hasOwn(durations.files, file) ? durations.files[file] : durations.defaultMs);

/**
 * Belastningen af en fil. node:test koerer filerne i navneorden, saa en enkelt lang fil
 * starter ofte til sidst, mens de andre arbejdere staar stille (#8505: del 4/7 tog 10,2 min
 * mod 4-7 i de andre, fordi tierCalendarMaterializer.test.js alene tog 4,5). En fil over
 * LONG_FILE_MS taeller derfor dobbelt, saa dens del faar faerre andre filer.
 */
export const LONG_FILE_MS = 120_000;
export function loadOf(durations, file) {
  const ms = timeOf(durations, file);
  return ms > LONG_FILE_MS ? ms * 2 : ms;
}

/**
 * Simpel, deterministisk fordeling: tungeste fil foerst (ved lige tid: navn),
 * hver fil til den del med mindst belastning (ved lighed: laveste delnummer).
 * Delenes ekstra CI-trin (overheadMs) er med i belastningen fra start. Hver fil
 * i `files` lander i praecis een del; filer uden post i tidslisten faar defaultMs.
 * Hver dels liste er sorteret efter filnavn (node:test sorterer selv sine
 * argumenter, saa en anden raekkefoelge ville ikke blive bevaret).
 * @returns {string[][]} en filliste pr. del (indeks 0 = del 1)
 */
export function assignShards(files, durations, total = SHARD_TOTAL) {
  // overheadMs er vaegtid; filtiderne overlapper (parallelism filer ad gangen), saa overhead
  // omregnes til samme enhed som filtiderne.
  const load = Array.from({ length: total }, (_, i) => (durations.overheadMs?.[i] ?? 0) * durations.parallelism);
  const parts = Array.from({ length: total }, () => []);
  const order = [...new Set(files)].sort((a, b) => timeOf(durations, b) - timeOf(durations, a) || (a < b ? -1 : a > b ? 1 : 0));
  for (const file of order) {
    let best = 0;
    for (let i = 1; i < total; i += 1) if (load[i] < load[best]) best = i;
    parts[best].push(file);
    load[best] += loadOf(durations, file);
  }
  return parts.map((part) => part.sort());
}

/** Filerne for en del ("i/N"), udregnet af hele listen. */
export function selectShardFiles(spec, files, durations = loadDurations()) {
  const { index, total } = parseShardSpec(spec);
  return assignShards(files, durations, total)[index - 1];
}
