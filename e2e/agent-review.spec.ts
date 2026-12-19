import { test, expect } from '@playwright/test';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const binary = resolve(import.meta.dirname, '../bin/prless');

test('reviewer and CLI exchange two rounds and close the review', async ({ page, context }) => {
  test.setTimeout(60_000);
  const dir = await mkdtemp(join(tmpdir(), 'reviewer-agent-browser-'));
  const repo = join(dir, 'repo'); const data = join(dir, 'data');
  let daemon: number | undefined;
  try {
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
    git('init', '-q'); git('config', 'user.name', 'Reviewer Test'); git('config', 'user.email', 'test@example.test');
    await writeFile(join(repo, 'example.txt'), 'original\n'); git('add', '.'); git('commit', '-qm', 'Initial');
    await writeFile(join(repo, 'example.txt'), 'first patch\n');
    const env = { ...process.env, PRLESS_DATA_DIR: data, PRLESS_NO_OPEN: '1' };
    const run = (...args: string[]) => execute(binary, ['--agent', ...args], { cwd: repo, env, timeout: 15_000 });
    const joined = await run('join', '.');
    const reviewId = (JSON.parse(joined.stdout) as { reviewId: string }).reviewId;
    const url = joined.stderr.match(/https?:\/\/\S+/)?.[0];
    expect(url).toBeTruthy();
    daemon = (JSON.parse(await readFile(join(data, 'server.json'), 'utf8')) as { pid: number }).pid;
    await page.goto(url!);
    await expect(page.getByText('first patch', { exact: true })).toBeVisible();
    await expect(page.getByRole('status')).toBeVisible();
    expect(new URL(page.url()).hash).toBe('');
    const otherJoined = await run('join', '.', '--new');
    const otherUrl = otherJoined.stderr.match(/https?:\/\/\S+/)?.[0];
    expect(otherUrl).toBeTruthy();
    const other = await context.newPage();
    await other.goto(otherUrl!);
    await expect(other.getByText('first patch', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'General comment' }).click();
    await page.locator('textarea').fill('Please clarify');
    await page.getByRole('button', { name: 'Add comment' }).click();
    await expect(page.getByText('Please clarify', { exact: true })).toBeVisible();
    await other.getByRole('button', { name: 'Refresh' }).click();
    await expect(other.getByText('Please clarify', { exact: true })).toHaveCount(0);
    await other.getByRole('button', { name: 'Close review' }).click();
    await expect(other.getByRole('status', { name: /Agent review.*closed/ })).toBeVisible();
    await other.close();
    await page.getByRole('button', { name: 'Send to agent (1)' }).click();
    await page.getByRole('button', { name: 'Send batch (1)' }).click();
    await expect(page.getByText(/waiting for agent/i)).toBeVisible();
    const first = JSON.parse((await run('wait', reviewId)).stdout) as { batchId: string; feedbackPath: string };
    const firstFeedback = JSON.parse(await readFile(first.feedbackPath, 'utf8')) as { comments: { id: string; text: string }[] };
    expect(firstFeedback.comments.map((c) => c.text)).toEqual(['Please clarify']);
    const replies = join(dir, 'replies.json');
    await writeFile(replies, JSON.stringify([{ commentId: firstFeedback.comments[0].id, text: 'Clarified in the patch' }]));
    await writeFile(join(repo, 'example.txt'), 'second patch\n');
    await run('submit', reviewId, '--batch', first.batchId, '--replies', replies);
    await expect(page.getByText('Clarified in the patch')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('answered', { exact: true })).toBeVisible();
    await expect(page.getByText('second patch', { exact: true })).toBeVisible();
    const answered = page.locator('.comment').filter({ hasText: 'Please clarify' });
    await answered.getByRole('button', { name: 'Resolve' }).click();
    await expect(answered).toContainText('resolved');
    await page.getByLabel('Show resolved').uncheck();
    await expect(answered).toHaveCount(0);
    await page.getByLabel('Show resolved').check();
    await expect(answered).toContainText('resolved');
    await page.getByRole('button', { name: 'General comment' }).click();
    await page.locator('textarea').fill('One more change');
    await page.getByRole('button', { name: 'Add comment' }).click();
    await expect(page.getByRole('button', { name: 'Send to agent (1)' })).toBeEnabled({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Send to agent (1)' }).click();
    await page.getByRole('button', { name: 'Send batch (1)' }).click();
    const second = JSON.parse((await run('wait', reviewId)).stdout) as { batchId: string; feedbackPath: string };
    const secondFeedback = JSON.parse(await readFile(second.feedbackPath, 'utf8')) as { comments: { id: string; text: string }[] };
    expect(secondFeedback.comments.map((c) => c.text)).toEqual(['One more change']);
    await writeFile(replies, JSON.stringify([{ commentId: secondFeedback.comments[0].id, text: 'Done' }]));
    await run('submit', reviewId, '--batch', second.batchId, '--replies', replies);
    await expect(page.getByText('Done', { exact: true })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Close review' }).click();
    await expect(page.getByRole('status', { name: /Agent review.*closed/ })).toBeVisible();
    await page.reload();
    await page.getByLabel('Show resolved').check();
    await answered.locator('.resolved-preview').click();
    await expect(page.getByText('Clarified in the patch')).toBeVisible();
    await expect(page.getByRole('status', { name: /Agent review.*closed/ })).toBeVisible();
  } finally {
    if (daemon) {
      try { process.kill(daemon, 'SIGTERM'); } catch { /* already stopped */ }
      await expect.poll(async () => { try { await readFile(join(data, 'server.json')); return true; } catch { return false; } }).toBe(false);
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('reviewer reopens a lost review', async ({ page, context }) => {
  test.setTimeout(60_000);
  const dir = await mkdtemp(join(tmpdir(), 'reviewer-agent-reopen-'));
  const repo = join(dir, 'repo'); const data = join(dir, 'data');
  let daemon: number | undefined;
  try {
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
    git('init', '-q'); git('config', 'user.name', 'Reviewer Test'); git('config', 'user.email', 'test@example.test');
    await writeFile(join(repo, 'example.txt'), 'original\n'); git('add', '.'); git('commit', '-qm', 'Initial');
    await writeFile(join(repo, 'example.txt'), 'patched\n');
    const env = { ...process.env, PRLESS_DATA_DIR: data, PRLESS_NO_OPEN: '1' };
    const run = (...args: string[]) => execute(binary, ['--agent', ...args], { cwd: repo, env, timeout: 15_000 });
    const joined = await run('join', '.');
    const { reviewId } = JSON.parse(joined.stdout) as { reviewId: string };
    daemon = (JSON.parse(await readFile(join(data, 'server.json'), 'utf8')) as { pid: number }).pid;
    await page.goto(joined.stderr.match(/https?:\/\/\S+/)![0]);
    await page.getByRole('button', { name: 'General comment' }).click();
    await page.locator('textarea').fill('Kept across tabs');
    await page.getByRole('button', { name: 'Add comment' }).click();
    await expect(page.getByText('Kept across tabs', { exact: true })).toBeVisible();
    await page.close();

    // The closed tab still counts as connected for 90 s, so a second join reuses the review without minting
    // a link; open mints one at once, as the agent does when the user says the tab is lost.
    const again = await run('join', '.');
    expect(JSON.parse(again.stdout)).toMatchObject({ reviewId, reused: true, browser: { status: 'skipped', reason: 'reviewer-connected' } });
    expect(again.stderr).toContain(`prless --agent open ${reviewId}`);
    const reopened = await run('open', reviewId);
    expect(JSON.parse(reopened.stdout)).toEqual({ kind: 'link', reviewId, browser: { status: 'skipped', reason: 'disabled' } });
    const fresh = await context.newPage();
    await fresh.goto(reopened.stderr.match(/https?:\/\/\S+/)![0]);
    await expect(fresh.getByText('Kept across tabs', { exact: true })).toBeVisible();
    await fresh.getByRole('button', { name: 'Send to agent (1)' }).click();
    await fresh.getByRole('button', { name: 'Send batch (1)' }).click();
    const batch = JSON.parse((await run('wait', reviewId)).stdout) as { kind: string; feedbackPath: string };
    expect(batch.kind).toBe('batch');
    const feedback = JSON.parse(await readFile(batch.feedbackPath, 'utf8')) as { comments: { text: string }[] };
    expect(feedback.comments.map((c) => c.text)).toEqual(['Kept across tabs']);
  } finally {
    if (daemon) {
      try { process.kill(daemon, 'SIGTERM'); } catch { /* already stopped */ }
      await expect.poll(async () => { try { await readFile(join(data, 'server.json')); return true; } catch { return false; } }).toBe(false);
    }
    await rm(dir, { recursive: true, force: true });
  }
});
