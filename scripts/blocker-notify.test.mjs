import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marker, notifiedTargets, notifyBody, shouldNotify, waitingTargets } from './lib/blocker-notify.mjs';
import { crossReferencingSources, parseArgs, run, summaryMarkdown, sweepSources } from './blocker-notify.mjs';

test('waitingTargets finder dansk og engelsk venteprosa', () => {
  assert.deepEqual(waitingTargets('Codex-spor: afventer #9309 før push.'), [9309]);
  assert.deepEqual(waitingTargets('Venter på at PR #9309 merges'), [9309]);
  assert.deepEqual(waitingTargets('venter paa #12, #13 og #14'), [12, 13, 14]);
  assert.deepEqual(waitingTargets('Blocked by #77 and https://github.com/x/y/pull/78'), [77, 78]);
  assert.deepEqual(waitingTargets('Blokeret af #5'), [5]);
  assert.deepEqual(waitingTargets('afhænger af #6'), [6]);
});

test('waitingTargets ignorerer numre uden venteord, efter saetningsslut, i citater og kode', () => {
  assert.deepEqual(waitingTargets('Refs #9309. Lukker #1'), []);
  assert.deepEqual(waitingTargets('Afventer review. Se #44'), []);
  assert.deepEqual(waitingTargets('> afventer #10\nfortsætter'), []);
  assert.deepEqual(waitingTargets('`afventer #11`'), []);
  assert.deepEqual(waitingTargets('```\nafventer #12\n```'), []);
  assert.deepEqual(waitingTargets('Tilventer #13'), []);
});

const at = (h) => new Date(Date.UTC(2026, 11, 8, h, 0, 0)).toISOString();
const target = { number: 9309, state: 'closed', closed_at: at(10), merged_at: at(10), pull_request: {} };
const src = (comments, extra = {}) => ({ number: 9200, state: 'open', title: 'Spor', body: 'Start', created_at: at(8), comments, ...extra });
const c = (h, body, login = 'NicolaiDolmer', type = 'User') => ({ created_at: at(h), body, user: { login, type } });
// Fast 'nu' (8/12 kl. 11 UTC), saa testene ikke afhaenger af dagens dato.
const sn = (o) => shouldNotify({ now: new Date(at(11)), ...o });

