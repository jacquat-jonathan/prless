export type { AgentFeedback, AgentReply, AgentReplyInput, AgentReview, AgentRevision } from '../../domain/agent-review';
export type { AgentSubmission, AgentWait } from '../../application/agent-review';

export type AgentJoin = {
  reviewId: string;
  url: string;
  agentToken: string;
};
