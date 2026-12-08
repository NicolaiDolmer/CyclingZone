#!/usr/bin/env node
// Blokerer-notifikation (#9289 punkt 5, ejer-ja 8/12).
//
// To tilstande:
//   --target N   Straks efter at PR/issue N er merget eller lukket: find aabne
//                issues/PR'er der krydshenviser til N (GitHub-tidslinjen) og
//                siger, at de venter paa den ("afventer #N", "venter på #N",
//                "blocked by #N"), og skriv EN kommentar til hver.
//   --sweep      Tilbagevendende fangst: aabne spor, opdateret de seneste
//                --days dage, der har ventet over --min-wait-min minutter paa
//                noget, der allerede er lukket/merget, uden at nogen har skrevet
//                siden. Skriver samme kommentar og en liste til job-summary.
//
// Idempotent: kommentaren baerer <!-- blocker-notify: target=N -->, og et spor
// faar aldrig to beskeder om samme target. --dry-run skriver intet.
// Kun node + gh (ingen npm ci). Kaldes af .github/workflows/blocker-notify.yml.
//
// Refs #9289.

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { notifyBody, shouldNotify, waitingTargets } from './lib/blocker-notify.mjs';

const DAY_MS = 864e5;

const SEARCH_TERMS = ['afventer', '"venter på"', '"venter paa"', '"blocked by"', 'blokeret', '"waiting on"', '"depends on"', 'afhænger'];

export function parseArgs(argv) {
  const opts = { repo: process.env.GITHUB_REPOSITORY || 'NicolaiDolmer/CyclingZone', dryRun: false, days: 7, mentionDays: 3, minWaitMin: 60, maxComments: 15, maxSources: 150 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const val = () => argv[++i];
    if (a === '--target') opts.target = Number(val());
    else if (a === '--sweep') opts.sweep = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--repo') opts.repo = val();
    else if (a === '--days') opts.days = Number(val());
    else if (a === '--mention-days') opts.mentionDays = Number(val());
    else if (a === '--min-wait-min') opts.minWaitMin = Number(val());
    else if (a === '--max-comments') opts.maxComments = Number(val());
    else throw new Error(`ukendt argument: ${a}`);
  }
  if (!opts.sweep && !Number.isSafeInteger(opts.target)) throw new Error('brug --target N eller --sweep');
  return opts;
}

function defaultGh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
}
const ghJson = (gh, path) => JSON.parse(gh(['api', path]));
// --slurp samler alle sider til et array af sider.
const ghPaged = (gh, path) => JSON.parse(gh(['api', '--paginate', '--slurp', path])).flat();

function normalize(issue) {
  return { ...issue, merged_at: issue?.pull_request?.merged_at ?? null };
}

function makeLoader(repo, gh) {
  const cache = new Map();
  return {
    issue(n) {
      if (!cache.has(n)) {
        try { cache.set(n, normalize(ghJson(gh, `repos/${repo}/issues/${n}`))); } catch { cache.set(n, null); }
      }
      return cache.get(n);
    },
    withComments(n) {
      const issue = this.issue(n);
      if (!issue) return null;
      if (!issue.comments_list) issue.comments_list = ghPaged(gh, `repos/${repo}/issues/${n}/comments?per_page=100`);
      return { ...issue, comments: issue.comments_list };
    },
  };
}

export function crossReferencingSources(repo, target, gh = defaultGh) {
  const events = ghPaged(gh, `repos/${repo}/issues/${target}/timeline?per_page=100`);
  const out = new Set();
  for (const e of events) {
    const src = e?.event === 'cross-referenced' ? e?.source?.issue : null;
    if (!src || src.state !== 'open') continue;
    if (!String(src.repository_url ?? '').endsWith(`/repos/${repo}`)) continue;
    out.add(Number(src.number));
  }
  out.delete(Number(target));
  return [...out];
}

