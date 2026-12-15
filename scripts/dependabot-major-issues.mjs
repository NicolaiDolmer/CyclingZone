#!/usr/bin/env node
// scripts/dependabot-major-issues.mjs
// ============================================================
// Opretter ET issue pr. pakke+major for direkte afhaengigheder med en ny
// major (#9374, ejer-beslutning 14/12, #9289 punkt 2-3).
//
// WHY: .github/dependabot.yml ignorerer semver-major-spring. Uden dette script
// ville en ignoreret major aldrig blive synlig. Her bliver hver major et
// issue, som tages i en dagsession.
//
// Kilder:
//   - npm-mapperne (backend, frontend, marketing, rod): `npm outdated --json`
//     (current falder tilbage til lockfilen, naar node_modules ikke er installeret).
//   - GitHub Actions: pinnede `uses: ...@<sha> # vN` / `@vN` i workflows,
//     sammenlignet med seneste release-tag via `gh api`.
//
// Idempotens: foer oprettelse soeges et issue (aabent eller lukket) med praecis samme titel.
//
// Usage:
//   node scripts/dependabot-major-issues.mjs [--dry-run]
//
// Ren Node, ingen ekstra afhaengigheder. Kraever `gh` + `npm` paa PATH.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NPM_DIRS = ['backend', 'frontend', 'marketing', '.'];
export const LABEL = 'dependencies';

/** @param {string|undefined|null} v */
export function majorOf(v) {
  const m = /^v?(\d+)(?:\.|$)/.exec(String(v ?? '').trim());
  return m ? Number(m[1]) : null;
}

/** @returns {string} */
export function issueTitle(name, from, to) {
  return `[deps] ${name} ${from} -> ${to} (major, dagsession)`;
}

/**
 * Parser `npm outdated --json`. Returnerer kun direkte afhaengigheder hvis
 * latest har hoejere major end current.
 *
 * @param {string} outdatedJson raa JSON (tom streng = intet forældet)
 * @param {Record<string,string>} lockVersions navn -> installeret version fra lockfilen
 * @returns {Array<{name: string, from: string, to: string}>}
 */
