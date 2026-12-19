export type {
  AgentFeedback, AgentReply, AgentReplyInput, AgentReview, AgentReviewSummary, AgentRevision,
} from '../../domain/agent-review';
export type { AgentStatus, AgentSubmission, AgentWait } from '../../application/agent-review';

export type AgentJoin = {
  reviewId: string;
  url: string;
  agentToken: string;
  repoId: string;
  /** The checkout's top level with symlinks resolved. */
  repoPath: string;
};

/** A fresh reviewer link; the token is in the URL fragment and is never stored in plain text. */
export type AgentReviewerLink = {
  reviewId: string;
  url: string;
};
