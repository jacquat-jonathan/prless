import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  addReviewerDigest, hasCredential, MAX_REVIEWER_LINKS, summarizeReview, type ReviewSession,
} from '../src/domain/agent-review';
import type { Comment } from '../src/domain/types';

const digestOf = (value: string) => createHash('sha256').update(value).digest('hex');

function session(overrides: Partial<ReviewSession> = {}): ReviewSession {
  return {
    id: '00000000-0000-4000-8000-000000000001', repoId: 'repo', repoPath: '/repo',
    agentDigest: digestOf('agent'), reviewerDigests: [digestOf('reviewer-0')], closed: false,
    comments: [], versions: {}, viewed: {}, replies: [], batches: [],
    revisions: [{ id: '00000000-0000-4000-8000-000000000002', branch: 'main', capturedAt: '2026-01-01T00:00:00.000Z', patch: '' }],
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
    });
    const revisions = [
      { id: '00000000-0000-4000-8000-000000000002', branch: 'main', capturedAt: '2026-01-01T00:00:00.000Z', patch: '' },
      { id: '00000000-0000-4000-8000-000000000003', branch: 'feature', capturedAt: '2026-01-03T00:00:00.000Z', patch: '' },
      { id: '00000000-0000-4000-8000-000000000004', branch: 'topic', capturedAt: '2026-01-02T00:00:00.000Z', patch: '' },
    ];
    const comments = [
      comment('a', 'open', '2026-01-01T12:00:00.000Z'),
      comment('b', 'sent', '2026-01-02T12:00:00.000Z'),
      comment('c', 'open', '2026-01-01T13:00:00.000Z'),
      comment('d', 'resolved', '2026-01-01T14:00:00.000Z'),
    ];
    const submitted = { id: 'batch-1', revisionId: revisions[1].id, comments: [], versions: {}, delivered: true, submission: { revisionId: revisions[2].id, replies: [] } };
    const pending = { id: 'batch-2', revisionId: revisions[2].id, comments: [], versions: {}, delivered: false };
    const busy = session({ closed: true, revisions, comments, batches: [submitted, pending] });
    expect(summarizeReview(busy)).toEqual({
      reviewId: busy.id, repoId: 'repo', repoPath: '/repo', branch: 'topic',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z',
      closed: true, activeBatchId: 'batch-2', batchDelivered: false, rounds: 2, openComments: 2,
    });
    pending.delivered = true;
    expect(summarizeReview(busy).batchDelivered).toBe(true);
    const commented = session({ comments: [comment('late', 'answered', '2026-01-05T00:00:00.000Z')] });
    expect(summarizeReview(commented)).toMatchObject({ updatedAt: '2026-01-05T00:00:00.000Z', openComments: 0 });
    const settled = session({ batches: [submitted] });
    expect(summarizeReview(settled)).toMatchObject({ activeBatchId: null, batchDelivered: false, rounds: 1 });
  });
});
