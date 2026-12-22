import { createHash } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createAgentReviews } from '../src/application/agent-review';
import type { Commits, ReviewSession } from '../src/domain/agent-review';
import type { Comment, CompareTarget, FileDiff } from '../src/domain/types';

type Capture = { patch: string; branch: string; files: FileDiff[]; commits: Commits };

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function harness({ waitMs = 1_000 }: { waitMs?: number | null } = {}) {
  const data = new Map<string, ReviewSession>();
  let token = 0;
  let identity = 999;
  let patch = 'initial patch';
  let commits: Commits = { base: 'a'.repeat(40), tip: 'a'.repeat(40) };
  const capture = vi.fn(async (_path: string, _target: CompareTarget): Promise<Capture> => ({
    patch, branch: 'main', files: [], commits,
  }));
  const reanchor = vi.fn((comment: Comment, _files: FileDiff[]) => comment);
  const load = vi.fn(async (id: string) => structuredClone(data.get(id)));
  const save = vi.fn(async (review: ReviewSession) => { data.set(review.id, structuredClone(review)); });
  const create = (pendingTransactions = new Map<string, Promise<unknown>>()) => createAgentReviews({
    pendingTransactions,
    storage: { load, save, list: async () => [], summaries: async () => [] },
    notesEnabled: () => false,
    snapshotTree: async () => null,
    compareTrees: async () => [],
    capture,
    reanchor,
    newId: () => `00000000-0000-4000-8000-${String(identity--).padStart(12, '0')}`,
    issueToken: () => `token-${++token}`,
    digest: value => createHash('sha256').update(value).digest('hex'),
    now: () => '2026-01-01T00:00:00.000Z',
    waitMs: waitMs ?? undefined,
  });
  return {
    create, capture, reanchor, load, save, data,
    setPatch(next: string) { patch = next; },
    setCommits(next: Commits) { commits = next; },
  };
}

it('replays one immutable batch across restart and an identical submission without recapturing Git', async () => {
  const setup = harness();
  const first = setup.create();
  const { reviewId, reviewerToken, agentToken } = await first.join('repo', '/repo');
  expect(setup.capture).toHaveBeenCalledExactlyOnceWith('/repo', { mode: 'uncommitted' });
  expect(await first.inspect(reviewId, reviewerToken)).toEqual({
    id: reviewId, repoId: 'repo', closed: false, closure: null, target: { mode: 'uncommitted' },
    activeBatchId: null, agentConnected: false, awaitingAgent: false,
    revisions: [{ id: expect.any(String), branch: 'main', capturedAt: '2026-01-01T00:00:00.000Z' }], replies: [], rounds: [],
  });
  const liveAbort = new AbortController();
  const liveWait = first.wait(reviewId, agentToken, liveAbort.signal);
  await new Promise((r) => setTimeout(r, 10));
  expect((await first.inspect(reviewId, reviewerToken)).agentConnected).toBe(true);
  liveAbort.abort();
  await liveWait;
  expect((await first.inspect(reviewId, reviewerToken)).agentConnected).toBe(true);
  const a = await first.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Improve the copy' });
  const b = await first.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Clarify the name' });
  setup.setPatch('reviewed patch');
  const publication = await first.send(reviewId, reviewerToken, [a.id, b.id]);
  expect(await first.send(reviewId, reviewerToken, [b.id, a.id, b.id])).toEqual(publication);
  expect(await first.send(reviewId, reviewerToken, [a.id, b.id])).toEqual(publication);
  await expect(first.send(reviewId, reviewerToken, [a.id])).rejects.toMatchObject({
    kind: 'conflict', message: 'The agent must submit the current batch before another can be sent',
  });
  expect(setup.capture).toHaveBeenCalledTimes(2);
  setup.setPatch('new checkout');
  const restarted = setup.create();
  const lifetime = new AbortController();
  const expected = { kind: 'batch', reviewId, batch: { id: publication.batchId, revisionId: publication.revisionId, comments: [a, b] } };
  expect(await restarted.wait(reviewId, agentToken, lifetime.signal)).toEqual(expected);
  setup.save.mockClear();
  expect(await restarted.wait(reviewId, agentToken, lifetime.signal)).toEqual(expected);
  expect(setup.save).not.toHaveBeenCalled();
  expect(setup.data.get(reviewId)?.batches[0].delivered).toBe(true);
  await restarted.changeComments(reviewId, reviewerToken, [b.id], { type: 'reopen' });
  await restarted.changeComments(reviewId, reviewerToken, [b.id], { type: 'edit', text: 'New draft' });
  const replies = [{ commentId: a.id, text: 'Updated' }, { commentId: b.id, text: 'Renamed' }];
  const submitted = await restarted.submit(reviewId, agentToken, publication.batchId, { replies });
  expect(submitted).toEqual({
    kind: 'submitted', reviewId, batchId: publication.batchId, revisionId: expect.any(String),
  });
  const replay = await setup.create().submit(reviewId, agentToken, publication.batchId, { replies: [...replies].reverse() });
  expect(replay).toEqual(submitted);
  expect(setup.capture).toHaveBeenCalledTimes(3);
  await expect(restarted.submit(reviewId, agentToken, publication.batchId, { replies: [] })).rejects.toMatchObject({ kind: 'conflict' });
  expect((await restarted.snapshot(reviewId, reviewerToken)).comments).toEqual([
    { ...a, status: 'answered' }, { ...b, status: 'open', text: 'New draft' },
  ]);
  expect(setup.data.get(reviewId)?.revisions.map(item => item.patch)).toEqual(['initial patch', 'reviewed patch', 'new checkout']);
  expect(setup.data.get(reviewId)?.revisions.map(({ target, commits }) => ({ target, commits }))).toEqual(Array(3).fill({
    target: { mode: 'uncommitted' }, commits: { base: 'a'.repeat(40), tip: 'a'.repeat(40) },
  }));
  expect(setup.capture.mock.calls.map(([, target]) => target)).toEqual(Array(4).fill({ mode: 'uncommitted' }));
  expect((await restarted.inspect(reviewId, reviewerToken)).replies).toEqual(expect.arrayContaining(replies.map(reply => expect.objectContaining({
    ...reply, author: 'agent', batchId: publication.batchId, revisionId: submitted.revisionId,
  }))));
});

