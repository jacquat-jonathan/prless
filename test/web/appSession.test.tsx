// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { App } from '../../src/adapters/in/preact/App';
import { createSession, type SessionClient } from '../../src/application/session';
import type { DiffResponse } from '../../src/contracts/http/review-contract';

afterEach(() => {
  cleanup();
  localStorage.clear();
});
it('renders and acts through an injected session', async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const client = {
    repos: vi.fn().mockResolvedValue([{ id: 'repo', path: '/repo', name: 'Example' }]),
    branches: vi.fn().mockResolvedValue({ local: [], remote: [], defaultBase: null }),
    diff: vi.fn().mockResolvedValue({ branch: 'main', files: [], comments: [], viewed: {} }),
    subscribe: vi.fn().mockReturnValue(vi.fn()),
    addRepo: vi.fn(),
    addComment: vi.fn().mockResolvedValue({}),
    editComment: vi.fn(),
    deleteComment: vi.fn(),
    changeCommentStatus: vi.fn(),
    setViewed: vi.fn(),
  } satisfies SessionClient;
  render(<App session={createSession(client)} />);
  await screen.findByText('No changes to review.');
  expect(screen.getByRole('combobox', { name: 'Repo' }).textContent).toContain('Example');
  expect(screen.getByTitle('Current branch').textContent).toBe('main');
  // The sidebar can be hidden and brought back from the top bar, not only with a shortcut.
  const sidebar = screen.getByRole('button', { name: 'File sidebar' });
  fireEvent.click(sidebar);
  expect(document.documentElement.dataset.sidebar).toBe('collapsed');
  expect(sidebar.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(sidebar);
  expect(document.documentElement.dataset.sidebar).toBe('open');
  fireEvent.click(screen.getByRole('button', { name: 'General comment' }));
  fireEvent.input(screen.getByPlaceholderText(/Write a comment/), { target: { value: 'Review text' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));
  await waitFor(() =>
    expect(client.addComment).toHaveBeenCalledWith(
      'repo',
      { mode: 'uncommitted', base: undefined },
      { scope: 'overall', text: 'Review text' },
    ),
  );
  await waitFor(() => expect(screen.queryByPlaceholderText(/Write a comment/)).toBeNull());
});

it('shows the active review draft when switching quickly between repositories with the same file', async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const file = { path: 'same.txt', status: 'modified' as const, added: 1, removed: 0, hash: 'h', collapsedByDefault: false, hunks: [{ header: '@@', lines: [{ kind: 'add' as const, newNo: 1, text: 'code' }] }] };
  const client = {
    repos: vi.fn().mockResolvedValue([{ id: 'a', path: '/a', name: 'A' }, { id: 'b', path: '/b', name: 'B' }]),
    branches: vi.fn().mockResolvedValue({ local: [], remote: [], defaultBase: null }),
    diff: vi.fn().mockResolvedValue({ branch: 'main', files: [file], comments: [], viewed: {} }),
    subscribe: vi.fn().mockReturnValue(vi.fn()), addRepo: vi.fn(), addComment: vi.fn(), editComment: vi.fn(),
    deleteComment: vi.fn(), changeCommentStatus: vi.fn(), setViewed: vi.fn(),
  } satisfies SessionClient;
  const session = createSession(client);
  render(<App session={session} />);
  await screen.findByText('code');
  fireEvent.click(screen.getByRole('button', { name: 'Comment on whole file' }));
  fireEvent.input(screen.getByPlaceholderText(/Write a comment/), { target: { value: 'draft A' } });
  fireEvent.click(screen.getByRole('combobox', { name: 'Repo' }));
  fireEvent.click(screen.getByRole('option', { name: /B/ }));
  await waitFor(() => expect(client.diff).toHaveBeenCalledWith('b', expect.anything()));
  await screen.findByText('code');
  fireEvent.click(screen.getByRole('button', { name: 'Comment on whole file' }));
  fireEvent.input(screen.getByPlaceholderText(/Write a comment/), { target: { value: 'draft B' } });
  fireEvent.click(screen.getByRole('combobox', { name: 'Repo' }));
  fireEvent.click(screen.getByRole('option', { name: /A/ }));
  await waitFor(() => expect((screen.getByPlaceholderText(/Write a comment/) as HTMLTextAreaElement).value).toBe('draft A'));
  fireEvent.click(screen.getByRole('combobox', { name: 'Repo' }));
  fireEvent.click(screen.getByRole('option', { name: /B/ }));
  await waitFor(() => expect((screen.getByPlaceholderText(/Write a comment/) as HTMLTextAreaElement).value).toBe('draft B'));
});

