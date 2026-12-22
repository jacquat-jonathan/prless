import type {
  AgentClaim, AgentInvitation, AgentJoin, AgentReply, AgentReview, AgentReviewerLink, AgentRevision, AgentRound, AgentRoundChanges, AgentStatus, AgentSubmission, AgentWait,
  Closure, CompareTarget,
} from './agent-contract';
import { isComment, isNonemptyString, isRecord } from '../review-value';
import { isFileDiff } from './review-response';
import type { AgentNoteInput } from '../../domain/notes';
import type { Check } from '../../domain/types';

export function isAgentId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
}

export function isAgentToken(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{43}$/.test(value);
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The shape of a compare target; whether it is a valid range is the domain's call. */
export function decodeTarget(value: unknown): CompareTarget | undefined {
  if (!isRecord(value) || typeof value.mode !== 'string') return;
  const { mode, base, head } = value;
  if ((base !== undefined && typeof base !== 'string') || (head !== undefined && typeof head !== 'string')) return;
  return { mode, ...(base === undefined ? {} : { base }), ...(head === undefined ? {} : { head }) } as CompareTarget;
}

/** A target as the server reports it: a known mode, a base exactly in branch mode, nonempty refs. */
export function isTarget(value: unknown): value is CompareTarget {
  const target = decodeTarget(value);
  if (!target || (target.mode !== 'uncommitted' && target.mode !== 'branch')) return false;
  const { base, head } = target;
  return (target.mode === 'branch' ? isNonemptyString(base) : base === undefined) && (head === undefined || isNonemptyString(head));
}

const isLine = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 1;

/** Notes as an agent writes them, without unknown keys; undefined unless there is at least one and all are well formed. */
export function decodeNotes(value: unknown): AgentNoteInput[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const notes: AgentNoteInput[] = [];
  for (const entry of value as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const { path, line, endLine, side, text } = entry;
    if (!isNonemptyString(path) || !isLine(line) || (endLine !== undefined && !isLine(endLine))
      || (side !== undefined && side !== 'old' && side !== 'new') || typeof text !== 'string' || !text.trim()) return undefined;
    notes.push({ path, line: line as number, text, ...(endLine === undefined ? {} : { endLine: endLine as number }), ...(side ? { side } : {}) });
  }
  return notes;
}

const CHECK_VALUES: readonly unknown[] = ['passed', 'failed', 'skipped'];
export function isChecks(value: unknown): value is Check[] {
  return Array.isArray(value) && value.every(check => isRecord(check) && isNonemptyString(check.name) && CHECK_VALUES.includes(check.status)
    && (check.detail === undefined || isNonemptyString(check.detail)));
}

const OUTCOME_VALUES: readonly unknown[] = ['fixed', 'wont-fix', 'question'];
/** An outcome is optional; when present it is one of the three. */
function isOptionalOutcome(value: unknown): boolean {
  return value === undefined || OUTCOME_VALUES.includes(value);
}

const VERDICT_VALUES: readonly unknown[] = ['approved', 'approved-commit', 'dismissed'];
/** Who closed a review and the verdict: the reviewer gives one or none (an older closure), the agent never. */
function isCloser(by: unknown, verdict: unknown): boolean {
  return (by === 'reviewer' && (verdict === null || VERDICT_VALUES.includes(verdict))) || (by === 'agent' && verdict === null);
}

function isClosure(value: unknown): value is Closure {
  if (!isRecord(value)) return false;
  const { by, verdict, note, at } = value;
  return isCloser(by, verdict) && (note === null || typeof note === 'string') && (at === null || isTime(at));
}

export function isAgentTarget(value: unknown): value is { target: CompareTarget } {
  return isRecord(value) && isTarget(value.target);
}

function isRevision(value: unknown): value is AgentRevision {
  return isRecord(value) && isAgentId(value.id) && isNonemptyString(value.branch) && isTime(value.capturedAt);
}

function isReply(value: unknown): value is AgentReply {
  return isRecord(value) && value.author === 'agent' && isAgentId(value.id) && isAgentId(value.commentId)
    && isAgentId(value.batchId) && isAgentId(value.revisionId) && isNonemptyString(value.text) && isOptionalOutcome(value.outcome);
}

function isRoundNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

function isRound(value: unknown): value is AgentRound {
  return isRecord(value) && isAgentId(value.batchId) && isRoundNumber(value.number)
    && isAgentId(value.sentRevisionId) && (value.submittedRevisionId === null || isAgentId(value.submittedRevisionId))
    && (value.summary === null || typeof value.summary === 'string')
    && isTime(value.sentAt) && (value.answeredAt === null || isTime(value.answeredAt))
    && isCount(value.replies) && isChecks(value.checks) && typeof value.comparable === 'boolean';
}

/** The changes of one round, or word that they cannot be shown. */
export function isAgentRoundChanges(value: unknown): value is AgentRoundChanges {
  if (!isRecord(value) || !isAgentId(value.batchId) || !isRoundNumber(value.number)) return false;
  if (value.kind === 'unavailable') return true;
  return value.kind === 'changes' && isTime(value.sentAt) && isTime(value.answeredAt)
    && Array.isArray(value.files) && value.files.every(isFileDiff);
}

export function isAgentReview(value: unknown): value is AgentReview {
  return isRecord(value) && isAgentId(value.id) && isNonemptyString(value.repoId) && typeof value.closed === 'boolean'
    && typeof value.awaitingAgent === 'boolean'
    && (value.closure === null || isClosure(value.closure)) && value.closed === (value.closure !== null) && isTarget(value.target)
    && (value.activeBatchId === null || isAgentId(value.activeBatchId))
    && Array.isArray(value.revisions) && value.revisions.every(isRevision)
    && Array.isArray(value.replies) && value.replies.every(isReply)
    && Array.isArray(value.rounds) && value.rounds.every(isRound);
}

export function isAgentPublication(value: unknown): value is { batchId: string; revisionId: string } {
  return isRecord(value) && isAgentId(value.batchId) && isAgentId(value.revisionId);
}

/** The answer to closing a review: the closure it now has, which is an earlier one when it was already closed. */
export function isAgentClosure(value: unknown): value is { closed: true; closure: Closure } {
  return isRecord(value) && value.closed === true && isClosure(value.closure);
}

export function isAgentJoin(value: unknown): value is AgentJoin {
  return isRecord(value) && isAgentId(value.reviewId) && isAgentToken(value.agentToken)
    && typeof value.url === 'string' && URL.canParse(value.url)
    && isNonemptyString(value.repoId) && isNonemptyString(value.repoPath)
    && isTarget(value.target) && isNonemptyString(value.branch)
    && typeof value.notesWanted === 'boolean' && typeof value.pageOpen === 'boolean';
}

export function isNotesAdded(value: unknown): value is { added: number } {
  return isRecord(value) && isCount(value.added);
}

/** The parts of an invitation, `<review id>.<code>`; the code is a token, whose alphabet has no dot. */
export function parseInvitation(value: unknown): { reviewId: string; code: string } | undefined {
  if (typeof value !== 'string') return;
  const [reviewId, code, ...rest] = value.split('.');
  if (!rest.length && isAgentId(reviewId) && isAgentToken(code)) return { reviewId, code };
}

export function isAgentInvitation(value: unknown): value is AgentInvitation {
  return isRecord(value) && isAgentId(value.reviewId) && isNonemptyString(value.repoId) && isAgentToken(value.reviewerToken)
    && parseInvitation(value.invitation)?.reviewId === value.reviewId;
}

export function isAgentClaim(value: unknown): value is AgentClaim {
  return isRecord(value) && isAgentId(value.reviewId) && isAgentToken(value.agentToken)
    && isNonemptyString(value.repoId) && isNonemptyString(value.repoPath)
    && isTarget(value.target) && isNonemptyString(value.branch);
}

export function isAgentReviewerLink(value: unknown): value is AgentReviewerLink {
  return isRecord(value) && isAgentId(value.reviewId) && typeof value.url === 'string' && URL.canParse(value.url)
    && typeof value.pageOpen === 'boolean';
}

/** What every description of a review holds, for the agent and for the page's list. */
export function isAgentSummary(value: Record<string, unknown>): boolean {
  return isAgentId(value.reviewId) && isNonemptyString(value.repoId)
    && isNonemptyString(value.repoPath) && isNonemptyString(value.branch)
    && isTime(value.createdAt) && isTime(value.updatedAt) && typeof value.closed === 'boolean'
    && (value.activeBatchId === null || isAgentId(value.activeBatchId)) && typeof value.batchDelivered === 'boolean'
    && isCount(value.rounds) && isCount(value.openComments) && isTarget(value.target);
}

export function isAgentStatus(value: unknown): value is AgentStatus {
  return isRecord(value) && isAgentSummary(value)
    && typeof value.reviewerConnected === 'boolean' && typeof value.notesWanted === 'boolean';
}

function isThread(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(entry => isRecord(entry)
    && (entry.author === 'reviewer' || entry.author === 'agent') && typeof entry.text === 'string' && isOptionalOutcome(entry.outcome)));
}

export function isAgentWait(value: unknown): value is AgentWait {
  if (!isRecord(value)) return false;
  if (value.kind === 'pending') return true;
  if (!isAgentId(value.reviewId)) return false;
  if (value.kind === 'closed') {
    return isCloser(value.closedBy, value.verdict) && (value.note === null || typeof value.note === 'string');
  }
  if (value.kind === 'superseded') return true;
  const { batch } = value;
  return value.kind === 'batch' && isRecord(batch) && isAgentId(batch.id) && isAgentId(batch.revisionId)
    && Array.isArray(batch.comments) && batch.comments.every(comment => isComment(comment) && isThread((comment as { thread?: unknown }).thread));
}

export function isAgentSubmission(value: unknown): value is AgentSubmission {
  return isRecord(value) && value.kind === 'submitted' && isAgentId(value.reviewId)
    && isAgentId(value.batchId) && isAgentId(value.revisionId)
    && (value.warning === undefined || isNonemptyString(value.warning));
}
