// Merges a list of branches or commits on top of main in the runner, so pull requests that are
// not merged yet can be rehearsed together. Nothing is pushed.
// Only commits on a branch of this repository are accepted: a fork's commit can be fetched by
// its number too, and must never run here.
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** "a, b c" -> ['a','b','c']. Throws on anything that is not a plain branch name or a full SHA. */
export function parseRefs(text) {
  const refs = String(text ?? '').split(/[\s,]+/).filter(Boolean);
  if (refs.length > 12) throw new Error('at most 12 refs');
  for (const ref of refs) {
    const sha = /^[0-9a-f]{40}$/.test(ref);
    const branch = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,120}$/.test(ref) && !ref.includes('..') && !ref.endsWith('.lock');
    if (!sha && !branch) throw new Error('a ref must be a branch name or a 40-character SHA');
  }
  return refs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, target] = process.argv.slice(2);
  const git = (directory, ...args) => {
    const { status, stdout } = spawnSync('git', ['-C', directory, ...args], { encoding: 'utf8' });
    if (status !== 0) throw new Error(`git ${args.find((arg, i) => !arg.startsWith('-') && args[i - 1] !== '-c')} failed`);
    return stdout.trim();
  };
  try {
    const refs = parseRefs(process.env.REFS);
    git(source, 'worktree', 'add', '--detach', target, 'HEAD');
    console.log(`main ${git(target, 'rev-parse', 'HEAD')}`);
    for (const ref of refs) {
      const isSha = /^[0-9a-f]{40}$/.test(ref);
      const sha = git(source, 'rev-parse', '--verify', `${isSha ? ref : `refs/remotes/origin/${ref}`}^{commit}`);
      if (!git(source, 'branch', '--remotes', '--contains', sha)) throw new Error('commit is not on a branch in this repository');
      const as = ['-c', 'user.name=season-rehearsal', '-c', 'user.email=season-rehearsal@example.invalid'];
      try {
        git(target, ...as, 'merge', '--no-edit', '--no-ff', sha);
      } catch (error) {
        // Test files are never run in the rehearsal, so two branches that changed the same one do
        // not stop it: the version already there stays. Any other conflict does stop it.
        const conflicts = git(target, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
        if (!conflicts.length || conflicts.some((file) => !/\.test\.[cm]?[jt]sx?$/.test(file))) throw error;
        // A branch may have deleted the file. Then the version already there can be no file at all.
        const kept = git(target, 'ls-tree', '-r', '--name-only', 'HEAD', '--', ...conflicts).split('\n').filter(Boolean);
        const gone = conflicts.filter((file) => !kept.includes(file));
        if (kept.length) git(target, 'checkout', 'HEAD', '--', ...kept);
        if (gone.length) git(target, 'rm', '--quiet', '--', ...gone);
        git(target, ...as, 'commit', '--no-edit');
        console.log(`! ${conflicts.length} test file(s) in conflict, not used here`);
      }
      console.log(`+ ${sha}`);
    }
    console.log(`= tree ${git(target, 'rev-parse', 'HEAD^{tree}')}`);
  } catch (error) {
    // Runs before any data is read, and the texts above are fixed.
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
