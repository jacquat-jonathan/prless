import { afterEach, expect, it, vi } from 'vitest';
import { createAgentClient } from '../../src/adapters/out/http/agent-client';
import { api, subscribe } from '../../src/adapters/out/http/api';
const base = { ...api, subscribe };
afterEach(() => vi.unstubAllGlobals());
it('isolates reviewer mutations with the review id and bearer token', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({
      id: 'comment-1', scope: 'overall', text: 'Please change',
      status: 'open', outdated: false, createdAt: '2026-01-01',
    }))
    .mockResolvedValueOnce(Response.json({
      batchId: '00000000-0000-0000-0000-000000000001', revisionId: '00000000-0000-0000-0000-000000000002',
    }));
  vi.stubGlobal('fetch', fetch);
  const agent = createAgentClient('review-1', 'secret', base);
  await agent.client.addComment('repo', { mode: 'uncommitted' }, { scope: 'overall', text: 'Please change' });
  expect(fetch).toHaveBeenCalledWith('/api/repos/repo/comments?mode=uncommitted&review=review-1', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ authorization: 'Bearer secret' }) }));
  await agent.send(['comment-1']);
  expect(fetch).toHaveBeenLastCalledWith('/api/agent/reviews/review-1/send', expect.objectContaining({ method: 'POST', body: JSON.stringify({ ids: ['comment-1'] }) }));
});
it('surfaces server errors without sending a classic mutation', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, statusText: 'Conflict', json: async () => ({ error: 'Batch pending' }) }));
  const agent = createAgentClient('review-2', 'token', base);
  await expect(agent.send(['x'])).rejects.toThrow('Batch pending');
});
it('tells a tab whose reviewer token was refused how to get a fresh link', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403, statusText: 'Forbidden', json: async () => ({ error: 'Invalid review credentials' }) }));
  const agent = createAgentClient('review-3', 'stale', base);
  await expect(agent.inspect()).rejects.toThrow('This tab has no reviewer token for review review-3. Ask the agent to reopen it, or run prless --agent open review-3.');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, statusText: 'Not Found', json: async () => ({ error: 'Unknown review' }) }));
  await expect(agent.inspect()).rejects.toThrow('Unknown review');
});
