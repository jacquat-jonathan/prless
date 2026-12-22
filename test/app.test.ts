import { describe, it, expect, afterEach, vi } from 'vitest';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/bootstrap/server';
import { ReviewStorageError } from '../src/adapters/out/filesystem/review-json';
import { legacyReview, saveReview } from './helpers/savedReview';
import { diffResponse, lineComment, unsupportedReview } from './fixtures/review-http';
import { makeTmpRepo } from './helpers/tmpRepo';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

async function setup(
  files: Record<string, string> = { 'a.txt': 'one\n' },
  options: Omit<Parameters<typeof createApp>[0], 'dataDir' | 'key'> & { key?: string | null } = {},
) {
  const repo = await makeTmpRepo(files);
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-data-'));
  const app = createApp({ key: null, dataDir, ...options });
  const port = await app.start(0);
  closers.push(() => app.close());
  const base = `http://127.0.0.1:${port}`;
  const id = await app.registerRepo(repo.dir);
  const api = async (path: string, init?: RequestInit) => {
    const r = await fetch(base + path, init);
    return { status: r.status, body: await r.json() };
  };
  const post = (path: string, body: unknown, method = 'POST') =>
    api(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { repo, app, base, id, api, post, port, dataDir };
}

/** Resolves true if an SSE "changed" event arrives within ms, else false. */
async function sawChanged(url: string, ms: number, trigger: () => Promise<void>): Promise<boolean> {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  await new Promise((r) => setTimeout(r, 400)); // let the watcher become ready
  await trigger();
  const deadline = Date.now() + ms;
  let seen = false;
  while (Date.now() < deadline && !seen) {
    const next = await Promise.race([
      reader.read(),
      new Promise<null>((r) => setTimeout(() => r(null), Math.max(1, deadline - Date.now()))),
    ]);
    if (next === null) break;
    if (next.done) break;
    if (dec.decode(next.value).includes('event: changed')) seen = true;
  }
  ctrl.abort();
  return seen;
}

describe('app', () => {
  it('diff endpoint returns files and comments', async () => {
    const s = await setup();
    await s.repo.write('a.txt', 'two\n');
    await s.post(`/api/repos/${s.id}/comments?mode=uncommitted`, { scope: 'overall', text: 'hi' });
    const r = await s.api(`/api/repos/${s.id}/diff?mode=uncommitted`);
    expect(r.status).toBe(200);
    expect(r.body.files.map((f: { path: string }) => f.path)).toEqual(['a.txt']);
    expect(r.body.comments[0].text).toBe('hi');
    expect(r.body.branch).toBe('main');
    expect(r.body.viewed).toEqual({});
  });

  it('serves the lines of a working-tree file for expanding hidden context, and refuses paths outside it', async () => {
    const { api, id } = await setup({ 'src/a.txt': 'one\ntwo\n' });
    expect(await api(`/api/repos/${id}/file?path=src%2Fa.txt`)).toEqual({ status: 200, body: { lines: ['one', 'two'] } });
    expect((await api(`/api/repos/${id}/file?path=..%2Fx`)).status).toBe(400);
    expect((await api(`/api/repos/${id}/file`)).status).toBe(400);
  });

  it('picks a folder through the injected dialog, and says so where there is none or it fails', async () => {
    const picked = await setup(undefined, { pickFolder: async () => '/Users/me/project' });
    expect(await picked.post('/api/repos/pick', {})).toEqual({ status: 200, body: { path: '/Users/me/project' } });
    const cancelled = await setup(undefined, { pickFolder: async () => null });
    expect(await cancelled.post('/api/repos/pick', {})).toEqual({ status: 200, body: { path: null } });
    const failing = await setup(undefined, { pickFolder: async () => { throw new Error('not allowed'); } });
    expect(await failing.post('/api/repos/pick', {})).toMatchObject({ status: 500, body: { error: 'not allowed', code: 'picker_error' } });
    const none = await setup(undefined, { pickFolder: null });
    expect(await none.post('/api/repos/pick', {})).toMatchObject({ status: 501, body: { code: 'not_implemented' } });
  });

  it('reviews a stack layer by its head, in both modes, and reads its files at that ref', async () => {
    const s = await setup({ 'a.txt': 'one\n' });
    await s.repo.git('checkout', '-b', 'feat/1');
    await s.repo.write('a.txt', 'two\n');
    await s.repo.git('commit', '-am', 'two');
    await s.repo.git('checkout', '-b', 'feat/2');
    await s.repo.write('b.txt', 'b\n');
    await s.repo.git('add', '.');
    await s.repo.git('commit', '-m', 'b');
    await s.repo.write('a.txt', 'three\n');

    const range = await s.api(`/api/repos/${s.id}/diff?mode=branch&base=main&head=feat%2F1`);
    expect(range.body.files.map((f: { path: string }) => f.path)).toEqual(['a.txt']);
    const workingTree = await s.api(`/api/repos/${s.id}/diff?mode=uncommitted&head=feat%2F1`);
    expect(workingTree.body.files.map((f: { path: string }) => f.path)).toEqual(['a.txt', 'b.txt']);
    expect(await s.api(`/api/repos/${s.id}/file?path=a.txt&ref=feat%2F1`)).toEqual({ status: 200, body: { lines: ['two'] } });
  });

  it('POST /api/repos registers a repo and GET lists it with name', async () => {
    const s = await setup();
    const other = await makeTmpRepo({ 'x.txt': 'x\n' });
    const added = await s.post('/api/repos', { path: other.dir });
    expect(added.status).toBe(200);
    const list = await s.api('/api/repos');
    expect(list.body.find((r: { id: string }) => r.id === added.body.id)).toMatchObject({
      path: other.dir,
      name: other.dir.split('/').pop(),
    });
  });

  it('POST /api/repos with a non-git path returns 400 with message', async () => {
    const s = await setup();
    const dir = await mkdtemp(join(tmpdir(), 'reviewer-nogit-'));
    const r = await s.post('/api/repos', { path: dir });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/not a git repository/);
  });

  it('unknown repo id returns 404 with message', async () => {
    const s = await setup();
    const r = await s.api('/api/repos/nope/diff?mode=uncommitted');
    expect(r.status).toBe(404);
    expect(r.body.error).toMatch(/unknown repo/i);
  });

  it('bad base returns 400 with message', async () => {
    const s = await setup();
    const r = await s.api(`/api/repos/${s.id}/diff?mode=branch&base=nope`);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/nope/);
  });

  it('lists branches with a default base', async () => {
    const s = await setup();
    const r = await s.api(`/api/repos/${s.id}/branches`);
    expect(r.body.defaultBase).toBe('main');
  });

  it('comment CRUD round trip', async () => {
    const s = await setup();
    const q = '?mode=uncommitted';
    const c = (await s.post(`/api/repos/${s.id}/comments${q}`, { scope: 'overall', text: 'a' })).body;
    await s.post(`/api/repos/${s.id}/comments/${c.id}${q}`, { text: 'b' }, 'PATCH');
    await s.post(`/api/repos/${s.id}/comments/status${q}`, { ids: [c.id], status: 'sent' });
    let d = (await s.api(`/api/repos/${s.id}/diff${q}`)).body;
    expect(d.comments[0]).toMatchObject({ text: 'b', status: 'sent' });
    await s.api(`/api/repos/${s.id}/comments/${c.id}${q}`, { method: 'DELETE' });
    d = (await s.api(`/api/repos/${s.id}/diff${q}`)).body;
    expect(d.comments).toEqual([]);
  });

  it('edits line text without changing anchor or status', async () => {
    const s = await setup();
    await s.repo.write('a.txt', 'two\n');
    const url = `/api/repos/${s.id}`;
    const anchor = { path: 'a.txt', side: 'new', startLine: 1, endLine: 1, code: ['two'] };
    const { body: comment } = await s.post(`${url}/comments`, { scope: 'line', text: 'before', anchor });
    expect(comment).toMatchObject({ id: expect.any(String), scope: 'line', anchor });
    await s.post(`${url}/comments/status`, { ids: [comment.id], status: 'resolved' });

    const edited = await s.post(`${url}/comments/${comment.id}`, { text: 'after' }, 'PATCH');
    const expected = { ...comment, text: 'after', status: 'resolved' };
    expect(edited).toEqual({ status: 200, body: expected });
    expect((await s.api(`${url}/diff`)).body.comments).toEqual([expected]);
  });

  it('keeps the response contract for mutations targeting a missing comment', async () => {
    const s = await setup();
    const url = `/api/repos/${s.id}/comments/missing`;
    expect(await s.post(url, { text: 'edited' }, 'PATCH')).toEqual({ status: 200, body: null });
    expect(await s.api(url, { method: 'DELETE' })).toEqual({ status: 200, body: { ok: true } });
  });

  it('confirms only the copied comments and preserves a resolution made during copy', async () => {
    const s = await setup();
    const url = `/api/repos/${s.id}`;
    const create = async (text: string) => (await s.post(`${url}/comments`, { scope: 'overall', text })).body.id as string;
    const setStatus = (ids: string[], status: string) => s.post(`${url}/comments/status`, { ids, status });
    const copied = await create('copied');
    const resolved = await create('resolved while copying');
    await setStatus([resolved], 'resolved');
    const added = await create('added while copying');

    expect(await setStatus([copied, resolved, 'missing'], 'sent')).toEqual({ status: 200, body: { ok: true } });
    expect((await s.api(`${url}/diff`)).body.comments).toMatchObject([
      { id: copied, status: 'sent' }, { id: resolved, status: 'resolved' }, { id: added, status: 'open' },
    ]);
    expect(await setStatus([resolved], 'open')).toEqual({ status: 200, body: { ok: true } });
    expect((await s.api(`${url}/diff`)).body.comments).toMatchObject([
      { id: copied, status: 'sent' }, { id: resolved, status: 'open' }, { id: added, status: 'open' },
    ]);
  });

  it('loads and edits a historical anchored review through the real HTTP and disk adapters', async () => {
    const s = await setup();
    await s.repo.write('a.txt', 'two\n');
    const url = `/api/repos/${s.id}`;
    const raw = await legacyReview();
    const pathname = await saveReview(s.dataDir, s.repo.dir, raw);
    const first = await s.api(`${url}/diff`);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      ...diffResponse, files: [{ ...diffResponse.files[0], hash: expect.stringMatching(/^[a-f0-9]{40}$/) }], lookedAt: null,
    });
    expect(await readFile(pathname, 'utf8')).toBe(raw);

    const expected = { ...lineComment, text: 'Edited over HTTP' };
    expect(await s.post(`${url}/comments/legacy-line`, { text: expected.text }, 'PATCH')).toEqual({ status: 200, body: expected });
    expect((await s.api(`${url}/diff`)).body.comments).toEqual([expected]);
    expect(JSON.parse(await readFile(pathname, 'utf8'))).toEqual({ version: 1, comments: [expected], viewed: {} });
  });

  it('loads and updates a legacy line comment whose original editor removed its anchor', async () => {
    const s = await setup();
    const url = `/api/repos/${s.id}`;
    const original = JSON.parse(await legacyReview()).comments[0];
    const comment = { ...original, anchor: undefined, text: 'Edited by the previous reviewer' };
    const sibling = { ...original, id: 'sibling', scope: 'overall', anchor: undefined, text: 'Keep this comment' };
    const raw = JSON.stringify({ comments: [comment, sibling], viewed: {} });
    const saved = JSON.parse(raw);
    const pathname = await saveReview(s.dataDir, s.repo.dir, raw);
    const first = await s.api(`${url}/diff`);
    expect(first.status).toBe(200);
    expect(first.body.comments).toEqual(saved.comments);
    expect(await readFile(pathname, 'utf8')).toBe(raw);

    const text = 'Updated without a line location';
    const result = await s.post(`${url}/comments/${comment.id}`, { text }, 'PATCH');
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ...saved.comments[0], text });
    const comments = [result.body, saved.comments[1]];
    expect((await s.api(`${url}/diff`)).body.comments).toEqual(comments);
    expect(JSON.parse(await readFile(pathname, 'utf8'))).toEqual({ version: 1, comments, viewed: {} });
  });

  it.each([
    ['{', 500, 'review_invalid'],
    ['{"version":2}', 409, 'review_unsupported_version'],
  ])('rejects a bad saved review on HTTP read and mutation (%s)', async (raw, status, code) => {
    const s = await setup();
    const url = `/api/repos/${s.id}`;
    const pathname = await saveReview(s.dataDir, s.repo.dir, raw);
    const expected = status === unsupportedReview.status ? unsupportedReview : { status, body: { code, error: expect.any(String) } };
    expect(await s.api(`${url}/diff`)).toEqual(expected);
    expect(await s.post(`${url}/comments`, { scope: 'overall', text: 'new' })).toEqual(expected);
    expect(await readFile(pathname, 'utf8')).toBe(raw);
  });

  it('exposes a stable access-denied error when review storage cannot be read', async () => {
    const s = await setup(undefined, {
      storage: { update: async () => { throw new ReviewStorageError('review_access_denied', 'Permission denied'); } },
    });
    expect(await s.api(`/api/repos/${s.id}/diff`)).toEqual({
      status: 500, body: { code: 'review_access_denied', error: 'Permission denied' },
    });
  });

  it('validates query, JSON body and mutation payloads before changing a review', async () => {
    const s = await setup();
    const url = `/api/repos/${s.id}`;
    const invalid = { status: 400, body: { code: 'invalid_request', error: expect.any(String) } };
    expect(await s.api(`${url}/diff?mode=unsupported`)).toEqual(invalid);
    expect(await s.api(`${url}/diff?mode=branch`)).toEqual(invalid);
    expect(await s.post('/api/repos', { path: '' })).toEqual(invalid);
    expect(await s.post(`${url}/comments`, null)).toEqual(invalid);
    expect(await s.post(`${url}/comments`, { scope: 'file', text: 'missing path' })).toEqual(invalid);
    expect(await s.post(`${url}/comments`, { scope: 'line', text: 'missing anchor' })).toEqual(invalid);
    expect(await s.post(`${url}/comments`, { scope: 'line', text: 'partial anchor', anchor: { path: 'a.txt' } })).toEqual(invalid);
    expect(await s.post(`${url}/comments/status`, { ids: false, status: 'sent' })).toEqual(invalid);
    expect(await s.post(`${url}/comments/status`, { ids: [0], status: 'sent' })).toEqual(invalid);
    expect(await s.post(`${url}/comments/status`, { ids: ['legacy-line'], status: 'toString' })).toEqual(invalid);
    expect(await s.post(`${url}/comments/status`, { ids: ['legacy-line'], status: null })).toEqual(invalid);
    expect(await s.post(`${url}/comments/legacy-line`, { text: 4 }, 'PATCH')).toEqual(invalid);
    expect(await s.post(`${url}/viewed`, { hash: 'hash' })).toEqual(invalid);
    expect(await s.post(`${url}/viewed`, { path: 'a.txt', hash: true })).toEqual(invalid);
    const headers = { 'content-type': 'application/json' };
    expect(await s.api(`${url}/comments`, { method: 'POST', headers, body: '{' })).toEqual(invalid);
    expect(await s.api(`${url}/comments`, { method: 'POST', headers })).toEqual(invalid);
    expect((await s.api(`${url}/diff`)).body.comments).toEqual([]);
  });

  it('returns structured 404s for unknown API paths', async () => {
    const s = await setup();
    const expected = { status: 404, body: { code: 'not_found', error: expect.any(String) } };
    expect(await s.api('/api/unknown')).toEqual(expected);
    expect(await s.api(`/api/repos/${s.id}/unknown`)).toEqual(expected);
  });

  it('reports watcher initialization failure and allows a later SSE client to reconnect', async () => {
    let attempts = 0;
    const s = await setup(undefined, { startWatch: () => {
      attempts++;
      const ready = attempts === 1 ? Promise.reject(new Error('watcher failed')) : Promise.resolve();
      return { ready, close: async () => undefined };
    } });
    const url = `/api/repos/${s.id}/events`;
    expect(await s.api(url)).toEqual({ status: 503, body: { code: 'watch_unavailable', error: expect.any(String) } });
    const res = await fetch(s.base + url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    await res.body?.cancel();
    expect(attempts).toBe(2);
  });

  it('delivers one watcher notification to both live SSE streams', async () => {
    let notify: () => void = () => undefined;
    let opened = 0;
    let closed = 0;
    const s = await setup(undefined, { startWatch: (_path, listener) => {
      opened++;
      notify = listener;
      listener();
      return { ready: Promise.resolve(), close: async () => { closed++; } };
    } });
    const endpoint = `${s.base}/api/repos/${s.id}/events`;
    const responses = await Promise.all([fetch(endpoint), fetch(endpoint)]);
    const readers = responses.map((response) => response.body!.getReader());
    try {
      expect(opened).toBe(1);
      const decoder = new TextDecoder();
      for (const reader of readers) {
        expect(decoder.decode((await reader.read()).value)).toContain(': connected');
      }
      notify();
      for (const reader of readers) {
        expect(decoder.decode((await reader.read()).value)).toContain('event: changed');
      }
    } finally {
      await Promise.all(readers.map((reader) => reader.cancel()));
      await s.app.close();
    }
    expect(closed).toBe(1);
  });

  it('logs a watcher close failure while shutting down an active stream', async () => {
    const failure = new Error('could not close');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const s = await setup(undefined, {
        startWatch: () => ({ ready: Promise.resolve(), close: async () => { throw failure; } }),
      });
      const response = await fetch(`${s.base}/api/repos/${s.id}/events`);
      expect(response.status).toBe(200);
      await s.app.close();
      expect(log).toHaveBeenCalledWith('reviewer: could not close watcher:', failure);
    } finally {
      log.mockRestore();
    }
  });

  it('reports unexpected adapter failures without pretending the review is empty', async () => {
    const s = await setup(undefined, { storage: { update: async () => { throw new Error('unexpected failure'); } } });
    expect(await s.api(`/api/repos/${s.id}/diff`)).toEqual({
      status: 500, body: { code: 'internal_error', error: 'unexpected failure' },
    });
  });

  it('viewed tick can be set and cleared', async () => {
    const s = await setup();
    await s.repo.write('a.txt', 'two\n');
    const q = '?mode=uncommitted';
    const hash = (await s.api(`/api/repos/${s.id}/diff${q}`)).body.files[0].hash;
    await s.post(`/api/repos/${s.id}/viewed${q}`, { path: 'a.txt', hash });
    expect((await s.api(`/api/repos/${s.id}/diff${q}`)).body.viewed).toEqual({ 'a.txt': hash });
    await s.post(`/api/repos/${s.id}/viewed${q}`, { path: 'a.txt', hash: null });
    expect((await s.api(`/api/repos/${s.id}/diff${q}`)).body.viewed).toEqual({});
  });

  it('SSE emits changed after a file is edited', async () => {
    const s = await setup();
    const seen = await sawChanged(`${s.base}/api/repos/${s.id}/events`, 4000, () => s.repo.write('a.txt', 'edited\n'));
    expect(seen).toBe(true);
  });

  it('SSE does not emit for noise inside .git/objects', async () => {
    const s = await setup();
    const seen = await sawChanged(`${s.base}/api/repos/${s.id}/events`, 1500, async () => {
      await mkdir(join(s.repo.dir, '.git', 'objects', 'zz'), { recursive: true });
      await writeFile(join(s.repo.dir, '.git', 'objects', 'zz', 'noise'), 'x');
    });
    expect(seen).toBe(false);
  });

  it('server listens on loopback only', async () => {
    const s = await setup();
    expect(s.app.server.address()).toMatchObject({ address: '127.0.0.1' });
  });
});

