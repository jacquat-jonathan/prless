import { describe, expect, it, vi } from 'vitest';
import { CANCELLED_INVITATION_NOTE, createSession, invitationCommand, invitationMessage } from '../../src/application/session';
import type { DiffResponse } from '../../src/contracts/http/review-contract';

const snapshot = (branch: string): DiffResponse => ({ branch, files: [], comments: [], viewed: {} });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
function setup() {
  let changed = () => {};
  const client = {
    repos: vi.fn().mockResolvedValue([]),
    branches: vi.fn().mockResolvedValue({ local: [], remote: [], defaultBase: null }),
    diff: vi.fn().mockResolvedValue(snapshot('main')),
    addRepo: vi.fn(),
    addComment: vi.fn().mockResolvedValue({}),
    editComment: vi.fn().mockResolvedValue({}),
    deleteComment: vi.fn().mockResolvedValue({}),
    changeCommentStatus: vi.fn().mockResolvedValue({}),
    setViewed: vi.fn().mockResolvedValue({}),
    subscribe: vi.fn((_id: string, fn: () => void) => {
      changed = fn;
      return vi.fn();
    }),
  };
  return { client, session: createSession(client), change: () => changed() };
}

describe('review session', () => {
  it('shares a read between subscribers and ignores responses for an old context', async () => {
    const { client, session } = setup();
    const first = deferred<DiffResponse>();
    client.diff.mockReturnValueOnce(first.promise).mockResolvedValueOnce(snapshot('second'));
    const one = vi.fn();
    const two = vi.fn();
    const off1 = session.subscribe(one);
    const off2 = session.subscribe(two);
    session.activate('a', { mode: 'uncommitted' });
    session.activate('b', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data?.branch).toBe('second'));
    first.resolve(snapshot('stale'));
    await first.promise;
    expect(session.getState().data?.branch).toBe('second');
    expect(client.diff).toHaveBeenCalledTimes(2);
    expect(one).toHaveBeenCalled();
    expect(two).toHaveBeenCalled();
    off1();
    off2();
    session.dispose();
  });
  it('retains scoped drafts across refresh and context switches', async () => {
    const { session, change, client } = setup();
    session.activate('a', { mode: 'uncommitted' });
    session.openTextDraft('overall');
    session.setTextDraft('overall', 'draft A');
    change();
    await vi.waitFor(() => expect(client.diff).toHaveBeenCalledTimes(2));
    expect(session.getState().textDrafts.overall?.text).toBe('draft A');
    session.activate('b', { mode: 'uncommitted' });
    expect(session.getState().textDrafts.overall).toBeUndefined();
    session.openTextDraft('overall');
    session.setTextDraft('overall', 'draft B');
    session.activate('a', { mode: 'uncommitted' });
    expect(session.getState().textDrafts.overall?.text).toBe('draft A');
    session.dispose();
  });
  it('distinguishes a confirmed mutation from a failed refresh', async () => {
    const { session, client } = setup();
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    client.diff.mockRejectedValueOnce(new Error('offline'));
    expect(await session.addComment({ scope: 'overall', text: 'saved' })).toBe(true);
    expect(session.getState().error).toContain('saved');
    expect(session.getState().error).toContain('offline');
    expect(session.getState().data?.branch).toBe('main');
    session.dispose();
  });
  it('retains a newer draft after an older submission completes', async () => {
    const { client, session } = setup();
    const pending = deferred<object>();
    client.addComment.mockReturnValueOnce(pending.promise);
    session.activate('a', { mode: 'uncommitted' });
    session.openTextDraft('overall');
    session.setTextDraft('overall', 'first');
    const saving = session.submitTextDraft('overall', { scope: 'overall', text: 'first' });
    session.setTextDraft('overall', 'new text');
    pending.resolve({});
    await saving;
    expect(session.getState().textDrafts.overall.text).toBe('new text');
    session.dispose();
  });
  it('reconciles on subscription notification, keeping confirmed data on failure', async () => {
    const { client, session, change } = setup();
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data?.branch).toBe('main'));
    client.diff.mockRejectedValueOnce(new Error('disconnected'));
    change();
    await vi.waitFor(() => expect(session.getState().error).toBe('disconnected'));
    expect(session.getState().data?.branch).toBe('main');
    client.diff.mockResolvedValueOnce(snapshot('reconnected'));
    change();
    await vi.waitFor(() => expect(session.getState().data?.branch).toBe('reconnected'));
    expect(session.getState().error).toBeNull();
    session.dispose();
  });
  it('does not confirm a clipboard write after switching reviews', async () => {
    const { client, session } = setup();
    const clipboard = deferred<void>();
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    const copying = session.copyPrompt(() => clipboard.promise);
    session.activate('b', { mode: 'uncommitted' });
    clipboard.resolve();
    await copying;
    expect(client.changeCommentStatus).not.toHaveBeenCalled();
    session.dispose();
  });
  it('allows retrying confirmation after clipboard success', async () => {
    const { client, session } = setup();
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    client.changeCommentStatus.mockRejectedValueOnce(new Error('offline'));
    await session.copyPrompt(async () => {});
    expect(session.getState().error).toContain('Copied, but confirmation failed');
    expect(session.getState().copyPending).toEqual([]);
    await session.confirmCopy(session.getState().copyPending!);
    expect(session.getState().copyPending).toBeNull();
    session.dispose();
  });

  it('keeps line drafts separate by file and retains rejected submissions', async () => {
    const { client, session } = setup();
    const file = (path: string) => ({
      path,
      status: 'modified' as const,
      added: 1,
      removed: 0,
      hunks: [{ header: '@@', lines: [{ kind: 'add' as const, newNo: 1, text: path }] }],
      collapsedByDefault: false,
      hash: path,
    });
    session.activate('a', { mode: 'uncommitted' });
    session.beginDraft(file('a'), 'new', 1, false);
    session.setDraftText('draft for a');
    session.beginDraft(file('b'), 'new', 1, false);
    expect(session.getState().draft?.text).toBe('');
    session.setDraftText('draft for b');
    session.beginDraft(file('a'), 'new', 1, false);
    expect(session.getState().draft?.text).toBe('draft for a');
    client.addComment.mockRejectedValueOnce(new Error('save failed'));
    expect(await session.submitDraft('draft for a')).toBe(false);
    expect(session.getState().draft?.text).toBe('draft for a');
    session.beginDraft(file('b'), 'new', 1, false);
    expect(session.getState().draft?.text).toBe('draft for b');
    session.dispose();
  });
  it('confirms only the comments included in the copied snapshot', async () => {
    const { client, session } = setup();
    const pending = deferred<void>();
    const comment = {
      id: 'one',
      scope: 'overall' as const,
      text: 'first',
      status: 'open' as const,
      createdAt: '',
      outdated: false,
    };
    client.diff.mockResolvedValueOnce({ ...snapshot('main'), comments: [comment] });
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data?.comments).toHaveLength(1));
    const copying = session.copyPrompt(() => pending.promise);
    client.diff.mockResolvedValueOnce({ ...snapshot('main'), comments: [comment, { ...comment, id: 'two' }] });
    await session.refresh();
    pending.resolve();
    await copying;
    expect(client.changeCommentStatus).toHaveBeenCalledWith('a', { mode: 'uncommitted' }, ['one'], 'confirmCopy');
    session.dispose();
  });

  it('does not revive subscriptions after disposal during addRepo', async () => {
    const { client, session } = setup();
    const pending = deferred<{ id: string }>();
    client.addRepo.mockReturnValueOnce(pending.promise);
    const adding = session.addRepo('/repo');
    session.dispose();
    pending.resolve({ id: 'a' });
    expect(await adding).toBe(false);
    expect(await session.addRepo('/later')).toBe(false);
    session.activate('b', { mode: 'uncommitted' });
    expect(client.subscribe).not.toHaveBeenCalled();
  });
  it('does not report an obsolete refresh failure after a later success', async () => {
    const { client, session } = setup();
    const pending = deferred<DiffResponse>();
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    client.diff.mockReturnValueOnce(pending.promise);
    const saving = session.addComment({ scope: 'overall', text: 'saved' });
    await vi.waitFor(() => expect(client.diff).toHaveBeenCalledTimes(2));
    await session.refresh();
    pending.reject(new Error('obsolete'));
    await saving;
    expect(session.getState().error).toBeNull();
    session.dispose();
  });
  it('isolates branch drafts when HEAD changes while base stays the same', async () => {
    const { client, session } = setup();
    client.diff.mockResolvedValueOnce(snapshot('feature-a'));
    session.activate('a', { mode: 'branch', base: 'main' });
    await vi.waitFor(() => expect(session.getState().data?.branch).toBe('feature-a'));
    session.openTextDraft('overall');
    session.setTextDraft('overall', 'branch a');
    client.diff.mockResolvedValueOnce(snapshot('feature-b'));
    await session.refresh();
    expect(session.getState().textDrafts.overall).toBeUndefined();
    session.openTextDraft('overall');
    session.setTextDraft('overall', 'branch b');
    client.diff.mockResolvedValueOnce(snapshot('feature-a'));
    await session.refresh();
    expect(session.getState().textDrafts.overall?.text).toBe('branch a');
    session.dispose();
  });
  it('notifies selected subscribers only when their selection changes', () => {
    const { session } = setup();
    const files = vi.fn();
    const draft = vi.fn();
    const offFiles = session.subscribeSelector((s) => s.data, files);
    const offDraft = session.subscribeSelector((s) => s.textDrafts, draft);
    session.activate('a', { mode: 'uncommitted' });
    files.mockClear();
    draft.mockClear();
    session.openTextDraft('overall');
    session.setTextDraft('overall', 'typed');
    expect(files).not.toHaveBeenCalled();
    expect(draft).toHaveBeenCalled();
    offFiles();
    offDraft();
    session.dispose();
  });
  it('explains when a line range crosses files', () => {
    const { session } = setup();
    const file = (path: string) => ({
      path,
      status: 'modified' as const,
      added: 1,
      removed: 0,
      hunks: [{ header: '@@', lines: [{ kind: 'add' as const, newNo: 1, text: path }] }],
      collapsedByDefault: false,
      hash: path,
    });
    session.activate('a', { mode: 'uncommitted' });
    session.beginDraft(file('a'), 'new', 1, false);
    session.beginDraft(file('b'), 'new', 1, true);
    expect(session.getState().draft?.notice).toContain("Can't extend a range into another file");
    session.dispose();
  });
  it('coalesces events during the initial read into one subsequent reconciliation', async () => {
    const { client, session, change } = setup();
    const initial = deferred<DiffResponse>();
    client.diff.mockReturnValueOnce(initial.promise).mockResolvedValueOnce(snapshot('reconciled'));
    session.activate('a', { mode: 'uncommitted' });
    change(); change(); change();
    await Promise.resolve();
    expect(client.diff).toHaveBeenCalledTimes(1);
    initial.resolve(snapshot('initial'));
    await vi.waitFor(() => expect(session.getState().data?.branch).toBe('reconciled'));
    expect(client.diff).toHaveBeenCalledTimes(2);
    session.dispose();
  });

  it('saves, cancels and edits drafts and forwards review commands', async () => {
    const { client, session } = setup();
    const file = { path: 'a', status: 'modified' as const, added: 1, removed: 0, hunks: [{ header: '@@', lines: [{ kind: 'add' as const, newNo: 1, text: 'line' }] }], collapsedByDefault: false, hash: 'hash' };
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    session.beginDraft(file, 'new', 1, false); session.setDraftText('line draft');
    expect(await session.submitDraft('line draft')).toBe(true);
    expect(session.getState().draft).toBeNull();
    session.beginDraft(file, 'new', 1, false); session.cancelDraft();
    expect(session.getState().draft).toBeNull();
    session.openTextDraft('edit:one'); session.setTextDraft('edit:one', 'edited');
    expect(await session.editComment('one', 'edited')).toBe(true);
    expect(session.getState().textDrafts['edit:one']).toBeUndefined();
    session.openTextDraft('overall'); session.cancelTextDraft('overall');
    expect(session.getState().textDrafts.overall).toBeUndefined();
    await session.deleteComment('one'); await session.changeStatus(['two'], 'resolve');
    await session.setViewed(file, true); await session.setViewed(file, false);
    expect(client.deleteComment).toHaveBeenCalledWith('a', { mode: 'uncommitted' }, 'one');
    expect(client.changeCommentStatus).toHaveBeenCalledWith('a', { mode: 'uncommitted' }, ['two'], 'resolve');
    expect(client.setViewed).toHaveBeenNthCalledWith(1, 'a', { mode: 'uncommitted' }, 'a', 'hash');
    expect(client.setViewed).toHaveBeenNthCalledWith(2, 'a', { mode: 'uncommitted' }, 'a', null);
    session.reportError('problem'); expect(session.getState().error).toBe('problem'); session.dispose();
  });
  it('selects a preferred repository, initializes default base and handles repository errors', async () => {
    const { client, session } = setup();
    client.repos.mockResolvedValue([{ id: 'one', path: '/one', name: 'one' }, { id: 'two', path: '/two', name: 'two' }]);
    client.branches.mockResolvedValue({ local: ['main'], remote: [], defaultBase: 'main' });
    await session.initialize('two', { mode: 'branch' });
    await vi.waitFor(() => expect(session.getState().query).toEqual({ mode: 'branch', base: 'main' }));
    expect(session.getState().repoId).toBe('two');
    client.addRepo.mockResolvedValue({ id: 'one' }); expect(await session.addRepo('/one')).toBe(true);
    expect(session.getState().repoId).toBe('one');
    client.addRepo.mockRejectedValueOnce('failed add'); expect(await session.addRepo('/bad')).toBe(false);
    expect(session.getState().error).toBe('failed add'); session.dispose();
    const another = setup(); another.client.repos.mockRejectedValueOnce(new Error('unavailable'));
    await another.session.initialize(); expect(another.session.getState().error).toBe('unavailable'); another.session.dispose();
  });
  it('preserves the comment state if clipboard access is denied', async () => {
    const { client, session } = setup();
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    await session.copyPrompt(async () => { throw new Error('denied'); });
    expect(session.getState().error).toContain('Nothing was marked as sent');
    expect(client.changeCommentStatus).not.toHaveBeenCalled(); session.dispose();
  });

  it('does not send commands without an active review and ignores repeat activation', async () => {
    const { client, session } = setup();
    expect(await session.refresh()).toBe(false);
    expect(await session.submitDraft('missing')).toBe(false);
    expect(await session.addComment({ scope: 'overall', text: 'missing' })).toBe(false);
    await session.copyPrompt(async () => { throw new Error('not called'); });
    session.setDraftText('ignored');
    session.activate('a', { mode: 'uncommitted' }); session.activate('a', { mode: 'uncommitted' });
    expect(client.subscribe).toHaveBeenCalledTimes(1); session.dispose();
    await session.addRepo('/new'); expect(client.addRepo).not.toHaveBeenCalled();
  });
  it('reports branch lookup failure and ignores a late failure from the previous repository', async () => {
    const { client, session } = setup(); const pending = deferred<{ local: string[]; remote: string[]; defaultBase: string | null }>();
    client.branches.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('branches unavailable'));
    session.activate('a', { mode: 'uncommitted' }); session.activate('b', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().error).toBe('branches unavailable'));
    pending.reject(new Error('old failure')); await Promise.resolve();
    expect(session.getState().error).toBe('branches unavailable'); session.dispose();
  });
  it('keeps newer line input and does not remove another file draft when a save completes', async () => {
    const { client, session } = setup(); const pending = deferred<object>();
    const file = (path: string) => ({ path, status: 'modified' as const, added: 1, removed: 0, hunks: [{ header: '@@', lines: [{ kind: 'add' as const, newNo: 1, text: path }] }], collapsedByDefault: false, hash: path });
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    session.beginDraft(file('a'), 'new', 1, false); session.setDraftText('first');
    client.addComment.mockReturnValueOnce(pending.promise);
    const saving = session.submitDraft('first');
    session.beginDraft(file('b'), 'new', 1, false); session.setDraftText('second');
    pending.resolve({}); await saving;
    expect(session.getState().draft?.text).toBe('second');
    session.beginDraft(file('a'), 'new', 1, false); expect(session.getState().draft?.text).toBe('');
    session.dispose();
  });
  it('keeps text available on rejected edit and clears a completed save in its original context', async () => {
    const { client, session } = setup(); const pending = deferred<object>();
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    session.openTextDraft('edit:one'); session.setTextDraft('edit:one', 'edited');
    client.editComment.mockRejectedValueOnce(new Error('offline'));
    expect(await session.editComment('one', 'edited')).toBe(false);
    expect(session.getState().textDrafts['edit:one'].text).toBe('edited');
    session.openTextDraft('overall'); session.setTextDraft('overall', 'saved');
    client.addComment.mockReturnValueOnce(pending.promise);
    const saving = session.submitTextDraft('overall', { scope: 'overall', text: 'saved' });
    session.activate('b', { mode: 'uncommitted' }); pending.resolve({}); await saving;
    session.activate('a', { mode: 'uncommitted' });
    expect(session.getState().textDrafts.overall).toBeUndefined();
    expect(session.getState().textDrafts['edit:one'].text).toBe('edited'); session.dispose();
  });
  it('stops deferred event refreshes and loading after disposal or a context change', async () => {
    const { client, session, change } = setup();
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    change(); session.activate('b', { mode: 'uncommitted' }); await Promise.resolve();
    await vi.waitFor(() => expect(client.diff).toHaveBeenCalledTimes(2));
    change(); session.dispose(); await Promise.resolve();
    expect(client.diff).toHaveBeenCalledTimes(2);
  });

  it('keeps a post-send inspection error until a later inspection succeeds', async () => {
    const { client } = setup();
    const state = { id: 'review', repoId: 'a', closed: false, closure: null, target: { mode: 'uncommitted' as const }, activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds: [] };
    const agent = { inspect: vi.fn().mockResolvedValueOnce(state).mockRejectedValueOnce(new Error('inspection failed')).mockResolvedValue({ ...state, activeBatchId: 'batch' }), send: vi.fn().mockResolvedValue({ batchId: 'batch', revisionId: 'revision' }), close: vi.fn(), dismissNotes: vi.fn(), setTarget: vi.fn(), round: vi.fn() };
    const session = createSession(client, { agent, preferred: 'a' });
    await session.initialize();
    await vi.waitFor(() => expect(session.getState().agent).not.toBeNull());
    await session.sendToAgent();
    expect(session.getState().agentError).toBe('inspection failed');
    await vi.waitFor(() => expect(session.getState().agentError).toBeNull(), { timeout: 3000 });
    expect(session.getState().agent?.activeBatchId).toBe('batch');
    session.dispose();
  });

  it('ignores stale agent inspections, rejects duplicate sends, and stops work on dispose', async () => {
    const { client } = setup();
    const stale = deferred<import('../../src/contracts/http/agent-contract').AgentReview>();
    const sending = deferred<{ batchId: string; revisionId: string }>();
    const before = { id: 'review', repoId: 'a', closed: false, closure: null, target: { mode: 'uncommitted' as const }, activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds: [] };
    const agent = { inspect: vi.fn().mockReturnValueOnce(stale.promise).mockResolvedValue({ ...before, activeBatchId: 'batch' }), send: vi.fn().mockReturnValue(sending.promise), close: vi.fn(), dismissNotes: vi.fn(), setTarget: vi.fn(), round: vi.fn() };
    const session = createSession(client, { agent, preferred: 'a' });
    void session.initialize();
    const first = session.sendToAgent();
    await session.sendToAgent();
    expect(agent.send).toHaveBeenCalledTimes(1);
    sending.resolve({ batchId: 'batch', revisionId: 'revision' });
    await first;
    stale.resolve(before);
    await Promise.resolve();
    expect(session.getState().agent?.activeBatchId).toBe('batch');
    session.dispose();
    await session.closeAgentReview('approved');
    expect(agent.close).not.toHaveBeenCalled();
  });

  it('closes the review with the verdict and the note', async () => {
    const { client } = setup();
    const review = { id: 'review', repoId: 'a', closed: false, closure: null, target: { mode: 'uncommitted' as const }, activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds: [] };
    const closure = { by: 'reviewer' as const, verdict: 'dismissed' as const, note: 'Not this way', at: '2026-01-01T00:00:00.000Z' };
    const agent = {
      inspect: vi.fn().mockResolvedValue(review), send: vi.fn(), dismissNotes: vi.fn(), setTarget: vi.fn(), round: vi.fn(),
      close: vi.fn().mockResolvedValue({ closed: true, closure }),
    };
    const session = createSession(client, { agent, preferred: 'a' });
    await session.initialize();
    agent.inspect.mockResolvedValue({ ...review, closed: true, closure });
    expect(await session.closeAgentReview('dismissed', 'Not this way')).toBe(true);
    expect(agent.close).toHaveBeenCalledExactlyOnceWith({ verdict: 'dismissed', note: 'Not this way' });
    expect(session.getState().agent?.closure).toEqual(closure);
    agent.close.mockRejectedValueOnce(new Error('verdict must be approved, approved-commit or dismissed'));
    expect(await session.closeAgentReview('approved')).toBe(false);
    expect(agent.close).toHaveBeenLastCalledWith({ verdict: 'approved' });
    expect(session.getState().agentError).toBe('verdict must be approved, approved-commit or dismissed');
    session.dispose();
  });

  it('does not inspect or reload after a send finishes following disposal', async () => {
    const { client } = setup();
    const sending = deferred<{ batchId: string; revisionId: string }>();
    const review = { id: 'review', repoId: 'a', closed: false, closure: null, target: { mode: 'uncommitted' as const }, activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds: [] };
    const agent = { inspect: vi.fn().mockResolvedValue(review), send: vi.fn().mockReturnValue(sending.promise), close: vi.fn(), dismissNotes: vi.fn(), setTarget: vi.fn(), round: vi.fn() };
    const session = createSession(client, { agent, preferred: 'a' });
    await session.initialize();
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    const task = session.sendToAgent();
    session.dispose();
    sending.resolve({ batchId: 'batch', revisionId: 'revision' });
    await task;
    expect(agent.inspect).toHaveBeenCalledTimes(1);
    expect(client.diff).toHaveBeenCalledTimes(1);
  });

});

