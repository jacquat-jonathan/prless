import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAgentReviews } from '../src/application/agent-review';
import { createAgentRoutes } from '../src/adapters/in/http/agent-routes';
import { writePrivateFile } from '../src/adapters/out/filesystem/agent-store';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

it('cancels an agent wait when the connection closes and skips writing a response', async () => {
  const reviews = createAgentReviews({
    pendingTransactions: new Map<string, Promise<unknown>>(),
    storage: { load: async () => undefined, save: async () => undefined, list: async () => [], summaries: async () => [] },
    notesEnabled: () => false,
    snapshotTree: async () => null,
    compareTrees: async () => [],
    async capture() { return { patch: '', branch: 'main', files: [], commits: { base: null, tip: null } }; },
    reanchor: comment => comment,
    newId: () => 'id',
    now: () => '2026-01-01',
    issueToken: () => 'token',
    digest: token => token,
  });
  const entered = deferred();
  const handled = deferred();
  const send = vi.fn();
  const waiting = vi.spyOn(reviews, 'wait').mockImplementation(async (_id, _token, signal) => {
    entered.resolve();
    await once(signal, 'abort');
    return { kind: 'pending' };
  });
  const routes = createAgentRoutes({
    key: null, requireKey: () => undefined,
    reviews, pageOpen: () => false, readImage: async () => null, send, registerRepo: async () => 'repo', checkoutRoot: async path => path, readBody: async () => ({}),
  });
  const server = createServer((request, response) => {
    void routes.protocol(request, response, new URL(request.url!, 'http://localhost')).then(handled.resolve, handled.reject);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const caller = new AbortController();
  try {
    const request = fetch(`http://127.0.0.1:${port}/api/agent/reviews/review/wait`, {
      method: 'POST', headers: { authorization: 'Bearer agent-token' }, signal: caller.signal,
    });
    const aborted = expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await entered.promise;
    caller.abort();
    await aborted;
    await handled.promise;
    expect(waiting).toHaveBeenCalledExactlyOnceWith('review', 'agent-token', expect.objectContaining({ aborted: true }));
    expect(send).not.toHaveBeenCalled();
  } finally {
    caller.abort();
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  }
});

it('keeps the original entry and removes temporary files when an atomic replacement fails', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'reviewer-agent-write-'));
  try {
    const destination = join(directory, 'feedback.json');
    await mkdir(destination);
    const original = join(destination, 'previous');
    await writeFile(original, 'previous result');
    await expect(writePrivateFile(destination, { batchId: 'new' })).rejects.toThrow();
    expect(await readFile(original, 'utf8')).toBe('previous result');
    expect(await readdir(directory)).toEqual(['feedback.json']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
