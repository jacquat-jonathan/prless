import { applyCommentCommand, type CommentCommand, type ThreadEntry } from './comment';
import { CHECK_STATUSES, REPLY_OUTCOMES, VERDICTS, type Check, type Comment, type CompareTarget, type ReplyOutcome, type Verdict } from './types';
import { shortRef } from './prompt';
import type { Suggestion } from './suggestion';
import type { AgentNote } from './notes';

export type AgentReplyInput = { commentId: string; text: string; outcome?: ReplyOutcome };
export type AgentReply = AgentReplyInput & {
  id: string;
  batchId: string;
  revisionId: string;
  author: 'agent';
};
export type AgentRevision = { id: string; branch: string; capturedAt: string };
/** A batched comment; a reply carries the earlier comments of its thread and the agent's answers to them, and a
 *  comment with a suggestion the exact change it asks for. */
export type FeedbackComment = Comment & { thread?: ThreadEntry[]; suggestion?: Suggestion };

export type AgentFeedback = {
  id: string;
  revisionId: string;
  comments: FeedbackComment[];
};
/** Who closed a review, and how. A review closed before closures were recorded has neither verdict, note nor time. */
export type Closure = { by: 'reviewer' | 'agent'; verdict: Verdict | null; note: string | null; at: string | null };
export { VERDICTS, type Verdict } from './types';
/** The longest round summary or closing note, in characters. */
export const MAX_TEXT_LENGTH = 4000;

/** Optional free text from either side: trimmed, null when blank, refused over MAX_TEXT_LENGTH, never cut. */
export function optionalText(value: string | undefined, field: string): string | null {
  const text = value?.trim() ?? '';
  if (text.length > MAX_TEXT_LENGTH) throw new AgentReviewError('invalid', `${field} must be at most ${MAX_TEXT_LENGTH} characters`);
  return text || null;
}

/** At most this many checks in a round, each with a short name and an optional detail. */
export const MAX_CHECKS = 20;
const MAX_CHECK_NAME = 80;
const MAX_CHECK_DETAIL = 1000;

/** Whether a value lists checks the review can hold. */
export function areChecks(value: unknown): value is Check[] {
  const short = (text: unknown, max: number) => typeof text === 'string' && !!text.trim() && text.length <= max;
  return Array.isArray(value) && value.length <= MAX_CHECKS && value.every((check: unknown) => {
    if (!check || typeof check !== 'object') return false;
    const { name, status, detail } = check as Record<string, unknown>;
    return short(name, MAX_CHECK_NAME) && (CHECK_STATUSES as readonly unknown[]).includes(status)
      && (detail === undefined || short(detail, MAX_CHECK_DETAIL));
  });
}

export function isReplyOutcome(value: unknown): value is ReplyOutcome {
  return (REPLY_OUTCOMES as readonly unknown[]).includes(value);
}

export function isVerdict(value: unknown): value is Verdict {
  return (VERDICTS as readonly unknown[]).includes(value);
}

/** One batch and its answer: the revisions it was sent and answered at, and the agent's summary of the round.
 *  `answeredAt` is null until the agent answers; closing a review never answers a round. `comparable` says
 *  whether the changes made during the round can be shown: it is answered and both its revisions have a snapshot. */
export type AgentRound = {
  batchId: string;
  number: number;
  sentRevisionId: string;
  submittedRevisionId: string | null;
  summary: string | null;
  sentAt: string;
  answeredAt: string | null;
  replies: number;
  /** What the agent ran before answering, as it reported it. */
  checks: Check[];
  comparable: boolean;
};

export type AgentReview = {
  id: string;
  repoId: string;
  closed: boolean;
  closure: Closure | null;
  target: CompareTarget;
  activeBatchId: string | null;
  agentConnected?: boolean;
  /** Whether the review waits for an agent to claim its invitation. */
  awaitingAgent: boolean;
  revisions: AgentRevision[];
  replies: AgentReply[];
  rounds: AgentRound[];
};

/** The commits a capture compared: where its patch starts and the commit it ends at; null for an unborn repository. */
export type Commits = { base: string | null; tip: string | null };
/** A capture of the review's range. `commits` is absent only on revisions stored before commits were recorded.
 *  `tree` is the snapshot of what the target showed, kept by prless outside the repository; it is absent on
 *  revisions stored before snapshots were taken and when taking one failed. */
export type Revision = AgentRevision & { patch: string; target: CompareTarget; commits?: Commits; tree?: string };
/** `summary`, when present, is the agent's nonempty Markdown summary of the round. */
type Submission = { revisionId: string; replies: AgentReplyInput[]; summary?: string; checks?: Check[] };
export type Batch = AgentFeedback & {
  /** The range the batch was captured with; its submission is captured with the same one. */
  target: CompareTarget;
  versions: Record<string, number>;
  delivered: boolean;
  submission?: Submission;
};

