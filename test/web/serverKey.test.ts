import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, setServerKey, subscribe } from '../../src/adapters/out/http/api';

beforeEach(() => setServerKey('secret'));
afterEach(() => {
  setServerKey(null);
  vi.unstubAllGlobals();
});

it('adds the server key to every request, beside its own headers', async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ id: 'repo' }));
  vi.stubGlobal('fetch', fetch);
  await api.addRepo('/repo');
  const headers = new Headers(fetch.mock.calls[0][1]?.headers);
  expect([headers.get('x-prless-key'), headers.get('content-type')]).toEqual(['secret', 'application/json']);
});

it('puts the key in the address of the event stream', () => {
  const urls: string[] = [];
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor(url: string) {
      super();
      urls.push(url);
    }
    close() {}
  });
  subscribe('repo', () => {})();
  expect(urls).toEqual(['/api/repos/repo/events?key=secret']);
});
