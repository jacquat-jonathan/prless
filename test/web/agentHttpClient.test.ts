import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createAgentClient } from '../../src/adapters/out/http/agent-client';
import { api, subscribe } from '../../src/adapters/out/http/api';
import { lineComment } from '../fixtures/review-http';
const base = { ...api, subscribe };

const review = randomUUID();
const batch = randomUUID();
const revision = randomUUID();
const id = randomUUID();
const query = { mode: 'branch', base: 'feature/work' } as const;
const location = '/api/repos/a%20b';
// The review's own target decides the range: the page's query never reaches the URL.
const queryString = `?review=${review}`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('decodes each review endpoint and uses the same authenticated context for all requests', async () => {
  const state = {
    id: review, repoId: 'repo', closed: false, closure: null, target: { mode: 'uncommitted' }, activeBatchId: batch, awaitingAgent: false,
    revisions: [{ id: revision, branch: 'main', capturedAt: '2026-01-01' }],
    replies: [{ id, commentId: id, batchId: batch, revisionId: revision, text: 'Fixed', author: 'agent', outcome: 'fixed' }],
    rounds: [{
      batchId: batch, number: 1, sentRevisionId: revision, submittedRevisionId: revision, summary: 'Fixed it.',
      sentAt: '2026-01-01T00:00:00.000Z', answeredAt: '2026-01-01T00:05:00.000Z', replies: 1, checks: [], comparable: true,
    }],
  };
  const diff = { branch: 'main', files: [], comments: [], viewed: {} };
  const closure = { by: 'reviewer', verdict: 'approved-commit', note: 'Squash first', at: '2026-01-01T00:00:00.000Z' };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(state))
    .mockResolvedValueOnce(Response.json(diff))
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ closed: true, closure }))
    .mockResolvedValueOnce(Response.json({ target: query }));
  vi.stubGlobal('fetch', fetch);
  const agent = createAgentClient(review, 'token', base);
  await expect(agent.inspect()).resolves.toEqual(state);
  await expect(agent.client.diff('a b', query)).resolves.toEqual(diff);
  await expect(agent.client.editComment('a b', query, 'i/d', 'updated')).resolves.toBeNull();
  await expect(agent.client.deleteComment('a b', query, 'i/d')).resolves.toEqual({ ok: true });
  await expect(agent.client.changeCommentStatus('a b', query, [id], 'resolve')).resolves.toEqual({ ok: true });
  await expect(agent.client.changeCommentStatus('a b', query, [id], 'reopen')).resolves.toEqual({ ok: true });
  await expect(agent.client.setViewed('a b', query, 'file', null)).resolves.toEqual({ ok: true });
  await expect(agent.close({ verdict: 'approved-commit', note: 'Squash first' })).resolves.toEqual({ closed: true, closure });
  await expect(agent.setTarget(query)).resolves.toEqual({ target: query });
  expect(fetch.mock.calls.map(([url, init]) => [url, init.method, init.body])).toEqual([
    [`/api/agent/reviews/${review}`, 'GET', undefined],
    [`${location}/diff${queryString}`, 'GET', undefined],
    [`${location}/comments/i%2Fd${queryString}`, 'PATCH', '{"text":"updated"}'],
    [`${location}/comments/i%2Fd${queryString}`, 'DELETE', undefined],
    [`${location}/comments/status${queryString}`, 'POST', JSON.stringify({ ids: [id], status: 'resolved' })],
    [`${location}/comments/status${queryString}`, 'POST', JSON.stringify({ ids: [id], status: 'open' })],
    [`${location}/viewed${queryString}`, 'POST', '{"path":"file","hash":null}'],
    [`/api/agent/reviews/${review}/close`, 'POST', '{"verdict":"approved-commit","note":"Squash first"}'],
    [`/api/agent/reviews/${review}/target`, 'POST', JSON.stringify(query)],
  ]);
  expect(fetch.mock.calls.every(([, { headers }]) => headers.authorization === 'Bearer token')).toBe(true);
  await expect(agent.client.changeCommentStatus('a b', query, [id], 'confirmCopy')).rejects.toThrow('Send feedback');
  expect(fetch).toHaveBeenCalledTimes(9);
  // An agent review starts no other agent review.
  expect('inviteAgent' in base && createAgentClient(review, 'token', base).client).toMatchObject({ inviteAgent: undefined });
});

