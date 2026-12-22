// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import type { AgentReview } from '../../src/contracts/http/agent-contract';
import { createSession, type SessionClient } from '../../src/application/session';
import { App } from '../../src/adapters/in/preact/App';
import { createNotifier } from '../../src/adapters/in/preact/notifier';

afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); history.replaceState(null, '', '/'); document.title = ''; });

const POLL = { timeout: 4000 };
const round = (number: number, answered: boolean, extra: object = {}) => ({
  batchId: `batch-${number}`, number, sentRevisionId: `sent-${number}`, submittedRevisionId: answered ? `answer-${number}` : null, summary: null,
  sentAt: '2026-01-01T10:00:00.000Z', answeredAt: answered ? '2026-01-01T10:05:00.000Z' : null, replies: 2, comparable: answered, checks: [], ...extra,
});
const reply = (outcome: 'fixed' | 'question') => ({ id: `reply-${outcome}`, commentId: 'one', batchId: 'batch-1', revisionId: 'answer-1', author: 'agent' as const, text: 'Done', outcome });

/** A page on an agent review, with a fake Notification that records what it would show and shows nothing. */
function page({ permission = 'granted' as NotificationPermission, attentive = false } = {}) {
  const shown: { title: string; options: { body: string; tag: string }; onclick: (() => void) | null; close: () => void }[] = [];
  class FakeNotification {
    static permission: NotificationPermission = permission;
    static requestPermission = vi.fn(async (): Promise<NotificationPermission> => (FakeNotification.permission = 'granted'));
    onclick: (() => void) | null = null;
    close = vi.fn();
    constructor(readonly title: string, readonly options: { body: string; tag: string }) {
      shown.push(this);
    }
  }
  const looking = { attentive };
  const notifier = createNotifier({
    Notification: FakeNotification,
    document: { get visibilityState() { return looking.attentive ? 'visible' : 'hidden'; }, hasFocus: () => looking.attentive },
    window: { isSecureContext: true, focus: vi.fn() },
  });
  const agent: AgentReview = { id: 'review', repoId: 'repo', closed: false, closure: null, target: { mode: 'uncommitted' }, activeBatchId: 'batch-1', awaitingAgent: false, revisions: [], replies: [], rounds: [round(1, false)] };
  const api = { inspect: vi.fn().mockResolvedValue(agent), send: vi.fn(), close: vi.fn(), dismissNotes: vi.fn(), setTarget: vi.fn(), round: vi.fn() };
  api.round.mockResolvedValue({ kind: 'changes', batchId: 'batch-1', number: 1, sentAt: '2026-01-01T10:00:00.000Z', answeredAt: '2026-01-01T10:05:00.000Z', files: [] });
  const client: SessionClient = {
    repos: vi.fn().mockResolvedValue([{ id: 'repo', path: '/repo', name: 'Repository' }]),
    branches: vi.fn().mockResolvedValue({ local: [], remote: [], defaultBase: null }),
    diff: vi.fn().mockResolvedValue({ branch: 'main', files: [], comments: [], viewed: {} }),
    subscribe: vi.fn().mockReturnValue(vi.fn()), addRepo: vi.fn(), addComment: vi.fn(), editComment: vi.fn(),
    deleteComment: vi.fn(), changeCommentStatus: vi.fn(), setViewed: vi.fn(),
  };
  history.replaceState(null, '', '/?repo=repo&review=review#reviewer=secret');
  render(<App session={createSession(client, { agent: api, preferred: 'repo' })} notifier={notifier} />);
  const answered = (extra: Partial<AgentReview> = {}, roundExtra: object = {}) =>
    api.inspect.mockResolvedValue({ ...agent, activeBatchId: null, rounds: [round(1, true, roundExtra)], ...extra });
  return { api, shown, looking, answered, FakeNotification };
}

it('announces an answer in the page, the tab title and a desktop notification while the reviewer is elsewhere', async () => {
  const { api, shown, looking, answered } = page();
  await waitFor(() => expect(document.title).toBe('Repository — prless'));
  answered({ replies: [reply('fixed'), reply('question')] }, { summary: 'Renamed the helper\nand more **detail**' });
  const banner = await screen.findByRole('status', { name: 'Agent answered' }, POLL);
  expect(banner.textContent).toContain('The agent answered round 1 (2 replies).');
  await waitFor(() => expect(document.title).toBe('● Agent answered — Repository — prless'));
  expect(shown).toHaveLength(1);
  expect(shown[0].title).toBe('prless: the agent answered round 1');
  expect(shown[0].options).toEqual({ body: 'Repository · 1 fixed · 1 question\nRenamed the helper', tag: 'prless-review-batch-1' });
  await new Promise((resolve) => setTimeout(resolve, 2200));
  expect(shown).toHaveLength(1);

  looking.attentive = true;
  fireEvent.focus(window);
  await waitFor(() => expect(document.title).toBe('Repository — prless'));
  shown[0].onclick!();
  await screen.findByRole('region', { name: 'Round changes' });
  expect(api.round).toHaveBeenCalledWith('batch-1');
  expect(screen.queryByRole('status', { name: 'Agent answered' })).toBeNull();
}, 10000);

it('only shows the notice in the page while the reviewer is looking, and lets them dismiss it', async () => {
  const { shown, answered } = page({ attentive: true });
  await waitFor(() => expect(document.title).toBe('Repository — prless'));
  answered();
  const banner = await screen.findByRole('status', { name: 'Agent answered' }, POLL);
  expect(document.title).toBe('Repository — prless');
  expect(shown).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(banner.isConnected).toBe(false);
});

it('keeps the title and the desktop quiet when the setting is off, and offers no round that cannot be shown', async () => {
  localStorage.setItem('reviewer.settings', JSON.stringify({ notifyOnAnswer: false }));
  const { shown, answered } = page();
  await waitFor(() => expect(document.title).toBe('Repository — prless'));
  answered({}, { comparable: false });
  await screen.findByRole('status', { name: 'Agent answered' }, POLL);
  expect(screen.queryByRole('button', { name: 'View round changes' })).toBeNull();
  expect(document.title).toBe('Repository — prless');
  expect(shown).toHaveLength(0);
});

it('says nothing when the agent closes the review', async () => {
  const { shown, api } = page();
  await waitFor(() => expect(api.inspect).toHaveBeenCalled());
  api.inspect.mockResolvedValue({
    id: 'review', repoId: 'repo', closed: true, closure: { by: 'agent', verdict: null, note: 'Done', at: null }, target: { mode: 'uncommitted' },
    activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds: [round(1, false)],
  });
  await screen.findByText('The agent closed this review.', {}, POLL);
  expect(screen.queryByRole('status', { name: 'Agent answered' })).toBeNull();
  expect(shown).toHaveLength(0);
});

it('offers to notify while the agent works, and asks the browser only when clicked', async () => {
  const { FakeNotification } = page({ permission: 'default' });
  const notify = await screen.findByRole('button', { name: 'Notify me' });
  expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
  fireEvent.click(notify);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Notify me' })).toBeNull());
  expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
});
