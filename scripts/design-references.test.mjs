import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkDesignReferences, isDesignTask } from './lib/design-references.mjs';
import { evaluate, textsToCheck } from './hooks/require-design-references.mjs';
import { generateBrief } from './make-wave-brief.mjs';

const FULL = [
  'Byg portrætterne i ny stil.',
  'Referencer:',
  '- Smagsrunder: OneDrive/CyclingZone/handoff/5113-portraetter/runde-3 (8/12)',
  '- Låste beslutninger: https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-123',
  '- Wireframe: ingen (tjekket docs/design/wireframes og #5113)',
  '- TASTE: docs/design/TASTE.md',
  '- EJER-kommentarer: https://github.com/NicolaiDolmer/CyclingZone/issues/5113#issuecomment-456 (kl. 13:21)',
].join('\n');

test('isDesignTask: design/UI/portraet ja, teknisk design og backend nej', () => {
  for (const t of ['Nyt portræt-look', 'portraet-stil', 'UI-polish på holdsiden', 'wireframe for løbssiden', 'TASTE-tjek', 'Ny smagsrunde', 'design af tabel']) {
    assert.equal(isDesignTask(t), true, t);
  }
  for (const t of ['Teknisk design af watchdog', 'Ret db-watchdog langsomme forespørgsler', 'Byg stall-watch paa branch-fremdrift.', 'guide']) {
    assert.equal(isDesignTask(t), false, t);
  }
});

test('fuld referenceblok er ok', () => {
  assert.deepEqual(checkDesignReferences(FULL), { design: true, ok: true, missing: [] });
});

test('manglende og tomme referencer blokeres med navn', () => {
  const r = checkDesignReferences('Portræt-spor: byg ny stil.\n- TASTE: se reglerne\n- Wireframe: <link>\n- Smagsrunder: ingen');
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, [
    'Smagsrunder: siger "ingen" uden "(tjekket <hvor>)"',
    'Låste beslutninger: mangler',
    'Wireframe: er tom',
    'TASTE: skal nævne docs/design/TASTE.md',
    'EJER-kommentarer: mangler',
  ]);
});

test('EJER-kommentarer skal linke til kommentaren eller sige ingen (tjekket)', () => {
  const base = FULL.split('\n').filter((l) => !l.includes('EJER-kommentarer'));
  assert.equal(checkDesignReferences([...base, '- EJER-kommentarer: se issuet'].join('\n')).ok, false);
  assert.equal(checkDesignReferences([...base, '- EJER-kommentarer: ingen (tjekket #5113)'].join('\n')).ok, true);
  assert.equal(checkDesignReferences([...base, '- **Laaste beslutninger:** #5113 (ejer-valg B)', '- Ejer-kommentar: https://x/issues/1#issuecomment-9'].join('\n')).ok, true);
});

test('opt-out kraever en grund', () => {
  assert.equal(checkDesignReferences('UI-ord i en ops-opgave\nReferencer: ikke designspor (ren CI-vagt)').ok, true);
  assert.equal(checkDesignReferences('UI-ord i en ops-opgave\nReferencer: ikke designspor ()').ok, false);
});

test('hook: start_session med designbrief uden referencer blokeres; offer og proposal_id slipper', () => {
  const input = (ti) => ({ tool_name: 'mcp__ccd_session__start_session', tool_input: ti });
  assert.equal(evaluate(input({ title: 'Portrætter', prompt: 'Lav nye portrætter' })).length, 1);
  assert.equal(evaluate(input({ title: 'Portrætter', prompt: FULL })).length, 0);
  assert.equal(evaluate(input({ title: 'Portrætter', initiation: 'offer' })).length, 0);
  assert.equal(evaluate(input({ proposal_id: 'task_1', prompt: 'x' })).length, 0);
  assert.equal(evaluate(input({ title: 'DB-fart', prompt: 'Mål db-watchdog' })).length, 0);
});

test('hook: Workflow-spor kontrolleres hver for sig', () => {
  const tracks = [
    { issue: 1, title: 'UI-polish', scopeText: 'ret padding' },
    { issue: 2, title: 'Backend-fix', scopeText: 'ret ruten' },
    { issue: 3, title: 'Portrætter', scopeText: FULL },
  ];
  const texts = textsToCheck({ tool_name: 'Workflow', tool_input: { args: { tracks } } });
  assert.equal(texts.length, 3);
  const problems = evaluate({ tool_name: 'Workflow', tool_input: { args: { tracks } } });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /#1 "UI-polish"/);
});

test('hook-processen: exit 2 ved mangler, exit 0 ved ok og ved ulaeseligt input (fail-open)', () => {
  const hook = fileURLToPath(new URL('./hooks/require-design-references.mjs', import.meta.url));
  const run = (stdin) => spawnSync(process.execPath, [hook], { input: stdin, encoding: 'utf8' });
  const bad = run(JSON.stringify({ tool_name: 'mcp__ccd_session__start_session', tool_input: { title: 'UI', prompt: 'UI-polish' } }));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /BLOKERET \(#9289 punkt 7\)/);
  assert.equal(run(JSON.stringify({ tool_name: 'Bash', tool_input: {} })).status, 0);
  assert.equal(run('ikke json').status, 0);
});

test('make-wave-brief: designspor uden referencer stoppes i boelge-intake', () => {
  const cfg = { issue: 5113, slug: 'p', branch: 'claude/p', title: 'Portrætter', worktreePath: 'C:\\Dev\\x\\p' };
  assert.throws(() => generateBrief({ ...cfg, scopeText: 'ny stil' }), /BLOKERET/);
  assert.doesNotThrow(() => generateBrief({ ...cfg, scopeText: FULL }));
});