/** Raw request so tests can set Host and Origin, which fetch will not let them. */
function raw(port: number, opts: { method?: string; path: string; headers?: Record<string, string>; body?: string }) {
  return new Promise<{ status: number; body: string }>((ok, fail) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path, headers: opts.headers },
      (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => ok({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', fail);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

describe('local API hardening', () => {
  it('rejects a Host header that is not loopback (DNS rebinding)', async () => {
    const s = await setup();
    const r = await raw(s.port, { path: '/api/repos', headers: { host: `evil.example:${s.port}` } });
    expect(r.status).toBe(403);
    expect(r.body).not.toContain(s.repo.dir);
  });

  it('rejects a cross-origin Origin header', async () => {
    const s = await setup();
    const r = await raw(s.port, { path: '/api/repos', headers: { origin: 'http://evil.example' } });
    expect(r.status).toBe(403);
  });

  it('rejects a POST that is not application/json', async () => {
    const s = await setup();
    const r = await raw(s.port, {
      method: 'POST', path: `/api/repos/${s.id}/comments?mode=uncommitted`,
      headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ scope: 'overall', text: 'x' }),
    });
    expect(r.status).toBe(415);
    expect((await s.api(`/api/repos/${s.id}/diff?mode=uncommitted`)).body.comments).toEqual([]);
  });

  it('still accepts loopback and localhost hosts and the same origin', async () => {
    const s = await setup();
    const ok1 = await raw(s.port, { path: '/api/repos', headers: { host: `127.0.0.1:${s.port}`, origin: `http://127.0.0.1:${s.port}` } });
    const ok2 = await raw(s.port, { path: '/api/repos', headers: { host: `localhost:${s.port}` } });
    expect([ok1.status, ok2.status]).toEqual([200, 200]);
  });
});