export type ReviewSession = {
  id: string;
  repoId: string;
  repoPath: string;
  agentDigest: string;
  /** Digest of the invitation an agent can claim once; absent once claimed or closed, and on reviews an agent started. */
  invitationDigest?: string;
  /** Digests of the reviewer links issued for this review, oldest first. */
  reviewerDigests: string[];
  closure: Closure | null;
  /** The one range the review shows, captures and sends. */
  target: CompareTarget;
  comments: Comment[];
  versions: Record<string, number>;
  viewed: Record<string, string>;
  revisions: Revision[];
  batches: Batch[];
  replies: AgentReply[];
  /** What the agent pointed out itself, when the reviewer asked for it. */
  notes?: AgentNote[];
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
  target: CompareTarget;
};

export class AgentReviewError extends Error {
  constructor(readonly kind: 'invalid' | 'forbidden' | 'missing' | 'conflict', message: string) {
    super(message);
  }
}

export function activeBatch(review: ReviewSession): Batch | undefined {
  return review.batches.at(-1)?.submission ? undefined : review.batches.at(-1);
}

/** While an invitation waits to be claimed, no agent credential is accepted: the review has no agent yet. */
export function hasCredential(review: ReviewSession, role: 'agent' | 'reviewer', digest: string): boolean {
  return (role === 'agent' && review.invitationDigest === undefined && review.agentDigest === digest)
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
    closed: review.closure !== null,
    activeBatchId: batch?.id ?? null,
    batchDelivered: batch?.delivered ?? false,
    rounds: review.batches.length,
    openComments: review.comments.filter(comment => comment.status === 'open').length,
    target: review.target,
  };
}

export function publicReview(review: ReviewSession): AgentReview {
  return {
    id: review.id,
    repoId: review.repoId,
    closed: review.closure !== null,
    closure: review.closure,
    target: review.target,
    activeBatchId: activeBatch(review)?.id ?? null,
    awaitingAgent: review.invitationDigest !== undefined,
    revisions: review.revisions.map(({ id, branch, capturedAt }) => ({ id, branch, capturedAt })),
    replies: review.replies,
    rounds: reviewRounds(review),
  };
}

function revisionOf(review: ReviewSession, id: string): Revision {
  return review.revisions.find(revision => revision.id === id)!;
}

/** Every batch as a round, numbered from 1 in the order they were sent. */
export function reviewRounds(review: ReviewSession): AgentRound[] {
  return review.batches.map((batch, index) => {
    const sent = revisionOf(review, batch.revisionId);
    const answer = batch.submission && revisionOf(review, batch.submission.revisionId);
    return {
      batchId: batch.id,
      number: index + 1,
      sentRevisionId: batch.revisionId,
      submittedRevisionId: answer?.id ?? null,
      summary: batch.submission?.summary ?? null,
      sentAt: sent.capturedAt,
      answeredAt: answer?.capturedAt ?? null,
      replies: batch.submission?.replies.length ?? 0,
      checks: batch.submission?.checks ?? [],
      comparable: !!sent.tree && !!answer?.tree,
    };
  });
}

/** The revisions a round compares: the one its batch was sent at and the one that answered it. */
export function roundRevisions(review: ReviewSession, batchId: string): { number: number; from: Revision; to: Revision } {
  const index = review.batches.findIndex(batch => batch.id === batchId);
  if (index < 0) throw new AgentReviewError('missing', 'Unknown batch');
  const { revisionId, submission } = review.batches[index];
  if (!submission) throw new AgentReviewError('conflict', 'This round has no answer yet');
  return { number: index + 1, from: revisionOf(review, revisionId), to: revisionOf(review, submission.revisionId) };
}

export function requireOpen(review: ReviewSession) {
  if (review.closure) throw new AgentReviewError('conflict', 'Review is closed');
}

/** Closes a review once: the first closure wins and a later one changes nothing. A closed review can never be claimed. */
export function closeReview(review: ReviewSession, closure: Closure): Closure {
  review.closure ??= closure;
  delete review.invitationDigest;
  return review.closure;
}

/** Whether a review keeps a new invitation out of its checkout: it is open and an agent holds it. */
export function blocksInvitation(review: ReviewSession, repoPath: string): boolean {
  return review.repoPath === repoPath && !review.closure && review.invitationDigest === undefined;
}

/** Compares two digests without stopping at the first difference. */
function sameDigest(stored: string, presented: string): boolean {
  return stored.split('').reduce((difference, char, index) => difference | (char.charCodeAt(0) ^ presented.charCodeAt(index)), stored.length ^ presented.length) === 0;
}

/** Hands a review to the agent holding its invitation: the invitation is spent and the agent's credential replaces the
 *  unusable one the review was created with. An unknown review and a wrong, used or cancelled invitation are refused alike. */
export function claimInvitation(
  review: ReviewSession | undefined, invitationDigest: string, repoPath: string, agentDigest: string,
): asserts review is ReviewSession {
  if (!review?.invitationDigest || !sameDigest(review.invitationDigest, invitationDigest)) {
    throw new AgentReviewError('forbidden', 'Invalid or used invitation');
  }
  requireOpen(review);
  if (review.repoPath !== repoPath) {
    throw new AgentReviewError('conflict', `This invitation is for ${review.repoPath}; run the command in that checkout`);
  }
  review.agentDigest = agentDigest;
  delete review.invitationDigest;
}

