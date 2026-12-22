import { test as base, expect } from '@playwright/test';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
type Environment = { repo: string; data: string; url: string };
const test = base.extend<{ environment: Environment }>({
  environment: async ({ browserName }, runScenario) => {
    const dir = await mkdtemp(join(tmpdir(), `reviewer-${browserName}-`));
    const repo = join(dir, 'repo');
    const data = join(dir, 'data');
    let server: ChildProcess | undefined;
    try {
      await mkdir(repo);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
      git('init', '-q');
      git('config', 'user.name', 'Reviewer Test');
      git('config', 'user.email', 'reviewer@example.test');
      await writeFile(join(repo, 'example.txt'), 'first line\noriginal line\nlast line\n');
      git('add', 'example.txt');
      git('commit', '-qm', 'Initial');
      await writeFile(join(repo, 'example.txt'), 'first line\nchanged line\nlast line\n');
      server = spawn(join(root, 'bin/prless'), [repo, '--no-open'], {
        cwd: root, env: { ...process.env, PRLESS_DATA_DIR: data, PRLESS_NO_OPEN: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      const url = await new Promise<string>((resolveUrl, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error(`CLI did not start: ${output}`)), 15_000);
        const collect = (chunk: Buffer) => {
          output += chunk.toString();
          const match = output.match(/prless: (http:\/\/\S+)/);
          if (match) { clearTimeout(timer); resolveUrl(match[1]); }
        };
        server!.stdout!.on('data', collect);
        server!.stderr!.on('data', collect);
        server!.once('error', (error) => { clearTimeout(timer); reject(error); });
        server!.once('exit', (code) => { clearTimeout(timer); reject(new Error(`CLI exited (${code}): ${output}`)); });
      });
      await runScenario({ repo, data, url });
    } finally {
      if (server && server.exitCode === null && server.signalCode === null) {
        const stopped = new Promise<void>((done) => server!.once('exit', () => done()));
        server.kill('SIGTERM');
        await stopped;
      }
      await rm(dir, { recursive: true, force: true });
    }
  },
});

async function readStoredReview(data: string) {
  const directory = join(data, 'repos');
  const files = (await readdir(directory)).filter(file => /^[a-f0-9]{20}\.json$/.test(file));
  expect(files).toHaveLength(1);
  return JSON.parse(await readFile(join(directory, files[0]), 'utf8'));
}

test('line comment keeps its anchor through editing and the comment lifecycle', async ({ page, context, environment }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(environment.url);
  await expect(page.locator('.row .code', { hasText: 'changed' })).toBeVisible();
  await page.getByRole('button', { name: 'Comment on new line 2' }).click();
  await page.locator('textarea').fill('Original comment');
  await page.getByRole('button', { name: 'Add comment' }).click();
  const comment = page.locator('.comment').filter({ hasText: 'Original comment' });
  await expect(comment).toContainText('Line 2');
  const original = await readStoredReview(environment.data);
  expect(original.comments).toEqual([expect.objectContaining({
    text: 'Original comment',
    status: 'open',
    anchor: { path: 'example.txt', side: 'new', startLine: 2, endLine: 2, code: ['changed line'] },
  })]);
  await comment.getByRole('button', { name: 'Edit' }).click();
  await page.locator('.comment textarea').fill('Edited comment');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Edited comment', { exact: true })).toBeVisible();
  await page.reload();
  const edited = page.locator('.comment').filter({ hasText: 'Edited comment' });
  await expect(edited.locator('.where')).toHaveText('Line 2');
  await expect(edited.locator('.warn')).toHaveCount(0);
  const afterEdit = await readStoredReview(environment.data);
  expect(afterEdit.comments).toEqual([{ ...original.comments[0], text: 'Edited comment' }]);
  await page.getByRole('button', { name: 'Copy as prompt (1)' }).click();
  const dialog = page.getByRole('dialog', { name: 'Prompt preview' });
  await expect(dialog.getByLabel('Prompt')).toContainText('Edited comment');
  await dialog.getByRole('button', { name: 'Copy to clipboard' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(edited).toContainText('sent');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('Edited comment');
  expect(copied).toContain('example.txt');
  expect(copied).toContain('changed line');
  expect(copied).toMatch(/line 2/i);
  await edited.getByRole('button', { name: 'Resolve' }).click();
  await expect(edited).toContainText('resolved');
  await page.getByLabel('Show resolved').uncheck();
  await expect(edited).toHaveCount(0);
  await page.getByLabel('Show resolved').check();
  await expect(edited).toContainText('resolved');
  await edited.getByRole('button', { name: 'Reopen' }).click();
  await expect(edited).toBeVisible();
  await expect(edited).toHaveClass(/\bopen\b/);
  await expect(edited.locator('.badge')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copy as prompt (1)' })).toBeEnabled();
  await edited.getByRole('button', { name: 'Delete' }).click();
  await expect(edited).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.row .code', { hasText: 'changed' })).toBeVisible();
  await expect(edited).toHaveCount(0);
  expect((await readStoredReview(environment.data)).comments).toEqual([]);
});

test('a Git change refreshes the diff while preserving the draft', async ({ page, environment }) => {
  await page.goto(environment.url);
  await expect(page.locator('.row .code', { hasText: 'changed' })).toBeVisible();
  await page.getByRole('button', { name: 'Comment on new line 2' }).click();
  const draft = page.locator('textarea');
  await draft.fill('Draft survives refresh');
  await writeFile(join(environment.repo, 'example.txt'), 'first line\nchanged line\nlast line\nnew line from Git\n');
  await expect(page.getByText('new line from Git', { exact: true })).toBeVisible();
  await expect(draft).toHaveValue('Draft survives refresh');
  await page.getByRole('button', { name: 'Add comment' }).click();
  await expect(page.locator('.comment').filter({ hasText: 'Draft survives refresh' }).locator('.where')).toHaveText('Line 2');
});