it('publishes feedback only after a durable transaction', async () => {
  const setup = harness();
  const service = setup.create();
  const { reviewId, reviewerToken, agentToken } = await service.join('repo', '/repo');
  await expect(service.wait(reviewId, reviewerToken, new AbortController().signal)).rejects.toMatchObject({ kind: 'forbidden' });
  const comment = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Keep this' });
  const baseline = setup.load.mock.calls.length;
  const resumed = service.wait(reviewId, agentToken, new AbortController().signal);
  await vi.waitFor(() => expect(setup.load.mock.calls.length).toBeGreaterThan(baseline + 1));
  setup.save.mockRejectedValueOnce(new Error('disk unavailable'));
  await expect(service.send(reviewId, reviewerToken, [comment.id])).rejects.toThrow('disk unavailable');
  expect(await service.inspect(reviewId, reviewerToken)).toMatchObject({ activeBatchId: null });
  const sent = await service.send(reviewId, reviewerToken, [comment.id]);
  await expect(resumed).resolves.toMatchObject({ kind: 'batch', batch: { id: sent.batchId, comments: [comment] } });
});

it('rejects cross-review credentials and replies, then closes a resumed wait', async () => {
  const setup = harness();
  const service = setup.create();
  const a = await service.join('same-repo', '/repo');
  const b = await service.join('same-repo', '/repo');
  const thread = await service.addComment(a.reviewId, a.reviewerToken, { scope: 'overall', text: 'A' });
  const other = await service.addComment(b.reviewId, b.reviewerToken, { scope: 'overall', text: 'B' });
  const first = await service.send(a.reviewId, a.reviewerToken, [thread.id]);
  const second = await service.send(b.reviewId, b.reviewerToken, [other.id]);

  await expect(service.submit(a.reviewId, b.agentToken, first.batchId, { replies: [] })).rejects.toMatchObject({ kind: 'forbidden' });
  await expect(service.submit(a.reviewId, a.agentToken, second.batchId, { replies: [] })).rejects.toMatchObject({
    kind: 'missing', message: 'Unknown batch',
  });
  await expect(service.submit(a.reviewId, a.agentToken, first.batchId, { replies: [{ commentId: other.id, text: 'wrong thread' }] }))
    .rejects.toMatchObject({ kind: 'invalid' });
  await expect(service.submit(a.reviewId, a.agentToken, first.batchId, { replies: [
    { commentId: thread.id, text: 'one' }, { commentId: thread.id, text: 'two' },
  ] })).rejects.toMatchObject({ kind: 'invalid' });
  await expect(service.close(a.reviewId, a.agentToken, { verdict: 'approved' })).rejects.toMatchObject({ kind: 'forbidden' });
  await service.submit(a.reviewId, a.agentToken, first.batchId, { replies: [] });
  expect((await service.snapshot(a.reviewId, a.reviewerToken)).comments).toEqual([{ ...thread, status: 'sent' }]);
  expect((await service.inspect(b.reviewId, b.reviewerToken)).activeBatchId).toBe(second.batchId);

  const baseline = setup.load.mock.calls.length;
  const waiting = service.wait(a.reviewId, a.agentToken, new AbortController().signal);
  await vi.waitFor(() => expect(setup.load.mock.calls.length).toBeGreaterThan(baseline + 1));
  const closure = { by: 'reviewer', verdict: 'approved', note: null, at: '2026-01-01T00:00:00.000Z' };
  expect(await service.close(a.reviewId, a.reviewerToken, { verdict: 'approved' })).toEqual({ closed: true, closure });
  await expect(waiting).resolves.toEqual({ kind: 'closed', reviewId: a.reviewId, closedBy: 'reviewer', verdict: 'approved', note: null });
  expect(setup.data.get(a.reviewId)?.closure).toEqual(closure);
  expect(await service.inspect(a.reviewId, a.reviewerToken)).toMatchObject({ closed: true, closure });
  expect(await service.status(a.reviewId, a.agentToken)).toMatchObject({ closed: true });
  setup.save.mockClear();
  expect(await service.close(a.reviewId, a.reviewerToken, { verdict: 'dismissed', note: 'Later' })).toEqual({ closed: true, closure });
  expect(setup.save).not.toHaveBeenCalled();
  expect(setup.data.get(a.reviewId)?.closure).toEqual(closure);
  await expect(service.addComment(a.reviewId, a.reviewerToken, { scope: 'overall', text: 'late' }))
    .rejects.toMatchObject({ kind: 'conflict' });
});

