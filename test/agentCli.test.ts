import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { makeTmpRepo } from './helpers/tmpRepo';

const binary = resolve(import.meta.dirname, '../bin/review');
const execute = promisify(execFile);

it.each([
  [[], 'Usage: review [options] [path]', 'review --agent --help'],
  [['--agent'], 'Usage: review --agent [options] [command]', 'submit'],
  [['--agent', 'join'], 'Usage: review --agent join [options] [path]', '--wait'],
  [['--agent', 'wait'], 'Usage: review --agent wait [options] <review-id>', 'Ctrl-C'],
  [['--agent', 'submit'], 'Usage: review --agent submit [options] <review-id>', '{ commentId, text }'],
] as const)('prints help for %j without starting a server or reading Git', async (args, usage, text) => {
  const cwd = await mkdtemp(join(tmpdir(), 'reviewer-agent-help-'));
  try {
    const env = { ...process.env, REVIEWER_DATA_DIR: join(cwd, 'data') };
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
    const env = { ...process.env, REVIEWER_DATA_DIR: dataDir };
    await expect(execute(binary, ['--agent', 'submit', 'review-id', '--batch', 'batch-id'], { env, timeout: 8_000 }))
      .rejects.toMatchObject({
        code: 1, stdout: '',
        stderr: expect.stringContaining("required option '--replies <file>' not specified\nRun review --agent submit --help for usage."),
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
  const env = { ...process.env, REVIEWER_DATA_DIR: dataDir };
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
    const [result, another] = await Promise.all([run('join', '.'), run('join', '.')]);
    const joined = JSON.parse(result.stdout);
    const otherReview = JSON.parse(another.stdout);
    expect(otherReview.reviewId).not.toBe(joined.reviewId);
    expect(joined).toEqual({ kind: 'joined', reviewId: expect.any(String) });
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

    async function http(path: string, body?: unknown, token = reviewerToken) {
      const response = await fetch(url.origin + path, body === undefined
        ? { headers: { authorization: `Bearer ${token}` } }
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
    await http(`${protocol}/close`, {});
    expect((await lastWait.exited)[0]).toBe(0);
    expect(JSON.parse(lastWait.output.stdout)).toEqual({ kind: 'closed', reviewId });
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
