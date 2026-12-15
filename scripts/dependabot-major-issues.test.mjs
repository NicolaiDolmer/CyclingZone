// scripts/dependabot-major-issues.test.mjs
// Parsing + idempotens for dependabot-major-issues.mjs (#9374). Ingen netvaerk.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  majorOf,
  issueTitle,
  parseNpmOutdated,
  lockVersionsFrom,
  parseActionsUses,
  actionMajors,
  syncIssues,
} from './dependabot-major-issues.mjs';

test('majorOf laeser major fra versioner og tags', () => {
  assert.equal(majorOf('4.18.2'), 4);
  assert.equal(majorOf('v7'), 7);
  assert.equal(majorOf('v7.2.0'), 7);
  assert.equal(majorOf('MISSING'), null);
  assert.equal(majorOf(undefined), null);
});

test('issueTitle har det aftalte format', () => {
  assert.equal(issueTitle('vite', '7', '8'), '[deps] vite 7 -> 8 (major, dagsession)');
});

test('parseNpmOutdated: kun hoejere major, current falder tilbage til lockfilen', () => {
  const json = JSON.stringify({
    vite: { current: '7.1.0', wanted: '7.3.0', latest: '8.0.1' },
    react: { current: '19.0.0', wanted: '19.2.0', latest: '19.2.0' },
    zod: { current: 'MISSING', wanted: '3.25.0', latest: '4.1.0' },
    '@scope/pkg': [{ current: '1.2.0', latest: '2.0.0' }],
    unknown: { wanted: '1.0.0', latest: '2.0.0' },
  });
  const out = parseNpmOutdated(json, { zod: '3.24.0' });
  assert.deepEqual(out, [
    { name: '@scope/pkg', from: '1', to: '2' },
    { name: 'vite', from: '7', to: '8' },
    { name: 'zod', from: '3', to: '4' },
  ]);
});

test('parseNpmOutdated: tomt output = ingen majors', () => {
  assert.deepEqual(parseNpmOutdated('', {}), []);
  assert.deepEqual(parseNpmOutdated('{}', {}), []);
});

test('lockVersionsFrom henter kun top-level node_modules-pakker', () => {
  const lock = JSON.stringify({
    packages: {
      '': { name: 'x' },
      'node_modules/vite': { version: '7.1.0' },
      'node_modules/@scope/pkg': { version: '1.2.0' },
      'node_modules/vite/node_modules/esbuild': { version: '0.1.0' },
    },
  });
  assert.deepEqual(lockVersionsFrom(lock), { vite: '7.1.0', '@scope/pkg': '1.2.0' });
});

test('parseActionsUses: sha + versionskommentar, tag-ref, lokale springes over', () => {
  const src = [
    '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7',
    '        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
    '      - uses: peter-evans/create-pull-request@v6',
    '      - uses: ./.github/actions/local',
    '      - uses: docker://alpine:3',
    '      - uses: actions/checkout@abcdef # v6',
  ].join('\n');
  assert.deepEqual(parseActionsUses(src), [
    { repo: 'actions/checkout', major: 6 },
    { repo: 'actions/setup-node', major: 7 },
    { repo: 'peter-evans/create-pull-request', major: 6 },
  ]);
});

test('actionMajors: kun hvor seneste release har hoejere major', () => {
  const uses = [
    { repo: 'a/one', major: 4 },
    { repo: 'a/two', major: 5 },
    { repo: 'a/three', major: 1 },
  ];
  const tags = { 'a/one': 'v5.0.1', 'a/two': 'v5.3.0', 'a/three': null };
  assert.deepEqual(actionMajors(uses, (r) => tags[r]), [{ name: 'a/one', from: '4', to: '5' }]);
});

test('syncIssues er idempotent: eksisterende titel giver ingen ny oprettelse', () => {
  const existing = new Set([issueTitle('vite', '7', '8')]);
  const createdTitles = [];
  const io = {
    openIssueExists: (t) => existing.has(t),
    createIssue: (t) => {
      createdTitles.push(t);
      existing.add(t);
    },
  };
  const majors = [
    { name: 'vite', from: '7', to: '8' },
    { name: 'zod', from: '3', to: '4' },
    { name: 'zod', from: '3', to: '4' },
  ];
  const first = syncIssues(majors, io);
  assert.deepEqual(createdTitles, [issueTitle('zod', '3', '4')]);
  assert.equal(first.skipped.length, 1);
  // Anden koersel: alt findes nu.
  const second = syncIssues(majors, io);
  assert.equal(second.created.length, 0);
  assert.equal(createdTitles.length, 1);
});

test('syncIssues --dry-run opretter intet', () => {
  let calls = 0;
  const r = syncIssues([{ name: 'x', from: '1', to: '2' }], {
    dryRun: true,
    openIssueExists: () => false,
    createIssue: () => {
      calls++;
    },
  });
  assert.equal(calls, 0);
  assert.equal(r.created.length, 1);
});

test('syncIssues grupperer pr. pakke + maal-major og lister alle manifester', () => {
  const bodies = [];
  syncIssues(
    [
      { name: 'eslint', from: '10', to: '11', source: 'backend/package.json' },
      { name: 'eslint', from: '10', to: '11', source: 'frontend/package.json' },
      { name: 'eslint', from: '9', to: '11', source: 'marketing/package.json' },
    ],
    { openIssueExists: () => false, createIssue: (t, b) => bodies.push([t, b]) }
  );
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0][0], '[deps] eslint 9 -> 11 (major, dagsession)');
  assert.match(bodies[0][1], /backend\/package\.json/);
  assert.match(bodies[0][1], /marketing\/package\.json/);
});
