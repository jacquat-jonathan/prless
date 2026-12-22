import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeTmpRepo } from './helpers/tmpRepo';

/** Starts the real `bin/review` command and resolves with its URL once it prints it. */
function startCli(repo: string, dataDir: string) {
  const child = spawn(resolve('bin/prless'), [repo, '--no-open'], { env: { ...process.env, PRLESS_DATA_DIR: dataDir } });
  const url = new Promise<string>((ok, fail) => {
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      const m = /prless: (http\S+)/.exec(out);
      if (m) ok(m[1]);
    });
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => fail(new Error(`cli exited early (${code}): ${out}`)));
  });
  const stop = () =>
    new Promise<number | null>((ok) => {
      child.removeAllListeners('exit');
      child.on('exit', (code) => ok(code));
      child.kill('SIGTERM');
    });
  return { url, stop };
}

describe('review command, end to end', () => {
  it('review command serves a diff for a temp repo end to end', async () => {
    const repo = await makeTmpRepo({ 'src/A.kt': 'val a = 1\n' });
    await repo.write('src/A.kt', 'val a = 2\n');
    await repo.write('NEW.md', 'untracked\n');
    const cli = startCli(repo.dir, await mkdtemp(join(tmpdir(), 'reviewer-e2e-')));
    try {
      const url = new URL(await cli.url);
      const origin = url.origin;
      const id = url.searchParams.get('repo')!;
      const key = { 'x-prless-key': new URLSearchParams(url.hash.slice(1)).get('key')! };

      const page = await fetch(`${origin}/`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('<div id="app">');

      const repos = await (await fetch(`${origin}/api/repos`, { headers: key })).json();
      expect(repos.map((r: { id: string }) => r.id)).toContain(id);

      const q = '?mode=uncommitted';
      const post = await fetch(`${origin}/api/repos/${id}/comments${q}`, {
        method: 'POST',
        headers: { ...key, 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'overall', text: 'looks risky' }),
      });
      expect(post.status).toBe(200);

      const diff = await (await fetch(`${origin}/api/repos/${id}/diff${q}`, { headers: key })).json();
      expect(diff.files.map((f: { path: string; status: string }) => [f.path, f.status])).toEqual(
        expect.arrayContaining([['src/A.kt', 'modified'], ['NEW.md', 'added']]),
      );
      expect(diff.comments.map((c: { text: string }) => c.text)).toEqual(['looks risky']);
    } finally {
      expect(await cli.stop()).toBe(0);
    }
  });
});
