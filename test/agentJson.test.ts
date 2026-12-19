import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { ReviewSession } from '../src/domain/agent-review';
import type { Comment } from '../src/domain/types';
import { decodeAgentReview } from '../src/adapters/out/filesystem/agent-json';
import { createAgentReviewStorage } from '../src/adapters/out/filesystem/agent-store';

/** A review as a version 3 file holds it. */
const v3 = (review: ReviewSession) => ({ version: 3, ...review });

/** A review as a version 1 or 2 file held it: closed instead of a closure, and no targets, commits, outcomes or summaries. */
function legacy(review: ReviewSession, version: 1 | 2) {
  const { closure, target: _target, revisions, batches, replies, reviewerDigests, ...rest } = review;
  const digests = version === 1 ? { reviewerDigest: reviewerDigests[0] } : { reviewerDigests };
  const plain = <T extends { outcome?: unknown }>({ outcome: _outcome, ...reply }: T) => reply;
  return {
    version, ...rest, ...digests, closed: closure !== null,
    revisions: revisions.map(({ target: _revisionTarget, commits: _commits, ...revision }) => revision),
    batches: batches.map(({ target: _batchTarget, submission, ...batch }) => ({
      ...batch,
      ...(submission ? { submission: { revisionId: submission.revisionId, replies: submission.replies.map(plain) } } : {}),
    })),
    replies: replies.map(plain),
  };
}

/** What a version 1 or 2 file loads as. */
function upgraded(review: ReviewSession, version: 1 | 2): ReviewSession {
  const uncommitted = { mode: 'uncommitted' as const };
  const plain = <T extends { outcome?: unknown }>({ outcome: _outcome, ...reply }: T) => reply;
  return {
    ...review,
    reviewerDigests: version === 1 ? review.reviewerDigests.slice(0, 1) : review.reviewerDigests,
    closure: review.closure && { by: 'reviewer', verdict: null, note: null, at: null },
    target: uncommitted,
    revisions: review.revisions.map(({ commits: _commits, ...revision }) => ({ ...revision, target: uncommitted })),
    batches: review.batches.map(({ submission, ...batch }) => ({
      ...batch, target: uncommitted,
      ...(submission ? { submission: { revisionId: submission.revisionId, replies: submission.replies.map(plain) } } : {}),
    })),
    replies: review.replies.map(plain),
  };
}

/** A review with every field version 3 adds: branch targets, commits, a closure, outcomes and a summary. */
function richFixture(): ReviewSession {
  const review = fixture();
  const target = { mode: 'branch' as const, base: 'main', head: 'layer-2' };
  const [submission] = review.batches.map(batch => batch.submission!);
  const outcome = 'fixed' as const;
  return {
    ...review,
    target,
    closure: { by: 'reviewer', verdict: 'approved-commit', note: 'Squash first', at: '2026-01-02T00:00:00.000Z' },
    revisions: review.revisions.map(revision => ({ ...revision, target, commits: { base: 'c'.repeat(64), tip: null } })),
    batches: review.batches.map(batch => ({
      ...batch, target,
      submission: { ...submission, summary: 'Renamed the helper.', replies: submission.replies.map(reply => ({ ...reply, outcome })) },
    })),
    replies: review.replies.map(reply => ({ ...reply, outcome })),
  };
}

function fixture(): ReviewSession {
  const timestamp = '2026-01-01T00:00:00.000Z';
  const comment: Comment = {
    id: randomUUID(), scope: 'overall', status: 'answered', text: 'Please revise', createdAt: timestamp, outdated: false,
  };
  const initial = {
    id: randomUUID(), branch: 'main', capturedAt: timestamp, patch: 'original patch',
    target: { mode: 'uncommitted' as const }, commits: { base: 'a'.repeat(40), tip: 'b'.repeat(40) },
  };
  const submitted = { ...initial, id: randomUUID(), patch: 'updated checkout' };
  const reply = { commentId: comment.id, text: 'Revised' };
  const batch = {
    id: randomUUID(), revisionId: initial.id, target: { mode: 'uncommitted' as const }, comments: [{ ...comment, status: 'open' as const }],
    versions: { [comment.id]: 2 }, delivered: true, submission: { revisionId: submitted.id, replies: [reply] },
  };
  return {
    id: randomUUID(), repoId: 'repo', repoPath: '/repo',
    agentDigest: 'a'.repeat(64), reviewerDigests: ['b'.repeat(64), 'c'.repeat(64)], closure: null,
    target: { mode: 'uncommitted' }, comments: [comment], viewed: { 'file.txt': 'hash' }, versions: { [comment.id]: 3 },
    revisions: [initial, submitted], batches: [batch],
    replies: [{ ...reply, id: randomUUID(), batchId: batch.id, revisionId: submitted.id, author: 'agent' }],
  };
}