it('records a late reply without marking an edited sent thread answered', async () => {
  const setup = harness();
  const service = setup.create();
  const { reviewId, reviewerToken, agentToken } = await service.join('repo', '/repo');
  const thread = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Original question' });
  const sent = await service.send(reviewId, reviewerToken, [thread.id]);
  const edited = { ...thread, status: 'sent', text: 'Updated question' };
  expect(await service.changeComments(reviewId, reviewerToken, [thread.id], { type: 'edit', text: edited.text }))
    .toEqual([edited]);

  expect(await service.wait(reviewId, agentToken, new AbortController().signal)).toEqual({
    kind: 'batch', reviewId, batch: { id: sent.batchId, revisionId: sent.revisionId, comments: [thread] },
  });
  const reply = { commentId: thread.id, text: 'Answer to the original question' };
  const submitted = await service.submit(reviewId, agentToken, sent.batchId, { replies: [reply] });

  expect((await service.inspect(reviewId, reviewerToken)).replies).toEqual([
    { ...reply, id: expect.any(String), author: 'agent', batchId: sent.batchId, revisionId: submitted.revisionId },
  ]);
  expect(
    (await service.snapshot(reviewId, reviewerToken)).comments,
    'A logged reply to an older version leaves the edited thread sent',
  ).toEqual([edited]);
});

it('reuses the published revision when retrying an identical submission', async () => {
  const setup = harness();
  const service = setup.create();
  const { reviewId, reviewerToken, agentToken } = await service.join('repo', '/repo');
  const thread = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Clarify the intent' });
  const { batchId } = await service.send(reviewId, reviewerToken, [thread.id]);
  const replies = [{ commentId: thread.id, text: 'Clarified' }];
  const published = await service.submit(reviewId, agentToken, batchId, { replies });
  const beforeRetry = await service.inspect(reviewId, reviewerToken);
  expect(beforeRetry.revisions).toHaveLength(3);
  expect(beforeRetry.revisions.at(-1)?.id).toBe(published.revisionId);

  const restarted = setup.create();
  const retried = await restarted.submit(reviewId, agentToken, batchId, { replies });
  const afterRetry = await restarted.inspect(reviewId, reviewerToken);
  expect(
    { submission: retried, revisions: afterRetry.revisions, replies: afterRetry.replies },
    'An identical submission returns the published revision without appending history',
  ).toEqual({ submission: published, revisions: beforeRetry.revisions, replies: beforeRetry.replies });
});

