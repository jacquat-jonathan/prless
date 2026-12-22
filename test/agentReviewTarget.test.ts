import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAgentReviews } from '../src/application/agent-review';
import {
  checkTarget, closedResult, closeReview, describeTarget, headMoved, includesWorkingTree, sameTarget,
  type Commits, type ReviewSession, type Revision,
} from '../src/domain/agent-review';
import type { Comment, CompareTarget, FileDiff } from '../src/domain/types';

describe('checkTarget', () => {
  it.each([
    [{ mode: 'uncommitted' }, { mode: 'uncommitted' }],
    [{ mode: 'uncommitted', head: 'layer-1' }, { mode: 'uncommitted', head: 'layer-1' }],
    [{ mode: 'branch', base: 'main' }, { mode: 'branch', base: 'main' }],
    [{ mode: 'branch', base: 'main', head: 'feature' }, { mode: 'branch', base: 'main', head: 'feature' }],
    [{ mode: 'branch', base: ' main ', head: ' feature\t' }, { mode: 'branch', base: 'main', head: 'feature' }],
    [{ mode: 'uncommitted', base: 'main' }, { mode: 'uncommitted' }],
    [{ mode: 'uncommitted', base: undefined, head: undefined }, { mode: 'uncommitted' }],
    [{ mode: 'branch', base: 'main', head: undefined }, { mode: 'branch', base: 'main' }],
    [{ mode: 'branch', base: 'release-1' }, { mode: 'branch', base: 'release-1' }],
  ] as [CompareTarget, CompareTarget][])('accepts %o as %o', (input, expected) => {
    const checked = checkTarget(input);
    expect(checked).toStrictEqual(expected);
    expect(Object.keys(checked)).toEqual(Object.keys(expected));
    expect(checked).not.toBe(input);
  });

  it.each([
    [{ mode: 'staged' }, 'mode must be uncommitted or branch'],
    [{ mode: 'branch' }, 'A base branch is required in branch mode'],
    [{ mode: 'branch', base: '' }, 'A base branch is required in branch mode'],
    [{ mode: 'branch', base: '   ' }, 'base must not be empty'],
    [{ mode: 'branch', base: 'main', head: '' }, 'head must not be empty'],
    [{ mode: 'uncommitted', head: ' ' }, 'head must not be empty'],
    [{ mode: 'branch', base: '-main' }, 'base must not start with "-"'],
    [{ mode: 'branch', base: ' --output=x' }, 'base must not start with "-"'],
    [{ mode: 'branch', base: 'main', head: '--output=/tmp/x' }, 'head must not start with "-"'],
    [{ mode: 'uncommitted', head: '-p' }, 'head must not start with "-"'],
  ] as [CompareTarget, string][])('rejects %o', (input, message) => {
    expect(() => checkTarget(input)).toThrow(expect.objectContaining({ kind: 'invalid', message }));
  });
});

describe('sameTarget', () => {
  it.each([
    [{ mode: 'uncommitted' }, { mode: 'uncommitted' }, true],
    [{ mode: 'branch', base: 'main', head: 'x' }, { mode: 'branch', base: 'main', head: 'x' }, true],
    [{ mode: 'uncommitted' }, { mode: 'branch', base: undefined }, false],
    [{ mode: 'branch', base: 'main' }, { mode: 'branch', base: 'develop' }, false],
    [{ mode: 'branch', base: 'main' }, { mode: 'branch', base: 'main', head: 'x' }, false],
    [{ mode: 'uncommitted', head: 'a' }, { mode: 'uncommitted', head: 'b' }, false],
  ] as [CompareTarget, CompareTarget, boolean][])('%o and %o: %s', (a, b, same) => {
    expect(sameTarget(a, b)).toBe(same);
    expect(sameTarget(b, a)).toBe(same);
  });
});

