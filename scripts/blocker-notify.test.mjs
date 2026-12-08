import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marker, notifiedTargets, notifyBody, shouldNotify, waitingTargets } from './lib/blocker-notify.mjs';
import { parseArgs, summaryMarkdown } from './blocker-notify.mjs';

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

test('merged: besked naar et aabent spor venter paa target', () => {
  const v = shouldNotify({ source: src([c(9, 'Afventer #9309')]), target, mode: 'merged' });
  assert.equal(v.notify, true);
  assert.match(v.mention.excerpt, /#9309/);
});

test('merged: ingen besked uden venteomtale, ved lukket kilde eller allerede besked', () => {
  assert.equal(shouldNotify({ source: src([c(9, 'Refs #9309')]), target }).notify, false);
  assert.equal(shouldNotify({ source: src([c(9, 'Afventer #9309')], { state: 'closed' }), target }).notify, false);
  const done = src([c(9, 'Afventer #9309'), c(10, `x ${marker(9309)}`, 'github-actions[bot]', 'Bot')]);
  assert.equal(shouldNotify({ source: done, target }).notify, false);
  assert.equal(shouldNotify({ source: src([c(9, 'Afventer #9309')]), target: { ...target, closed_at: null } }).notify, false);
});

test('sweep: kun over 1 time og kun naar ingen har skrevet siden', () => {
  const s = src([c(9, 'Afventer #9309')]);
  assert.equal(shouldNotify({ source: s, target, mode: 'sweep', now: new Date(at(10.5)) }).notify, false);
  const v = shouldNotify({ source: s, target, mode: 'sweep', now: new Date(at(13)) });
  assert.equal(v.notify, true);
  assert.equal(v.waitedMs, 3 * 36e5);
  const acted = src([c(9, 'Afventer #9309'), c(11, 'Fortsætter nu')]);
  assert.equal(shouldNotify({ source: acted, target, mode: 'sweep', now: new Date(at(13)) }).notify, false);
});

test('sweep: ny venteomtale EFTER target lukkede taeller fra omtalen', () => {
  const s = src([c(12, 'Afventer stadig #9309')]);
  assert.equal(shouldNotify({ source: s, target, mode: 'sweep', now: new Date(at(12.5)) }).notify, false);
  assert.equal(shouldNotify({ source: s, target, mode: 'sweep', now: new Date(at(13.5)) }).notify, true);
});

test('sweep: omtaler aeldre end vinduet er historik', () => {
  const s = src([c(9, 'Afventer #9309')]);
  const now = new Date(Date.UTC(2026, 11, 12, 9));
  assert.equal(shouldNotify({ source: s, target, mode: 'sweep', now }).notify, false);
  assert.equal(shouldNotify({ source: s, target, mode: 'sweep', now, maxMentionAgeMs: 7 * 864e5 }).notify, true);
});

test('bot-kommentarer taeller hverken som omtale eller som handling', () => {
  const s = src([c(9, 'Afventer #9309'), c(11, 'CI groen', 'vercel[bot]', 'Bot')]);
  assert.equal(shouldNotify({ source: s, target, mode: 'sweep', now: new Date(at(13)) }).notify, true);
  const onlyBot = src([c(9, 'Afventer #9309', 'x[bot]', 'Bot')]);
  assert.equal(shouldNotify({ source: onlyBot, target }).notify, false);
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
  const v = shouldNotify({ source: src([c(9, 'afventer #9309 fra @someone')]), target });
  assert.equal(v.notify, true);
  assert.ok(!/@someone/.test(v.mention.excerpt), 'citatet pinger ikke');
  const old = src([c(9, 'afventer #9309')]);
  const now = new Date(Date.UTC(2027, 1, 1));
  assert.equal(shouldNotify({ source: old, target, now }).notify, false, 'over 30 dage gammel omtale');
});