it('exposes review controls, saved comments, and retry after copy confirmation fails', async () => {
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.setItem('reviewer.layout', 'split');
  const comment = { id: 'one', scope: 'overall' as const, text: 'Please review', status: 'open' as const, outdated: false, createdAt: '2026-01-01' };
  const gone = { ...comment, id: 'two', scope: 'file' as const, path: 'gone.txt', text: 'Missing file' };
  const unplaced = { ...comment, id: 'legacy', scope: 'line' as const, text: 'Line location unavailable' };
  const resolved = { ...comment, id: 'three', text: 'Done', status: 'resolved' as const };
  const changeCommentStatus = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ ok: true });
  const clipboard = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } });
  const client = {
    repos: vi.fn().mockResolvedValue([{ id: 'repo', path: '/repo', name: 'Example' }]),
    branches: vi.fn().mockResolvedValue({ local: ['main'], remote: [], defaultBase: 'main' }),
    diff: vi.fn().mockResolvedValue({ branch: 'main', files: [], comments: [comment, gone, unplaced, resolved], viewed: {} }),
    subscribe: vi.fn().mockReturnValue(vi.fn()), addRepo: vi.fn(), addComment: vi.fn(), editComment: vi.fn(),
    deleteComment: vi.fn(), changeCommentStatus, setViewed: vi.fn(),
  } satisfies SessionClient;
  render(<App session={createSession(client)} />);
  await screen.findByText('Please review');
  expect(screen.getByText('Missing file')).toBeTruthy();
  expect(screen.getByText('Line location unavailable')).toBeTruthy();
  expect(screen.getByText('Done')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Show resolved')); expect(screen.queryByText('Done')).toBeNull();
  fireEvent.click(screen.getByText('Unified')); fireEvent.click(screen.getByText('Split'));
  fireEvent.keyDown(document, { key: '?' });
  expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.keyDown(document, { key: 'l' }); expect(screen.getByText('Unified').className).toBe('on');
  fireEvent.keyDown(document, { key: 'l' }); expect(screen.getByText('Split').className).toBe('on');
  fireEvent.keyDown(document, { key: 'c' }); fireEvent.click(screen.getByText('Cancel'));
  fireEvent.keyDown(document, { key: 'r' });
  fireEvent.keyDown(document, { key: 'y' }); fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
  fireEvent.input(screen.getByLabelText('Search commands'), { target: { value: 'settings' } });
  fireEvent.keyDown(screen.getByLabelText('Search commands'), { key: 'Enter' });
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(screen.getByTitle('Command palette')); fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Help and keyboard shortcuts' }));
  expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' }).textContent).toContain('Hover a line and click + to comment');
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.keyDown(document, { key: ',' });
  expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
  fireEvent.click(within(screen.getByRole('group', { name: 'Theme' })).getByText('Dark'));
  expect(document.documentElement.dataset.theme).toBe('dark');
  fireEvent.click(screen.getByRole('button', { name: 'Done' })); expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'General comment' })); fireEvent.click(screen.getByText('Cancel'));
  fireEvent.click(screen.getByRole('button', { name: 'Copy as prompt (3)' }));
  let preview = within(screen.getByRole('dialog'));
  expect(preview.getByLabelText('Prompt').textContent).toContain('Line location unavailable');
  fireEvent.click(preview.getByText('Edit prompt settings'));
  fireEvent.input(screen.getByLabelText('Text after the prompt'), { target: { value: 'Run the tests.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  fireEvent.click(screen.getByRole('button', { name: 'Copy as prompt (3)' }));
  preview = within(screen.getByRole('dialog'));
  expect(preview.getByLabelText('Prompt').textContent).toMatch(/Run the tests\.\n$/);
  expect(clipboard).not.toHaveBeenCalled();
  fireEvent.click(preview.getByText('Cancel')); expect(screen.queryByRole('dialog')).toBeNull();
  expect(changeCommentStatus).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Copy as prompt (3)' }));
  fireEvent.click(screen.getByText('Copy to clipboard'));
  await screen.findByText(/Copied, but confirmation failed/);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(clipboard).toHaveBeenCalledWith(expect.stringContaining('Run the tests.'));
  expect(clipboard).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Line location unavailable'));
  client.diff.mockResolvedValueOnce({
    branch: 'main', files: [], viewed: {}, comments: [comment, gone, unplaced, resolved, {
      ...comment, id: 'new', text: 'Added after copying',
    }],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Added after copying');
  expect(screen.queryByText(/Copied, but confirmation failed/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry confirmation' }));
  await waitFor(() => expect(changeCommentStatus).toHaveBeenNthCalledWith(
    2, 'repo', { mode: 'uncommitted', base: undefined }, ['one', 'two', 'legacy'], 'confirmCopy',
  ));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry confirmation' })).toBeNull());
  expect(clipboard).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText('Branch vs base'));
  await waitFor(() => expect(client.diff).toHaveBeenCalledWith('repo', { mode: 'branch', base: 'main' }));
});

it('invites an agent from the classic toolbar with the unresolved comments of the range', async () => {
  const comment = (id: string, status: 'open' | 'sent' | 'resolved') => ({ id, scope: 'overall' as const, text: `Note ${id}`, status, outdated: false, createdAt: '2026-01-01' });
  let loaded!: (value: DiffResponse) => void;
  const invited = { reviewId: 'review', repoId: 'repo', reviewerToken: 't'.repeat(43), invitation: `review.${'c'.repeat(43)}` };
  const client = {
    repos: vi.fn().mockResolvedValue([{ id: 'repo', path: '/repo', name: 'Example' }]),
    branches: vi.fn().mockResolvedValue({ local: [], remote: [], defaultBase: null }),
    diff: vi.fn(() => new Promise<DiffResponse>((resolve) => { loaded = resolve; })),
    subscribe: vi.fn().mockReturnValue(vi.fn()),
    addRepo: vi.fn(), addComment: vi.fn(), editComment: vi.fn(), deleteComment: vi.fn(), changeCommentStatus: vi.fn(), setViewed: vi.fn(),
    inviteAgent: vi.fn().mockResolvedValue(invited),
  } satisfies SessionClient;
  const enterAgentReview = vi.fn();
  render(<App session={createSession(client, { enterAgentReview })} />);
  const invite = await screen.findByRole('button', { name: 'Invite agent' }) as HTMLButtonElement;
  expect(invite.nextElementSibling?.getAttribute('aria-label')).toMatch(/^Copy as prompt/);
  expect(invite.disabled).toBe(true);
  await waitFor(() => expect(client.diff).toHaveBeenCalled());
  loaded({ branch: 'feature', files: [], comments: [comment('a', 'open'), comment('b', 'sent'), comment('c', 'resolved')], viewed: {} });
  await waitFor(() => expect(invite.disabled).toBe(false));
  fireEvent.click(invite);
  const dialog = screen.getByRole('dialog', { name: 'Invite an agent' });
  expect(within(dialog).getByText(/^Start an agent review of uncommitted changes in this checkout/)).toBeTruthy();
  expect(within(dialog).getByText('2 unresolved comments go with it and are marked as sent here. Resolved comments stay here.')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(invite);
  fireEvent.click(screen.getByRole('button', { name: 'Start agent review' }));
  await waitFor(() => expect(enterAgentReview).toHaveBeenCalledExactlyOnceWith(invited));
  expect(client.inviteAgent).toHaveBeenCalledExactlyOnceWith('repo', { mode: 'uncommitted' });
});

it('offers no invitation where the page cannot start an agent review', async () => {
  const client = {
    repos: vi.fn().mockResolvedValue([{ id: 'repo', path: '/repo', name: 'Example' }]),
    branches: vi.fn().mockResolvedValue({ local: [], remote: [], defaultBase: null }),
    diff: vi.fn().mockResolvedValue({ branch: 'main', files: [], comments: [], viewed: {} }),
    subscribe: vi.fn().mockReturnValue(vi.fn()),
    addRepo: vi.fn(), addComment: vi.fn(), editComment: vi.fn(), deleteComment: vi.fn(), changeCommentStatus: vi.fn(), setViewed: vi.fn(),
  } satisfies SessionClient;
  render(<App session={createSession(client)} />);
  await screen.findByText('No changes to review.');
  expect((screen.getByRole('button', { name: 'Invite agent' }) as HTMLButtonElement).disabled).toBe(true);
});
