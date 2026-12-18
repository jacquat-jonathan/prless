import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAgentCommand } from '../src/adapters/in/cli/agent-cli';

const reviewId = '00000000-0000-4000-8000-000000000001';
const url = `http://127.0.0.1:5000/?repo=r&review=${reviewId}#reviewer=token`;
import type { MockInstance } from 'vitest';

type Log = (...data: unknown[]) => void;
let stdout: MockInstance<Log>;
let stderr: MockInstance<Log>;

function fakeClient() {
  return {
    join: vi.fn(async () => ({ reviewId, url: url as string | null, reused: false, activeBatchId: null as string | null, browser: { status: 'opened' } as const })),
    list: vi.fn(async () => []),
    reopen: vi.fn(async () => ({ reviewId, url, browser: { status: 'failed', reason: 'xdg-open exited with code 3' } as const })),
    wait: vi.fn(async () => ({ kind: 'superseded' as const, reviewId })),
    submit: vi.fn(),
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
  expect(err()).toBe(`Review ${reviewId} (new): ${url}\nOpened in your browser.`);
  expect(JSON.parse(out())).toEqual({ kind: 'joined', reviewId, reused: false, activeBatchId: null, browser: { status: 'opened' } });
});

it('passes --new and --no-open, and says when the review is already open in a connected tab', async () => {
  const client = fakeClient();
  client.join.mockResolvedValueOnce({
    reviewId, url: null, reused: true, activeBatchId: 'batch', browser: { status: 'skipped', reason: 'reviewer-connected' } as never,
  });
  await createAgentCommand(client).parseAsync(['join', '--new', '--no-open'], { from: 'user' });
  expect(client.join).toHaveBeenCalledWith('.', { forceNew: true, open: false });
  expect(err()).toBe(`Review ${reviewId} (reused) is already open in your browser. For a fresh link run: prless --agent open ${reviewId}`);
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
