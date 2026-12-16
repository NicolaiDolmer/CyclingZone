// scripts/dependabot-major-issues.test.mjs
// Parsing, sikkerhedsfund, idempotens og advarsler for dependabot-major-issues.mjs
// (#9374). Ingen netvaerk: alle gh/npm-svar er inline fixtures.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  majorOf,
  issueTitle,
  securityIssueTitle,
  issueKey,
  advisoryKey,
  markerFor,
  existingKeysFrom,
  parseNpmOutdated,
  parseNpmAudit,
  lockVersionsFrom,
  parseActionsUses,
  actionMajors,
  syncIssues,
  issueBody,
  securityIssueBody,
  buildSummary,
  errorSummary,
  SECURITY_LABELS,
  BOT_LOGINS,
} from './dependabot-major-issues.mjs';

// Fixture i npm audit --json-format (auditReportVersion 2). Pakkenavne er fiktive.
const AUDIT_FIXTURE = JSON.stringify({
  auditReportVersion: 2,
  vulnerabilities: {
    'build-kit': {
      name: 'build-kit',
      severity: 'high',
      isDirect: true,
      via: ['deep-parser', 'tiny-glob'],
      effects: [],
      range: '1.0.0 - 4.9.9',
      nodes: ['node_modules/build-kit'],
      fixAvailable: { name: 'build-kit', version: '5.0.2', isSemVerMajor: true },
    },
    'deep-parser': {
      name: 'deep-parser',
      severity: 'high',
      isDirect: false,
      via: [
        {
          source: 1111111,
          name: 'deep-parser',
          dependency: 'deep-parser',
          title: 'Prototype pollution',
          url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc',
          severity: 'high',
          range: '<2.0.0',
        },
      ],
      effects: ['build-kit'],
      range: '<2.0.0',
      nodes: ['node_modules/deep-parser'],
      fixAvailable: { name: 'build-kit', version: '5.0.2', isSemVerMajor: true },
    },
    'tiny-glob': {
      name: 'tiny-glob',
      severity: 'moderate',
      isDirect: false,
      via: [
        {
          source: 2222222,
          name: 'tiny-glob',
          title: 'ReDoS',
          url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff',
          severity: 'moderate',
        },
      ],
      effects: ['build-kit'],
      range: '<1.2.0',
      nodes: ['node_modules/tiny-glob'],
      fixAvailable: { name: 'build-kit', version: '5.0.2', isSemVerMajor: true },
    },
    'og-image': {
      name: 'og-image',
      severity: 'moderate',
      isDirect: true,
      via: [{ source: 3333333, name: 'og-image', url: 'https://github.com/advisories/GHSA-gggg-hhhh-iiii', severity: 'moderate' }],
      effects: [],
      range: '<1.0.3',
      nodes: ['node_modules/og-image'],
      fixAvailable: { name: 'og-image', version: '1.0.3', isSemVerMajor: false },
    },
    'no-fix': {
      name: 'no-fix',
      severity: 'critical',
      isDirect: true,
      via: [{ source: 4444444, name: 'no-fix', severity: 'critical' }],
      effects: [],
      range: '*',
      nodes: ['node_modules/no-fix'],
      fixAvailable: false,
    },
  },
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 2, high: 2, critical: 1, total: 5 } },
});

test('majorOf laeser major fra versioner og tags', () => {
  assert.equal(majorOf('4.18.2'), 4);
  assert.equal(majorOf('v7'), 7);
  assert.equal(majorOf('v7.2.0'), 7);
  assert.equal(majorOf('MISSING'), null);
  assert.equal(majorOf(undefined), null);
});

test('issueTitle og securityIssueTitle har de aftalte formater', () => {
  assert.equal(issueTitle('vite', '7', '8'), '[deps] vite 7 -> 8 (major, dagsession)');
  assert.equal(securityIssueTitle('build-kit', '5'), '[deps][security] build-kit -> 5 (major kræves for sikkerhedsrettelse)');
});

