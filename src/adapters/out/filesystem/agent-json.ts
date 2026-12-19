import { AgentStorageError } from '../../../application/review-errors';
import type { AgentReply, AgentReplyInput, Batch, ReviewSession, Revision } from '../../../domain/agent-review';
import { isComment, isNonemptyString, isRecord } from '../../../contracts/review-value';

const isId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{64}$/.test(value);

function isRevision(value: unknown): value is Revision {
  return isRecord(value) && isId(value.id) && isNonemptyString(value.branch)
    && typeof value.capturedAt === 'string' && Number.isFinite(Date.parse(value.capturedAt))
    && typeof value.patch === 'string';
}
function isReplyInput(value: unknown): value is AgentReplyInput {
  return isRecord(value) && isId(value.commentId) && isNonemptyString(value.text);
}
function isReply(value: unknown): value is AgentReply {
  return isRecord(value) && isId(value.id)
    && isId(value.batchId) && isId(value.revisionId) && value.author === 'agent' && isReplyInput(value);
}
function isVersionMap(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.entries(value).every(([key, version]) => isId(key)
    && typeof version === 'number' && Number.isSafeInteger(version) && version > 0);
}
function isBatch(value: unknown): value is Batch {
  if (!isRecord(value) || !isId(value.id) || !isId(value.revisionId) || typeof value.delivered !== 'boolean'
    || !isVersionMap(value.versions) || !Array.isArray(value.comments) || !value.comments.every(isComment)) return false;
  const { submission } = value;
  return submission === undefined || (isRecord(submission) && isId(submission.revisionId)
    && Array.isArray(submission.replies) && submission.replies.every(isReplyInput));
}

function hasValidBatchHistory(batches: Batch[], revisionIds: Set<string>): boolean {
  return batches.every((batch, index) => {
    const commentIds = new Set(batch.comments.map(comment => comment.id));
    if (!revisionIds.has(batch.revisionId) || commentIds.size !== batch.comments.length
      || Object.keys(batch.versions).length !== commentIds.size
      || !batch.comments.every(comment => Object.hasOwn(batch.versions, comment.id))) return false;
    const { submission } = batch;
    if (!submission) return index === batches.length - 1;
    const replyIds = new Set(submission.replies.map(reply => reply.commentId));
    return revisionIds.has(submission.revisionId) && replyIds.size === submission.replies.length
      && submission.replies.every(reply => commentIds.has(reply.commentId));
  });
}

function hasValidReplyHistory(batches: Batch[], replies: AgentReply[]): boolean {
  const batchIds = new Set(batches.map(batch => batch.id));
  const replyIds = new Set(replies.map(reply => reply.id));
  if (replyIds.size !== replies.length) return false;

  const byBatch = new Map<string, Map<string, AgentReply>>();
  for (const reply of replies) {
    if (!batchIds.has(reply.batchId)) return false;
    const byThread = byBatch.get(reply.batchId) ?? new Map<string, AgentReply>();
    if (byThread.has(reply.commentId)) return false;
    byThread.set(reply.commentId, reply);
    byBatch.set(reply.batchId, byThread);
  }

  return batches.every(({ id, submission }) => {
    const published = byBatch.get(id);
    if ((published?.size ?? 0) !== (submission?.replies.length ?? 0)) return false;
    return !submission || submission.replies.every(({ commentId, text }) => {
      const reply = published?.get(commentId);
      return reply?.revisionId === submission.revisionId && reply.text === text;
    });
  });
}

/** Version 1 kept one reviewer digest; version 2 keeps the digest of every reviewer link still valid. */
function reviewerDigestsOf(value: Record<string, unknown>): string[] | undefined {
  const { version, reviewerDigest, reviewerDigests } = value;
  if (version === 1) return reviewerDigests === undefined && isDigest(reviewerDigest) ? [reviewerDigest] : undefined;
  if (reviewerDigest !== undefined || !Array.isArray(reviewerDigests) || !reviewerDigests.length) return undefined;
  return reviewerDigests.every(isDigest) ? reviewerDigests : undefined;
}

export function decodeAgentReview(raw: string, id: string): ReviewSession {
  function invalid(): never {
    throw new AgentStorageError('Saved agent review has an invalid format. The original file was preserved.');
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return invalid();
  }
  if (!isRecord(value) || value.id !== id || !isId(id)) return invalid();
  if (value.version !== 1 && value.version !== 2) {
    throw new AgentStorageError('Saved agent review uses an unsupported version. The original file was preserved.');
  }
  const reviewerDigests = reviewerDigestsOf(value);
  if (!reviewerDigests) return invalid();
  const { repoId, repoPath, agentDigest, closed, comments, versions, viewed, revisions, batches, replies } = value;
  if (!isNonemptyString(repoId) || !isNonemptyString(repoPath) || !isDigest(agentDigest)
    || typeof closed !== 'boolean' || !Array.isArray(comments) || !comments.every(isComment)
    || !isVersionMap(versions) || !isRecord(viewed) || !Object.values(viewed).every(isNonemptyString)
    || !Array.isArray(revisions) || !revisions.length || !revisions.every(isRevision)
    || !Array.isArray(batches) || !batches.every(isBatch) || !Array.isArray(replies) || !replies.every(isReply)) return invalid();
  const revisionIds = new Set(revisions.map(revision => revision.id));
  const batchIds = new Set(batches.map(batch => batch.id));
  if (new Set(comments.map(comment => comment.id)).size !== comments.length
    || revisionIds.size !== revisions.length || batchIds.size !== batches.length
    || !comments.every(comment => Object.hasOwn(versions, comment.id))
    || !hasValidBatchHistory(batches, revisionIds)
    || !hasValidReplyHistory(batches, replies)) return invalid();
  // Version 2 holds neither a closure record nor compare targets: a closed review was closed by the reviewer.
  return {
    id, repoId, repoPath, agentDigest: agentDigest as string, reviewerDigests,
    closure: closed ? { by: 'reviewer', verdict: null, note: null, at: null } : null,
    target: { mode: 'uncommitted' },
    comments, versions, viewed: viewed as Record<string, string>,
    revisions: revisions.map(revision => ({ ...revision, target: (revision as Partial<Revision>).target ?? { mode: 'uncommitted' } })),
    batches: batches.map(batch => ({ ...batch, target: { mode: 'uncommitted' } })), replies,
  };
}

/** The stored form of a review. */
export function encodeAgentReview(review: ReviewSession) {
  const { closure, target: _target, batches, ...rest } = review;
  return { version: 2, ...rest, closed: closure !== null, batches: batches.map(({ target: _batchTarget, ...batch }) => batch) };
}
