// Packs prless, installs the tarball as a user would and reviews a repository with it, on any platform.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const windows = process.platform === 'win32';
const work = mkdtempSync(join(tmpdir(), 'prless smoke-')); // the space in the path is on purpose
const repo = join(work, 'repo');
const env = { ...process.env, PRLESS_DATA_DIR: join(work, 'data'), PRLESS_NO_OPEN: '1' };
// npm and the installed command are .cmd files on Windows, which only a shell can start.
// Paths are quoted for it; plain words are not, because a quoted `"npm"` makes npm.cmd look for itself in the current folder.
const quote = value => (windows && !/^[\w-]+$/.test(value) ? `"${value}"` : value);
const run = (command, args, cwd = process.cwd()) =>
  execFileSync(quote(command), args.map(quote), { cwd, env, encoding: 'utf8', shell: windows, stdio: ['ignore', 'pipe', 'inherit'] });
const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo });
const check = (condition, message) => {
  if (!condition) throw new Error(`Smoke test failed: ${message}`);
  console.log(`ok: ${message}`);
};

let server;
try {
  run('npm', ['pack', '--silent', '--pack-destination', work]);
  const tarball = join(work, readdirSync(work).find(name => name.endsWith('.tgz')));
  run('npm', ['install', '--prefix', join(work, 'app'), '--no-save', '--no-audit', '--no-fund', '--engine-strict', tarball]);
  const prless = join(work, 'app', 'node_modules', '.bin', windows ? 'prless.cmd' : 'prless');
  check(/^\d+\.\d+\.\d+/.test(run(prless, ['--version'])), 'prints its version');
  check(run(prless, ['--help']).includes('prless doctor'), 'prints its help');

  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  writeFileSync(join(repo, 'a.txt'), 'two\n');
  writeFileSync(join(repo, 'new.txt'), 'new\n');

  server = spawn(quote(prless), [repo, '--no-open'].map(quote), { env, shell: windows, stdio: ['ignore', 'pipe', 'inherit'] });
  const url = new URL(await new Promise((resolve, reject) => {
    let output = '';
    server.stdout.on('data', chunk => {
      output += chunk;
      const match = /prless: (http\S+)/.exec(output);
      if (match) resolve(match[1]);
    });
    server.once('exit', code => reject(new Error(`prless exited with ${code}: ${output}`)));
    setTimeout(() => reject(new Error(`prless printed no URL: ${output}`)), 30_000).unref();
  }));
  const key = new URLSearchParams(url.hash.slice(1)).get('key');
  const headers = key ? { 'x-prless-key': key } : {};
  check((await (await fetch(url.origin)).text()).includes('id="app"'), 'serves the page');
  const diff = await (await fetch(`${url.origin}/api/repos/${url.searchParams.get('repo')}/diff?mode=uncommitted`, { headers })).json();
  check(JSON.stringify(diff.files?.map(file => [file.path, file.status])) === '[["a.txt","modified"],["new.txt","added"]]', 'shows the changes');
  check(run(prless, ['status']).includes('running on'), 'reports its status');
  const exited = new Promise(resolve => server.once('exit', resolve));
  check(run(prless, ['stop']).includes('Stopped prless server'), 'stops the server');
  await exited;
  server = undefined;
} finally {
  server?.kill();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