test('merged: besked naar et aabent spor venter paa target', () => {
  const v = sn({ source: src([c(9, 'Afventer #9309')]), target, mode: 'merged' });
  assert.equal(v.notify, true);
  assert.match(v.mention.excerpt, /#9309/);
});

test('merged: ingen besked uden venteomtale, ved lukket kilde eller allerede besked', () => {
  assert.equal(sn({ source: src([c(9, 'Refs #9309')]), target }).notify, false);
  assert.equal(sn({ source: src([c(9, 'Afventer #9309')], { state: 'closed' }), target }).notify, false);
  const done = src([c(9, 'Afventer #9309'), c(10, `x ${marker(9309)}`, 'github-actions[bot]', 'Bot')]);
  assert.equal(sn({ source: done, target }).notify, false);
  assert.equal(sn({ source: src([c(9, 'Afventer #9309')]), target: { ...target, closed_at: null } }).notify, false);
});

test('sweep: kun over 1 time og kun naar ingen har skrevet siden', () => {
  const s = src([c(9, 'Afventer #9309')]);
  assert.equal(sn({ source: s, target, mode: 'sweep', now: new Date(at(10.5)) }).notify, false);
  const v = sn({ source: s, target, mode: 'sweep', now: new Date(at(13)) });
  assert.equal(v.notify, true);
  assert.equal(v.waitedMs, 3 * 36e5);
  const acted = src([c(9, 'Afventer #9309'), c(11, 'Fortsætter nu')]);
  assert.equal(sn({ source: acted, target, mode: 'sweep', now: new Date(at(13)) }).notify, false);
});

test('sweep: ny venteomtale EFTER target lukkede taeller fra omtalen', () => {
  const s = src([c(12, 'Afventer stadig #9309')]);
  assert.equal(sn({ source: s, target, mode: 'sweep', now: new Date(at(12.5)) }).notify, false);
  assert.equal(sn({ source: s, target, mode: 'sweep', now: new Date(at(13.5)) }).notify, true);
});

test('sweep: omtaler aeldre end vinduet er historik', () => {
  const s = src([c(9, 'Afventer #9309')]);
  const now = new Date(Date.UTC(2026, 11, 12, 9));
  assert.equal(sn({ source: s, target, mode: 'sweep', now }).notify, false);
  assert.equal(sn({ source: s, target, mode: 'sweep', now, maxMentionAgeMs: 7 * 864e5 }).notify, true);
});

test('bot-kommentarer taeller hverken som omtale eller som handling', () => {
  const s = src([c(9, 'Afventer #9309'), c(11, 'CI groen', 'vercel[bot]', 'Bot')]);
  assert.equal(sn({ source: s, target, mode: 'sweep', now: new Date(at(13)) }).notify, true);
  const onlyBot = src([c(9, 'Afventer #9309', 'x[bot]', 'Bot')]);
  assert.equal(sn({ source: onlyBot, target }).notify, false);
});

test('notifyBody: dansk tekst, dansk tid og idempotens-markoer', () => {
  const body = notifyBody({ target, mention: { excerpt: 'afventer #9309' }, mode: 'merged' });
  assert.match(body, /Blokering løst:\*\* #9309 blev merget 8\.12\.? kl\.? 11[.:]00|Blokering løst:\*\* #9309 blev merget/);
  assert.match(body, /11[.:]00/); // 10:00 UTC = 11:00 dansk vintertid
  assert.ok(notifiedTargets([{ body }]).has(9309));
  const unmerged = notifyBody({ target: { ...target, merged_at: null }, mention: { excerpt: 'x' }, mode: 'sweep' });
  assert.match(unmerged, /Venter forgæves:\*\* #9309 blev lukket uden merge/);
});

test('parseArgs og summary', () => {
  assert.throws(() => parseArgs([]));
  assert.equal(parseArgs(['--target', '9309']).target, 9309);
  assert.equal(parseArgs(['--sweep', '--dry-run']).dryRun, true);
  const md = summaryMarkdown({ actions: [{ source: 1, title: 'a|b', target: 2, waitedMs: 2 * 36e5 }] }, { sweep: true });
  assert.match(md, /\| #1 \| a\/b \| #2 \| 2 t \|/);
});

test('review 8/12: negationer, @-ping og gamle omtaler i merged-mode', () => {
  assert.deepEqual(waitingTargets('Afventer ikke længere #9309'), []);
  assert.deepEqual(waitingTargets('Venter ikke på #5 mere'), []);
  assert.deepEqual(waitingTargets('No longer blocked by #7'), []);
  const v = sn({ source: src([c(9, 'afventer #9309 fra @someone')]), target });
  assert.equal(v.notify, true);
  assert.ok(!/@someone/.test(v.mention.excerpt), 'citatet pinger ikke');
  const old = src([c(9, 'afventer #9309')]);
  const now = new Date(Date.UTC(2027, 1, 1));
  assert.equal(sn({ source: old, target, now }).notify, false, 'gammel omtale');
});

// ── Dirigent-review 8/12 ────────────────────────────────────────────────────

test('ingen spam paa dirigent-issues: 3 dages vindue ogsaa ved merge', () => {
  const four = new Date(Date.UTC(2026, 11, 12, 10));
  assert.equal(sn({ source: src([c(9, 'Afventer #9309')]), target, now: four }).notify, false, 'omtale over 3 dage gammel');
  const two = new Date(Date.UTC(2026, 11, 10, 8));
  assert.equal(sn({ source: src([c(9, 'Afventer #9309')]), target, now: two }).notify, true);
});

test('omtalen skal vaere den seneste ikke-bot-kommentar om target', () => {
  const later = src([c(9, 'Afventer #9309'), c(10, '#9309 er merget, jeg fortsaetter.')]);
  assert.equal(sn({ source: later, target }).notify, false);
  const otherTopic = src([c(9, 'Afventer #9309'), c(10, 'Se #42 for noget andet.')]);
  assert.equal(sn({ source: otherTopic, target }).notify, true);
  const botLater = src([c(9, 'Afventer #9309'), c(10, '#9309 merged', 'ci[bot]', 'Bot')]);
  assert.equal(sn({ source: botLater, target }).notify, true, 'bots taeller ikke');
});

test('dirigent-label udelukker kilden', () => {
  const dir = src([c(9, 'Afventer #9309')], { labels: [{ name: 'dirigent' }] });
  assert.equal(sn({ source: dir, target }).notify, false);
  const skip = src([c(9, 'Afventer #9309')], { labels: ['blocker-notify:skip'] });
  assert.equal(sn({ source: skip, target }).notify, false);
});

test('overskrift: "Blokering løst" kun naar target faktisk blev gennemfoert', () => {
  const mention = { excerpt: 'x' };
  const issue = { number: 5, closed_at: at(10), state_reason: 'completed' };
  assert.match(notifyBody({ target: issue, mention, mode: 'merged' }), /^\*\*Blokering løst:\*\*/);
  assert.match(notifyBody({ target: { ...issue, state_reason: 'not_planned' }, mention, mode: 'merged' }), /^\*\*Blokeringen er lukket, ikke løst:\*\* #5 blev lukket \(ikke planlagt\)/);
  assert.match(notifyBody({ target: { ...issue, pull_request: {} }, mention, mode: 'merged' }), /^\*\*Blokeringen er lukket, ikke løst:\*\* #5 blev lukket uden merge/);
  assert.match(notifyBody({ target, mention, mode: 'merged' }), /^\*\*Blokering løst:\*\* #9309 blev merget/);
});

// Fake gh: issues, kommentarer, tidslinje, soegning og POST.
function fakeGh({ issues, comments = {}, timeline = [], search = {}, failPost = [] }) {
  const posted = [];
  const calls = [];
  const gh = (args, input) => {
    const a = args.join(' ');
    calls.push(a);
    const path = args.find((x) => x.startsWith('repos/') || x === 'search/issues') ?? '';
    if (args.includes('POST')) {
      const n = Number(/issues\/(\d+)\/comments/.exec(path)[1]);
      if (failPost.includes(n)) throw Object.assign(new Error('HTTP 403'), { stderr: 'HTTP 403: locked' });
      posted.push({ n, body: JSON.parse(input).body });
      return '{}';
    }
    if (path === 'search/issues') {
      const q = args[args.indexOf('-f') + 1];
      const term = Object.keys(search).find((t) => q.endsWith(` ${t}`));
      return JSON.stringify({ items: (search[term] ?? []).map((number) => ({ number })) });
    }
    let m;
    if ((m = /issues\/(\d+)\/timeline/.exec(path))) return JSON.stringify([timeline]);
    if ((m = /issues\/(\d+)\/comments/.exec(path))) return JSON.stringify([comments[m[1]] ?? []]);
    if ((m = /issues\/(\d+)$/.exec(path))) {
      if (!issues[m[1]]) throw new Error('HTTP 404');
      return JSON.stringify(issues[m[1]]);
    }
    throw new Error(`uventet gh: ${a}`);
  };
  return { gh, posted, calls };
}
const REPO = 'o/r';
const xref = (number, state = 'open', repo = REPO) => ({ event: 'cross-referenced', source: { issue: { number, state, repository_url: `https://api.github.com/repos/${repo}` } } });

test('crossReferencingSources: kun aabne issues i samme repo, ikke target selv', () => {
  const { gh } = fakeGh({ timeline: [xref(1), xref(2, 'closed'), xref(3, 'open', 'x/y'), xref(9309), xref(1), { event: 'labeled' }] });
  assert.deepEqual(crossReferencingSources(REPO, 9309, gh), [1]);
});

test('sweepSources: unikke numre paa tvaers af soegeord, loft og fejl pr. soegning', () => {
  const { gh, calls } = fakeGh({ search: { afventer: [1, 2], '"blocked by"': [2, 3] } });
  const logs = [];
  const now = new Date(Date.UTC(2026, 11, 8));
  assert.deepEqual(sweepSources(REPO, 7, 150, gh, { now, log: (s) => logs.push(s) }), [1, 2, 3]);
  assert.ok(calls.some((c2) => c2.includes('updated:>=2026-12-01')));
  assert.deepEqual(sweepSources(REPO, 7, 2, gh, { now }), [1, 2]);
  const broken = (args) => { if (args.includes('search/issues')) throw new Error('rate limit'); };
  assert.deepEqual(sweepSources(REPO, 7, 150, broken, { now, log: (s) => logs.push(s) }), []);
  assert.ok(logs.some((l) => /soegning fejlede/.test(l)));
});

const issueOf = (number, extra = {}) => ({ number, state: 'open', title: `Spor ${number}`, body: '', created_at: at(8), labels: [], ...extra });

test('run --target: kommenterer ventende spor, springer dirigent og fejl over, dry-run skriver intet', () => {
  const data = {
    issues: { 9309: { ...target, title: 'PR', merged_at: undefined, pull_request: { merged_at: at(10) } }, 1: issueOf(1), 2: issueOf(2, { labels: [{ name: 'dirigent' }] }), 3: issueOf(3), 4: issueOf(4) },
    comments: { 1: [c(9, 'Afventer #9309')], 2: [c(9, 'Afventer #9309')], 3: [c(9, 'Refs #9309')], 4: [c(9, 'venter på #9309')] },
    timeline: [xref(1), xref(2), xref(3), xref(4)],
    failPost: [4],
  };
  const now = new Date(at(11));
  const dry = fakeGh(data);
  const r1 = run(parseArgs(['--target', '9309', '--dry-run', '--repo', REPO]), { gh: dry.gh, log: () => {}, now });
  assert.deepEqual(r1.actions.map((a) => a.source), [1, 4]);
  assert.equal(dry.posted.length, 0);
  const live = fakeGh(data);
  const logs = [];
  const r2 = run(parseArgs(['--target', '9309', '--repo', REPO]), { gh: live.gh, log: (s) => logs.push(s), now });
  assert.deepEqual(live.posted.map((p) => p.n), [1]);
  assert.match(live.posted[0].body, /Blokering løst/);
  assert.equal(r2.posted, 1);
  assert.ok(logs.some((l) => /kunne ikke skrive paa #4/.test(l)), 'et laast issue stopper ikke resten');
});

test('run --sweep: finder ventende spor via soegning og respekterer --max-comments', () => {
  const data = {
    issues: { 9309: { ...target, merged_at: undefined, pull_request: { merged_at: at(10) } }, 7: issueOf(7), 8: issueOf(8), 9: issueOf(9) },
    comments: { 7: [c(9, 'afventer #9309')], 8: [c(9, 'afventer #9309')], 9: [c(9, 'afventer #9309'), c(12, 'arbejder videre')] },
    search: { afventer: [7, 8, 9] },
  };
  const { gh, posted } = fakeGh(data);
  const logs = [];
  const r = run(parseArgs(['--sweep', '--repo', REPO, '--max-comments', '1']), { gh, log: (s) => logs.push(s), now: new Date(at(13)) });
  assert.deepEqual(r.actions.map((a) => a.source), [7, 8], '#9 har skrevet siden');
  assert.deepEqual(posted.map((p) => p.n), [7]);
  assert.match(posted[0].body, /Venter forgæves/);
  assert.ok(logs.some((l) => /1 flere over loftet/.test(l)));
});

// ── Dirigent-review 8/12, runde 2 ───────────────────────────────────────────

test('vinduet stopper ved komma, parentes og "se": kun det sporet venter paa', () => {
  assert.deepEqual(waitingTargets('Afventer review, se #44'), []);
  assert.deepEqual(waitingTargets('Afventer #9309 (se også #42 og #43)'), [9309]);
  assert.deepEqual(waitingTargets('Afventer #9309, se også #42'), [9309]);
  assert.deepEqual(waitingTargets('blocked by #1 (see #2)'), [1]);
  assert.deepEqual(waitingTargets('venter på #5 jf. #6'), [5]);
  // Lister og tekst foran foerste nummer virker stadig.
  assert.deepEqual(waitingTargets('venter paa #12, #13 og #14'), [12, 13, 14]);
  assert.deepEqual(waitingTargets('Venter på at PR #9309 merges'), [9309]);
  assert.deepEqual(waitingTargets('Blocked by #77 and https://github.com/x/y/pull/78'), [77, 78]);
});

// ── #9343: markdown-links og (#N) ───────────────────────────────────────────

test('waitingTargets folder markdown-links til URL\'en', () => {
  assert.deepEqual(waitingTargets('afventer [PR 9309](https://github.com/NicolaiDolmer/CyclingZone/pull/9309)'), [9309]);
  assert.deepEqual(waitingTargets('Blocked by [#77](https://github.com/x/y/issues/77) and [this](https://github.com/x/y/pull/78)'), [77, 78]);
  // Et link efter en stopper giver stadig ikke et ekstra nummer.
  assert.deepEqual(waitingTargets('Afventer #9309, se [PR 42](https://github.com/x/y/pull/42)'), [9309]);
});

test('waitingTargets tillader ( lige foran foerste nummer', () => {
  assert.deepEqual(waitingTargets('afventer (#9309)'), [9309]);
  assert.deepEqual(waitingTargets('Venter på (#12, #13) før push'), [12, 13]);
  assert.deepEqual(waitingTargets('Afventer #9309 (se også #42)'), [9309]);
  assert.deepEqual(waitingTargets('Afventer review (se #44)'), []);
});

test('overskrift: duplicate og manglende state_reason er ikke "løst"', () => {
  const mention = { excerpt: 'x' };
  const issue = { number: 5, closed_at: at(10) };
  for (const state_reason of ['duplicate', null, undefined, 'not_planned']) {
    assert.match(notifyBody({ target: { ...issue, state_reason }, mention, mode: 'merged' }), /^\*\*Blokeringen er lukket, ikke løst:\*\*/, String(state_reason));
  }
  assert.match(notifyBody({ target: { ...issue, state_reason: 'completed' }, mention, mode: 'merged' }), /^\*\*Blokering løst:\*\*/);
});
