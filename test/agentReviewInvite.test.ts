import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAgentReviews } from '../src/application/agent-review';
import { carryComments, claimInvitation, type Commits, type ReviewSession } from '../src/domain/agent-review';
import type { Comment, CompareTarget, FileDiff } from '../src/domain/types';

type Capture = { patch: string; branch: string; files: FileDiff[]; commits: Commits };
const digestOf = (value: string) => createHash('sha256').update(value).digest('hex');
const at = '2026-01-01T00:00:00.000Z';
const anchor = { path: 'a.ts', side: 'new' as const, startLine: 2, endLine: 2, code: ['const a = 1;'] };

function harness() {
  const data = new Map<string, ReviewSession>();
  let token = 0;
  let identity = 999;
  const capture = vi.fn(async (_path: string, _target: CompareTarget): Promise<Capture> => ({
    patch: 'patch', branch: 'feature', files: [], commits: { base: null, tip: null },
  }));
  const load = vi.fn(async (id: string) => structuredClone(data.get(id)));
  const save = vi.fn(async (review: ReviewSession) => { data.set(review.id, structuredClone(review)); });
  const list = vi.fn(async () => [...data.values()].map(review => structuredClone(review)));
  const create = () => createAgentReviews({
    pendingTransactions: new Map<string, Promise<unknown>>(),
    storage: { load, save, list, summaries: async () => [] },
    notesEnabled: () => false,
    snapshotTree: async () => null,
    compareTrees: async () => [],
    capture,
    reanchor: (comment: Comment) => comment,
    newId: () => `00000000-0000-4000-8000-${String(identity--).padStart(12, '0')}`,
    issueToken: () => `token-${++token}`,
    digest: digestOf,
    now: () => at,
    waitMs: 1_000,
  });
  return { create, capture, data, save, list };
}