test('issueKey er pakke + maal-major og markoeren er en skjult HTML-kommentar', () => {
  assert.equal(issueKey('major', 'vite', '8'), 'dependabot-major:vite@8');
  assert.equal(issueKey('security', '@scope/pkg', '3'), 'dependabot-major-security:@scope/pkg@3');
  assert.equal(markerFor('dependabot-major:vite@8'), '<!-- dependabot-major:vite@8 -->');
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

test('parseNpmAudit: kun isSemVerMajor, grupperet pr. fix-pakke + maal-major med advisories', () => {
  const out = parseNpmAudit(AUDIT_FIXTURE);
  assert.equal(out.length, 1);
  const [f] = out;
  assert.equal(f.name, 'build-kit');
  assert.equal(f.to, '5');
  assert.equal(f.severity, 'high');
  assert.deepEqual(
    f.advisories.map((a) => [a.id, a.severity, a.pkg]),
    [
      ['GHSA-aaaa-bbbb-cccc', 'high', 'deep-parser'],
      ['GHSA-dddd-eeee-ffff', 'moderate', 'tiny-glob'],
    ]
  );
});

test('parseNpmAudit: intet fund, tomt output og npm-fejl', () => {
  assert.deepEqual(parseNpmAudit(''), []);
  assert.deepEqual(parseNpmAudit(JSON.stringify({ auditReportVersion: 2, vulnerabilities: {} })), []);
  assert.throws(() => parseNpmAudit(JSON.stringify({ error: { code: 'ENOAUDIT', summary: 'registry nede' } })), /registry nede/);
});

test('parseNpmAudit: advisory uden GHSA-url faar npm-kilde-id', () => {
  const json = JSON.stringify({
    vulnerabilities: {
      a: { severity: 'low', via: [{ source: 99, name: 'a', severity: 'low' }], fixAvailable: { name: 'a', version: '3.0.0', isSemVerMajor: true } },
    },
  });
  assert.deepEqual(parseNpmAudit(json)[0].advisories, [{ id: 'npm-99', severity: 'low', pkg: 'a' }]);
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
  ];
  const tags = { 'a/one': 'v5.0.1', 'a/two': 'v5.3.0' };
  const r = actionMajors(uses, (repo) => tags[repo]);
  assert.deepEqual(r.majors, [{ name: 'a/one', from: '4', to: '5' }]);
  assert.deepEqual(r.warnings, []);
});

test('actionMajors: gh api-fejl og ubrugeligt tag bliver advarsler, ikke tavse', () => {
  const uses = [
    { repo: 'a/fails', major: 1 },
    { repo: 'a/empty', major: 2 },
    { repo: 'a/ok', major: 3 },
  ];
  const latestTag = (repo) => {
    if (repo === 'a/fails') {
      const err = new Error('Command failed: gh api repos/a/fails/releases/latest');
      // @ts-ignore - execFileSync-fejl har stderr
      err.stderr = 'gh: Not Found (HTTP 404)\n';
      throw err;
    }
    if (repo === 'a/empty') return '';
    return 'v4.0.0';
  };
  const r = actionMajors(uses, latestTag);
  assert.deepEqual(r.majors, [{ name: 'a/ok', from: '3', to: '4' }]);
  assert.equal(r.warnings.length, 2);
  assert.match(r.warnings[0], /^a\/fails: .*HTTP 404/);
  assert.match(r.warnings[1], /^a\/empty: /);
});

test('errorSummary foretraekker foerste stderr-linje og afkorter', () => {
  assert.equal(errorSummary({ stderr: '\n  boom\nmere', message: 'x' }), 'boom');
  assert.equal(errorSummary(new Error('kun message')), 'kun message');
  assert.equal(errorSummary({ stderr: 'x'.repeat(500) }).length, 200);
});

test('existingKeysFrom: markoer i body (aabne og lukkede), titel kun som fallback', () => {
  const issues = [
    // Markoer findes, titel har en anden fra-major: noeglen er stadig vite@8.
    { title: '[deps] vite 6 -> 8 (major, dagsession)', body: `tekst\n${markerFor('dependabot-major:vite@8')}`, state: 'CLOSED' },
    { title: 'omdoebt af ejeren', body: markerFor('dependabot-major-security:build-kit@5'), state: 'OPEN' },
    // Gammelt issue uden markoer: titlen giver noeglen.
    { title: '[deps] zod 3 -> 4 (major, dagsession)', body: 'ingen markoer' },
    { title: 'helt andet issue', body: 'nævner dependabot-major i fritekst' },
    { title: undefined, body: undefined },
  ];
  assert.deepEqual(
    [...existingKeysFrom(issues)].sort(),
    ['dependabot-major-security:build-kit@5', 'dependabot-major:vite@8', 'dependabot-major:zod@4'].sort()
  );
});

test('existingKeysFrom: kun betroede forfattere taeller (offentligt repo)', () => {
  const warnings = [];
  const issues = [
    { number: 1, author: { login: 'app/github-actions', is_bot: true }, title: 'x', body: markerFor('dependabot-major:vite@8') },
    { number: 2, author: { login: 'RepoOwner' }, title: '[deps] zod 3 -> 4 (major, dagsession)', body: '' },
    // Fremmed bruger forsoeger at undertrykke et sikkerheds-issue med en falsk markoer.
    { number: 3, author: { login: 'stranger' }, title: 'hej', body: markerFor('dependabot-major-security:build-kit@5') },
    { number: 4, author: { login: 'stranger' }, title: 'almindeligt issue', body: 'ingen noegle' },
    { number: 5, title: 'uden forfatter', body: markerFor('dependabot-major:react@20') },
  ];
  const keys = existingKeysFrom(issues, { trustedLogins: [...BOT_LOGINS, 'repoowner'], warnings });
  assert.deepEqual([...keys].sort(), ['dependabot-major:vite@8', 'dependabot-major:zod@4']);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /^#3 .*stranger/);
  assert.match(warnings[1], /^#5 .*ukendt/);

  // Det falske issue maa ikke undertrykke det rigtige sikkerheds-issue.
  const created = [];
  syncIssues([], { existingKeys: keys, createIssue: (t) => created.push(t) }, parseNpmAudit(AUDIT_FIXTURE));
  assert.deepEqual(created, [securityIssueTitle('build-kit', '5')]);
});

test('syncIssues: noegle er pakke + maal-major, ikke fra-major', () => {
  const created = [];
  const io = {
    existingKeys: existingKeysFrom([{ title: '[deps] vite 7 -> 8 (major, dagsession)', body: markerFor(issueKey('major', 'vite', '8')) }]),
    createIssue: (t) => created.push(t),
  };
  // Ny koersel ser fra-major 6 (fx en anden manifest): samme maal-major = intet nyt issue.
  const r = syncIssues([{ name: 'vite', from: '6', to: '8' }], io);
  assert.deepEqual(created, []);
  assert.equal(r.skipped.length, 1);
  // Ny maal-major = nyt issue.
  syncIssues([{ name: 'vite', from: '8', to: '9' }], io);
  assert.deepEqual(created, [issueTitle('vite', '8', '9')]);
});

test('syncIssues er idempotent paa tvaers af koersler via markoeren i den oprettede body', () => {
  /** @type {Array<{title: string, body: string, labels: string[]}>} */
  const store = [];
  const runOnce = (majors, security) =>
    syncIssues(
      majors,
      {
        existingKeys: existingKeysFrom(store),
        createIssue: (title, body, labels) => store.push({ title, body, labels }),
      },
      security
    );
  const majors = [
    { name: 'vite', from: '7', to: '8' },
    { name: 'zod', from: '3', to: '4' },
    { name: 'zod', from: '3', to: '4' },
  ];
  const security = parseNpmAudit(AUDIT_FIXTURE).map((s) => ({ ...s, source: 'frontend/package.json' }));
  const first = runOnce(majors, security);
  assert.equal(first.created.length, 3);
  // Ejeren lukker/omdoeber issues: markoeren i body bevarer noeglen.
  for (const i of store) i.title = `omdoebt: ${i.title}`;
  const second = runOnce(majors, security);
  assert.equal(second.created.length, 0);
  assert.equal(second.skipped.length, 3);
  assert.equal(store.length, 3);
});

test('syncIssues: sikkerhedsfund faar priority:high, advisories i body og daekker den almindelige major', () => {
  const store = [];
  const security = [
    ...parseNpmAudit(AUDIT_FIXTURE).map((s) => ({ ...s, source: 'frontend/package.json' })),
    ...parseNpmAudit(AUDIT_FIXTURE).map((s) => ({ ...s, source: 'backend/package.json' })),
  ];
  const r = syncIssues(
    [{ name: 'build-kit', from: '4', to: '5', source: 'frontend/package.json' }],
    { existingKeys: new Set(), createIssue: (title, body, labels) => store.push({ title, body, labels }) },
    security
  );
  assert.deepEqual(r.created, [securityIssueTitle('build-kit', '5')]);
  assert.equal(store.length, 1);
  assert.deepEqual(store[0].labels, SECURITY_LABELS);
  assert.deepEqual(SECURITY_LABELS, ['dependencies', 'priority:high']);
  const body = store[0].body;
  assert.match(body, /GHSA-aaaa-bbbb-cccc/);
  assert.match(body, /GHSA-dddd-eeee-ffff/);
  assert.match(body, /\*\*high\*\*/);
  assert.match(body, /frontend\/package\.json/);
  assert.match(body, /backend\/package\.json/);
  assert.ok(body.includes(markerFor('dependabot-major-security:build-kit@5')));
});

test('syncIssues: almindelig major-issue findes allerede, sikkerhedsfund opretter stadig sit eget', () => {
  const store = [];
  syncIssues(
    [],
    {
      existingKeys: new Set([issueKey('major', 'build-kit', '5')]),
      createIssue: (title, body, labels) => store.push({ title, labels }),
    },
    parseNpmAudit(AUDIT_FIXTURE)
  );
  assert.deepEqual(store.map((s) => s.title), [securityIssueTitle('build-kit', '5')]);
});

test('syncIssues: ny advisory med samme rettelse giver nyt issue, ogsaa naar det gamle er lukket', () => {
  const store = [];
  const sync = (security) =>
    syncIssues([], { existingKeys: existingKeysFrom(store), createIssue: (title, body) => store.push({ title, body }) }, security);
  const adv = (id) => ({ id, severity: 'critical', pkg: 'next' });
  const next = (...ids) => [{ name: 'next', to: '17', severity: 'critical', advisories: ids.map(adv) }];

  assert.equal(sync(next('GHSA-aaaa-aaaa-aaaa')).created.length, 1);
  assert.equal(sync(next('GHSA-aaaa-aaaa-aaaa')).created.length, 0, 'samme advisory = intet nyt issue');
  assert.equal(sync(next('GHSA-aaaa-aaaa-aaaa', 'GHSA-bbbb-bbbb-bbbb')).created.length, 1);
  assert.match(store[1].body, /GHSA-bbbb-bbbb-bbbb/);
  assert.doesNotMatch(store[1].body, /GHSA-aaaa-aaaa-aaaa/, 'kun den nye advisory staar i opfoelgningen');
  assert.match(store[1].body, /nye siden da/);
  assert.equal(sync(next('GHSA-aaaa-aaaa-aaaa', 'GHSA-bbbb-bbbb-bbbb')).created.length, 0);
  assert.ok(existingKeysFrom(store).has(advisoryKey('next', '17', 'GHSA-bbbb-bbbb-bbbb')));
});

test('parseNpmAudit: ingen rettelse og nedgradering bliver advarsler, ikke tavse eller "major kraeves"', () => {
  const warnings = [];
  const vulnerabilities = {
    laast: { severity: 'critical', via: [{ source: 7, name: 'laast', severity: 'critical' }], fixAvailable: false },
    next: { severity: 'high', via: [{ source: 8, name: 'next', severity: 'high' }], fixAvailable: { name: 'next', version: '9.3.3', isSemVerMajor: true } },
  };
  const out = parseNpmAudit(JSON.stringify({ vulnerabilities }), { lockVersions: { next: '16.1.0' }, warnings, source: 'marketing/package.json' });
  assert.deepEqual(out, []);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /marketing\/package\.json: laast er saarbar \(critical: npm-7\), men npm har ingen rettelse/);
  assert.match(warnings[1], /nedgradering \(next 16\.1\.0 -> 9\.3\.3\)/);
});

test('parseNpmAudit: 0.x-spring er en rettelse, og en rettelse uden for en laast version giver en advarsel', () => {
  const warnings = [];
  const vuln = (name, version, isSemVerMajor) => ({ severity: 'high', via: [{ source: 5, name, severity: 'high' }], fixAvailable: { name, version, isSemVerMajor } });
  const vulnerabilities = { ssr: vuln('ssr', '0.13.0', true), og: vuln('og', '1.0.3', false), next: vuln('next', '16.0.9', true), ok: { severity: 'low', via: [], fixAvailable: true } };
  const out = parseNpmAudit(JSON.stringify({ vulnerabilities }), { lockVersions: { ssr: '0.12.7', og: '1.0.1', next: '16.1.0' }, warnings });
  assert.deepEqual(out.map((f) => [f.name, f.to]), [['ssr', '0.13']]);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /og 1\.0\.3 ligger uden for den laaste version/);
  assert.match(warnings[1], /nedgradering/);
  // Noeglen overlever en tur gennem issue-body, saa naeste uge ikke giver en dublet.
  const store = [];
  const sync = () => syncIssues([], { existingKeys: existingKeysFrom(store), createIssue: (title, body) => store.push({ title, body }) }, out);
  assert.equal(sync().created.length, 1);
  assert.equal(sync().created.length, 0);
});

