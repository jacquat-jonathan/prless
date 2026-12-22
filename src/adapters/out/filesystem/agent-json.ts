import { AgentStorageError } from '../../../application/review-errors';
import {
  areChecks, checkTarget, isReplyOutcome, isVerdict, MAX_TEXT_LENGTH, sameTarget,
  type AgentReply, type AgentReplyInput, type Batch, type Closure, type Commits, type ReviewSession, type Revision,
} from '../../../domain/agent-review';
import type { AgentNote } from '../../../domain/notes';
import type { CompareTarget } from '../../../domain/types';
import { isComment, isNonemptyString, isRecord } from '../../../contracts/review-value';

const isId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const isDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{64}$/.test(value);

/** A target as the domain normalizes it: nothing to trim, no undefined or foreign keys, a valid range. */
function isTarget(value: unknown): value is CompareTarget {
  if (!isRecord(value) || !Object.keys(value).every(key => key === 'mode' || key === 'base' || key === 'head')) return false;
  try {
    const checked = checkTarget(value as CompareTarget);
    return sameTarget(checked, value as CompareTarget) && Object.keys(checked).length === Object.keys(value).length;
  } catch {
    return false;
  }
}
const isObjectId = (value: unknown) => typeof value === 'string' && /^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(value);
const isSha = (value: unknown) => value === null || isObjectId(value);
function isCommits(value: unknown): value is Commits {
  return isRecord(value) && isSha(value.base) && isSha(value.tip);
}
const isNullableString = (value: unknown) => value === null || typeof value === 'string';
function isClosure(value: unknown): value is Closure {
  if (!isRecord(value)) return false;
  const { by, verdict, note, at } = value;
  return ((by === 'reviewer' && (verdict === null || isVerdict(verdict))) || (by === 'agent' && verdict === null))
    && isNullableString(note) && (at === null || (typeof at === 'string' && Number.isFinite(Date.parse(at))));
}

/** Version 3 added targets, commits, snapshot trees, outcomes and summaries; older versions hold none of them. */
type Schema = { current: boolean };

function isRevision(value: unknown, { current }: Schema): value is Revision {
  return isRecord(value) && isId(value.id) && isNonemptyString(value.branch)
    && typeof value.capturedAt === 'string' && Number.isFinite(Date.parse(value.capturedAt))
    && typeof value.patch === 'string'
    && (current
      ? isTarget(value.target) && (value.commits === undefined || isCommits(value.commits)) && (value.tree === undefined || isObjectId(value.tree))
      : value.tree === undefined);
}
function isReplyInput(value: unknown, { current }: Schema): value is AgentReplyInput {
  return isRecord(value) && isId(value.commentId) && isNonemptyString(value.text)
    && (!current || value.outcome === undefined || isReplyOutcome(value.outcome));
}
function isReply(value: unknown, schema: Schema): value is AgentReply {
  return isRecord(value) && isId(value.id)
    && isId(value.batchId) && isId(value.revisionId) && value.author === 'agent' && isReplyInput(value, schema);
}
function isVersionMap(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.entries(value).every(([key, version]) => isId(key)
    && typeof version === 'number' && Number.isSafeInteger(version) && version > 0);
}
function isSummary(value: unknown, { current }: Schema): boolean {
  return value === undefined || (current && isNonemptyString(value) && value.length <= MAX_TEXT_LENGTH);
}
function isBatch(value: unknown, schema: Schema): value is Batch {
  if (!isRecord(value) || !isId(value.id) || !isId(value.revisionId) || typeof value.delivered !== 'boolean'
    || !isVersionMap(value.versions) || !Array.isArray(value.comments) || !value.comments.every(isComment)
    || (schema.current && !isTarget(value.target))) return false;
  const { submission } = value;
  return submission === undefined || (isRecord(submission) && isId(submission.revisionId)
    && Array.isArray(submission.replies) && submission.replies.every(reply => isReplyInput(reply, schema))
    && isSummary(submission.summary, schema) && (submission.checks === undefined || (schema.current && areChecks(submission.checks))));
}
function isNote(value: unknown): value is AgentNote {
  return isRecord(value) && (value.dismissed === undefined || typeof value.dismissed === 'boolean') && isNonemptyString(value.text)
    && isComment({ id: value.id, scope: 'line', anchor: value.anchor, text: value.text, status: 'open', outdated: false, createdAt: value.createdAt });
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
    return !submission || submission.replies.every(({ commentId, text, outcome }) => {
      const reply = published?.get(commentId);
      return reply?.revisionId === submission.revisionId && reply.text === text && reply.outcome === outcome;
    });
  });
}

