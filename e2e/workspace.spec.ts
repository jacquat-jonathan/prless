import { test as base, expect, type Page } from '@playwright/test';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const binary = resolve(import.meta.dirname, '../bin/prless');
// A red and a blue pixel.
const RED = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
const BLUE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/pLvZnQAAAABJRU5ErkJggg==';

type World = {
  dir: string;
  repo: (name: string, files: Record<string, string>, changed: Record<string, string | Buffer>) => Promise<string>;
  git: (repo: string, ...args: string[]) => string;
  agent: (repo: string, ...args: string[]) => Promise<{ json: Record<string, string>; stderr: string }>;
};

/** Repositories of their own and the prless server the agent commands start, stopped at the end. */
const test = base.extend<{ world: World }>({
  // oxlint-disable-next-line no-empty-pattern
  world: async ({}, runScenario) => {
    const dir = await mkdtemp(join(tmpdir(), 'prless-workspace-'));
    const env = { ...process.env, PRLESS_DATA_DIR: join(dir, 'data'), PRLESS_NO_OPEN: '1' };
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    try {
      await runScenario({
        dir, git,
        async repo(name, files, changed) {
          const repo = join(dir, name);
          await mkdir(repo);
          git(repo, 'init', '-q', '-b', 'main');
          git(repo, 'config', 'user.name', 'Reviewer Test');
          git(repo, 'config', 'user.email', 'test@example.test');
          for (const [file, text] of Object.entries(files)) await writeFile(join(repo, file), text);
          git(repo, 'add', '.');
          git(repo, 'commit', '-qm', 'Initial');
          for (const [file, text] of Object.entries(changed)) await writeFile(join(repo, file), text);
          return repo;
        },
        async agent(cwd, ...args) {
          const { stdout, stderr } = await execute(binary, ['--agent', ...args], { cwd, env, timeout: 15_000 });
          return { json: JSON.parse(stdout) as Record<string, string>, stderr };
        },
      });
    } finally {
      await execute(binary, ['stop'], { env }).catch(() => undefined);
      await rm(dir, { recursive: true, force: true });
    }
  },
});

const link = (stderr: string) => stderr.match(/https?:\/\/\S+/)![0];
const addGeneralComment = async (page: Page, text: string) => {
  await page.getByRole('button', { name: 'General comment' }).click();
  await page.locator('.comment-box textarea').first().fill(text);
  await page.getByRole('button', { name: 'Add comment' }).click();
  await expect(page.locator('.comment').getByText(text)).toBeVisible();
};

test('one tab serves two agents and the classic review, and keeps what was being written', async ({ page, world }) => {
  test.setTimeout(60_000);
  const alpha = await world.repo('alpha', { 'a.txt': 'one\n' }, { 'a.txt': 'alpha change\n' });
  const beta = await world.repo('beta', { 'b.txt': 'one\n' }, { 'b.txt': 'beta change\n' });
  await page.goto(link((await world.agent(alpha, 'join', '.')).stderr));
  await expect(page.getByText('alpha change')).toBeVisible();
  await page.getByRole('button', { name: 'General comment' }).click();
  await page.locator('.comment-box textarea').fill('Not sent yet');

  // The second agent opens no tab: the open page shows its review.
  const second = await world.agent(beta, 'join', '.');
  expect(second.json.browser).toEqual({ status: 'skipped', reason: 'page-open' });
  const notice = page.getByRole('status', { name: 'New review' });
  await expect(notice).toContainText('beta');
  await notice.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByText('beta change')).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`review=${second.json.reviewId}$`));

  // Back to the first review from the menu, where the unsent text waits.
  const menu = page.getByRole('combobox', { name: 'Repo' });
  await menu.click();
  await page.getByRole('option', { name: /alpha.*your turn/ }).click();
  await expect(page.getByText('alpha change')).toBeVisible();
  await expect(page.locator('.comment-box textarea')).toHaveValue('Not sent yet');
  await page.goBack();
  await expect(page.getByText('beta change')).toBeVisible();

  // The classic review of a repository, and off the list again.
  await menu.click();
  await page.getByRole('option', { name: /beta.*\/beta/ }).click();
  await expect(page.getByRole('button', { name: /Copy as prompt/ })).toBeVisible();
  await expect(page.getByText('beta change')).toBeVisible();
  await rm(alpha, { recursive: true });
  await menu.click();
  await page.getByRole('button', { name: /Add or remove/ }).click();
  await expect(page.getByRole('dialog').getByText('missing')).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Remove alpha' }).click();
  await expect(page.getByRole('button', { name: 'Remove alpha' })).toHaveCount(0);
});

