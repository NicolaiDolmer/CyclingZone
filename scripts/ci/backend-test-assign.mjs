// scripts/ci/backend-test-assign.mjs
// ============================================================
// #6864: fordeling af backend-testfiler paa de tre CI-dele efter MAALT koeretid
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

export const SHARD_TOTAL = 3;
export const DURATIONS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "backend-test-durations.json");

/**
 * Tidslisten: { files: {relativ sti: ms}, defaultMs, overheadMs: [ms pr. del] }.
 * overheadMs er de ekstra CI-trin, en del koerer ved siden af testene (lint,
 * type-check, launch-gate m.m.), regnet i samme enhed som filtiderne.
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
  return { files: raw.files, defaultMs: raw.defaultMs, overheadMs };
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
 * Simpel, deterministisk fordeling: tungeste fil foerst (ved lige tid: navn),
 * hver fil til den del med mindst belastning (ved lighed: laveste delnummer).
 * Delenes ekstra CI-trin (overheadMs) er med i belastningen fra start. Hver fil
 * i `files` lander i praecis een del; filer uden post i tidslisten faar defaultMs.
 * Hver dels liste er i koerselsraekkefoelge: tungeste fil foerst, saa de lange
 * filer starter tidligt og ikke haenger som hale efter de korte.
 * @returns {string[][]} en filliste pr. del (indeks 0 = del 1)
 */
export function assignShards(files, durations, total = SHARD_TOTAL) {
  const load = Array.from({ length: total }, (_, i) => durations.overheadMs?.[i] ?? 0);
  const parts = Array.from({ length: total }, () => []);
  const order = [...new Set(files)].sort((a, b) => timeOf(durations, b) - timeOf(durations, a) || (a < b ? -1 : a > b ? 1 : 0));
  for (const file of order) {
    let best = 0;
    for (let i = 1; i < total; i += 1) if (load[i] < load[best]) best = i;
    parts[best].push(file);
    load[best] += timeOf(durations, file);
  }
  return parts;
}

/** Filerne for en del ("i/N"), udregnet af hele listen, tungeste foerst. */
export function selectShardFiles(spec, files, durations = loadDurations()) {
  const { index, total } = parseShardSpec(spec);
  return assignShards(files, durations, total)[index - 1];
}
