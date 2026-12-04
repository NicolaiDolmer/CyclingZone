// Adfaerdstest af dependabot-auto-merge.yml's Codex-trin (loesning A, ejer 5/12).
//
// Codex reviewer ikke af sig selv en PR som Dependabot har aabnet, saa trinnet
// "Wait for advisory AI review if present (patch/minor)" bestiller nu selv EN
// `@codex review` pr. HEAD og venter fail-closed paa Codex' review-state.
//
// Testen koerer trinnets EGEN bash (trukket ud af YAML'en, ikke en kopi) med en
// falsk `gh` og en falsk `sleep` paa PATH. Den falske gh anvender de rigtige
// --jq-filtre med jq paa en kommentar-fixture, og `gh pr comment` tilfoejer
// kommentaren som github-actions[bot], saa idempotensen kan ses paa tvaers af
// loekkens runder.
//
// Kraever bash og jq (findes paa ubuntu-runneren). Mangler de lokalt, springes over.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW = path.join(here, '..', '.github', 'workflows', 'dependabot-auto-merge.yml');
const STEP_NAME = 'Wait for advisory AI review if present (patch/minor)';
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const MARKER = `<!-- dependabot-auto-merge: codex-review-request sha=${HEAD} -->`;

const hasTool = (cmd) => spawnSync('bash', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).status === 0;
const SKIP = !(hasTool('bash') && hasTool('jq')) && 'bash eller jq mangler';

function stepScript() {
  const doc = YAML.parse(fs.readFileSync(WORKFLOW, 'utf8'));
  const steps = doc.jobs['dependabot-auto-merge'].steps;
  const step = steps.find((s) => s.name === STEP_NAME);
  assert.ok(step, `trinnet "${STEP_NAME}" findes`);
  return step.run.replaceAll('${{ github.repository }}', 'o/r');
}

const codexState = (sha, { status = 'completed', open = false } = {}) => ({
  user: { login: 'chatgpt-codex-connector[bot]' },
  body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, status, has_unresolved_findings: open } })} -->`,
});

// Falsk gh: kun de kald trinnet laver. Ukendte kald fejler hoejt.
const GH_STUB = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "$FAKE_DIR/gh.log"
if [ "$1 $2" = "pr view" ]; then
  case "$*" in
    *labels*) cat "$FAKE_DIR/labels" ;;
    *headRefOid*) echo "$FAKE_HEAD" ;;
    *) echo "ukendt pr view: $*" >&2; exit 9 ;;
  esac
  exit 0
fi
if [ "$1 $2" = "pr comment" ]; then
  body="\${@: -1}"
  jq --arg b "$body" '. + [{user: {login: "github-actions[bot]"}, body: $b}]' "$FAKE_DIR/comments.json" > "$FAKE_DIR/c.tmp"
  mv "$FAKE_DIR/c.tmp" "$FAKE_DIR/comments.json"
  printf '%s\\n---\\n' "$body" >> "$FAKE_DIR/posted.log"
  exit 0
fi
if [ "$1" = "api" ]; then
  case "$2" in
    */check-runs*) exit 0 ;;
    */comments)
      filter=""
      while [ $# -gt 0 ]; do if [ "$1" = "--jq" ]; then filter="$2"; fi; shift; done
      jq -r "$filter" "$FAKE_DIR/comments.json"
      exit 0 ;;
  esac
fi
echo "ukendt gh-kald: $*" >&2
exit 9
`;

// Falsk sleep: taeller runder; efter CODEX_AFTER runder svarer "Codex" med FAKE_CODEX_REPLY.
const SLEEP_STUB = `#!/usr/bin/env bash
n=$(( $(cat "$FAKE_DIR/sleeps" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$FAKE_DIR/sleeps"
if [ -n "\${CODEX_AFTER:-}" ] && [ "$n" -eq "$CODEX_AFTER" ]; then
  jq --slurpfile r "$FAKE_DIR/reply.json" '. + $r' "$FAKE_DIR/comments.json" > "$FAKE_DIR/c.tmp"
  mv "$FAKE_DIR/c.tmp" "$FAKE_DIR/comments.json"
fi
exit 0
`;

