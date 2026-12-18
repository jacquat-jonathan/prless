import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/bootstrap/server';
import { createAgentClient } from '../src/adapters/out/http/agent-cli-client';
import { createAgentCommand } from '../src/adapters/in/cli/agent-cli';
import { makeTmpRepo } from './helpers/tmpRepo';

it('enforces the authenticated agent protocol and keeps reviewer mutations attached to their review', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-http-'));
  const repo = await makeTmpRepo({ 'a.txt': 'before\n' });
  const other = await makeTmpRepo({ 'other.txt': 'other\n' });
  await writeFile(join(repo.dir, 'a.txt'), 'new material\n');
  const app = createApp({ dataDir, agentWaitMs: 80 });
  const port = await app.start();
  try {
    await writeFile(join(dataDir, 'server.json'), JSON.stringify({ port, pid: process.pid }));
    const prefix = `http://127.0.0.1:${port}`;
    const client = createAgentClient(dataDir);
    const joined = await client.join(repo.dir);
    const { reviewId, agentToken } = joined;
    const reviewUrl = new URL(joined.url);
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
      await request(`${protocol}/close`, 200, {});
      await createAgentCommand(client).parseAsync(['wait', reviewId], { from: 'user' });
      expect(JSON.parse(stdout.mock.calls.at(-1)?.[0])).toEqual({ kind: 'closed', reviewId });
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 20_000);
