import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { ReviewSession } from '../src/domain/agent-review';
import type { Comment } from '../src/domain/types';
import { decodeAgentReview, encodeAgentReview } from '../src/adapters/out/filesystem/agent-json';
import { createAgentReviewStorage } from '../src/adapters/out/filesystem/agent-store';

/** A review as a version 2 file holds it. */
const v2 = (review: ReviewSession) => encodeAgentReview(review);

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
    expect(JSON.parse(await readFile(file, 'utf8')).version).toBe(2);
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
    for (const contents of ['{ broken', JSON.stringify({ ...v2(review), id: randomUUID() })]) {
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
  expect(() => decodeAgentReview(JSON.stringify({ ...review, version: 3 }), review.id)).toThrow('unsupported version');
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
    expect(() => decodeAgentReview(JSON.stringify({ ...v2(review), ...changed }), review.id))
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
      const raw = JSON.stringify({ ...v2(valid), ...changed });
      await writeFile(file, raw);
      await expect(store.load(review.id)).rejects.toThrow('The original file was preserved.');
      expect(await readFile(file, 'utf8')).toBe(raw);
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('loads a version 1 review with its single reviewer digest and saves it as version 2', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-agent-upgrade-'));
  try {
    const review = fixture();
    const legacy = { ...v2(review), version: 1, reviewerDigests: undefined, reviewerDigest: 'd'.repeat(64) };
    const upgraded: ReviewSession = { ...review, reviewerDigests: ['d'.repeat(64)] };
    expect(decodeAgentReview(JSON.stringify(legacy), review.id)).toEqual(upgraded);
    const directory = join(dataDir, 'agent-reviews');
    const file = join(directory, `${review.id}.json`);
    await mkdir(directory);
    await writeFile(file, JSON.stringify(legacy), { mode: 0o600 });
    const store = createAgentReviewStorage(dataDir);
    const loaded = await store.load(review.id);
    expect(loaded).toEqual(upgraded);
    await store.save(loaded!);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    expect(saved).toEqual(JSON.parse(JSON.stringify(v2(upgraded))));
    expect(saved).not.toHaveProperty('reviewerDigest');
    expect(await store.load(review.id)).toEqual(upgraded);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

it('rejects a reviewer digest list that is empty, malformed or mixed with the version 1 field', () => {
  const review = fixture();
  for (const stored of [
    { ...v2(review), reviewerDigests: [] },
    { ...v2(review), reviewerDigests: ['b'.repeat(64), 'visible credential'] },
    { ...v2(review), reviewerDigests: 'b'.repeat(64) },
    { ...v2(review), reviewerDigests: undefined },
    { ...v2(review), reviewerDigest: 'b'.repeat(64) },
    { ...v2(review), reviewerDigests: undefined, reviewerDigest: 'b'.repeat(64) },
    { ...v2(review), version: 1, reviewerDigests: undefined },
    { ...v2(review), version: 1, reviewerDigests: undefined, reviewerDigest: 'visible credential' },
    { ...v2(review), version: 1 },
    { ...v2(review), version: 1, reviewerDigest: 'b'.repeat(64) },
  ]) {
    expect(() => decodeAgentReview(JSON.stringify(stored), review.id)).toThrow('invalid format');
  }
});
