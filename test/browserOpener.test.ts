import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { execFile, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { createBrowserOpener } from '../src/adapters/out/os/browser-opener';

const execute = promisify(execFile);
const url = 'http://127.0.0.1:51000/?repo=r&review=v#reviewer=secret-token';

function fakeSpawn() {
  const children: (EventEmitter & { unref: () => void })[] = [];
  const spawn = vi.fn((_command: string, _args: string[], _options: SpawnOptions) => {
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    children.push(child);
    return child as unknown as ChildProcess;
  });
  return { spawn, children };
}

afterEach(() => {
  vi.useRealTimers();
});

it.each([
  { reason: 'disabled', platform: 'darwin', env: { PRLESS_NO_OPEN: '1' } },
  { reason: 'disabled', platform: 'linux', env: { PRLESS_NO_OPEN: 'yes', DISPLAY: ':0', CI: 'true' } },
  { reason: 'ci', platform: 'darwin', env: { CI: 'true', SSH_TTY: '/dev/ttys001' } },
  { reason: 'ssh', platform: 'darwin', env: { SSH_CONNECTION: '10.0.0.1 22 10.0.0.2 22' } },
  { reason: 'ssh', platform: 'linux', env: { SSH_TTY: '/dev/pts/0', DISPLAY: ':0' } },
  { reason: 'no-display', platform: 'linux', env: {} },
  { reason: 'no-display', platform: 'linux', env: { DISPLAY: '', WAYLAND_DISPLAY: '' } },
] as const)('skips opening with reason $reason', async ({ reason, platform, env }) => {
  const { spawn } = fakeSpawn();
  const open = createBrowserOpener({ platform, env, spawn });
  expect(await open(url)).toEqual({ status: 'skipped', reason });
  expect(spawn).not.toHaveBeenCalled();
});

it.each([
  { platform: 'darwin', env: {}, command: 'open' },
  { platform: 'darwin', env: { PRLESS_NO_OPEN: '0', CI: 'false' }, command: 'open' },
  { platform: 'linux', env: { DISPLAY: ':0' }, command: 'xdg-open' },
  { platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0', CI: '0', PRLESS_NO_OPEN: '' }, command: 'xdg-open' },
  { platform: 'freebsd', env: {}, command: 'xdg-open' },
] as const)('opens with $command on $platform, passing the whole URL as one argument', async ({ platform, env, command }) => {
  const { spawn, children } = fakeSpawn();
  const open = createBrowserOpener({ platform, env, spawn });
  const result = open(url);
  expect(spawn).toHaveBeenCalledExactlyOnceWith(command, [url], expect.objectContaining({ stdio: 'ignore', env }));
  children[0].emit('exit', 0, null);
  expect(await result).toEqual({ status: 'opened' });
});

it('opens on Windows without a shell, which would split the URL at "&"', async () => {
  const { spawn, children } = fakeSpawn();
  const result = createBrowserOpener({ platform: 'win32', env: {}, spawn })(url);
  expect(spawn).toHaveBeenCalledExactlyOnceWith('rundll32', ['url.dll,FileProtocolHandler', url], expect.anything());
  children[0].emit('exit', 0, null);
  expect(await result).toEqual({ status: 'opened' });
});

it('keeps an awaited opener referenced until it settles, and lets a background one go at once', async () => {
  vi.useFakeTimers();
  const { spawn, children } = fakeSpawn();
  const awaited = createBrowserOpener({ platform: 'darwin', env: {}, spawn })(url);
  expect(children[0].unref).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(await awaited).toEqual({ status: 'opened' });
  // Still running after the grace period: the process may now exit without it.
  expect(children[0].unref).toHaveBeenCalledOnce();

  const background = createBrowserOpener({ platform: 'darwin', env: {}, spawn, background: true })(url);
  expect(children[1].unref).toHaveBeenCalledOnce();
  children[1].emit('exit', 0, null);
  expect(await background).toEqual({ status: 'opened' });
});

it('keeps the process alive until an awaited opener settles', async () => {
  const bin = await mkdtemp(join(tmpdir(), 'prless-slow-opener-'));
  try {
    // A harmless stand-in for xdg-open that takes a moment and opens nothing.
    await writeFile(join(bin, 'xdg-open'), '#!/bin/sh\nsleep 0.3\nexit 0\n', { mode: 0o755 });
    const opener = pathToFileURL(resolve(import.meta.dirname, '../src/adapters/out/os/browser-opener.ts')).href;
    const script = `const { createBrowserOpener } = await import(${JSON.stringify(opener)});
      const open = createBrowserOpener({ platform: 'linux', env: { DISPLAY: ':0', PATH: ${JSON.stringify(bin)} } });
      void open('http://127.0.0.1:1/').then(result => console.log(JSON.stringify(result)));`;
    const { stdout } = await execute(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { timeout: 10_000 });
    expect(JSON.parse(stdout)).toEqual({ status: 'opened' });
  } finally {
    await rm(bin, { recursive: true, force: true });
  }
});

it('reports a non-zero exit, a signal and a failure to start as failed', async () => {
  const { spawn, children } = fakeSpawn();
  const open = createBrowserOpener({ platform: 'linux', env: { DISPLAY: ':0' }, spawn });
  const exited = open(url);
  children[0].emit('exit', 3, null);
  expect(await exited).toEqual({ status: 'failed', reason: 'xdg-open exited with code 3' });
  const killed = open(url);
  children[1].emit('exit', null, 'SIGTERM');
  expect(await killed).toEqual({ status: 'failed', reason: 'xdg-open was stopped by SIGTERM' });
  const missing = open(url);
  children[2].emit('error', Object.assign(new Error('spawn xdg-open ENOENT'), { code: 'ENOENT' }));
  children[2].emit('exit', -2, null);
  expect(await missing).toEqual({ status: 'failed', reason: 'xdg-open was not found' });
  const denied = open(url);
  children[3].emit('error', Object.assign(new Error('spawn xdg-open EACCES'), { code: 'EACCES' }));
  expect(await denied).toEqual({ status: 'failed', reason: 'spawn xdg-open EACCES' });
  const throwing = createBrowserOpener({
    platform: 'darwin', env: {}, spawn: () => { throw new Error('spawn failed'); },
  });
  expect(await throwing(url)).toEqual({ status: 'failed', reason: 'spawn failed' });
});

it('counts an opener still running after three seconds as opened', async () => {
  vi.useFakeTimers();
  const { spawn, children } = fakeSpawn();
  const open = createBrowserOpener({ platform: 'darwin', env: {}, spawn });
  const settled = vi.fn();
  void open(url).then(settled);
  await vi.advanceTimersByTimeAsync(2_999);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledExactlyOnceWith({ status: 'opened' });
  children[0].emit('exit', 1, null);
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('clears its timer once the opener exits', async () => {
  vi.useFakeTimers();
  const { spawn, children } = fakeSpawn();
  const result = createBrowserOpener({ platform: 'darwin', env: {}, spawn })(url);
  expect(vi.getTimerCount()).toBe(1);
  children[0].emit('exit', 0, null);
  expect(await result).toEqual({ status: 'opened' });
  expect(vi.getTimerCount()).toBe(0);
});

it('fails with the real spawn when the opener is not installed', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'prless-no-opener-'));
  try {
    const open = createBrowserOpener({ platform: 'linux', env: { DISPLAY: ':0', PATH: empty } });
    expect(await open(url)).toEqual({ status: 'failed', reason: 'xdg-open was not found' });
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
});
