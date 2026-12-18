import { applyCommentCommand, type CommentCommand, type ThreadEntry } from './comment';
import type { Comment } from './types';

export type AgentReplyInput = { commentId: string; text: string };
export type AgentReply = AgentReplyInput & {
  id: string;
  batchId: string;
  revisionId: string;
  author: 'agent';
};
export type AgentRevision = { id: string; branch: string; capturedAt: string };
/** A batched comment; a reply carries the earlier comments of its thread and the agent's answers to them. */
export type FeedbackComment = Comment & { thread?: ThreadEntry[] };

export type AgentFeedback = {
  id: string;
  revisionId: string;
  comments: FeedbackComment[];
};
export type AgentReview = {
  id: string;
  repoId: string;
  closed: boolean;
  activeBatchId: string | null;
  agentConnected?: boolean;
  revisions: AgentRevision[];
  replies: AgentReply[];
};

export type Revision = AgentRevision & { patch: string };
type Submission = { revisionId: string; replies: AgentReplyInput[] };
export type Batch = AgentFeedback & {
  versions: Record<string, number>;
  delivered: boolean;
  submission?: Submission;
};

export type ReviewSession = {
  id: string;
  repoId: string;
  repoPath: string;
  agentDigest: string;
  /** Digests of the reviewer links issued for this review, oldest first. */
  reviewerDigests: string[];
  closed: boolean;
  comments: Comment[];
  versions: Record<string, number>;
  viewed: Record<string, string>;
  revisions: Revision[];
  batches: Batch[];
  replies: AgentReply[];
};

/** Reviewer links kept per review; issuing another drops the oldest. */
export const MAX_REVIEWER_LINKS = 10;

export type AgentReviewSummary = {
  reviewId: string;
  repoId: string;
  repoPath: string;
  branch: string;
  createdAt: string;
  updatedAt: string;
  closed: boolean;
  activeBatchId: string | null;
  batchDelivered: boolean;
  rounds: number;
  openComments: number;
};

export class AgentReviewError extends Error {
  constructor(readonly kind: 'invalid' | 'forbidden' | 'missing' | 'conflict', message: string) {
    super(message);
  }
}

export function activeBatch(review: ReviewSession): Batch | undefined {
  return review.batches.at(-1)?.submission ? undefined : review.batches.at(-1);
}

export function hasCredential(review: ReviewSession, role: 'agent' | 'reviewer', digest: string): boolean {
  return (role === 'agent' && review.agentDigest === digest)
    || (role === 'reviewer' && review.reviewerDigests.includes(digest));
}

export function addReviewerDigest(review: ReviewSession, digest: string) {
  review.reviewerDigests = [...review.reviewerDigests, digest].slice(-MAX_REVIEWER_LINKS);
}

export function summarizeReview(review: ReviewSession): AgentReviewSummary {
  const batch = activeBatch(review);
  const times = [...review.revisions.map(revision => revision.capturedAt), ...review.comments.map(comment => comment.createdAt)].sort();
  return {
    reviewId: review.id,
    repoId: review.repoId,
    repoPath: review.repoPath,
    branch: review.revisions.at(-1)!.branch,
    createdAt: review.revisions[0].capturedAt,
    updatedAt: times.at(-1)!,
    closed: review.closed,
    activeBatchId: batch?.id ?? null,
    batchDelivered: batch?.delivered ?? false,
    rounds: review.batches.length,
    openComments: review.comments.filter(comment => comment.status === 'open').length,
  };
}

export function publicReview(review: ReviewSession): AgentReview {
  return {
    id: review.id,
    repoId: review.repoId,
    closed: review.closed,
    activeBatchId: activeBatch(review)?.id ?? null,
    revisions: review.revisions.map(({ id, branch, capturedAt }) => ({ id, branch, capturedAt })),
    replies: review.replies,
  };
}

export function requireOpen(review: ReviewSession) {
  if (review.closed) throw new AgentReviewError('conflict', 'Review is closed');
}

export function changeThread(review: ReviewSession, id: string, command: CommentCommand): Comment | null {
  const index = review.comments.findIndex(comment => comment.id === id);
  const change = applyCommentCommand(review.comments[index], command);
  if (!('comment' in change)) {
    if (change.kind === 'deleted') {
      review.comments.splice(index, 1);
      delete review.versions[id];
    }
    return null;
  }
  if (change.kind === 'updated') {
    review.comments[index] = change.comment;
    review.versions[id]++;
  }
  return change.comment;
}

export function publishBatch(review: ReviewSession, batch: Batch, revision: Revision) {
  for (const comment of batch.comments) {
    changeThread(review, comment.id, { type: 'confirmCopy' });
    batch.versions[comment.id] = review.versions[comment.id];
  }
  review.revisions.push(revision);
  review.batches.push(batch);
}

export function sortedReplies(replies: AgentReplyInput[]): AgentReplyInput[] {
  return replies.map(({ commentId, text }) => ({ commentId, text })).sort((a, b) => a.commentId.localeCompare(b.commentId));
}

export function publishSubmission(
  review: ReviewSession, batch: Batch, revision: Revision, replies: AgentReplyInput[], newId: () => string,
) {
  for (const { commentId, text } of replies) {
    review.replies.push({ id: newId(), batchId: batch.id, revisionId: revision.id, commentId, text, author: 'agent' });
    if (review.versions[commentId] === batch.versions[commentId]) {
      changeThread(review, commentId, { type: 'answer' });
    }
  }
  batch.submission = { revisionId: revision.id, replies };
  review.revisions.push(revision);
}
