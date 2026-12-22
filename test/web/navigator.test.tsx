// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { Workspace } from '../../src/adapters/in/preact/Workspace';
import type { Notifier } from '../../src/adapters/in/preact/notifier';
import { createNavigator } from '../../src/bootstrap/navigator';
import { diffResponse } from '../fixtures/review-http';
import type { ReviewListing } from '../../src/application/workspace';
import { entry, listing, workspaceClient } from '../fixtures/workspace';

const names = ['one', 'two', 'done', 'fresh', 'dropped'] as const;
const ids = Object.fromEntries(names.map((name, i) => [name, `00000000-0000-4000-8000-00000000000${i}`])) as Record<typeof names[number], string>;
const nameOf = (id: string) => names.find((name) => ids[name] === id)!;
const review = (name: typeof names[number], patch: Partial<ReviewListing> = {}) => listing(ids[name], { repoId: `repo-${name}`, repoPath: `/work/${name}`, ...patch });

const repos = [{ id: 'shop', path: '/work/shop', name: 'shop' }, { id: 'lost', path: '/work/lost', name: 'lost', missing: true }];
const commits = [2, 1].map((n) => ({ sha: `${n}`.repeat(40), parent: `${n - 1}`.repeat(40), at: '2026-01-01T00:00:00Z', author: 'Ada', subject: `Step ${n}` }));
const requests: string[] = [];

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  requests.length = 0;
  let lookedAt: string | null = null;
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? 'GET'} ${url}`);
    const { pathname } = new URL(url, 'http://x');
    const reviewId = /reviews\/([\w-]+)$/.exec(pathname)?.[1];
    if (reviewId) {
      const authorized = !new Headers(init?.headers).get('authorization')!.endsWith('stale');
      return authorized ? Response.json({
        id: reviewId, repoId: `repo-${nameOf(reviewId)}`, closed: false, closure: null, target: { mode: 'uncommitted' }, activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds: [],
      }) : Response.json({ error: 'Invalid review credentials', code: 'agent_review_forbidden' }, { status: 403 });
    }
    if (pathname === '/api/repos') return Response.json(init?.method === 'POST' ? { id: 'fresh' } : [...repos, ...['one', 'two', 'fresh'].map((name) => ({ id: name === 'fresh' ? name : `repo-${name}`, path: `/work/${name}`, name }))]);
    if (pathname.endsWith('/branches')) return Response.json({ local: ['main', 'topic'], remote: [], defaultBase: 'main' });
    if (pathname.endsWith('/commits')) return Response.json(commits);
    if (pathname.endsWith('/looked-at')) return Response.json({ at: lookedAt = '2026-01-02T03:04:00.000Z' });
    if (pathname.endsWith('/since')) return Response.json({ at: lookedAt, files: [] });
    if (pathname.endsWith('/diff')) return Response.json({ ...diffResponse, comments: [], lookedAt });
    return Response.json({ ok: true });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
});

const notifier = (attentive = true) => ({
  isAttentive: () => attentive, announce: vi.fn(), permission: () => 'granted' as const, request: vi.fn(async () => 'granted' as const),
}) as unknown as Notifier & { announce: ReturnType<typeof vi.fn> };
function open(url: string, reviews = [review('one'), review('two', { openComments: 2, activeBatchId: 'b' }), review('done', { closed: true })], given = notifier()) {
  history.replaceState(null, '', url);
  const client = workspaceClient(reviews, repos);
  client.openReview.mockImplementation(async (reviewId) => ({ reviewId, repoId: `repo-${nameOf(reviewId)}`, reviewerToken: 'token' }));
  const navigator = createNavigator(client, 20);
  render(<Workspace navigator={navigator} notifier={given} />);
  return { client, navigator, given };
}
const repoMenu = () => screen.getByRole('combobox', { name: 'Repo' });
const pick = async (name: RegExp) => {
  fireEvent.click(await screen.findByRole('combobox', { name: 'Repo' }));
  fireEvent.click(await screen.findByRole('option', { name }));
};

it('moves between agent reviews and repositories, back and forth, keeping what was written', async () => {
  const { client } = open(`/?repo=repo-one&review=${ids.one}#reviewer=secret`);
  await waitFor(() => expect(repoMenu().textContent).toContain('one'));
  expect(location.hash).toBe('');
  await waitFor(() => expect((screen.getByRole('button', { name: 'General comment' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'General comment' }));
  fireEvent.input(screen.getByPlaceholderText(/Write a comment/), { target: { value: 'half a thought' } });

  fireEvent.click(repoMenu());
  const options = (await screen.findAllByRole('option')).map((option) => option.textContent);
  expect(options.join('|')).toMatch(/one.*your turn\|two.*2 to send.*agent working\|shop.*\|lost.*missing/);
  fireEvent.click(screen.getByRole('option', { name: /two/ }));
  await waitFor(() => expect(location.search).toBe(`?repo=repo-two&review=${ids.two}`));
  expect(client.openReview).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(repoMenu().textContent).toContain('two'));
  expect(screen.queryByPlaceholderText(/Write a comment/)).toBeNull();

  // This tab still holds the link of the first review, so no other is made.
  await pick(/^one/);
  await waitFor(() => expect((screen.getByPlaceholderText(/Write a comment/) as HTMLTextAreaElement).value).toBe('half a thought'));
  expect(client.openReview).toHaveBeenCalledTimes(1);
  history.back();
  await waitFor(() => expect(location.search).toBe(`?repo=repo-two&review=${ids.two}`));
  await waitFor(() => expect(repoMenu().textContent).toContain('two'));

  await pick(/^shop/);
  await waitFor(() => expect(location.search).toBe('?repo=shop'));
  await screen.findByRole('button', { name: /Copy as prompt/ });
});

