import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createWorkspace, reviewState, type ReviewListing, type WorkspaceClient } from '../../src/application/workspace';
import { listing, workspaceClient } from '../fixtures/workspace';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(reviews: ReviewListing[] = []) {
  const client = workspaceClient(reviews);
  const workspace = createWorkspace(client, { page: 'p1', pollMs: 100 });
  const answer = async (next: ReviewListing[]) => {
    vi.mocked(client.workspace).mockResolvedValue({ repos: [], reviews: next });
    await vi.advanceTimersByTimeAsync(100);
  };
  const news = () => workspace.getState().notices.map(({ kind, review }) => [kind, review.reviewId]);
  return { client, workspace, answer, news };
}

it('says what a review waits for', () => {
  expect(reviewState(listing('a', { closed: true }))).toBe('closed');
  expect(reviewState(listing('a', { awaitingAgent: true }))).toBe('no agent yet');
  expect(reviewState(listing('a', { activeBatchId: 'b' }))).toBe('agent working');
  expect(reviewState(listing('a'))).toBe('your turn');
});

it('announces reviews that start and answers that arrive elsewhere, until they are seen or closed', async () => {
  const { workspace, answer, news, client } = setup([listing('old')]);
  const seen = vi.fn();
  const off = workspace.subscribe(seen);
  workspace.adopt(true);
  workspace.start();
  workspace.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(client.workspace).toHaveBeenCalledWith('p1');
  expect(news()).toEqual([]);

  workspace.show('shown');
  await answer([listing('old', { activeBatchId: 'b' }), listing('shown'), listing('new'), listing('invited', { awaitingAgent: true }), listing('done', { closed: true })]);
  expect(news()).toEqual([['joined', 'new']]);
  await answer([listing('old', { rounds: 1 }), listing('shown'), listing('new')]);
  expect(news()).toEqual([['joined', 'new'], ['answered', 'old']]);
  workspace.dismiss('unknown');
  workspace.show('new');
  expect(news()).toEqual([['answered', 'old']]);
  await answer([listing('old', { closed: true })]);
  expect(news()).toEqual([]);
  off();
  seen.mockClear();
  await answer([]);
  expect(seen).not.toHaveBeenCalled();
});

it('neither names its page nor announces new reviews when they open tabs of their own', async () => {
  const { workspace, answer, news, client } = setup();
  workspace.start();
  await vi.advanceTimersByTimeAsync(0);
  await answer([listing('new')]);
  expect(client.workspace).toHaveBeenLastCalledWith();
  expect(news()).toEqual([]);
  workspace.stop();
  expect(client.leave).not.toHaveBeenCalled();
  workspace.adopt(true);
  workspace.adopt(true);
  workspace.adopt(false);
  expect(client.leave).toHaveBeenCalledTimes(1);
});

it('keeps what it knows when the server is away, and drops answers that come after it stopped', async () => {
  const { workspace, client } = setup([listing('one')]);
  await workspace.refresh();
  vi.mocked(client.workspace).mockRejectedValueOnce(new Error('gone'));
  await workspace.refresh();
  expect(workspace.getState().reviews).toHaveLength(1);
  let resolve!: (value: Awaited<ReturnType<WorkspaceClient['workspace']>>) => void;
  vi.mocked(client.workspace).mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  workspace.adopt(true);
  workspace.stop();
  expect(client.leave).toHaveBeenCalledWith('p1');
  resolve({ repos: [], reviews: [] });
  await vi.advanceTimersByTimeAsync(0);
  expect(workspace.getState().reviews).toHaveLength(1);
});

it('removes a repository, or says why it could not', async () => {
  const { workspace, client } = setup();
  expect(await workspace.removeRepo('one')).toBeNull();
  expect(client.workspace).toHaveBeenCalled();
  vi.mocked(client.removeRepo).mockRejectedValueOnce(new Error('Unknown repo'));
  expect(await workspace.removeRepo('two')).toBe('Unknown repo');
});