it('rejects absent credentials and access through another repository', async () => {
  const service = harness().create();
  const { reviewId, reviewerToken, agentToken } = await service.join('repo', '/repo');
  await expect(service.inspect('missing', reviewerToken)).rejects.toMatchObject({
    kind: 'missing', message: 'Unknown review',
  });
  await expect(service.inspect(reviewId, '')).rejects.toMatchObject({
    kind: 'forbidden', message: 'Invalid review credentials',
  });
  await expect(service.inspect(reviewId, agentToken)).rejects.toMatchObject({ kind: 'forbidden' });
  await expect(service.checkRepo(reviewId, reviewerToken, 'other')).rejects.toMatchObject({
    kind: 'missing', message: 'Review does not belong to this repository',
  });
  await expect(service.checkRepo(reviewId, reviewerToken, 'repo')).resolves.toBeUndefined();
});

it('keeps matching viewed hashes and persists the removal of stale markers', async () => {
  const setup = harness();
  const service = setup.create();
  const { reviewId, reviewerToken } = await service.join('repo', '/repo');
  const file: FileDiff = {
    path: 'kept.ts', hash: 'stable', status: 'modified', added: 1, removed: 1, hunks: [], collapsedByDefault: false,
  };
  await service.setViewed(reviewId, reviewerToken, file.path, file.hash);
  await service.setViewed(reviewId, reviewerToken, 'cleared.ts', 'prior');
  await service.setViewed(reviewId, reviewerToken, 'cleared.ts', null);
  await service.setViewed(reviewId, reviewerToken, 'stale.ts', 'prior');
  expect(setup.data.get(reviewId)?.viewed).toEqual({ 'kept.ts': 'stable', 'stale.ts': 'prior' });
  const files = [file, { ...file, path: 'stale.ts', hash: 'changed' }];
  setup.capture.mockResolvedValue({ files, branch: 'topic', patch: 'working patch', commits: { base: null, tip: null } });
  expect(await service.snapshot(reviewId, reviewerToken)).toEqual({
    files, branch: 'topic', viewed: { 'kept.ts': 'stable' }, comments: [], notes: [],
  });
  expect(setup.data.get(reviewId)?.viewed).toEqual({ 'kept.ts': 'stable' });
  setup.save.mockClear();
  expect((await service.snapshot(reviewId, reviewerToken)).viewed).toEqual({ 'kept.ts': 'stable' });
  expect(setup.save).not.toHaveBeenCalled();
});

it('leaves the batch unpublished when any selection is invalid', async () => {
  const setup = harness();
  const service = setup.create();
  const { reviewId, reviewerToken, agentToken } = await service.join('repo', '/repo');
  const open = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Open' });
  const resolved = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Resolved' });
  await service.changeComments(reviewId, reviewerToken, [resolved.id], { type: 'resolve' });
  for (const ids of [[], [open.id, resolved.id], [open.id, 'missing']]) {
    await expect(service.send(reviewId, reviewerToken, ids)).rejects.toMatchObject({
      kind: 'invalid', message: 'A batch must contain open comments from this review',
    });
  }
  expect(setup.capture).toHaveBeenCalledTimes(1);
  expect((await service.inspect(reviewId, reviewerToken)).activeBatchId).toBeNull();
  const batch = await service.send(reviewId, reviewerToken, [open.id]);
  await expect(service.submit(reviewId, agentToken, batch.batchId, { replies: [{ commentId: open.id, text: '  ' }] }))
    .rejects.toMatchObject({ kind: 'invalid', message: 'Replies must be nonempty and refer to distinct threads in the batch' });
  await service.close(reviewId, reviewerToken, { verdict: 'dismissed' });
  await expect(service.send(reviewId, reviewerToken, [open.id])).rejects.toMatchObject({
    kind: 'conflict', message: 'Review is closed',
  });
  await expect(service.submit(reviewId, agentToken, batch.batchId, { replies: [] })).rejects.toMatchObject({
    kind: 'conflict', message: 'Review is closed',
  });
});

