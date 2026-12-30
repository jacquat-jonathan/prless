// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import type { AgentReview } from '../../src/contracts/http/agent-contract';
import { createSession, invitationCommand, invitationMessage, type SessionClient } from '../../src/application/session';

const api = vi.hoisted(() => ({ inspect: vi.fn(), send: vi.fn(), close: vi.fn(), dismissNotes: vi.fn(), setTarget: vi.fn(), round: vi.fn() }));
import { createBrowserSession } from '../../src/bootstrap/browser';
import { App } from '../../src/adapters/in/preact/App';

afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); history.replaceState(null, '', '/'); vi.clearAllMocks(); });
const file = { path: 'a.txt', hash: 'h', status: 'modified' as const, added: 1, removed: 0, hunks: [], collapsedByDefault: false };
function harness() {
  const comment = { id: 'one', scope: 'overall' as const, text: 'Feedback', status: 'open' as const, outdated: false, createdAt: '2026-01-01' };
  const agent: AgentReview = { id: 'review', repoId: 'repo', closed: false, closure: null, target: { mode: 'uncommitted' }, activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds: [] };
  const client: SessionClient = {
    repos: vi.fn().mockResolvedValue([{ id: 'repo', path: '/repo', name: 'Repository' }]),
    branches: vi.fn().mockResolvedValue({ local: [], remote: [], defaultBase: null }),
    diff: vi.fn().mockResolvedValue({ branch: 'main', files: [file], comments: [comment], viewed: {} }),
    subscribe: vi.fn().mockReturnValue(vi.fn()), addRepo: vi.fn(), addComment: vi.fn(), editComment: vi.fn(),
    deleteComment: vi.fn(), changeCommentStatus: vi.fn(), setViewed: vi.fn(),
  };
  history.replaceState(null, '', '/?repo=repo&review=review#reviewer=secret');
  api.inspect.mockResolvedValue(agent); api.send.mockResolvedValue({ batchId: 'batch', revisionId: 'revision' }); api.close.mockResolvedValue({ closed: true, closure: { by: 'reviewer', verdict: 'approved', note: null, at: null } }); api.setTarget.mockReset();
  render(<App session={createSession(client, { agent: api, preferred: 'repo' })} />);
  return { client, agent };
}
/** Picks a verdict in the top bar's close menu and confirms. */
async function closeWith(verdict: string, note?: string) {
  await waitFor(() => expect((screen.getByRole('button', { name: 'Close review' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Close review' }));
  expect(screen.getAllByRole('menuitem')).toHaveLength(3);
  fireEvent.click(screen.getByText(verdict));
  if (note !== undefined) fireEvent.input(screen.getByLabelText('Note to the agent (optional)'), { target: { value: note } });
  const dialog = screen.getByRole('dialog', { name: verdict });
  fireEvent.click([...dialog.querySelectorAll('button')].find((button) => button.textContent === 'Close review')!);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}
it('keeps the capability in tab storage and sends only visible open comments', async () => {
  const { agent } = harness();
  await screen.findByText('Feedback');
  const buttons = [...document.querySelectorAll('.topbar-row:first-child button')].map((button) => button.getAttribute('aria-label'));
  expect(buttons.slice(-2)).toEqual(['Send to agent (1)', 'Close review']);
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
  api.inspect.mockResolvedValue({ ...agent, closed: true, closure: { by: 'reviewer', verdict: 'dismissed', note: null, at: null } });
  await closeWith('Close without approving');
  await screen.findByRole('status', { name: 'Agent review · closed without approval' });
  expect((screen.getByRole('button', { name: 'General comment' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Close review' }) as HTMLButtonElement).disabled).toBe(true);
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
  expect(document.querySelector('.locked-hint')).toBeNull();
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
  // The reason is also in words beside the locked controls, not only in their tooltips.
  expect(screen.getByText('Locked while the agent works')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(false);

  api.inspect.mockResolvedValue({ ...agent, target: { mode: 'branch', base: 'main' }, closed: true, closure: { by: 'reviewer', verdict: 'approved', note: null, at: null } });
  await closeWith('Approve');
  await screen.findByRole('status', { name: 'Agent review · approved' });
  expect(uncommitted().disabled).toBe(true);
  expect(uncommitted().title).toBe('This review is closed.');
  expect(screen.getByText('Locked: the review is closed')).toBeTruthy();
  expect(screen.queryByText('Locked while the agent works')).toBeNull();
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
  expect((screen.getByRole('button', { name: 'Close review' }) as HTMLButtonElement).disabled).toBe(true);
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
    rounds: [{
      batchId: 'batch', number: 1, sentRevisionId: 'sent', submittedRevisionId: 'answer', summary: 'Renamed the helper.',
      sentAt: '2026-01-01T10:00:00.000Z', answeredAt: '2026-01-01T10:05:00.000Z', replies: 1, checks: [], comparable: true,
    }],
  });
  const rounds = await screen.findByRole('region', { name: 'Agent rounds' }, { timeout: 4000 });
  expect(rounds.textContent).toContain('Round 1 · Agent');
  expect(rounds.textContent).toContain('1 fixed');
  expect(rounds.textContent).toContain('Renamed the helper.');
  expect(rounds.closest('main')?.firstElementChild).toBe(rounds);
  expect(screen.getByText('Fixed').className).toBe('badge outcome-fixed');
});
it('closes through the verdict dialog, warns about unsent comments, and passes the verdict and note', async () => {
  const { agent } = harness();
  await screen.findByText('Feedback');
  fireEvent.click(screen.getByRole('button', { name: 'Close review' }));
  fireEvent.click(screen.getByText('Approve'));
  expect(await screen.findByText('1 open comment was not sent.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(api.close).not.toHaveBeenCalled();
  const closure = { by: 'reviewer', verdict: 'approved-commit', note: 'Squash before pushing', at: '2026-01-01T00:00:00.000Z' } as const;
  api.inspect.mockResolvedValue({ ...agent, closed: true, closure });
  await closeWith('Approve and ask the agent to commit', 'Squash before pushing');
  await waitFor(() => expect(api.close).toHaveBeenCalledExactlyOnceWith({ verdict: 'approved-commit', note: 'Squash before pushing' }));
  await screen.findByRole('status', { name: 'Agent review · approved, commit requested' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const note = screen.getByRole('note');
  expect(note.textContent).toContain('You approved this review and asked the agent to commit.');
  expect(note.textContent).toContain('Squash before pushing');
});
it.each([
  [{ by: 'reviewer', verdict: 'approved' }, 'Agent review · approved', 'You approved this review.'],
  [{ by: 'reviewer', verdict: 'dismissed' }, 'Agent review · closed without approval', 'You closed this review without approving.'],
  [{ by: 'agent', verdict: null }, 'Agent review · closed by the agent', 'The agent closed this review.'],
  [{ by: 'reviewer', verdict: null }, 'Agent review · closed', 'This review is closed.'],
] as const)('labels a review closed as %o', async (part, label, heading) => {
  const { agent } = harness();
  api.inspect.mockResolvedValue({ ...agent, closed: true, closure: { ...part, note: null, at: null } });
  await screen.findByRole('status', { name: label }, { timeout: 4000 });
  expect(screen.getByRole('note').textContent).toBe(heading);
});
it('shows no closure note while the review is open', async () => {
  harness();
  await screen.findByText('Feedback');
  expect(screen.queryByRole('note')).toBeNull();
  expect(screen.getByRole('status', { name: 'Agent not waiting' })).toBeTruthy();
});

const answeredRound = (comparable = true) => ({
  batchId: 'batch', number: 1, sentRevisionId: 'sent', submittedRevisionId: 'answer', summary: 'Changed **b**.',
  sentAt: '2026-01-01T10:00:00.000Z', answeredAt: '2026-01-01T10:05:00.000Z', replies: 1, checks: [], comparable,
});
const roundFile = { path: 'b.txt', hash: 'r', status: 'modified' as const, added: 1, removed: 1, collapsedByDefault: false, hunks: [] };

it('shows a round\'s changes from the picker, the rounds card and the d key, and goes back with the strip, the picker or Esc', async () => {
  const { agent } = harness();
  await screen.findByText('Feedback');
  expect(screen.queryByRole('combobox', { name: 'Changes shown' })).toBeNull();
  api.inspect.mockResolvedValue({ ...agent, rounds: [answeredRound()] });
  api.round.mockResolvedValue({ kind: 'changes', batchId: 'batch', number: 1, sentAt: '2026-01-01T10:00:00.000Z', answeredAt: '2026-01-01T10:05:00.000Z', files: [roundFile] });
  const picker = await screen.findByRole('combobox', { name: 'Changes shown' }, { timeout: 4000 });
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole('option', { name: /Round 1 changes/ }));
  const strip = await screen.findByRole('region', { name: 'Round changes' });
  expect(api.round).toHaveBeenCalledWith('batch');
  expect(strip.textContent).toContain('Round 1');
  await screen.findByRole('heading', { name: '1 changed file' });
  expect(screen.queryByRole('region', { name: 'Agent rounds' })).toBeNull();
  expect((screen.getByRole('button', { name: 'General comment' }) as HTMLButtonElement).disabled).toBe(true);
  expect(picker.textContent).toBe('Round 1 changes');
  fireEvent.click(within(strip).getByRole('button', { name: 'Back to all changes' }));
  await screen.findByText('Feedback');

  fireEvent.click(await screen.findByRole('button', { name: 'View round 1 changes' }));
  await screen.findByRole('region', { name: 'Round changes' });
  fireEvent.keyDown(document, { key: 'Escape' });
  await screen.findByRole('region', { name: 'Agent rounds' });

  fireEvent.keyDown(document, { key: 'd' });
  await screen.findByRole('region', { name: 'Round changes' });
  fireEvent.keyDown(document, { key: 'd' });
  await screen.findByRole('region', { name: 'Agent rounds' });
  expect(api.round).toHaveBeenCalledTimes(1);
});

it('leaves a round for the same file in all changes', async () => {
  const { agent, client } = harness();
  (client.diff as ReturnType<typeof vi.fn>).mockResolvedValue({ branch: 'main', files: [file, roundFile], comments: [], viewed: {} });
  api.inspect.mockResolvedValue({ ...agent, rounds: [answeredRound()] });
  api.round.mockResolvedValue({ kind: 'changes', batchId: 'batch', number: 1, sentAt: '2026-01-01T10:00:00.000Z', answeredAt: '2026-01-01T10:05:00.000Z', files: [roundFile] });
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  fireEvent.click(await screen.findByRole('button', { name: 'View round 1 changes' }, { timeout: 4000 }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open b.txt in all changes' }));
  await screen.findByRole('region', { name: 'Agent rounds' });
  await waitFor(() => expect(scroll).toHaveBeenCalled());
  expect(scroll.mock.contexts.at(-1)).toBe(document.getElementById('file-1'));
});

it('keeps a round that cannot be shown out of reach of the card and the d key', async () => {
  const { agent } = harness();
  api.inspect.mockResolvedValue({ ...agent, rounds: [answeredRound(false)] });
  await screen.findByText('Changes not available', {}, { timeout: 4000 });
  expect(screen.queryByRole('button', { name: 'View round 1 changes' })).toBeNull();
  fireEvent.keyDown(document, { key: 'd' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(api.round).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: 'Round changes' })).toBeNull();
});

const invitedId = '00000000-0000-4000-8000-000000000001';
const invitation = `${invitedId}.${'c'.repeat(43)}`;

it('takes a classic tab to the agent review it started, with the token and invitation in the fragment only', async () => {
  history.replaceState(null, '', '/?repo=repo');
  const invited = { reviewId: invitedId, repoId: 'repo', reviewerToken: 't'.repeat(43), invitation };
  const fetch = vi.fn(async (url: string) => url.includes('/agent-review')
    ? Response.json(invited, { status: 201 })
    : url === '/api/repos' ? Response.json([{ id: 'repo', path: '/repo', name: 'Repository' }])
      : url.includes('/diff') ? Response.json({ branch: 'main', files: [], comments: [], viewed: {} })
        : Response.json({ local: [], remote: [], defaultBase: null }));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} });
  const navigate = vi.fn();
  try {
    const session = createBrowserSession({ navigate });
    expect(session.canInvite).toBe(true);
    session.activate('repo', { mode: 'branch', base: 'main' });
    expect(await session.inviteAgent()).toBeNull();
    expect(fetch).toHaveBeenCalledWith('/api/repos/repo/agent-review?mode=branch&base=main', expect.objectContaining({ method: 'POST' }));
    expect(navigate).toHaveBeenCalledExactlyOnceWith(`/?repo=repo&review=${invitedId}#reviewer=${'t'.repeat(43)}&invitation=${encodeURIComponent(invitation)}`);
    session.dispose();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('moves an invitation for this review to tab storage with the token, strips the fragment and ignores one for another review', () => {
  history.replaceState(null, '', `/?repo=repo&review=${invitedId}#reviewer=secret&invitation=${invitation}`);
  const first = createBrowserSession();
  expect(location.hash).toBe('');
  expect(location.search).toBe(`?repo=repo&review=${invitedId}`);
  expect(sessionStorage.getItem(`reviewer.invitation.${invitedId}`)).toBe(invitation);
  expect(first.getState().invitation).toBe(invitation);
  const restored = createBrowserSession();
  expect(restored.getState().invitation).toBe(invitation);
  first.dispose(); restored.dispose();

  sessionStorage.clear();
  const other = `00000000-0000-4000-8000-000000000002.${'c'.repeat(43)}`;
  history.replaceState(null, '', `/?repo=repo&review=${invitedId}#reviewer=secret&invitation=${other}`);
  const foreign = createBrowserSession();
  expect(location.hash).toBe('');
  expect(foreign.getState().invitation).toBeNull();
  expect(Object.keys(sessionStorage)).toEqual(['reviewer.agent.' + invitedId]);
  foreign.dispose();

  history.replaceState(null, '', `/?repo=repo&review=${invitedId}#invitation=${invitation}`);
  const noToken = createBrowserSession();
  expect(location.hash).toBe('');
  expect(noToken.getState().invitation).toBe(invitation);
  noToken.dispose();
});

it('leaves a cancelled invitation for the classic review of its repository', async () => {
  const navigate = vi.fn();
  history.replaceState(null, '', `/?repo=repo&review=${invitedId}#reviewer=secret`);
  const session = createBrowserSession({ navigate });
  const close = vi.fn(async () => Response.json({ closed: true, closure: { by: 'reviewer', verdict: 'dismissed', note: 'Cancelled before an agent joined.', at: null } }));
  const review = { id: invitedId, repoId: 'repo', closed: true, closure: null, target: { mode: 'uncommitted' }, activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds: [] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => url.endsWith('/close') ? close() : Response.json({
    ...review, closure: { by: 'reviewer', verdict: 'dismissed', note: null, at: null }, ...(init.method === 'POST' ? {} : {}),
  })));
  try {
    expect(await session.cancelInvitation()).toBe(true);
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/?repo=repo');
  } finally {
    vi.unstubAllGlobals();
    session.dispose();
  }
});

function awaiting(options: { invitation?: string | null } = {}) {
  const { agent } = { agent: { id: invitedId, repoId: 'repo', closed: false, closure: null, target: { mode: 'uncommitted' as const }, activeBatchId: null, awaitingAgent: true, revisions: [], replies: [], rounds: [] } };
  const client: SessionClient = {
    repos: vi.fn().mockResolvedValue([{ id: 'repo', path: '/repo', name: 'Repository' }]),
    branches: vi.fn().mockResolvedValue({ local: [], remote: [], defaultBase: null }),
    diff: vi.fn().mockResolvedValue({ branch: 'main', files: [file], comments: [{ id: 'one', scope: 'overall', text: 'Carried', status: 'open', outdated: false, createdAt: '2026-01-01' }], viewed: {} }),
    subscribe: vi.fn().mockReturnValue(vi.fn()), addRepo: vi.fn(), addComment: vi.fn(), editComment: vi.fn(),
    deleteComment: vi.fn(), changeCommentStatus: vi.fn(), setViewed: vi.fn(),
  };
  api.inspect.mockResolvedValue(agent);
  api.close.mockResolvedValue({ closed: true, closure: { by: 'reviewer', verdict: 'dismissed', note: 'Cancelled before an agent joined.', at: null } });
  const leaveAgentReview = vi.fn();
  render(<App session={createSession(client, { agent: api, preferred: 'repo', reviewId: invitedId, leaveAgentReview, ...options })} />);
  return { agent, leaveAgentReview };
}

it('shows the invitation while no agent has joined, copies it, and cancels it as a dismissed review', async () => {
  const clipboard = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } });
  const { agent, leaveAgentReview } = awaiting({ invitation });
  const panel = await screen.findByRole('region', { name: 'Invite an agent' });
  expect(within(panel).getByText('Waiting for an agent to join')).toBeTruthy();
  expect(panel.querySelector('pre')?.textContent).toBe(invitationMessage(invitation));
  expect(screen.getByRole('status', { name: 'Agent not joined: waiting for an agent to join' }).textContent).toBe('');
  expect((await screen.findByRole('button', { name: 'Send to agent (1)' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(within(panel).getByRole('button', { name: 'Copy message' }));
  await waitFor(() => expect(clipboard).toHaveBeenLastCalledWith(invitationMessage(invitation)));
  fireEvent.click(within(panel).getByRole('button', { name: 'Copy command' }));
  await waitFor(() => expect(clipboard).toHaveBeenLastCalledWith(invitationCommand(invitation)));
  clipboard.mockRejectedValueOnce(new Error('denied'));
  fireEvent.click(within(panel).getAllByRole('button', { name: 'Copied' })[0]);
  await waitFor(() => expect(clipboard).toHaveBeenCalledTimes(3));
  api.inspect.mockResolvedValue({ ...agent, awaitingAgent: false, closed: true, closure: { by: 'reviewer', verdict: 'dismissed', note: 'Cancelled before an agent joined.', at: null } });
  fireEvent.click(within(panel).getByRole('button', { name: 'Cancel invitation' }));
  await waitFor(() => expect(leaveAgentReview).toHaveBeenCalledExactlyOnceWith('repo'));
  expect(api.close).toHaveBeenCalledExactlyOnceWith({ verdict: 'dismissed', note: 'Cancelled before an agent joined.' });
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Invite an agent' })).toBeNull());
});

it('explains a lost invitation, and drops the panel once an agent joins', async () => {
  const { agent } = awaiting();
  await screen.findByText('The invitation is shown in the tab that started this review. If it is lost, cancel and invite again from the classic review.');
  api.inspect.mockResolvedValue({ ...agent, awaitingAgent: false, agentConnected: true });
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Invite an agent' })).toBeNull(), { timeout: 4000 });
  expect(screen.getByRole('status', { name: 'Agent connected' }).textContent).toBe('');
  expect(screen.queryByRole('button', { name: 'Invite agent' })).toBeNull();
});
