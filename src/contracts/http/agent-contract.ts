import type { CompareTarget } from '../../domain/types';

export type {
  AgentFeedback, AgentReply, AgentReplyInput, AgentReview, AgentReviewSummary, AgentRevision, AgentRound, Closure, Verdict,
} from '../../domain/agent-review';
export type { CompareTarget, ReplyOutcome } from '../../domain/types';
export type { AgentInvitation } from '../../application/review-client';
export type { AgentClaim } from '../../application/agent-review';
export type { AgentRoundChanges, AgentStatus, AgentSubmission, AgentSubmissionInput, AgentWait } from '../../application/agent-review';

export type AgentJoin = {
  reviewId: string;
  url: string;
  agentToken: string;
  repoId: string;
  /** The checkout's top level with symlinks resolved. */
  repoPath: string;
  /** The range the new review compares. */
  target: CompareTarget;
  /** The branch checked out when the review started, or HEAD when detached. */
  branch: string;
};

/** A fresh reviewer link; the token is in the URL fragment and is never stored in plain text. */
export type AgentReviewerLink = {
  reviewId: string;
  url: string;
};
