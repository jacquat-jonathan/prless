import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAgentReviews } from '../src/application/agent-review';
import {
  addReviewerDigest, hasCredential, MAX_REVIEWER_LINKS, summarizeReview, type ReviewSession,
} from '../src/domain/agent-review';
import type { Comment, CompareTarget, FileDiff } from '../src/domain/types';

const digestOf = (value: string) => createHash('sha256').update(value).digest('hex');

function session(overrides: Partial<ReviewSession> = {}): ReviewSession {
  return {
    id: '00000000-0000-4000-8000-000000000001', repoId: 'repo', repoPath: '/repo',
    agentDigest: digestOf('agent'), reviewerDigests: [digestOf('reviewer-0')], closure: null,
    target: { mode: 'uncommitted' }, comments: [], versions: {}, viewed: {}, replies: [], batches: [],
    revisions: [{ id: '00000000-0000-4000-8000-000000000002', branch: 'main', capturedAt: '2026-01-01T00:00:00.000Z', patch: '', target: { mode: 'uncommitted' } }],
    ...overrides,
  };
}

function comment(id: string, status: Comment['status'], createdAt: string): Comment {
  return { id, scope: 'overall', status, text: id, createdAt, outdated: false };
}

describe('reviewer links in the domain', () => {
  it('accepts each role only with its own digest', () => {
    const review = session();
    expect(hasCredential(review, 'agent', digestOf('agent'))).toBe(true);
    expect(hasCredential(review, 'reviewer', digestOf('reviewer-0'))).toBe(true);
    expect(hasCredential(review, 'agent', digestOf('reviewer-0'))).toBe(false);
    expect(hasCredential(review, 'reviewer', digestOf('agent'))).toBe(false);
    expect(hasCredential(review, 'reviewer', digestOf('unknown'))).toBe(false);
  });

  it('keeps every reviewer digest up to the cap of ten and then drops the oldest first', () => {
    expect(MAX_REVIEWER_LINKS).toBe(10);
    const review = session();
    for (let index = 1; index < 10; index++) addReviewerDigest(review, digestOf(`reviewer-${index}`));
    expect(review.reviewerDigests).toEqual(Array.from({ length: 10 }, (_, index) => digestOf(`reviewer-${index}`)));
    addReviewerDigest(review, digestOf('reviewer-10'));
    expect(review.reviewerDigests).toEqual(Array.from({ length: 10 }, (_, index) => digestOf(`reviewer-${index + 1}`)));
    expect(hasCredential(review, 'reviewer', digestOf('reviewer-0'))).toBe(false);
    expect(hasCredential(review, 'reviewer', digestOf('reviewer-1'))).toBe(true);
    expect(hasCredential(review, 'reviewer', digestOf('reviewer-10'))).toBe(true);
  });

  it('summarizes a review from its revisions, batches and comments', () => {
    const fresh = session();
    expect(summarizeReview(fresh)).toEqual({
      reviewId: fresh.id, repoId: 'repo', repoPath: '/repo', branch: 'main',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      closed: false, activeBatchId: null, batchDelivered: false, rounds: 0, openComments: 0,
      target: { mode: 'uncommitted' },
    });
    const revisions = [
      { id: '00000000-0000-4000-8000-000000000002', branch: 'main', capturedAt: '2026-01-01T00:00:00.000Z', patch: '', target: { mode: 'uncommitted' } as const },
      { id: '00000000-0000-4000-8000-000000000003', branch: 'feature', capturedAt: '2026-01-03T00:00:00.000Z', patch: '', target: { mode: 'uncommitted' } as const },
      { id: '00000000-0000-4000-8000-000000000004', branch: 'topic', capturedAt: '2026-01-02T00:00:00.000Z', patch: '', target: { mode: 'uncommitted' } as const },
    ];
    const comments = [
      comment('a', 'open', '2026-01-01T12:00:00.000Z'),
      comment('b', 'sent', '2026-01-02T12:00:00.000Z'),
      comment('c', 'open', '2026-01-01T13:00:00.000Z'),
      comment('d', 'resolved', '2026-01-01T14:00:00.000Z'),
    ];
    const target = { mode: 'uncommitted' } as const;
    const submitted = { id: 'batch-1', target, revisionId: revisions[1].id, comments: [], versions: {}, delivered: true, submission: { revisionId: revisions[2].id, replies: [] } };
    const pending = { id: 'batch-2', target, revisionId: revisions[2].id, comments: [], versions: {}, delivered: false };
    const closure = { by: 'reviewer', verdict: null, note: null, at: null } as const;
    const busy = session({ closure, target: { mode: 'branch', base: 'main' }, revisions, comments, batches: [submitted, pending] });
    expect(summarizeReview(busy)).toEqual({
      reviewId: busy.id, repoId: 'repo', repoPath: '/repo', branch: 'topic',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z',
      closed: true, activeBatchId: 'batch-2', batchDelivered: false, rounds: 2, openComments: 2,
      target: { mode: 'branch', base: 'main' },
    });
    pending.delivered = true;
    expect(summarizeReview(busy).batchDelivered).toBe(true);
    const commented = session({ comments: [comment('late', 'answered', '2026-01-05T00:00:00.000Z')] });
    expect(summarizeReview(commented)).toMatchObject({ updatedAt: '2026-01-05T00:00:00.000Z', openComments: 0 });
    const settled = session({ batches: [submitted] });
    expect(summarizeReview(settled)).toMatchObject({ activeBatchId: null, batchDelivered: false, rounds: 1 });
  });
});

