// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/preact';
import { AgentStatus } from '../../src/adapters/in/preact/components/AgentStatus';
import type { AgentReview, Closure } from '../../src/domain/agent-review';

afterEach(cleanup);

const review = (part: Partial<AgentReview> = {}): AgentReview => ({
  id: 'review', repoId: 'repo', closed: false, closure: null, target: { mode: 'uncommitted' }, activeBatchId: null,
  awaitingAgent: false, revisions: [], replies: [], rounds: [], ...part,
});
const closed = (closure: Partial<Closure>) => review({ closed: true, closure: { by: 'reviewer', verdict: null, note: null, at: null, ...closure } });

// Each state in words next to its dot, never by colour alone; red only when the review could not be loaded.
it.each([
  ['an agent waiting', review({ agentConnected: true }), 'Agent connected', 'Agent connected', 'connected'],
  ['no agent waiting', review(), 'Agent not waiting', 'Agent not waiting', 'idle'],
  ['a batch out and no agent waiting', review({ activeBatchId: 'batch' }), 'Agent not waiting', 'Agent not waiting', 'idle'],
  ['an invitation no agent has claimed', review({ awaitingAgent: true, agentConnected: true }), 'Agent not joined', 'Agent not joined: waiting for an agent to join', 'invited'],
  ['a review closed with approval', closed({ verdict: 'approved' }), 'Approved', 'Agent review · approved', 'closed'],
  ['a review closed with a commit asked', closed({ verdict: 'approved-commit' }), 'Approved, commit requested', 'Agent review · approved, commit requested', 'closed'],
  ['a review closed without approval', closed({ verdict: 'dismissed' }), 'Closed without approval', 'Agent review · closed without approval', 'closed'],
  ['a review the agent closed', closed({ by: 'agent' }), 'Closed by the agent', 'Agent review · closed by the agent', 'closed'],
  ['a review closed without a verdict', closed({}), 'Closed', 'Agent review · closed', 'closed'],
  ['a closed review still marked as waiting', { ...closed({ verdict: 'dismissed' }), awaitingAgent: true }, 'Closed without approval', 'Agent review · closed without approval', 'closed'],
  ['a review not loaded yet', null, 'Loading…', 'Loading the review', 'idle'],
] as const)('labels %s', (_, agent, text, name, kind) => {
  render(<AgentStatus agent={agent} failed={false} />);
  const status = screen.getByRole('status', { name });
  expect(status.textContent).toBe(text);
  expect(status.title).toBe(name);
  expect(status.querySelector('.status-dot')?.className).toBe(`status-dot ${kind}`);
});

it('shows a review that could not be loaded as the one problem state', () => {
  render(<AgentStatus agent={null} failed />);
  const status = screen.getByRole('status', { name: 'The review could not be loaded' });
  expect(status.textContent).toBe('Not loaded');
  expect(status.querySelector('.status-dot')?.className).toBe('status-dot problem');
});
