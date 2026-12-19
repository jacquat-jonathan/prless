// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { AgentReview } from '../../src/contracts/http/agent-contract';
import { createSession, type SessionClient } from '../../src/application/session';

const api = vi.hoisted(() => ({ inspect: vi.fn(), send: vi.fn(), close: vi.fn(), setTarget: vi.fn() }));
import { createBrowserSession } from '../../src/bootstrap/browser';
import { App } from '../../src/adapters/in/preact/App';

afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); history.replaceState(null, '', '/'); vi.clearAllMocks(); });
const file = { path: 'a.txt', hash: 'h', status: 'modified' as const, added: 1, removed: 0, hunks: [], collapsedByDefault: false };
function harness() {
  const comment = { id: 'one', scope: 'overall' as const, text: 'Feedback', status: 'open' as const, outdated: false, createdAt: '2026-01-01' };
  const agent: AgentReview = { id: 'review', repoId: 'repo', closed: false, closure: null, target: { mode: 'uncommitted' }, activeBatchId: null, revisions: [], replies: [], rounds: [] };
  const client: SessionClient = {
    repos: vi.fn().mockResolvedValue([{ id: 'repo', path: '/repo', name: 'Repository' }]),
    branches: vi.fn().mockResolvedValue({ local: [], remote: [], defaultBase: null }),
    diff: vi.fn().mockResolvedValue({ branch: 'main', files: [file], comments: [comment], viewed: {} }),
    subscribe: vi.fn().mockReturnValue(vi.fn()), addRepo: vi.fn(), addComment: vi.fn(), editComment: vi.fn(),
    deleteComment: vi.fn(), changeCommentStatus: vi.fn(), setViewed: vi.fn(),
  };
  history.replaceState(null, '', '/?repo=repo&review=review#reviewer=secret');
  api.inspect.mockResolvedValue(agent); api.send.mockResolvedValue({ batchId: 'batch', revisionId: 'revision' }); api.close.mockResolvedValue({ closed: true }); api.setTarget.mockReset();
  render(<App session={createSession(client, { agent: api, preferred: 'repo' })} />);
  return { client, agent };
}
it('keeps the capability in tab storage and sends only visible open comments', async () => {
  const { agent } = harness();
  await screen.findByText('Feedback');
  expect(screen.queryByText('Copy as prompt (1)')).toBeNull(); expect(screen.queryByLabelText('Repo')).toBeNull();
  api.inspect.mockResolvedValue({ ...agent, activeBatchId: 'batch' });
  fireEvent.click(screen.getByRole('button', { name: 'Send to agent (1)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send batch (1)' }));
  await waitFor(() => expect(api.send).toHaveBeenCalledWith(['one']));
  await screen.findByText(/Waiting for agent/);
  expect((screen.getByRole('button', { name: 'Send to agent (1)' }) as HTMLButtonElement).disabled).toBe(true);
});
it('shows an error for a failed send, allows retry, and renders closed reviews read-only', async () => {
  const { agent } = harness();
  await screen.findByText('Feedback');
  api.send.mockRejectedValueOnce(new Error('Network failed'));
  fireEvent.click(screen.getByRole('button', { name: 'Send to agent (1)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send batch (1)' }));
  await screen.findByRole('alert'); expect(screen.getByRole('alert').textContent).toContain('Network failed');
  api.inspect.mockResolvedValue({ ...agent, closed: true });
  fireEvent.click(screen.getByText('Close review'));
  await screen.findByRole('status', { name: /Agent review.*closed/ });
  expect((screen.getByRole('button', { name: 'General comment' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByText('Close review') as HTMLButtonElement).disabled).toBe(true);
  // The filters still work on a closed review, but files can no longer be marked as viewed.
  const showResolved = screen.getByLabelText('Show resolved') as HTMLInputElement;
  expect(showResolved.matches(':disabled')).toBe(false);
  expect((screen.getByLabelText('Filter files') as HTMLInputElement).matches(':disabled')).toBe(false);
  expect(screen.getAllByTitle('Mark as viewed').every((box) => (box as HTMLInputElement).disabled)).toBe(true);
  expect(document.querySelector('.content-lock')?.matches(':disabled')).toBe(true);
});
it('changes the compared range through the review and locks it while a batch is out or the review is closed', async () => {
  const { agent, client } = harness();
  const { branches, diff } = client as unknown as Record<'branches' | 'diff', ReturnType<typeof vi.fn>>;
  branches.mockResolvedValue({ local: ['main', 'feature'], remote: [], defaultBase: 'main' });
  await screen.findByText('Feedback');
  const uncommitted = () => screen.getByRole('button', { name: 'Uncommitted vs HEAD' }) as HTMLButtonElement;
  const branch = () => screen.getByRole('button', { name: 'Branch vs base' }) as HTMLButtonElement;
  expect(branch().disabled).toBe(false);
  expect(branch().title).toBe('');
  api.setTarget.mockResolvedValue({ target: { mode: 'branch', base: 'main' } });
  api.inspect.mockResolvedValue({ ...agent, target: { mode: 'branch', base: 'main' } });
  fireEvent.click(branch());
  await waitFor(() => expect(api.setTarget).toHaveBeenCalledWith({ mode: 'branch', base: 'main' }));
  await waitFor(() => expect(diff).toHaveBeenLastCalledWith('repo', { mode: 'branch', base: 'main' }));

  api.inspect.mockResolvedValue({ ...agent, target: { mode: 'branch', base: 'main' }, activeBatchId: 'batch' });
  fireEvent.click(screen.getByRole('button', { name: 'Send to agent (1)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send batch (1)' }));
  await screen.findByText(/Waiting for agent/);
  const busy = 'The agent is working on a batch; the compared range can change once it answers.';
  for (const control of [uncommitted(), branch(), screen.getByRole('combobox', { name: 'Base' }) as HTMLButtonElement]) {
    expect(control.disabled).toBe(true);
    expect(control.title).toBe(busy);
  }
  expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(false);

  api.inspect.mockResolvedValue({ ...agent, target: { mode: 'branch', base: 'main' }, closed: true, closure: { by: 'reviewer', verdict: null, note: null, at: null } });
  fireEvent.click(screen.getByText('Close review'));
  await screen.findByRole('status', { name: /Agent review.*closed/ });
  expect(uncommitted().disabled).toBe(true);
  expect(uncommitted().title).toBe('This review is closed.');
});
it('requests the original capability when a reviewer link has no token', () => {
  history.replaceState(null, '', '/?repo=repo&review=missing');
  render(<App session={createBrowserSession()} />);
  expect(screen.getByText('This tab has no reviewer token for review missing. Ask the agent to reopen it, or run prless --agent open missing.')).toBeTruthy();
  expect(api.inspect).not.toHaveBeenCalled();
});
it('renders replies under their matching thread and preserves review status actions', async () => {
  const { agent } = harness();
  api.inspect.mockResolvedValue({ ...agent, replies: [
    { id: 'reply', commentId: 'one', batchId: 'batch', revisionId: 'revision', text: 'Applied change', author: 'agent' },
    { id: 'unrelated', commentId: 'other', batchId: 'batch', revisionId: 'revision', text: 'Different thread', author: 'agent' },
  ] });
  await waitFor(() => expect(api.inspect).toHaveBeenCalled());
  // A later inspection discovers replies even when no Git event is received.
  await screen.findByText('Applied change', {}, { timeout: 4000 });
  expect(screen.queryByText('Different thread')).toBeNull();
  expect(screen.getByText('Agent')).toBeTruthy();
  expect(screen.getByText('Resolve')).toBeTruthy();
});
it('reports an inspection error and keeps actions disabled until the review is known', async () => {
  history.replaceState(null, '', '/?repo=repo&review=review#reviewer=secret');
  api.inspect.mockRejectedValue(new Error('Review unavailable'));
  const client: SessionClient = {
    repos: vi.fn().mockResolvedValue([{ id: 'repo', path: '/repo', name: 'Repository' }]),
    branches: vi.fn().mockResolvedValue({ local: [], remote: [], defaultBase: null }),
    diff: vi.fn().mockResolvedValue({ branch: 'main', files: [], comments: [], viewed: {} }),
    subscribe: vi.fn().mockReturnValue(vi.fn()), addRepo: vi.fn(), addComment: vi.fn(), editComment: vi.fn(), deleteComment: vi.fn(), changeCommentStatus: vi.fn(), setViewed: vi.fn(),
  };
  render(<App session={createSession(client, { agent: api, preferred: 'repo' })} />);
  expect((screen.getByText('Close review') as HTMLButtonElement).disabled).toBe(true);
  await screen.findByText('Review unavailable');
  expect((screen.getByRole('button', { name: /Send to agent/ }) as HTMLButtonElement).disabled).toBe(true);
});

it('moves a URL capability to tab-local storage and restores it after reload', () => {
  history.replaceState(null, '', '/?repo=repo&review=review#reviewer=secret');
  const first = createBrowserSession();
  expect(location.hash).toBe('');
  expect(sessionStorage.getItem('reviewer.agent.review')).toBe('secret');
  expect(first.getState().agentMode).toBe(true);
  const restored = createBrowserSession();
  expect(restored.getState().bindingMissing).toBe(false);
  first.dispose(); restored.dispose();
});

it.each(['null', '[]', '42', '{"repoId":1,"mode":"invalid","base":false}', '{'])('handles historical saved view %s', (value) => {
  localStorage.setItem('reviewer.view', value);
  const session = createBrowserSession();
  expect(session.getState().bindingMissing).toBe(false);
  expect(session.getState().agentMode).toBe(false);
  session.dispose();
});
it('shows the rounds card with outcome badges once the agent answers', async () => {
  const { agent } = harness();
  await screen.findByText('Feedback');
  expect(screen.queryByRole('region', { name: 'Agent rounds' })).toBeNull();
  api.inspect.mockResolvedValue({
    ...agent,
    replies: [{ id: 'reply', commentId: 'one', batchId: 'batch', revisionId: 'answer', text: 'Renamed', author: 'agent', outcome: 'fixed' }],
    rounds: [{ batchId: 'batch', number: 1, sentRevisionId: 'sent', submittedRevisionId: 'answer', summary: 'Renamed the helper.' }],
  });
  const rounds = await screen.findByRole('region', { name: 'Agent rounds' }, { timeout: 4000 });
  expect(rounds.textContent).toContain('Round 1 · Agent');
  expect(rounds.textContent).toContain('1 fixed');
  expect(rounds.textContent).toContain('Renamed the helper.');
  expect(rounds.closest('main')?.firstElementChild).toBe(rounds);
  expect(screen.getByText('Fixed').className).toBe('badge outcome-fixed');
});