it('rejects wrong-review, malformed and structured error responses', async () => {
  const wrongReview = { id: randomUUID(), repoId: 'repo', closed: false, closure: null, target: { mode: 'uncommitted' }, activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds: [] };
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json(wrongReview))
    .mockResolvedValueOnce(Response.json({ closed: true }))
    .mockResolvedValueOnce(Response.json({ batchId: 'bad', revisionId: revision }))
    .mockResolvedValueOnce(Response.json({ target: { mode: 'branch' } }))
    .mockResolvedValueOnce(Response.json({ error: 'Wrong token', code: 'agent_review_forbidden' }, { status: 403 })));
  const agent = createAgentClient(review, 'token', base);
  for (const action of [agent.inspect, () => agent.close({ verdict: 'approved' }), () => agent.send([id]), () => agent.setTarget(query)]) {
    await expect(action()).rejects.toThrow('invalid response');
  }
  // A refused reviewer token from inspect carries the way to a fresh link instead of the server's message.
  await expect(agent.inspect()).rejects.toMatchObject({
    message: `This tab has no reviewer token for review ${review}. Ask the agent to reopen it, or run prless --agent open ${review}.`,
    status: 403, code: 'agent_review_forbidden',
  });
});

it('rejects legacy anchorless comments in agent review responses', async () => {
  const comment = { ...lineComment, anchor: undefined };
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ branch: 'main', files: [], comments: [comment], viewed: {} }))
    .mockResolvedValueOnce(Response.json(comment))
    .mockResolvedValueOnce(Response.json(comment)));
  const agent = createAgentClient(review, 'token', base);
  await expect(agent.client.diff('repo', query)).rejects.toThrow('invalid response');
  await expect(agent.client.editComment('repo', query, comment.id, comment.text)).rejects.toThrow('invalid response');
  await expect(agent.client.addComment('repo', query, lineComment)).rejects.toThrow('invalid response');
});

it('checks for agent-only updates between Git events and releases both subscriptions', () => {
  vi.useFakeTimers();
  const close = vi.fn();
  const callbacks = new Map<string, () => void>();
  class Events {
    addEventListener(event: string, callback: () => void) { callbacks.set(event, callback); }
    close = close;
  }
  vi.stubGlobal('EventSource', Events);
  const onChange = vi.fn();
  const agent = createAgentClient(review, 'token', base);
  const stop = agent.client.subscribe('repo', onChange);
  callbacks.get('changed')?.();
  expect(onChange).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(2000);
  expect(onChange).toHaveBeenCalledTimes(2);
  stop();
  vi.advanceTimersByTime(4000);
  expect(onChange).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledOnce();
});

it('reads the changes of a round with the reviewer token and refuses a malformed answer', async () => {
  const changes = { kind: 'changes', batchId: batch, number: 1, sentAt: '2026-01-01T00:00:00.000Z', answeredAt: '2026-01-01T00:05:00.000Z', files: [] };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(changes))
    .mockResolvedValueOnce(Response.json({ kind: 'changes', batchId: batch, number: 1 }));
  vi.stubGlobal('fetch', fetch);
  const agent = createAgentClient(review, 'token', base);
  await expect(agent.round('a/b')).resolves.toEqual(changes);
  await expect(agent.round(batch)).rejects.toThrow('invalid response');
  expect(fetch.mock.calls.map(([url, init]) => [url, init.method, init.headers.authorization])).toEqual([
    [`/api/agent/reviews/${review}/rounds/a%2Fb`, 'GET', 'Bearer token'],
    [`/api/agent/reviews/${review}/rounds/${batch}`, 'GET', 'Bearer token'],
  ]);
});
