import test from 'node:test';
import assert from 'node:assert/strict';
import { SALARY_RATE_PRODUCTION } from '../lib/economyConstants.js';
import {
  fetchAllPages,
  findOrphanIssues,
  findSalaryIssues,
  findSquadSizeIssues,
  PRODUCTION_VALUE_RUNAWAY,
  SALARY_RUNAWAY_CEILING,
} from './driftMonitorChecks.js';

test('#9289: loftet følger løn-formlen (0,35 × produktionsværdi), ikke det gamle G4-loft', () => {
  assert.equal(SALARY_RUNAWAY_CEILING, Math.round(SALARY_RATE_PRODUCTION * PRODUCTION_VALUE_RUNAWAY));
  // En høj, men realistisk produktionsværdi (syntetisk) skal kunne signeres uden alarm.
  assert.ok(SALARY_RUNAWAY_CEILING >= Math.round(SALARY_RATE_PRODUCTION * 1_500_000));
});

test('#9289: korrekt signeret top-rytter (løn = sats × produktionsværdi) giver ingen alarm', () => {
  const salary = Math.round(SALARY_RATE_PRODUCTION * 1_000_000);
  assert.equal(salary, 350_000);
  assert.deepEqual(findSalaryIssues([{ id: 'a', firstname: 'A', lastname: 'B', salary }]), []);
});

test('runaway og manglende løn flagges stadig', () => {
  const issues = findSalaryIssues([
    { id: 'x', firstname: 'X', lastname: 'Y', salary: SALARY_RUNAWAY_CEILING + 1 },
    { id: 'n', firstname: 'N', lastname: 'U', salary: null },
    { id: 'ok', firstname: 'O', lastname: 'K', salary: SALARY_RUNAWAY_CEILING },
  ]);
  assert.equal(issues.length, 2);
  assert.match(issues[0], /runaway-loft/);
  assert.match(issues[1], /salary=null/);
});

function fakeQuery(rows, { failAt, serverMaxRows = Infinity } = {}) {
  const calls = [];
  const build = () => ({
    range(from, to) {
      calls.push([from, to]);
      if (failAt === from) return Promise.resolve({ data: null, error: { message: 'boom' } });
      const end = Math.min(to + 1, from + serverMaxRows);
      return Promise.resolve({ data: rows.slice(from, end), error: null });
    },
  });
  return { build, calls };
}

test('#9289: fetchAllPages henter forbi 1.000-loftet', async () => {
  const rows = Array.from({ length: 2501 }, (_, i) => ({ id: i }));
  const q = fakeQuery(rows);
  const got = await fetchAllPages(q.build);
  assert.equal(got.length, 2501);
  assert.deepEqual(q.calls, [[0, 999], [1000, 1999], [2000, 2999], [2501, 3500]]);
});

test('fetchAllPages stopper ved en fuld sidste side + tom side', async () => {
  const q = fakeQuery(Array.from({ length: 2000 }, (_, i) => ({ id: i })));
  assert.equal((await fetchAllPages(q.build)).length, 2000);
  assert.equal(q.calls.length, 3);
});

test('fetchAllPages springer intet over, hvis serverens max-rows er lavere end siden', async () => {
  const q = fakeQuery(Array.from({ length: 1200 }, (_, i) => ({ id: i })), { serverMaxRows: 500 });
  const got = await fetchAllPages(q.build);
  assert.deepEqual(got.map((r) => r.id), Array.from({ length: 1200 }, (_, i) => i));
});

test('fetchAllPages: tom tabel giver tom liste efter ét kald', async () => {
  const q = fakeQuery([]);
  assert.deepEqual(await fetchAllPages(q.build), []);
  assert.equal(q.calls.length, 1);
});

test('fetchAllPages kaster ved over maxPages i stedet for at afkorte', async () => {
  const q = fakeQuery(Array.from({ length: 50 }, (_, i) => ({ id: i })));
  await assert.rejects(fetchAllPages(q.build, { pageSize: 10, maxPages: 3 }), /over 3 sider/);
});

test('fetchAllPages kaster ved select-fejl (larmer i stedet for nul fund, #3695)', async () => {
  const q = fakeQuery(Array.from({ length: 1500 }, (_, i) => ({ id: i })), { failAt: 1000 });
  await assert.rejects(fetchAllPages(q.build), /boom/);
});

test('forældreløse ryttere findes mod den fulde holdliste', () => {
  const issues = findOrphanIssues(
    [{ id: 'r1', team_id: 't1' }, { id: 'r2', team_id: 'gone', firstname: 'G', lastname: 'O' }],
    ['t1'],
  );
  assert.deepEqual(issues, ['Orphan Rider: G O (r2) points to non-existent team gone']);
});

