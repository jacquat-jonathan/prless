import {
  activeBatch, addReviewerDigest, AgentReviewError, areChecks, blocksInvitation, carryComments, changeThread, checkTarget, claimInvitation, closedResult, closeReview, hasCredential, headMoved, isReplyOutcome, isVerdict,
  optionalText, publicReview, publishBatch, publishSubmission, roundRevisions,
  requireOpen, sameTarget, sortedReplies, summarizeReview,
  type AgentFeedback, type AgentReplyInput, type AgentReviewSummary, type ClosedResult, type Closure, type Commits, type ReviewSession, type Revision,
  type Verdict,
} from '../domain/agent-review';
import { addNotes, currentNotes, dismissNotes, type AgentNoteInput } from '../domain/notes';
import { suggestionOf } from '../domain/suggestion';
import { currentViewed } from '../domain/viewed';
import { createComment, threadBefore, type CommentCommand, type CommentInput } from '../domain/comment';
import type { Check, Comment, CompareTarget, FileDiff } from '../domain/types';

export type AgentWait =
  | { kind: 'batch'; reviewId: string; batch: AgentFeedback }
  | ClosedResult
  /** A newer wait on the same review took over; this one delivered nothing. */
  | { kind: 'superseded'; reviewId: string }
  | { kind: 'pending' };
/** A review as the agent sees it, with whether a reviewer page asked for it lately. */
/** `notesWanted`: the user turned self-review notes on and this review has none yet. */
export type AgentStatus = AgentReviewSummary & { reviewerConnected: boolean; notesWanted: boolean };
/** A review in the page's list of everything there is to review. */
export type ReviewListing = AgentReviewSummary & { awaitingAgent: boolean; agentConnected: boolean; verdict: Verdict | null };
/** The agent's answer to a batch: one reply per thread it answers, an optional Markdown summary of the round, and the
 *  checks it ran. */
export type AgentSubmissionInput = { replies: AgentReplyInput[]; summary?: string; checks?: Check[] };
/** `warning` tells the agent something about the round it should pass on, such as commits left out of the diff. */
export type AgentSubmission = { kind: 'submitted'; reviewId: string; batchId: string; revisionId: string; warning?: string };

/** What the agent changed during one round: the files between the snapshot sent and the one that answered,
 *  or `unavailable` when either snapshot is missing (rounds recorded before snapshots, or a failed one). */
export type AgentRoundChanges =
  | { kind: 'changes'; batchId: string; number: number; sentAt: string; answeredAt: string; files: FileDiff[] }
  | { kind: 'unavailable'; batchId: string; number: number };

export type AgentReviewStorage = {
  load(id: string): Promise<ReviewSession | undefined>;
  save(review: ReviewSession): Promise<void>;
  /** Every stored review that can be read; unreadable ones are left out. */
  list: () => Promise<ReviewSession[]>;
  /** The same reviews, each reduced once per change of its file: reading them all again and again would be slow. */
  summaries<T>(project: (review: ReviewSession) => T): Promise<T[]>;
};

/** A review the reviewer's page started for an agent to join: the page's reviewer token and the one-time invitation,
 *  `<review id>.<code>`. `carried` holds the ids of the page's comments now in the review. */
export type AgentInvite = { reviewId: string; reviewerToken: string; invitation: string; target: CompareTarget; carried: string[] };
/** What the agent gets for an invitation: its own credential for the review, created at the claim. */
export type AgentClaim = { reviewId: string; agentToken: string; repoId: string; repoPath: string; target: CompareTarget; branch: string };
/** The comments and viewed files of the review the page comes from. */
export type InviteSource = { comments: Comment[]; viewed: Record<string, string> };
export type Capture = { patch: string; branch: string; files: FileDiff[]; commits: Commits };
type Role = 'agent' | 'reviewer';
type Dependencies = {
  storage: AgentReviewStorage;
  capture: (path: string, target: CompareTarget) => Promise<Capture>;
  /** The id of a snapshot of what `target` shows, kept outside the repository, or null when none could be taken. */
  snapshotTree: (path: string, reviewId: string, target: CompareTarget) => Promise<string | null>;
  /** The files that differ between two snapshots of a review. */
  compareTrees: (path: string, reviewId: string, from: string, to: string) => Promise<FileDiff[]>;
  reanchor: (comment: Comment, files: FileDiff[]) => Comment;
  newId: () => string;
  now: () => string;
  issueToken: () => string;
  digest: (token: string) => string;
  waitMs?: number;
  /** Whether the user wants agents to annotate their own changes. */
  notesEnabled: () => boolean;
  /** Milliseconds since the epoch, for presence windows. */
  clock?: () => number;
  // Owned by the service's composition root. Each review entry is removed when its last transaction settles.
  pendingTransactions: Map<string, Promise<unknown>>;
};