describe('the compared range of an agent review', () => {
  type Review = import('../../src/contracts/http/agent-contract').AgentReview;
  const review = (target: Review['target'], activeBatchId: string | null = null): Review => ({
    id: 'review', repoId: 'a', closed: false, closure: null, target, activeBatchId, awaitingAgent: false, revisions: [], replies: [], rounds: [],
  });
  const branch = { mode: 'branch', base: 'main' } as const;
  function agentSetup(first: Promise<Review> | Review) {
    const { client } = setup();
    client.repos.mockResolvedValue([{ id: 'a', path: '/a', name: 'A' }]);
    const agent = {
      inspect: vi.fn<() => Promise<Review>>().mockReturnValueOnce(Promise.resolve(first)),
      send: vi.fn(), close: vi.fn(), dismissNotes: vi.fn(), setTarget: vi.fn(), round: vi.fn(),
    };
    const session = createSession(client, { agent, preferred: 'a', query: { mode: 'uncommitted' } });
    return { client, agent, session };
  }

  it('waits for the review before loading the diff, then shows the review target', async () => {
    const inspected = deferred<Review>();
    const { client, agent, session } = agentSetup(inspected.promise);
    agent.inspect.mockResolvedValue(review(branch));
    const initialized = session.initialize();
    await Promise.resolve();
    expect(client.repos).not.toHaveBeenCalled();
    expect(client.diff).not.toHaveBeenCalled();
    inspected.resolve(review(branch));
    await initialized;
    expect(session.getState().query).toEqual(branch);
    await vi.waitFor(() => expect(client.diff).toHaveBeenCalledExactlyOnceWith('a', branch));
    session.dispose();
  });

  it('shows the error and loads nothing while the review cannot be read, then follows it once it can', async () => {
    vi.useFakeTimers();
    try {
      const { client, agent, session } = agentSetup(Promise.reject(new Error('Invalid review credentials')));
      agent.inspect.mockResolvedValue(review(branch));
      await session.initialize();
      expect(session.getState().agentError).toBe('Invalid review credentials');
      expect(client.diff).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2000);
      expect(session.getState().query).toEqual(branch);
      expect(client.diff).toHaveBeenCalledWith('a', branch);
      session.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('follows a target set in another tab and does not reload for the same target', async () => {
    vi.useFakeTimers();
    try {
      const { client, agent, session } = agentSetup(review({ mode: 'uncommitted' }));
      agent.inspect.mockResolvedValue(review({ mode: 'uncommitted' }));
      await session.initialize();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.diff).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(client.diff).toHaveBeenCalledTimes(1);
      agent.inspect.mockResolvedValue(review({ mode: 'uncommitted', head: 'layer-1' }));
      await vi.advanceTimersByTimeAsync(2000);
      expect(session.getState().query).toEqual({ mode: 'uncommitted', head: 'layer-1' });
      expect(client.diff).toHaveBeenLastCalledWith('a', { mode: 'uncommitted', head: 'layer-1' });
      expect(client.diff).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2000);
      expect(client.diff).toHaveBeenCalledTimes(2);
      session.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('changes the target through the review and keeps the range when the review refuses', async () => {
    const { client, agent, session } = agentSetup(review({ mode: 'uncommitted' }));
    agent.inspect.mockResolvedValue(review({ mode: 'uncommitted' }));
    await session.initialize();
    agent.setTarget.mockRejectedValueOnce(new Error('The compared range can change once the agent answers the current batch'));
    expect(await session.changeTarget(branch)).toBe(false);
    expect(agent.setTarget).toHaveBeenCalledWith(branch);
    expect(session.getState().agentError).toBe('The compared range can change once the agent answers the current batch');
    expect(session.getState().query).toEqual({ mode: 'uncommitted' });

    agent.setTarget.mockResolvedValueOnce({ target: branch });
    agent.inspect.mockResolvedValue(review(branch));
    expect(await session.changeTarget(branch)).toBe(true);
    expect(session.getState().query).toEqual(branch);
    expect(session.getState().agentError).toBeNull();
    expect(client.diff).toHaveBeenCalledWith('a', branch);
    session.dispose();
  });

  it('switches the range directly outside an agent review', async () => {
    const { client, session } = setup();
    session.activate('a', { mode: 'uncommitted' });
    expect(await session.changeTarget(branch)).toBe(true);
    expect(session.getState().query).toEqual(branch);
    await vi.waitFor(() => expect(client.diff).toHaveBeenLastCalledWith('a', branch));
    expect(await createSession(client).changeTarget(branch)).toBe(false);
  });
});

describe('reading working-tree files', () => {
  it('is unavailable when the client cannot read the working tree', () => {
    expect(setup().session.loadFileLines).toBeNull();
  });

  it('reads from the active repository and shows a failure as the error', async () => {
    const fileLines = vi.fn().mockResolvedValueOnce({ lines: ['a'] }).mockRejectedValueOnce(new Error('gone'));
    const { client } = setup();
    const session = createSession({ ...client, fileLines });
    expect(await session.loadFileLines!('x.ts')).toBeNull(); // no repository yet
    expect(fileLines).not.toHaveBeenCalled();
    session.activate('repo', { mode: 'uncommitted' });
    expect(await session.loadFileLines!('x.ts')).toEqual(['a']);
    expect(fileLines).toHaveBeenCalledWith('repo', 'x.ts');
    expect(await session.loadFileLines!('y.ts')).toBeNull();
    expect(session.getState().error).toBe('gone');
  });

  it('does not report a failure for a repository the reviewer has left', async () => {
    const pending = deferred<{ lines: string[] }>();
    const { client } = setup();
    const session = createSession({ ...client, fileLines: vi.fn(() => pending.promise) });
    session.activate('a', { mode: 'uncommitted' });
    const reading = session.loadFileLines!('x.ts');
    session.activate('b', { mode: 'uncommitted' });
    pending.reject(new Error('late'));
    expect(await reading).toBeNull();
    expect(session.getState().error).not.toBe('late');
    session.dispose();
    expect(await session.loadFileLines!('x.ts')).toBeNull();
  });

  it('opens the folder picker and reports a failure, without one where the client has none', async () => {
    const { client, session } = setup();
    expect(await session.pickRepo()).toBeNull();
    const pickRepo = vi.fn().mockResolvedValueOnce({ path: '/repo' }).mockRejectedValueOnce(new Error('denied'));
    const picking = createSession({ ...client, pickRepo });
    expect(await picking.pickRepo()).toBe('/repo');
    expect(await picking.pickRepo()).toBeNull();
    expect(picking.getState().error).toBe('denied');
    picking.dispose();
    expect(await picking.pickRepo()).toBeNull();
    expect(pickRepo).toHaveBeenCalledTimes(2);
  });

  it('adds a reply at its parent location and clears its draft once saved', async () => {
    const { client, session } = setup();
    session.activate('a', { mode: 'uncommitted' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    const parent = { id: 'p', scope: 'file' as const, path: 'a.ts', text: 'Why?', status: 'answered' as const, outdated: false, createdAt: '2026-01-01' };
    session.openTextDraft('reply:p');
    session.setTextDraft('reply:p', 'Because');
    expect(await session.replyTo(parent, 'Because')).toBe(true);
    expect(client.addComment).toHaveBeenCalledWith('a', { mode: 'uncommitted' }, { scope: 'file', text: 'Because', anchor: undefined, path: 'a.ts', parentId: 'p' });
    expect(session.getState().textDrafts['reply:p']).toBeUndefined();
  });

  it('reads a layer file at its ref in branch mode and from the working tree otherwise', async () => {
    const { client } = setup();
    const fileLines = vi.fn().mockResolvedValue({ lines: ['x'] });
    const session = createSession({ ...client, fileLines });
    session.activate('a', { mode: 'branch', base: 'main', head: 'feat/1' });
    await vi.waitFor(() => expect(session.getState().data).not.toBeNull());
    await session.loadFileLines!('x.ts');
    expect(fileLines).toHaveBeenLastCalledWith('a', 'x.ts', 'feat/1');
    session.activate('a', { mode: 'uncommitted', head: 'feat/1' });
    await vi.waitFor(() => expect(session.getState().query.mode).toBe('uncommitted'));
    await session.loadFileLines!('x.ts');
    expect(fileLines).toHaveBeenLastCalledWith('a', 'x.ts');
  });

  it('resets base and head when switching or adding a repository in branch mode', async () => {
    const { client, session } = setup();
    client.branches.mockImplementation(async (id: string) =>
      id === 'a'
        ? { local: ['main', 'xy'], remote: [], defaultBase: 'main' }
        : id === 'b'
          ? { local: ['main'], remote: [], defaultBase: 'main' }
          : { local: ['trunk'], remote: [], defaultBase: null },
    );
    client.repos.mockResolvedValue([
      { id: 'a', path: '/a', name: 'A' },
      { id: 'b', path: '/b', name: 'B' },
      { id: 'c', path: '/c', name: 'C' },
    ]);
    session.activate('a', { mode: 'branch', base: 'xy', head: 'feat/1' });
    await vi.waitFor(() => expect(client.diff).toHaveBeenCalledWith('a', { mode: 'branch', base: 'xy', head: 'feat/1' }));
    client.diff.mockClear();

    session.selectRepo('b');
    await vi.waitFor(() => expect(client.diff).toHaveBeenCalledWith('b', { mode: 'branch', base: 'main' }));
    expect(client.diff).not.toHaveBeenCalledWith('b', expect.objectContaining({ base: 'xy' }));

    client.addRepo.mockResolvedValue({ id: 'c' });
    expect(await session.addRepo('/c')).toBe(true);
    await vi.waitFor(() => expect(client.diff).toHaveBeenCalledWith('c', { mode: 'branch', base: 'trunk' }));
  });
});

describe('round changes', () => {
  const round = (number: number, comparable = true, answered = true) => ({
    batchId: `batch-${number}`, number, sentRevisionId: `sent-${number}`, submittedRevisionId: answered ? `answer-${number}` : null, summary: null,
    sentAt: '2026-01-01T10:00:00.000Z', answeredAt: answered ? '2026-01-01T10:05:00.000Z' : null, replies: 1, comparable,
  });
  const file = { path: 'b.txt', status: 'modified' as const, added: 1, removed: 1, hunks: [], collapsedByDefault: false, hash: 'h' };
  const changes = (number: number) => ({
    kind: 'changes' as const, batchId: `batch-${number}`, number, sentAt: '2026-01-01T10:00:00.000Z', answeredAt: '2026-01-01T10:05:00.000Z', files: [file],
  });
  async function agentSession(rounds: ReturnType<typeof round>[]) {
    const { client } = setup();
    const review = { id: 'review', repoId: 'a', closed: false, closure: null, target: { mode: 'uncommitted' as const }, activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds };
    const agent = { inspect: vi.fn().mockResolvedValue(review), send: vi.fn(), close: vi.fn(), dismissNotes: vi.fn(), setTarget: vi.fn(), round: vi.fn() };
    const session = createSession(client, { agent, preferred: 'a' });
    await session.initialize();
    return { session, agent, client };
  }

  it('loads a round, then shows it, and keeps it so a second look asks the server nothing', async () => {
    const { session, agent } = await agentSession([round(1)]);
    const loading = deferred<ReturnType<typeof changes>>();
    agent.round.mockReturnValueOnce(loading.promise);
    const shown = session.showRound('batch-1');
    expect(session.getState().round).toEqual({ batchId: 'batch-1', number: 1, status: 'loading', files: [], error: null });
    loading.resolve(changes(1));
    await shown;
    expect(session.getState().round).toEqual({ batchId: 'batch-1', number: 1, status: 'ready', files: [file], error: null });
    await session.showRound(null);
    expect(session.getState().round).toBeNull();
    await session.showRound('batch-1');
    expect(session.getState().round?.status).toBe('ready');
    expect(agent.round).toHaveBeenCalledTimes(1);
    expect(agent.round).toHaveBeenCalledWith('batch-1');
    session.dispose();
  });

  it('shows the latest answer to a quick switch between rounds, not a late one', async () => {
    const { session, agent } = await agentSession([round(1), round(2)]);
    const first = deferred<ReturnType<typeof changes>>();
    agent.round.mockReturnValueOnce(first.promise).mockResolvedValueOnce(changes(2));
    const one = session.showRound('batch-1');
    await session.showRound('batch-2');
    first.resolve(changes(1));
    await one;
    expect(session.getState().round).toMatchObject({ batchId: 'batch-2', number: 2, status: 'ready' });
    session.dispose();
  });

  it('shows a round that cannot be shown as unavailable, and a failure as an error that a retry can clear', async () => {
    const { session, agent } = await agentSession([round(1, false), round(2)]);
    agent.round.mockResolvedValueOnce({ kind: 'unavailable', batchId: 'batch-1', number: 1 });
    await session.showRound('batch-1');
    expect(session.getState().round).toEqual({ batchId: 'batch-1', number: 1, status: 'unavailable', files: [], error: null });
    agent.round.mockRejectedValueOnce(new Error('git failed')).mockResolvedValueOnce(changes(2));
    await session.showRound('batch-2');
    expect(session.getState().round).toEqual({ batchId: 'batch-2', number: 2, status: 'error', files: [], error: 'git failed' });
    await session.showRound('batch-2');
    expect(session.getState().round?.status).toBe('ready');
    session.dispose();
  });

  it('toggles the latest answered round, and does nothing when it cannot be shown', async () => {
    const { session, agent } = await agentSession([round(1), round(2), round(3, false, false)]);
    agent.round.mockResolvedValue(changes(2));
    await session.showLatestRound();
    expect(session.getState().round?.batchId).toBe('batch-2');
    await session.showLatestRound();
    expect(session.getState().round).toBeNull();
    session.dispose();

    const unavailable = await agentSession([round(1), round(2, false)]);
    await unavailable.session.showLatestRound();
    expect(unavailable.session.getState().round).toBeNull();
    expect(unavailable.agent.round).not.toHaveBeenCalled();
    await unavailable.session.showRound('batch-1');
    await unavailable.session.showLatestRound();
    expect(unavailable.session.getState().round).toBeNull();
    unavailable.session.dispose();
  });

  it('shows nothing outside an agent review or after disposal', async () => {
    const { session } = setup();
    await session.showRound('batch-1');
    await session.showLatestRound();
    expect(session.getState().round).toBeNull();
    const agentOne = await agentSession([round(1)]);
    agentOne.session.dispose();
    await agentOne.session.showRound('batch-1');
    expect(agentOne.agent.round).not.toHaveBeenCalled();
  });
});

describe('answer detection', () => {
  const round = (number: number, answered: boolean, replies = 1) => ({
    batchId: `batch-${number}`, number, sentRevisionId: `sent-${number}`, submittedRevisionId: answered ? `answer-${number}` : null, summary: null,
    sentAt: '2026-01-01T10:00:00.000Z', answeredAt: answered ? '2026-01-01T10:05:00.000Z' : null, replies, comparable: answered,
  });
  const review = (rounds: ReturnType<typeof round>[], closed = false) => ({
    id: 'review', repoId: 'a', closed, closure: closed ? { by: 'agent' as const, verdict: null, note: null, at: null } : null,
    target: { mode: 'uncommitted' as const }, activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds,
  });
  async function watching(first: ReturnType<typeof review> | Error) {
    vi.useFakeTimers();
    const { client } = setup();
    const agent = { inspect: vi.fn(), send: vi.fn(), close: vi.fn(), dismissNotes: vi.fn(), setTarget: vi.fn(), round: vi.fn() };
    if (first instanceof Error) agent.inspect.mockRejectedValueOnce(first);
    else agent.inspect.mockResolvedValueOnce(first);
    const session = createSession(client, { agent, preferred: 'a' });
    await session.initialize();
    /** The next poll sees this review. */
    const poll = async (next: ReturnType<typeof review> | Error) => {
      if (next instanceof Error) agent.inspect.mockRejectedValueOnce(next);
      else agent.inspect.mockResolvedValueOnce(next);
      await vi.advanceTimersByTimeAsync(2000);
    };
    return { session, poll, done: () => { session.dispose(); vi.useRealTimers(); } };
  }

  it('does not announce rounds already answered when the page loads', async () => {
    const { session, poll, done } = await watching(review([round(1, true)]));
    expect(session.getState().answer).toBeNull();
    await poll(review([round(1, true)]));
    expect(session.getState().answer).toBeNull();
    done();
  });

  it('announces a newly answered round once, and lets the reviewer acknowledge it', async () => {
    const { session, poll, done } = await watching(review([round(1, false)]));
    const seen = vi.fn();
    session.subscribeSelector((state) => state.answer, seen);
    await poll(review([round(1, true, 3)]));
    expect(session.getState().answer).toEqual({ batchId: 'batch-1', number: 1, replies: 3 });
    await poll(review([round(1, true, 3)]));
    expect(seen).toHaveBeenCalledTimes(1);
    session.acknowledgeAnswer();
    expect(session.getState().answer).toBeNull();
    await poll(review([round(1, true, 3)]));
    expect(session.getState().answer).toBeNull();
    done();
  });

  it('announces the newest of two rounds answered between polls', async () => {
    const { session, poll, done } = await watching(review([]));
    await poll(review([round(1, true), round(2, true, 2)]));
    expect(session.getState().answer).toEqual({ batchId: 'batch-2', number: 2, replies: 2 });
    done();
  });

  it('never announces a close, and does not take a failed first look as the page load', async () => {
    const { session, poll, done } = await watching(new Error('offline'));
    await poll(review([round(1, false)], true));
    expect(session.getState().answer).toBeNull();
    await poll(new Error('offline again'));
    await poll(review([round(1, false), round(2, true)], true));
    expect(session.getState().answer).toMatchObject({ batchId: 'batch-2' });
    done();
  });

  it('clears the announcement when a round is opened', async () => {
    const { session, poll, done } = await watching(review([round(1, false)]));
    await poll(review([round(1, true)]));
    await session.showRound(null);
    expect(session.getState().answer).not.toBeNull();
    const opened = session.showRound('batch-1');
    expect(session.getState().answer).toBeNull();
    await opened;
    done();
  });
});

describe('inviting an agent', () => {
  const invited = { reviewId: 'review', repoId: 'a', reviewerToken: 'r'.repeat(43), invitation: `review.${'c'.repeat(43)}` };

  it('starts an agent review of the current repository and range, then enters it', async () => {
    const { client } = setup();
    const inviteAgent = vi.fn().mockResolvedValue(invited);
    const enterAgentReview = vi.fn();
    const session = createSession({ ...client, inviteAgent }, { enterAgentReview });
    expect(session.canInvite).toBe(true);
    expect(await session.inviteAgent()).toBe('Nothing to invite into');
    session.activate('a', { mode: 'branch', base: 'main' });
    expect(await session.inviteAgent()).toBeNull();
    expect(inviteAgent).toHaveBeenCalledExactlyOnceWith('a', { mode: 'branch', base: 'main' });
    expect(enterAgentReview).toHaveBeenCalledExactlyOnceWith(invited);
    inviteAgent.mockRejectedValueOnce(new Error('This checkout already has an open agent review (x).'));
    expect(await session.inviteAgent()).toBe('This checkout already has an open agent review (x).');
    expect(session.getState().error).toBeNull();
    expect(enterAgentReview).toHaveBeenCalledOnce();
    session.dispose();
    expect(await session.inviteAgent()).toBe('Nothing to invite into');
    expect(inviteAgent).toHaveBeenCalledTimes(2);
  });

  it('invites nothing without a way to start or enter an agent review', async () => {
    const { client } = setup();
    const inviteAgent = vi.fn().mockResolvedValue(invited);
    for (const session of [createSession(client, { enterAgentReview: vi.fn() }), createSession({ ...client, inviteAgent })]) {
      session.activate('a', { mode: 'uncommitted' });
      expect(session.canInvite).toBe(false);
      expect(await session.inviteAgent()).toBe('Nothing to invite into');
    }
    expect(inviteAgent).not.toHaveBeenCalled();
  });

  it('keeps the invitation it was given, and cancels it by closing the review as dismissed before leaving', async () => {
    const { client } = setup();
    const agent = {
      inspect: vi.fn().mockResolvedValue({
        id: 'review', repoId: 'a', closed: false, closure: null, target: { mode: 'uncommitted' as const }, activeBatchId: null,
        awaitingAgent: true, revisions: [], replies: [], rounds: [],
      }),
      send: vi.fn(), close: vi.fn().mockResolvedValue({ closed: true, closure: { by: 'reviewer', verdict: 'dismissed', note: null, at: null } }),
      dismissNotes: vi.fn(), setTarget: vi.fn(), round: vi.fn(),
    };
    const leaveAgentReview = vi.fn();
    const session = createSession(client, { agent, reviewId: 'review', invitation: invited.invitation, leaveAgentReview });
    expect(session.getState().invitation).toBe(invited.invitation);
    expect(createSession(client).getState().invitation).toBeNull();
    agent.close.mockRejectedValueOnce(new Error('Review is closed'));
    expect(await session.cancelInvitation()).toBe(false);
    expect(leaveAgentReview).not.toHaveBeenCalled();
    expect(await session.cancelInvitation()).toBe(true);
    expect(agent.close).toHaveBeenLastCalledWith({ verdict: 'dismissed', note: CANCELLED_INVITATION_NOTE });
    expect(CANCELLED_INVITATION_NOTE).toBe('Cancelled before an agent joined.');
    expect(leaveAgentReview).toHaveBeenCalledExactlyOnceWith('a');
    session.dispose();
  });

  it('words the message and the command to give the agent', () => {
    const invitation = `review.${'c'.repeat(43)}`;
    expect(invitationCommand(invitation)).toBe(`prless --agent join --invite ${invitation}`);
    expect(invitationMessage(invitation)).toBe(
      `Join my prless review with invitation ${invitation}. Run \`prless --agent join --invite ${invitation}\` in this repository, `
      + `or call start_review with invite "${invitation}" if you have the prless MCP tools.`,
    );
  });
});