describe('describeTarget', () => {
  it.each([
    [{ mode: 'uncommitted' }, undefined, 'uncommitted changes'],
    [{ mode: 'uncommitted', head: 'layer-1' }, undefined, 'uncommitted changes against layer-1'],
    [{ mode: 'branch', base: 'main' }, undefined, 'HEAD against main'],
    [{ mode: 'branch', base: 'main' }, 'feature', 'feature against main'],
    [{ mode: 'branch', base: 'layer-1', head: 'layer-2' }, 'feature', 'layer-2 against layer-1'],
  ] as [CompareTarget, string | undefined, string][])('%o on %s is "%s"', (target, branch, phrase) => {
    expect(describeTarget(target, branch)).toBe(phrase);
  });
});

describe('includesWorkingTree', () => {
  it.each([
    [{ mode: 'uncommitted' }, true],
    [{ mode: 'uncommitted', head: 'layer-1' }, true],
    [{ mode: 'branch', base: 'main' }, true],
    [{ mode: 'branch', base: 'main', head: 'layer-2' }, false],
  ] as [CompareTarget, boolean][])('%o: %s', (target, included) => {
    expect(includesWorkingTree(target)).toBe(included);
  });
});

describe('closeReview', () => {
  it('records the first closure and keeps it against a later one', () => {
    const review = { id: 'review', closure: null } as unknown as ReviewSession;
    const first = { by: 'reviewer', verdict: null, note: null, at: '2026-01-01T00:00:00.000Z' } as const;
    expect(closeReview(review, first)).toBe(first);
    expect(closeReview(review, { by: 'agent', verdict: null, note: 'later', at: '2026-01-02T00:00:00.000Z' })).toBe(first);
    expect(review.closure).toBe(first);
    expect(closedResult(review)).toEqual({ kind: 'closed', reviewId: 'review', closedBy: 'reviewer', verdict: null, note: null });
  });
});

describe('headMoved', () => {
  const revision = (target: CompareTarget, commits?: Commits): Revision => ({
    id: 'revision', branch: 'main', capturedAt: '2026-01-01T00:00:00.000Z', patch: '', target, ...(commits ? { commits } : {}),
  });
  const plain: CompareTarget = { mode: 'uncommitted' };
  const at = (tip: string | null): Commits => ({ base: tip, tip });

  it.each([
    ['HEAD moved under uncommitted changes', revision(plain, at('a')), revision(plain, at('b')), true],
    ['HEAD was born under uncommitted changes', revision(plain, at(null)), revision(plain, at('b')), true],
    ['HEAD stayed', revision(plain, at('a')), revision(plain, at('a')), false],
    ['a branch range keeps commits', revision({ mode: 'branch', base: 'main' }, at('a')), revision({ mode: 'branch', base: 'main' }, at('b')), false],
    ['a stack layer is compared', revision({ mode: 'uncommitted', head: 'layer' }, at('a')), revision({ mode: 'uncommitted', head: 'layer' }, at('b')), false],
    ['the earlier revision has no commits', revision(plain), revision(plain, at('b')), false],
    ['the later revision has no commits', revision(plain, at('a')), revision(plain), false],
  ])('%s: %s', (_name, before, after, moved) => {
    expect(headMoved(before, after)).toBe(moved);
  });
});

function harness() {
  const data = new Map<string, ReviewSession>();
  let token = 0;
  let identity = 999;
  let tip: string | null = 'a'.repeat(40);
  const capture = vi.fn(async (_path: string, target: CompareTarget) => ({
    patch: `patch of ${describeTarget(target)}`, branch: 'feature', files: [] as FileDiff[], commits: { base: 'b'.repeat(40), tip },
  }));
  const load = vi.fn(async (id: string) => structuredClone(data.get(id)));
  const save = vi.fn(async (review: ReviewSession) => { data.set(review.id, structuredClone(review)); });
  const service = createAgentReviews({
    pendingTransactions: new Map<string, Promise<unknown>>(),
    storage: { load, save, list: async () => [], summaries: async () => [] },
    notesEnabled: () => false,
    snapshotTree: async () => null,
    compareTrees: async () => [],
    capture,
    reanchor: (comment: Comment) => comment,
    newId: () => `00000000-0000-4000-8000-${String(identity--).padStart(12, '0')}`,
    issueToken: () => `token-${++token}`,
    digest: value => createHash('sha256').update(value).digest('hex'),
    now: () => '2026-01-01T00:00:00.000Z',
    waitMs: 1_000,
  });
  return { service, capture, load, save, data, moveHead(next: string | null) { tip = next; } };
}