function harness() {
  const data = new Map<string, ReviewSession>();
  let token = 0;
  let identity = 999;
  const clock = { ms: 1_000_000, iso: '2026-01-01T00:00:00.000Z' };
  const load = vi.fn(async (id: string) => structuredClone(data.get(id)));
  const save = vi.fn(async (review: ReviewSession) => { data.set(review.id, structuredClone(review)); });
  const create = () => createAgentReviews({
    pendingTransactions: new Map<string, Promise<unknown>>(),
    storage: { load, save, list: async () => [], summaries: async () => [] },
    notesEnabled: () => false,
    snapshotTree: async () => null,
    compareTrees: async () => [],
    capture: async (_path: string, _target: CompareTarget) => ({
      patch: 'patch', branch: 'main', files: [] as FileDiff[], commits: { base: null, tip: null },
    }),
    reanchor: (comment: Comment) => comment,
    newId: () => `00000000-0000-4000-8000-${String(identity--).padStart(12, '0')}`,
    issueToken: () => `token-${++token}`,
    digest: digestOf,
    now: () => clock.iso,
    clock: () => clock.ms,
    waitMs: 1_000,
  });
  return { create, data, load, save, clock };
}

describe('reviewer links from the agent', () => {
  it('mints reviewer tokens with the agent token only and keeps each role apart', async () => {
    const setup = harness();
    const service = setup.create();
    const { reviewId, agentToken, reviewerToken } = await service.join('repo', '/repo');
    const { reviewerToken: minted } = await service.issueReviewerLink(reviewId, agentToken);
    expect(minted).not.toBe(reviewerToken);
    expect(setup.data.get(reviewId)?.reviewerDigests).toEqual([digestOf(reviewerToken), digestOf(minted)]);
    await expect(service.inspect(reviewId, minted)).resolves.toMatchObject({ id: reviewId });
    await expect(service.inspect(reviewId, reviewerToken)).resolves.toMatchObject({ id: reviewId });
    await expect(service.inspect(reviewId, agentToken)).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(service.issueReviewerLink(reviewId, reviewerToken)).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(service.issueReviewerLink(reviewId, minted)).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(service.issueReviewerLink(reviewId, '')).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(service.issueReviewerLink('00000000-0000-4000-8000-000000000000', agentToken)).rejects.toMatchObject({ kind: 'missing' });
    await expect(service.wait(reviewId, minted, new AbortController().signal)).rejects.toMatchObject({ kind: 'forbidden' });
    expect(setup.data.get(reviewId)?.reviewerDigests).toHaveLength(2);
  });

  it('keeps the original link through nine mints and drops it at the tenth', async () => {
    const setup = harness();
    const service = setup.create();
    const { reviewId, agentToken, reviewerToken } = await service.join('repo', '/repo');
    const minted: string[] = [];
    for (let index = 0; index < 9; index++) minted.push((await service.issueReviewerLink(reviewId, agentToken)).reviewerToken);
    await expect(service.inspect(reviewId, reviewerToken)).resolves.toMatchObject({ id: reviewId });
    minted.push((await service.issueReviewerLink(reviewId, agentToken)).reviewerToken);
    await expect(service.inspect(reviewId, reviewerToken)).rejects.toMatchObject({ kind: 'forbidden' });
    for (const token of minted) await expect(service.inspect(reviewId, token)).resolves.toMatchObject({ id: reviewId });
    minted.push((await service.issueReviewerLink(reviewId, agentToken)).reviewerToken);
    await expect(service.inspect(reviewId, minted[0])).rejects.toMatchObject({ kind: 'forbidden' });
    for (const token of minted.slice(1)) await expect(service.inspect(reviewId, token)).resolves.toMatchObject({ id: reviewId });
  });

  it('mints a link for a closed review and keeps it across a restart', async () => {
    const setup = harness();
    const service = setup.create();
    const { reviewId, agentToken, reviewerToken } = await service.join('repo', '/repo');
    await service.close(reviewId, reviewerToken, { verdict: 'approved' });
    setup.save.mockClear();
    const { reviewerToken: minted } = await service.issueReviewerLink(reviewId, agentToken);
    expect(setup.save).toHaveBeenCalledOnce();
    await expect(setup.create().inspect(reviewId, minted)).resolves.toMatchObject({ id: reviewId, closed: true });
  });
});

