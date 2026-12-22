import { PROTOCOL } from '../src/adapters/out/local/server-info';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { checkoutRoot } from '../src/adapters/out/git/git';
import { createAgentClient, daemonSpawnArgs } from '../src/adapters/out/http/agent-cli-client';
import { startAgentDaemon } from '../src/bootstrap/agent-daemon';
import { makeTmpRepo } from './helpers/tmpRepo';

const deps = { checkoutRoot, openBrowser: async () => ({ status: 'opened' as const }) };

it('uses the bundled agent-daemon.mjs when running from a compiled .mjs entry', () => {
  const { daemon, args } = daemonSpawnArgs('file:///app/dist/cli/cli.mjs', '/tmp/data');
  expect(daemon).toBe('/app/dist/cli/agent-daemon.mjs');
  expect(args).toEqual(['/app/dist/cli/agent-daemon.mjs', '/tmp/data']);
});

it('serializes concurrent in-process client startup and adopts one ready daemon', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-start-'));
  const repo = await makeTmpRepo({ 'a.txt': 'initial\n' });
  const metadataPath = join(dataDir, 'server.json');
  let daemon: number | undefined;
  try {
    await writeFile(metadataPath, JSON.stringify({ port: 0, pid: -1 }));
    const a = createAgentClient(dataDir, deps);
    const b = createAgentClient(dataDir, deps);
    const [first, second] = await Promise.all([a.join(repo.dir, { forceNew: true, open: false }), b.join(repo.dir, { forceNew: true, open: false })]);
    const server = JSON.parse(await readFile(metadataPath, 'utf8')) as { pid: number; port: number };
    daemon = server.pid;
    expect(first.reviewId).not.toBe(second.reviewId);
    expect(new URL(first.url!).origin).toBe(`http://127.0.0.1:${server.port}`);
    expect(new URL(second.url!).origin).toBe(new URL(first.url!).origin);
    expect((await readdir(dataDir)).sort()).not.toContain('agent-start.lock');
    await writeFile(join(dataDir, 'agent-bindings', `${first.reviewId}.json`), JSON.stringify({ reviewId: first.reviewId, agentToken: 'wrong' }));
    await expect(a.wait(first.reviewId, new AbortController().signal)).rejects.toThrow('Invalid local agent credentials');
  } finally {
    if (daemon) {
      process.kill(daemon, 'SIGTERM');
      await vi.waitFor(async () => expect(await readdir(dataDir)).not.toContain('server.json'));
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('restores the previous origin when available and falls back when another local process owns the port', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-port-'));
  const anotherDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-other-port-'));
  const a = await startAgentDaemon(dataDir);
  try {
    await writeFile(join(anotherDir, 'agent-server-port.json'), JSON.stringify({ port: a.port }));
    const b = await startAgentDaemon(anotherDir);
    try {
      expect(b.port).not.toBe(a.port);
      expect(await (await fetch(`http://127.0.0.1:${b.port}/api/agent/health`)).json())
        .toEqual({ protocol: PROTOCOL, pid: process.pid });
    } finally {
      await b.close();
    }
    await a.close();
    const restarted = await startAgentDaemon(dataDir);
    expect(restarted.port).toBe(a.port);
    await restarted.close();
  } finally {
    await a.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(anotherDir, { recursive: true, force: true });
  }
});
