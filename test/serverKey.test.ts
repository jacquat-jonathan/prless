import http from 'node:http';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KEY_HEADER, serverKey } from '../src/adapters/out/filesystem/server-key';
import { createApp } from '../src/bootstrap/server';
import { makeTmpRepo } from './helpers/tmpRepo';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

async function setup() {
  const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-key-'));
  const key = serverKey(dataDir);
  const app = createApp({ dataDir, key });
  const origin = `http://127.0.0.1:${await app.start(0)}`;
  closers.push(() => app.close());
  const id = await app.registerRepo(repo.dir);
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(origin + path, init);
    return { status: response.status, headers: response.headers, body: await response.json().catch(() => null) };
  };
  return { repo, dataDir, key, origin, id, call };
}

describe('server key', () => {
  it('is made once, for the user alone, and refuses a damaged file', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'reviewer-key-')), 'new');
    const key = serverKey(dir);
    expect(key).toMatch(/^[\w-]{43}$/);
    expect(serverKey(dir)).toBe(key);
    expect((await stat(join(dir, 'server-key'))).mode & 0o777).toBe(0o600);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    await writeFile(join(dir, 'server-key'), 'short');
    expect(() => serverKey(dir)).toThrow('does not hold a key');
    expect(await readFile(join(dir, 'server-key'), 'utf8')).toBe('short');
  });

  it('is required by the repositories, their reviews and joining, and by nothing a link must open first', async () => {
    const { call, key, id } = await setup();
    const post = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };
    for (const [path, init] of [
      ['/api/repos', undefined], ['/api/repos', post], [`/api/repos/${id}`, { method: 'DELETE' }],
      [`/api/repos/${id}/diff?mode=uncommitted`, undefined], [`/api/repos/${id}/branches`, undefined],
      [`/api/repos/${id}/events`, undefined], [`/api/repos/${id}/events?key=wrong`, undefined],
      // Naming a review does not open what the repository answers itself.
      [`/api/repos/${id}/file?path=a.txt&review=x`, undefined], [`/api/repos/${id}/events?review=x`, undefined],
      ['/api/agent/reviews', post],
    ] as const) {
      expect(await call(path, init), path).toMatchObject({ status: 403, body: { code: 'key_required' } });
    }
    const given = { headers: { [KEY_HEADER]: key } };
    expect((await call('/api/repos', given)).status).toBe(200);
    expect((await call(`/api/repos/${id}/diff?mode=uncommitted`, given)).status).toBe(200);
    expect((await call('/api/repos', { headers: { [KEY_HEADER]: `${key}x` } })).status).toBe(403);
    expect((await call('/api/agent/health')).status).toBe(200);
    // Reviews check their own bearer token.
    expect((await call(`/api/repos/${id}/diff?review=x`)).status).not.toBe(403);
    expect((await call('/')).status).not.toBe(403);
  });

  it('opens the event stream from the address, where EventSource can put it', async () => {
    const { origin, id, key } = await setup();
    const controller = new AbortController();
    const response = await fetch(`${origin}/api/repos/${id}/events?key=${key}`, { signal: controller.signal });
    expect(response.status).toBe(200);
    controller.abort();
  });

  it('answers with headers that forbid framing and foreign scripts, and refuses huge bodies', async () => {
    const { call, key } = await setup();
    const { headers } = await call('/api/agent/health');
    expect(headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    const huge = await call('/api/repos', {
      method: 'POST', headers: { [KEY_HEADER]: key, 'content-type': 'application/json' }, body: `"${'x'.repeat(10 * 1024 * 1024)}"`,
    });
    expect(huge).toMatchObject({ status: 413, body: { code: 'too_large' } });
  });

  it('keeps what it stores readable by the user alone', async () => {
    const { call, key, id, dataDir } = await setup();
    await call(`/api/repos/${id}/comments?mode=uncommitted`, {
      method: 'POST', headers: { [KEY_HEADER]: key, 'content-type': 'application/json' }, body: '{"scope":"overall","text":"hi"}',
    });
    expect((await stat(join(dataDir, 'registry.json'))).mode & 0o777).toBe(0o600);
    expect((await stat(join(dataDir, 'repos'))).mode & 0o777).toBe(0o700);
  });

  it('refuses a request for another host', async () => {
    const { origin, key } = await setup();
    const status = await new Promise((resolve, reject) => {
      http.get(`${origin}/api/repos`, { headers: { host: 'evil.example', [KEY_HEADER]: key } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject);
    });
    expect(status).toBe(403);
  });
});
