import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAgentReviews } from '../src/application/agent-review';
import { publicReview, reviewRounds, roundRevisions, type Batch, type ReviewSession, type Revision } from '../src/domain/agent-review';
import type { Comment, CompareTarget, FileDiff } from '../src/domain/types';

const TREE_A = 'a'.repeat(40);
const TREE_B = 'b'.repeat(64);
const changed: FileDiff = { path: 'a.txt', status: 'modified', added: 1, removed: 1, hunks: [], collapsedByDefault: false, hash: 'h' };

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
  const compareTrees = vi.fn(async (_path: string, _reviewId: string, _from: string, _to: string): Promise<FileDiff[]> => [changed]);
  const load = vi.fn(async (id: string) => structuredClone(data.get(id)));
  const save = vi.fn(async (review: ReviewSession) => { data.set(review.id, structuredClone(review)); });
  const service = createAgentReviews({
    pendingTransactions: new Map<string, Promise<unknown>>(),
    storage: { load, save, list: async () => [], summaries: async () => [] },
    notesEnabled: () => false,
    capture,
    snapshotTree,
    compareTrees,
    reanchor: (comment: Comment) => comment,
    newId: () => `00000000-0000-4000-8000-${String(identity--).padStart(12, '0')}`,
    issueToken: () => `token-${++token}`,
    digest: value => createHash('sha256').update(value).digest('hex'),
    now: () => '2026-01-01T00:00:00.000Z',
    waitMs: 1_000,
  });
  return { service, capture, snapshotTree, compareTrees, trees, data };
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

/** A stored review with batches built by hand: each entry is a batch, answered or not, and its revisions' trees. */
function session(batches: { answered: boolean; trees?: [string | undefined, string | undefined]; replies?: number; summary?: string }[]): ReviewSession {
  const revisions: Revision[] = [{ id: 'r0', branch: 'main', capturedAt: '2026-01-01T00:00:00.000Z', patch: 'p', target: { mode: 'uncommitted' } }];
  const stored: Batch[] = batches.map(({ answered, trees = [undefined, undefined], replies = 0, summary }, index) => {
    const at = (minute: number) => `2026-01-02T10:${String(index * 10 + minute).padStart(2, '0')}:00.000Z`;
    const revision = (id: string, minute: number, tree: string | undefined): Revision => ({
      id, branch: 'main', capturedAt: at(minute), patch: `patch ${id}`, target: { mode: 'uncommitted' }, ...(tree ? { tree } : {}),
    });
    revisions.push(revision(`sent-${index + 1}`, 1, trees[0]));
    if (answered) revisions.push(revision(`answer-${index + 1}`, 7, trees[1]));
    return {
      id: `batch-${index + 1}`, revisionId: `sent-${index + 1}`, target: { mode: 'uncommitted' }, versions: {}, delivered: true, comments: [],
      ...(answered ? {
        submission: {
          revisionId: `answer-${index + 1}`,
          replies: Array.from({ length: replies }, (_, reply) => ({ commentId: `c${reply}`, text: 'Done' })),
          ...(summary ? { summary } : {}),
        },
      } : {}),
    };
  });
  return {
    id: 'review', repoId: 'repo', repoPath: '/repo', agentDigest: 'd', reviewerDigests: ['r'], closure: null, target: { mode: 'uncommitted' },
    comments: [], versions: {}, viewed: {}, revisions, batches: stored, replies: [],
  };
}

describe('rounds', () => {
  it('numbers rounds from 1 in send order, with the time each was sent and answered, its reply count and summary', () => {
    const review = session([
      { answered: true, trees: [TREE_A, TREE_B], replies: 2, summary: 'Renamed.' },
      { answered: true, trees: [TREE_A, TREE_A], replies: 1 },
      { answered: false, trees: [TREE_A, undefined] },
    ]);
    expect(reviewRounds(review)).toStrictEqual([
      {
        batchId: 'batch-1', number: 1, sentRevisionId: 'sent-1', submittedRevisionId: 'answer-1', summary: 'Renamed.',
        sentAt: '2026-01-02T10:01:00.000Z', answeredAt: '2026-01-02T10:07:00.000Z', replies: 2, checks: [], comparable: true,
      },
      {
        batchId: 'batch-2', number: 2, sentRevisionId: 'sent-2', submittedRevisionId: 'answer-2', summary: null,
        sentAt: '2026-01-02T10:11:00.000Z', answeredAt: '2026-01-02T10:17:00.000Z', replies: 1, checks: [], comparable: true,
      },
      {
        batchId: 'batch-3', number: 3, sentRevisionId: 'sent-3', submittedRevisionId: null, summary: null,
        sentAt: '2026-01-02T10:21:00.000Z', answeredAt: null, replies: 0, checks: [], comparable: false,
      },
    ]);
  });

  it('can show a round only once it is answered and both its revisions have a tree', () => {
    const comparable = (trees: [string | undefined, string | undefined]) => reviewRounds(session([{ answered: true, trees }]))[0].comparable;
    expect(comparable([TREE_A, TREE_B])).toBe(true);
    expect(comparable([undefined, TREE_B])).toBe(false);
    expect(comparable([TREE_A, undefined])).toBe(false);
    expect(comparable([undefined, undefined])).toBe(false);
    expect(reviewRounds(session([{ answered: true, trees: [TREE_A, TREE_B] }, { answered: false, trees: [TREE_A, undefined] }]))[1].comparable).toBe(false);
  });

  it('counts an answer without replies as zero replies', () => {
    expect(reviewRounds(session([{ answered: true, replies: 0 }]))[0].replies).toBe(0);
  });

  it('gives the page its rounds and never a patch or a tree', () => {
    const review = session([{ answered: true, trees: [TREE_A, TREE_B], replies: 1 }]);
    const shown = publicReview(review);
    expect(shown.rounds).toEqual(reviewRounds(review));
    expect(JSON.stringify(shown)).not.toContain(TREE_A);
    expect(JSON.stringify(shown)).not.toContain('patch');
    for (const revision of shown.revisions) expect(Object.keys(revision).sort()).toEqual(['branch', 'capturedAt', 'id']);
  });

  it('finds the revisions a round compares: what was sent and what answered it', () => {
    const review = session([{ answered: true, trees: [TREE_A, TREE_B] }, { answered: true }, { answered: false }]);
    const second = roundRevisions(review, 'batch-2');
    expect(second.number).toBe(2);
    expect(second.from.id).toBe('sent-2');
    expect(second.to.id).toBe('answer-2');
    expect(() => roundRevisions(review, 'batch-9')).toThrow(expect.objectContaining({ kind: 'missing', message: 'Unknown batch' }));
    expect(() => roundRevisions(review, 'batch-3')).toThrow(expect.objectContaining({ kind: 'conflict', message: 'This round has no answer yet' }));
  });
});