test('suggested changes, labels, notes and checks travel between reviewer and agent', async ({ page, world }) => {
  test.setTimeout(60_000);
  const repo = await world.repo('app', { 'a.ts': 'const a = 1;\nconst b = 2;\n' }, { 'a.ts': 'const a = 1;\nconst b = 3;\n' });
  const joined = await world.agent(repo, 'join', '.');
  const { reviewId } = joined.json;
  const notes = join(world.dir, 'notes.json');
  await writeFile(notes, JSON.stringify([{ path: 'a.ts', line: 2, text: 'Is **3** right?' }]));
  await expect(world.agent(repo, 'note', reviewId, '--notes', notes)).rejects.toThrow('not turned on');
  await page.goto(link(joined.stderr));

  await page.getByRole('button', { name: 'Settings' }).click();
  const setting = page.getByLabel('Ask agents to annotate their changes');
  await expect(setting).not.toBeChecked();
  await setting.check();
  await expect.poll(async () => (await world.agent(repo, 'join', '.')).json.notesWanted).toBe(true);
  await page.getByRole('button', { name: 'Done' }).click();
  await world.agent(repo, 'note', reviewId, '--notes', notes);
  const note = page.getByRole('note', { name: 'Note from the agent' });
  await expect(note).toContainText('Is 3 right?', { timeout: 10_000 });
  await note.getByRole('button', { name: 'Comment' }).click();
  await page.getByRole('button', { name: 'blocking' }).click();
  await page.getByRole('button', { name: 'Suggest change' }).click();
  const box = page.locator('.comment-box textarea');
  await expect(box).toHaveValue('```suggestion\nconst b = 3;\n```');
  await box.fill('Use four.\n\n```suggestion\nconst b = 4;\n```');
  await page.getByRole('button', { name: 'Add comment' }).click();
  await expect(page.getByRole('group', { name: 'Suggested change' })).toContainText('const b = 4;');
  await note.getByRole('button', { name: 'Dismiss' }).click();
  await expect(note).toHaveCount(0);

  await page.getByRole('button', { name: 'Send to agent (1)' }).click();
  await page.getByRole('button', { name: 'Send batch (1)' }).click();
  await expect(page.getByText(/waiting for agent/i)).toBeVisible();
  const batch = (await world.agent(repo, 'wait', reviewId)).json;
  const { comments: [comment] } = JSON.parse(await readFile(batch.feedbackPath, 'utf8')) as { comments: { id: string; label: string; suggestion: object }[] };
  expect(comment).toMatchObject({
    label: 'blocking', suggestion: { path: 'a.ts', startLine: 2, endLine: 2, original: ['const b = 3;'], replacement: ['const b = 4;'] },
  });
  await writeFile(join(repo, 'a.ts'), 'const a = 1;\nconst b = 4;\n');
  const replies = join(world.dir, 'replies.json');
  await writeFile(replies, JSON.stringify({
    replies: [{ commentId: comment.id, text: 'Applied.', outcome: 'fixed' }], summary: 'Done.',
    checks: [{ name: 'npm test', status: 'passed' }, { name: 'npm run lint', status: 'failed', detail: '1 warning' }],
  }));
  await world.agent(repo, 'submit', reviewId, '--batch', batch.batchId, '--replies', replies);
  const checks = page.getByRole('list', { name: 'Checks the agent ran' });
  await expect(checks).toContainText('npm test passed', { timeout: 10_000 });
  await expect(checks).toContainText('1 warning');
});