function run({ comments = [], labels = '', codexAfter, reply } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dabot-codex-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), GH_STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'sleep'), SLEEP_STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'comments.json'), JSON.stringify(comments));
  fs.writeFileSync(path.join(dir, 'labels'), labels);
  fs.writeFileSync(path.join(dir, 'reply.json'), JSON.stringify(reply ?? {}));
  fs.writeFileSync(path.join(dir, 'script.sh'), stepScript());
  // Git Bash paa Windows: "C:/x" ville splitte PATH ved kolonet, saa brug "/c/x".
  const toBash = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):\//, (_, d) => `/${d.toLowerCase()}/`);
  const res = spawnSync('bash', ['-c', `export PATH="${toBash(bin)}:$PATH"; bash "${toBash(path.join(dir, 'script.sh'))}"`], {
    encoding: 'utf8',
    env: {
      ...process.env,
      FAKE_DIR: toBash(dir),
      FAKE_HEAD: HEAD,
      PR_NUMBER: '42',
      GH_TOKEN: 'x',
      CODEX_AFTER: codexAfter ? String(codexAfter) : '',
    },
  });
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '');
  const posted = read('posted.log').split('\n---\n').filter((s) => s.trim());
  const sleeps = Number(read('sleeps') || 0);
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, posted, sleeps };
}

test('ingen Codex-state: bestiller EN @codex review for HEAD og gaar videre naar Codex er groen', { skip: SKIP }, () => {
  const r = run({ codexAfter: 3, reply: codexState(HEAD) });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.posted.length, 1, 'praecis een bestilling paa tvaers af runderne');
  assert.ok(r.posted[0].startsWith('@codex review'), 'bestillingen starter med @codex review');
  assert.ok(r.posted[0].includes(MARKER), 'bestillingen baerer HEAD-markoeren');
  assert.match(r.stdout, /Requested Codex review for a{40}/);
});

test('bestilling for HEAD findes allerede (fra github-actions[bot]): bestiller ikke igen', { skip: SKIP }, () => {
  const prior = { user: { login: 'github-actions[bot]' }, body: `@codex review\n\n${MARKER}` };
  const r = run({ comments: [prior], codexAfter: 2, reply: codexState(HEAD) });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.posted.length, 0);
  assert.match(r.stdout, /already requested/);
});

test('markoer skrevet af en anden konto taeller ikke (offentligt repo)', { skip: SKIP }, () => {
  const fake = { user: { login: 'someone-else' }, body: `@codex review\n\n${MARKER}` };
  const r = run({ comments: [fake], codexAfter: 2, reply: codexState(HEAD) });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.posted.length, 1);
});

test('markoer for et aeldre HEAD daekker ikke: nyt HEAD bestilles', { skip: SKIP }, () => {
  const old = { user: { login: 'github-actions[bot]' }, body: `@codex review\n\n<!-- dependabot-auto-merge: codex-review-request sha=${OLD} -->` };
  const r = run({ comments: [old, codexState(OLD)], codexAfter: 2, reply: codexState(HEAD) });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.posted.length, 1);
  assert.ok(r.posted[0].includes(MARKER));
});

test('fail-closed: Codex-state paa HEAD med uloeste fund stopper auto-merge og bestiller ikke', { skip: SKIP }, () => {
  const r = run({ comments: [codexState(HEAD, { open: true })] });
  assert.equal(r.status, 1, 'trinnet fejler efter ventetiden');
  assert.equal(r.posted.length, 0, 'Codex har allerede reviewet HEAD; ingen ny bestilling');
  assert.equal(r.sleeps, 60, 'venter 60 runder (15 min) foer det giver op');
});

test('fail-closed: Codex svarer aldrig -> een bestilling, derefter exit 1', { skip: SKIP }, () => {
  const r = run({});
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.equal(r.posted.length, 1);
  assert.match(r.stdout, /leaving PR open for manual follow-up/);
});

test('skip-ai-review-label: springer over uden bestilling', { skip: SKIP }, () => {
  const r = run({ labels: 'dependencies\nskip-ai-review\n' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.posted.length, 0);
});
