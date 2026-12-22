import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { makeTmpRepo } from './helpers/tmpRepo';

const binary = resolve(import.meta.dirname, '../bin/prless');
const execute = promisify(execFile);

it.each([
  [[], 'Usage: prless [options] [path]', 'prless --agent --help'],
  [['--agent'], 'Usage: prless --agent [options] [command]', 'submit'],
  [['--agent'], 'Usage: prless --agent [options] [command]', 'PRLESS_NO_OPEN=1'],
  [['--agent', 'join'], 'Usage: prless --agent join [options] [path]', '--wait'],
  [['--agent', 'join'], 'Usage: prless --agent join [options] [path]', '--new'],
  [['--agent', 'join'], 'Usage: prless --agent join [options] [path]', '--no-open'],
  [['--agent', 'list'], 'Usage: prless --agent list [options] [path]', '--all'],
  [['--agent', 'open'], 'Usage: prless --agent open [options] <review-id>', '--no-open'],
  [['--agent', 'wait'], 'Usage: prless --agent wait [options] <review-id>', 'superseded'],
  [['--agent', 'wait'], 'Usage: prless --agent wait [options] <review-id>', 'Ctrl-C'],
  [['--agent'], 'Usage: prless --agent [options] [command]', 'close'],
  [['--agent'], 'Usage: prless --agent [options] [command]', 'verdict'],
  [['--agent', 'submit'], 'Usage: prless --agent submit [options] <review-id>', '{ commentId, text, outcome? }'],
  [['--agent', 'submit'], 'Usage: prless --agent submit [options] <review-id>', '"summary"'],
  [['--agent', 'submit'], 'Usage: prless --agent submit [options] <review-id>', 'fixed, wont-fix or question'],
  [['--agent', 'wait'], 'Usage: prless --agent wait [options] <review-id>', 'verdict'],
  [['--agent', 'close'], 'Usage: prless --agent close [options] <review-id>', '--note <text>'],
  [['--agent', 'close'], 'Usage: prless --agent close [options] <review-id>', 'never approves'],
] as const)('prints help for %j without starting a server or reading Git', async (args, usage, text) => {
  const cwd = await mkdtemp(join(tmpdir(), 'reviewer-agent-help-'));
  try {
    const env = { ...process.env, PRLESS_DATA_DIR: join(cwd, 'data') };
    const { stdout, stderr } = await execute(binary, [...args, '--help'], { cwd, env, timeout: 8_000 });
    expect(stdout).toContain(usage);
    expect(stdout).toContain(text);
    expect(stderr).toBe('');
    expect(await readdir(cwd)).toEqual([]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it('reports invalid submit arguments on stderr with command-specific help', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-invalid-'));
  try {
    const env = { ...process.env, PRLESS_DATA_DIR: dataDir };
    await expect(execute(binary, ['--agent', 'submit', 'review-id', '--batch', 'batch-id'], { env, timeout: 8_000 }))
      .rejects.toMatchObject({
        code: 1, stdout: '',
        stderr: expect.stringContaining("required option '--replies <file>' not specified\nRun prless --agent submit --help for usage."),
      });
    expect(await readdir(dataDir)).toEqual([]);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('exchanges two rounds with the real CLI and preserves the daemon through interruption and resume', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-cli-'));
  const repo = await makeTmpRepo({ 'example.txt': 'before\n' });
  await writeFile(join(repo.dir, 'example.txt'), 'first patch\n');
  const env = { ...process.env, PRLESS_DATA_DIR: dataDir, PRLESS_NO_OPEN: '1' };
  const children: ReturnType<typeof spawn>[] = [];
  const run = (...args: string[]) => execute(binary, ['--agent', ...args], { cwd: repo.dir, env, timeout: 12_000 });
  function start(...args: string[]) {
    const child = spawn(binary, ['--agent', ...args], { cwd: repo.dir, env });
    children.push(child);
    const output = { stdout: '', stderr: '' };
    child.stdout.on('data', (chunk: Buffer) => { output.stdout += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { output.stderr += chunk.toString(); });
    return { child, output, exited: once(child, 'close') };
  }
  let daemon: number | undefined;
  try {
    const result = await run('join', '.');
    const another = await run('join', '.', '--new');
    const joined = JSON.parse(result.stdout);
    const otherReview = JSON.parse(another.stdout);
    expect(otherReview.reviewId).not.toBe(joined.reviewId);
    expect(joined).toEqual({
      kind: 'joined', reviewId: expect.any(String), reused: false, invited: false, activeBatchId: null, browser: { status: 'skipped', reason: 'disabled' },
      target: { mode: 'uncommitted' }, targetMismatch: false, notesWanted: false,
    });
    const { reviewId } = joined as { reviewId: string };
    const url = new URL(result.stderr.match(/https?:\/\/\S+/)?.[0] ?? '');
    expect(url.searchParams.get('review')).toBe(reviewId);
    expect(new URL(another.stderr.match(/https?:\/\/\S+/)?.[0] ?? '').origin).toBe(url.origin);
    const reviewerToken = new URLSearchParams(url.hash.slice(1)).get('reviewer')!;
    const repoId = url.searchParams.get('repo')!;
    expect(reviewerToken).toMatch(/^[\w-]{43}$/);
    const settingsPath = join(dataDir, 'server.json');
    daemon = (JSON.parse(await readFile(settingsPath, 'utf8')) as { pid: number }).pid;
    expect(daemon).not.toBe(process.pid);
    expect((await stat(join(dataDir, 'agent-bindings', `${reviewId}.json`))).mode & 0o777).toBe(0o600);

    const key = { 'x-prless-key': new URLSearchParams(url.hash.slice(1)).get('key')! };
    async function http(path: string, body?: unknown, token = reviewerToken) {
      const response = await fetch(url.origin + path, body === undefined
        ? { headers: { ...key, authorization: `Bearer ${token}` } }
        : { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const value = await response.json();
      expect(response.ok, JSON.stringify(value)).toBe(true);
      return value;
    }
    const protocol = `/api/agent/reviews/${reviewId}`;
    const reviewPath = `/api/repos/${repoId}`;
    const query = `?review=${reviewId}`;
    const page = await fetch(url.origin);
    expect(page.ok).toBe(true);
    expect((await http(`${reviewPath}/diff${query}`)).files[0].hunks[0].lines.at(-1).text).toBe('first patch');
    const first = await http(`${reviewPath}/comments${query}`, { scope: 'overall', text: 'Explain the intent' });
    const sent = await http(`${protocol}/send`, { ids: [first.id] });
    const delivery = JSON.parse((await run('wait', reviewId)).stdout);
    expect(delivery).toEqual({
      kind: 'batch', reviewId, batchId: sent.batchId, revisionId: sent.revisionId, feedbackPath: expect.any(String),
    });
    expect(JSON.parse(await readFile(delivery.feedbackPath, 'utf8'))).toEqual({
      id: sent.batchId, revisionId: sent.revisionId, comments: [first],
    });
    expect(delivery.feedbackPath.startsWith(dataDir + '/agent-feedback/')).toBe(true);
    expect((await http(`${reviewPath}/diff?mode=uncommitted`)).comments).toEqual([]);

    await writeFile(join(repo.dir, 'example.txt'), 'second patch\n');
    const repliesFile = join(dataDir, 'replies.json');
    await writeFile(repliesFile, JSON.stringify([{ commentId: first.id, text: 'Clarified the intent' }]));
    const next = start('submit', reviewId, '--batch', sent.batchId, '--replies', repliesFile, '--wait');
    await vi.waitFor(() => expect(next.output.stderr).toContain(`Submitted batch ${sent.batchId}`), { timeout: 8_000 });
    expect(next.output.stdout).toBe('');
    const state = await http(protocol);
    expect(state.replies).toEqual([expect.objectContaining({
      commentId: first.id, batchId: sent.batchId, text: 'Clarified the intent', author: 'agent',
    })]);
    expect((await http(`${reviewPath}/diff${query}`)).comments[0].status).toBe('answered');

    next.child.kill('SIGINT');
    const [code] = await next.exited;
    expect(code).toBe(1);
    expect(next.output.stderr).toContain('Waiting interrupted');
    expect(next.output.stdout).toBe('');
    expect((await fetch(url.origin)).ok).toBe(true);

    const second = await http(`${reviewPath}/comments${query}`, { scope: 'overall', text: 'One more change' });
    const nextBatch = await http(`${protocol}/send`, { ids: [second.id] });
    const stoppedDaemon = daemon;
    process.kill(stoppedDaemon, 'SIGTERM');
    await vi.waitFor(async () => expect(await readdir(dataDir)).not.toContain('server.json'), { timeout: 3_000 });
    daemon = undefined;
    const resumed = JSON.parse((await run('wait', reviewId)).stdout);
    daemon = (JSON.parse(await readFile(settingsPath, 'utf8')) as { pid: number }).pid;
    expect(daemon).not.toBe(stoppedDaemon);
    expect((await fetch(url.origin)).ok).toBe(true);
    expect(resumed).toMatchObject({ kind: 'batch', batchId: nextBatch.batchId, reviewId });
    expect(JSON.parse(await readFile(resumed.feedbackPath, 'utf8')).comments).toEqual([second]);
    await writeFile(repliesFile, '[]');
    expect(JSON.parse((await run('submit', reviewId, '--batch', nextBatch.batchId, '--replies', repliesFile)).stdout))
      .toMatchObject({ kind: 'submitted', reviewId, batchId: nextBatch.batchId });
    const lastWait = start('wait', reviewId);
    await http(`${protocol}/close`, { verdict: 'dismissed' });
    expect((await lastWait.exited)[0]).toBe(0);
    expect(JSON.parse(lastWait.output.stdout)).toEqual({ kind: 'closed', reviewId, closedBy: 'reviewer', verdict: 'dismissed', note: null });
    expect((await fetch(url.origin)).ok).toBe(true);
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    if (daemon) {
      process.kill(daemon, 'SIGTERM');
      await vi.waitFor(async () => expect(await readdir(dataDir)).not.toContain('server.json'), { timeout: 3_000 });
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('joins, reuses, lists and reopens a review with one JSON result on stdout and the URL on stderr', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-reuse-cli-'));
  const repo = await makeTmpRepo({ 'example.txt': 'before\n' });
  await writeFile(join(repo.dir, 'example.txt'), 'after\n');
  const env = { ...process.env, PRLESS_DATA_DIR: dataDir, PRLESS_NO_OPEN: '1' };
  const run = (...args: string[]) => execute(binary, ['--agent', ...args], { cwd: repo.dir, env, timeout: 12_000 });
  let daemon: number | undefined;
  try {
    const first = await run('join', '--no-open');
    daemon = (JSON.parse(await readFile(join(dataDir, 'server.json'), 'utf8')) as { pid: number }).pid;
    const { reviewId } = JSON.parse(first.stdout) as { reviewId: string };
    expect(first.stdout).not.toContain('http');
    expect(first.stderr).toMatch(new RegExp(`^Review ${reviewId} \\(new\\): http://127\\.0\\.0\\.1:\\d+/\\S+#reviewer=\\S+\\nBrowser not opened \\(disabled\\)\\. Open the URL above\\.\\nComparing uncommitted changes\\.\\n$`));

    const again = await run('join');
    expect(JSON.parse(again.stdout)).toEqual({
      kind: 'joined', reviewId, reused: true, invited: false, activeBatchId: null, browser: { status: 'skipped', reason: 'disabled' },
      target: { mode: 'uncommitted' }, targetMismatch: false, notesWanted: false,
    });
    const url = again.stderr.match(/https?:\/\/\S+/)?.[0] ?? '';
    expect(again.stderr).toContain(`Review ${reviewId} (reused): `);

    // A connected reviewer tab keeps its link: no new URL is minted.
    const token = new URLSearchParams(new URL(url).hash.slice(1)).get('reviewer');
    expect((await fetch(new URL(`/api/agent/reviews/${reviewId}`, url), { headers: { authorization: `Bearer ${token}` } })).ok).toBe(true);
    const connected = await run('join');
    expect(JSON.parse(connected.stdout)).toMatchObject({ reviewId, reused: true, browser: { status: 'skipped', reason: 'reviewer-connected' } });
    expect(connected.stderr).toBe(`Review ${reviewId} (reused) is already open in your browser. For a fresh link run: prless --agent open ${reviewId}\nComparing uncommitted changes.\n`);

    const fresh = JSON.parse((await run('join', '.', '--new', '--no-open')).stdout) as { reviewId: string; reused: boolean };
    expect(fresh.reused).toBe(false);
    expect(fresh.reviewId).not.toBe(reviewId);

    const listed = JSON.parse((await run('list')).stdout) as { kind: string; reviews: { reviewId: string; closed: boolean }[] };
    expect(listed.kind).toBe('reviews');
    expect(listed.reviews.map(review => review.reviewId)).toEqual([fresh.reviewId, reviewId]);
    expect(JSON.parse((await run('list', '--all')).stdout).reviews).toHaveLength(2);

    const reopened = await run('open', reviewId);
    expect(JSON.parse(reopened.stdout)).toEqual({ kind: 'link', reviewId, browser: { status: 'skipped', reason: 'disabled' } });
    expect(reopened.stderr).toMatch(new RegExp(`^Review ${reviewId}: http://\\S+#reviewer=\\S+\\nBrowser not opened \\(disabled\\)\\. Open the URL above\\.\\n$`));
    await expect(run('open', 'not-a-review')).rejects.toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('Invalid review ID') });
  } finally {
    if (daemon) {
      process.kill(daemon, 'SIGTERM');
      await vi.waitFor(async () => expect(await readdir(dataDir)).not.toContain('server.json'), { timeout: 3_000 });
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('runs a branch round with outcomes and a summary through the real CLI, then the agent closes it', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-round-cli-'));
  const repo = await makeTmpRepo({ 'example.txt': 'base\n' });
  await repo.git('checkout', '-q', '-b', 'feature');
  await repo.write('helper.txt', 'old name\n');
  await repo.git('add', '-A');
  await repo.git('commit', '-q', '-m', 'feature');
  const env = { ...process.env, PRLESS_DATA_DIR: dataDir, PRLESS_NO_OPEN: '1' };
  const run = (...args: string[]) => execute(binary, ['--agent', ...args], { cwd: repo.dir, env, timeout: 12_000 });
  let daemon: number | undefined;
  try {
    const joined = await run('join', '.', '--base', 'main');
    daemon = (JSON.parse(await readFile(join(dataDir, 'server.json'), 'utf8')) as { pid: number }).pid;
    const { reviewId, target } = JSON.parse(joined.stdout) as { reviewId: string; target: unknown };
    expect(target).toEqual({ mode: 'branch', base: 'main' });
    const url = new URL(joined.stderr.match(/https?:\/\/\S+/)?.[0] ?? '');
    const reviewer = new URLSearchParams(url.hash.slice(1)).get('reviewer')!;
    async function http(path: string, body?: unknown) {
      const response = await fetch(url.origin + path, body === undefined
        ? { headers: { authorization: `Bearer ${reviewer}` } }
        : { method: 'POST', headers: { authorization: `Bearer ${reviewer}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const value = await response.json();
      expect(response.ok, JSON.stringify(value)).toBe(true);
      return value;
    }
    const protocol = `/api/agent/reviews/${reviewId}`;
    const comments = `/api/repos/${url.searchParams.get('repo')}/comments?review=${reviewId}`;
    const rename = await http(comments, { scope: 'overall', text: 'Rename the helper' });
    const ask = await http(comments, { scope: 'overall', text: 'Why a text file?' });
    await http(`${protocol}/send`, { ids: [rename.id, ask.id] });
    const batch = JSON.parse((await run('wait', reviewId)).stdout) as { batchId: string };

    await repo.write('helper.txt', 'new name\n');
    await repo.git('commit', '-q', '-am', 'Rename the helper');
    const replies = join(dataDir, 'replies.json');
    await writeFile(replies, JSON.stringify({
      replies: [
        { commentId: rename.id, text: 'Renamed', outcome: 'fixed' },
        { commentId: ask.id, text: 'Should it be JSON?', outcome: 'question' },
      ],
      summary: 'Renamed the helper and committed it.',
    }));
    const submitted = await run('submit', reviewId, '--batch', batch.batchId, '--replies', replies);
    expect(JSON.parse(submitted.stdout)).toMatchObject({ kind: 'submitted', reviewId, batchId: batch.batchId });
    expect(JSON.parse(submitted.stdout)).not.toHaveProperty('warning');

    const inspected = await http(protocol);
    expect(Object.fromEntries(inspected.replies.map((reply: { commentId: string; outcome: string }) => [reply.commentId, reply.outcome])))
      .toEqual({ [rename.id]: 'fixed', [ask.id]: 'question' });
    expect(inspected.rounds).toEqual([expect.objectContaining({ number: 1, summary: 'Renamed the helper and committed it.' })]);
    const diff = await http(`/api/repos/${url.searchParams.get('repo')}/diff?review=${reviewId}`);
    expect(diff.files[0].hunks[0].lines.at(-1).text).toBe('new name');

    const closed = await run('close', reviewId, '--note', 'The user asked me to stop.');
    expect(JSON.parse(closed.stdout)).toEqual({ kind: 'closed', reviewId, closedBy: 'agent', verdict: null, note: 'The user asked me to stop.' });
    expect(closed.stderr).toBe(`Review ${reviewId} closed.\n`);
    const waited = await run('wait', reviewId);
    expect(JSON.parse(waited.stdout)).toEqual({ kind: 'closed', reviewId, closedBy: 'agent', verdict: null, note: 'The user asked me to stop.' });
    expect(waited.stderr).toBe('The agent closed the review.\n');
    expect((await http(protocol)).closure).toMatchObject({ by: 'agent', verdict: null });
    await expect(run('close', reviewId, '--verdict', 'approved')).rejects.toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining("unknown option '--verdict'") });
  } finally {
    if (daemon) {
      process.kill(daemon, 'SIGTERM');
      await vi.waitFor(async () => expect(await readdir(dataDir)).not.toContain('server.json'), { timeout: 3_000 });
    }
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);
