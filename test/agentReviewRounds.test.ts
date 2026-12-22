import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAgentReviews } from '../src/application/agent-review';
import {
  isReplyOutcome, isVerdict, MAX_TEXT_LENGTH, optionalText, reviewRounds, sortedReplies, VERDICTS,
  type ReviewSession,
} from '../src/domain/agent-review';
import { REPLY_OUTCOMES, type Comment, type CompareTarget, type FileDiff } from '../src/domain/types';

it('knows exactly three reply outcomes and three verdicts', () => {
  expect(REPLY_OUTCOMES).toEqual(['fixed', 'wont-fix', 'question']);
  expect(VERDICTS).toEqual(['approved', 'approved-commit', 'dismissed']);
  for (const outcome of REPLY_OUTCOMES) expect(isReplyOutcome(outcome)).toBe(true);
  for (const verdict of VERDICTS) expect(isVerdict(verdict)).toBe(true);
  for (const value of ['', 'Fixed', 'wontfix', 'answered', 'approved', null, undefined, 1, ['fixed']]) {
    expect(isReplyOutcome(value)).toBe(false);
  }
  for (const value of ['', 'Approved', 'approve', 'fixed', null, undefined, 0, ['approved']]) {
    expect(isVerdict(value)).toBe(false);
  }
  expect(MAX_TEXT_LENGTH).toBe(4000);
});

describe('optionalText', () => {
  it.each([
    ['nothing', undefined, null],
    ['empty text', '', null],
    ['blank text', '  \n\t', null],
    ['padded text', '  Renamed the helper.\n', 'Renamed the helper.'],
    ['4000 characters', 'x'.repeat(4000), 'x'.repeat(4000)],
    ['4000 characters once trimmed', ` ${'y'.repeat(4000)} `, 'y'.repeat(4000)],
  ])('maps %s', (_name, value, expected) => {
    expect(optionalText(value, 'Summary')).toBe(expected);
  });

  it('refuses text over the limit, naming the field', () => {
    expect(() => optionalText('x'.repeat(4001), 'Summary')).toThrow(expect.objectContaining({
      kind: 'invalid', message: 'Summary must be at most 4000 characters',
    }));
    expect(() => optionalText(`${'x'.repeat(4000)}y`, 'Note')).toThrow(expect.objectContaining({
      kind: 'invalid', message: 'Note must be at most 4000 characters',
    }));
  });
});

describe('sortedReplies', () => {
  it('sorts by thread and keeps an outcome only when there is one', () => {
    const sorted = sortedReplies([
      { commentId: 'b', text: 'B', outcome: 'question' },
      { commentId: 'a', text: 'A' },
      { commentId: 'c', text: 'C', outcome: undefined },
    ]);
    expect(sorted).toStrictEqual([
      { commentId: 'a', text: 'A' },
      { commentId: 'b', text: 'B', outcome: 'question' },
      { commentId: 'c', text: 'C' },
    ]);
    expect(Object.keys(sorted[2])).toEqual(['commentId', 'text']);
  });
});

