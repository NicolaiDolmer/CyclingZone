// scripts/lint-pagination-guard.test.mjs
// Tests for the PostgREST silent-1000-row-cap forward-guard. Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  scan, stripCommentsKeepStrings, DENY_TABLES, SMALL_TABLE_EXCEPTIONS, compareAgainstBaseline,
  countLegacyHelperCalls, compareHelperBaseline, isHelperCountedFile,
} from './lint-pagination-guard.mjs';

test('flags a naive unpaginated select against a deny-listed table (synthetic #3315 shape)', () => {
  const src = `const { data, error } = await supabase
    .from("race_results")
    .select("id, points, rider_id")
    .eq("race_id", race.id);`;
  const f = scan(src, 'sponsorRaceDayIncome.js');
  assert.equal(f.length, 1);
  assert.equal(f[0].table, 'race_results');
  assert.equal(f[0].line, 2);
});

test('flags a naive unpaginated select against riders (synthetic #770 shape)', () => {
  const src = `const { data } = await supabase.from("riders").select("id, firstname, lastname, team_id");`;
  const f = scan(src, 'pcmRiderMatcher.js');
  assert.equal(f.length, 1);
  assert.equal(f[0].table, 'riders');
});

test('does NOT flag a select bounded by .range()', () => {
  const src = `const { data } = await supabase
    .from("race_results")
    .select("id")
    .eq("race_id", id)
    .range(0, 999);`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag a select bounded by .limit()', () => {
  const src = `const { data } = await supabase.from("notifications").select("*").eq("team_id", teamId).limit(50);`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag .single()', () => {
  const src = `const { data } = await supabase.from("riders").select("*").eq("id", riderId).single();`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag .maybeSingle()', () => {
  const src = `const { data } = await supabase.from("race_entries").select("*").eq("id", entryId).maybeSingle();`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag a select delegated to fetchAllRows(...)', () => {
  const src = `const rows = await fetchAllRows(() =>
    supabase.from("riders").select("id, firstname, lastname, team_id").order("id", { ascending: true })
  );`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag a select delegated to a local fetchAllRowsOrThrow(...) wrapper', () => {
  const src = `const riders = await fetchAllRowsOrThrow(() => (
    supabaseClient
      .from("riders")
      .select("*")
      .order("id", { ascending: true })
  ), "load riders");`;
  assert.equal(scan(src, 'economyEngine.js').length, 0);
});

