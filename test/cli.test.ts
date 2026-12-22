import { KEY_HEADER, serverKey } from '../src/adapters/out/filesystem/server-key';
import { describe, it, expect, afterEach, vi } from 'vitest';
import net from 'node:net';
import { createServer } from 'node:http';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultDataDir, review, runCli } from '../src/bootstrap/cli';
import { PROTOCOL } from '../src/adapters/out/local/server-info';
import { createApp } from '../src/bootstrap/server';
import { assertGitRepo } from '../src/adapters/out/git/git';
import { createLocalReview } from '../src/adapters/out/local/review-runtime';
import { makeTmpRepo } from './helpers/tmpRepo';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
const dataDir = () => mkdtemp(join(tmpdir(), 'reviewer-cli-'));
const base = { open: false };

describe('review()', () => {
  it('falls back to the standard data directory with no environment override', () => {
    vi.stubEnv('PRLESS_DATA_DIR', undefined);
    const expected = process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'prless')
      : join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'prless');
    expect(defaultDataDir()).toBe(expected);
  });

  it('starts a server and writes server.json', async () => {
    const dir = await dataDir();
    const repo = await makeTmpRepo({ 'a.txt': 'x\n' });
    const r = await review(repo.dir, { ...base, dataDir: dir, preferredPort: 0 });
    closers.push(r.close!);
    expect(r.reused).toBe(false);
    expect(r.url).toBe(`http://127.0.0.1:${r.port}/?repo=${r.repoId}#key=${serverKey(dir)}`);
    const info = JSON.parse(await readFile(join(dir, 'server.json'), 'utf8'));
    expect(info).toMatchObject({ port: r.port, pid: process.pid });
    expect((await fetch(`http://127.0.0.1:${r.port}/api/repos`, { headers: { [KEY_HEADER]: serverKey(dir) } })).status).toBe(200);
  });

  it('hands the review URL to the browser opener unless opening is turned off', async () => {
    const dir = await dataDir();
    const repo = await makeTmpRepo({ 'a.txt': 'x\n' });
    const openBrowser = vi.fn(async () => ({ status: 'skipped' as const, reason: 'ci' as const }));
    const local = createLocalReview({ createApp, assertGitRepo, openBrowser });
    const r = await local(repo.dir, { dataDir: dir, preferredPort: 0 });
    closers.push(r.close!);
    expect(openBrowser).toHaveBeenCalledExactlyOnceWith(r.url);
    await local(repo.dir, { dataDir: dir, preferredPort: 0, open: false });
    expect(openBrowser).toHaveBeenCalledOnce();
  });

  it('second invocation reuses the running server', async () => {
    const dir = await dataDir();
    const a = await makeTmpRepo({ 'a.txt': 'x\n' });
    const b = await makeTmpRepo({ 'b.txt': 'y\n' });
    const first = await review(a.dir, { ...base, dataDir: dir, preferredPort: 0 });
    closers.push(first.close!);
    const second = await review(b.dir, { ...base, dataDir: dir, preferredPort: 0 });
    expect(second.reused).toBe(true);
    expect(second.port).toBe(first.port);
    const list = await (await fetch(`http://127.0.0.1:${first.port}/api/repos`, { headers: { [KEY_HEADER]: serverKey(dir) } })).json();
    expect(list.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([first.repoId, second.repoId]));
  });

  it('stale server.json (dead pid) is replaced', async () => {
    const dir = await dataDir();
    await writeFile(join(dir, 'server.json'), JSON.stringify({ port: 1, pid: 999999 }));
    const repo = await makeTmpRepo({ 'a.txt': 'x\n' });
    const r = await review(repo.dir, { ...base, dataDir: dir, preferredPort: 0 });
    closers.push(r.close!);
    expect(r.reused).toBe(false);
    expect(JSON.parse(await readFile(join(dir, 'server.json'), 'utf8')).port).toBe(r.port);
  });

  it('non-git path rejects with a readable message', async () => {
    const dir = await dataDir();
    const notRepo = await mkdtemp(join(tmpdir(), 'reviewer-nogit-'));
    await expect(review(notRepo, { ...base, dataDir: dir, preferredPort: 0 })).rejects.toThrow(/not a git repository/);
  });

  it('does not remove a server record replaced by another process', async () => {
    const dir = await dataDir();
    const repo = await makeTmpRepo({ 'a.txt': 'file\n' });
    const active = await review(repo.dir, { ...base, dataDir: dir, preferredPort: 0 });
    const replacement = { pid: process.pid + 1, port: 51001 };
    try {
      const record = join(dir, 'server.json');
      await writeFile(record, JSON.stringify(replacement));
      await active.close?.();
      expect(JSON.parse(await readFile(record, 'utf8'))).toEqual(replacement);
    } finally {
      await active.close?.();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('propagates bind errors other than an occupied port', async () => {
    const dir = await dataDir();
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await expect(review(repo.dir, { ...base, dataDir: dir, preferredPort: -1 })).rejects.toMatchObject({ code: 'ERR_SOCKET_BAD_PORT' });
    await expect(readFile(join(dir, 'server.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('falls back to a free port when the preferred port is busy', async () => {
    const blocker = net.createServer();
    await new Promise<void>((ok) => blocker.listen(0, '127.0.0.1', () => ok()));
    const busy = (blocker.address() as net.AddressInfo).port;
    closers.push(() => new Promise<void>((ok) => blocker.close(() => ok())));
    const repo = await makeTmpRepo({ 'a.txt': 'x\n' });
    const r = await review(repo.dir, { ...base, dataDir: await dataDir(), preferredPort: busy });
    closers.push(r.close!);
    expect(r.port).not.toBe(busy);
    expect(r.port).toBeGreaterThan(0);
  });
});


describe('the CLI entry point', () => {
  it('prints its server address, reuses that server and closes it on termination', async () => {
    const dir = await dataDir();
    vi.stubEnv('PRLESS_DATA_DIR', dir);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const cliProcess = {
      on: vi.fn<(signal: 'SIGINT' | 'SIGTERM', listener: () => Promise<void>) => void>(),
      exit: vi.fn<(code: number) => void>(),
    };
    const repo = await makeTmpRepo({ 'a.txt': 'file\n' });
    await runCli([repo.dir, '--no-open'], cliProcess);
    const stop = cliProcess.on.mock.calls.find(([signal]) => signal === 'SIGTERM')?.[1];
    expect(stop).toBeTypeOf('function');
    closers.push(stop!);
    expect(cliProcess.on).toHaveBeenCalledWith('SIGINT', stop);
    const info = JSON.parse(await readFile(join(dir, 'server.json'), 'utf8'));
    const response = await fetch(`http://127.0.0.1:${info.port}/api/repos`, { headers: { [KEY_HEADER]: serverKey(dir) } });
    expect(response.ok).toBe(true);
    const repos = await response.json();
    expect(repos).toHaveLength(1);
    expect(log).toHaveBeenCalledWith(`prless: http://127.0.0.1:${info.port}/?repo=${repos[0].id}#key=${serverKey(dir)}`);
    expect(log).toHaveBeenCalledWith('Press Ctrl-C to stop.');

    const reused = { on: vi.fn(), exit: vi.fn() };
    await runCli([repo.dir, '--no-open'], reused);
    expect(log).toHaveBeenCalledWith('(added to the prless server that is already running)');
    expect(reused.on).not.toHaveBeenCalled();
    expect(reused.exit).not.toHaveBeenCalled();

    closers.pop();
    await stop!();
    expect(cliProcess.exit).toHaveBeenCalledExactlyOnceWith(0);
    await expect(readFile(join(dir, 'server.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fetch(`http://127.0.0.1:${info.port}/api/repos`, { headers: { [KEY_HEADER]: serverKey(dir) } })).rejects.toThrow();
  });

  it('opens the review URL by default', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'file\n' });
    const dir = await dataDir();
    const opener = join(dir, process.platform === 'darwin' ? 'open' : 'xdg-open');
    const marker = join(dir, 'opened-url');
    await writeFile(opener, '#!/bin/sh\nprintf "%s" "$1" > "$REVIEWER_TEST_OPENED_URL"\n');
    await chmod(opener, 0o755);
    vi.stubEnv('PATH', `${dir}:${process.env.PATH ?? ''}`);
    vi.stubEnv('PRLESS_DATA_DIR', dir);
    vi.stubEnv('REVIEWER_TEST_OPENED_URL', marker);
    // The opener skips headless sessions; this one runs a stand-in command that only records the URL.
    for (const name of ['PRLESS_NO_OPEN', 'CI', 'SSH_CONNECTION', 'SSH_TTY']) vi.stubEnv(name, '');
    vi.stubEnv('DISPLAY', ':0');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const server = await review(repo.dir, { ...base, dataDir: dir, preferredPort: 0 });
    try {
      const cliProcess = { on: vi.fn(), exit: vi.fn() };
      await runCli([repo.dir], cliProcess);
      await vi.waitFor(async () => expect(await readFile(marker, 'utf8')).toBe(server.url));
      expect(cliProcess.exit).not.toHaveBeenCalled();
      await rm(marker);
      const reused = await review(repo.dir, { dataDir: dir });
      expect(reused.reused).toBe(true);
      await vi.waitFor(async () => expect(await readFile(marker, 'utf8')).toBe(server.url));
    } finally {
      await server.close?.();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('runs agent commands with the client wired to the data directory', async () => {
    const dir = await dataDir();
    vi.stubEnv('PRLESS_DATA_DIR', dir);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const cliProcess = { on: vi.fn(), exit: vi.fn() };
    await runCli(['--agent', 'list', '--all'], cliProcess);
    expect(cliProcess.exit).not.toHaveBeenCalled();
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual({ kind: 'reviews', reviews: [] });
  });

  it('reports an invalid repo and exits with status 1 without registering signal handlers', async () => {
    const dir = await dataDir();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const cliProcess = { on: vi.fn(), exit: vi.fn() };
    await runCli([dir, '--no-open'], cliProcess);
    expect(error).toHaveBeenCalledWith(`prless: ${dir} is not a git repository`);
    expect(cliProcess.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(cliProcess.on).not.toHaveBeenCalled();
  });

  it.each([
    [422, { error: 'Repository rejected' }, 'Repository rejected'],
    [422, {}, 'Could not register the repository'],
    [200, {}, 'Could not register the repository'],
  ])('reports registration failures returned by an existing server (%s)', async (status, body, message) => {
    const dir = await dataDir();
    const server = createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      if (request.method === 'POST') {
        response.statusCode = status;
        response.end(JSON.stringify(body));
      } else {
        response.end(JSON.stringify({ protocol: PROTOCOL, pid: process.pid }));
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>(resolve => server.close(() => resolve())));
    const { port } = server.address() as net.AddressInfo;
    await writeFile(join(dir, 'server.json'), JSON.stringify({ port, pid: process.pid }));
    const repo = await makeTmpRepo({ 'a.txt': 'file\n' });
    await expect(review(repo.dir, { ...base, dataDir: dir })).rejects.toThrow(message);
  });
});