function harness() {
  const data = new Map<string, ReviewSession>();
  let token = 0;
  let identity = 999;
  const capture = vi.fn(async (_path: string, _target: CompareTarget) => ({
    patch: 'patch', branch: 'feature', files: [] as FileDiff[], commits: { base: 'b'.repeat(40), tip: 'a'.repeat(40) },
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
  return { service, capture, load, save, data };
}

/** A review with one batch of four threads out. */
async function batchOfFour() {
  const setup = harness();
  const { service } = setup;
  const joined = await service.join('repo', '/repo');
  const { reviewId, reviewerToken } = joined;
  const comments = [];
  for (const text of ['One', 'Two', 'Three', 'Four']) comments.push(await service.addComment(reviewId, reviewerToken, { scope: 'overall', text }));
  const sent = await service.send(reviewId, reviewerToken, comments.map(comment => comment.id));
  return { ...setup, ...joined, comments, sent };
}

describe('reply outcomes and round summaries', () => {
  it('publishes each outcome on its reply and answers every unchanged thread whatever the outcome', async () => {
    const { service, data, reviewId, reviewerToken, agentToken, comments: [one, two, three, four], sent } = await batchOfFour();
    await service.submit(reviewId, agentToken, sent.batchId, {
      replies: [
        { commentId: one.id, text: 'Renamed', outcome: 'fixed' },
        { commentId: two.id, text: 'Kept on purpose', outcome: 'wont-fix' },
        { commentId: three.id, text: 'Which name?', outcome: 'question' },
        { commentId: four.id, text: 'It is the API' },
      ],
      summary: '  Renamed the helper.  ',
    });
    const stored = data.get(reviewId)!;
    expect(stored.comments.map(comment => comment.status)).toEqual(['answered', 'answered', 'answered', 'answered']);
    const outcomes = Object.fromEntries(stored.replies.map(reply => [reply.commentId, reply.outcome]));
    expect(outcomes).toEqual({ [one.id]: 'fixed', [two.id]: 'wont-fix', [three.id]: 'question', [four.id]: undefined });
    expect(stored.replies.find(reply => reply.commentId === four.id)).not.toHaveProperty('outcome');
    expect(stored.batches[0].submission?.summary).toBe('Renamed the helper.');
    const inspected = await service.inspect(reviewId, reviewerToken);
    expect(inspected.replies.find(reply => reply.commentId === one.id)).toMatchObject({ outcome: 'fixed', text: 'Renamed' });
    expect(inspected.rounds).toEqual([{
      batchId: sent.batchId, number: 1, sentRevisionId: sent.revisionId,
      submittedRevisionId: stored.batches[0].submission!.revisionId, summary: 'Renamed the helper.',
      sentAt: '2026-01-01T00:00:00.000Z', answeredAt: '2026-01-01T00:00:00.000Z', replies: 4, checks: [], comparable: false,
    }]);
  });

  it('leaves a thread edited since the batch as it was, whatever the outcome', async () => {
    const { service, data, reviewId, reviewerToken, agentToken, comments: [one, two], sent } = await batchOfFour();
    await service.changeComments(reviewId, reviewerToken, [one.id], { type: 'edit', text: 'One, edited' });
    await service.changeComments(reviewId, reviewerToken, [two.id], { type: 'resolve' });
    await service.submit(reviewId, agentToken, sent.batchId, {
      replies: [{ commentId: one.id, text: 'Done', outcome: 'fixed' }, { commentId: two.id, text: 'Why?', outcome: 'question' }],
    });
    const [first, second] = data.get(reviewId)!.comments;
    expect(first.status).toBe('sent');
    expect(second.status).toBe('resolved');
    expect(data.get(reviewId)!.batches[0].submission).not.toHaveProperty('summary');
  });

  it('refuses an unknown outcome or a summary over the limit before capturing', async () => {
    const { service, capture, save, data, reviewId, agentToken, comments: [one], sent } = await batchOfFour();
    capture.mockClear();
    save.mockClear();
    await expect(service.submit(reviewId, agentToken, sent.batchId, {
      replies: [{ commentId: one.id, text: 'Done', outcome: 'done' as never }],
    })).rejects.toMatchObject({ kind: 'invalid', message: 'outcome must be fixed, wont-fix or question' });
    await expect(service.submit(reviewId, agentToken, sent.batchId, {
      replies: [{ commentId: one.id, text: 'Done', outcome: 'fixed' }], summary: 'x'.repeat(4001),
    })).rejects.toMatchObject({ kind: 'invalid', message: 'Summary must be at most 4000 characters' });
    expect(capture).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(data.get(reviewId)!.batches[0].submission).toBeUndefined();
  });

  it('treats a blank summary as none and accepts one of exactly 4000 characters', async () => {
    const blank = await batchOfFour();
    await blank.service.submit(blank.reviewId, blank.agentToken, blank.sent.batchId, { replies: [], summary: '   ' });
    expect(blank.data.get(blank.reviewId)!.batches[0].submission).not.toHaveProperty('summary');
    expect((await blank.service.inspect(blank.reviewId, blank.reviewerToken)).rounds[0].summary).toBeNull();

    const full = await batchOfFour();
    await full.service.submit(full.reviewId, full.agentToken, full.sent.batchId, { replies: [], summary: 'z'.repeat(4000) });
    expect(full.data.get(full.reviewId)!.batches[0].submission?.summary).toBe('z'.repeat(4000));
  });

  it('replays an identical submission and refuses one that differs only in an outcome or the summary', async () => {
    const { service, capture, reviewId, agentToken, comments: [one, two], sent } = await batchOfFour();
    const input = {
      replies: [{ commentId: two.id, text: 'Kept', outcome: 'wont-fix' as const }, { commentId: one.id, text: 'Renamed', outcome: 'fixed' as const }],
      summary: 'Round one.',
    };
    const submitted = await service.submit(reviewId, agentToken, sent.batchId, input);
    const captures = capture.mock.calls.length;
    expect(await service.submit(reviewId, agentToken, sent.batchId, {
      replies: [...input.replies].reverse(), summary: ' Round one. ',
    })).toEqual(submitted);
    await expect(service.submit(reviewId, agentToken, sent.batchId, {
      ...input, replies: [{ ...input.replies[0], outcome: 'question' }, input.replies[1]],
    })).rejects.toMatchObject({ kind: 'conflict', message: 'This batch already has a different submission' });
    await expect(service.submit(reviewId, agentToken, sent.batchId, {
      replies: [input.replies[0], { commentId: one.id, text: 'Renamed' }], summary: input.summary,
    })).rejects.toMatchObject({ kind: 'conflict' });
    await expect(service.submit(reviewId, agentToken, sent.batchId, { replies: input.replies, summary: 'Another' }))
      .rejects.toMatchObject({ kind: 'conflict' });
    await expect(service.submit(reviewId, agentToken, sent.batchId, { replies: input.replies }))
      .rejects.toMatchObject({ kind: 'conflict' });
    expect(capture).toHaveBeenCalledTimes(captures);
  });

  it('replays a submission in the old shape, without outcomes or summary', async () => {
    const { service, reviewId, agentToken, comments: [one], sent } = await batchOfFour();
    const submitted = await service.submit(reviewId, agentToken, sent.batchId, { replies: [{ commentId: one.id, text: 'Done' }] });
    expect(await service.submit(reviewId, agentToken, sent.batchId, { replies: [{ commentId: one.id, text: 'Done' }] })).toEqual(submitted);
    await expect(service.submit(reviewId, agentToken, sent.batchId, { replies: [{ commentId: one.id, text: 'Done' }], summary: 'Late' }))
      .rejects.toMatchObject({ kind: 'conflict' });
  });

  it('numbers the rounds from one, in batch order, with the active one not yet submitted', async () => {
    const { service, reviewId, reviewerToken, agentToken, comments: [one], sent } = await batchOfFour();
    expect((await service.inspect(reviewId, reviewerToken)).rounds).toEqual([
      { batchId: sent.batchId, number: 1, sentRevisionId: sent.revisionId, submittedRevisionId: null, summary: null, sentAt: '2026-01-01T00:00:00.000Z', answeredAt: null, replies: 0, checks: [], comparable: false },
    ]);
    const first = await service.submit(reviewId, agentToken, sent.batchId, { replies: [{ commentId: one.id, text: 'Done', outcome: 'fixed' }] });
    const next = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'More' });
    const second = await service.send(reviewId, reviewerToken, [next.id]);
    expect((await service.inspect(reviewId, reviewerToken)).rounds).toEqual([
      { batchId: sent.batchId, number: 1, sentRevisionId: sent.revisionId, submittedRevisionId: first.revisionId, summary: null, sentAt: '2026-01-01T00:00:00.000Z', answeredAt: '2026-01-01T00:00:00.000Z', replies: 1, checks: [], comparable: false },
      { batchId: second.batchId, number: 2, sentRevisionId: second.revisionId, submittedRevisionId: null, summary: null, sentAt: '2026-01-01T00:00:00.000Z', answeredAt: null, replies: 0, checks: [], comparable: false },
    ]);
  });

  it('gives no rounds before the first batch', async () => {
    const { service } = harness();
    const { reviewId, reviewerToken } = await service.join('repo', '/repo');
    expect((await service.inspect(reviewId, reviewerToken)).rounds).toEqual([]);
    expect(reviewRounds({ batches: [] } as unknown as ReviewSession)).toEqual([]);
  });

  it('carries the outcome of an earlier answer in the thread of the next round', async () => {
    const { service, reviewId, reviewerToken, agentToken, comments: [one, two], sent } = await batchOfFour();
    await service.submit(reviewId, agentToken, sent.batchId, {
      replies: [{ commentId: one.id, text: 'Which one?', outcome: 'question' }, { commentId: two.id, text: 'Done' }],
    });
    const firstReply = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'The first one', parentId: one.id });
    const secondReply = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Thanks', parentId: two.id });
    await service.send(reviewId, reviewerToken, [firstReply.id, secondReply.id]);
    const delivered = await service.wait(reviewId, agentToken, new AbortController().signal);
    expect(delivered.kind).toBe('batch');
    const comments = delivered.kind === 'batch' ? delivered.batch.comments : [];
    expect(comments.find(comment => comment.id === firstReply.id)?.thread).toStrictEqual([
      { author: 'reviewer', text: 'One' },
      { author: 'agent', text: 'Which one?', outcome: 'question' },
    ]);
    const plain = comments.find(comment => comment.id === secondReply.id)?.thread;
    expect(plain).toStrictEqual([{ author: 'reviewer', text: 'Two' }, { author: 'agent', text: 'Done' }]);
    expect(Object.keys(plain![1])).toEqual(['author', 'text']);
  });
});

