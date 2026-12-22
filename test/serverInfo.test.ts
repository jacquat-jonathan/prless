import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { isRunning, PROTOCOL, readServerInfo, serverHealth } from '../src/adapters/out/local/server-info';
import { isStaleLock, startLockFile, takeStartLock } from '../src/adapters/out/local/start-lock';
import { runDoctor } from '../src/adapters/in/cli/commands';

const tmp = () => mkdtemp(join(tmpdir(), 'reviewer-info-'));

describe('server record', () => {
  it('tells an absent record from one that cannot be used', async () => {
    const dir = await tmp();
    expect(readServerInfo(dir)).toBeNull();
    for (const bad of ['{', 'null', '{"port":0,"pid":1}', '{"port":70000,"pid":1}', '{"port":5}']) {
      await writeFile(join(dir, 'server.json'), bad);
      expect(readServerInfo(dir)).toBe('corrupt');
    }
    await writeFile(join(dir, 'server.json'), '{"port":5,"pid":6}');
    expect(readServerInfo(dir)).toEqual({ port: 5, pid: 6 });
  });

  it('counts a server as running only when it is the recorded process', async () => {
    let body = JSON.stringify({ protocol: PROTOCOL, pid: 42 });
    const server = http.createServer((_, res) => res.end(body));
    await new Promise<void>((ok) => { server.listen(0, '127.0.0.1', ok); });
    const { port } = server.address() as AddressInfo;
    try {
      expect(await isRunning({ port, pid: 42 })).toBe(true);
      expect(await isRunning({ port, pid: 43 })).toBe(false);
      body = '{"hello":"another program"}';
      expect(await serverHealth(port)).toBeNull();
    } finally {
      server.close();
    }
    expect(await isRunning({ port, pid: 42 })).toBe(false);
  });
});

describe('start lock', () => {
  it('is held by one process at a time and released', async () => {
    const dir = await tmp();
    const lock = await takeStartLock(dir);
    expect(await readFile(startLockFile(dir), 'utf8')).toBe(String(process.pid));
    expect(await takeStartLock(dir)).toBeNull();
    await lock!.release();
    expect(await readdir(dir)).toEqual([]);
  });

  it('is taken over from a dead process, and from a start that is too old', async () => {
    const dir = await tmp();
    const file = startLockFile(dir);
    const { pid } = spawnSync(process.execPath, ['-e', '']);
    await writeFile(file, String(pid));
    expect(await isStaleLock(file)).toBe(true);
    const taken = await takeStartLock(dir);
    expect(taken).not.toBeNull();
    await taken!.release();
    // Locks written by older versions are empty: only their age tells.
    await writeFile(file, '');
    expect(await takeStartLock(dir)).toBeNull();
    await utimes(file, new Date(0), new Date(0));
    expect(await takeStartLock(dir)).not.toBeNull();
    expect(await readdir(dir)).toEqual(['agent-start.lock']);
  });

  it('is reported by doctor when stale, and removed with --fix', async () => {
    const dir = await tmp();
    await writeFile(startLockFile(dir), '');
    await utimes(startLockFile(dir), new Date(0), new Date(0));
    const lines: string[] = [];
    await runDoctor({ dataDir: dir, homeDir: dir }, (l) => lines.push(l));
    expect(lines).toContainEqual(expect.stringContaining('✗ Start lock'));
    await runDoctor({ dataDir: dir, homeDir: dir, fix: true }, (l) => lines.push(l));
    expect(lines).toContainEqual(expect.stringContaining('✓ Start lock'));
    expect(await readdir(dir)).toEqual([]);
  });
});