test('parseActionsUses: SHA uden versionskommentar giver en advarsel', () => {
  const warnings = [];
  assert.deepEqual(parseActionsUses(`  - uses: a/b@${'1'.repeat(40)}\n  - uses: c/d@v4`, warnings), [{ repo: 'c/d', major: 4 }]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /ingen versionskommentar/);
});

test('syncIssues --dry-run opretter intet', () => {
  let calls = 0;
  const r = syncIssues(
    [{ name: 'x', from: '1', to: '2' }],
    {
      dryRun: true,
      existingKeys: new Set(),
      createIssue: () => {
        calls++;
      },
    },
    parseNpmAudit(AUDIT_FIXTURE)
  );
  assert.equal(calls, 0);
  assert.equal(r.created.length, 2);
});

test('syncIssues grupperer pr. pakke + maal-major og lister alle manifester', () => {
  const bodies = [];
  syncIssues(
    [
      { name: 'eslint', from: '10', to: '11', source: 'backend/package.json' },
      { name: 'eslint', from: '10', to: '11', source: 'frontend/package.json' },
      { name: 'eslint', from: '9', to: '11', source: 'marketing/package.json' },
    ],
    { existingKeys: new Set(), createIssue: (t, b, l) => bodies.push([t, b, l]) }
  );
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0][0], '[deps] eslint 9 -> 11 (major, dagsession)');
  assert.match(bodies[0][1], /backend\/package\.json/);
  assert.match(bodies[0][1], /marketing\/package\.json/);
  assert.ok(bodies[0][1].includes(markerFor('dependabot-major:eslint@11')));
  assert.deepEqual(bodies[0][2], ['dependencies']);
});

