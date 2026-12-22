import { KEY_HEADER, serverKey } from '../src/adapters/out/filesystem/server-key';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { checkoutRoot } from '../src/adapters/out/git/git';
import type { BrowserOpen } from '../src/adapters/out/os/browser-opener';
import { createAgentClient } from '../src/adapters/out/http/agent-cli-client';
import { makeTmpRepo } from './helpers/tmpRepo';

let dataDir: string;
let daemon: number | undefined;
const openBrowser = vi.fn(async (_url: string): Promise<BrowserOpen> => ({ status: 'opened' }));
const client = () => createAgentClient(dataDir, { checkoutRoot, openBrowser });

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'prless-agent-reuse-'));
});

beforeEach(() => {
  openBrowser.mockClear();
});

afterAll(async () => {
  if (daemon) {
    process.kill(daemon, 'SIGTERM');
    await vi.waitFor(async () => expect(await readdir(dataDir)).not.toContain('server.json'), { timeout: 3_000 });
  }
  await rm(dataDir, { recursive: true, force: true });
});

async function changedRepo() {
  const repo = await makeTmpRepo({ 'a.txt': 'before\n', 'src/b.txt': 'b\n' });
  await writeFile(join(repo.dir, 'a.txt'), 'after\n');
  return repo;
}

async function rememberDaemon() {
  daemon ??= (JSON.parse(await readFile(join(dataDir, 'server.json'), 'utf8')) as { pid: number }).pid;
}

