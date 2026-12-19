import { test, expect } from '@playwright/test';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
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
    await other.getByRole('dialog', { name: 'Close review' }).getByLabel('Close without approving').check();
    await other.getByRole('dialog', { name: 'Close review' }).getByRole('button', { name: 'Close review' }).click();
    await expect(other.getByRole('status', { name: 'Agent review · closed without approval' })).toBeVisible();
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
    const dialog = page.getByRole('dialog', { name: 'Close review' });
    await expect(dialog.getByRole('button', { name: 'Close review' })).toBeDisabled();
    await dialog.getByLabel('Close without approving').check();
    await dialog.getByRole('button', { name: 'Close review' }).click();
    await expect(page.getByRole('status', { name: 'Agent review · closed without approval' })).toBeVisible();
    await expect(page.getByRole('note')).toHaveText('You closed this review without approving.');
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

test('agent reviews a branch, commits a fix, and the reviewer approves with a commit request', async ({ page }) => {
  test.setTimeout(60_000);
  const dir = await mkdtemp(join(tmpdir(), 'reviewer-agent-branch-'));
  const repo = join(dir, 'repo'); const data = join(dir, 'data');
  let daemon: number | undefined;
  try {
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
    git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Reviewer Test'); git('config', 'user.email', 'test@example.test');
    await writeFile(join(repo, 'example.txt'), 'original\n'); git('add', '.'); git('commit', '-qm', 'Initial');
    git('checkout', '-qb', 'feature');
    await writeFile(join(repo, 'helper.txt'), 'old helper name\n'); git('add', '.'); git('commit', '-qm', 'Add the helper');
    const env = { ...process.env, PRLESS_DATA_DIR: data, PRLESS_NO_OPEN: '1' };
    const run = (...args: string[]) => execute(binary, ['--agent', ...args], { cwd: repo, env, timeout: 15_000 });

    const joined = await run('join', '.', '--base', 'main');
    const { reviewId, target } = JSON.parse(joined.stdout) as { reviewId: string; target: unknown };
    expect(target).toEqual({ mode: 'branch', base: 'main' });
    expect(joined.stderr).toContain('Comparing feature against main.');
    daemon = (JSON.parse(await readFile(join(data, 'server.json'), 'utf8')) as { pid: number }).pid;
    await page.goto(joined.stderr.match(/https?:\/\/\S+/)![0]);

    // The committed line of the branch is in the review, and the compare bar shows the branch against main.
    await expect(page.locator('.row .code', { hasText: 'old helper name' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Branch vs base' })).toHaveClass(/\bon\b/);
    await expect(page.getByRole('combobox', { name: 'Base' })).toHaveText('main');
    await page.getByRole('button', { name: 'Comment on new line 1' }).click();
    await page.locator('textarea').fill('Rename the helper');
    await page.getByRole('button', { name: 'Add comment' }).click();
    await expect(page.getByRole('button', { name: 'Send to agent (1)' })).toBeEnabled();
    await page.getByRole('button', { name: 'Send to agent (1)' }).click();
    await page.getByRole('button', { name: 'Send batch (1)' }).click();
    await expect(page.getByText(/waiting for agent/i)).toBeVisible();
    // While the agent works on the batch the range cannot change.
    await expect(page.getByRole('button', { name: 'Uncommitted vs HEAD' })).toBeDisabled();

    const batch = JSON.parse((await run('wait', reviewId)).stdout) as { batchId: string; feedbackPath: string };
    const feedback = JSON.parse(await readFile(batch.feedbackPath, 'utf8')) as { comments: { id: string; text: string }[] };
    expect(feedback.comments.map((c) => c.text)).toEqual(['Rename the helper']);

    // The agent commits its fix on the branch under review: the branch diff keeps it.
    await writeFile(join(repo, 'helper.txt'), 'new helper name\n'); git('commit', '-qam', 'Rename the helper');
    const replies = join(dir, 'replies.json');
    await writeFile(replies, JSON.stringify({
      replies: [{ commentId: feedback.comments[0].id, text: 'Renamed', outcome: 'fixed' }],
      summary: 'Renamed the helper.',
    }));
    const submitted = await run('submit', reviewId, '--batch', batch.batchId, '--replies', replies);
    expect(JSON.parse(submitted.stdout)).not.toHaveProperty('warning');
    await expect(page.getByText('Renamed', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.row .code', { hasText: 'new helper name' })).toBeVisible();
    // The reply carries its outcome, and the rounds card shows the round with the agent's summary.
    const thread = page.locator('.comment').filter({ hasText: 'Rename the helper' });
    await expect(thread.locator('.agent-reply .badge')).toHaveText('Fixed');
    await expect(thread.locator('.meta .badge').first()).toHaveText('fixed');
    const rounds = page.getByRole('region', { name: 'Agent rounds' });
    await expect(rounds).toContainText('Round 1 · Agent');
    await expect(rounds).toContainText('1 fixed');
    await expect(rounds).toContainText('Renamed the helper.');
    await expect(page.getByRole('button', { name: 'Uncommitted vs HEAD' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Branch vs base' })).toBeEnabled();

    // The reviewer approves and asks the agent to commit; the waiting agent gets the verdict and the note.
    const waiting = run('wait', reviewId);
    await page.getByRole('button', { name: 'Close review' }).click();
    const dialog = page.getByRole('dialog', { name: 'Close review' });
    await dialog.getByLabel('Approve and ask the agent to commit').check();
    await dialog.getByLabel('Note to the agent (optional)').fill('Squash before pushing');
    await dialog.getByRole('button', { name: 'Close review' }).click();
    await expect(page.getByRole('status', { name: 'Agent review · approved, commit requested' })).toBeVisible();
    await expect(page.getByRole('note')).toContainText('You approved this review and asked the agent to commit.');
    await expect(page.getByRole('note')).toContainText('Squash before pushing');
    const closed = await waiting;
    expect(JSON.parse(closed.stdout)).toEqual({
      kind: 'closed', reviewId, closedBy: 'reviewer', verdict: 'approved-commit', note: 'Squash before pushing',
    });
    expect(closed.stderr).toBe('The reviewer closed the review: Approve and commit. Note: Squash before pushing\n');
  } finally {
    if (daemon) {
      try { process.kill(daemon, 'SIGTERM'); } catch { /* already stopped */ }
      await expect.poll(async () => { try { await readFile(join(data, 'server.json')); return true; } catch { return false; } }).toBe(false);
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('reviewer sees what the agent changed in a round and is told it answered', async ({ page }) => {
  test.setTimeout(60_000);
  const dir = await mkdtemp(join(tmpdir(), 'reviewer-agent-round-'));
  const repo = join(dir, 'repo'); const data = join(dir, 'data');
  let daemon: number | undefined;
  try {
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
    git('init', '-q'); git('config', 'user.name', 'Reviewer Test'); git('config', 'user.email', 'test@example.test');
    await writeFile(join(repo, 'a.txt'), 'a\n'); await writeFile(join(repo, 'b.txt'), 'b\n'); await writeFile(join(repo, 'c.txt'), 'c\n');
    git('add', '.'); git('commit', '-qm', 'Initial');
    await writeFile(join(repo, 'a.txt'), 'a reviewed\n');
    const env = { ...process.env, PRLESS_DATA_DIR: data, PRLESS_NO_OPEN: '1' };
    const run = (...args: string[]) => execute(binary, ['--agent', ...args], { cwd: repo, env, timeout: 15_000 });
    const joined = await run('join', '.');
    const { reviewId } = JSON.parse(joined.stdout) as { reviewId: string };
    daemon = (JSON.parse(await readFile(join(data, 'server.json'), 'utf8')) as { pid: number }).pid;

    // A recording stand-in for the browser's notifications, allowed already: nothing real can be shown.
    await page.addInitScript(() => {
      const shown: { title: string; body: string; tag: string }[] = [];
      Object.assign(window, { shownNotifications: shown });
      class RecordingNotification {
        static permission = 'granted';
        static requestPermission = () => Promise.resolve('granted');
        onclick: (() => void) | null = null;
        constructor(title: string, options: { body: string; tag: string }) {
          shown.push({ title, ...options });
        }
        close() {}
      }
      Object.defineProperty(window, 'Notification', { value: RecordingNotification, configurable: true, writable: true });
    });
    await page.goto(joined.stderr.match(/https?:\/\/\S+/)![0]);
    await expect(page.locator('.row .code', { hasText: 'a reviewed' })).toBeVisible();
    // Nothing is answered yet, so there is no round to pick.
    await expect(page.getByRole('combobox', { name: 'Changes shown' })).toHaveCount(0);
    await page.getByRole('button', { name: 'General comment' }).click();
    await page.locator('textarea').fill('Tidy b and drop c');
    await page.getByRole('button', { name: 'Add comment' }).click();
    await page.getByRole('button', { name: 'Send to agent (1)' }).click();
    await page.getByRole('button', { name: 'Send batch (1)' }).click();
    const batch = JSON.parse((await run('wait', reviewId)).stdout) as { batchId: string; feedbackPath: string };
    const feedback = JSON.parse(await readFile(batch.feedbackPath, 'utf8')) as { comments: { id: string }[] };

    // The reviewer is in another window while the agent works.
    await page.evaluate(() => { document.hasFocus = () => false; });
    await writeFile(join(repo, 'b.txt'), 'b tidied\n');
    git('rm', '-q', 'c.txt'); git('commit', '-qm', 'Drop c');
    const replies = join(dir, 'replies.json');
    await writeFile(replies, JSON.stringify({ replies: [{ commentId: feedback.comments[0].id, text: 'Tidied', outcome: 'fixed' }], summary: 'Tidied b.\nDropped c.' }));
    await run('submit', reviewId, '--batch', batch.batchId, '--replies', replies);

    await expect(page.getByRole('status', { name: 'Agent answered' })).toContainText('The agent answered round 1 (1 reply).', { timeout: 10_000 });
    await expect.poll(() => page.title()).toMatch(/^● Agent answered — /);
    const shown = await page.evaluate(() => (window as unknown as { shownNotifications: unknown[] }).shownNotifications);
    expect(shown).toEqual([{ title: 'prless: the agent answered round 1', body: 'repo · 1 fixed\nTidied b.', tag: `prless-${reviewId}-${batch.batchId}` }]);

    // Round 1 holds what the agent changed, not the reviewer's own edit to a.txt, and nothing can be commented on.
    await page.getByRole('combobox', { name: 'Changes shown' }).click();
    await page.getByRole('option', { name: /Round 1 changes/ }).click();
    const strip = page.getByRole('region', { name: 'Round changes' });
    await expect(strip).toContainText('Read-only.');
    await expect(page.locator('.file-item .name')).toHaveText(['b.txt', 'c.txt']);
    await expect(page.locator('.line-add')).toHaveCount(0);
    await expect(page.getByRole('status', { name: 'Agent answered' })).toHaveCount(0);
    await strip.getByRole('button', { name: 'Back to all changes' }).click();
    await expect(page.locator('.file-item .name')).toHaveText(['a.txt', 'b.txt']);
    await expect(page.locator('.line-add').first()).toBeAttached();

    // d shows the latest round and goes back.
    await page.keyboard.press('d');
    await expect(strip).toBeVisible();
    await page.keyboard.press('d');
    await expect(strip).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Agent rounds' })).toContainText('Round 1 · Agent');
  } finally {
    if (daemon) {
      try { process.kill(daemon, 'SIGTERM'); } catch { /* already stopped */ }
      await expect.poll(async () => { try { await readFile(join(data, 'server.json')); return true; } catch { return false; } }).toBe(false);
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('reviewer invites an agent into a classic review and carries its comments', async ({ page }) => {
  test.setTimeout(60_000);
  const dir = await mkdtemp(join(tmpdir(), 'reviewer-agent-invite-'));
  const repo = join(dir, 'repo'); const data = join(dir, 'data');
  let server: ChildProcess | undefined;
  try {
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
    git('init', '-q'); git('config', 'user.name', 'Reviewer Test'); git('config', 'user.email', 'test@example.test');
    await writeFile(join(repo, 'example.txt'), 'first line\noriginal line\nlast line\n'); git('add', '.'); git('commit', '-qm', 'Initial');
    await writeFile(join(repo, 'example.txt'), 'first line\nchanged line\nlast line\n');
    const env = { ...process.env, PRLESS_DATA_DIR: data, PRLESS_NO_OPEN: '1' };
    // The classic review, as `prless <repo>` serves it; the agent commands below find the same server.
    server = spawn(binary, [repo, '--no-open'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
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
      server!.once('exit', (code) => { clearTimeout(timer); reject(new Error(`CLI exited (${code}): ${output}`)); });
    });
    const run = (...args: string[]) => execute(binary, ['--agent', ...args], { cwd: repo, env, timeout: 15_000 });

    await page.goto(url);
    await page.getByRole('button', { name: 'Comment on new line 2' }).click();
    await page.locator('textarea').fill('Rename this line');
    await page.getByRole('button', { name: 'Add comment' }).click();
    await expect(page.locator('.comment').filter({ hasText: 'Rename this line' })).toBeVisible();
    await page.getByRole('button', { name: 'Invite agent' }).click();
    const dialog = page.getByRole('dialog', { name: 'Invite an agent' });
    await expect(dialog).toContainText('1 unresolved comment goes with it and is marked as sent here.');
    await dialog.getByRole('button', { name: 'Start agent review' }).click();

    // The tab is now the agent review; the token and the invitation left the address bar for tab storage.
    const panel = page.getByRole('region', { name: 'Invite an agent' });
    await expect(panel).toContainText('Waiting for an agent to join');
    const address = new URL(page.url());
    const reviewId = address.searchParams.get('review')!;
    expect(reviewId).toMatch(/^[0-9a-f-]{36}$/);
    expect(address.hash).toBe('');
    await expect(page.getByRole('status', { name: 'Agent not joined: waiting for an agent to join' })).toBeVisible();
    await expect(page.locator('.comment').filter({ hasText: 'Rename this line' })).toBeVisible();
    const message = await panel.locator('pre').textContent();
    const invitation = message!.match(/--invite (\S+)`/)![1];
    expect(invitation.startsWith(`${reviewId}.`)).toBe(true);
    expect(await page.evaluate(() => [location.href, history.length, document.referrer].join(' '))).not.toContain(invitation);
    expect(await page.evaluate((id) => sessionStorage.getItem(`reviewer.invitation.${id}`), reviewId)).toBe(invitation);

    const joined = await run('join', '--invite', invitation);
    expect(JSON.parse(joined.stdout)).toMatchObject({ kind: 'joined', reviewId, reused: true, invited: true });
    expect(joined.stderr).toContain(`Joined review ${reviewId} by invitation. It is open in your browser.`);
    expect(joined.stdout + joined.stderr).not.toContain(invitation.split('.')[1]);
    await expect(panel).toHaveCount(0, { timeout: 10_000 });

    await page.getByRole('button', { name: 'Send to agent (1)' }).click();
    await page.getByRole('button', { name: 'Send batch (1)' }).click();
    const batch = JSON.parse((await run('wait', reviewId)).stdout) as { batchId: string; feedbackPath: string };
    const feedback = JSON.parse(await readFile(batch.feedbackPath, 'utf8')) as { comments: { id: string; text: string; anchor?: { startLine: number } }[] };
    expect(feedback.comments).toMatchObject([{ text: 'Rename this line', anchor: { startLine: 2 } }]);
    const replies = join(dir, 'replies.json');
    await writeFile(replies, JSON.stringify([{ commentId: feedback.comments[0].id, text: 'Renamed it', outcome: 'fixed' }]));
    await run('submit', reviewId, '--batch', batch.batchId, '--replies', replies);
    await expect(page.getByText('Renamed it', { exact: true })).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Close review' }).click();
    const close = page.getByRole('dialog', { name: 'Close review' });
    await close.getByLabel('Approve', { exact: true }).check();
    await close.getByRole('button', { name: 'Close review' }).click();
    await expect(page.getByRole('status', { name: 'Agent review · approved' })).toBeVisible();

    // The classic review keeps its comment, marked as sent.
    await page.goto(`${new URL(url).origin}/?repo=${new URL(url).searchParams.get('repo')}`);
    await expect(page.locator('.comment').filter({ hasText: 'Rename this line' })).toContainText('sent');
    await expect(page.getByRole('button', { name: 'Copy as prompt (0)' })).toBeVisible();
  } finally {
    if (server && server.exitCode === null && server.signalCode === null) {
      const stopped = new Promise<void>((done) => server!.once('exit', () => done()));
      server.kill('SIGTERM');
      await stopped;
    }
    await rm(dir, { recursive: true, force: true });
  }
});