it('round-trips an answered review with private permissions', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-store-'));
  try {
    const review = fixture();
    const store = createAgentReviewStorage(dataDir);
    expect(await store.load(review.id)).toBeUndefined();
    await store.save(review);
    expect(await store.load(review.id)).toEqual(review);
    const file = join(dataDir, 'agent-reviews', `${review.id}.json`);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, 'utf8')).version).toBe(3);
    const rich = richFixture();
    await store.save(rich);
    expect(await store.load(rich.id)).toEqual(rich);
    expect(JSON.parse(await readFile(join(dataDir, 'agent-reviews', `${rich.id}.json`), 'utf8'))).toEqual(v3(rich));
    expect(await store.load('../server')).toBeUndefined();
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('preserves the original corrupt file and rejects a mismatched identity', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-corroption-'));
  try {
    const review = fixture();
    const directory = join(dataDir, 'agent-reviews');
    const file = join(directory, `${review.id}.json`);
    await mkdir(directory);
    const store = createAgentReviewStorage(dataDir);
    for (const contents of ['{ broken', JSON.stringify({ ...v3(review), id: randomUUID() })]) {
      await writeFile(file, contents, { mode: 0o600 });
      await expect(store.load(review.id)).rejects.toThrow('The original file was preserved.');
      expect(await readFile(file, 'utf8')).toBe(contents);
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('rejects unsupported schemas and inconsistent batch, reply and revision references', () => {
  const review = fixture();
  for (const version of [0, 4, '3', undefined]) {
    expect(() => decodeAgentReview(JSON.stringify({ ...review, version }), review.id)).toThrow('unsupported version');
  }
  for (const changed of [
    { agentDigest: 'visible credential' },
    { versions: {} },
    { comments: [review.comments[0], review.comments[0]] },
    { revisions: [{ ...review.revisions[0], capturedAt: 'yesterday' }] },
    { revisions: [review.revisions[0], review.revisions[0]] },
    { batches: [{ ...review.batches[0], versions: { [review.comments[0].id]: -1 } }] },
    { batches: [{ ...review.batches[0], revisionId: randomUUID() }] },
    { batches: [{ ...review.batches[0], submission: { ...review.batches[0].submission, revisionId: randomUUID() } }] },
    { replies: [{ ...review.replies[0], commentId: randomUUID() }] },
    { replies: [{ ...review.replies[0], revisionId: randomUUID() }] },
    { replies: [{ ...review.replies[0], author: 'reviewer' }] },
  ]) {
    expect(() => decodeAgentReview(JSON.stringify({ ...v3(review), ...changed }), review.id))
      .toThrow('invalid format');
  }
});


it('preserves invalid batch or reply history and loads a submitted batch followed by a pending batch', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-batch-history-'));
  try {
    const review = fixture();
    const [submitted] = review.batches;
    const newRevision = { ...review.revisions[0], id: randomUUID() };
    const pendingComment: Comment = {
      ...review.comments[0], id: randomUUID(), scope: 'line', status: 'open',
      anchor: { path: 'file.txt', side: 'new', startLine: 1, endLine: 1, code: ['line'] },
    };
    const pending = {
      id: randomUUID(), revisionId: newRevision.id, target: { mode: 'uncommitted' as const }, comments: [pendingComment],
      versions: { [pendingComment.id]: 2 }, delivered: false,
    };
    const valid: ReviewSession = {
      ...review, comments: [...review.comments, { ...pendingComment, status: 'sent' }],
      versions: { ...review.versions, ...pending.versions },
      batches: [submitted, pending], revisions: [...review.revisions, newRevision],
    };
    const store = createAgentReviewStorage(dataDir);
    await store.save(valid);
    expect(await store.load(review.id)).toEqual(valid);

    const file = join(dataDir, 'agent-reviews', `${review.id}.json`);
    const unrelatedId = randomUUID();
    const reply = submitted.submission!.replies[0];
    const corruptBatches = [
      [{ ...submitted, submission: undefined }, pending],
      [{ ...submitted, versions: {} }, pending],
      [{ ...submitted, versions: { [unrelatedId]: 2 } }, pending],
      [{ ...submitted, comments: [...submitted.comments, ...submitted.comments] }, pending],
      [{ ...submitted, submission: { ...submitted.submission, replies: [{ ...reply, commentId: unrelatedId }] } }, pending],
      [{ ...submitted, submission: { ...submitted.submission, replies: [reply, reply] } }, pending],
    ];
    const [published] = review.replies;
    const corruptReplies = [
      [],
      [{ ...published, batchId: unrelatedId }],
      [{ ...published, text: 'Does not match the submission' }],
      [{ ...published, revisionId: submitted.revisionId }],
      [{ ...published, commentId: unrelatedId }],
      [published, { ...published, id: randomUUID() }],
      [published, { ...published, id: randomUUID(), batchId: pending.id, commentId: pendingComment.id }],
      [published, { ...published, batchId: pending.id, commentId: pendingComment.id }],
    ];
    for (const changed of [
      ...corruptBatches.map(batches => ({ batches })),
      ...corruptReplies.map(replies => ({ replies })),
      { comments: valid.comments.map(comment => comment.id === pendingComment.id ? { ...comment, anchor: undefined } : comment) },
      { batches: [submitted, { ...pending, comments: [{ ...pendingComment, anchor: undefined }] }] },
    ]) {
      const raw = JSON.stringify({ ...v3(valid), ...changed });
      await writeFile(file, raw);
      await expect(store.load(review.id)).rejects.toThrow('The original file was preserved.');
      expect(await readFile(file, 'utf8')).toBe(raw);
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it.each([1, 2] as const)('loads a version %i review with uncommitted targets and no commits, and saves it as version 3', async version => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-upgrade-'));
  try {
    const directory = join(dataDir, 'agent-reviews');
    await mkdir(directory);
    const store = createAgentReviewStorage(dataDir);
    for (const review of [fixture(), richFixture()]) {
      const stored = legacy(review, version);
      const expected = upgraded(review, version);
      expect(expected.closure).toEqual(review.closure ? { by: 'reviewer', verdict: null, note: null, at: null } : null);
      expect(decodeAgentReview(JSON.stringify(stored), review.id)).toEqual(expected);
      const file = join(directory, `${review.id}.json`);
      await writeFile(file, JSON.stringify(stored), { mode: 0o600 });
      const loaded = await store.load(review.id);
      expect(loaded).toEqual(expected);
      expect(loaded!.revisions.every(revision => !('commits' in revision))).toBe(true);
      await store.save(loaded!);
      const saved = JSON.parse(await readFile(file, 'utf8'));
      expect(saved).toEqual(v3(expected));
      expect(saved).not.toHaveProperty('reviewerDigest');
      expect(saved).not.toHaveProperty('closed');
      expect(await store.load(review.id)).toEqual(expected);
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('rejects version 3 fields in an older file, an older field in version 3, and invalid targets, commits, closures, outcomes and summaries', () => {
  const review = richFixture();
  const [batch] = review.batches;
  const submission = batch.submission!;
  const [revision] = review.revisions;
  const [reply] = review.replies;
  const { closure: _closure, ...withoutClosure } = review;
  const { target: _target, ...withoutTarget } = review;
  const { target: _batchTarget, ...batchWithoutTarget } = batch;
  const { target: _revisionTarget, ...revisionWithoutTarget } = revision;
  expect(decodeAgentReview(JSON.stringify(v3(review)), review.id)).toEqual(review);
  const bad = (changed: Record<string, unknown>) => ({ ...v3(review), ...changed });
  const batches = (changed: Record<string, unknown>) => bad({ batches: [{ ...batch, ...changed }] });
  const revisions = (changed: Record<string, unknown>) => bad({ revisions: [{ ...revision, ...changed }, review.revisions[1]] });
  const answered = (changed: Record<string, unknown>, published: Record<string, unknown> = changed) => bad({
    batches: [{ ...batch, submission: { ...submission, replies: [{ ...submission.replies[0], ...changed }] } }],
    replies: [{ ...reply, ...published }],
  });
  const closure = (changed: Record<string, unknown>) => bad({ closure: { ...review.closure, ...changed } });
  for (const stored of [
    { ...v3(review), closed: true },
    { ...v3(review), closed: false },
    { ...legacy(review, 2), closure: null },
    { ...legacy(review, 1), closure: review.closure },
    { version: 3, ...withoutClosure },
    { version: 3, ...withoutTarget },
    bad({ target: { mode: 'branch' } }),
    bad({ target: { mode: 'branch', base: '-main' } }),
    bad({ target: { mode: 'branch', base: ' main' } }),
    bad({ target: { mode: 'uncommitted', base: 'main' } }),
    bad({ target: { mode: 'uncommitted', head: 7 } }),
    bad({ target: { mode: 'staged' } }),
    bad({ target: { mode: 'uncommitted', extra: true } }),
    bad({ target: 'uncommitted' }),
    bad({ batches: [batchWithoutTarget] }),
    batches({ target: { mode: 'branch', base: '' } }),
    bad({ revisions: [revisionWithoutTarget, review.revisions[1]] }),
    revisions({ target: null }),
    revisions({ commits: null }),
    revisions({ commits: { base: 'a'.repeat(40) } }),
    revisions({ commits: { base: 'a'.repeat(39), tip: null } }),
    revisions({ commits: { base: null, tip: 'A'.repeat(40) } }),
    revisions({ commits: { base: null, tip: 'a'.repeat(41) } }),
    revisions({ commits: { base: 'HEAD', tip: null } }),
    closure({ by: 'agent' }),
    closure({ by: 'someone' }),
    closure({ verdict: 'lgtm' }),
    closure({ note: 3 }),
    closure({ at: 'yesterday' }),
    closure({ at: undefined }),
    closure({ note: undefined }),
    closure({ verdict: undefined }),
    bad({ closure: 'closed' }),
    answered({ outcome: 'done' }),
    answered({ outcome: null }),
    answered({ outcome: 'fixed' }, { outcome: 'question' }),
    answered({ outcome: 'fixed' }, { outcome: undefined }),
    answered({ outcome: undefined }, { outcome: 'fixed' }),
    batches({ submission: { ...submission, summary: '' } }),
    batches({ submission: { ...submission, summary: 'x'.repeat(4001) } }),
    batches({ submission: { ...submission, summary: 7 } }),
  ]) {
    expect(() => decodeAgentReview(JSON.stringify(stored), review.id)).toThrow('invalid format');
  }
  const longest = { ...v3(review), batches: [{ ...batch, submission: { ...submission, summary: 'x'.repeat(4000) } }] };
  expect(decodeAgentReview(JSON.stringify(longest), review.id).batches[0].submission?.summary).toHaveLength(4000);
  const agentClosure = { by: 'agent', verdict: null, note: null, at: '2026-01-02T00:00:00.000Z' } as const;
  expect(decodeAgentReview(JSON.stringify(bad({ closure: agentClosure })), review.id).closure).toEqual(agentClosure);
  const legacyClosure = { by: 'reviewer', verdict: null, note: null, at: null } as const;
  expect(decodeAgentReview(JSON.stringify(bad({ closure: legacyClosure })), review.id).closure).toEqual(legacyClosure);
});

it('rejects a reviewer digest list that is empty, malformed or mixed with the version 1 field', () => {
  const review = fixture();
  const current = v3(review);
  const first = legacy(review, 1);
  for (const stored of [
    { ...current, reviewerDigests: [] },
    { ...current, reviewerDigests: ['b'.repeat(64), 'visible credential'] },
    { ...current, reviewerDigests: 'b'.repeat(64) },
    { ...current, reviewerDigests: undefined },
    { ...current, reviewerDigest: 'b'.repeat(64) },
    { ...current, reviewerDigests: undefined, reviewerDigest: 'b'.repeat(64) },
    { ...legacy(review, 2), reviewerDigest: 'b'.repeat(64) },
    { ...first, reviewerDigest: undefined },
    { ...first, reviewerDigest: 'visible credential' },
    { ...first, reviewerDigests: review.reviewerDigests },
  ]) {
    expect(() => decodeAgentReview(JSON.stringify(stored), review.id)).toThrow('invalid format');
  }
});

it('keeps a revision\'s snapshot tree in version 3, loads a revision without one, and rejects a malformed tree', () => {
  const review = richFixture();
  const [sent, answered] = review.revisions;
  const withTrees = { ...review, revisions: [{ ...sent, tree: 'd'.repeat(40) }, { ...answered, tree: 'e'.repeat(64) }] };
  expect(decodeAgentReview(JSON.stringify(v3(withTrees)), review.id)).toEqual(withTrees);
  const decoded = decodeAgentReview(JSON.stringify(v3(review)), review.id);
  expect(decoded.revisions[0]).not.toHaveProperty('tree');
  for (const tree of ['d'.repeat(39), 'd'.repeat(41), 'D'.repeat(40), 'g'.repeat(40), 'd'.repeat(63), '', null, 7, 'HEAD']) {
    const stored = { ...v3(review), revisions: [{ ...sent, tree }, answered] };
    expect(() => decodeAgentReview(JSON.stringify(stored), review.id)).toThrow('invalid format');
  }
  const older = legacy(fixture(), 2);
  const treed = { ...older, revisions: older.revisions.map(revision => ({ ...revision, tree: 'd'.repeat(40) })) };
  expect(() => decodeAgentReview(JSON.stringify(treed), older.id as string)).toThrow('invalid format');
});

it('keeps an unclaimed invitation\'s digest in version 3 only, on an open review, and refuses a malformed one', () => {
  const review = richFixture();
  const open = { ...review, closure: null };
  const invited = { ...open, invitationDigest: 'f'.repeat(64) };
  expect(decodeAgentReview(JSON.stringify(v3(invited)), review.id)).toEqual(invited);
  expect(decodeAgentReview(JSON.stringify(v3(open)), review.id)).not.toHaveProperty('invitationDigest');
  for (const invitationDigest of ['f'.repeat(63), 'F'.repeat(64), 'g'.repeat(64), '', null, 7, 'plain-invitation-code']) {
    expect(() => decodeAgentReview(JSON.stringify({ ...v3(open), invitationDigest }), review.id)).toThrow('invalid format');
  }
  expect(() => decodeAgentReview(JSON.stringify({ ...v3(review), invitationDigest: 'f'.repeat(64) }), review.id)).toThrow('invalid format');
  for (const version of [1, 2] as const) {
    const older = { ...legacy(fixture(), version), invitationDigest: 'f'.repeat(64) };
    expect(() => decodeAgentReview(JSON.stringify(older), older.id as string)).toThrow('invalid format');
  }
});

it('lists every readable stored review and skips corrupt, unsupported and foreign files', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-list-'));
  try {
    const store = createAgentReviewStorage(dataDir);
    expect(await store.list()).toEqual([]);
    const first = fixture();
    const second = { ...richFixture(), closure: null, invitationDigest: 'f'.repeat(64) };
    await store.save(first);
    await store.save(second);
    const directory = join(dataDir, 'agent-reviews');
    await writeFile(join(directory, `${randomUUID()}.json`), '{ broken', { mode: 0o600 });
    await writeFile(join(directory, `${randomUUID()}.json`), JSON.stringify({ ...v3(fixture()), version: 9 }), { mode: 0o600 });
    await writeFile(join(directory, 'notes.json'), JSON.stringify(v3(fixture())), { mode: 0o600 });
    await writeFile(join(directory, `${first.id}.json.tmp`), JSON.stringify(v3(first)), { mode: 0o600 });
    const listed = await store.list();
    expect(listed.sort((a, b) => a.id.localeCompare(b.id))).toEqual([first, second].sort((a, b) => a.id.localeCompare(b.id)));
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('lets a listing error other than a missing directory through', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-list-error-'));
  try {
    await writeFile(join(dataDir, 'agent-reviews'), 'not a directory');
    await expect(createAgentReviewStorage(dataDir).list()).rejects.toMatchObject({ code: 'ENOTDIR' });
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