describe('review status for the agent', () => {
  it('reports the summary to the agent only, on open and closed reviews', async () => {
    const setup = harness();
    const service = setup.create();
    const { reviewId, agentToken, reviewerToken } = await service.join('repo', '/repo');
    await expect(service.status(reviewId, reviewerToken)).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(service.status(reviewId, '')).rejects.toMatchObject({ kind: 'forbidden' });
    const summary = {
      reviewId, repoId: 'repo', repoPath: '/repo', branch: 'main',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      closed: false, activeBatchId: null, batchDelivered: false, rounds: 0, openComments: 0, reviewerConnected: false, notesWanted: false,
      target: { mode: 'uncommitted' },
    };
    expect(await service.status(reviewId, agentToken)).toEqual(summary);
    setup.clock.iso = '2026-01-02T00:00:00.000Z';
    const first = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'first' });
    setup.clock.iso = '2026-01-03T00:00:00.000Z';
    await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'second' });
    expect(await service.status(reviewId, agentToken)).toEqual({
      ...summary, updatedAt: '2026-01-03T00:00:00.000Z', openComments: 2,
    });
    setup.clock.iso = '2026-01-04T00:00:00.000Z';
    const { batchId } = await service.send(reviewId, reviewerToken, [first.id]);
    const sent = { ...summary, updatedAt: '2026-01-04T00:00:00.000Z', activeBatchId: batchId, rounds: 1, openComments: 1 };
    expect(await service.status(reviewId, agentToken)).toEqual(sent);
    expect(await service.wait(reviewId, agentToken, new AbortController().signal)).toMatchObject({ kind: 'batch' });
    expect(await service.status(reviewId, agentToken)).toEqual({ ...sent, batchDelivered: true });
    await service.close(reviewId, reviewerToken, { verdict: 'approved' });
    expect(await service.status(reviewId, agentToken)).toMatchObject({ closed: true });
  });

  it('sees a reviewer for 90 seconds after the page last asked for the review', async () => {
    const setup = harness();
    const service = setup.create();
    const { reviewId, agentToken, reviewerToken } = await service.join('repo', '/repo');
    const other = await service.join('repo', '/repo');
    expect((await service.status(reviewId, agentToken)).reviewerConnected).toBe(false);
    setup.clock.ms = 0;
    await service.inspect(reviewId, reviewerToken);
    expect((await service.status(reviewId, agentToken)).reviewerConnected).toBe(true);
    expect((await service.status(other.reviewId, other.agentToken)).reviewerConnected).toBe(false);
    setup.clock.ms = 89_999;
    expect((await service.status(reviewId, agentToken)).reviewerConnected).toBe(true);
    setup.clock.ms = 90_000;
    expect((await service.status(reviewId, agentToken)).reviewerConnected).toBe(false);
    await service.inspect(reviewId, reviewerToken);
    expect((await service.status(reviewId, agentToken)).reviewerConnected).toBe(true);
    await expect(service.inspect(reviewId, agentToken)).rejects.toMatchObject({ kind: 'forbidden' });
    setup.clock.ms = 180_000;
    expect((await service.status(reviewId, agentToken)).reviewerConnected).toBe(false);
  });

  it('sees the agent for three seconds after its last wait', async () => {
    const setup = harness();
    const service = setup.create();
    const { reviewId, agentToken, reviewerToken } = await service.join('repo', '/repo');
    setup.clock.ms = 0;
    expect((await service.inspect(reviewId, reviewerToken)).agentConnected).toBe(false);
    setup.clock.ms = 50_000;
    expect(await service.wait(reviewId, agentToken, AbortSignal.abort())).toEqual({ kind: 'pending' });
    const lifetime = new AbortController();
    const wait = service.wait(reviewId, agentToken, lifetime.signal);
    await new Promise(resolve => setTimeout(resolve, 5));
    setup.clock.ms = 60_000;
    expect((await service.inspect(reviewId, reviewerToken)).agentConnected).toBe(true);
    lifetime.abort();
    await wait;
    expect((await service.inspect(reviewId, reviewerToken)).agentConnected).toBe(false);
    setup.clock.ms = 52_999;
    expect((await service.inspect(reviewId, reviewerToken)).agentConnected).toBe(true);
    setup.clock.ms = 53_000;
    expect((await service.inspect(reviewId, reviewerToken)).agentConnected).toBe(false);
  });
});