test('does NOT flag a select delegated to fetchAllRowsChunkedIn(...)', () => {
  const src = `const rows = await fetchAllRowsChunkedIn(ids, (chunk) =>
    supabase.from("race_entries").select("*").in("race_id", chunk).order("id", { ascending: true })
  );`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag a mutation (.update) with no .select() — not a read', () => {
  const src = `const { error } = await supabase.from("riders").update({ team_id: null }).not("id", "is", null);`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag a mutation (.insert) with no .select() — not a read', () => {
  const src = `const { error } = await supabase.from("race_entries").insert(rows);`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag a mutation (.delete) with no .select() — not a read', () => {
  const src = `const { error } = await supabase.from("race_results").delete().eq("race_id", id);`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag an .insert(...).select() echo — write is not row-capped, only its echo', () => {
  const src = `const { data, error } = await supabase.from("riders").insert(batch).select("id");`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag a deferred query bounded by a later `return query.limit(1)` (synthetic notificationService.js shape)', () => {
  const src = `function buildLookup({ supabase, userId }) {
  let query = supabase
    .from("notifications")
    .select("id")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });

  query = userId ? query.eq("x", 1) : query.is("x", null);

  return query.limit(1);
}`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag a deferred query bounded by `query = query.order(...).range(...)` (real api.js admin/finance-transactions shape)', () => {
  const src = `let query = supabase
    .from("finance_transactions")
    .select("id, team_id, type, amount");

  if (type) query = query.eq("type", type);
  if (teamId) query = query.eq("team_id", teamId);

  query = query.order("created_at", { ascending: false }).range(offset, offset + limit - 1);

  const { data, error, count } = await query;`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag a deferred query read directly via `await query.order(...).range(...)` with no reassignment (real FinancePage.jsx shape)', () => {
  const src = `let query = supabase.from("finance_transactions").select("*")
    .eq("team_id", team.id);
  if (historySeasonId) query = query.eq("season_id", historySeasonId);
  const { data, error } = await query
    .order("created_at", { ascending: false })
    .range(from, to);`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('DOES flag a deferred query that is never actually bounded downstream', () => {
  const src = `function buildLookup({ supabase, userId }) {
  let query = supabase
    .from("riders")
    .select("id")
    .eq("team_id", userId);

  return query;
}`;
  assert.equal(scan(src, 'x.js').length, 1);
});

test('respects a pagination-safe comment above a JSDoc + async function whose first statement destructures { data, error } (real notificationService.js shape)', () => {
  const src = `/**
 * JSDoc block above the function.
 */
async function defaultFetchStageParticipants({ supabase, raceId, stageNumber }) {
  // pagination-safe: bounded by race field size, verified max 192 rows (#3331)
  const { data, error } = await supabase
    .from("race_results")
    .select("rank")
    .eq("race_id", raceId)
    .eq("stage_number", stageNumber);
  if (error) throw error;
  return data;
}`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('does NOT flag a { count: "exact", head: true } count-only query — never returns row data', () => {
  const src = `const { count } = await supabase.from("riders").select("id", { count: "exact", head: true }).eq("team_id", teamId);`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('DOES flag a { count: "exact" } query WITHOUT head:true — still returns row data, still in scope', () => {
  const src = `const { data, count } = await supabase.from("race_results").select("id", { count: "exact" }).eq("race_id", id);`;
  assert.equal(scan(src, 'x.js').length, 1);
});

// #8797: vagten gælder nu ALLE tabeller; kun den lille undtagelsesliste springes over.
test('#8797 DOES flag a table outside DENY_TABLES (fx teams, board_satisfaction_events)', () => {
  const src = `const { data } = await supabase.from("teams").select("*").eq("is_ai", false);
const { data: ev } = await supabase.from("board_satisfaction_events").select("*").in("board_id", ids);`;
  const findings = scan(src, 'x.js');
  assert.deepEqual(findings.map((f) => f.table), ['teams', 'board_satisfaction_events']);
});

test('#8797 does NOT flag a table on the small-table exception list', () => {
  for (const table of SMALL_TABLE_EXCEPTIONS) {
    const src = `const { data } = await supabase.from("${table}").select("*");`;
    assert.equal(scan(src, 'x.js').length, 0, table);
  }
  assert.ok(SMALL_TABLE_EXCEPTIONS.length <= 12, 'undtagelseslisten skal forblive lille');
});

test('#8797 compareAgainstBaseline: en ny tabel uden for DENY_TABLES er en ny overtrædelse', () => {
  const findings = [{ file: 'a.js', line: 1, table: 'teams', snippet: '' }];
  const { newViolations } = compareAgainstBaseline(findings, { files: {} });
  assert.equal(newViolations.length, 1);
});

test('does NOT flag a deref inside a comment', () => {
  const src = `// const { data } = await supabase.from("race_results").select("*");
  const ok = 1;`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('respects the pagination-safe opt-out on the call line', () => {
  const src = `const { data } = await supabase.from("race_entries").select("*").eq("id", entryId); // pagination-safe: id is a unique PK, at most one row`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('respects the pagination-safe opt-out on the line above', () => {
  const src = `// pagination-safe: race_stage_schedule for a single race has < 30 rows, structurally bounded
  const { data } = await supabase
    .from("race_stage_schedule")
    .select("*")
    .eq("race_id", raceId);`;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('respects the pagination-safe opt-out trailing on a chain line', () => {
  const src = `const { data } = await supabase
    .from("finance_transactions")
    .select("*")
    .eq("id", txId); // pagination-safe: single row by unique id
  `;
  assert.equal(scan(src, 'x.js').length, 0);
});

test('flags each deny-listed table independently in one file', () => {
  const src = `const a = await supabase.from("race_results").select("*").eq("race_id", id);
  const b = await supabase.from("notifications").select("*").eq("team_id", teamId);`;
  const f = scan(src, 'x.js');
  assert.equal(f.length, 2);
  assert.deepEqual(f.map((x) => x.table).sort(), ['notifications', 'race_results']);
});

test('DENY_TABLES includes the tables named in #3331', () => {
  for (const t of ['race_results', 'riders', 'race_entries', 'race_stage_schedule', 'race_stage_profiles', 'finance_transactions', 'notifications']) {
    assert.ok(DENY_TABLES.includes(t), `missing ${t}`);
  }
});

test('#8180: training_day_runs is deny-listed; a multi-team read must page', () => {
  assert.ok(DENY_TABLES.includes('training_day_runs'));
  const single = `const { data } = await supabase.from("training_day_runs").select("team_id, tick_date, report").in("team_id", slice).gte("tick_date", a).lt("tick_date", b);`;
  assert.equal(scan(single, 'x.js').length, 1);
  const paged = `const rows = await fetchAllRows(() => supabase.from("training_day_runs").select("team_id, tick_date, report").in("team_id", slice).order("team_id").order("id"));`;
  assert.equal(scan(paged, 'x.js').length, 0);
});

// --- baseline-ratchet ------------------------------------------------------

test('compareAgainstBaseline: a finding exactly matching the baseline count is NOT a new violation', () => {
  const findings = [{ file: 'a.js', line: 1, table: 'riders', snippet: '' }];
  const baseline = { files: { 'a.js': { riders: 1 } } };
  const { newViolations } = compareAgainstBaseline(findings, baseline);
  assert.deepEqual(newViolations, []);
});

test('compareAgainstBaseline: a finding in a file NOT in the baseline is a new violation', () => {
  const findings = [{ file: 'new-file.js', line: 1, table: 'riders', snippet: '' }];
  const baseline = { files: {} };
  const { newViolations } = compareAgainstBaseline(findings, baseline);
  assert.equal(newViolations.length, 1);
  assert.match(newViolations[0], /new-file\.js/);
});

test('compareAgainstBaseline: MORE findings than the baseline allows for the same file+table is a new violation', () => {
  const findings = [
    { file: 'a.js', line: 1, table: 'riders', snippet: '' },
    { file: 'a.js', line: 2, table: 'riders', snippet: '' },
  ];
  const baseline = { files: { 'a.js': { riders: 1 } } };
  const { newViolations } = compareAgainstBaseline(findings, baseline);
  assert.equal(newViolations.length, 1);
  assert.match(newViolations[0], /\+1 ny/);
});

test('compareAgainstBaseline: a NEW table violation in an already-baselined file is still caught (per-table, not per-file)', () => {
  const findings = [
    { file: 'a.js', line: 1, table: 'riders', snippet: '' },
    { file: 'a.js', line: 2, table: 'race_results', snippet: '' },
  ];
  const baseline = { files: { 'a.js': { riders: 1 } } }; // no race_results allowance
  const { newViolations } = compareAgainstBaseline(findings, baseline);
  assert.equal(newViolations.length, 1);
  assert.match(newViolations[0], /race_results/);
});

test('compareAgainstBaseline: FEWER findings than baseline is reported as stale, not a violation', () => {
  const findings = [];
  const baseline = { files: { 'a.js': { riders: 3 } } };
  const { newViolations, stale } = compareAgainstBaseline(findings, baseline);
  assert.deepEqual(newViolations, []);
  assert.equal(stale.length, 1);
  assert.match(stale[0], /0\/3/);
});

test('stripCommentsKeepStrings preserves line count and string content', () => {
  const src = 'a\n// b\nconst s = "race_results";\n/* d\ne */\nf';
  const stripped = stripCommentsKeepStrings(src);
  assert.equal(stripped.split('\n').length, src.split('\n').length);
  assert.ok(stripped.includes('"race_results"'));
});

// ── #3331-regression: baseline-noeglerne skal vaere platform-uafhaengige ───────
//
// Den foerste committede baseline blev genereret paa Windows og fik
// backslash-noegler ("backend\lib\x.js"). CI koerer Linux og finder
// "backend/lib/x.js", saa INGEN noegle matchede: hver eneste kendte
// overtraedelse blev rapporteret som ny, og jobbet var roedt fra foerste
// koersel. En ratchet der ikke kan matche sin egen baseline er ikke en
// ratchet - den er stoej. Derfor normaliserer walk() til POSIX-separatorer,
// og baseline-filen tjekkes her.
test('#3331 baseline-filen indeholder ingen backslash-stier (Windows-genereret baseline braekker CI)', () => {
  const raw = readFileSync(new URL('./pagination-guard-baseline.json', import.meta.url), 'utf8');
  const keys = Object.keys(JSON.parse(raw).files || {});
  assert.ok(keys.length > 0, 'baseline skal have entries, ellers tester vi ingenting');
  const backslashed = keys.filter((k) => k.includes('\\'));
  assert.deepEqual(
    backslashed, [],
    'baseline-noegler skal bruge / som separator, ogsaa naar --update-baseline koeres paa Windows',
  );
});

test('#3331 compareAgainstBaseline matcher ikke paa tvaers af separator-stil', () => {
  // Selve faelden, isoleret: samme fil, to skrivemaader -> ingen match.
  const findings = [{ file: 'backend/lib/a.js', table: 'riders', line: 1, snippet: '' }];
  const windowsBaseline = { files: { 'backend\\lib\\a.js': { riders: 1 } } };
  const { newViolations } = compareAgainstBaseline(findings, windowsBaseline);
  assert.equal(newViolations.length, 1, 'en backslash-baseline daekker IKKE et posix-fund');
});

// ── #7247: det fælles læselag readAll/readAllIn ─────────────────────────────────

test('#7247 readAll(...) tæller som delegering, ligesom fetchAll*(...)', () => {
  const src = `const rows = await readAll(() => supabase.from("race_results").select("id").eq("race_id", id));`;
  assert.equal(scan(src, 'x.ts').length, 0);
});

test('#7247 readAllIn(...) tæller som delegering', () => {
  const src = `const rows = await readAllIn(ids, "rider_id", (chunk) => supabase.from("riders").select("id"));`;
  assert.equal(scan(src, 'x.ts').length, 0);
});

test('#7247 readAll<T>(...) med typeargument tæller som delegering (kontrol-fund #9547)', () => {
  for (const call of ['readAll<Rider>', 'readAll<Array<{ id: string; team_id: string | null }>>', 'fetchAllRows<Row>', 'readAll<ReturnType<() => Row>>', 'readAll<Awaited<ReturnType<typeof load>>[number]>', 'readAll<(row: Row) => boolean>', 'readAll<Record<"a<b", Row>>', "readAll<Pick<Row, 'x>y'>>", 'readAll<Tagged<`${Kind}>`>>', 'fetchAllRows<Extract<Row, { op: "<=" }>>']) {
    const src = `const rows = await ${call}(() => supabase.from("riders").select("id, team_id"));`;
    assert.equal(scan(src, 'x.ts').length, 0, call);
  }
  // readAllIn tages med sin rigtige signatur (ids, column, query): fritagelsen dækker kun query-funktionen.
  const multiline = `const rows = await readAllIn<\n  RaceResult\n>(ids, "rider_id", () => supabase.from("race_results").select("id"));`;
  assert.equal(scan(multiline, 'x.ts').length, 0, 'typeargument over flere linjer');
});

test('#7247 generiske kald til de gamle hjælpere tælles også (kontrol-fund #9547)', () => {
  const src = `await fetchAllRows<Row>(() => q);\nawait fetchAllRowsChunkedIn<Array<{ id: string }>>(ids, () => q);\nawait fetchAllRows(() => q);\nif (fetchAllRows < 3) {}`;
  assert.equal(countLegacyHelperCalls(src), 3);
});

test('#7247 en sammenligning med readAll er ikke et kald', () => {
  const src = `if (readAll < limit) { const rows = await supabase.from("riders").select("id"); }`;
  assert.equal(scan(src, 'x.ts').length, 1);
});

test('#7247 et navn der blot starter med readAll er ikke laget', () => {
  const src = `const rows = await readAllTheThings(() => supabase.from("riders").select("id"));`;
  assert.equal(scan(src, 'x.ts').length, 1);
});

test('#7247 tæller direkte kald til de gamle hjælpere, men ikke import eller kommentar', () => {
  const src = `import { fetchAllRows, fetchAllRowsChunkedIn } from "./supabasePagination.js";
// fetchAllRows(() => x) i en kommentar tæller ikke
const a = await fetchAllRows(() => supabase.from("riders").select("id"));
const b = await fetchAllRowsChunkedIn(ids, "id", (c) => q(c));
const c = await fetchAllRowsKeyset(() => q());`;
  assert.equal(countLegacyHelperCalls(src), 3);
});

test('#7247 en lokal håndrullet kopi af fetchAllRows tæller med', () => {
  assert.equal(countLegacyHelperCalls('async function fetchAllRows(buildQuery) { return []; }'), 1);
});

test('#7247 lagene selv og prøver tælles ikke', () => {
  assert.equal(isHelperCountedFile('backend/lib/supabasePagination.js'), false);
  assert.equal(isHelperCountedFile('backend/lib/readAll.ts'), false);
  assert.equal(isHelperCountedFile('frontend/src/lib/readAll.ts'), false);
  assert.equal(isHelperCountedFile('backend/lib/x.test.js'), false);
  assert.equal(isHelperCountedFile('frontend/tests/ui/a.vitest.tsx'), false);
  assert.equal(isHelperCountedFile('backend/lib/economyEngine.js'), true);
});

test('#7247 hjælper-baselinen: vækst fejler, fald rapporteres', () => {
  const baseline = { files: { 'a.js': 2, 'b.js': 1 } };
  const { grown, shrunk } = compareHelperBaseline({ 'a.js': 3, 'c.js': 1 }, baseline);
  assert.deepEqual(grown.map((g) => g.split(':')[0]), ['a.js', 'c.js']);
  assert.deepEqual(shrunk.map((s) => s.split(':')[0]), ['b.js']);
});

test('#7247 hjælper-baseline-filen har posix-stier og kun positive tal', () => {
  const raw = readFileSync(new URL('./pagination-helper-baseline.json', import.meta.url), 'utf8');
  const files = JSON.parse(raw).files || {};
  assert.ok(Object.keys(files).length > 0);
  for (const [k, n] of Object.entries(files)) {
    assert.ok(!k.includes('\\'), `backslash i ${k}`);
    assert.ok(Number.isInteger(n) && n > 0, `${k}: ${n}`);
  }
});

test('#7247 --update-baseline nægter, når et nyt kald ville vokse baselinen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pg-guard-'));
  try {
    mkdirSync(join(dir, 'scripts'));
    mkdirSync(join(dir, 'backend'));
    copyFileSync(new URL('./lint-pagination-guard.mjs', import.meta.url), join(dir, 'scripts', 'lint-pagination-guard.mjs'));
    writeFileSync(join(dir, 'scripts', 'pagination-guard-baseline.json'), JSON.stringify({ files: {} }));
    writeFileSync(join(dir, 'scripts', 'pagination-helper-baseline.json'), JSON.stringify({ files: {} }));
    writeFileSync(join(dir, 'backend', 'new.js'), 'const r = await fetchAllRows(() => q());\n');
    const run = (...args) => {
      try {
        execFileSync(process.execPath, ['scripts/lint-pagination-guard.mjs', ...args], { cwd: dir, stdio: 'pipe' });
        return 0;
      } catch (err) { return err.status; }
    };
    assert.equal(run(), 1, 'almindelig kørsel fejler på nyt kald');
    assert.equal(run('--update-baseline'), 1, '--update-baseline må ikke optage nye kald');
    const after = JSON.parse(readFileSync(join(dir, 'scripts', 'pagination-helper-baseline.json'), 'utf8'));
    assert.deepEqual(after.files, {}, 'baselinen er urørt');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#7247 fritagelsen dækker kun lagets query-funktion, ikke de andre argumenter (kontrol 5, #9547)', () => {
  // Et upagineret opslag i id-listen til readAllIn læses ikke af laget og skal fanges.
  const inIds = `const rows = await readAllIn((await supabase.from("riders").select("id")).data, "rider_id", () => supabase.from("race_results").select("id"));`;
  assert.deepEqual(scan(inIds, 'x.ts').map((f) => f.table), ['riders']);
  const inColumn = `const rows = await readAllIn<Row>(ids, pick(await supabase.from("teams").select("id")), () => supabase.from("race_results").select("id"));`;
  assert.deepEqual(scan(inColumn, 'x.ts').map((f) => f.table), ['teams']);
  const inOptions = `const rows = await readAll(() => supabase.from("race_results").select("id"), { key: await supabase.from("riders").select("id") });`;
  assert.deepEqual(scan(inOptions, 'x.ts').map((f) => f.table), ['riders']);
  // Query-funktionen selv er stadig fritaget, også med komma i strenge og objekter.
  const ok = `const rows = await readAllIn(ids, "rider_id, team_id", () => supabase.from("race_results").select("id, points").match({ a: 1, b: 2 }), { pageSize: 500 });`;
  assert.equal(scan(ok, 'x.ts').length, 0);
});