it('gets a new link when this tab has none that works', async () => {
  const { client } = open(`/?repo=repo-one&review=${ids.one}#reviewer=stale`);
  fireEvent.click(await screen.findByRole('button', { name: 'Open it here' }));
  await waitFor(() => expect(client.openReview).toHaveBeenCalledWith(ids.one));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Open it here' })).toBeNull());
  cleanup();
  sessionStorage.clear();
  const again = open(`/?repo=repo-one&review=${ids.one}`);
  again.client.openReview.mockRejectedValueOnce(new Error('Review is closed'));
  fireEvent.click(await screen.findByRole('button', { name: 'Open it here' }));
  await waitFor(() => expect(again.client.openReview).toHaveBeenCalled());
});

it('announces a review that starts elsewhere, on the page and on the desktop', async () => {
  const { client, given } = open('/?repo=shop', [review('one', { activeBatchId: 'b' })], notifier(false));
  await waitFor(() => expect(client.workspace).toHaveBeenCalled());
  await waitFor(() => expect(repoMenu().textContent).toContain('shop'));
  client.workspace.mockResolvedValue({ repos, reviews: [review('one'), review('fresh')] });
  const notice = await screen.findByRole('status', { name: 'New review' });
  expect(notice.textContent).toContain('An agent asks for your review of fresh');
  await waitFor(() => expect(document.title).toBe('● New review — shop — prless'));
  expect(given.announce).toHaveBeenCalledTimes(1);
  const answer = screen.getByRole('status', { name: 'Answer in another review' });
  fireEvent.click(within(answer).getByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(screen.queryByRole('status', { name: 'Answer in another review' })).toBeNull());
  fireEvent.click(within(notice).getByRole('button', { name: 'Open' }));
  await waitFor(() => expect(location.search).toBe(`?repo=repo-fresh&review=${ids.fresh}`));
});

it('takes repositories off the list, and leaves the one on screen', async () => {
  const { client } = open('/?repo=shop');
  await waitFor(() => expect(repoMenu().textContent).toContain('shop'));
  await waitFor(() => expect(client.workspace).toHaveBeenCalled());
  fireEvent.click(repoMenu());
  fireEvent.click(await screen.findByRole('button', { name: /Add or remove/ }));
  client.removeRepo.mockRejectedValueOnce(new Error('Cannot'));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove lost' }));
  await screen.findByText('Cannot');
  fireEvent.click(screen.getByRole('button', { name: 'Remove shop' }));
  await waitFor(() => expect(location.search).toBe(''));
});

