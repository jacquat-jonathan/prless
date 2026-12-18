import type { AgentJoin, AgentReply, AgentReview, AgentRevision, AgentSubmission, AgentWait } from './agent-contract';
import { isComment, isNonemptyString, isRecord } from '../review-value';

export function isAgentId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
}

export function isAgentToken(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{43}$/.test(value);
}

function isRevision(value: unknown): value is AgentRevision {
  return isRecord(value) && isAgentId(value.id) && isNonemptyString(value.branch)
    && typeof value.capturedAt === 'string' && Number.isFinite(Date.parse(value.capturedAt));
}

function isReply(value: unknown): value is AgentReply {
  return isRecord(value) && value.author === 'agent' && isAgentId(value.id) && isAgentId(value.commentId)
    && isAgentId(value.batchId) && isAgentId(value.revisionId) && isNonemptyString(value.text);
}

export function isAgentReview(value: unknown): value is AgentReview {
  return isRecord(value) && isAgentId(value.id) && isNonemptyString(value.repoId) && typeof value.closed === 'boolean'
    && (value.activeBatchId === null || isAgentId(value.activeBatchId))
    && Array.isArray(value.revisions) && value.revisions.every(isRevision)
    && Array.isArray(value.replies) && value.replies.every(isReply);
}

export function isAgentPublication(value: unknown): value is { batchId: string; revisionId: string } {
  return isRecord(value) && isAgentId(value.batchId) && isAgentId(value.revisionId);
}

export function isAgentClosed(value: unknown): value is { closed: true } {
  return isRecord(value) && value.closed === true;
}

export function isAgentJoin(value: unknown): value is AgentJoin {
  return isRecord(value) && isAgentId(value.reviewId) && isAgentToken(value.agentToken)
    && typeof value.url === 'string' && URL.canParse(value.url);
}

function isThread(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(entry => isRecord(entry)
    && (entry.author === 'reviewer' || entry.author === 'agent') && typeof entry.text === 'string'));
}

export function isAgentWait(value: unknown): value is AgentWait {
  if (!isRecord(value)) return false;
  if (value.kind === 'pending') return true;
  if (!isAgentId(value.reviewId)) return false;
  if (value.kind === 'closed') return true;
  const { batch } = value;
  return value.kind === 'batch' && isRecord(batch) && isAgentId(batch.id) && isAgentId(batch.revisionId)
    && Array.isArray(batch.comments) && batch.comments.every(comment => isComment(comment) && isThread((comment as { thread?: unknown }).thread));
}

export function isAgentSubmission(value: unknown): value is AgentSubmission {
  return isRecord(value) && value.kind === 'submitted' && isAgentId(value.reviewId)
    && isAgentId(value.batchId) && isAgentId(value.revisionId);
}