test('a classic review by commit, since the last look, without whitespace, with images and history', async ({ page, world, context }) => {
  test.setTimeout(60_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const repo = await world.repo('app', { 'a.ts': 'one\nif (x) {\nrun();\n}\n', 'logo.png': 'x' }, {});
  await writeFile(join(repo, 'logo.png'), Buffer.from(RED, 'base64'));
  world.git(repo, 'commit', '-qam', 'Add the logo');
  world.git(repo, 'switch', '-qc', 'topic');
  await writeFile(join(repo, 'a.ts'), 'first\nif (x) {\nrun();\n}\n');
  world.git(repo, 'commit', '-qam', 'First step');
  await writeFile(join(repo, 'a.ts'), 'second\nif (x) {\n  run();\n}\n');
  await writeFile(join(repo, 'logo.png'), Buffer.from(BLUE, 'base64'));
  world.git(repo, 'commit', '-qam', 'Second step');
  const joined = await world.agent(repo, 'join', '.');
  const url = new URL(link(joined.stderr));
  const key = new URLSearchParams(url.hash.slice(1)).get('key')!;
  await page.goto(`${url.origin}/?repo=${url.searchParams.get('repo')}#key=${key}`);
  await page.getByRole('button', { name: 'Branch vs base' }).click();
  await expect(page.locator('.commit-bar')).toHaveCount(0);
  await expect(page.locator('.row.add, .row.mod')).toHaveCount(2);
  const images = page.locator('.image-diff img');
  await expect(images).toHaveCount(2);
  await expect.poll(() => images.first().evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);

  // Only the first line really changed.
  await page.keyboard.press('w');
  await expect(page.locator('.row.add, .row.mod')).toHaveCount(1);
  await page.keyboard.press('w');

  await page.getByRole('button', { name: 'Review by commit' }).click();
  await page.getByRole('option', { name: /First step/ }).click();
  await page.getByRole('button', { name: 'Show commit' }).click();
  await expect(page.locator('.commit-bar')).toContainText('Commit 1 of 2');
  await expect(page.locator('.code', { hasText: 'first' })).toBeVisible();
  await page.getByRole('button', { name: 'Next commit' }).click();
  await expect(page.locator('.commit-bar')).toContainText('Second step');
  await page.getByRole('button', { name: 'Leave commits' }).click();
  await expect(page.getByRole('combobox', { name: 'Base' })).toHaveText(/main/);

  await addGeneralComment(page, 'Rename the runner');
  await page.getByRole('button', { name: 'Mark as looked at' }).click();
  await expect(page.getByRole('button', { name: /New since/ })).toBeVisible();
  await writeFile(join(repo, 'new.ts'), 'brand new\n');
  await page.getByRole('button', { name: /New since/ }).click();
  await expect(page.getByRole('region', { name: 'New changes' })).toBeVisible();
  await expect(page.locator('section.file')).toHaveCount(1);
  await expect(page.getByText('brand new')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Review history' }).click();
  await page.getByLabel('Search reviews').fill('runner');
  const found = page.locator('.history-entry');
  await expect(found).toHaveCount(1);
  await expect(found).toContainText('Rename the runner');
  const download = page.waitForEvent('download');
  await found.getByRole('button', { name: /Markdown/ }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toMatch(/^review-app-.*\.md$/);
  expect(await readFile(await saved.path(), 'utf8')).toContain('Rename the runner');
  await found.getByRole('button', { name: /^Open/ }).click();
  await expect(page.locator('.comment')).toContainText('Rename the runner');
});