const branch: CompareTarget = { mode: 'branch', base: 'main' };

describe('the compare target of a review', () => {
  it('captures, stores and reports the target given at join', async () => {
    const setup = harness();
    const joined = await setup.service.join('repo', '/repo', { mode: 'branch', base: ' main ' });
    expect(joined).toEqual({
      reviewId: expect.any(String), agentToken: 'token-1', reviewerToken: 'token-2', target: branch, branch: 'feature', notesWanted: false,
    });
    expect(setup.capture).toHaveBeenCalledExactlyOnceWith('/repo', branch);
    const stored = setup.data.get(joined.reviewId)!;
    expect(stored.target).toEqual(branch);
    expect(stored.revisions).toEqual([expect.objectContaining({ target: branch, patch: 'patch of HEAD against main' })]);
    expect(await setup.service.inspect(joined.reviewId, joined.reviewerToken)).toMatchObject({ target: branch });
    expect(await setup.service.status(joined.reviewId, joined.agentToken)).toMatchObject({ target: branch });
    expect((await setup.service.join('repo', '/repo')).target).toEqual({ mode: 'uncommitted' });
  });

  it('refuses an invalid target before issuing tokens, capturing or saving', async () => {
    const setup = harness();
    await expect(setup.service.join('repo', '/repo', { mode: 'branch' })).rejects.toMatchObject({
      kind: 'invalid', message: 'A base branch is required in branch mode',
    });
    await expect(setup.service.join('repo', '/repo', { mode: 'branch', base: '--output=x' })).rejects.toMatchObject({ kind: 'invalid' });
    expect(setup.capture).not.toHaveBeenCalled();
    expect(setup.save).not.toHaveBeenCalled();
    expect((await setup.service.join('repo', '/repo')).agentToken).toBe('token-1');
  });

  it('shows the review target in every snapshot', async () => {
    const setup = harness();
    const { reviewId, reviewerToken } = await setup.service.join('repo', '/repo', branch);
    await setup.service.snapshot(reviewId, reviewerToken);
    expect(setup.capture).toHaveBeenLastCalledWith('/repo', branch);
    await setup.service.setTarget(reviewId, reviewerToken, { mode: 'uncommitted', head: 'layer-1' });
    await setup.service.snapshot(reviewId, reviewerToken);
    expect(setup.capture).toHaveBeenLastCalledWith('/repo', { mode: 'uncommitted', head: 'layer-1' });
  });

  it('lets the reviewer change the target between batches, then captures and sends with it', async () => {
    const setup = harness();
    const { reviewId, reviewerToken, agentToken } = await setup.service.join('repo', '/repo');
    await expect(setup.service.setTarget(reviewId, agentToken, branch)).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(setup.service.setTarget(reviewId, reviewerToken, { mode: 'branch', base: '' })).rejects.toMatchObject({ kind: 'invalid' });
    expect(await setup.service.setTarget(reviewId, reviewerToken, { mode: 'branch', base: 'main ' })).toEqual({ target: branch });
    expect(setup.data.get(reviewId)?.target).toEqual(branch);
    await setup.service.snapshot(reviewId, reviewerToken);
    expect(setup.capture).toHaveBeenLastCalledWith('/repo', branch);

    setup.save.mockClear();
    expect(await setup.service.setTarget(reviewId, reviewerToken, branch)).toEqual({ target: branch });
    expect(setup.save).not.toHaveBeenCalled();

    const comment = await setup.service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Rename it' });
    const { batchId, revisionId } = await setup.service.send(reviewId, reviewerToken, [comment.id]);
    expect(setup.capture).toHaveBeenLastCalledWith('/repo', branch);
    const stored = setup.data.get(reviewId)!;
    expect(stored.batches[0]).toMatchObject({ id: batchId, target: branch });
    expect(stored.revisions.find(revision => revision.id === revisionId)?.target).toEqual(branch);

    const layer: CompareTarget = { mode: 'uncommitted', head: 'layer-1' };
    await expect(setup.service.setTarget(reviewId, reviewerToken, layer)).rejects.toMatchObject({
      kind: 'conflict', message: 'The compared range can change once the agent answers the current batch',
    });
    expect(setup.data.get(reviewId)?.target).toEqual(branch);

    await setup.service.submit(reviewId, agentToken, batchId, { replies: [] });
    expect(await setup.service.setTarget(reviewId, reviewerToken, layer)).toEqual({ target: layer });
    await setup.service.close(reviewId, reviewerToken, { verdict: 'approved' });
    await expect(setup.service.setTarget(reviewId, reviewerToken, branch)).rejects.toMatchObject({
      kind: 'conflict', message: 'Review is closed',
    });
    expect(setup.data.get(reviewId)?.target).toEqual(layer);
  });

  it('captures a submission with the batch target and warns when HEAD moved under uncommitted changes', async () => {
    const setup = harness();
    const plain = await setup.service.join('repo', '/repo');
    const first = await setup.service.addComment(plain.reviewId, plain.reviewerToken, { scope: 'overall', text: 'Fix it' });
    const sent = await setup.service.send(plain.reviewId, plain.reviewerToken, [first.id]);
    setup.moveHead('c'.repeat(40));
    const submitted = await setup.service.submit(plain.reviewId, plain.agentToken, sent.batchId, { replies: [] });
    expect(submitted).toEqual({
      kind: 'submitted', reviewId: plain.reviewId, batchId: sent.batchId, revisionId: expect.any(String),
      warning: 'HEAD moved since this batch was sent, and this review compares uncommitted changes, so your commits are not in the diff. Ask the reviewer to compare the branch with its base.',
    });
    expect(setup.capture).toHaveBeenLastCalledWith('/repo', { mode: 'uncommitted' });
    const captures = setup.capture.mock.calls.length;
    expect(await setup.service.submit(plain.reviewId, plain.agentToken, sent.batchId, { replies: [] })).toEqual({
      kind: 'submitted', reviewId: plain.reviewId, batchId: sent.batchId, revisionId: submitted.revisionId,
    });
    expect(setup.capture).toHaveBeenCalledTimes(captures);

    const second = await setup.service.addComment(plain.reviewId, plain.reviewerToken, { scope: 'overall', text: 'Again' });
    const resent = await setup.service.send(plain.reviewId, plain.reviewerToken, [second.id]);
    expect(await setup.service.submit(plain.reviewId, plain.agentToken, resent.batchId, { replies: [] })).not.toHaveProperty('warning');

    const ranged = await setup.service.join('repo', '/repo', branch);
    const third = await setup.service.addComment(ranged.reviewId, ranged.reviewerToken, { scope: 'overall', text: 'Commit it' });
    const batch = await setup.service.send(ranged.reviewId, ranged.reviewerToken, [third.id]);
    setup.moveHead('d'.repeat(40));
    expect(await setup.service.submit(ranged.reviewId, ranged.agentToken, batch.batchId, { replies: [] })).not.toHaveProperty('warning');
    expect(setup.capture).toHaveBeenLastCalledWith('/repo', branch);
  });

  it('submits with the batch target even when the review target changed in storage meanwhile', async () => {
    const setup = harness();
    const { reviewId, reviewerToken, agentToken } = await setup.service.join('repo', '/repo', branch);
    const comment = await setup.service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Check' });
    const { batchId } = await setup.service.send(reviewId, reviewerToken, [comment.id]);
    setup.data.get(reviewId)!.target = { mode: 'uncommitted' };
    const { revisionId } = await setup.service.submit(reviewId, agentToken, batchId, { replies: [] });
    expect(setup.capture).toHaveBeenLastCalledWith('/repo', branch);
    expect(setup.data.get(reviewId)?.revisions.find(revision => revision.id === revisionId)?.target).toEqual(branch);
  });
});