export function createAgentReviews(dependencies: Dependencies) {
  const { storage, capture, reanchor, newId, now, issueToken, digest } = dependencies;
  const queued = dependencies.pendingTransactions;
  const clock = dependencies.clock ?? (() => Date.now());
  // One waiter per review: a newer wait supersedes the one before it.
  const waiting = new Map<string, { wake: () => void; superseded: boolean }>();
  // When the agent last waited, and when a reviewer page last asked for the review.
  const lastSeen = new Map<string, number>();
  const reviewerSeen = new Map<string, number>();

  async function load(id: string, role: Role, token: string): Promise<ReviewSession> {
    const review = await storage.load(id);
    if (!review) throw new AgentReviewError('missing', 'Unknown review');
    if (!token || !hasCredential(review, role, digest(token))) throw new AgentReviewError('forbidden', 'Invalid review credentials');
    return review;
  }

  function serialize<T>(id: string, action: () => Promise<T>): Promise<T> {
    const result = (queued.get(id) ?? Promise.resolve()).catch(() => undefined).then(action);
    queued.set(id, result);
    return result.finally(() => {
      if (queued.get(id) === result) queued.delete(id);
    });
  }

  function revision(snapshot: Capture, target: CompareTarget, tree: string | null): Revision {
    return {
      id: newId(), branch: snapshot.branch, patch: snapshot.patch, target, commits: snapshot.commits, capturedAt: now(),
      ...(tree === null ? {} : { tree }),
    };
  }

  /** A batch or an answer is recorded whether or not its snapshot could be taken; without one, its round cannot be shown. */
  function snapshot(review: ReviewSession, target: CompareTarget): Promise<string | null> {
    return dependencies.snapshotTree(review.repoPath, review.id, target).catch(() => null);
  }

  const agentConnected = (id: string) => waiting.has(id) || clock() - (lastSeen.get(id) ?? -Infinity) < 3_000;
  const wantsNotes = (review: ReviewSession) => !review.closure && !review.notes?.length && dependencies.notesEnabled();

  function edit<T>(id: string, token: string, mutate: (review: ReviewSession) => T): Promise<T> {
    return serialize(id, async () => {
      const review = await load(id, 'reviewer', token);
      requireOpen(review);
      const value = mutate(review);
      await storage.save(review);
      return value;
    });
  }

  /** Closes a review once and wakes its wait; a review already closed keeps its closure and is not saved again. */
  async function finish(review: ReviewSession, closure: Closure): Promise<{ closed: true; closure: Closure }> {
    if (!review.closure) {
      closeReview(review, closure);
      await storage.save(review);
    }
    waiting.get(review.id)?.wake();
    return { closed: true, closure: review.closure! };
  }

  async function delivery(id: string, token: string): Promise<AgentWait> {
    return serialize(id, async () => {
      const review = await load(id, 'agent', token);
      if (review.closure) return closedResult(review);
      const batch = activeBatch(review);
      if (!batch) return { kind: 'pending' };
      if (!batch.delivered) {
        batch.delivered = true;
        await storage.save(review);
      }
      return {
        kind: 'batch', reviewId: id,
        batch: {
          id: batch.id, revisionId: batch.revisionId,
          // A reply alone does not say what it answers: the agent gets the thread before it.
          comments: batch.comments.map(comment => {
            const thread = threadBefore(comment, review.comments, review.replies);
            const suggestion = suggestionOf(comment);
            return { ...comment, ...(thread.length ? { thread } : {}), ...(suggestion ? { suggestion } : {}) };
          }),
        },
      };
    });
  }

  return {
    async join(repoId: string, repoPath: string, requested: CompareTarget = { mode: 'uncommitted' }) {
      const target = checkTarget(requested);
      const agentToken = issueToken();
      const reviewerToken = issueToken();
      const initial = revision(await capture(repoPath, target), target, null);
      const review: ReviewSession = {
        id: newId(), repoId, repoPath, agentDigest: digest(agentToken), reviewerDigests: [digest(reviewerToken)],
        closure: null, target, comments: [], versions: {}, viewed: {}, revisions: [initial], batches: [], replies: [],
      };
      await storage.save(review);
      return { reviewId: review.id, agentToken, reviewerToken, target, branch: initial.branch, notesWanted: wantsNotes(review) };
    },
    /** The reviewer's page starts a review of its checkout for an agent to join, with its unresolved comments. The review
     *  has no agent until one claims the invitation. A checkout an agent already reviews gets no second open review. */
    async invite(repoId: string, repoPath: string, requested: CompareTarget, source: InviteSource): Promise<AgentInvite> {
      const target = checkTarget(requested);
      const open = (await storage.list()).find(review => blocksInvitation(review, repoPath));
      if (open) {
        throw new AgentReviewError('conflict', `This checkout already has an open agent review (${open.id}). Get its link with prless --agent open ${open.id}, or end it with prless --agent close ${open.id}.`);
      }
      const reviewerToken = issueToken();
      const code = issueToken();
      const initial = revision(await capture(repoPath, target), target, null);
      const { comments, carried } = carryComments(source.comments, newId);
      const review: ReviewSession = {
        id: newId(), repoId, repoPath,
        // No agent yet: this token is never handed out, and no agent credential is accepted until the claim replaces it.
        agentDigest: digest(issueToken()), invitationDigest: digest(code), reviewerDigests: [digest(reviewerToken)],
        closure: null, target, comments, versions: Object.fromEntries(comments.map(comment => [comment.id, 1])),
        viewed: { ...source.viewed }, revisions: [initial], batches: [], replies: [],
      };
      await storage.save(review);
      return { reviewId: review.id, reviewerToken, invitation: `${review.id}.${code}`, target, carried };
    },
    /** The agent presents the invitation, once, from the review's checkout, and gets a new agent token. */
    claim(id: string, code: string, repoPath: string): Promise<AgentClaim> {
      return serialize(id, async () => {
        const review = await storage.load(id);
        const agentToken = issueToken();
        claimInvitation(review, digest(code), repoPath, digest(agentToken));
        await storage.save(review);
        return { reviewId: id, agentToken, repoId: review.repoId, repoPath, target: review.target, branch: review.revisions.at(-1)!.branch };
      });
    },
    async inspect(id: string, token: string) {
      const review = await load(id, 'reviewer', token);
      reviewerSeen.set(id, clock());
      return { ...publicReview(review), agentConnected: agentConnected(id) };
    },
    /** The changes of one answered round, for the reviewer; it only reads, so it waits for nothing. */
    async roundChanges(id: string, token: string, batchId: string): Promise<AgentRoundChanges> {
      const review = await load(id, 'reviewer', token);
      const { number, from, to } = roundRevisions(review, batchId);
      if (!from.tree || !to.tree) return { kind: 'unavailable', batchId, number };
      const files = await dependencies.compareTrees(review.repoPath, review.id, from.tree, to.tree);
      return { kind: 'changes', batchId, number, sentAt: from.capturedAt, answeredAt: to.capturedAt, files };
    },
    async status(id: string, token: string): Promise<AgentStatus> {
      const review = await load(id, 'agent', token);
      const reviewerConnected = clock() - (reviewerSeen.get(id) ?? -Infinity) < 90_000;
      return { ...summarizeReview(review), reviewerConnected, notesWanted: wantsNotes(review) };
    },
    /** Every review, for the page of the user who owns them all. */
    async listings(): Promise<ReviewListing[]> {
      const listed = await storage.summaries((review) => ({
        ...summarizeReview(review), awaitingAgent: review.invitationDigest !== undefined, verdict: review.closure?.verdict ?? null,
      }));
      return listed.map((review) => ({ ...review, agentConnected: agentConnected(review.reviewId) }));
    },
    /** A reviewer link for the user's own page, which needs no credential of the review. */
    openAsOwner(id: string) {
      return serialize(id, async () => {
        const review = await storage.load(id);
        if (!review) throw new AgentReviewError('missing', 'Unknown review');
        const reviewerToken = issueToken();
        addReviewerDigest(review, digest(reviewerToken));
        await storage.save(review);
        return { reviewerToken, repoId: review.repoId };
      });
    },
    /** The agent points out parts of its own changes; refused unless the user turned that on. */
    addNotes(id: string, token: string, notes: AgentNoteInput[]) {
      return serialize(id, async () => {
        const review = await load(id, 'agent', token);
        requireOpen(review);
        if (!dependencies.notesEnabled()) throw new AgentReviewError('conflict', 'The user has not turned on self-review notes');
        const { files } = await capture(review.repoPath, review.target);
        const added = addNotes(review, notes, files, () => ({ id: newId(), createdAt: now() }));
        await storage.save(review);
        return { added };
      });
    },
    dismissNotes(id: string, token: string, ids: string[]) {
      return edit(id, token, review => dismissNotes(review, ids));
    },
    issueReviewerLink(id: string, token: string) {
      return serialize(id, async () => {
        const review = await load(id, 'agent', token);
        const reviewerToken = issueToken();
        addReviewerDigest(review, digest(reviewerToken));
        await storage.save(review);
        return { reviewerToken, repoId: review.repoId };
      });
    },
    async checkRepo(id: string, token: string, repoId: string) {
      if ((await load(id, 'reviewer', token)).repoId !== repoId) {
        throw new AgentReviewError('missing', 'Review does not belong to this repository');
      }
    },
    snapshot(id: string, token: string) {
      return serialize(id, async () => {
        const review = await load(id, 'reviewer', token);
        const { files, branch } = await capture(review.repoPath, review.target);
        const viewed = currentViewed(review.viewed, files);
        if (viewed !== review.viewed) {
          review.viewed = viewed;
          await storage.save(review);
        }
        return { files, viewed, branch, comments: review.comments.map(comment => reanchor(comment, files)), notes: currentNotes(review.notes ?? [], files) };
      });
    },
    /** The reviewer changes the compared range between rounds; a batch out keeps the range it was sent with. */
    setTarget(id: string, token: string, requested: CompareTarget) {
      return serialize(id, async () => {
        const review = await load(id, 'reviewer', token);
        requireOpen(review);
        const target = checkTarget(requested);
        if (activeBatch(review)) {
          throw new AgentReviewError('conflict', 'The compared range can change once the agent answers the current batch');
        }
        if (!sameTarget(review.target, target)) {
          review.target = target;
          await storage.save(review);
        }
        return { target };
      });
    },
    addComment(id: string, token: string, input: CommentInput) {
      return edit(id, token, review => {
        const comment = createComment(input, { id: newId(), createdAt: now() });
        review.comments.push(comment);
        review.versions[comment.id] = 1;
        return comment;
      });
    },
    changeComments(id: string, token: string, ids: string[], command: CommentCommand) {
      return edit(id, token, review => ids.map(commentId => changeThread(review, commentId, command)));
    },
    setViewed(id: string, token: string, path: string, hash: string | null) {
      return edit(id, token, review => {
        if (hash === null) delete review.viewed[path];
        else review.viewed = { ...review.viewed, [path]: hash };
      });
    },
    send(id: string, token: string, commentIds: string[]) {
      return serialize(id, async () => {
        const review = await load(id, 'reviewer', token);
        requireOpen(review);
        const ids = Array.from(new Set(commentIds)).sort();
        const existing = activeBatch(review);
        if (existing) {
          if (JSON.stringify(existing.comments.map(comment => comment.id).sort()) === JSON.stringify(ids)) {
            return { batchId: existing.id, revisionId: existing.revisionId };
          }
          throw new AgentReviewError('conflict', 'The agent must submit the current batch before another can be sent');
        }
        const selected = review.comments.filter(comment => ids.includes(comment.id) && comment.status === 'open');
        if (!ids.length || selected.length !== ids.length) {
          throw new AgentReviewError('invalid', 'A batch must contain open comments from this review');
        }
        const captureSent = await capture(review.repoPath, review.target);
        const captured = revision(captureSent, review.target, await snapshot(review, review.target));
        const batch = {
          id: newId(), revisionId: captured.id, target: review.target, versions: {}, delivered: false,
          comments: selected.map(comment => reanchor(comment, captureSent.files)),
        };
        publishBatch(review, batch, captured);
        await storage.save(review);
        waiting.get(id)?.wake();
        return { batchId: batch.id, revisionId: captured.id };
      });
    },
    async wait(id: string, token: string, signal: AbortSignal): Promise<AgentWait> {
      await load(id, 'agent', token);
      if (signal.aborted) return { kind: 'pending' };
      lastSeen.set(id, clock());
      let wake!: () => void;
      const ready = new Promise<void>(resolve => { wake = resolve; });
      const entry = { wake, superseded: false };
      const previous = waiting.get(id);
      if (previous) {
        previous.superseded = true;
        previous.wake();
      }
      waiting.set(id, entry);
      signal.addEventListener('abort', wake, { once: true });
      const timeout = setTimeout(wake, dependencies.waitMs ?? 20_000);
      try {
        let result = await delivery(id, token);
        if (result.kind === 'pending') {
          await ready;
          if (!signal.aborted && !entry.superseded) result = await delivery(id, token);
        }
        return entry.superseded ? { kind: 'superseded', reviewId: id } : result;
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', wake);
        if (waiting.get(id) === entry) waiting.delete(id);
        if (!signal.aborted) lastSeen.set(id, clock());
      }
    },
    submit(id: string, token: string, batchId: string, input: AgentSubmissionInput): Promise<AgentSubmission> {
      return serialize(id, async () => {
        const review = await load(id, 'agent', token);
        const batch = review.batches.find(candidate => candidate.id === batchId);
        if (!batch) throw new AgentReviewError('missing', 'Unknown batch');
        if (input.replies.some(reply => reply.outcome !== undefined && !isReplyOutcome(reply.outcome))) {
          throw new AgentReviewError('invalid', 'outcome must be fixed, wont-fix or question');
        }
        const replies = sortedReplies(input.replies);
        const summary = optionalText(input.summary, 'Summary');
        const checks = input.checks ?? [];
        if (!areChecks(checks)) throw new AgentReviewError('invalid', 'checks must be at most 20 { name, status: passed, failed or skipped, detail? }');
        if (batch.submission) {
          if (JSON.stringify(batch.submission.replies) !== JSON.stringify(replies) || (batch.submission.summary ?? null) !== summary
            || JSON.stringify(batch.submission.checks ?? []) !== JSON.stringify(checks)) {
            throw new AgentReviewError('conflict', 'This batch already has a different submission');
          }
          return { kind: 'submitted', reviewId: id, batchId, revisionId: batch.submission.revisionId };
        }
        requireOpen(review);
        const threadIds = new Set(replies.map(reply => reply.commentId));
        if (threadIds.size !== replies.length || replies.some(reply =>
          !reply.text.trim() || !batch.comments.some(comment => comment.id === reply.commentId),
        )) {
          throw new AgentReviewError('invalid', 'Replies must be nonempty and refer to distinct threads in the batch');
        }
        const captured = revision(await capture(review.repoPath, batch.target), batch.target, await snapshot(review, batch.target));
        const sent = review.revisions.find(candidate => candidate.id === batch.revisionId)!;
        publishSubmission(review, batch, captured, replies, newId, summary, checks);
        await storage.save(review);
        const result: AgentSubmission = { kind: 'submitted', reviewId: id, batchId, revisionId: captured.id };
        if (!headMoved(sent, captured)) return result;
        return {
          ...result,
          warning: 'HEAD moved since this batch was sent, and this review compares uncommitted changes, so your commits are not in the diff. Ask the reviewer to compare the branch with its base.',
        };
      });
    },
    /** The agent ends the review, for example when the user asks it to stop. It never carries a verdict. */
    closeByAgent(id: string, token: string, input: { note?: string }): Promise<{ closed: true; closure: Closure }> {
      return serialize(id, async () => {
        const review = await load(id, 'agent', token);
        return finish(review, { by: 'agent', verdict: null, note: optionalText(input.note, 'Note'), at: now() });
      });
    },
    /** The reviewer closes the review with a verdict and an optional note; a review already closed keeps its closure. */
    close(id: string, token: string, input: { verdict: Verdict; note?: string }): Promise<{ closed: true; closure: Closure }> {
      return serialize(id, async () => {
        const review = await load(id, 'reviewer', token);
        if (!isVerdict(input.verdict)) throw new AgentReviewError('invalid', 'verdict must be approved, approved-commit or dismissed');
        return finish(review, { by: 'reviewer', verdict: input.verdict, note: optionalText(input.note, 'Note'), at: now() });
      });
    },
  };
}