/** Version 1 kept one reviewer digest; later versions keep the digest of every reviewer link still valid. */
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
  const { version } = value;
  if (version !== 1 && version !== 2 && version !== 3) {
    throw new AgentStorageError('Saved agent review uses an unsupported version. The original file was preserved.');
  }
  const schema = { current: version === 3 };
  const { notes } = value;
  if (notes !== undefined && !(schema.current && Array.isArray(notes) && notes.every(isNote))) return invalid();
  const reviewerDigests = reviewerDigestsOf(value);
  if (!reviewerDigests) return invalid();
  const { repoId, repoPath, agentDigest, invitationDigest, closed, closure, target, comments, versions, viewed, revisions, batches, replies } = value;
  // Version 3 records how a review was closed and what it compares; older versions only whether it was closed.
  const closedWell = schema.current
    ? closed === undefined && (closure === null || isClosure(closure)) && isTarget(target)
    : closure === undefined && typeof closed === 'boolean';
  // Version 3 also keeps the digest of an invitation no agent has claimed yet, on an open review only.
  const invitedWell = invitationDigest === undefined || (schema.current && closure === null && isDigest(invitationDigest));
  if (!closedWell || !invitedWell || !isNonemptyString(repoId) || !isNonemptyString(repoPath) || !isDigest(agentDigest)
    || !Array.isArray(comments) || !comments.every(isComment)
    || !isVersionMap(versions) || !isRecord(viewed) || !Object.values(viewed).every(isNonemptyString)
    || !Array.isArray(revisions) || !revisions.length || !revisions.every(revision => isRevision(revision, schema))
    || !Array.isArray(batches) || !batches.every(batch => isBatch(batch, schema))
    || !Array.isArray(replies) || !replies.every(reply => isReply(reply, schema))) return invalid();
  const revisionIds = new Set(revisions.map(revision => revision.id));
  const batchIds = new Set(batches.map(batch => batch.id));
  if (new Set(comments.map(comment => comment.id)).size !== comments.length
    || revisionIds.size !== revisions.length || batchIds.size !== batches.length
    || !comments.every(comment => Object.hasOwn(versions, comment.id))
    || !hasValidBatchHistory(batches, revisionIds)
    || !hasValidReplyHistory(batches, replies)) return invalid();
  const common = {
    id, repoId, repoPath, agentDigest: agentDigest as string, reviewerDigests, comments, versions, viewed: viewed as Record<string, string>,
    ...(invitationDigest === undefined ? {} : { invitationDigest: invitationDigest as string }),
  };
  if (schema.current) {
    return { ...common, closure: closure as Closure | null, target: target as CompareTarget, revisions, batches, replies, ...(notes ? { notes } : {}) };
  }
  // An older review compared uncommitted changes throughout and was closed, if at all, by the reviewer.
  const uncommitted: CompareTarget = { mode: 'uncommitted' };
  const plain = ({ commentId, text }: AgentReplyInput) => ({ commentId, text });
  return {
    ...common,
    closure: closed ? { by: 'reviewer', verdict: null, note: null, at: null } : null,
    target: uncommitted,
    revisions: revisions.map(({ id: revisionId, branch, capturedAt, patch }) => ({
      id: revisionId, branch, capturedAt, patch, target: uncommitted,
    })),
    batches: batches.map(({ submission, ...batch }) => ({
      ...batch, target: uncommitted,
      ...(submission ? { submission: { revisionId: submission.revisionId, replies: submission.replies.map(plain) } } : {}),
    })),
    replies: replies.map(({ id: replyId, batchId, revisionId, author, ...reply }) => ({ id: replyId, batchId, revisionId, author, ...plain(reply) })),
  };
}

/** The stored form of a review. */
export function encodeAgentReview(review: ReviewSession) {
  return { version: 3, ...review };
}
