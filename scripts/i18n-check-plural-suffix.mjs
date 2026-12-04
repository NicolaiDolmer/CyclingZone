#!/usr/bin/env node
// i18n plural-suffix-guard (#9116-opfoelgning, tactics hero.assistant).
//
// Projektet bruger i18next-icu (frontend/src/i18n/index.js: .use(ICU)). Med ICU
// slaar i18next IKKE `_one`/`_other`-suffiks-noegler op: `t("x", { count })`
// finder hverken `x_one` eller `x_other`, og spilleren ser den raa noegle "x".
// Flertal skal staa i ÉN noegle: `{count, plural, one {# rider} other {# riders}}`.
//
// Regel:
//   - en noegle der ender paa `_one` eller `_other` er altid en fejl;
//   - `_zero`/`_two`/`_few`/`_many` er en fejl, naar en soeskende-noegle
//     `<base>_one` eller `<base>_other` findes (ellers er det et almindeligt
//     ord, fx `bulk_price_too_many` eller `group_merged_many`).
//
// Brug:
//   node scripts/i18n-check-plural-suffix.mjs

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const LOCALES_DIR = "frontend/public/locales";

const ALWAYS_PLURAL_RE = /_(one|other)$/;
const SOMETIMES_PLURAL_RE = /_(zero|two|few|many)$/;

function checkObject(obj, path, file, violations) {
  const keys = Object.keys(obj);
  const keySet = new Set(keys);
  for (const k of keys) {
    const full = path ? `${path}.${k}` : k;
    const v = obj[k];
    if (v && typeof v === "object" && !Array.isArray(v)) {
      checkObject(v, full, file, violations);
      continue;
    }
    if (ALWAYS_PLURAL_RE.test(k)) {
      violations.push(`${file} → ${full}`);
      continue;
    }
    const m = SOMETIMES_PLURAL_RE.exec(k);
    if (m) {
      const base = k.slice(0, m.index);
      if (keySet.has(`${base}_one`) || keySet.has(`${base}_other`)) violations.push(`${file} → ${full}`);
    }
  }
}

// Pure: returnér liste af `fil → sti`-fund i ét parset locale-objekt.
export function findPluralSuffixViolations(value, file) {
  const violations = [];
  if (value && typeof value === "object" && !Array.isArray(value)) checkObject(value, "", file, violations);
  return violations;
}

function walkJson(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walkJson(p, out);
    else if (f.endsWith(".json")) out.push(p);
  }
  return out;
}

function runCheck() {
  const violations = [];
  for (const file of walkJson(join(ROOT, LOCALES_DIR))) {
    const rel = relative(ROOT, file).replaceAll("\\", "/");
    violations.push(...findPluralSuffixViolations(JSON.parse(readFileSync(file, "utf8")), rel));
  }

  if (violations.length) {
    console.error(`i18n-check-plural-suffix: ${violations.length} plural-suffiks-noegler (i18next-icu slaar dem IKKE op):\n`);
    for (const v of violations) console.error(`  ${v}`);
    console.error(
      "\nRegel: samle flertal i én ICU-noegle: `{count, plural, one {# rider} other {# riders}}`." +
      "\nSe .claude/learnings/2026-12-04-i18next-icu-ignorerer-one-other.md.",
    );
    process.exitCode = 1;
    return;
  }
  console.log("i18n-check-plural-suffix: OK, ingen _one/_other-noegler (flertal staar som ICU).");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCheck();
}
