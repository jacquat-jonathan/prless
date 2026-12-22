// Mutation tests: every file of stryker.config.json, or with a Git ref only those changed since it, which is what a pull
// request runs. A change to the tests of a file does not mutate it; the full run on main covers that.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const since = process.argv[2];
const all = JSON.parse(readFileSync('stryker.config.json', 'utf8')).mutate;
let files = all;
if (since) {
  const changed = new Set(execFileSync('git', ['diff', '--name-only', `${since}...HEAD`], { encoding: 'utf8' }).split('\n'));
  files = all.filter(file => changed.has(file));
  if (!files.length) {
    console.log(`None of the mutation-tested files changed since ${since}.`);
    process.exit(0);
  }
}
const { status } = spawnSync('npx', ['stryker', 'run', '--mutate', files.join(',')], { stdio: 'inherit', shell: process.platform === 'win32' });
process.exit(status ?? 1);
