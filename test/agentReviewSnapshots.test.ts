import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAgentReviews } from '../src/application/agent-review';
import type { ReviewSession } from '../src/domain/agent-review';
import type { Comment, CompareTarget, FileDiff } from '../src/domain/types';

const TREE_A = 'a'.repeat(40);
const TREE_B = 'b'.repeat(64);

function harness() {
  const data = new Map<string, ReviewSession>();
  let token = 0;
  let identity = 999;
  const capture = vi.fn(async (_path: string, _target: CompareTarget) => ({
    patch: 'patch', branch: 'feature', files: [] as FileDiff[], commits: { base: 'c'.repeat(40), tip: 'd'.repeat(40) },
  }));
  const trees: (string | null | Error)[] = [];
  const snapshotTree = vi.fn(async (_path: string, _reviewId: string, _target: CompareTarget): Promise<string | null> => {
    const next = trees.shift() ?? null;
    if (next instanceof Error) throw next;
    return next;
  });
  const load = vi.fn(async (id: string) => structuredClone(data.get(id)));
  const save = vi.fn(async (review: ReviewSession) => { data.set(review.id, structuredClone(review)); });
  const service = createAgentReviews({
    pendingTransactions: new Map<string, Promise<unknown>>(),
    storage: { load, save },
    capture,
    snapshotTree,
    reanchor: (comment: Comment) => comment,
    newId: () => `00000000-0000-4000-8000-${String(identity--).padStart(12, '0')}`,
    issueToken: () => `token-${++token}`,
    digest: value => createHash('sha256').update(value).digest('hex'),
    now: () => '2026-01-01T00:00:00.000Z',
    waitMs: 1_000,
  });
  return { service, capture, snapshotTree, trees, data };
}

async function joined(target?: CompareTarget) {
  const setup = harness();
  const review = await setup.service.join('repo', '/repo', target);
  const comment = await setup.service.addComment(review.reviewId, review.reviewerToken, { scope: 'overall', text: 'Rename it' });
  return { ...setup, ...review, comment };
}

const revision = (review: ReviewSession, id: string) => review.revisions.find(candidate => candidate.id === id)!;

