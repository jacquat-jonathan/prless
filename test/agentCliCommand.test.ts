import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentCommand } from '../src/adapters/in/cli/agent-cli';
import type { CompareTarget } from '../src/domain/types';

const reviewId = '00000000-0000-4000-8000-000000000001';
const url = `http://127.0.0.1:5000/?repo=r&review=${reviewId}#reviewer=token`;
import type { MockInstance } from 'vitest';

type Log = (...data: unknown[]) => void;
let stdout: MockInstance<Log>;
let stderr: MockInstance<Log>;

function fakeClient() {
  return {
    join: vi.fn(async (_path: string, _options: { forceNew: boolean; open: boolean; target?: CompareTarget; invite?: string }) => ({
      reviewId, url: url as string | null, reused: false, invited: false, activeBatchId: null as string | null, browser: { status: 'opened' } as const,
      target: { mode: 'uncommitted' } as CompareTarget, targetMismatch: false, branch: 'feature', notesWanted: false,
    })),
    list: vi.fn(async () => []),
    reopen: vi.fn(async () => ({ reviewId, url, browser: { status: 'failed', reason: 'xdg-open exited with code 3' } as const })),
    wait: vi.fn(async () => ({ kind: 'superseded' as const, reviewId })),
    close: vi.fn(async (_reviewId: string, note?: string) => ({
      kind: 'closed' as const, reviewId, closedBy: 'agent' as 'agent' | 'reviewer', verdict: null as 'approved' | 'approved-commit' | 'dismissed' | null,
      note: (note ?? null) as string | null,
    })),
    note: vi.fn(async (_reviewId: string, notes: unknown[]) => ({ added: notes.length })),
    submit: vi.fn(async (_reviewId: string, batchId: string, _replies: unknown) => ({
      kind: 'submitted' as const, reviewId, batchId, revisionId: 'revision', warning: undefined as string | undefined,
    })),
  };
}
const out = () => stdout.mock.calls.map((call: unknown[]) => String(call[0])).join('\n');
const err = () => stderr.mock.calls.map((call: unknown[]) => String(call[0])).join('\n');