test('issue-bodies indeholder ingen tokens/env og ender med markoeren', () => {
  const b1 = issueBody({ name: 'vite', from: '7', to: '8', source: 'frontend/package.json' });
  const b2 = securityIssueBody({ ...parseNpmAudit(AUDIT_FIXTURE)[0], source: 'frontend/package.json' });
  for (const b of [b1, b2]) {
    assert.doesNotMatch(b, /GITHUB_TOKEN|GH_TOKEN|ghp_|Bearer/);
    assert.match(b.trim().split('\n').at(-1), /^<!-- dependabot-major(-security)?:\S+@\d+ -->$/);
  }
});

test('buildSummary viser advarsler og Actions-forbehold', () => {
  const md = buildSummary({
    majorsFound: 2,
    securityFound: 1,
    created: ['[deps] vite 7 -> 8 (major, dagsession)'],
    skipped: [],
    warnings: ['a/fails: releases/latest kunne ikke hentes (HTTP 404); major-tjek sprunget over.'],
  });
  assert.match(md, /### Advarsler \(1\)/);
  assert.match(md, /a\/fails: releases\/latest kunne ikke hentes/);
  assert.match(md, /Sikkerhedsfund der kraever major: 1/);
  assert.match(md, /GitHub Actions daekkes ikke af npm audit/);
  assert.doesNotMatch(buildSummary({ majorsFound: 0, securityFound: 0, created: [], skipped: [], warnings: [] }), /Advarsler/);
});
