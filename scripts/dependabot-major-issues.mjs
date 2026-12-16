#!/usr/bin/env node
// scripts/dependabot-major-issues.mjs
// ============================================================
// Opretter ET issue pr. pakke+maal-major for direkte afhaengigheder med en ny
// major (#9374, ejer-beslutning 14/12, #9289 punkt 2-3).
//
// WHY: .github/dependabot.yml ignorerer semver-major-spring. Uden dette script
// ville en ignoreret major aldrig blive synlig. Her bliver hver major et
// issue, som tages i en dagsession.
//
// Sikkerhed: det er udokumenteret, om Dependabots `ignore` paa semver-major ogsaa
// undertrykker security-update-PR'er, der kraever en major. Derfor koeres
// `npm audit --json` (alle deps, ogsaa dev) i hver npm-mappe, og hvert fund hvor
// rettelsen kraever en major (`fixAvailable.isSemVerMajor`) bliver et
// `[deps][security]`-issue med priority:high. GitHub Actions daekkes ikke af
// npm audit.
//
// Kilder:
//   - npm-mapperne (backend, frontend, marketing, rod): `npm outdated --json`
//     (current falder tilbage til lockfilen, naar node_modules ikke er installeret)
//     og `npm audit --json`.
//   - GitHub Actions: pinnede `uses: ...@<sha> # vN` / `@vN` i workflows,
//     sammenlignet med seneste release-tag via `gh api`. Fejl ved opslaget
//     bliver en advarsel i loggen og i job-summary, aldrig tavse.
//
// Idempotens: noeglen er pakke + maal-major (ikke fra-major). Den indlejres som
// skjult markoer i issue-body (`<!-- dependabot-major:<pakke>@<major> -->`, for
// sikkerhed `<!-- dependabot-major-security:<pakke>@<major> -->`). Eksisterende
// issues findes via markoeren, aabne OG lukkede; et lukket issue genoprettes
// ikke. Et sikkerheds-issue daekker ogsaa den almindelige major for samme noegle.
// Et sikkerheds-issue har desuden en markoer pr. advisory (`...@<major>#<id>`):
// en NY advisory med samme rettelse giver et nyt issue, ogsaa naar det gamle er
// lukket, saa en ny saarbarhed aldrig skjules af en tidligere beslutning.
//
// Usage:
//   node scripts/dependabot-major-issues.mjs [--dry-run] [--security-only]
//   --security-only: kun `npm audit` (ugentlig koersel); majors tages maanedligt.
//
// Ren Node, ingen ekstra afhaengigheder. Kraever `gh` + `npm` paa PATH.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NPM_DIRS = ['backend', 'frontend', 'marketing', '.'];
export const LABEL = 'dependencies';
export const SECURITY_LABELS = [LABEL, 'priority:high'];
export const MARKER_PREFIX = 'dependabot-major';
const SEVERITY_RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

// Kodepunkt-sammenligning: localeCompare afhaenger af maskinens locale (dansk
// sorterer "aa" som "å"), saa raekkefoelgen ville variere mellem PC og CI.
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** @param {string|undefined|null} v */
export function majorOf(v) {
  const m = /^v?(\d+)(?:\.|$)/.exec(String(v ?? '').trim());
  return m ? Number(m[1]) : null;
}