describe('closing a review with a verdict', () => {
  it('requires a verdict from the reviewer and stores it with the note and the time', async () => {
    const { service, save, data, reviewId, reviewerToken } = await batchOfFour();
    save.mockClear();
    for (const verdict of [undefined, '', 'lgtm', 'Approved', null]) {
      await expect(service.close(reviewId, reviewerToken, { verdict } as never)).rejects.toMatchObject({
        kind: 'invalid', message: 'verdict must be approved, approved-commit or dismissed',
      });
    }
    await expect(service.close(reviewId, reviewerToken, { verdict: 'approved', note: 'n'.repeat(4001) })).rejects.toMatchObject({
      kind: 'invalid', message: 'Note must be at most 4000 characters',
    });
    expect(save).not.toHaveBeenCalled();
    expect(data.get(reviewId)!.closure).toBeNull();
    const closure = { by: 'reviewer', verdict: 'approved-commit', note: 'Squash before pushing', at: '2026-01-01T00:00:00.000Z' };
    expect(await service.close(reviewId, reviewerToken, { verdict: 'approved-commit', note: '  Squash before pushing\n' }))
      .toEqual({ closed: true, closure });
    expect(data.get(reviewId)!.closure).toEqual(closure);
  });

  it.each(['approved', 'approved-commit', 'dismissed'] as const)('wakes a waiting agent with the verdict %s', async (verdict) => {
    const { service, reviewId, reviewerToken, agentToken, sent } = await batchOfFour();
    await service.submit(reviewId, agentToken, sent.batchId, { replies: [] });
    const waiting = service.wait(reviewId, agentToken, new AbortController().signal);
    await new Promise(resolve => setTimeout(resolve, 5));
    await service.close(reviewId, reviewerToken, { verdict, note: '' });
    await expect(waiting).resolves.toStrictEqual({ kind: 'closed', reviewId, closedBy: 'reviewer', verdict, note: null });
  });

  it('keeps the first closure against a later one and refuses every write after it', async () => {
    const { service, save, data, reviewId, reviewerToken, agentToken, comments: [one], sent } = await batchOfFour();
    const submitted = await service.submit(reviewId, agentToken, sent.batchId, { replies: [{ commentId: one.id, text: 'Done', outcome: 'fixed' }], summary: 'Done.' });
    const { closure } = await service.close(reviewId, reviewerToken, { verdict: 'approved', note: 'Thanks' });
    save.mockClear();
    expect(await service.close(reviewId, reviewerToken, { verdict: 'dismissed', note: 'No' })).toEqual({ closed: true, closure });
    expect(save).not.toHaveBeenCalled();
    expect(data.get(reviewId)!.closure).toEqual({ by: 'reviewer', verdict: 'approved', note: 'Thanks', at: '2026-01-01T00:00:00.000Z' });
    for (const write of [
      () => service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Late' }),
      () => service.changeComments(reviewId, reviewerToken, [one.id], { type: 'reopen' }),
      () => service.setViewed(reviewId, reviewerToken, 'a.txt', 'hash'),
      () => service.send(reviewId, reviewerToken, [one.id]),
      () => service.setTarget(reviewId, reviewerToken, { mode: 'branch', base: 'main' }),
    ]) {
      await expect(write()).rejects.toMatchObject({ kind: 'conflict', message: 'Review is closed' });
    }
    expect(await service.submit(reviewId, agentToken, sent.batchId, { replies: [{ commentId: one.id, text: 'Done', outcome: 'fixed' }], summary: 'Done.' }))
      .toEqual(submitted);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('closing a review from the agent side', () => {
  it('records an agent closure without a verdict, even with a batch out, and wakes the wait', async () => {
    const { service, data, reviewId, reviewerToken, agentToken } = await batchOfFour();
    await expect(service.closeByAgent(reviewId, reviewerToken, {})).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(service.closeByAgent(reviewId, agentToken, { note: 'n'.repeat(4001) })).rejects.toMatchObject({
      kind: 'invalid', message: 'Note must be at most 4000 characters',
    });
    expect(data.get(reviewId)!.closure).toBeNull();
    const closure = { by: 'agent', verdict: null, note: 'The user asked me to stop.', at: '2026-01-01T00:00:00.000Z' };
    expect(await service.closeByAgent(reviewId, agentToken, { note: ' The user asked me to stop. ' })).toEqual({ closed: true, closure });
    expect(data.get(reviewId)!.closure).toEqual(closure);
    expect(await service.inspect(reviewId, reviewerToken)).toMatchObject({ closed: true, closure, activeBatchId: expect.any(String) });
    await expect(service.wait(reviewId, agentToken, new AbortController().signal)).resolves.toStrictEqual({
      kind: 'closed', reviewId, closedBy: 'agent', verdict: null, note: 'The user asked me to stop.',
    });
  });

  it('wakes a wait in progress', async () => {
    const { service, reviewId, agentToken, sent } = await batchOfFour();
    await service.submit(reviewId, agentToken, sent.batchId, { replies: [] });
    const waiting = service.wait(reviewId, agentToken, new AbortController().signal);
    await new Promise(resolve => setTimeout(resolve, 5));
    await service.closeByAgent(reviewId, agentToken, {});
    await expect(waiting).resolves.toStrictEqual({ kind: 'closed', reviewId, closedBy: 'agent', verdict: null, note: null });
  });

  it('never records a verdict, whatever the agent sends', async () => {
    const { service, data, reviewId, agentToken } = await batchOfFour();
    const { closure } = await service.closeByAgent(reviewId, agentToken, { verdict: 'approved', note: undefined } as never);
    expect(closure).toEqual({ by: 'agent', verdict: null, note: null, at: '2026-01-01T00:00:00.000Z' });
    expect(data.get(reviewId)!.closure?.verdict).toBeNull();
  });

  it('keeps the first closure, whichever side closed first', async () => {
    const agentFirst = await batchOfFour();
    const { closure } = await agentFirst.service.closeByAgent(agentFirst.reviewId, agentFirst.agentToken, {});
    agentFirst.save.mockClear();
    expect(await agentFirst.service.close(agentFirst.reviewId, agentFirst.reviewerToken, { verdict: 'approved', note: 'Late' }))
      .toEqual({ closed: true, closure });
    expect(agentFirst.save).not.toHaveBeenCalled();
    await expect(agentFirst.service.addComment(agentFirst.reviewId, agentFirst.reviewerToken, { scope: 'overall', text: 'Late' }))
      .rejects.toMatchObject({ kind: 'conflict', message: 'Review is closed' });
    await expect(agentFirst.service.submit(agentFirst.reviewId, agentFirst.agentToken, agentFirst.sent.batchId, { replies: [] }))
      .rejects.toMatchObject({ kind: 'conflict', message: 'Review is closed' });

    const reviewerFirst = await batchOfFour();
    const closed = await reviewerFirst.service.close(reviewerFirst.reviewId, reviewerFirst.reviewerToken, { verdict: 'dismissed' });
    reviewerFirst.save.mockClear();
    expect(await reviewerFirst.service.closeByAgent(reviewerFirst.reviewId, reviewerFirst.agentToken, { note: 'Stop' })).toEqual(closed);
    expect(reviewerFirst.save).not.toHaveBeenCalled();
    expect(await reviewerFirst.service.wait(reviewerFirst.reviewId, reviewerFirst.agentToken, new AbortController().signal)).toEqual({
      kind: 'closed', reviewId: reviewerFirst.reviewId, closedBy: 'reviewer', verdict: 'dismissed', note: null,
    });
  });
});