const comment = (id: string, extra: Partial<Comment> = {}): Comment => ({
  id, scope: 'overall', text: `Comment ${id}`, status: 'open', outdated: false, createdAt: at, ...extra,
});
const source = (comments: Comment[], viewed: Record<string, string> = {}) => ({ comments, viewed });
const codeOf = (invitation: string) => invitation.split('.')[1];
const ids = (...numbers: number[]) => numbers.map(n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`);

describe('carrying a classic review\'s comments', () => {
  it('carries unresolved comments as open, with new ids and version 1, keeping their text, place, time and outdated flag', () => {
    let next = 0;
    const comments = [
      comment('line', { scope: 'line', anchor, outdated: true, createdAt: '2026-01-02T00:00:00.000Z' }),
      comment('file', { scope: 'file', path: 'b.ts', status: 'sent' }),
      comment('overall', { status: 'answered' }),
      comment('done', { status: 'resolved' }),
    ];
    const carried = carryComments(comments, () => `new-${++next}`);
    expect(carried).toStrictEqual({
      comments: [
        { id: 'new-1', scope: 'line', anchor, text: 'Comment line', status: 'open', outdated: true, createdAt: '2026-01-02T00:00:00.000Z' },
        { id: 'new-2', scope: 'file', path: 'b.ts', text: 'Comment file', status: 'open', outdated: false, createdAt: at },
        { id: 'new-3', scope: 'overall', text: 'Comment overall', status: 'open', outdated: false, createdAt: at },
      ],
      carried: ['line', 'file', 'overall'],
    });
  });

  it('keeps the resolved ancestors of a carried reply, remaps parents, drops a parent left behind and survives a cycle', () => {
    let next = 0;
    const comments = [
      comment('root', { status: 'resolved' }),
      comment('middle', { status: 'resolved', parentId: 'root' }),
      comment('reply', { parentId: 'middle' }),
      comment('alone', { status: 'resolved' }),
      comment('orphan', { parentId: 'gone' }),
      comment('loop-a', { parentId: 'loop-b' }),
      comment('loop-b', { status: 'resolved', parentId: 'loop-a' }),
    ];
    const { comments: carried, carried: sourceIds } = carryComments(comments, () => `new-${++next}`);
    expect(sourceIds).toEqual(['reply', 'orphan', 'loop-a']);
    expect(carried.map(({ id, text, status, parentId }) => ({ id, text, status, parentId }))).toStrictEqual([
      { id: 'new-1', text: 'Comment root', status: 'resolved', parentId: undefined },
      { id: 'new-2', text: 'Comment middle', status: 'resolved', parentId: 'new-1' },
      { id: 'new-3', text: 'Comment reply', status: 'open', parentId: 'new-2' },
      { id: 'new-4', text: 'Comment orphan', status: 'open', parentId: undefined },
      { id: 'new-5', text: 'Comment loop-a', status: 'open', parentId: 'new-6' },
      { id: 'new-6', text: 'Comment loop-b', status: 'resolved', parentId: 'new-5' },
    ]);
    expect(carried[0]).not.toHaveProperty('parentId');
    expect(carried[3]).not.toHaveProperty('parentId');
  });

  it('turns a legacy line comment without an anchor into an overall comment and leaves blank comments behind', () => {
    const legacy = { id: 'legacy', scope: 'line', text: 'Old note', status: 'sent', outdated: false, createdAt: at } as Comment;
    const blankParent = comment('blank', { text: '  \n', status: 'resolved' });
    const { comments, carried } = carryComments(
      [legacy, comment('empty', { text: ' ' }), blankParent, comment('child', { parentId: 'blank' })], () => 'new',
    );
    expect(carried).toEqual(['legacy', 'child']);
    expect(comments).toStrictEqual([
      { id: 'new', scope: 'overall', text: 'Old note', status: 'open', outdated: false, createdAt: at },
      { id: 'new', scope: 'overall', text: 'Comment child', status: 'open', outdated: false, createdAt: at },
    ]);
  });
});

describe('inviting an agent into a review the page starts', () => {
  it('copies the comments and viewed ticks, captures once with the checked target and waits for an agent', async () => {
    const setup = harness();
    const service = setup.create();
    const invited = await service.invite('repo', '/repo', { mode: 'branch', base: ' main ' }, source(
      [comment('a', { status: 'sent' }), comment('b', { status: 'resolved' })], { 'a.ts': 'hash' },
    ));
    expect(setup.capture).toHaveBeenCalledExactlyOnceWith('/repo', { mode: 'branch', base: 'main' });
    const [reviewerToken, code] = ['token-1', 'token-2'];
    const [reviewId, commentId] = ids(997, 998);
    expect(invited).toEqual({
      reviewId, reviewerToken, invitation: `${reviewId}.${code}`, target: { mode: 'branch', base: 'main' }, carried: ['a'],
    });
    const stored = setup.data.get(reviewId)!;
    expect(stored).toMatchObject({
      repoId: 'repo', repoPath: '/repo', reviewerDigests: [digestOf(reviewerToken)], invitationDigest: digestOf(code),
      closure: null, target: { mode: 'branch', base: 'main' }, viewed: { 'a.ts': 'hash' },
      comments: [{ id: commentId, text: 'Comment a', status: 'open' }], versions: { [commentId]: 1 }, batches: [], replies: [],
    });
    expect(stored.agentDigest).toBe(digestOf('token-3'));
    expect(stored.revisions).toEqual([{
      id: ids(999)[0], branch: 'feature', patch: 'patch', target: { mode: 'branch', base: 'main' }, commits: { base: null, tip: null }, capturedAt: at,
    }]);
    expect(await service.inspect(reviewId, reviewerToken)).toEqual({
      id: reviewId, repoId: 'repo', closed: false, closure: null, target: { mode: 'branch', base: 'main' }, activeBatchId: null,
      agentConnected: false, awaitingAgent: true,
      revisions: [{ id: ids(999)[0], branch: 'feature', capturedAt: at }], replies: [], rounds: [],
    });
  });

  it('lets nobody act as the agent before the claim, not even with the discarded agent token', async () => {
    const service = harness().create();
    const { reviewId, reviewerToken, invitation } = await service.invite('repo', '/repo', { mode: 'uncommitted' }, source([]));
    for (const token of [reviewerToken, codeOf(invitation), invitation, 'token-3', '']) {
      await expect(service.status(reviewId, token)).rejects.toMatchObject({ kind: 'forbidden', message: 'Invalid review credentials' });
      await expect(service.wait(reviewId, token, new AbortController().signal)).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(service.submit(reviewId, token, 'batch', { replies: [] })).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(service.issueReviewerLink(reviewId, token)).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(service.closeByAgent(reviewId, token, {})).rejects.toMatchObject({ kind: 'forbidden' });
    }
  });

  it('refuses an invalid target with the domain message and saves nothing', async () => {
    const setup = harness();
    const service = setup.create();
    await expect(service.invite('repo', '/repo', { mode: 'branch', base: '-x' }, source([]))).rejects.toMatchObject({
      kind: 'invalid', message: 'base must not start with "-"',
    });
    await expect(service.invite('repo', '/repo', { mode: 'uncommitted', head: '  ' }, source([]))).rejects.toMatchObject({
      kind: 'invalid', message: 'head must not be empty',
    });
    expect(setup.save).not.toHaveBeenCalled();
    expect(setup.capture).not.toHaveBeenCalled();
  });

  it('is refused while the checkout has an open review an agent holds, and allowed beside closed, foreign or unclaimed ones', async () => {
    const setup = harness();
    const service = setup.create();
    const started = await service.join('repo', '/repo');
    const refused = `This checkout already has an open agent review (${started.reviewId}). Get its link with prless --agent open ${started.reviewId}, or end it with prless --agent close ${started.reviewId}.`;
    await expect(service.invite('repo', '/repo', { mode: 'uncommitted' }, source([]))).rejects.toMatchObject({ kind: 'conflict', message: refused });
    expect(setup.capture).toHaveBeenCalledOnce();
    const foreign = await service.invite('other', '/other', { mode: 'uncommitted' }, source([]));
    expect(foreign.reviewId).not.toBe(started.reviewId);
    await service.close(started.reviewId, started.reviewerToken, { verdict: 'approved' });
    const first = await service.invite('repo', '/repo', { mode: 'uncommitted' }, source([]));
    const second = await service.invite('repo', '/repo', { mode: 'uncommitted' }, source([]));
    expect(second.reviewId).not.toBe(first.reviewId);
    await expect(service.claim(first.reviewId, codeOf(first.invitation), '/repo')).resolves.toMatchObject({ reviewId: first.reviewId });
    await expect(service.invite('repo', '/repo', { mode: 'uncommitted' }, source([]))).rejects.toMatchObject({ kind: 'conflict' });
    await expect(service.claim(second.reviewId, codeOf(second.invitation), '/repo')).resolves.toMatchObject({ reviewId: second.reviewId });
  });
});

describe('claiming an invitation', () => {
  it('swaps the invitation for a working agent token and deletes the invitation', async () => {
    const setup = harness();
    const service = setup.create();
    const { reviewId, reviewerToken, invitation } = await service.invite('repo', '/repo', { mode: 'uncommitted' }, source([]));
    const claimed = await service.claim(reviewId, codeOf(invitation), '/repo');
    expect(claimed).toEqual({
      reviewId, agentToken: 'token-4', repoId: 'repo', repoPath: '/repo', target: { mode: 'uncommitted' }, branch: 'feature',
    });
    const stored = setup.data.get(reviewId)!;
    expect(stored).not.toHaveProperty('invitationDigest');
    expect(stored.agentDigest).toBe(digestOf('token-4'));
    await expect(service.status(reviewId, claimed.agentToken)).resolves.toMatchObject({ reviewId, closed: false });
    await expect(service.wait(reviewId, 'token-3', new AbortController().signal)).rejects.toMatchObject({ kind: 'forbidden' });
    expect(await service.inspect(reviewId, reviewerToken)).toMatchObject({ awaitingAgent: false });
    await expect(service.closeByAgent(reviewId, claimed.agentToken, {})).resolves.toMatchObject({
      closure: { by: 'agent', verdict: null },
    });
  });

  it('refuses a wrong, used or cancelled invitation and an unknown review alike, and another checkout only to the holder', async () => {
    const setup = harness();
    const service = setup.create();
    const { reviewId, reviewerToken, invitation } = await service.invite('repo', '/repo', { mode: 'uncommitted' }, source([]));
    const code = codeOf(invitation);
    const refused = { kind: 'forbidden', message: 'Invalid or used invitation' };
    await expect(service.claim(reviewId, `${code.slice(0, -1)}x`, '/repo')).rejects.toMatchObject(refused);
    await expect(service.claim(reviewId, '', '/repo')).rejects.toMatchObject(refused);
    await expect(service.claim(ids(1)[0], code, '/repo')).rejects.toMatchObject(refused);
    await expect(service.claim(reviewId, code, '/elsewhere')).rejects.toMatchObject({
      kind: 'conflict', message: 'This invitation is for /repo; run the command in that checkout',
    });
    expect(setup.data.get(reviewId)?.invitationDigest).toBe(digestOf(code));
    await service.claim(reviewId, code, '/repo');
    await expect(service.claim(reviewId, code, '/repo')).rejects.toMatchObject(refused);
    expect(await service.inspect(reviewId, reviewerToken)).toMatchObject({ awaitingAgent: false });

    const cancelled = await service.invite('other', '/other', { mode: 'uncommitted' }, source([]));
    await service.close(cancelled.reviewId, cancelled.reviewerToken, { verdict: 'dismissed', note: 'Cancelled before an agent joined.' });
    expect(setup.data.get(cancelled.reviewId)).not.toHaveProperty('invitationDigest');
    expect(await service.inspect(cancelled.reviewId, cancelled.reviewerToken)).toMatchObject({
      closed: true, awaitingAgent: false, closure: { by: 'reviewer', verdict: 'dismissed', note: 'Cancelled before an agent joined.' },
    });
    await expect(service.claim(cancelled.reviewId, codeOf(cancelled.invitation), '/other')).rejects.toMatchObject(refused);
  });

  it('refuses a closed review that still holds its invitation, after checking the code', async () => {
    const setup = harness();
    const service = setup.create();
    const { reviewId, invitation } = await service.invite('repo', '/repo', { mode: 'uncommitted' }, source([]));
    setup.data.get(reviewId)!.closure = { by: 'reviewer', verdict: 'dismissed', note: null, at };
    await expect(service.claim(reviewId, 'wrong', '/repo')).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(service.claim(reviewId, codeOf(invitation), '/repo')).rejects.toMatchObject({ kind: 'conflict', message: 'Review is closed' });
  });

  it('compares the whole digest: a longer or shorter one with the same start is refused', () => {
    const review = { repoPath: '/repo', closure: null, invitationDigest: 'abc' } as unknown as ReviewSession;
    for (const presented of ['abcd', 'ab', 'abd', 'xbc']) {
      expect(() => claimInvitation(review, presented, '/repo', 'agent')).toThrow('Invalid or used invitation');
    }
    claimInvitation(review, 'abc', '/repo', 'agent');
    expect(review).toStrictEqual({ repoPath: '/repo', closure: null, agentDigest: 'agent' });
  });

  it('lets exactly one of two concurrent claims of the same invitation win', async () => {
    const setup = harness();
    const service = setup.create();
    const { reviewId, invitation } = await service.invite('repo', '/repo', { mode: 'uncommitted' }, source([]));
    const results = await Promise.allSettled([
      service.claim(reviewId, codeOf(invitation), '/repo'), service.claim(reviewId, codeOf(invitation), '/repo'),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toMatchObject([{ reason: { kind: 'forbidden' } }]);
  });

  it('queues a batch sent before the claim for the agent\'s first wait, with the carried comments', async () => {
    const setup = harness();
    const service = setup.create();
    const { reviewId, reviewerToken, invitation } = await service.invite('repo', '/repo', { mode: 'uncommitted' }, source([
      comment('a', { text: 'Rename this' }),
    ]));
    const [carried] = setup.data.get(reviewId)!.comments;
    const { batchId } = await service.send(reviewId, reviewerToken, [carried.id]);
    const { agentToken } = await service.claim(reviewId, codeOf(invitation), '/repo');
    expect(await service.wait(reviewId, agentToken, new AbortController().signal)).toMatchObject({
      kind: 'batch', reviewId, batch: { id: batchId, comments: [{ id: carried.id, text: 'Rename this' }] },
    });
  });
});