/** "1.2.3-rc.1" -> [1, 2, 3], ellers null */
function versionParts(v) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/.exec(String(v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

/** Er `to` et lavere versionsnummer end `from`? */
function isLower(from, to) {
  const a = versionParts(from);
  const b = versionParts(to);
  const i = a && b ? [0, 1, 2].find((n) => a[n] !== b[n]) : undefined;
  return i !== undefined && b[i] < a[i];
}

/** Maal-major for en sikkerhedsrettelse. I 0.x er et minor-spring brydende, saa 0.13.0 -> "0.13". */
function fixTarget(version) {
  const parts = versionParts(version);
  if (!parts) return null;
  return parts[0] === 0 ? `0.${parts[1]}` : String(parts[0]);
}

/** @returns {string} */
export function issueTitle(name, from, to) {
  return `[deps] ${name} ${from} -> ${to} (major, dagsession)`;
}

/** @returns {string} */
export function securityIssueTitle(name, to) {
  return `[deps][security] ${name} -> ${to} (major kræves for sikkerhedsrettelse)`;
}

/**
 * Idempotens-noegle: pakke + maal-major. `kind` = 'major' | 'security'.
 * @returns {string}
 */
export function issueKey(kind, name, to) {
  return `${kind === 'security' ? `${MARKER_PREFIX}-security` : MARKER_PREFIX}:${name}@${to}`;
}

/** Noegle for een advisory under et sikkerheds-issue. @returns {string} */
export function advisoryKey(name, to, id) {
  return `${issueKey('security', name, to)}#${String(id).replace(/[^A-Za-z0-9._:/-]/g, '_')}`;
}

/** @returns {string} */
export function markerFor(key) {
  return `<!-- ${key} -->`;
}

const MARKER_RE = /<!--\s*(dependabot-major(?:-security)?:\S+@\d+(?:\.\d+)?(?:#[A-Za-z0-9._:/-]+)?)\s*-->/g;
const LEGACY_TITLE_RE = /^\[deps\] (\S+) \d+ -> (\d+) \(major, dagsession\)$/;
const LEGACY_SECURITY_TITLE_RE = /^\[deps\]\[security\] (\S+) -> (\d+(?:\.\d+)?) \(/;

/** Workflow-bottens login, som `gh issue list --json author` returnerer det. */
export const BOT_LOGINS = ['app/github-actions', 'github-actions[bot]', 'github-actions'];

/**
 * Samler idempotens-noegler fra eksisterende issues (aabne og lukkede).
 * Primaert via den skjulte markoer i body; titlen bruges kun som fallback for
 * issues uden markoer.
 *
 * Repoet er offentligt: alle kan oprette et issue med en markoer. Derfor
 * taeller kun issues fra betroede forfattere (workflow-botten + ejeren), ellers
 * kunne et fremmed issue undertrykke et rigtigt sikkerheds-issue.
 *
 * @param {Array<{number?: number, title?: string, body?: string, author?: {login?: string}}>} issues
 * @param {{ trustedLogins?: Iterable<string>, warnings?: string[] }} [opts]
 *   Uden trustedLogins taeller alle (kun til tests); CLI'en giver altid listen.
 * @returns {Set<string>}
 */
export function existingKeysFrom(issues, opts = {}) {
  const trusted = opts.trustedLogins ? new Set([...opts.trustedLogins].map((l) => String(l).toLowerCase())) : null;
  const keys = new Set();
  for (const issue of issues ?? []) {
    if (trusted) {
      const login = String(issue?.author?.login ?? '').toLowerCase();
      if (!trusted.has(login)) {
        const body = String(issue?.body ?? '');
        if (new RegExp(MARKER_RE.source).test(body) || LEGACY_TITLE_RE.test(String(issue?.title ?? ''))) {
          opts.warnings?.push(`#${issue?.number ?? '?'} har en major-noegle men er oprettet af en ikke-betroet forfatter (${login || 'ukendt'}); ignoreret.`);
        }
        continue;
      }
    }
    let found = false;
    for (const m of String(issue?.body ?? '').matchAll(MARKER_RE)) {
      keys.add(m[1]);
      found = true;
    }
    if (found) continue;
    const title = String(issue?.title ?? '');
    const legacy = LEGACY_TITLE_RE.exec(title);
    if (legacy) keys.add(issueKey('major', legacy[1], legacy[2]));
    const legacySec = LEGACY_SECURITY_TITLE_RE.exec(title);
    if (legacySec) keys.add(issueKey('security', legacySec[1], legacySec[2]));
  }
  return keys;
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
  return out.sort((a, b) => cmp(a.name, b.name));
}

function advisoryId(via) {
  const ghsa = /GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}/i.exec(String(via.url ?? ''));
  if (ghsa) return ghsa[0];
  return via.source !== undefined ? `npm-${via.source}` : String(via.url ?? 'ukendt');
}

/**
 * Parser `npm audit --json` (auditReportVersion 2). Returnerer et fund pr.
 * pakke+maal-major, hvor rettelsen kraever en semver-major
 * (`fixAvailable.isSemVerMajor === true`). Pakken er den, npm skal opgradere
 * (`fixAvailable.name`), ikke noedvendigvis den saarbare transitive pakke.
 *
 * Fund uden en brugbar major-rettelse (ingen rettelse, eller npm foreslaar en
 * nedgradering) bliver en advarsel i `opts.warnings`, aldrig tavse.
 *
 * @param {string} auditJson
 * @param {{ lockVersions?: Record<string,string>, warnings?: string[], source?: string }} [opts]
 * @returns {Array<{name: string, to: string, severity: string, advisories: Array<{id: string, severity: string, pkg: string, url?: string}>}>}
 */
export function parseNpmAudit(auditJson, opts = {}) {
  const text = (auditJson ?? '').trim();
  if (!text) return [];
  const data = JSON.parse(text);
  if (data.error) throw new Error(`npm audit fejlede: ${data.error.summary ?? data.error.code ?? 'ukendt fejl'}`);
  const vulns = data.vulnerabilities ?? {};

  // Foelger streng-referencer i `via` til de underliggende advisories.
  const advisoriesOf = (name, seen = new Set()) => {
    if (seen.has(name)) return [];
    seen.add(name);
    const out = [];
    for (const via of vulns[name]?.via ?? []) {
      if (typeof via === 'string') out.push(...advisoriesOf(via, seen));
      else if (via && typeof via === 'object') {
        out.push({ id: advisoryId(via), severity: String(via.severity ?? 'ukendt'), pkg: String(via.name ?? name), ...(via.url ? { url: String(via.url) } : {}) });
      }
    }
    return out;
  };

  const warn = (name, v, why) => opts.warnings?.push(
    `${opts.source ? `${opts.source}: ` : ''}${name} er saarbar (${v?.severity ?? 'ukendt'}: ${advisoriesOf(name).map((a) => a.id).join(', ') || 'ukendt advisory'}), ${why}`
  );
  const groups = new Map();
  for (const [name, v] of Object.entries(vulns)) {
    const fix = v?.fixAvailable;
    if (!fix) {
      warn(name, v, 'men npm har ingen rettelse.');
      continue;
    }
    if (typeof fix !== 'object') continue; // true = npm audit fix klarer den inden for range
    if (fix.isSemVerMajor !== true) {
      warn(name, v, `og rettelsen ${fix.name} ${fix.version} ligger uden for den laaste version i package.json.`);
      continue;
    }
    const to = fixTarget(fix.version);
    if (!fix.name || to === null) {
      warn(name, v, 'men npm\'s forslag til rettelse kan ikke laeses.');
      continue;
    }
    if (isLower(opts.lockVersions?.[fix.name], fix.version)) {
      warn(name, v, `men npm foreslaar en nedgradering (${fix.name} ${opts.lockVersions[fix.name]} -> ${fix.version}).`);
      continue;
    }
    const key = `${fix.name}\u0000${to}`;
    let g = groups.get(key);
    if (!g) {
      g = { name: String(fix.name), to: String(to), severity: 'info', advisories: new Map() };
      groups.set(key, g);
    }
    for (const a of advisoriesOf(name)) if (!g.advisories.has(a.id)) g.advisories.set(a.id, a);
    const sev = String(v.severity ?? 'info');
    if ((SEVERITY_RANK[sev] ?? -1) > (SEVERITY_RANK[g.severity] ?? -1)) g.severity = sev;
  }
  return [...groups.values()]
    .map((g) => ({ ...g, advisories: [...g.advisories.values()].sort((a, b) => cmp(a.id, b.id)) }))
    .sort((a, b) => cmp(a.name, b.name) || Number(a.to) - Number(b.to));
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
 * @param {string[]} [warnings] faar en linje pr. SHA-pin uden versionskommentar
 * @returns {Array<{repo: string, major: number}>}
 */
export function parseActionsUses(source, warnings) {
  const found = new Map();
  for (const line of source.split('\n')) {
    const m = /^\s*-?\s*uses:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:\/[^@\s]*)?@(\S+)(?:\s+#\s*(\S+))?/.exec(line);
    if (!m) continue;
    const repo = m[1];
    const major = majorOf(m[3]) ?? majorOf(/^[0-9a-f]{40}$/.test(m[2]) ? null : m[2]);
    if (major === null) {
      const text = `${repo}@${m[2]}: ingen versionskommentar; major-tjek sprunget over.`;
      if (warnings && !warnings.includes(text)) warnings.push(text);
      continue;
    }
    const prev = found.get(repo);
    if (prev === undefined || major < prev) found.set(repo, major);
  }
  return [...found.entries()].map(([repo, major]) => ({ repo, major })).sort((a, b) => cmp(a.repo, b.repo));
}

/**
 * @param {Array<{repo: string, major: number}>} uses
 * @param {(repo: string) => string|null} latestTag seneste release-tag, fx "v8.1.0".
 *   Kaster ved opslagsfejl; fejlen bliver en advarsel, ikke tavs.
 * @returns {{ majors: Array<{name: string, from: string, to: string}>, warnings: string[] }}
 */
export function actionMajors(uses, latestTag) {
  const majors = [];
  const warnings = [];
  for (const { repo, major } of uses) {
    let tag;
    try {
      tag = latestTag(repo);
    } catch (err) {
      warnings.push(`${repo}: releases/latest kunne ikke hentes (${errorSummary(err)}); major-tjek sprunget over.`);
      continue;
    }
    const lm = majorOf(tag);
    if (lm === null) {
      warnings.push(`${repo}: releases/latest gav intet brugbart tag (${JSON.stringify(tag ?? null)}); major-tjek sprunget over.`);
      continue;
    }
    if (lm > major) majors.push({ name: repo, from: String(major), to: String(lm) });
  }
  return { majors, warnings };
}

/** @returns {string} kort fejlbeskrivelse uden token/headers */
export function errorSummary(err) {
  const stderr = typeof err?.stderr === 'string' ? err.stderr : '';
  const line = (stderr || String(err?.message ?? err ?? '')).split('\n').map((l) => l.trim()).find(Boolean) ?? 'ukendt fejl';
  return line.slice(0, 200);
}

function groupBy(items, keyOf, init, merge) {
  const groups = new Map();
  for (const it of items) {
    const k = keyOf(it);
    const g = groups.get(k);
    if (!g) groups.set(k, init(it));
    else merge(g, it);
  }
  return [...groups.values()];
}

/**
 * Opretter manglende issues. Idempotent via noegler (pakke + maal-major).
 *
 * @param {Array<{name: string, from: string, to: string, source?: string}>} majors
 * @param {{ existingKeys: Set<string>, createIssue: (title: string, body: string, labels: string[]) => void, dryRun?: boolean, log?: (m: string) => void }} io
 * @param {Array<{name: string, to: string, severity: string, advisories: Array<object>, source?: string}>} [security]
 */
export function syncIssues(majors, io, security = []) {
  const log = io.log ?? (() => {});
  const keys = io.existingKeys;
  const created = [];
  const skipped = [];

  const handle = (key, title, body, labels, covered = keys.has(key)) => {
    if (covered) {
      skipped.push(title);
      log(`findes: ${title}`);
      return;
    }
    if (!io.dryRun) io.createIssue(title, body, labels);
    keys.add(key);
    created.push(title);
    log(`${io.dryRun ? 'ville oprette' : 'oprettet'}: ${title}`);
  };

  // Sikkerhed foerst: et sikkerheds-issue daekker ogsaa den almindelige major.
  const secGroups = groupBy(
    security,
    (s) => `${s.name}\u0000${s.to}`,
    (s) => ({ ...s, advisories: [...s.advisories], sources: s.source ? [s.source] : [] }),
    (g, s) => {
      if ((SEVERITY_RANK[s.severity] ?? -1) > (SEVERITY_RANK[g.severity] ?? -1)) g.severity = s.severity;
      for (const a of s.advisories) if (!g.advisories.some((x) => x.id === a.id)) g.advisories.push(a);
      if (s.source) g.sources.push(s.source);
    }
  );
  for (const s of secGroups) {
    const key = issueKey('security', s.name, s.to);
    const fresh = s.advisories.filter((a) => !keys.has(advisoryKey(s.name, s.to, a.id)));
    const covered = s.advisories.length ? fresh.length === 0 : keys.has(key);
    // Kun de nye advisories i et opfoelgende issue; de gamle staar i det tidligere.
    const shown = s.advisories.length ? { ...s, advisories: fresh, followUp: keys.has(key) } : s;
    handle(key, securityIssueTitle(s.name, s.to), securityIssueBody(shown, key), SECURITY_LABELS, covered);
    for (const a of s.advisories) keys.add(advisoryKey(s.name, s.to, a.id));
    keys.add(issueKey('major', s.name, s.to));
  }

  // Grupper pr. pakke + maal-major: lavest fra-major i titlen, alle manifester i body.
  const majGroups = groupBy(
    majors,
    (m) => `${m.name}\u0000${m.to}`,
    (m) => ({ ...m, sources: m.source ? [`${m.source} (${m.from})`] : [] }),
    (g, m) => {
      if (Number(m.from) < Number(g.from)) g.from = m.from;
      if (m.source) g.sources.push(`${m.source} (${m.from})`);
    }
  );
  for (const m of majGroups) {
    const key = issueKey('major', m.name, m.to);
    handle(key, issueTitle(m.name, m.from, m.to), issueBody(m, key), [LABEL]);
  }
  return { created, skipped };
}

export function issueBody(m, key = issueKey('major', m.name, m.to)) {
  return [
    `Dependabot ignorerer majors (ejer-beslutning 14/12, #9289). \`${m.name}\` har en ny major: ${m.from} -> ${m.to}.`,
    m.sources?.length ? `Fundet i: ${m.sources.map((s) => `\`${s}\``).join(', ')}` : m.source ? `Fundet i: \`${m.source}\`` : '',
    '',
    'Tages i en dagsession: laes changelog/migreringsguide, opgrader, koer fuld verifikation.',
    '',
    `Oprettet automatisk af \`.github/workflows/dependabot-major-issues.yml\`. Noegle: \`${key}\` (lukket issue = genoprettes ikke).`,
    markerFor(key),
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
}

export function securityIssueBody(s, key = issueKey('security', s.name, s.to)) {
  const sources = s.sources?.length ? s.sources : s.source ? [s.source] : [];
  return [
    `\`npm audit\` fandt sikkerhedshuller, hvor rettelsen kraever en major: \`${s.name}\` -> ${s.to}. Hoejeste severity: **${s.severity}**.`,
    s.followUp ? 'Der findes allerede et issue for samme opgradering; advisories herunder er nye siden da.' : '',
    'Dependabot ignorerer majors (ejer-beslutning 14/12, #9289), og det er udokumenteret om security-update-PR\'er for majors ogsaa undertrykkes. Derfor dette issue.',
    sources.length ? `Fundet i: ${sources.map((x) => `\`${x}\``).join(', ')}` : '',
    '',
    '| Advisory | Severity | Saarbar pakke |',
    '| --- | --- | --- |',
    ...s.advisories.map((a) => `| ${a.url ? `[${a.id}](${a.url})` : a.id} | ${a.severity} | \`${a.pkg}\` |`),
    '',
    'Tages hurtigst muligt: laes changelog/migreringsguide, opgrader, koer fuld verifikation.',
    '',
    `Oprettet automatisk af \`.github/workflows/dependabot-major-issues.yml\`. Noegle: \`${key}\` (lukket issue = genoprettes ikke for de samme advisories).`,
    ...s.advisories.map((a) => markerFor(advisoryKey(s.name, s.to, a.id))),
    markerFor(key),
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
}

/**
 * Markdown til $GITHUB_STEP_SUMMARY.
 * @param {{ majorsFound: number, securityFound: number, created: string[], skipped: string[], warnings: string[], dryRun?: boolean }} r
 */
export function buildSummary(r) {
  const lines = [
    '## Dependabot major issues',
    '',
    `- Majors fundet: ${r.majorsFound}`,
    `- Sikkerhedsfund der kraever major: ${r.securityFound}`,
    `- ${r.dryRun ? 'Ville oprette' : 'Oprettet'}: ${r.created.length}`,
    `- Fandtes allerede (aabne eller lukkede): ${r.skipped.length}`,
  ];
  if (r.created.length) lines.push('', `### ${r.dryRun ? 'Ville oprette' : 'Oprettet'}`, ...r.created.map((t) => `- ${t}`));
  if (r.warnings.length) lines.push('', `### Advarsler (${r.warnings.length})`, ...r.warnings.map((w) => `- ${w}`));
  lines.push('', '_GitHub Actions daekkes ikke af npm audit; kun major-tjek via releases/latest._');
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// CLI (netvaerk/proces-kald lever kun her)
// ---------------------------------------------------------------------------
function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', shell: cmd === 'npm' && process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...opts });
}

// npm outdated/audit afslutter med exit 1 naar der er fund; stdout har JSON'en.
// Kun en gyldig rapport accepteres, ellers fejler koerslen hoejlydt.
function npmJson(args, cwd) {
  try {
    return run('npm', args, { cwd });
  } catch (err) {
    if (typeof err.stdout === 'string' && err.stdout.trim()) {
      const parsed = JSON.parse(err.stdout);
      if (!parsed.error) return err.stdout;
    }
    throw err;
  }
}

function repoOwner() {
  const fromEnv = process.env.GITHUB_REPOSITORY_OWNER;
  if (fromEnv) return fromEnv;
  return run('gh', ['repo', 'view', '--json', 'owner', '--jq', '.owner.login']).trim();
}

function listCandidateIssues() {
  const fields = ['--json', 'number,title,body,author'];
  const byLabel = JSON.parse(run('gh', ['issue', 'list', '--state', 'all', '--label', LABEL, ...fields, '--limit', '1000']));
  const byMarker = JSON.parse(run('gh', ['issue', 'list', '--state', 'all', '--search', `${MARKER_PREFIX} in:body`, ...fields, '--limit', '1000']));
  const byNumber = new Map();
  for (const i of [...byLabel, ...byMarker]) byNumber.set(i.number, i);
  return [...byNumber.values()];
}

function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const securityOnly = argv.includes('--security-only');
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const all = [];
  const security = [];
  const warnings = [];

  for (const dir of NPM_DIRS) {
    const cwd = join(root, dir);
    if (!existsSync(join(cwd, 'package.json'))) continue;
    const source = dir === '.' ? 'package.json (rod)' : `${dir}/package.json`;
    const lockPath = join(cwd, 'package-lock.json');
    const lock = existsSync(lockPath) ? lockVersionsFrom(readFileSync(lockPath, 'utf8')) : {};
    if (!securityOnly) for (const m of parseNpmOutdated(npmJson(['outdated', '--json'], cwd), lock)) all.push({ ...m, source });
    for (const s of parseNpmAudit(npmJson(['audit', '--json'], cwd), { lockVersions: lock, warnings, source })) security.push({ ...s, source });
  }

  const wfDir = join(root, '.github/workflows');
  const uses = securityOnly ? [] : parseActionsUses(
    readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f)).map((f) => readFileSync(join(wfDir, f), 'utf8')).join('\n'),
    warnings
  );
  const latestTag = (repo) => run('gh', ['api', `repos/${repo}/releases/latest`, '--jq', '.tag_name']).trim();
  const actions = actionMajors(uses, latestTag);
  for (const m of actions.majors) all.push({ ...m, source: '.github/workflows' });
  warnings.push(...actions.warnings);
  const existingKeys = existingKeysFrom(listCandidateIssues(), { trustedLogins: [...BOT_LOGINS, repoOwner()], warnings });
  const inActions = !!process.env.GITHUB_ACTIONS;
  for (const w of warnings) console.warn(inActions ? `::warning title=dependabot-major-issues::${w}` : `ADVARSEL: ${w}`);

  const { created, skipped } = syncIssues(
    all,
    {
      dryRun,
      log: (m) => console.log(m),
      existingKeys,
      createIssue: (title, body, labels) => {
        run('gh', ['issue', 'create', '--title', title, '--body', body, ...labels.flatMap((l) => ['--label', l])]);
      },
    },
    security
  );
  console.log(
    `\nMajors fundet: ${all.length}. Sikkerhedsfund (major): ${security.length}. ${dryRun ? 'Ville oprette' : 'Oprettet'}: ${created.length}. Fandtes allerede: ${skipped.length}. Advarsler: ${warnings.length}.`
  );
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      buildSummary({ majorsFound: all.length, securityFound: security.length, created, skipped, warnings, dryRun })
    );
  }
  return 0;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) process.exit(main(process.argv.slice(2)));