it('does not change versions for no-op commands and deletes only the requested thread', async () => {
  const setup = harness();
  const service = setup.create();
  const { reviewId, reviewerToken, agentToken } = await service.join('repo', '/repo');
  const deleted = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Delete' });
  const kept = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Keep' });
  expect(await service.changeComments(reviewId, reviewerToken, ['missing', deleted.id], { type: 'delete' }))
    .toEqual([null, null]);
  expect(setup.data.get(reviewId)?.versions).toEqual({ [kept.id]: 1 });
  const { batchId } = await service.send(reviewId, reviewerToken, [kept.id]);
  expect(await service.changeComments(reviewId, reviewerToken, [kept.id], { type: 'edit', text: kept.text }))
    .toEqual([{ ...kept, status: 'sent' }]);
  await service.submit(reviewId, agentToken, batchId, { replies: [{ commentId: kept.id, text: 'Reply' }] });
  expect((await service.snapshot(reviewId, reviewerToken)).comments).toEqual([{ ...kept, status: 'answered' }]);
});

it('does not deliver a waiting batch to a client with an already aborted signal', async () => {
  const setup = harness();
  const service = setup.create();
  const { reviewId, reviewerToken, agentToken } = await service.join('repo', '/repo');
  const thread = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Awaiting delivery' });
  await service.send(reviewId, reviewerToken, [thread.id]);
  expect(await service.wait(reviewId, agentToken, AbortSignal.abort())).toEqual({ kind: 'pending' });
  expect(setup.data.get(reviewId)?.batches[0].delivered).toBe(false);
});

