import { PROTOCOL } from '../src/adapters/out/local/server-info';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/bootstrap/server';
import { createAgentClient } from '../src/adapters/out/http/agent-cli-client';
import { checkoutRoot } from '../src/adapters/out/git/git';
import { createAgentCommand } from '../src/adapters/in/cli/agent-cli';
import { makeTmpRepo } from './helpers/tmpRepo';

it('enforces the authenticated agent protocol and keeps reviewer mutations attached to their review', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-http-'));
  const repo = await makeTmpRepo({ 'a.txt': 'before\n' });
  const other = await makeTmpRepo({ 'other.txt': 'other\n' });
  await writeFile(join(repo.dir, 'a.txt'), 'new material\n');
  const app = createApp({ key: null, dataDir, agentWaitMs: 80 });
  const port = await app.start();
  try {
    await writeFile(join(dataDir, 'server.json'), JSON.stringify({ port, pid: process.pid }));
    const prefix = `http://127.0.0.1:${port}`;
    const client = createAgentClient(dataDir, { checkoutRoot, openBrowser: async () => ({ status: 'opened' }) });
    const joined = await client.join(repo.dir, { open: false });
    const { reviewId } = joined;
    // The agent token stays in the private binding file.
    const { agentToken } = JSON.parse(await readFile(join(dataDir, 'agent-bindings', `${reviewId}.json`), 'utf8')) as { agentToken: string };
    const reviewUrl = new URL(joined.url!);
    const reviewer = new URLSearchParams(reviewUrl.hash.slice(1)).get('reviewer')!;
    const repoId = reviewUrl.searchParams.get('repo');
    const protocol = `/api/agent/reviews/${reviewId}`;
    const api = `/api/repos/${repoId}/`;
    const query = `?review=${reviewId}`;

    async function request(path: string, status: number, body?: unknown, token: string | null = reviewer, method = body === undefined ? 'GET' : 'POST') {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (token !== null) headers.authorization = `Bearer ${token}`;
      const response = await fetch(prefix + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const value = await response.json();
      expect(response.status, JSON.stringify(value)).toBe(status);
      return value;
    }

    expect(await request(protocol, 200)).toMatchObject({ id: reviewId, closed: false, replies: [] });
    expect(await request(protocol, 403, undefined, null)).toEqual({
      code: 'agent_review_forbidden', error: 'Invalid review credentials',
    });
    await request('/api/agent/does-not-exist', 404);
    await request('/api/agent/reviews', 400, { path: '' });
    await request(protocol, 404, {});
    await request(`${protocol}/send`, 404);
    await request(`${protocol}/send`, 400, { ids: [''] });
    await request(`${protocol}/send`, 400, { ids: [] });
    await request(`${protocol}/send`, 403, { ids: ['thread'] }, agentToken);
    await request(`${protocol}/submit`, 400, { batchId: '', replies: [] }, agentToken);
    await request(`${protocol}/submit`, 400, { batchId: 'first', replies: {} }, agentToken);
    await request(`${protocol}/submit`, 400, { batchId: 'first', replies: ['invalid'] }, agentToken);

    const wrongRepo = await app.registerRepo(other.dir);
    await request(`/api/repos/${wrongRepo}/diff${query}`, 404);
    await request(api + 'diff' + query, 403, undefined, agentToken);
    await request(api + 'comments' + query, 400, { scope: 'line', text: '' });
    const line = await request(api + 'comments' + query, 200, {
      scope: 'line', text: 'original', anchor: { path: 'a.txt', side: 'new', startLine: 1, endLine: 1, code: ['new material'] },
    });
    const file = await request(api + 'comments' + query, 200, { scope: 'file', path: 'a.txt', text: 'the file' });
    await request(api + 'comments/unknown' + query, 200, undefined, reviewer, 'DELETE');
    await request(api + 'comments/' + file.id + query, 200, undefined, reviewer, 'DELETE');
    await request(api + 'comments/' + line.id + query, 400, {}, reviewer, 'PATCH');
    expect(await request(api + 'comments/' + line.id + query, 200, { text: 'edited' }, reviewer, 'PATCH'))
      .toEqual({ ...line, text: 'edited' });
    await request(api + 'comments/status' + query, 400, { ids: [line.id], status: 'answered' });
    await request(api + 'comments/status' + query, 200, { ids: [line.id], status: 'resolved' });
    await request(api + 'comments/status' + query, 200, { ids: [line.id], status: 'open' });
    await request(api + 'viewed' + query, 400, { path: 'a.txt', hash: 1 });
    const diff = await request(api + 'diff' + query, 200);
    // The review's own target decides the range: a mode, base or head in the URL changes nothing.
    expect(await request(`${api}diff?mode=branch&base=nope&head=-p&review=${reviewId}`, 200)).toEqual(diff);
    expect(await request(`${api}diff?mode=staged&review=${reviewId}`, 200)).toEqual(diff);
    await request(api + 'viewed' + query, 200, { path: 'a.txt', hash: diff.files[0].hash });
    expect((await request(api + 'diff' + query, 200)).viewed).toEqual({ 'a.txt': diff.files[0].hash });
    await request(api + 'viewed' + query, 200, { path: 'a.txt', hash: null });
    await request(api + 'viewed' + query, 200, { path: 'a.txt', hash: 'stale' });
    expect((await request(api + 'diff' + query, 200)).viewed).toEqual({});
    await request(api + 'unexpected' + query, 404);
    expect(await request(`${protocol}/wait`, 200, {}, agentToken)).toEqual({ kind: 'pending' });

    await expect(client.wait('invalid', new AbortController().signal)).rejects.toThrow('Invalid review ID');
    await expect(client.wait('00000000-0000-0000-0000-000000000000', new AbortController().signal))
      .rejects.toThrow('No local agent credentials');
    const outcome = client.wait(reviewId, new AbortController().signal);
    const publication = await request(`${protocol}/send`, 200, { ids: [line.id] });
    const ready = await outcome;
    expect(ready).toMatchObject({ kind: 'batch', batchId: publication.batchId });
    if ('feedbackPath' in ready) {
      expect(JSON.parse(await readFile(ready.feedbackPath, 'utf8')).comments).toEqual([expect.objectContaining({ text: 'edited' })]);
    }
    const reply = { commentId: line.id, text: 'updated' };
    const submitted = await client.submit(reviewId, publication.batchId, [reply]);
    expect(submitted).toMatchObject({ kind: 'submitted', batchId: publication.batchId });
    await expect(client.submit(reviewId, publication.batchId, [])).rejects.toThrow('different submission');

    const stdout = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await createAgentCommand(client).parseAsync(['join', repo.dir], { from: 'user' });
      expect(JSON.parse(stdout.mock.calls.at(-1)?.[0])).toMatchObject({ kind: 'joined', reviewId: expect.any(String) });
      const replyFile = join(dataDir, 'input.json');
      await writeFile(replyFile, JSON.stringify([reply]));
      await createAgentCommand(client).parseAsync([
        'submit', reviewId, '--batch', publication.batchId, '--replies', replyFile,
      ], { from: 'user' });
      expect(JSON.parse(stdout.mock.calls.at(-1)?.[0])).toEqual(submitted);
      await writeFile(replyFile, '{}');
      await expect(createAgentCommand(client).parseAsync([
        'submit', reviewId, '--batch', publication.batchId, '--replies', replyFile,
      ], { from: 'user' })).rejects.toThrow('must contain an array');
      await writeFile(replyFile, '[{}]');
      await expect(createAgentCommand(client).parseAsync([
        'submit', reviewId, '--batch', publication.batchId, '--replies', replyFile,
      ], { from: 'user' })).rejects.toThrow('Each reply must provide');
      for (const [body, error] of [
        [{}, 'verdict must be approved, approved-commit or dismissed'],
        [{ verdict: 'lgtm' }, 'verdict must be approved, approved-commit or dismissed'],
        [{ verdict: 'approved', note: 7 }, 'note must be a string'],
        [{ verdict: 'approved', note: 'n'.repeat(4001) }, 'Note must be at most 4000 characters'],
      ] as const) {
        expect(await request(`${protocol}/close`, 400, body)).toEqual({ code: 'agent_review_invalid', error });
      }
      await request(`${protocol}/close`, 403, { verdict: 'approved' }, agentToken);
      expect(await request(`${protocol}/close`, 200, { verdict: 'approved-commit', note: 'Squash before pushing' })).toEqual({
        closed: true, closure: { by: 'reviewer', verdict: 'approved-commit', note: 'Squash before pushing', at: expect.any(String) },
      });
      expect(await request(`${protocol}/wait`, 200, {}, agentToken)).toEqual({
        kind: 'closed', reviewId, closedBy: 'reviewer', verdict: 'approved-commit', note: 'Squash before pushing',
      });
      await createAgentCommand(client).parseAsync(['wait', reviewId], { from: 'user' });
      expect(JSON.parse(stdout.mock.calls.at(-1)?.[0])).toEqual({
        kind: 'closed', reviewId, closedBy: 'reviewer', verdict: 'approved-commit', note: 'Squash before pushing',
      });
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 20_000);

it('joins at the canonical checkout root and lets the agent read status and mint reviewer links', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-links-'));
  const repo = await makeTmpRepo({ 'a.txt': 'before\n', 'sub/b.txt': 'nested\n' });
  const plain = await mkdtemp(join(tmpdir(), 'reviewer-not-git-'));
  const link = join(dataDir, 'linked-checkout');
  await symlink(repo.dir, link);
  const app = createApp({ key: null, dataDir, agentWaitMs: 80 });
  const port = await app.start();
  try {
    const prefix = `http://127.0.0.1:${port}`;
    async function request(path: string, status: number, token: string | null, method = 'GET', body?: unknown) {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (token !== null) headers.authorization = `Bearer ${token}`;
      const response = await fetch(prefix + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const value = await response.json();
      expect(response.status, JSON.stringify(value)).toBe(status);
      return value;
    }
    expect(await request('/api/agent/health', 200, null)).toEqual({ protocol: PROTOCOL, pid: process.pid });
    const root = await realpath(repo.dir);
    const fromSub = await request('/api/agent/reviews', 201, null, 'POST', { path: join(repo.dir, 'sub') });
    const fromLink = await request('/api/agent/reviews', 201, null, 'POST', { path: link });
    for (const joined of [fromSub, fromLink]) {
      expect(joined).toEqual({
        reviewId: expect.any(String), url: expect.any(String), agentToken: expect.any(String),
        repoId: expect.any(String), repoPath: root, target: { mode: 'uncommitted' }, branch: 'main', notesWanted: false, pageOpen: false,
      });
      expect(new URL(joined.url).searchParams.get('repo')).toBe(joined.repoId);
    }
    expect(fromLink.repoId).toBe(fromSub.repoId);
    expect(fromLink.reviewId).not.toBe(fromSub.reviewId);
    expect(await request('/api/agent/reviews', 400, null, 'POST', { path: plain })).toMatchObject({ code: 'git_error' });

    const { reviewId, agentToken, url } = fromSub;
    const reviewer = new URLSearchParams(new URL(url).hash.slice(1)).get('reviewer')!;
    const protocol = `/api/agent/reviews/${reviewId}`;
    const unknown = '/api/agent/reviews/00000000-0000-4000-8000-000000000000';
    expect(await request(`${protocol}/status`, 200, agentToken)).toEqual({
      reviewId, repoId: fromSub.repoId, repoPath: root, branch: 'main',
      createdAt: expect.any(String), updatedAt: expect.any(String), closed: false,
      activeBatchId: null, batchDelivered: false, rounds: 0, openComments: 0, reviewerConnected: false, notesWanted: false,
      target: { mode: 'uncommitted' },
    });
    await request(protocol, 200, reviewer);
    expect(await request(`${protocol}/status`, 200, agentToken)).toMatchObject({ reviewerConnected: true });
    await request(`${protocol}/status`, 403, reviewer);
    await request(`${protocol}/status`, 403, null);
    await request(`${unknown}/status`, 404, agentToken);
    await request(`${protocol}/status`, 404, agentToken, 'POST', {});

    const minted = await request(`${protocol}/reviewer-link`, 200, agentToken, 'POST', {});
    expect(minted).toEqual({ reviewId, url: expect.any(String), pageOpen: false });
    const mintedUrl = new URL(minted.url);
    expect(mintedUrl.origin).toBe(prefix);
    expect(mintedUrl.pathname).toBe('/');
    expect(Object.fromEntries(mintedUrl.searchParams)).toEqual({ repo: fromSub.repoId, review: reviewId });
    const mintedToken = new URLSearchParams(mintedUrl.hash.slice(1)).get('reviewer')!;
    expect(mintedToken).toMatch(/^[\w-]{43}$/);
    expect(mintedToken).not.toBe(reviewer);
    await request(protocol, 200, mintedToken);
    await request(protocol, 200, reviewer);
    await request(protocol, 403, agentToken);
    await request(`${protocol}/reviewer-link`, 403, reviewer, 'POST', {});
    await request(`${protocol}/reviewer-link`, 403, null, 'POST', {});
    await request(`${unknown}/reviewer-link`, 404, agentToken, 'POST', {});
    await request(`${protocol}/reviewer-link`, 404, agentToken);
    for (const action of ['send', 'wait', 'submit', 'close']) await request(`${protocol}/${action}`, 404, agentToken);
    const stored = await readFile(join(dataDir, 'agent-reviews', `${reviewId}.json`), 'utf8');
    expect(stored).not.toContain(mintedToken);
    expect(stored).not.toContain(reviewer);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(plain, { recursive: true, force: true });
  }
}, 20_000);

it('joins a branch review and lets only the reviewer change its range between batches', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-target-'));
  const repo = await makeTmpRepo({ 'a.txt': 'base\n' });
  await repo.git('checkout', '-q', '-b', 'feature');
  await repo.write('b.txt', 'committed on feature\n');
  await repo.git('add', '-A');
  await repo.git('commit', '-q', '-m', 'feature');
  await repo.write('a.txt', 'dirty\n');
  const app = createApp({ key: null, dataDir, agentWaitMs: 80 });
  const port = await app.start();
  try {
    const prefix = `http://127.0.0.1:${port}`;
    async function request(path: string, status: number, token: string | null, body?: unknown) {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (token !== null) headers.authorization = `Bearer ${token}`;
      const response = await fetch(prefix + path, {
        method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
      const value = await response.json();
      expect(response.status, JSON.stringify(value)).toBe(status);
      return value;
    }
    for (const [target, code, error] of [
      [{ mode: 'branch' }, 'agent_review_invalid', 'A base branch is required in branch mode'],
      [{ mode: 'branch', base: '-main' }, 'agent_review_invalid', 'base must not start with "-"'],
      [{ mode: 'staged' }, 'agent_review_invalid', 'mode must be uncommitted or branch'],
      ['branch', 'agent_review_invalid', 'target must be { mode, base?, head? }'],
      [{ mode: 'branch', base: 7 }, 'agent_review_invalid', 'target must be { mode, base?, head? }'],
      [{ mode: 'branch', base: 'nope' }, 'git_error', expect.stringContaining('Base branch "nope" does not exist')],
    ] as const) {
      expect(await request('/api/agent/reviews', 400, null, { path: repo.dir, target })).toEqual({ code, error });
    }
    const joined = await request('/api/agent/reviews', 201, null, { path: repo.dir, target: { mode: 'branch', base: 'main' } });
    expect(joined).toMatchObject({ target: { mode: 'branch', base: 'main' }, branch: 'feature' });
    const { reviewId, agentToken } = joined;
    const url = new URL(joined.url);
    const reviewer = new URLSearchParams(url.hash.slice(1)).get('reviewer')!;
    const diff = `/api/repos/${url.searchParams.get('repo')}/diff?review=${reviewId}`;
    const protocol = `/api/agent/reviews/${reviewId}`;
    const paths = async () => (await request(diff, 200, reviewer)).files.map((file: { path: string }) => file.path);
    expect(await paths()).toEqual(['a.txt', 'b.txt']);
    expect(await request(`${protocol}/status`, 200, agentToken)).toMatchObject({ target: { mode: 'branch', base: 'main' } });

    await request(`${protocol}/target`, 403, agentToken, { mode: 'uncommitted' });
    await request(`${protocol}/target`, 400, reviewer, { mode: 7 });
    await request(`${protocol}/target`, 400, reviewer, ['uncommitted']);
    await request(`${protocol}/target`, 400, reviewer, { mode: 'branch', base: '' });
    expect(await request(`${protocol}/target`, 200, reviewer, { mode: 'uncommitted' })).toEqual({ target: { mode: 'uncommitted' } });
    expect(await paths()).toEqual(['a.txt']);
    expect(await request(protocol, 200, reviewer)).toMatchObject({ target: { mode: 'uncommitted' } });
    expect(await request(`${protocol}/target`, 200, reviewer, { mode: 'branch', base: 'main', head: 'feature' }))
      .toEqual({ target: { mode: 'branch', base: 'main', head: 'feature' } });
    expect(await paths()).toEqual(['b.txt']);

    const comment = await request(`/api/repos/${url.searchParams.get('repo')}/comments?review=${reviewId}`, 200, reviewer, {
      scope: 'overall', text: 'Rename b',
    });
    await request(`${protocol}/send`, 200, reviewer, { ids: [comment.id] });
    expect(await request(`${protocol}/target`, 409, reviewer, { mode: 'uncommitted' })).toEqual({
      code: 'agent_review_conflict', error: 'The compared range can change once the agent answers the current batch',
    });
    expect(await paths()).toEqual(['b.txt']);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 20_000);

it('takes reply outcomes and a round summary on submit, and still the old reply shape', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-outcomes-'));
  const repo = await makeTmpRepo({ 'a.txt': 'base\n' });
  await repo.write('a.txt', 'changed\n');
  const app = createApp({ key: null, dataDir, agentWaitMs: 80 });
  const port = await app.start();
  try {
    const prefix = `http://127.0.0.1:${port}`;
    async function request(path: string, status: number, token: string | null, body?: unknown) {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (token !== null) headers.authorization = `Bearer ${token}`;
      const response = await fetch(prefix + path, {
        method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
      const value = await response.json();
      expect(response.status, JSON.stringify(value)).toBe(status);
      return value;
    }
    const joined = await request('/api/agent/reviews', 201, null, { path: repo.dir });
    const { reviewId, agentToken } = joined;
    const url = new URL(joined.url);
    const reviewer = new URLSearchParams(url.hash.slice(1)).get('reviewer')!;
    const comments = `/api/repos/${url.searchParams.get('repo')}/comments?review=${reviewId}`;
    const protocol = `/api/agent/reviews/${reviewId}`;
    async function round(...texts: string[]) {
      const ids: string[] = [];
      for (const text of texts) ids.push((await request(comments, 200, reviewer, { scope: 'overall', text })).id);
      const { batchId } = await request(`${protocol}/send`, 200, reviewer, { ids });
      return { batchId, ids };
    }

    const first = await round('Rename it', 'Drop it', 'Split it');
    for (const [body, error] of [
      [{ replies: [{ commentId: first.ids[0], text: 'Done', outcome: 'done' }] }, 'outcome must be fixed, wont-fix or question'],
      [{ replies: [{ commentId: first.ids[0], text: 'Done', outcome: null }] }, 'outcome must be fixed, wont-fix or question'],
      [{ replies: [], summary: 7 }, 'summary must be a string'],
      [{ replies: [], summary: 'x'.repeat(4001) }, 'Summary must be at most 4000 characters'],
    ] as const) {
      expect(await request(`${protocol}/submit`, 400, agentToken, { batchId: first.batchId, ...body }))
        .toEqual({ code: 'agent_review_invalid', error });
    }
    const submitted = await request(`${protocol}/submit`, 200, agentToken, {
      batchId: first.batchId,
      replies: [
        { commentId: first.ids[0], text: 'Renamed', outcome: 'fixed' },
        { commentId: first.ids[1], text: 'Kept', outcome: 'wont-fix' },
        { commentId: first.ids[2], text: 'Where?', outcome: 'question' },
      ],
      summary: 'Renamed the helper; kept the rest.',
    });
    expect(submitted).toMatchObject({ kind: 'submitted', reviewId, batchId: first.batchId });
    const inspected = await request(protocol, 200, reviewer);
    const outcomes = Object.fromEntries(inspected.replies.map((reply: { commentId: string; outcome?: string }) => [reply.commentId, reply.outcome]));
    expect(outcomes).toEqual({ [first.ids[0]]: 'fixed', [first.ids[1]]: 'wont-fix', [first.ids[2]]: 'question' });
    expect(inspected.rounds).toEqual([expect.objectContaining({ number: 1, summary: 'Renamed the helper; kept the rest.' })]);

    const second = await round('One more');
    const old = await request(`${protocol}/submit`, 200, agentToken, { batchId: second.batchId, replies: [{ commentId: second.ids[0], text: 'Done' }] });
    expect(await request(`${protocol}/submit`, 200, agentToken, { batchId: second.batchId, replies: [{ commentId: second.ids[0], text: 'Done' }] }))
      .toEqual(old);
    const latest = await request(protocol, 200, reviewer);
    expect(latest.replies.at(-1)).not.toHaveProperty('outcome');
    expect(latest.rounds.at(-1)).toMatchObject({ number: 2, summary: null });
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 20_000);

it('lets the agent close a review without a verdict, never with one', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-close-'));
  const repo = await makeTmpRepo({ 'a.txt': 'base\n' });
  await repo.write('a.txt', 'changed\n');
  const app = createApp({ key: null, dataDir, agentWaitMs: 80 });
  const port = await app.start();
  try {
    const prefix = `http://127.0.0.1:${port}`;
    async function request(path: string, status: number, token: string | null, body?: unknown) {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (token !== null) headers.authorization = `Bearer ${token}`;
      const response = await fetch(prefix + path, {
        method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
      const value = await response.json();
      expect(response.status, JSON.stringify(value)).toBe(status);
      return value;
    }
    const joined = await request('/api/agent/reviews', 201, null, { path: repo.dir });
    const { reviewId, agentToken } = joined;
    const reviewer = new URLSearchParams(new URL(joined.url).hash.slice(1)).get('reviewer')!;
    const protocol = `/api/agent/reviews/${reviewId}`;
    await request(`${protocol}/agent-close`, 403, reviewer, {});
    await request(`${protocol}/agent-close`, 404, agentToken);
    for (const [body, error] of [
      [{ verdict: 'approved' }, 'The agent cannot give a verdict'],
      [{ verdict: null }, 'The agent cannot give a verdict'],
      [{ verdict: 'approved', note: 'LGTM' }, 'The agent cannot give a verdict'],
      [{ note: 7 }, 'note must be a string'],
      [{ note: 'n'.repeat(4001) }, 'Note must be at most 4000 characters'],
    ] as const) {
      expect(await request(`${protocol}/agent-close`, 400, agentToken, body)).toEqual({ code: 'agent_review_invalid', error });
    }
    expect(await request(`${protocol}/agent-close`, 400, agentToken, [])).toMatchObject({ error: 'Expected a JSON object' });
    expect((await request(protocol, 200, reviewer)).closed).toBe(false);
    const closed = await request(`${protocol}/agent-close`, 200, agentToken, { note: 'The user asked me to stop.' });
    expect(closed).toEqual({ closed: true, closure: { by: 'agent', verdict: null, note: 'The user asked me to stop.', at: expect.any(String) } });
    expect((await request(protocol, 200, reviewer)).closure).toEqual(closed.closure);
    expect(await request(`${protocol}/wait`, 200, agentToken, {})).toEqual({
      kind: 'closed', reviewId, closedBy: 'agent', verdict: null, note: 'The user asked me to stop.',
    });
    // The reviewer's later verdict does not replace the agent's closure.
    expect(await request(`${protocol}/close`, 200, reviewer, { verdict: 'approved' })).toEqual(closed);
    expect(await request(`${protocol}/agent-close`, 200, agentToken, {})).toEqual(closed);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 20_000);

/** A served review of a temporary repository, driven over HTTP as the page and the agent do. */
async function servedReview(files: Record<string, string>, target?: unknown) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-rounds-'));
  const repo = await makeTmpRepo(files);
  const app = createApp({ key: null, dataDir, agentWaitMs: 80 });
  const port = await app.start();
  const prefix = `http://127.0.0.1:${port}`;
  async function request(path: string, status: number, token: string | null, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token !== null) headers.authorization = `Bearer ${token}`;
    const response = await fetch(prefix + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const value = await response.json();
    expect(response.status, JSON.stringify(value)).toBe(status);
    return value;
  }
  const joined = await request('/api/agent/reviews', 201, null, { path: repo.dir, ...(target ? { target } : {}) });
  const { reviewId, agentToken } = joined as { reviewId: string; agentToken: string };
  const url = new URL(joined.url);
  const reviewer = new URLSearchParams(url.hash.slice(1)).get('reviewer')!;
  const protocol = `/api/agent/reviews/${reviewId}`;
  const comments = `/api/repos/${url.searchParams.get('repo')}/comments?review=${reviewId}`;
  const stored = async () => JSON.parse(await readFile(join(dataDir, 'agent-reviews', `${reviewId}.json`), 'utf8')) as {
    revisions: { id: string; tree?: string }[];
  };
  return {
    dataDir, repo, request, reviewId, agentToken, reviewer, protocol, stored,
    /** Sends one new comment as a batch. */
    async send(text = 'Please fix') {
      const { id } = await request(comments, 200, reviewer, { scope: 'overall', text });
      return { commentId: id as string, ...(await request(`${protocol}/send`, 200, reviewer, { ids: [id] })) as { batchId: string; revisionId: string } };
    },
    submit(batchId: string, commentId: string, summary?: string) {
      return request(`${protocol}/submit`, 200, agentToken, { batchId, replies: [{ commentId, text: 'Done', outcome: 'fixed' }], summary }) as Promise<{ revisionId: string }>;
    },
    close: () => app.close(),
  };
}

it('records a snapshot tree with each batch and answer in the data directory, and still sends when a snapshot fails', async () => {
  const review = await servedReview({ 'a.txt': 'one\n' });
  try {
    await review.repo.write('a.txt', 'two\n');
    const sent = await review.send();
    await review.repo.write('b.txt', 'new\n');
    const answered = await review.submit(sent.batchId, sent.commentId);
    const { revisions } = await review.stored();
    const tree = (id: string) => revisions.find(revision => revision.id === id)?.tree;
    expect(revisions[0]).not.toHaveProperty('tree');
    expect(tree(sent.revisionId)).toMatch(/^[0-9a-f]{40}$/);
    expect(tree(answered.revisionId)).toMatch(/^[0-9a-f]{40}$/);
    expect(tree(answered.revisionId)).not.toBe(tree(sent.revisionId));
    expect((await readdir(join(review.dataDir, 'agent-snapshots', review.reviewId, 'objects'))).length).toBeGreaterThan(0);
  } finally {
    await review.close();
  }

  const failing = await servedReview({ 'a.txt': 'one\n' });
  try {
    // A file where the snapshot store should be: every snapshot of this review fails.
    await mkdir(join(failing.dataDir, 'agent-snapshots'), { recursive: true });
    await writeFile(join(failing.dataDir, 'agent-snapshots', failing.reviewId), 'not a folder');
    const sent = await failing.send();
    const answered = await failing.submit(sent.batchId, sent.commentId);
    const { revisions } = await failing.stored();
    for (const id of [sent.revisionId, answered.revisionId]) expect(revisions.find(revision => revision.id === id)).not.toHaveProperty('tree');
    const log = await readFile(join(failing.dataDir, 'prless.log'), 'utf8');
    expect(log.match(/\[WARN\] agent snapshot of review [0-9a-f-]{36} failed/g)).toHaveLength(2);
  } finally {
    await failing.close();
  }
});

it('serves the reviewer what the agent changed in a round, and nobody else', async () => {
  const review = await servedReview({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
  try {
    await review.repo.write('a.txt', 'reviewed\n');
    const sent = await review.send();
    const rounds = `${review.protocol}/rounds/${sent.batchId}`;
    await review.request(rounds, 409, review.reviewer);
    // The agent edits b.txt; a.txt stays as it was when the comments were sent.
    await review.repo.write('b.txt', 'fixed\n');
    await review.submit(sent.batchId, sent.commentId, 'Fixed b.\nMore detail.');
    const changes = await review.request(rounds, 200, review.reviewer);
    expect(changes).toMatchObject({ kind: 'changes', batchId: sent.batchId, number: 1, sentAt: expect.any(String), answeredAt: expect.any(String) });
    expect(changes.files.map(({ path, status, added, removed }: { path: string; status: string; added: number; removed: number }) => [path, status, added, removed]))
      .toEqual([['b.txt', 'modified', 1, 1]]);
    expect((await review.request(review.protocol, 200, review.reviewer)).rounds).toEqual([{
      batchId: sent.batchId, number: 1, sentRevisionId: sent.revisionId, submittedRevisionId: expect.any(String), summary: 'Fixed b.\nMore detail.',
      sentAt: changes.sentAt, answeredAt: changes.answeredAt, replies: 1, checks: [], comparable: true,
    }]);
    expect(await review.request(rounds, 403, review.agentToken)).toEqual({ code: 'agent_review_forbidden', error: 'Invalid review credentials' });
    await review.request(rounds, 403, null);
    expect(await review.request(`${review.protocol}/rounds/00000000-0000-4000-8000-000000000000`, 404, review.reviewer))
      .toEqual({ code: 'agent_review_missing', error: 'Unknown batch' });
    expect(await review.request(`${review.protocol}/rounds/not-a-batch`, 400, review.reviewer)).toEqual({ code: 'agent_review_invalid', error: 'Unknown batch id' });
    await review.request(`${review.protocol}/rounds/${sent.batchId}/more`, 404, review.reviewer);
    await review.request(rounds, 404, review.reviewer, {});

    // A review stored before snapshots were taken has rounds that cannot be shown.
    const file = join(review.dataDir, 'agent-reviews', `${review.reviewId}.json`);
    const stored = JSON.parse(await readFile(file, 'utf8')) as { revisions: { tree?: string }[] };
    for (const revision of stored.revisions) delete revision.tree;
    await writeFile(file, JSON.stringify(stored));
    expect(await review.request(rounds, 200, review.reviewer)).toEqual({ kind: 'unavailable', batchId: sent.batchId, number: 1 });
    expect((await review.request(review.protocol, 200, review.reviewer)).rounds[0].comparable).toBe(false);
  } finally {
    await review.close();
  }
});

it('shows a round of a branch review in which the agent committed its fix', async () => {
  const review = await servedReview({ 'a.txt': 'one\n', 'b.txt': 'two\n' }, { mode: 'branch', base: 'main' });
  try {
    await review.repo.git('checkout', '-q', '-b', 'feature');
    await review.repo.write('a.txt', 'feature work\n');
    await review.repo.git('commit', '-q', '-am', 'feature');
    const sent = await review.send();
    await review.repo.write('b.txt', 'fixed\n');
    await review.repo.git('commit', '-q', '-am', 'fix b');
    await review.submit(sent.batchId, sent.commentId);
    const changes = await review.request(`${review.protocol}/rounds/${sent.batchId}`, 200, review.reviewer);
    expect(changes.files.map((file: { path: string }) => file.path)).toEqual(['b.txt']);
  } finally {
    await review.close();
  }
});

/** A classic review server on a fresh repository, as `prless <repo>` serves it. */
async function classicServer(files: Record<string, string>, options: { storage?: Parameters<typeof createApp>[0]['storage'] } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-invite-'));
  const repo = await makeTmpRepo(files);
  const app = createApp({ key: null, dataDir, agentWaitMs: 80, ...options });
  const port = await app.start();
  const prefix = `http://127.0.0.1:${port}`;
  let lastHeaders = new Headers();
  async function request(path: string, status: number, body?: unknown, headers: Record<string, string> = {}, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(prefix + path, {
      method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const value = await response.json();
    expect(response.status, JSON.stringify(value)).toBe(status);
    lastHeaders = response.headers;
    return value;
  }
  return {
    dataDir, repo, prefix, request, app, headers: () => lastHeaders,
    repoId: await app.registerRepo(repo.dir),
    stored: async (reviewId: string) => readFile(join(dataDir, 'agent-reviews', `${reviewId}.json`), 'utf8'),
    async close() {
      await app.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const anchorA = { path: 'a.txt', side: 'new', startLine: 1, endLine: 1, code: ['changed'] };

it('invites an agent from the classic routes with the unresolved comments, and marks them sent there', async () => {
  const server = await classicServer({ 'a.txt': 'before\n' });
  try {
    await server.repo.write('a.txt', 'changed\n');
    const classic = `/api/repos/${server.repoId}/`;
    const line = await server.request(`${classic}comments?mode=uncommitted`, 200, { scope: 'line', text: 'Rename this', anchor: anchorA });
    const done = await server.request(`${classic}comments`, 200, { scope: 'file', path: 'a.txt', text: 'Settled' });
    const overall = await server.request(`${classic}comments`, 200, { scope: 'overall', text: '**Overall** note' });
    await server.request(`${classic}comments/status`, 200, { ids: [done.id], status: 'resolved' });
    await server.request(`${classic}viewed`, 200, { path: 'a.txt', hash: (await server.request(`${classic}diff`, 200)).files[0].hash });

    const invited = await server.request(`${classic}agent-review?mode=uncommitted`, 201, {});
    expect(invited).toEqual({
      reviewId: expect.stringMatching(/^[0-9a-f-]{36}$/), repoId: server.repoId,
      reviewerToken: expect.stringMatching(/^[\w-]{43}$/), invitation: expect.stringMatching(/^[0-9a-f-]{36}\.[\w-]{43}$/),
    });
    expect(server.headers().get('cache-control')).toBe('no-store');
    const { reviewId, reviewerToken, invitation } = invited;
    expect(invitation.startsWith(`${reviewId}.`)).toBe(true);
    const code = invitation.slice(reviewId.length + 1);

    const agentDiff = await server.request(`${classic}diff?review=${reviewId}`, 200, undefined, { authorization: `Bearer ${reviewerToken}` });
    expect(agentDiff.comments).toEqual([
      { ...line, id: expect.any(String), status: 'open' },
      { ...overall, id: expect.any(String), status: 'open' },
    ]);
    expect(agentDiff.comments.map((comment: { id: string }) => comment.id)).not.toContain(line.id);
    expect(agentDiff.viewed).toEqual({ 'a.txt': expect.any(String) });
    expect((await server.request(`/api/agent/reviews/${reviewId}`, 200, undefined, { authorization: `Bearer ${reviewerToken}` })))
      .toMatchObject({ awaitingAgent: true, closed: false, target: { mode: 'uncommitted' } });

    const classicDiff = await server.request(`${classic}diff`, 200);
    expect(classicDiff.comments.map(({ id, status }: { id: string; status: string }) => [id, status])).toEqual([
      [line.id, 'sent'], [done.id, 'resolved'], [overall.id, 'sent'],
    ]);

    const stored = await server.stored(reviewId);
    expect(JSON.parse(stored)).toMatchObject({ invitationDigest: sha256(code), repoId: server.repoId });
    for (const secret of [code, invitation, reviewerToken]) expect(stored).not.toContain(secret);
  } finally {
    await server.close();
  }
}, 20_000);

it('invites into a branch review with the classic range, anchored in the branch diff, at the checkout root', async () => {
  const server = await classicServer({ 'a.txt': 'base\n', 'sub/b.txt': 'nested\n' });
  try {
    await server.repo.git('checkout', '-q', '-b', 'feature');
    await server.repo.write('a.txt', 'changed\n');
    await server.repo.git('commit', '-q', '-am', 'feature');
    const subId = await server.app.registerRepo(join(server.repo.dir, 'sub'));
    // A folder is reviewed as the checkout that holds it.
    expect(subId).toBe(server.repoId);
    const classic = `/api/repos/${subId}/`;
    const line = await server.request(`${classic}comments?mode=branch&base=main`, 200, { scope: 'line', text: 'On the branch', anchor: anchorA });
    const invited = await server.request(`${classic}agent-review?mode=branch&base=main`, 201, {});
    const reviewer = { authorization: `Bearer ${invited.reviewerToken}` };
    expect(invited.repoId).toBe(subId);
    const diff = await server.request(`${classic}diff?review=${invited.reviewId}`, 200, undefined, reviewer);
    expect(diff.files.map((file: { path: string }) => file.path)).toEqual(['a.txt']);
    expect(diff.comments).toEqual([{ ...line, id: expect.any(String), status: 'open', outdated: false }]);
    expect(await server.request(`/api/agent/reviews/${invited.reviewId}`, 200, undefined, reviewer))
      .toMatchObject({ repoId: subId, target: { mode: 'branch', base: 'main' } });
    expect(JSON.parse(await server.stored(invited.reviewId)).repoPath).toBe(await realpath(server.repo.dir));
    expect((await server.request(`${classic}diff?mode=branch&base=main`, 200)).comments[0].status).toBe('sent');
  } finally {
    await server.close();
  }
}, 20_000);

it('refuses an invite while an agent reviews the checkout, for an unknown repo, a bad ref, a foreign origin or a body that is not JSON', async () => {
  const server = await classicServer({ 'a.txt': 'base\n' });
  try {
    const invite = `/api/repos/${server.repoId}/agent-review`;
    expect(await server.request(`${invite}?mode=branch&base=-x`, 400, {})).toEqual({ code: 'agent_review_invalid', error: 'base must not start with "-"' });
    expect(await server.request(`${invite}?mode=uncommitted&head=%20`, 400, {})).toEqual({ code: 'agent_review_invalid', error: 'head must not be empty' });
    expect(await server.request(`${invite}?mode=branch&base=nope`, 400, {})).toMatchObject({ code: 'git_error' });
    expect(await server.request('/api/repos/unknown/agent-review', 404, {})).toMatchObject({ code: 'not_found' });
    expect(await server.request(invite, 403, {}, { origin: 'http://evil.example' })).toMatchObject({ code: 'forbidden' });
    expect(await server.request(invite, 415, {}, { 'content-type': 'text/plain' })).toMatchObject({ code: 'unsupported_media_type' });
    await server.request(invite, 404);
    expect(await readdir(join(server.dataDir, 'agent-reviews')).catch(() => [])).toEqual([]);

    const started = await server.request('/api/agent/reviews', 201, { path: server.repo.dir });
    expect(await server.request(invite, 409, {})).toEqual({
      code: 'agent_review_conflict',
      error: `This checkout already has an open agent review (${started.reviewId}). Get its link with prless --agent open ${started.reviewId}, or end it with prless --agent close ${started.reviewId}.`,
    });
    expect(JSON.stringify(await server.request(invite, 409, {}))).not.toContain(started.agentToken);
  } finally {
    await server.close();
  }
}, 20_000);

it('swaps an invitation for an agent token once, from the review\'s checkout, and refuses every other claim alike', async () => {
  const server = await classicServer({ 'a.txt': 'base\n' });
  const elsewhere = await makeTmpRepo({ 'other.txt': 'x\n' });
  try {
    const invited = await server.request(`/api/repos/${server.repoId}/agent-review`, 201, {});
    const { reviewId, invitation } = invited;
    const code = invitation.slice(reviewId.length + 1);
    const claim = `/api/agent/reviews/${reviewId}/claim`;
    const refused = { code: 'agent_review_forbidden', error: 'Invalid or used invitation' };
    expect(await server.request(claim, 403, { code: `${code.slice(0, -1)}${code.endsWith('A') ? 'B' : 'A'}`, path: server.repo.dir })).toEqual(refused);
    expect(await server.request('/api/agent/reviews/00000000-0000-4000-8000-000000000000/claim', 403, { code, path: server.repo.dir })).toEqual(refused);
    expect(await server.request('/api/agent/reviews/not-a-review/claim', 403, { code, path: server.repo.dir })).toEqual(refused);
    expect(await server.request(claim, 400, { path: server.repo.dir })).toEqual({ code: 'agent_review_invalid', error: 'Invitation code is required' });
    expect(await server.request(claim, 400, { code })).toEqual({ code: 'agent_review_invalid', error: 'Repository path is required' });
    expect(await server.request(claim, 400, 'code')).toMatchObject({ code: 'invalid_request' });
    expect(await server.request(claim, 409, { code, path: elsewhere.dir })).toEqual({
      code: 'agent_review_conflict', error: `This invitation is for ${await realpath(server.repo.dir)}; run the command in that checkout`,
    });
    await server.request(claim, 404);

    const claimed = await server.request(claim, 200, { code, path: join(server.repo.dir, '.') }, { authorization: 'Bearer ignored' });
    expect(claimed).toEqual({
      reviewId, agentToken: expect.stringMatching(/^[\w-]{43}$/), repoId: server.repoId, repoPath: await realpath(server.repo.dir),
      target: { mode: 'uncommitted' }, branch: 'main',
    });
    expect(server.headers().get('cache-control')).toBe('no-store');
    expect(await server.request(`/api/agent/reviews/${reviewId}/status`, 200, undefined, { authorization: `Bearer ${claimed.agentToken}` }))
      .toMatchObject({ reviewId, closed: false });
    expect(await server.request(claim, 403, { code, path: server.repo.dir })).toEqual(refused);
    const stored = await server.stored(reviewId);
    expect(JSON.parse(stored)).not.toHaveProperty('invitationDigest');
    expect(JSON.parse(stored).agentDigest).toBe(sha256(claimed.agentToken));
    for (const secret of [code, claimed.agentToken]) expect(stored).not.toContain(secret);

    // A cancelled invitation is refused the same way, after a restart too.
    const second = await server.request(`/api/repos/${server.repoId}/agent-review`, 409, {});
    expect(second.code).toBe('agent_review_conflict');
    await server.request(`/api/agent/reviews/${reviewId}/agent-close`, 200, {}, { authorization: `Bearer ${claimed.agentToken}` });
    const next = await server.request(`/api/repos/${server.repoId}/agent-review`, 201, {});
    const nextCode = next.invitation.slice(next.reviewId.length + 1);
    await server.request(`/api/agent/reviews/${next.reviewId}/close`, 200, { verdict: 'dismissed', note: 'Cancelled before an agent joined.' }, {
      authorization: `Bearer ${next.reviewerToken}`,
    });
    expect(JSON.parse(await server.stored(next.reviewId))).not.toHaveProperty('invitationDigest');
    const restarted = createApp({ key: null, dataDir: server.dataDir });
    const port = await restarted.start();
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/agent/reviews/${next.reviewId}/claim`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: nextCode, path: server.repo.dir }),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(refused);
    } finally {
      await restarted.close();
    }
  } finally {
    await server.close();
    await rm(elsewhere.dir, { recursive: true, force: true });
  }
}, 20_000);

it('still answers an invite when the classic comments cannot be marked as sent', async () => {
  const data = { comments: [{ id: 'c1', scope: 'overall' as const, text: 'Keep me', status: 'open' as const, outdated: false, createdAt: '2026-01-01T00:00:00.000Z' }], viewed: {} };
  let calls = 0;
  const server = await classicServer({ 'a.txt': 'base\n' }, {
    storage: {
      async update(_repo, _key, change) {
        if (++calls > 1) throw new Error('disk full');
        return change(data).result;
      },
    },
  });
  try {
    const invited = await server.request(`/api/repos/${server.repoId}/agent-review`, 201, {});
    expect(calls).toBe(2);
    const diff = await server.request(`/api/repos/${server.repoId}/diff?review=${invited.reviewId}`, 200, undefined, {
      authorization: `Bearer ${invited.reviewerToken}`,
    });
    expect(diff.comments).toMatchObject([{ text: 'Keep me', status: 'open' }]);
  } finally {
    await server.close();
  }
}, 20_000);