describe('round changes', () => {
  async function answeredRound(trees: (string | null)[]) {
    const setup = await joined();
    setup.trees.push(...trees);
    const sent = await setup.service.send(setup.reviewId, setup.reviewerToken, [setup.comment.id]);
    await setup.service.submit(setup.reviewId, setup.agentToken, sent.batchId, { replies: [{ commentId: setup.comment.id, text: 'Done' }] });
    return { ...setup, sent };
  }

  it('compares the sent tree with the answer tree of the round and gives its files', async () => {
    const { service, compareTrees, reviewId, reviewerToken, sent } = await answeredRound([TREE_A, TREE_B]);
    expect(await service.roundChanges(reviewId, reviewerToken, sent.batchId)).toStrictEqual({
      kind: 'changes', batchId: sent.batchId, number: 1,
      sentAt: '2026-01-01T00:00:00.000Z', answeredAt: '2026-01-01T00:00:00.000Z', files: [changed],
    });
    expect(compareTrees).toHaveBeenCalledExactlyOnceWith('/repo', reviewId, TREE_A, TREE_B);
  });

  it('says a round is unavailable when either of its trees is missing, without comparing', async () => {
    for (const trees of [[null, TREE_B], [TREE_A, null]]) {
      const { service, compareTrees, reviewId, reviewerToken, sent } = await answeredRound(trees);
      expect(await service.roundChanges(reviewId, reviewerToken, sent.batchId)).toStrictEqual({ kind: 'unavailable', batchId: sent.batchId, number: 1 });
      expect(compareTrees).not.toHaveBeenCalled();
    }
  });

  it('serves only the reviewer, a known review and an answered batch', async () => {
    const { service, reviewId, reviewerToken, agentToken, sent } = await answeredRound([TREE_A, TREE_B]);
    await expect(service.roundChanges(reviewId, agentToken, sent.batchId)).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(service.roundChanges('00000000-0000-4000-8000-000000000000', reviewerToken, sent.batchId)).rejects.toMatchObject({ kind: 'missing', message: 'Unknown review' });
    await expect(service.roundChanges(reviewId, reviewerToken, 'unknown')).rejects.toMatchObject({ kind: 'missing', message: 'Unknown batch' });
    const open = await joined();
    const out = await open.service.send(open.reviewId, open.reviewerToken, [open.comment.id]);
    await expect(open.service.roundChanges(open.reviewId, open.reviewerToken, out.batchId)).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('still shows a round once the review is closed, and a close never answers a round', async () => {
    const { service, reviewId, reviewerToken, sent } = await answeredRound([TREE_A, TREE_B]);
    await service.close(reviewId, reviewerToken, { verdict: 'approved' });
    expect(await service.roundChanges(reviewId, reviewerToken, sent.batchId)).toMatchObject({ kind: 'changes' });
    const open = await joined();
    const out = await open.service.send(open.reviewId, open.reviewerToken, [open.comment.id]);
    await open.service.closeByAgent(open.reviewId, open.agentToken, { note: 'Stopping' });
    const [round] = (await open.service.inspect(open.reviewId, open.reviewerToken)).rounds;
    expect(round).toMatchObject({ batchId: out.batchId, answeredAt: null, submittedRevisionId: null, comparable: false });
    await expect(open.service.roundChanges(open.reviewId, open.reviewerToken, out.batchId)).rejects.toMatchObject({ kind: 'conflict' });
  });
});