export function parseNpmOutdated(outdatedJson, lockVersions = {}) {
  const text = (outdatedJson ?? '').trim();
  if (!text) return [];
  const data = JSON.parse(text);
  const out = [];
  for (const [name, info] of Object.entries(data)) {
    const entry = Array.isArray(info) ? info[info.length - 1] : info;
    if (!entry) continue;
    const current = entry.current && entry.current !== 'MISSING' ? entry.current : lockVersions[name];
    const latest = entry.latest;
    const cm = majorOf(current);
    const lm = majorOf(latest);
    if (cm === null || lm === null || lm <= cm) continue;
    out.push({ name, from: String(cm), to: String(lm) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Laeser installerede versioner af direkte pakker fra en package-lock.json.
 * @param {string} lockSource
 * @returns {Record<string,string>}
 */
export function lockVersionsFrom(lockSource) {
  const lock = JSON.parse(lockSource);
  const result = {};
  for (const [key, val] of Object.entries(lock.packages ?? {})) {
    const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(key);
    if (m && val?.version) result[m[1]] = val.version;
  }
  return result;
}

/**
 * Finder `uses: owner/repo@ref # vN` i en workflow-fil. Lokale (`./`) og
 * docker-actions springes over. Major tages fra `# vN`-kommentaren, ellers fra
 * ref'en hvis den ligner et major-tag.
 *
 * @param {string} source
 * @returns {Array<{repo: string, major: number}>}
 */
export function parseActionsUses(source) {
  const found = new Map();
  for (const line of source.split('\n')) {
    const m = /^\s*-?\s*uses:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:\/[^@\s]*)?@(\S+)(?:\s+#\s*(\S+))?/.exec(line);
    if (!m) continue;
    const repo = m[1];
    const major = majorOf(m[3]) ?? majorOf(m[2]);
    if (major === null) continue;
    const prev = found.get(repo);
    if (prev === undefined || major < prev) found.set(repo, major);
  }
  return [...found.entries()].map(([repo, major]) => ({ repo, major })).sort((a, b) => a.repo.localeCompare(b.repo));
}

/**
 * @param {Array<{repo: string, major: number}>} uses
 * @param {(repo: string) => string|null} latestTag seneste release-tag, fx "v8.1.0"
 */
export function actionMajors(uses, latestTag) {
  const out = [];
  for (const { repo, major } of uses) {
    const lm = majorOf(latestTag(repo));
    if (lm !== null && lm > major) out.push({ name: repo, from: String(major), to: String(lm) });
  }
  return out;
}

/**
 * Opretter manglende issues. Idempotent via openIssueExists.
 *
 * @param {Array<{name: string, from: string, to: string, source?: string}>} majors
 * @param {{ openIssueExists: (title: string) => boolean, createIssue: (title: string, body: string) => void, dryRun?: boolean, log?: (m: string) => void }} io
 */
export function syncIssues(majors, io) {
  const log = io.log ?? (() => {});
  // Grupper pr. pakke + maal-major: lavest fra-major i titlen, alle manifester i body.
  const groups = new Map();
  for (const m of majors) {
    const key = `${m.name}\u0000${m.to}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { ...m, sources: m.source ? [`${m.source} (${m.from})`] : [] });
    else {
      if (Number(m.from) < Number(g.from)) g.from = m.from;
      if (m.source) g.sources.push(`${m.source} (${m.from})`);
    }
  }
  const seen = new Set();
  const created = [];
  const skipped = [];
  for (const m of groups.values()) {
    const title = issueTitle(m.name, m.from, m.to);
    if (seen.has(title)) continue;
    seen.add(title);
    if (io.openIssueExists(title)) {
      skipped.push(title);
      log(`findes: ${title}`);
      continue;
    }
    if (!io.dryRun) io.createIssue(title, issueBody(m));
    created.push(title);
    log(`${io.dryRun ? 'ville oprette' : 'oprettet'}: ${title}`);
  }
  return { created, skipped };
}

export function issueBody(m) {
  return [
    `Dependabot ignorerer majors (ejer-beslutning 14/12, #9289). \`${m.name}\` har en ny major: ${m.from} -> ${m.to}.`,
    m.sources?.length ? `Fundet i: ${m.sources.map((s) => `\`${s}\``).join(', ')}` : m.source ? `Fundet i: \`${m.source}\`` : '',
    '',
    'Tages i en dagsession: laes changelog/migreringsguide, opgrader, koer fuld verifikation.',
    '',
    'Oprettet automatisk af `.github/workflows/dependabot-major-issues.yml`.',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
}

// ---------------------------------------------------------------------------
// CLI (netvaerk/proces-kald lever kun her)
// ---------------------------------------------------------------------------
function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', shell: cmd === 'npm' && process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

function npmOutdated(cwd) {
  try {
    return run('npm', ['outdated', '--json'], { cwd });
  } catch (err) {
    // npm outdated afslutter med exit 1 naar noget er forældet; stdout har JSON'en.
    // Kun en gyldig outdated-rapport accepteres, ellers fejler koerslen hoejlydt.
    if (typeof err.stdout === 'string' && err.stdout.trim()) {
      const parsed = JSON.parse(err.stdout);
      if (!parsed.error) return err.stdout;
    }
    throw err;
  }
}

function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const all = [];

  for (const dir of NPM_DIRS) {
    const cwd = join(root, dir);
    if (!existsSync(join(cwd, 'package.json'))) continue;
    const lockPath = join(cwd, 'package-lock.json');
    const lock = existsSync(lockPath) ? lockVersionsFrom(readFileSync(lockPath, 'utf8')) : {};
    const majors = parseNpmOutdated(npmOutdated(cwd), lock);
    for (const m of majors) all.push({ ...m, source: dir === '.' ? 'package.json (rod)' : `${dir}/package.json` });
  }

  const wfDir = join(root, '.github/workflows');
  const uses = parseActionsUses(
    readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f)).map((f) => readFileSync(join(wfDir, f), 'utf8')).join('\n')
  );
  const tagCache = new Map();
  const latestTag = (repo) => {
    if (tagCache.has(repo)) return tagCache.get(repo);
    let tag = null;
    try {
      tag = run('gh', ['api', `repos/${repo}/releases/latest`, '--jq', '.tag_name']).trim();
    } catch {
      tag = null;
    }
    tagCache.set(repo, tag);
    return tag;
  };
  for (const m of actionMajors(uses, latestTag)) all.push({ ...m, source: '.github/workflows' });

  const { created, skipped } = syncIssues(all, {
    dryRun,
    log: (m) => console.log(m),
    openIssueExists: (title) => {
      const res = run('gh', ['issue', 'list', '--state', 'all', '--label', LABEL, '--search', `${title.split(' ')[1]} in:title`, '--json', 'title', '--limit', '100']);
      return JSON.parse(res).some((i) => i.title === title);
    },
    createIssue: (title, body) => {
      run('gh', ['issue', 'create', '--title', title, '--body', body, '--label', LABEL]);
    },
  });
  console.log(`\nMajors fundet: ${all.length}. ${dryRun ? 'Ville oprette' : 'Oprettet'}: ${created.length}. Fandtes allerede: ${skipped.length}.`);
  return 0;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) process.exit(main(process.argv.slice(2)));
