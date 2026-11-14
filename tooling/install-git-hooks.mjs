// Points git at the tracked hooks in .githooks/ (runs automatically on `pnpm install`). Owned by F0.
// Skips quietly when not inside a git work tree (e.g. a source archive).
import { spawnSync } from 'node:child_process';

const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' });
if (inside.status !== 0 || inside.stdout.trim() !== 'true') {
  console.log('install-git-hooks: not a git work tree, skipping.');
  process.exit(0);
}

const result = spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'inherit' });
if (result.status !== 0) {
  console.error('install-git-hooks: could not set core.hooksPath.');
  process.exit(result.status ?? 1);
}
console.log(
  'install-git-hooks: core.hooksPath -> .githooks (pre-push blocks direct pushes to main).',
);