describe('agent presence', () => {
  it('counts the agent present for three seconds after a wait ends, not after it starts', async () => {
    vi.useFakeTimers();
    try {
      const setup = harness();
      const service = setup.create();
      const { reviewId, agentToken, reviewerToken } = await service.join('repo', '/repo');
      setup.clock.ms = 100_000;
      const wait = service.wait(reviewId, agentToken, new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);
      setup.clock.ms = 200_000;
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(wait).resolves.toEqual({ kind: 'pending' });
      setup.clock.ms = 202_999;
      expect((await service.inspect(reviewId, reviewerToken)).agentConnected).toBe(true);
      setup.clock.ms = 203_000;
      expect((await service.inspect(reviewId, reviewerToken)).agentConnected).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('one waiter per review', () => {
  it('lets the newest wait take over and returns superseded to the earlier one', async () => {
    vi.useFakeTimers();
    try {
      const setup = harness();
      const service = setup.create();
      const { reviewId, agentToken, reviewerToken } = await service.join('repo', '/repo');
      const thread = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Look' });
      const first = vi.fn();
      void service.wait(reviewId, agentToken, new AbortController().signal).then(first, first);
      await vi.advanceTimersByTimeAsync(0);
      const second = vi.fn();
      void service.wait(reviewId, agentToken, new AbortController().signal).then(second, second);
      await vi.advanceTimersByTimeAsync(0);
      expect(first).toHaveBeenCalledExactlyOnceWith({ kind: 'superseded', reviewId });
      expect(second).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(1);
      const { batchId } = await service.send(reviewId, reviewerToken, [thread.id]);
      await vi.advanceTimersByTimeAsync(0);
      expect(second).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'batch', batch: expect.objectContaining({ id: batchId }) }));
      expect(first).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns superseded rather than a ready batch to a waiter overtaken while it looked', async () => {
    vi.useFakeTimers();
    try {
      const setup = harness();
      const service = setup.create();
      const { reviewId, agentToken, reviewerToken } = await service.join('repo', '/repo');
      const thread = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Look' });
      await service.send(reviewId, reviewerToken, [thread.id]);
      const first = service.wait(reviewId, agentToken, new AbortController().signal);
      const second = service.wait(reviewId, agentToken, new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);
      await expect(first).resolves.toEqual({ kind: 'superseded', reviewId });
      await expect(second).resolves.toMatchObject({ kind: 'batch', reviewId });
    } finally {
      vi.useRealTimers();
    }
  });

  it('cleans up a superseded waiter whose caller then aborts without unregistering the newer one', async () => {
    vi.useFakeTimers();
    try {
      const setup = harness();
      const service = setup.create();
      const { reviewId, agentToken, reviewerToken } = await service.join('repo', '/repo');
      const thread = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Look' });
      const lifetime = new AbortController();
      const remove = vi.spyOn(lifetime.signal, 'removeEventListener');
      const first = service.wait(reviewId, agentToken, lifetime.signal);
      await vi.advanceTimersByTimeAsync(0);
      const second = vi.fn();
      void service.wait(reviewId, agentToken, new AbortController().signal).then(second, second);
      await vi.advanceTimersByTimeAsync(0);
      await expect(first).resolves.toEqual({ kind: 'superseded', reviewId });
      lifetime.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(remove).toHaveBeenCalledExactlyOnceWith('abort', expect.any(Function));
      expect(vi.getTimerCount()).toBe(1);
      expect((await service.inspect(reviewId, reviewerToken)).agentConnected).toBe(true);
      await service.send(reviewId, reviewerToken, [thread.id]);
      await vi.advanceTimersByTimeAsync(0);
      expect(second).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'batch' }));
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