/** The reviewer side of a link: its origin, repo and bearer token. */
function reviewer(url: string) {
  const parsed = new URL(url);
  const token = new URLSearchParams(parsed.hash.slice(1)).get('reviewer') ?? '';
  const reviewId = parsed.searchParams.get('review') ?? '';
  const repoId = parsed.searchParams.get('repo') ?? '';
  async function call(path: string, body?: unknown) {
    return fetch(parsed.origin + path, body === undefined
      ? { headers: { authorization: `Bearer ${token}` } }
      : { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  }
  return {
    token,
    inspect: () => call(`/api/agent/reviews/${reviewId}`),
    comment: (text: string) => call(`/api/repos/${repoId}/comments?review=${reviewId}`, { scope: 'overall', text }),
    close: () => call(`/api/agent/reviews/${reviewId}/close`, { verdict: 'dismissed' }),
  };
}

async function storedDigests(reviewId: string): Promise<number> {
  const stored = JSON.parse(await readFile(join(dataDir, 'agent-reviews', `${reviewId}.json`), 'utf8')) as { reviewerDigests: string[] };
  return stored.reviewerDigests.length;
}

it('reuses the open review of a checkout, minting and opening a fresh link while no reviewer is connected', async () => {
  const repo = await changedRepo();
  const agent = client();
  const first = await agent.join(repo.dir);
  await rememberDaemon();
  expect(first).toEqual({
    reviewId: expect.any(String), url: expect.any(String), reused: false, invited: false, activeBatchId: null, browser: { status: 'opened' },
    target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'main', notesWanted: false,
  });
  expect(openBrowser).toHaveBeenCalledExactlyOnceWith(first.url);
  const binding = JSON.parse(await readFile(join(dataDir, 'agent-bindings', `${first.reviewId}.json`), 'utf8')) as Record<string, unknown>;
  expect(binding).toEqual({
    reviewId: first.reviewId, agentToken: expect.any(String), repoId: expect.any(String),
    repoPath: await realpath(repo.dir), createdAt: expect.any(String),
  });

  const second = await agent.join(repo.dir);
  expect(second).toEqual({
    reviewId: first.reviewId, url: expect.any(String), reused: true, invited: false, activeBatchId: null, browser: { status: 'opened' },
    target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'main', notesWanted: false,
  });
  expect(second.url).not.toBe(first.url);
  expect(openBrowser).toHaveBeenLastCalledWith(second.url);
  expect((await reviewer(first.url!).inspect()).status).toBe(200);
  expect((await reviewer(second.url!).inspect()).status).toBe(200);

  const subdirectory = await agent.join(join(repo.dir, 'src'), { open: false });
  expect(subdirectory).toMatchObject({ reviewId: first.reviewId, reused: true });
});

it('does not mint a link or open the browser when a reviewer tab is connected', async () => {
  const repo = await changedRepo();
  const agent = client();
  const first = await agent.join(repo.dir);
  await rememberDaemon();
  expect((await reviewer(first.url!).inspect()).status).toBe(200);
  const digests = await storedDigests(first.reviewId);
  openBrowser.mockClear();
  expect(await agent.join(repo.dir)).toEqual({
    reviewId: first.reviewId, url: null, reused: true, invited: false, activeBatchId: null,
    browser: { status: 'skipped', reason: 'reviewer-connected' },
    target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'main', notesWanted: false,
  });
  expect(openBrowser).not.toHaveBeenCalled();
  expect(await storedDigests(first.reviewId)).toBe(digests);
});

it('reports a batch that is waiting when it reuses a review', async () => {
  const repo = await changedRepo();
  const agent = client();
  const first = await agent.join(repo.dir, { open: false });
  await rememberDaemon();
  const page = reviewer(first.url!);
  const comment = await (await page.comment('Explain this')).json() as { id: string };
  const sent = await (await fetch(new URL(`/api/agent/reviews/${first.reviewId}/send`, first.url!), {
    method: 'POST', headers: { authorization: `Bearer ${page.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ids: [comment.id] }),
  })).json() as { batchId: string };
  const again = await agent.join(repo.dir, { open: false });
  expect(again).toMatchObject({ reviewId: first.reviewId, reused: true, activeBatchId: sent.batchId, browser: { status: 'skipped', reason: 'disabled' } });
});

it('reuses through a symlink but not across worktrees, closed reviews, or when forced to start anew', async () => {
  const repo = await changedRepo();
  const agent = client();
  const first = await agent.join(repo.dir, { open: false });
  await rememberDaemon();
  expect(first.browser).toEqual({ status: 'skipped', reason: 'disabled' });
  expect(openBrowser).not.toHaveBeenCalled();

  const link = join(await mkdtemp(join(tmpdir(), 'prless-link-')), 'checkout');
  await symlink(repo.dir, link);
  expect((await agent.join(link, { open: false })).reviewId).toBe(first.reviewId);

  const worktree = join(await mkdtemp(join(tmpdir(), 'prless-worktree-')), 'wt');
  await repo.git('worktree', 'add', '-q', '-b', 'other', worktree);
  const separate = await agent.join(worktree, { open: false });
  expect(separate.reviewId).not.toBe(first.reviewId);
  expect(separate.reused).toBe(false);

  const forced = await agent.join(repo.dir, { forceNew: true, open: false });
  expect(forced).toMatchObject({ reused: false, activeBatchId: null });
  expect(forced.reviewId).not.toBe(first.reviewId);

  for (const id of [first, forced]) expect((await reviewer(id.url!).close()).status).toBe(200);
  const fresh = await agent.join(repo.dir, { open: false });
  expect(fresh.reused).toBe(false);
  expect([first.reviewId, forced.reviewId]).not.toContain(fresh.reviewId);
});

it('picks the most recently updated of several open reviews', async () => {
  const repo = await changedRepo();
  const agent = client();
  const older = await agent.join(repo.dir, { open: false });
  await rememberDaemon();
  const newer = await agent.join(repo.dir, { forceNew: true, open: false });
  expect((await agent.join(repo.dir, { open: false })).reviewId).toBe(newer.reviewId);
  await new Promise(resolve => setTimeout(resolve, 5));
  expect((await reviewer(older.url!).comment('Touch the older review')).status).toBe(200);
  expect((await agent.join(repo.dir, { open: false })).reviewId).toBe(older.reviewId);
});

it('finds reviews of old bindings through status and skips unreadable bindings and lost reviews', async () => {
  const repo = await changedRepo();
  const agent = client();
  const first = await agent.join(repo.dir, { open: false });
  await rememberDaemon();
  const bindings = join(dataDir, 'agent-bindings');
  const binding = JSON.parse(await readFile(join(bindings, `${first.reviewId}.json`), 'utf8')) as { agentToken: string };
  await writeFile(join(bindings, `${first.reviewId}.json`), JSON.stringify({ reviewId: first.reviewId, agentToken: binding.agentToken }));
  await writeFile(join(bindings, 'corrupt.json'), '{');
  await writeFile(join(bindings, `${randomUUID()}.json`), JSON.stringify({ reviewId: 'not-an-id', agentToken: binding.agentToken }));
  const vanished = randomUUID();
  await writeFile(join(bindings, `${vanished}.json`), JSON.stringify({ reviewId: vanished, agentToken: binding.agentToken }));
  const other = await agent.join(repo.dir, { forceNew: true, open: false });
  await writeFile(join(bindings, `${other.reviewId}.json`), JSON.stringify({ reviewId: other.reviewId, agentToken: 'b'.repeat(43) }));
  await mkdir(join(bindings, 'directory.json'));
  await writeFile(join(bindings, 'notes.txt'), 'ignored');
  expect((await agent.join(repo.dir, { open: false })).reviewId).toBe(first.reviewId);
  expect((await agent.list({ path: repo.dir })).map(review => review.reviewId)).toEqual([first.reviewId]);
  for (const name of ['corrupt.json', `${vanished}.json`, 'notes.txt']) await rm(join(bindings, name));
  await rm(join(bindings, 'directory.json'), { recursive: true });
});

it('lists the open reviews of a checkout by default and every review with all, newest first', async () => {
  const repo = await changedRepo();
  const elsewhere = await changedRepo();
  const agent = client();
  const closed = await agent.join(repo.dir, { open: false });
  await rememberDaemon();
  expect((await reviewer(closed.url!).close()).status).toBe(200);
  const open = await agent.join(repo.dir, { open: false });
  const other = await agent.join(elsewhere.dir, { open: false });
  const listed = await agent.list({ path: join(repo.dir, 'src') });
  expect(listed).toEqual([expect.objectContaining({
    reviewId: open.reviewId, repoPath: await realpath(repo.dir), closed: false, reviewerConnected: false, rounds: 0, openComments: 0,
  })]);
  const all = (await agent.list({ all: true })).map(review => review.reviewId);
  expect(all).toEqual(expect.arrayContaining([closed.reviewId, open.reviewId, other.reviewId]));
  expect(all.indexOf(other.reviewId)).toBeLessThan(all.indexOf(open.reviewId));
  expect(all.indexOf(open.reviewId)).toBeLessThan(all.indexOf(closed.reviewId));
  await expect(agent.list({ path: await mkdtemp(join(tmpdir(), 'prless-not-a-repo-')) })).rejects.toThrow('not a git repository');
});

it('lists nothing before the first join', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'prless-agent-empty-'));
  try {
    const agent = createAgentClient(empty, { checkoutRoot, openBrowser });
    await expect(agent.list({ all: true })).resolves.toEqual([]);
    expect(await readdir(empty)).toEqual([]);
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
});

it('reopens a review with a fresh link, opening it unless told not to', async () => {
  const repo = await changedRepo();
  const agent = client();
  const { reviewId } = await agent.join(repo.dir, { open: false });
  await rememberDaemon();
  const reopened = await agent.reopen(reviewId);
  expect(reopened).toEqual({ reviewId, url: expect.any(String), browser: { status: 'opened' } });
  expect(openBrowser).toHaveBeenCalledExactlyOnceWith(reopened.url);
  expect((await reviewer(reopened.url).inspect()).status).toBe(200);
  // Reopening always mints, even with a reviewer connected.
  const quiet = await agent.reopen(reviewId, { open: false });
  expect(quiet.browser).toEqual({ status: 'skipped', reason: 'disabled' });
  expect(quiet.url).not.toBe(reopened.url);
  expect(openBrowser).toHaveBeenCalledOnce();
  await expect(agent.reopen(randomUUID())).rejects.toThrow('No local agent credentials');
});

it('returns superseded to the earlier waiter without waiting again', async () => {
  const repo = await changedRepo();
  const agent = client();
  const { reviewId } = await agent.join(repo.dir, { open: false });
  await rememberDaemon();
  const earlier = agent.wait(reviewId, new AbortController().signal);
  await new Promise(resolve => setTimeout(resolve, 200));
  const later = new AbortController();
  const newer = agent.wait(reviewId, later.signal).catch(() => undefined);
  expect(await earlier).toEqual({ kind: 'superseded', reviewId });
  later.abort();
  await newer;
});

it('refuses a server that speaks an older protocol and starts its own', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'prless-agent-protocol-'));
  let joins = 0;
  const server = createServer((request, response) => {
    if (request.url !== '/api/agent/health') joins++;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ protocol: 2, pid: process.pid }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  let started: number | undefined;
  try {
    await writeFile(join(directory, 'server.json'), JSON.stringify({ port, pid: process.pid }));
    const repo = await changedRepo();
    const joined = await createAgentClient(directory, { checkoutRoot, openBrowser }).join(repo.dir, { open: false });
    started = (JSON.parse(await readFile(join(directory, 'server.json'), 'utf8')) as { pid: number }).pid;
    expect(started).not.toBe(process.pid);
    expect(new URL(joined.url!).port).not.toBe(String(port));
    expect(joins).toBe(0);
  } finally {
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    if (started) {
      process.kill(started, 'SIGTERM');
      await vi.waitFor(async () => expect(await readdir(directory)).not.toContain('server.json'), { timeout: 3_000 });
    }
    await rm(directory, { recursive: true, force: true });
  }
});

it('starts a branch review, and on reuse reports the review target and whether it differs from the one asked for', async () => {
  const repo = await makeTmpRepo({ 'a.txt': 'before\n' });
  await repo.git('checkout', '-q', '-b', 'feature');
  await repo.write('b.txt', 'feature\n');
  await repo.git('add', '-A');
  await repo.git('commit', '-q', '-m', 'feature');
  const agent = client();
  const branch = { mode: 'branch', base: 'main' } as const;
  const first = await agent.join(repo.dir, { open: false, target: { mode: 'branch', base: ' main' } });
  await rememberDaemon();
  expect(first).toMatchObject({ reused: false, target: branch, targetMismatch: false, branch: 'feature' });
  const paths = async () => {
    const page = new URL(first.url!);
    const token = new URLSearchParams(page.hash.slice(1)).get('reviewer');
    const diff = await fetch(`${page.origin}/api/repos/${page.searchParams.get('repo')}/diff?review=${first.reviewId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    return ((await diff.json()) as { files: { path: string }[] }).files.map(file => file.path);
  };
  expect(await paths()).toEqual(['b.txt']);

  expect(await agent.join(repo.dir, { open: false })).toMatchObject({
    reviewId: first.reviewId, reused: true, target: branch, targetMismatch: false, branch: 'feature',
  });
  expect(await agent.join(repo.dir, { open: false, target: { mode: 'branch', base: 'main' } })).toMatchObject({
    reviewId: first.reviewId, reused: true, target: branch, targetMismatch: false,
  });
  expect(await agent.join(repo.dir, { open: false, target: { mode: 'uncommitted' } })).toMatchObject({
    reviewId: first.reviewId, reused: true, target: branch, targetMismatch: true,
  });
  expect(await agent.join(repo.dir, { open: false, target: { mode: 'branch', base: 'main', head: 'feature' } })).toMatchObject({
    reviewId: first.reviewId, reused: true, target: branch, targetMismatch: true,
  });
  const fresh = await agent.join(repo.dir, { open: false, forceNew: true, target: { mode: 'uncommitted' } });
  expect(fresh).toMatchObject({ reused: false, target: { mode: 'uncommitted' }, targetMismatch: false });
  expect(fresh.reviewId).not.toBe(first.reviewId);
  await expect(agent.join(repo.dir, { open: false, forceNew: true, target: { mode: 'branch', base: '-x' } }))
    .rejects.toThrow('base must not start with "-"');
});

/** What the classic page does on Invite agent, against the daemon the client started. */
async function invite(repoDir: string, query = '') {
  const { port } = JSON.parse(await readFile(join(dataDir, 'server.json'), 'utf8')) as { port: number };
  const origin = `http://127.0.0.1:${port}`;
  const post = async (path: string, body: unknown) => (await fetch(origin + path, {
    method: 'POST', headers: { [KEY_HEADER]: serverKey(dataDir), 'content-type': 'application/json' }, body: JSON.stringify(body),
  })).json() as Promise<Record<string, string>>;
  const { id } = await post('/api/repos', { path: repoDir });
  await post(`/api/repos/${id}/comments${query}`, { scope: 'overall', text: 'Carried over' });
  const invited = await post(`/api/repos/${id}/agent-review${query}`, {}) as { reviewId: string; repoId: string; reviewerToken: string; invitation: string };
  const page = (path: string) => fetch(origin + path, { headers: { authorization: `Bearer ${invited.reviewerToken}` } });
  return { ...invited, origin, inspect: () => page(`/api/agent/reviews/${invited.reviewId}`) };
}

it('joins a review the page started by its invitation, without a new link while the page is connected', async () => {
  const repo = await changedRepo();
  const agent = client();
  await agent.join(repo.dir, { open: false, forceNew: true }).then(async joined => (await reviewer(joined.url!).close()).status);
  await rememberDaemon();
  const page = await invite(repo.dir);
  expect((await page.inspect()).status).toBe(200);
  const digests = await storedDigests(page.reviewId);
  openBrowser.mockClear();
  const joined = await agent.join(repo.dir, { invite: ` ${page.invitation}\n` });
  expect(joined).toEqual({
    reviewId: page.reviewId, url: null, reused: true, invited: true, activeBatchId: null,
    browser: { status: 'skipped', reason: 'reviewer-connected' }, target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'main', notesWanted: false,
  });
  expect(openBrowser).not.toHaveBeenCalled();
  expect(await storedDigests(page.reviewId)).toBe(digests);
  const file = join(dataDir, 'agent-bindings', `${page.reviewId}.json`);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  const binding = JSON.parse(await readFile(file, 'utf8')) as Record<string, string>;
  expect(binding).toEqual({
    reviewId: page.reviewId, agentToken: expect.stringMatching(/^[\w-]{43}$/), repoId: page.repoId,
    repoPath: await realpath(repo.dir), createdAt: expect.any(String),
  });
  expect(await readFile(file, 'utf8')).not.toContain(page.invitation.split('.')[1]);
  expect(await (await page.inspect()).json()).toMatchObject({ awaitingAgent: false });

  // Run again, the agent finds its binding and claims nothing; plain joins and list find the review too.
  expect(await agent.join(repo.dir, { invite: page.invitation })).toMatchObject({ reviewId: page.reviewId, invited: true, url: null });
  expect(await agent.join(repo.dir, { open: false })).toMatchObject({ reviewId: page.reviewId, reused: true, invited: false });
  expect((await agent.list({ path: repo.dir })).map(status => status.reviewId)).toEqual([page.reviewId]);
});

it('mints and opens a link for an invited review when no page is connected, and reports a batch already sent', async () => {
  const repo = await changedRepo();
  const agent = client();
  await agent.join(repo.dir, { open: false, forceNew: true }).then(async joined => (await reviewer(joined.url!).close()).status);
  await rememberDaemon();
  const page = await invite(repo.dir, '?mode=uncommitted');
  openBrowser.mockClear();
  const joined = await agent.join(repo.dir, { invite: page.invitation });
  expect(joined).toMatchObject({ reviewId: page.reviewId, reused: true, invited: true, browser: { status: 'opened' }, activeBatchId: null });
  expect(openBrowser).toHaveBeenCalledExactlyOnceWith(joined.url);
  expect(new URL(joined.url!).searchParams.get('review')).toBe(page.reviewId);
  expect(await agent.join(repo.dir, { invite: page.invitation, open: false })).toMatchObject({
    browser: { status: 'skipped', reason: 'disabled' },
  });

  // A second agent with its own bindings cannot claim it again.
  const otherData = await mkdtemp(join(tmpdir(), 'prless-agent-other-'));
  try {
    await writeFile(join(otherData, 'server.json'), await readFile(join(dataDir, 'server.json')));
    await expect(createAgentClient(otherData, { checkoutRoot, openBrowser }).join(repo.dir, { invite: page.invitation }))
      .rejects.toThrow(/^Invalid or used invitation\. /);
  } finally {
    await rm(otherData, { recursive: true, force: true });
  }
});