export function sweepSources(repo, days, max, gh = defaultGh, { now = new Date(), log = console.error } = {}) {
  const since = new Date(now.getTime() - days * DAY_MS).toISOString().slice(0, 10);
  const out = new Set();
  for (const term of SEARCH_TERMS) {
    const q = `repo:${repo} is:open updated:>=${since} ${term}`;
    try {
      const res = JSON.parse(gh(['api', '-X', 'GET', 'search/issues', '-f', `q=${q}`, '-f', 'per_page=100']));
      for (const it of res.items ?? []) out.add(Number(it.number));
    } catch (err) {
      log(`soegning fejlede (${term}): ${String(err?.message ?? err).split('\n')[0]}`);
    }
    if (out.size >= max) break;
  }
  return [...out].slice(0, max);
}

function postComment(gh, repo, number, body) {
  gh(['api', '-X', 'POST', `repos/${repo}/issues/${number}/comments`, '--input', '-'], JSON.stringify({ body }));
}

export function run(opts, { log = console.log, gh = defaultGh, now = new Date() } = {}) {
  const load = makeLoader(opts.repo, gh);
  const actions = [];
  const pairs = [];
  if (opts.sweep) {
    for (const s of sweepSources(opts.repo, opts.days, opts.maxSources, gh, { now, log })) {
      const src = load.withComments(s);
      if (!src) continue;
      const targets = new Set([src.body, ...src.comments.map((c) => c.body)].flatMap((t) => waitingTargets(t)));
      for (const t of targets) pairs.push([src, t]);
    }
  } else {
    for (const s of crossReferencingSources(opts.repo, opts.target, gh)) {
      const src = load.withComments(s);
      if (src) pairs.push([src, opts.target]);
    }
  }
  for (const [src, t] of pairs) {
    const target = load.issue(t);
    if (!target) continue;
    const mode = opts.sweep ? 'sweep' : 'merged';
    const verdict = shouldNotify({ source: src, target, mode, now, minWaitMs: opts.minWaitMin * 60e3, maxMentionAgeMs: opts.mentionDays * DAY_MS });
    if (!verdict.notify) continue;
    actions.push({ source: src.number, title: src.title, target: t, mention: verdict.mention, waitedMs: verdict.waitedMs, body: notifyBody({ target, mention: verdict.mention, mode }) });
  }
  const capped = actions.slice(0, opts.maxComments);
  for (const a of capped) {
    log(`${opts.dryRun ? '[dry-run] ' : ''}#${a.source} venter paa #${a.target} (lukket) -> kommentar`);
    if (opts.dryRun) continue;
    // Et laast issue eller en fork-PR (403) maa ikke stoppe resten af sporene.
    try {
      postComment(gh, opts.repo, a.source, a.body);
      a.posted = true;
    } catch (err) {
      a.error = String(err?.stderr || err?.message || err).split('\n')[0];
      log(`  kunne ikke skrive paa #${a.source}: ${a.error}`);
    }
  }
  if (actions.length > capped.length) log(`(${actions.length - capped.length} flere over loftet --max-comments ${opts.maxComments}; tages i naeste koersel)`);
  if (!actions.length) log('Ingen spor venter paa noget, der allerede er sket.');
  return { actions, posted: capped.filter((a) => a.posted).length };
}

export function summaryMarkdown(result, opts) {
  const head = opts.sweep ? '## Spor der venter forgæves' : `## Blokerer-notifikation for #${opts.target}`;
  if (!result.actions.length) return `${head}\n\nIngen.\n`;
  const rows = result.actions.map((a) => {
    const waited = a.waitedMs ? `${Math.round(a.waitedMs / 36e5 * 10) / 10} t` : 'nu';
    return `| #${a.source} | ${String(a.title ?? '').replace(/\|/g, '/')} | #${a.target} | ${waited} |`;
  });
  return [head, '', '| Spor | Titel | Venter på (lukket) | Ventet |', '|---|---|---|---|', ...rows, ''].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = run(opts);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(result, opts));
  } catch (err) {
    console.error(`blocker-notify: ${err?.message ?? err}`);
    process.exit(1);
  }
}