/** The comments a classic review hands to a new agent review: every unresolved one, as open, with the resolved comments
 *  its thread continues. Each gets a new id; a reply whose parent stays behind becomes a thread of its own. A line comment
 *  that lost its anchor in an older version becomes an overall one. Blank comments, which no review accepts, stay behind.
 *  `carried` holds the source ids of the unresolved comments, in order. */
export function carryComments(source: Comment[], newId: () => string): { comments: Comment[]; carried: string[] } {
  const usable = source.filter(comment => comment.text.trim());
  const byId = new Map<string | undefined, Comment>(usable.map(comment => [comment.id, comment]));
  const kept = new Set<string>();
  const carried: string[] = [];
  for (const comment of usable.filter(candidate => candidate.status !== 'resolved')) {
    carried.push(comment.id);
    for (let thread: Comment | undefined = comment; thread && !kept.has(thread.id); thread = byId.get(thread.parentId)) kept.add(thread.id);
  }
  const threads = usable.filter(comment => kept.has(comment.id));
  const ids = new Map<string | undefined, string>(threads.map(comment => [comment.id, newId()]));
  const comments = threads.map(({ id, parentId, status, ...rest }): Comment => {
    const parent = ids.get(parentId);
    return {
      ...rest,
      scope: rest.scope === 'line' && !rest.anchor ? 'overall' : rest.scope,
      id: ids.get(id)!,
      status: status === 'resolved' ? 'resolved' : 'open',
      ...(parent ? { parentId: parent } : {}),
    };
  });
  return { comments, carried };
}

/** What a waiting agent receives once the review is closed: who closed it, the reviewer's verdict and the note. */
export type ClosedResult = { kind: 'closed'; reviewId: string; closedBy: Closure['by']; verdict: Verdict | null; note: string | null };

export function closedResult(review: ReviewSession): ClosedResult {
  const { by, verdict, note } = review.closure!;
  return { kind: 'closed', reviewId: review.id, closedBy: by, verdict, note };
}

/** A valid, normalized copy of a compare target: trimmed refs, no undefined keys, no base outside branch mode.
 *  A ref may not start with "-", so Git can never read it as an option. */
export function checkTarget(value: CompareTarget): CompareTarget {
  const { mode } = value;
  if (mode !== 'uncommitted' && mode !== 'branch') throw new AgentReviewError('invalid', 'mode must be uncommitted or branch');
  if (mode === 'branch' && !value.base) throw new AgentReviewError('invalid', 'A base branch is required in branch mode');
  const ref = (field: 'base' | 'head', raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) throw new AgentReviewError('invalid', `${field} must not be empty`);
    if (trimmed.startsWith('-')) throw new AgentReviewError('invalid', `${field} must not start with "-"`);
    return trimmed;
  };
  const base = mode === 'branch' ? { base: ref('base', value.base!) } : {};
  const head = value.head === undefined ? {} : { head: ref('head', value.head) };
  return { mode, ...base, ...head };
}

export function sameTarget(a: CompareTarget, b: CompareTarget): boolean {
  return a.mode === b.mode && a.base === b.base && a.head === b.head;
}

/** The range in words, for messages to the agent and the human. `branch` names HEAD when the target has no head. */
export function describeTarget(target: CompareTarget, branch = 'HEAD'): string {
  if (target.mode === 'branch') return `${shortRef(target.head ?? branch)} against ${shortRef(target.base!)}`;
  return target.head ? `uncommitted changes against ${target.head}` : 'uncommitted changes';
}

/** Whether the target shows the working tree: every target but a commit range between two refs. */
export function includesWorkingTree(target: CompareTarget): boolean {
  return !(target.mode === 'branch' && target.head);
}

/** Whether HEAD moved between two captures of plain uncommitted changes: commits made in between are not in the diff. */
export function headMoved(before: Revision, after: Revision): boolean {
  const plain = before.target.mode === 'uncommitted' && before.target.head === undefined;
  return plain && !!before.commits && !!after.commits && before.commits.tip !== after.commits.tip;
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

/** Replies in thread order, an outcome kept only when given, so a reply in the old shape compares equal to itself. */
export function sortedReplies(replies: AgentReplyInput[]): AgentReplyInput[] {
  return replies.map(({ commentId, text, outcome }) => ({ commentId, text, ...(outcome ? { outcome } : {}) }))
    .sort((a, b) => a.commentId.localeCompare(b.commentId));
}

/** Publishes the agent's answer to a batch. Every outcome answers a thread left unchanged since the batch. */
export function publishSubmission(
  review: ReviewSession, batch: Batch, revision: Revision, replies: AgentReplyInput[], newId: () => string, summary: string | null, checks: Check[] = [],
) {
  for (const reply of replies) {
    review.replies.push({ id: newId(), batchId: batch.id, revisionId: revision.id, ...reply, author: 'agent' });
    if (review.versions[reply.commentId] === batch.versions[reply.commentId]) {
      changeThread(review, reply.commentId, { type: 'answer' });
    }
  }
  batch.submission = { revisionId: revision.id, replies, ...(summary === null ? {} : { summary }), ...(checks.length ? { checks } : {}) };
  review.revisions.push(revision);
}
