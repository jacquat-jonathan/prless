import { KEY_HEADER, serverKey } from '../src/adapters/out/filesystem/server-key';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { review, runCli } from '../src/bootstrap/cli';
import { makeTmpRepo } from './helpers/tmpRepo';

const shell = promisify(execFile);
const binary = resolve(import.meta.dirname, '../bin/prless');
const packageVersion = async () => (JSON.parse(await readFile(resolve(import.meta.dirname, '../package.json'), 'utf8')) as { version: string }).version;

it('prints root help from an empty directory without creating server data', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'reviewer-help-'));
  try {
    const env = { ...process.env, PRLESS_DATA_DIR: join(cwd, 'data') };
    const { stdout, stderr } = await shell(binary, ['--help'], { cwd, env, timeout: 10_000 });
    expect(stdout).toContain('Usage: prless [options] [path]');
    expect(stdout).toContain('prless ./project --no-open');
    expect(stderr).toBe('');
    expect(await readdir(cwd)).toEqual([]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it.each([
  [['--unknown'], "unknown option '--unknown'"],
  [['one', 'two'], 'too many arguments. Expected 1 argument but got 2: one, two.'],
] as const)('rejects invalid arguments %j with a help hint before starting a review', async (args, message) => {
  const cwd = await mkdtemp(join(tmpdir(), 'reviewer-invalid-'));
  try {
    const env = { ...process.env, PRLESS_DATA_DIR: join(cwd, 'data') };
    await expect(shell(binary, args, { cwd, env, timeout: 10_000 })).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr: expect.stringContaining(message + '\nRun prless --help for usage.'),
    });
    expect(await readdir(cwd)).toEqual([]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it('registers the current repository by default and accepts a dash-prefixed path after --', async () => {
  const repo = await makeTmpRepo({ 'a.txt': 'file\n' });
  const root = await realpath(repo.dir);
  const second = await makeTmpRepo({ 'b.txt': 'another file\n' });
  const nested = join(root, '-project');
  await rename(second.dir, nested);
  const dir = await mkdtemp(join(tmpdir(), 'reviewer-arguments-'));
  const server = await review(root, { dataDir: dir, open: false, preferredPort: 0 });
  try {
    const env = { ...process.env, PRLESS_DATA_DIR: dir };
    const current = await shell(binary, ['--no-open'], { cwd: root, env, timeout: 10_000 });
    expect(current.stdout).toContain(`prless: ${server.url}`);
    const dashPath = await shell(binary, ['--no-open', '--', '-project'], { cwd: root, env, timeout: 10_000 });
    expect(dashPath.stderr).toBe('');
    expect(dashPath.stdout).toContain('(added to the prless server that is already running)');
    const repos = await (await fetch(`http://127.0.0.1:${server.port}/api/repos`, { headers: { [KEY_HEADER]: serverKey(dir) } })).json();
    expect(repos).toEqual(expect.arrayContaining([expect.objectContaining({ path: nested })]));
    expect(repos).toHaveLength(2);
  } finally {
    await server.close?.();
    await rm(dir, { recursive: true, force: true });
  }
});

it('routes a parser help exit through the CLI lifecycle with status zero', async () => {
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    const cliProcess = { on: vi.fn(), exit: vi.fn() };
    await runCli(['--help'], cliProcess);
    expect(cliProcess.exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(cliProcess.on).not.toHaveBeenCalled();
  } finally {
    stdout.mockRestore();
  }
});

it('takes the --version it prints from package.json in the composition root', async () => {
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    const cliProcess = { on: vi.fn(), exit: vi.fn() };
    await runCli(['--version'], cliProcess);
    expect(stdout).toHaveBeenCalledWith(`${await packageVersion()}\n`);
    expect(cliProcess.exit).toHaveBeenCalledExactlyOnceWith(0);
  } finally {
    stdout.mockRestore();
  }
});

it('reports the package.json version from the built binary, for --version and the MCP server', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'prless-version-'));
  try {
    const env = { ...process.env, PRLESS_DATA_DIR: join(cwd, 'data') };
    const version = await packageVersion();
    const { stdout } = await shell(binary, ['--version'], { cwd, env, timeout: 10_000 });
    expect(stdout).toBe(`${version}\n`);

    const mcp = spawn(binary, ['mcp'], { cwd, env, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    mcp.stdout.on('data', (chunk) => { out += String(chunk); });
    const closed = new Promise((done) => mcp.once('close', done));
    mcp.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })}\n`);
    await closed;
    expect(JSON.parse(out.trim())).toMatchObject({ id: 1, result: { serverInfo: { name: 'prless', version } } });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
