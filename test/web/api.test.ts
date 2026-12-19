import { afterEach, expect, it, vi } from 'vitest';
import { api, subscribe } from '../../src/adapters/out/http/api';
import type { Query } from '../../src/contracts/http/review-contract';
import { diffResponse, lineComment, unsupportedReview } from '../fixtures/review-http';

afterEach(() => vi.unstubAllGlobals());

it('sends only the copied comment IDs to the selected comparison', async () => {
  const fetch = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetch);
  await expect(api.changeCommentStatus('repo', { mode: 'branch', base: 'feature/a+b' }, ['a', 'b'], 'confirmCopy'))
    .resolves.toEqual({ ok: true });
  expect(fetch).toHaveBeenCalledWith('/api/repos/repo/comments/status?mode=branch&base=feature%2Fa%2Bb', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids: ['a', 'b'], status: 'sent' }),
  });
});

const query: Query = { mode: 'uncommitted' };
const file = diffResponse.files[0];
const hunk = file.hunks[0];
const withHunk = (patch: Record<string, unknown>) => ({ ...file, hunks: [{ ...hunk, ...patch }] });
const withLine = (line: unknown) => withHunk({ lines: [line] });
const whenFetchReturns = (response: Response) => {
  const fetch = vi.fn(async () => response);
  vi.stubGlobal('fetch', fetch);
  return fetch;
};

it('loads the shared HTTP snapshot including the line anchor', async () => {
  const fetch = whenFetchReturns(Response.json(diffResponse));
  await expect(api.diff('repo', query)).resolves.toEqual(diffResponse);
  expect(fetch).toHaveBeenCalledWith('/api/repos/repo/diff?mode=uncommitted', undefined);
});

it('loads the shared HTTP error with its message and machine-readable code', async () => {
  whenFetchReturns(Response.json(unsupportedReview.body, { status: unsupportedReview.status }));
  await expect(api.diff('repo', query)).rejects.toMatchObject({
    status: unsupportedReview.status, code: unsupportedReview.body.code, message: unsupportedReview.body.error,
  });
});

it.each([
  [Response.json({ error: 'Legacy message' }, { status: 400 }), 'Legacy message', 400],
  [Response.json({ error: true, code: 1 }, { status: 400, statusText: 'Bad Request' }), 'Bad Request', 400],
  [new Response('not JSON', { status: 500 }), 'HTTP 500', 500],
] as const)('keeps HTTP error messages usable across older servers and proxies', async (response, message, status) => {
  whenFetchReturns(response);
  await expect(api.diff('repo', query)).rejects.toMatchObject({ message, status, code: undefined });
});

it.each<readonly [string, unknown]>([
  ['no snapshot', null],
  ['invalid branch', { ...diffResponse, branch: null }],
  ['non-array files', { ...diffResponse, files: {} }],
  ['non-array comments', { ...diffResponse, comments: {} }],
  ['partial comment anchor', { ...diffResponse, comments: [{ ...lineComment, anchor: { path: 'a.txt' } }] }],
  ['non-record marks', { ...diffResponse, viewed: [] }],
  ['invalid mark', { ...diffResponse, viewed: { 'a.txt': 7 } }],
  ...[
    null,
    { ...file, path: '' },
    { ...file, oldPath: 1 },
    { ...file, status: 'changed' },
    { ...file, added: 1.25 },
    { ...file, removed: -1 },
    { ...file, collapsedByDefault: null },
    { ...file, hash: 8 },
    { ...file, hunks: false },
    { ...file, hunks: [null] },
    withHunk({ header: '' }),
    withHunk({ lines: null }),
    withLine(null),
    withLine({ kind: 'add', text: null, newNo: 1 }),
    withLine({ kind: 'add', text: 'x', oldNo: 1, newNo: 1 }),
    withLine({ kind: 'add', text: 'x' }),
    withLine({ kind: 'del', text: 'x', newNo: 1 }),
    withLine({ kind: 'del', text: 'x', oldNo: 1, newNo: 1 }),
    withLine({ kind: 'context', text: 'x', oldNo: 1 }),
    withLine({ kind: 'context', text: 'x', newNo: 1 }),
    withLine({ kind: 'other', text: 'x' }),
  ].map((invalid, index) => [`malformed file case ${index + 1}`, { ...diffResponse, files: [invalid] }] as const),
])('rejects success with %s before application state can consume it', async (_label, body) => {
  whenFetchReturns(Response.json(body));
  await expect(api.diff('repo', query)).rejects.toThrow('Reviewer server returned an invalid response.');
});

it('accepts old and new line numbers together for context lines and optional original file paths', async () => {
  const body = {
    ...diffResponse,
    files: [{ ...withLine({ kind: 'context', text: 'x', oldNo: 1, newNo: 1 }), oldPath: 'old.txt' }],
    viewed: { 'a.txt': file.hash },
  };
  whenFetchReturns(Response.json(body));
  await expect(api.diff('repo', query)).resolves.toEqual(body);
});

