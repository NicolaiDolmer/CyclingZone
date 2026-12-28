// #9836: auto-migrate and every guard must see the same migrations, whatever the year.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGRATION_GLOB, isMigrationName, isMigrationPath } from './lib/migration-files.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8').replaceAll('\r\n', '\n');
const autoMigrate = read('.github/workflows/auto-migrate.yml');

/** A small folder in the system's temp area; left for the system to clean. */
function sandbox(files) {
  const root = mkdtempSync(join(tmpdir(), 'cz-migration-files-'));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), body);
  }
  return root;
}

/** Runs the workflow's own selection lines; only the answer from the database is made up. */
function pendingInWorkflow(cwd, applied) {
  const lines = autoMigrate.split('\n').map((line) => line.trim());
  const take = (start) => {
    const found = lines.filter((line) => line.startsWith(start));
    assert.equal(found.length, 1, `one line starting with ${start}`);
    return found[0];
  };
  const script = [
    'set -euo pipefail',
    'psql() { cat applied.txt; }; DB_URL=unused',
    take('ALL_LOCAL='), take('ALL_APPLIED='), take('PENDING='),
    'printf "%s" "$PENDING"',
  ].join('\n');
  writeFileSync(join(cwd, 'applied.txt'), applied.map((name) => `${name}\n`).join(''));
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
  const result = spawnSync(bash, ['-c', script], { cwd, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split('\n').filter(Boolean);
}

test('auto-migrate runs a 2027 file, after the 2026 files, and nothing that has run before', () => {
  const root = sandbox(Object.fromEntries([
    'database/2026-12-30-a.sql', 'database/2026-12-31-b.sql', 'database/2027-01-01-c.sql', 'database/2027-01-02-d.sql',
    'database/schema.sql', 'database/supabase_setup.sql', 'database/2027-01-01-note.md',
    'database/manual/2027-01-01-m.sql', 'database/proposals/2027-01-01-p.sql', 'database/rollback/2027-01-01-r.sql',
  ].map((name) => [name, ''])));
  assert.deepEqual(pendingInWorkflow(root, ['database/2026-12-30-a.sql', 'database/2027-01-01-c.sql']),
    ['database/2026-12-31-b.sql', 'database/2027-01-02-d.sql']);
});

test('widening the year adds no existing file: nothing older than 2026, and never the setup files', () => {
  const top = execFileSync('git', ['ls-files', 'database'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter((path) => /^database\/[^/]+\.sql$/.test(path));
  assert.deepEqual(top.filter((path) => !isMigrationPath(path)), ['database/schema.sql', 'database/supabase_setup.sql']);
  assert.deepEqual(top.filter((path) => isMigrationPath(path) && path < 'database/2026-'), []);
});

test('the shared pattern takes any year, but only at the top of database/', () => {
  for (const name of ['2026-12-31-a.sql', '2027-01-01-a.sql', '2031-01-01-a.sql']) {
    assert.ok(isMigrationName(name) && isMigrationPath(`database/${name}`), name);
  }
  for (const path of ['database/schema.sql', 'database/manual/2027-01-01-a.sql', 'database/2027-01-01-a.md', 'x/database/2027-01-01-a.sql', '2027-01-01-a.sql']) {
    assert.equal(isMigrationPath(path), false, path);
  }
});

test('the files that cannot import the pattern spell it the same way', () => {
  assert.ok(autoMigrate.includes(`      - 'database/${MIGRATION_GLOB}'\n`), 'push filter');
  assert.ok(autoMigrate.includes(`-name '${MIGRATION_GLOB}'`), 'file search');
  assert.equal(read('.github/workflows/feature-registry-check.yml').split(`- 'database/${MIGRATION_GLOB}'`).length - 1, 2);
  assert.equal(read('scripts/merge-queue.ps1').split("-cmatch '^database/[0-9]{4}-[^/]*\\.sql$'").length - 1, 2);
  assert.ok(read('scripts/preflight-pr.ps1').includes('|database/[0-9]{4}-[^/]*\\.sql|'));
  assert.ok(read('scripts/staging/apply-staging-migrations.ps1').includes("-cmatch '^[0-9]{4}-[^/]*\\.sql$'"));
});

const GATE = 'REVOKE SELECT ON public.riders FROM anon, authenticated;\nGRANT SELECT (id) ON public.riders TO anon, authenticated;\n';
for (const [guard, bad, message] of [
  ['lint-riders-column-grant.mjs', `${GATE}ALTER TABLE public.riders ADD COLUMN IF NOT EXISTS invented integer;\n`, /riders\.invented/],
  ['lint-migration-idempotency.mjs', 'CREATE TABLE invented (id int);\n', /CREATE TABLE/],
  ['lint-migration-locks.mjs', 'REFRESH MATERIALIZED VIEW invented;\n', /refresh-concurrently/],
]) {
  for (const year of [2026, 2027]) {
    test(`${guard} stops a bad migration from ${year}`, () => {
      const root = sandbox({ [`database/${year}-01-02-bad.sql`]: bad, 'backend/keep.txt': '' });
      for (const file of [guard, 'lint-migration-idempotency.mjs', 'lint-migration-locks-baseline.json', 'lib/migration-files.mjs']) {
        mkdirSync(join(root, 'scripts', 'lib'), { recursive: true });
        cpSync(join(ROOT, 'scripts', file), join(root, 'scripts', file));
      }
      const result = spawnSync(process.execPath, [join(root, 'scripts', guard)], { cwd: root, encoding: 'utf8' });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, message);
    });
  }
}

test('no workflow, script or test picks migrations by one fixed year', () => {
  const hits = spawnSync('git', ['grep', '-nE', String.raw`20[0-9][0-9]-(\*|\.\*|\[\^/\]\*)\\?\.sql`, '--',
    '.github', 'scripts', 'backend', 'lint-staged.config.mjs', ':!scripts/migration-files.test.mjs'], { cwd: ROOT, encoding: 'utf8' });
  assert.ifError(hits.error);
  assert.equal(hits.status, 1, `use scripts/lib/migration-files.mjs instead:\n${hits.stdout}${hits.stderr}`);
});