it('searches the history, exports a review and opens one again', async () => {
  const { client } = open('/?repo=shop');
  client.history.mockResolvedValue([
    entry('shop', { match: 'found text', unresolved: 0 }), entry(ids.one, { repoPath: '/work/one', title: 'one', kind: 'agent', closed: true, verdict: 'approved' }), entry('fresh', { comments: 2, kind: 'classic' }),
    entry(ids.dropped, { repoPath: '/work/dropped', title: 'dropped', kind: 'agent', closed: true, verdict: 'dismissed' }),
  ]);
  const created = vi.fn((_blob: Blob) => 'blob:x');
  Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  const openHistory = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Review history' }));
    await screen.findByText('found text');
    return within(screen.getByRole('dialog'));
  };
  let dialog = await openHistory();
  expect(screen.getAllByText(/·.*(approved|closed)$/)).toHaveLength(2);
  fireEvent.click(dialog.getByRole('button', { name: /Export .*shop as Markdown/ }));
  await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
  expect(await created.mock.calls[0][0].text()).toBe('# Review');
  fireEvent.click(dialog.getByRole('button', { name: /Export .*shop as JSON/ }));
  await waitFor(() => expect(click).toHaveBeenCalledTimes(2));
  client.exportReview.mockRejectedValueOnce(new Error('Gone'));
  fireEvent.click(dialog.getByRole('button', { name: /Export .*shop as JSON/ }));
  await dialog.findByText('Gone');
  fireEvent.input(dialog.getByLabelText('Search reviews'), { target: { value: 'word' } });
  await waitFor(() => expect(client.history).toHaveBeenLastCalledWith('word'));

  fireEvent.click(dialog.getByRole('button', { name: /^Open .*shop/ }));
  await waitFor(() => expect(requests).toContain('GET /api/repos/shop/diff?mode=branch&base=main'));
  dialog = await openHistory();
  // Not registered any more: it is added again first.
  fireEvent.click(dialog.getByRole('button', { name: /^Open .*fresh/ }));
  await waitFor(() => expect(location.search).toBe('?repo=fresh'));
  dialog = await openHistory();
  fireEvent.click(dialog.getByRole('button', { name: /^Open .*one/ }));
  await waitFor(() => expect(location.search).toBe(`?repo=repo-one&review=${ids.one}`));
  client.history.mockRejectedValueOnce(new Error('No history'));
  fireEvent.click(await screen.findByRole('button', { name: 'Review history' }));
  await screen.findByText('No history');
  click.mockRestore();
});

it('narrows a classic review to commits and to what is new', async () => {
  open('/?repo=shop');
  fireEvent.click(await screen.findByRole('button', { name: 'Review by commit' }));
  fireEvent.click(await screen.findByText('Step 1'));
  fireEvent.click(screen.getByRole('button', { name: 'Show commit' }));
  await screen.findByText('Commit 1 of 2');
  expect(requests).toContain(`GET /api/repos/shop/diff?mode=branch&base=${commits[0].parent!.replace(/1/g, '0')}&head=${commits[1].sha}`);
  expect(localStorage.getItem('reviewer.view')).not.toContain('0000');
  fireEvent.click(screen.getByRole('button', { name: 'Leave commits' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Mark as looked at' }));
  fireEvent.click(await screen.findByRole('button', { name: /New since/ }));
  await screen.findByText(/Nothing changed since you last looked/);
  fireEvent.keyDown(document.body, { key: 'd' });
  await waitFor(() => expect(screen.queryByText(/Nothing changed since/)).toBeNull());
  fireEvent.keyDown(document.body, { key: 'w' });
  await waitFor(() => expect(localStorage.getItem('reviewer.settings')).toContain('"ignoreWhitespace":true'));
});

it('asks the server for agent notes when the reader turns them on, and tells it when the page goes', async () => {
  const { client } = open('/?repo=shop');
  await waitFor(() => expect(client.workspace).toHaveBeenCalledWith(expect.any(String)));
  fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
  const notes = await screen.findByLabelText('Ask agents to annotate their changes') as HTMLInputElement;
  await waitFor(() => expect(notes.disabled).toBe(false));
  fireEvent.click(notes);
  await waitFor(() => expect(client.savePreferences).toHaveBeenCalledWith({ agentNotes: true }));
  await waitFor(() => expect(notes.checked).toBe(true));
  const calls = client.workspace.mock.calls.length;
  window.dispatchEvent(new Event('pagehide'));
  expect(client.leave).toHaveBeenCalled();
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  await waitFor(() => expect(client.workspace.mock.calls.length).toBeGreaterThan(calls));
});