beforeEach(() => {
  stdout = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

it('reports a new review opened in the browser', async () => {
  const client = fakeClient();
  await createAgentCommand(client).parseAsync(['join', 'repo'], { from: 'user' });
  expect(client.join).toHaveBeenCalledWith('repo', { forceNew: false, open: true });
  expect(err()).toBe(`Review ${reviewId} (new): ${url}\nOpened in your browser.\nComparing uncommitted changes.`);
  expect(JSON.parse(out())).toEqual({
    kind: 'joined', reviewId, reused: false, invited: false, activeBatchId: null, browser: { status: 'opened' },
    target: { mode: 'uncommitted' }, targetMismatch: false, notesWanted: false,
  });
});

it('passes --new and --no-open, and says when the review is already open in a connected tab', async () => {
  const client = fakeClient();
  client.join.mockResolvedValueOnce({
    reviewId, url: null, reused: true, invited: false, activeBatchId: 'batch', browser: { status: 'skipped', reason: 'reviewer-connected' } as never,
    target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'main', notesWanted: false,
  });
  await createAgentCommand(client).parseAsync(['join', '--new', '--no-open'], { from: 'user' });
  expect(client.join).toHaveBeenCalledWith('.', { forceNew: true, open: false });
  expect(err()).toBe(`Review ${reviewId} (reused) is already open in your browser. For a fresh link run: prless --agent open ${reviewId}\nComparing uncommitted changes.`);
  expect(JSON.parse(out())).toMatchObject({ reused: true, activeBatchId: 'batch' });
});

it('prints superseded from wait and from join --wait without waiting again', async () => {
  const client = fakeClient();
  await createAgentCommand(client).parseAsync(['join', '--wait'], { from: 'user' });
  await createAgentCommand(client).parseAsync(['wait', reviewId], { from: 'user' });
  expect(client.wait).toHaveBeenCalledTimes(2);
  expect(out().split('\n').map((line: string) => JSON.parse(line) as unknown)).toEqual([
    { kind: 'superseded', reviewId }, { kind: 'superseded', reviewId },
  ]);
  expect(err()).toContain('Another wait on this review took over');
});

it('lists reviews and reopens one with a fresh link', async () => {
  const client = fakeClient();
  await createAgentCommand(client).parseAsync(['list', 'repo', '--all'], { from: 'user' });
  expect(client.list).toHaveBeenCalledWith({ path: 'repo', all: true });
  await createAgentCommand(client).parseAsync(['list'], { from: 'user' });
  expect(client.list).toHaveBeenLastCalledWith({ path: '.', all: false });
  await createAgentCommand(client).parseAsync(['open', reviewId], { from: 'user' });
  expect(client.reopen).toHaveBeenCalledWith(reviewId, { open: true });
  await createAgentCommand(client).parseAsync(['open', reviewId, '--no-open'], { from: 'user' });
  expect(client.reopen).toHaveBeenLastCalledWith(reviewId, { open: false });
  expect(out().split('\n').map((line: string) => JSON.parse(line) as unknown)).toEqual([
    { kind: 'reviews', reviews: [] }, { kind: 'reviews', reviews: [] },
    { kind: 'link', reviewId, browser: { status: 'failed', reason: 'xdg-open exited with code 3' } },
    { kind: 'link', reviewId, browser: { status: 'failed', reason: 'xdg-open exited with code 3' } },
  ]);
  expect(err()).toContain(`Review ${reviewId}: ${url}\nBrowser not opened (xdg-open exited with code 3). Open the URL above.`);
});

it('starts a branch or stack layer review with --base and --head and says what it compares', async () => {
  const client = fakeClient();
  client.join.mockResolvedValueOnce({
    reviewId, url, reused: false, invited: false, activeBatchId: null, browser: { status: 'opened' }, target: { mode: 'branch', base: 'main' },
    targetMismatch: false, branch: 'feature', notesWanted: false,
  });
  await createAgentCommand(client).parseAsync(['join', '.', '--base', 'main', '--no-open'], { from: 'user' });
  expect(client.join).toHaveBeenLastCalledWith('.', { forceNew: false, open: false, target: { mode: 'branch', base: 'main' } });
  expect(err()).toContain('Comparing feature against main.');
  expect(JSON.parse(out())).toMatchObject({ target: { mode: 'branch', base: 'main' }, targetMismatch: false });

  await createAgentCommand(client).parseAsync(['join', '--base', 'layer-1', '--head', 'layer-2'], { from: 'user' });
  expect(client.join).toHaveBeenLastCalledWith('.', {
    forceNew: false, open: true, target: { mode: 'branch', base: 'layer-1', head: 'layer-2' },
  });
});

it('refuses --head without --base before joining', async () => {
  const client = fakeClient();
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  await expect(createAgentCommand(client).parseAsync(['join', '--head', 'layer-2'], { from: 'user' })).rejects.toThrow('--head needs --base');
  expect(write.mock.calls.map(([chunk]) => String(chunk)).join('')).toContain('--head needs --base');
  expect(client.join).not.toHaveBeenCalled();
});

it('warns when a reused review compares another range than the one asked for', async () => {
  const client = fakeClient();
  client.join.mockResolvedValueOnce({
    reviewId, url, reused: true, invited: false, activeBatchId: null, browser: { status: 'opened' }, target: { mode: 'uncommitted' },
    targetMismatch: true, branch: 'feature', notesWanted: false,
  });
  await createAgentCommand(client).parseAsync(['join', '--base', 'main'], { from: 'user' });
  expect(err()).toContain(`Comparing uncommitted changes.\nReview ${reviewId} compares uncommitted changes, not feature against main. Ask the reviewer to switch it, or pass --new to start another.`);
  expect(JSON.parse(out())).toMatchObject({ targetMismatch: true, target: { mode: 'uncommitted' } });
});

it('prints a submit warning on stderr and keeps it in the result', async () => {
  const client = fakeClient();
  const replies = join(await mkdtemp(join(tmpdir(), 'prless-agent-replies-')), 'replies.json');
  await writeFile(replies, '[]');
  const warning = 'HEAD moved since this batch was sent';
  client.submit.mockResolvedValue({ kind: 'submitted', reviewId, batchId: 'batch', revisionId: 'revision', warning });
  await createAgentCommand(client).parseAsync(['submit', reviewId, '--batch', 'batch', '--replies', replies], { from: 'user' });
  expect(err()).toBe(`Warning: ${warning}`);
  expect(JSON.parse(out())).toEqual({ kind: 'submitted', reviewId, batchId: 'batch', revisionId: 'revision', warning });
  stderr.mockClear();
  await createAgentCommand(client).parseAsync(['submit', reviewId, '--batch', 'batch', '--replies', replies, '--wait'], { from: 'user' });
  expect(err()).toContain(`Warning: ${warning}`);
  client.submit.mockResolvedValue({ kind: 'submitted', reviewId, batchId: 'batch', revisionId: 'revision', warning: undefined });
  stderr.mockClear();
  await createAgentCommand(client).parseAsync(['submit', reviewId, '--batch', 'batch', '--replies', replies], { from: 'user' });
  expect(err()).toBe('');
});

it('reads a replies file as the old array or as an object with replies and a summary', async () => {
  const client = fakeClient();
  const replies = join(await mkdtemp(join(tmpdir(), 'prless-agent-replies-')), 'replies.json');
  const submit = (file: string) => createAgentCommand(client).parseAsync(['submit', reviewId, '--batch', 'batch', '--replies', file], { from: 'user' });
  await writeFile(replies, JSON.stringify([{ commentId: 'one', text: 'Done' }]));
  await submit(replies);
  expect(client.submit).toHaveBeenLastCalledWith(reviewId, 'batch', [{ commentId: 'one', text: 'Done' }], undefined);
  await writeFile(replies, JSON.stringify({
    replies: [{ commentId: 'one', text: 'Renamed', outcome: 'fixed' }, { commentId: 'two', text: 'Which one?', outcome: 'question' }],
    summary: 'Renamed the helper.',
  }));
  await submit(replies);
  expect(client.submit).toHaveBeenLastCalledWith(reviewId, 'batch', [
    { commentId: 'one', text: 'Renamed', outcome: 'fixed' }, { commentId: 'two', text: 'Which one?', outcome: 'question' },
  ], 'Renamed the helper.');
  await writeFile(replies, JSON.stringify({ replies: [{ commentId: 'one', text: 'Kept', outcome: 'wont-fix' }] }));
  await submit(replies);
  expect(client.submit).toHaveBeenLastCalledWith(reviewId, 'batch', [{ commentId: 'one', text: 'Kept', outcome: 'wont-fix' }], undefined);

  client.submit.mockClear();
  for (const [content, message] of [
    ['{}', 'Reply file must contain an array of replies or an object with replies and an optional summary'],
    ['"replies"', 'Reply file must contain an array of replies or an object with replies and an optional summary'],
    ['{"replies":{}}', 'Reply file must contain an array of replies or an object with replies and an optional summary'],
    ['{"replies":[],"summary":7}', 'Reply file must contain an array of replies or an object with replies and an optional summary'],
    ['[{"commentId":"one","text":"Done","outcome":"done"}]', 'outcome must be fixed, wont-fix or question'],
    ['{"replies":[{"commentId":"one","text":"Done","outcome":null}]}', 'outcome must be fixed, wont-fix or question'],
    ['[{"commentId":"one","text":" "}]', 'Each reply must provide a commentId and nonempty text'],
  ]) {
    await writeFile(replies, content);
    await expect(submit(replies), content).rejects.toThrow(message);
  }
  expect(client.submit).not.toHaveBeenCalled();
});

it('closes the review from the agent side, with or without a note', async () => {
  const client = fakeClient();
  await createAgentCommand(client).parseAsync(['close', reviewId, '--note', 'The user asked me to stop.'], { from: 'user' });
  expect(client.close).toHaveBeenLastCalledWith(reviewId, 'The user asked me to stop.');
  expect(JSON.parse(out())).toEqual({ kind: 'closed', reviewId, closedBy: 'agent', verdict: null, note: 'The user asked me to stop.' });
  expect(err()).toBe(`Review ${reviewId} closed.`);
  stdout.mockClear();
  stderr.mockClear();
  await createAgentCommand(client).parseAsync(['close', reviewId], { from: 'user' });
  expect(client.close).toHaveBeenLastCalledWith(reviewId, undefined);
  expect(JSON.parse(out())).toMatchObject({ closedBy: 'agent', note: null });
});

it('says when the reviewer had already closed the review, with their verdict', async () => {
  const client = fakeClient();
  for (const [verdict, words] of [['approved', 'approved'], ['dismissed', 'dismissed'], [null, 'no verdict']] as const) {
    client.close.mockResolvedValueOnce({ kind: 'closed', reviewId, closedBy: 'reviewer', verdict, note: 'Thanks' });
    stderr.mockClear();
    stdout.mockClear();
    await createAgentCommand(client).parseAsync(['close', reviewId, '--note', 'Stop'], { from: 'user' });
    expect(err()).toBe(`Review ${reviewId} was already closed by the reviewer (${words}).`);
    expect(JSON.parse(out())).toEqual({ kind: 'closed', reviewId, closedBy: 'reviewer', verdict, note: 'Thanks' });
  }
});

it('refuses a verdict on close: the agent cannot approve', async () => {
  const client = fakeClient();
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  await expect(createAgentCommand(client).parseAsync(['close', reviewId, '--verdict', 'approved'], { from: 'user' })).rejects.toThrow(/unknown option '--verdict'/);
  expect(write.mock.calls.map(([chunk]) => String(chunk)).join('')).toContain("unknown option '--verdict'");
  expect(client.close).not.toHaveBeenCalled();
});

it.each([
  [{ closedBy: 'reviewer', verdict: 'approved', note: null }, 'The reviewer closed the review: Approve.'],
  [{ closedBy: 'reviewer', verdict: 'approved-commit', note: 'Squash before pushing' }, 'The reviewer closed the review: Approve and commit. Note: Squash before pushing'],
  [{ closedBy: 'reviewer', verdict: 'dismissed', note: null }, 'The reviewer closed the review: Closed without approving.'],
  [{ closedBy: 'reviewer', verdict: null, note: null }, 'The reviewer closed the review.'],
  [{ closedBy: 'agent', verdict: null, note: 'Stopping' }, 'The agent closed the review.'],
] as const)('tells the human how the review closed when a wait returns %o', async (closed, line) => {
  const client = fakeClient();
  client.wait.mockResolvedValueOnce({ kind: 'closed', reviewId, ...closed } as never);
  await createAgentCommand(client).parseAsync(['wait', reviewId], { from: 'user' });
  expect(err()).toBe(line);
  expect(JSON.parse(out())).toEqual({ kind: 'closed', reviewId, ...closed });
});

const invitation = `${reviewId}.${'c'.repeat(43)}`;

it('joins a review by its invitation and says so', async () => {
  const client = fakeClient();
  client.join.mockResolvedValueOnce({
    reviewId, url: null, reused: true, invited: true, activeBatchId: 'batch', browser: { status: 'skipped', reason: 'reviewer-connected' } as never,
    target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'main', notesWanted: false,
  });
  await createAgentCommand(client).parseAsync(['join', 'repo', '--invite', invitation], { from: 'user' });
  expect(client.join).toHaveBeenCalledWith('repo', { forceNew: false, open: true, invite: invitation });
  expect(err()).toBe(`Joined review ${reviewId} by invitation. It is open in your browser.\nComparing uncommitted changes.`);
  expect(err()).not.toContain('c'.repeat(43));
  expect(JSON.parse(out())).toEqual({
    kind: 'joined', reviewId, reused: true, invited: true, activeBatchId: 'batch',
    browser: { status: 'skipped', reason: 'reviewer-connected' }, target: { mode: 'uncommitted' }, targetMismatch: false, notesWanted: false,
  });

  stdout.mockClear();
  stderr.mockClear();
  client.join.mockResolvedValueOnce({
    reviewId, url, reused: true, invited: true, activeBatchId: null, browser: { status: 'opened' },
    target: { mode: 'uncommitted' }, targetMismatch: false, branch: 'main', notesWanted: false,
  });
  await createAgentCommand(client).parseAsync(['join', '--invite', invitation, '--no-open'], { from: 'user' });
  expect(client.join).toHaveBeenLastCalledWith('.', { forceNew: false, open: false, invite: invitation });
  expect(err()).toBe(`Review ${reviewId} (invited): ${url}\nOpened in your browser.\nComparing uncommitted changes.`);
});

it.each([['--new'], ['--base', 'main'], ['--head', 'x'], ['--base', 'main', '--head', 'x']])('refuses --invite with %s before joining', async (...extra) => {
  const client = fakeClient();
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  await expect(createAgentCommand(client).parseAsync(['join', '--invite', invitation, ...extra], { from: 'user' }))
    .rejects.toThrow('--invite takes no --new, --base or --head');
  expect(write.mock.calls.map(([chunk]) => String(chunk)).join('')).toContain('--invite takes no --new, --base or --head');
  expect(client.join).not.toHaveBeenCalled();
});

it('documents --invite in the join help', async () => {
  let help = '';
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { help += String(chunk); return true; });
  await expect(createAgentCommand(fakeClient()).parseAsync(['join', '--help'], { from: 'user' })).rejects.toThrow();
  write.mockRestore();
  expect(help).toContain('--invite <invitation>');
  expect(help.replace(/\s+/g, ' ')).toContain('Join the review the reviewer started in the page, with the invitation it shows; takes no --new, --base or --head');
  expect(help).toContain('prless --agent join --invite INVITATION --wait');
});