it('supersedes an earlier wait without delivering to it and releases an aborted wait before its deadline', async () => {
  vi.useFakeTimers();
  try {
    const setup = harness();
    const service = setup.create();
    const { reviewId, agentToken } = await service.join('repo', '/repo');
    const earlier = vi.fn();
    void service.wait(reviewId, agentToken, new AbortController().signal).then(earlier, earlier);
    await vi.advanceTimersByTimeAsync(0);
    const lifetime = new AbortController();
    const settled = vi.fn();
    void service.wait(reviewId, agentToken, lifetime.signal).then(settled, settled);
    await vi.advanceTimersByTimeAsync(0);
    expect(earlier).toHaveBeenCalledExactlyOnceWith({ kind: 'superseded', reviewId });
    expect(settled).not.toHaveBeenCalled();
    lifetime.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledExactlyOnceWith({ kind: 'pending' });
    expect(vi.getTimerCount()).toBe(0);
    expect(setup.load).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});

it('uses the live checkout for snapshots and freezes the anchored comment in the published batch', async () => {
  const setup = harness();
  const service = setup.create();
  const { reviewId, reviewerToken, agentToken } = await service.join('repo', '/repo');
  const anchor = { path: 'src.ts', side: 'new' as const, startLine: 1, endLine: 1, code: ['work()'] };
  const thread = await service.addComment(reviewId, reviewerToken, { scope: 'line', text: 'Review this', anchor });
  const relocated = { ...thread, anchor: { ...anchor, startLine: 3, endLine: 3 } };
  const files: FileDiff[] = [{
    path: anchor.path, status: 'modified', added: 2, removed: 0, hunks: [], collapsedByDefault: false, hash: 'moved',
  }];
  setup.capture.mockResolvedValue({ files, branch: 'feature', patch: 'relocated patch', commits: { base: null, tip: null } });
  setup.reanchor.mockReturnValue(relocated);
  expect(await service.snapshot(reviewId, reviewerToken)).toEqual({
    files, viewed: {}, branch: 'feature', comments: [relocated], notes: [],
  });
  expect(setup.reanchor).toHaveBeenLastCalledWith(thread, files);
  const { batchId, revisionId } = await service.send(reviewId, reviewerToken, [thread.id]);
  setup.reanchor.mockReturnValue({ ...thread, outdated: true });
  vi.useFakeTimers();
  try {
    const settled = vi.fn();
    void service.wait(reviewId, agentToken, new AbortController().signal).then(settled, settled);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledExactlyOnceWith({
      kind: 'batch', reviewId, batch: { id: batchId, revisionId, comments: [relocated] },
    });
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { waitMs: 135, deadline: 135 },
  { waitMs: null, deadline: 20_000 },
])('ends a pending wait at $deadline ms and removes the abort listener', async ({ waitMs, deadline }) => {
  vi.useFakeTimers();
  try {
    const { create, load } = harness({ waitMs });
    const service = create();
    const { reviewId, agentToken } = await service.join('repo', '/repo');
    const { signal } = new AbortController();
    const remove = vi.spyOn(signal, 'removeEventListener');
    const settled = vi.fn();
    const wait = service.wait(reviewId, agentToken, signal);
    void wait.then(settled, settled);
    await vi.advanceTimersByTimeAsync(deadline - 1);
    expect(settled).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledExactlyOnceWith({ kind: 'pending' });
    await expect(wait).resolves.toEqual({ kind: 'pending' });
    expect(remove).toHaveBeenCalledExactlyOnceWith('abort', expect.any(Function));
  } finally {
    vi.useRealTimers();
  }
});

it('queues concurrent changes to one review while permitting changes to a different review', async () => {
  const setup = harness();
  const service = setup.create();
  const first = await service.join('first', '/first');
  const second = await service.join('second', '/second');
  const save = setup.save.getMockImplementation()!;
  let releaseFirstSave!: () => void;
  let releaseSecondSave!: () => void;
  const firstSave = new Promise<void>(resolve => { releaseFirstSave = resolve; });
  const secondSave = new Promise<void>(resolve => { releaseSecondSave = resolve; });
  const saving = vi.fn();
  setup.save.mockImplementation(async review => {
    if (review.id === first.reviewId) {
      const latest = review.comments.at(-1)?.text;
      saving(latest);
      if (latest === 'First update') await firstSave;
      if (latest === 'Second update') await secondSave;
    }
    await save(review);
  });
  const add = (review: typeof first, text: string) =>
    service.addComment(review.reviewId, review.reviewerToken, { scope: 'overall', text });
  const firstSettled = vi.fn();
  const a = add(first, 'First update');
  void a.then(firstSettled, firstSettled);
  try {
    await vi.waitFor(() => {
      expect(firstSettled).not.toHaveBeenCalled();
      expect(saving).toHaveBeenCalledExactlyOnceWith('First update');
    });
    const b = add(first, 'Second update');
    const secondSettled = vi.fn();
    void b.then(secondSettled, secondSettled);
    const independent = vi.fn();
    void add(second, 'Independent').then(independent, independent);
    await vi.waitFor(() => expect(independent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: 'Independent', status: 'open' }),
    ));
    expect(setup.data.get(first.reviewId)?.comments).toEqual([]);
    releaseFirstSave();
    await vi.waitFor(() => {
      expect(firstSettled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'First update' }));
      expect(saving).toHaveBeenLastCalledWith('Second update');
      expect(secondSettled).not.toHaveBeenCalled();
    });

    const c = add(first, 'Third update');
    const settled = vi.fn();
    const updates = Promise.all([a, b, c]);
    void updates.then(settled, settled);
    const laterIndependent = vi.fn();
    void add(second, 'Later independent').then(laterIndependent, laterIndependent);
    await vi.waitFor(() => expect(laterIndependent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: 'Later independent' }),
    ));
    expect(saving.mock.calls).toEqual([['First update'], ['Second update']]);
    releaseSecondSave();
    await vi.waitFor(() => expect(settled).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ text: 'First update', status: 'open' }),
      expect.objectContaining({ text: 'Second update', status: 'open' }),
      expect.objectContaining({ text: 'Third update', status: 'open' }),
    ]));
    expect((await service.snapshot(first.reviewId, first.reviewerToken)).comments).toEqual(await updates);
  } finally {
    releaseFirstSave();
    releaseSecondSave();
  }
});