it('accepts an anchorless legacy line comment in a classic diff and edit response', async () => {
  const comment = { ...lineComment, anchor: undefined };
  const body = { ...diffResponse, comments: [comment] };
  whenFetchReturns(Response.json(body));
  await expect(api.diff('repo', query)).resolves.toEqual(body);
  whenFetchReturns(Response.json(comment));
  await expect(api.editComment('repo', query, comment.id, comment.text)).resolves.toEqual(comment);
});

it('rejects an unreadable success response', async () => {
  whenFetchReturns(new Response('<html>unexpected content</html>'));
  await expect(api.diff('repo', query)).rejects.toThrow('Reviewer server returned an invalid response.');
});

it.each([
  ['repository list', () => api.repos(), [{ id: 'repo', path: '/repo', name: 'repo' }], [{ id: 'repo' }]],
  ['registration', () => api.addRepo('/repo'), { id: 'repo' }, { id: false }],
  ['branches', () => api.branches('repo'), { local: ['main'], remote: [], defaultBase: 'main' }, { local: ['main'], remote: [], defaultBase: 1 }],
  ['empty branches', () => api.branches('repo'), { local: [], remote: [], defaultBase: null }, { local: [], remote: null, defaultBase: null }],
  ['new comment', () => api.addComment('repo', query, lineComment), lineComment, { id: true }],
  ['edited comment', () => api.editComment('repo', query, 'legacy-line', 'edited'), lineComment, { id: true }],
  ['missing edited comment', () => api.editComment('repo', query, 'missing', 'edited'), null, false],
  ['delete', () => api.deleteComment('repo', query, 'legacy-line'), { ok: true }, { ok: false }],
  ['view mark', () => api.setViewed('repo', query, 'a.txt', null), { ok: true }, null],
] as const)('validates the success contract for %s', async (_label, invoke, valid, invalid) => {
  whenFetchReturns(Response.json(valid));
  await expect(invoke()).resolves.toEqual(valid);
  whenFetchReturns(Response.json(invalid));
  await expect(invoke()).rejects.toThrow('Reviewer server returned an invalid response.');
});

it('handles initial/reopened and changed event notifications and closes the stream', () => {
  const connections: EventTarget[] = [];
  const close = vi.fn();
  const urls: string[] = [];
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor(url: string) {
      super();
      urls.push(url);
      connections.push(this);
    }
    close = close;
  });
  const onChange = vi.fn();
  const stop = subscribe('repo', onChange);
  expect(urls).toEqual(['/api/repos/repo/events']);
  connections[0].dispatchEvent(new Event('open'));
  connections[0].dispatchEvent(new Event('changed'));
  connections[0].dispatchEvent(new Event('open'));
  expect(onChange).toHaveBeenCalledTimes(3);
  stop();
  expect(close).toHaveBeenCalledOnce();
});

it('loads a working-tree file by its encoded path and checks the response', async () => {
  const fetch = whenFetchReturns(Response.json({ lines: ['a', ''] }));
  await expect(api.fileLines('repo', 'src/a b#.ts')).resolves.toEqual({ lines: ['a', ''] });
  expect(fetch).toHaveBeenCalledWith('/api/repos/repo/file?path=src%2Fa%20b%23.ts', undefined);
  whenFetchReturns(Response.json({ lines: ['a', 1] }));
  await expect(api.fileLines('repo', 'a')).rejects.toThrow('invalid response');
  whenFetchReturns(Response.json({}));
  await expect(api.fileLines('repo', 'a')).rejects.toThrow('invalid response');
});

it('starts an agent review of the comparison with an invitation and checks the answer', async () => {
  const reviewId = '00000000-0000-4000-8000-000000000001';
  const invited = { reviewId, repoId: 'repo', reviewerToken: 'r'.repeat(43), invitation: `${reviewId}.${'c'.repeat(43)}` };
  const fetch = whenFetchReturns(Response.json(invited, { status: 201 }));
  await expect(api.inviteAgent('repo', { mode: 'branch', base: 'main' })).resolves.toEqual(invited);
  expect(fetch).toHaveBeenCalledWith('/api/repos/repo/agent-review?mode=branch&base=main', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  whenFetchReturns(Response.json({ ...invited, invitation: `00000000-0000-4000-8000-000000000002.${'c'.repeat(43)}` }, { status: 201 }));
  await expect(api.inviteAgent('repo', query)).rejects.toThrow('invalid response');
  whenFetchReturns(Response.json({ error: 'This checkout already has an open agent review (x).', code: 'agent_review_conflict' }, { status: 409 }));
  await expect(api.inviteAgent('repo', query)).rejects.toMatchObject({ status: 409, message: 'This checkout already has an open agent review (x).' });
});
