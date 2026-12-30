import type { AgentReview, Closure } from '../../../../domain/agent-review';

/** How a closed agent review ended, in a few words. */
function closedText(closure: Closure | null): string {
  if (closure?.by === 'agent') return 'Closed by the agent';
  if (closure?.verdict === 'approved') return 'Approved';
  if (closure?.verdict === 'approved-commit') return 'Approved, commit requested';
  if (closure?.verdict === 'dismissed') return 'Closed without approval';
  return 'Closed';
}

type State = { kind: 'connected' | 'idle' | 'invited' | 'closed' | 'problem'; label: string };

/** The agent's state as the review shows it. Red is kept for a review that could not be loaded: an agent that is not
 *  waiting (it may be working on a batch) or has not joined yet is no error. */
function state(agent: AgentReview | null, failed: boolean): State {
  if (!agent) return failed ? { kind: 'problem', label: 'The review could not be loaded' } : { kind: 'idle', label: 'Loading the review' };
  if (agent.closed) return { kind: 'closed', label: `Agent review · ${closedText(agent.closure).toLowerCase()}` };
  if (agent.awaitingAgent) return { kind: 'invited', label: 'Agent not joined: waiting for an agent to join' };
  if (agent.agentConnected) return { kind: 'connected', label: 'Agent connected' };
  return { kind: 'idle', label: 'Agent not waiting' };
}

/** The agent's state in the top bar: a dot, with its words in the tooltip and for screen readers. */
export function AgentStatus({ agent, failed }: { agent: AgentReview | null; failed: boolean }) {
  const { kind, label } = state(agent, failed);
  return (
    <span class="agent-status" role="status" aria-label={label} title={label}>
      <span class={`status-dot ${kind}`} aria-hidden="true" />
    </span>
  );
}