it('releases each review transaction queue when its last write settles', async () => {
  const setup = harness();
  const pending = new Map<string, Promise<unknown>>();
  const service = setup.create(pending);
  const first = await service.join('first', '/first');
  const second = await service.join('second', '/second');
  const originalSave = setup.save.getMockImplementation()!;
  const firstSave = deferred();
  const lastSave = deferred();
  const otherSave = deferred();
  setup.save.mockImplementation(async review => {
    const lastText = review.comments.at(-1)?.text;
    if (lastText === 'First write') await firstSave.promise;
    if (lastText === 'Last write') await lastSave.promise;
    if (lastText === 'Other review') await otherSave.promise;
    await originalSave(review);
  });

  const add = (review: typeof first, text: string) =>
    service.addComment(review.reviewId, review.reviewerToken, { scope: 'overall', text });
  const started = add(first, 'First write');
  const queued = add(first, 'Last write');
  const other = add(second, 'Other review');
  const failure = expect(queued).rejects.toThrow('disk unavailable');
  try {
    expect(new Set(pending.keys())).toEqual(new Set([first.reviewId, second.reviewId]));
    firstSave.resolve();
    await expect(started).resolves.toMatchObject({ text: 'First write' });
    expect(new Set(pending.keys())).toEqual(new Set([first.reviewId, second.reviewId]));

    otherSave.resolve();
    await expect(other).resolves.toMatchObject({ text: 'Other review' });
    expect([...pending.keys()]).toEqual([first.reviewId]);

    lastSave.reject(new Error('disk unavailable'));
    await failure;
    expect(pending.size).toBe(0);
    await expect(add(first, 'Retry')).resolves.toMatchObject({ text: 'Retry' });
    expect(pending.size).toBe(0);
    expect(setup.data.get(first.reviewId)?.comments.map(comment => comment.text)).toEqual(['First write', 'Retry']);
  } finally {
    firstSave.resolve();
    lastSave.resolve();
    otherSave.resolve();
    await Promise.allSettled([started, queued, other, failure]);
  }
});

it('detaches the abort listener while the pending delivery is still reading storage', async () => {
  const setup = harness();
  const service = setup.create();
  const { reviewId, agentToken, reviewerToken } = await service.join('repo', '/repo');
  const initialLoad = setup.load.getMockImplementation()!;
  const deliveryStarted = deferred();
  const allowDelivery = deferred();
  setup.load.mockImplementationOnce(initialLoad).mockImplementationOnce(async id => {
    deliveryStarted.resolve();
    await allowDelivery.promise;
    return initialLoad(id);
  });

  const lifetime = new AbortController();
  const waiting = service.wait(reviewId, agentToken, lifetime.signal);
  try {
    await deliveryStarted.promise;
    expect(getEventListeners(lifetime.signal, 'abort')).toHaveLength(1);
    lifetime.abort();
    expect(getEventListeners(lifetime.signal, 'abort')).toHaveLength(0);
  } finally {
    allowDelivery.resolve();
    await expect(waiting).resolves.toEqual({ kind: 'pending' });
  }

  const replacement = new AbortController();
  const next = service.wait(reviewId, agentToken, replacement.signal);
  const closed = await service.close(reviewId, reviewerToken, { verdict: 'approved-commit', note: ' Squash first ' });
  await expect(next).resolves.toEqual({ kind: 'closed', reviewId, closedBy: 'reviewer', verdict: 'approved-commit', note: 'Squash first' });
  expect(closed).toEqual({ closed: true, closure: { by: 'reviewer', verdict: 'approved-commit', note: 'Squash first', at: '2026-01-01T00:00:00.000Z' } });
  expect(getEventListeners(replacement.signal, 'abort')).toHaveLength(0);
});

it('sends a reply with the thread it answers: the earlier comment and the agent answer to it', async () => {
  const service = harness().create();
  const { reviewId, reviewerToken, agentToken } = await service.join('repo', '/repo');
  const question = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Why this name?' });
  const first = await service.send(reviewId, reviewerToken, [question.id]);
  await service.submit(reviewId, agentToken, first.batchId, { replies: [{ commentId: question.id, text: 'It matches the API.' }] });
  const reply = await service.addComment(reviewId, reviewerToken, { scope: 'overall', text: 'Which API?', parentId: question.id });
  const second = await service.send(reviewId, reviewerToken, [reply.id]);
  expect(await service.wait(reviewId, agentToken, new AbortController().signal)).toEqual({
    kind: 'batch', reviewId,
    batch: {
      id: second.batchId, revisionId: second.revisionId,
      comments: [{ ...reply, thread: [{ author: 'reviewer', text: 'Why this name?' }, { author: 'agent', text: 'It matches the API.' }] }],
    },
  });
});