const squadOf = (teamId, squad, n, extra = {}) =>
  Array.from({ length: n }, () => ({ team_id: teamId, squad, is_retired: false, ...extra }));

test('#9289: præcis 30 pr. trup og 60 i klubben er lovligt, og der er intet minimum', () => {
  const riders = [...squadOf('a', 'senior', 30), ...squadOf('a', 'u23', 30)];
  assert.deepEqual(findSquadSizeIssues([{ id: 'a' }, { id: 'tom' }], riders), []);
});

test('#9289: 31 i hver trup og 61 i klubben giver alarm', () => {
  for (const squad of ['senior', 'u23', 'junior']) {
    const issues = findSquadSizeIssues([{ id: 'a' }], squadOf('a', squad, 31));
    assert.equal(issues.length, 1);
    assert.match(issues[0], new RegExp(`31 ryttere i ${squad} \\(maks 30\\)`));
  }
  const club = [...squadOf('b', 'senior', 25), ...squadOf('b', 'u23', 20), ...squadOf('b', 'junior', 16)];
  const issues = findSquadSizeIssues([{ id: 'b' }], club);
  assert.equal(issues.length, 1);
  assert.match(issues[0], /61 ryttere i klubben \(maks 60\)/);
});

test('#9289: squad=null er senior; pensionerede og hold uden for listen tælles ikke', () => {
  const riders = [
    ...squadOf('a', null, 31),
    ...squadOf('b', 'senior', 30),
    ...squadOf('b', 'senior', 5, { is_retired: true }),
    ...squadOf('parkeret', 'senior', 40),
  ];
  const issues = findSquadSizeIssues([{ id: 'a' }, { id: 'b' }], riders);
  assert.equal(issues.length, 1);
  assert.match(issues[0], /Team a har 31 ryttere i senior/);
});

test('#9289: et udskudt holdskift tæller hos køberen, ikke hos sælgeren', () => {
  const teams = [{ id: 'koeber' }, { id: 'saelger' }];
  const onTheWay = squadOf('saelger', 'senior', 1, { pending_team_id: 'koeber' });
  // Sælgeren har 30 + en solgt rytter, der kører sit løb færdigt: lovligt.
  assert.deepEqual(findSquadSizeIssues(teams, [...squadOf('saelger', 'senior', 30), ...onTheWay]), []);
  // Køberen har 30 og får én til: over loftet.
  const issues = findSquadSizeIssues(teams, [...squadOf('koeber', 'senior', 30), ...onTheWay]);
  assert.equal(issues.length, 1);
  assert.match(issues[0], /Team koeber har 31 ryttere i senior/);
});

test('#9289: automatisk oprykkede ryttere giver ikke alarm, men andre over 30 gør', () => {
  const teams = [{ id: 'a' }];
  const promoted = ['p1', 'p2'].map((id) => ({ id, team_id: 'a', squad: 'senior', is_retired: false }));
  const promotions = promoted.map(({ id }) => ({ rider_id: id, team_id: 'a', to_squad: 'senior' }));
  const riders = [...squadOf('a', 'senior', 30), ...promoted];
  assert.deepEqual(findSquadSizeIssues(teams, riders, promotions), []);
  // Uden oprykningen er 32 et brud, og én ekstra købt rytter er det også.
  assert.equal(findSquadSizeIssues(teams, riders).length, 1);
  assert.match(findSquadSizeIssues(teams, [...riders, ...squadOf('a', 'senior', 1)], promotions)[0], /33 ryttere i senior/);
  // En oprykning til et andet hold eller en anden trup tæller ikke.
  const elsewhere = promotions.map((p) => ({ ...p, team_id: 'b' }));
  const otherSquad = promotions.map((p) => ({ ...p, to_squad: 'u23' }));
  assert.equal(findSquadSizeIssues(teams, riders, elsewhere).length, 1);
  assert.equal(findSquadSizeIssues(teams, riders, otherSquad).length, 1);
});

test('#9289: oprykkede ryttere løfter ikke klubbens loft på 60', () => {
  const promoted = { id: 'p1', team_id: 'a', squad: 'u23', is_retired: false };
  const riders = [...squadOf('a', 'senior', 30), ...squadOf('a', 'u23', 30), promoted];
  const issues = findSquadSizeIssues([{ id: 'a' }], riders, [{ rider_id: 'p1', team_id: 'a', to_squad: 'u23' }]);
  assert.deepEqual(issues, ['Squad Limit Violation: Team a har 61 ryttere i klubben (maks 60)']);
});