describe('snapshots at send and answer', () => {
  it('does not snapshot when a review starts', async () => {
    const { snapshotTree } = await joined();
    expect(snapshotTree).not.toHaveBeenCalled();
  });

  it('snapshots what the review shows when a batch is sent and stores the tree on its revision', async () => {
    const target = { mode: 'branch' as const, base: 'main', head: 'layer' };
    const { service, snapshotTree, trees, data, reviewId, reviewerToken, comment } = await joined(target);
    trees.push(TREE_A);
    const sent = await service.send(reviewId, reviewerToken, [comment.id]);
    expect(snapshotTree).toHaveBeenCalledExactlyOnceWith('/repo', reviewId, target);
    expect(revision(data.get(reviewId)!, sent.revisionId).tree).toBe(TREE_A);
    expect(data.get(reviewId)!.revisions[0]).not.toHaveProperty('tree');
  });

  it('stores a sent revision without a tree when there is no snapshot, or taking it fails, and still sends', async () => {
    for (const result of [null, new Error('git failed')]) {
      const { service, trees, data, reviewId, reviewerToken, comment } = await joined();
      trees.push(result);
      const sent = await service.send(reviewId, reviewerToken, [comment.id]);
      expect(revision(data.get(reviewId)!, sent.revisionId)).not.toHaveProperty('tree');
      expect(data.get(reviewId)!.batches).toHaveLength(1);
    }
  });

  it('does not snapshot an identical send again, nor a send that is refused', async () => {
    const { service, snapshotTree, reviewId, reviewerToken, comment } = await joined();
    await expect(service.send(reviewId, reviewerToken, [])).rejects.toMatchObject({ kind: 'invalid' });
    await expect(service.send(reviewId, 'wrong', [comment.id])).rejects.toMatchObject({ kind: 'forbidden' });
    expect(snapshotTree).not.toHaveBeenCalled();
    await service.send(reviewId, reviewerToken, [comment.id]);
    await service.send(reviewId, reviewerToken, [comment.id]);
    const other = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'And this' });
    await expect(service.send(reviewId, reviewerToken, [other.id])).rejects.toMatchObject({ kind: 'conflict' });
    expect(snapshotTree).toHaveBeenCalledTimes(1);
  });

  it('does not snapshot a send to a closed review', async () => {
    const { service, snapshotTree, reviewId, reviewerToken, comment } = await joined();
    await service.close(reviewId, reviewerToken, { verdict: 'dismissed' });
    await expect(service.send(reviewId, reviewerToken, [comment.id])).rejects.toMatchObject({ kind: 'conflict' });
    expect(snapshotTree).not.toHaveBeenCalled();
  });

  it('snapshots the batch\'s range when the agent answers and stores the tree on the answer revision', async () => {
    const { service, snapshotTree, trees, data, reviewId, reviewerToken, agentToken, comment } = await joined({ mode: 'branch', base: 'main' });
    trees.push(TREE_A, TREE_B);
    const sent = await service.send(reviewId, reviewerToken, [comment.id]);
    const answer = await service.submit(reviewId, agentToken, sent.batchId, { replies: [{ commentId: comment.id, text: 'Renamed' }] });
    expect(snapshotTree).toHaveBeenCalledTimes(2);
    expect(snapshotTree).toHaveBeenLastCalledWith('/repo', reviewId, { mode: 'branch', base: 'main' });
    expect(revision(data.get(reviewId)!, answer.revisionId).tree).toBe(TREE_B);
    expect(revision(data.get(reviewId)!, sent.revisionId).tree).toBe(TREE_A);
  });

  it('stores an answer revision without a tree when there is no snapshot, or taking it fails, and still submits', async () => {
    for (const result of [null, new Error('git failed')]) {
      const { service, trees, data, reviewId, reviewerToken, agentToken, comment } = await joined();
      trees.push(TREE_A, result);
      const sent = await service.send(reviewId, reviewerToken, [comment.id]);
      const answer = await service.submit(reviewId, agentToken, sent.batchId, { replies: [{ commentId: comment.id, text: 'Done' }] });
      expect(revision(data.get(reviewId)!, answer.revisionId)).not.toHaveProperty('tree');
      expect(data.get(reviewId)!.batches[0].submission?.revisionId).toBe(answer.revisionId);
    }
  });

  it('does not snapshot an identical answer again, nor an answer that is refused', async () => {
    const { service, snapshotTree, reviewId, reviewerToken, agentToken, comment } = await joined();
    const sent = await service.send(reviewId, reviewerToken, [comment.id]);
    expect(snapshotTree).toHaveBeenCalledTimes(1);
    await expect(service.submit(reviewId, agentToken, sent.batchId, { replies: [{ commentId: comment.id, text: ' ' }] }))
      .rejects.toMatchObject({ kind: 'invalid' });
    await expect(service.submit(reviewId, agentToken, 'unknown', { replies: [] })).rejects.toMatchObject({ kind: 'missing' });
    const replies = [{ commentId: comment.id, text: 'Done' }];
    await service.submit(reviewId, agentToken, sent.batchId, { replies });
    await service.submit(reviewId, agentToken, sent.batchId, { replies });
    expect(snapshotTree).toHaveBeenCalledTimes(2);
  });

  it('does not snapshot an answer to a closed review', async () => {
    const { service, snapshotTree, reviewId, reviewerToken, agentToken, comment } = await joined();
    const sent = await service.send(reviewId, reviewerToken, [comment.id]);
    await service.closeByAgent(reviewId, agentToken, {});
    await expect(service.submit(reviewId, agentToken, sent.batchId, { replies: [{ commentId: comment.id, text: 'Done' }] }))
      .rejects.toMatchObject({ kind: 'conflict' });
    expect(snapshotTree).toHaveBeenCalledTimes(1);
  });
});
