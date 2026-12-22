import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/bootstrap/server';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

describe('static files', () => {
  it('returns a build instruction when no page is present', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-data-'));
    const app = createApp({ key: null, dataDir, webDir: dataDir });
    const port = await app.start();
    closers.push(() => app.close());
    const res = await fetch(`http://127.0.0.1:${port}/`);
    expect(res.status).toBe(404);
    expect(await res.text()).toContain('npm run build');
  });

  it('a directory URL such as /assets falls back to the page instead of failing with a 500', async () => {
    const web = await mkdtemp(join(tmpdir(), 'reviewer-web-'));
    await writeFile(join(web, 'index.html'), '<div id="app"></div>');
    await mkdir(join(web, 'assets'));
    const app = createApp({ key: null, dataDir: await mkdtemp(join(tmpdir(), 'reviewer-data-')), webDir: web });
    const port = await app.start(0);
    closers.push(() => app.close());
    const res = await fetch(`http://127.0.0.1:${port}/assets`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('id="app"');
  });
});
