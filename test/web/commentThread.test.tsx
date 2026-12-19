// @vitest-environment jsdom
import { useState } from 'preact/hooks';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/preact';
import type { Comment } from '../../src/domain/types';
import { CommentThread, commentPlace } from '../../src/adapters/in/preact/components/CommentThread';
import { ReviewContext, type ReviewCtx } from '../../src/adapters/in/preact/review-context';

afterEach(cleanup);

it('preserves a failed edit for retry and closes the editor after a successful save', async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const comment: Comment = {
    id: 'c1', scope: 'line', text: 'original', status: 'open', outdated: false, createdAt: '2026-01-01',
    anchor: { path: 'a.txt', side: 'new', startLine: 2, endLine: 3, code: ['one', 'two'] },
  };
  const editComment = vi.fn<(id: string, text: string) => Promise<boolean>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  function Harness() {
    const [drafts, setDrafts] = useState<Record<string, { text: string }>>({});
    const context: ReviewCtx = {
    comments: [comment], draft: null, textDrafts: drafts,
    openTextDraft(key) { setDrafts((d) => ({ ...d, [key]: { text: '' } })); },
    setTextDraft(key, text) { setDrafts((d) => ({ ...d, [key]: { text } })); },
    cancelTextDraft(key) { setDrafts((d) => { const next = { ...d }; delete next[key]; return next; }); },
    beginDraft() {}, setDraftText() {}, cancelDraft() {},
    async submitDraft() { return true; },
    async addFileComment() { return true; },
    async editComment(id, text) { const ok = await editComment(id, text); if (ok) setDrafts({}); return ok; },
    async replyTo() { return true; },
    async deleteComment() { return true; },
    async changeStatus() { return true; },
  };
    return <ReviewContext.Provider value={context}><CommentThread comments={[comment]} /></ReviewContext.Provider>;
  }
  render(<Harness />);
  expect(screen.getByText('Lines 2–3')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const input = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.input(input, { target: { value: 'edited' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
  expect(editComment).toHaveBeenNthCalledWith(1, 'c1', 'edited');
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('edited');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
  expect(editComment).toHaveBeenNthCalledWith(2, 'c1', 'edited');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
  expect(editComment).toHaveBeenCalledTimes(2);
});

it('offers actions matching each lifecycle status', () => {
  const base = { scope: 'overall', createdAt: '2026-01-01', outdated: false } as const;
  const sent: Comment = { ...base, id: 'sent', text: 'Awaiting follow-up', status: 'sent', outdated: true };
  const resolved: Comment = { ...base, id: 'resolved', text: 'Finished', status: 'resolved' };
  const changeStatus = vi.fn(async () => true);
  const deleteComment = vi.fn(async () => true);
  const context: ReviewCtx = {
    comments: [sent, resolved], draft: null, textDrafts: {}, openTextDraft() {}, setTextDraft() {}, cancelTextDraft() {},
    beginDraft() {}, setDraftText() {}, cancelDraft() {},
    async submitDraft() { return true; },
    async addFileComment() { return true; },
    async editComment() { return true; }, async replyTo() { return true; },
    deleteComment, changeStatus,
  };
  render(<ReviewContext.Provider value={context}><CommentThread comments={context.comments} /></ReviewContext.Provider>);
  expect(screen.getByText('outdated')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  const [sentActions, resolvedActions] = screen.getAllByRole('button', { name: 'Reopen' });
  fireEvent.click(sentActions);
  expect(changeStatus).toHaveBeenLastCalledWith([sent.id], 'reopen');
  fireEvent.click(resolvedActions);
  expect(changeStatus).toHaveBeenLastCalledWith([resolved.id], 'reopen');
  fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
  expect(changeStatus).toHaveBeenLastCalledWith([sent.id], 'resolve');
  fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1]);
  expect(deleteComment).toHaveBeenCalledWith(resolved.id);
});

it('shows agent answers on their own thread and lets the reviewer resolve or reopen it', () => {
  const answered: Comment = { id: 'answer', scope: 'overall', text: 'Question', status: 'answered', outdated: false, createdAt: '2026-01-01' };
  const changeStatus = vi.fn(async () => true);
  const context: ReviewCtx = {
    comments: [answered], replies: [{ id: 'reply', commentId: 'answer', batchId: 'batch', revisionId: 'revision', author: 'agent', text: 'Answer' }],
    draft: null, textDrafts: {}, openTextDraft() {}, setTextDraft() {}, cancelTextDraft() {},
    beginDraft() {}, setDraftText() {}, cancelDraft() {}, async submitDraft() { return true; },
    async addFileComment() { return true; }, async editComment() { return true; }, async replyTo() { return true; }, async deleteComment() { return true; }, changeStatus,
  };
  render(<ReviewContext.Provider value={context}><CommentThread comments={[answered]} /></ReviewContext.Provider>);
  expect(screen.getByText('answered')).toBeTruthy();
  expect(screen.getByText('Agent')).toBeTruthy();
  expect(screen.getByText('Answer')).toBeTruthy();
  fireEvent.click(screen.getByText('Resolve')); expect(changeStatus).toHaveBeenCalledWith(['answer'], 'resolve');
  fireEvent.click(screen.getByText('Reopen')); expect(changeStatus).toHaveBeenCalledWith(['answer'], 'reopen');
});

it('names where each comment points and renders its text as Markdown', () => {
  const base = { status: 'open' as const, outdated: false, createdAt: '2026-01-01' };
  const anchor = { path: 'a.txt', side: 'new' as const, startLine: 4, endLine: 4, code: ['x'] };
  expect(commentPlace({ ...base, id: '1', scope: 'line', text: '', anchor })).toBe('Line 4');
  expect(commentPlace({ ...base, id: '2', scope: 'line', text: '', anchor: { ...anchor, side: 'old', endLine: 6 } })).toBe('Lines 4–6 (old)');
  expect(commentPlace({ ...base, id: '3', scope: 'file', path: 'a.txt', text: '' })).toBe('Whole file');
  expect(commentPlace({ ...base, id: '4', scope: 'overall', text: '' })).toBe('General');
  expect(commentPlace({ ...base, id: '5', scope: 'line', text: '' })).toBe('');
  const context = { textDrafts: {}, comments: [] } as unknown as ReviewCtx;
  render(<ReviewContext.Provider value={context}><CommentThread comments={[{ ...base, id: '1', scope: 'line', text: 'Use `x`', anchor }]} /></ReviewContext.Provider>);
  expect(document.querySelector('.comment .text code')?.textContent).toBe('x');
});

it('lets the reviewer reply to an agent answer and nests the reply under its parent', async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const answered: Comment = { id: 'answer', scope: 'overall', text: 'Question', status: 'answered', outdated: false, createdAt: '2026-01-01' };
  const reply: Comment = { id: 'follow', scope: 'overall', text: 'Follow-up', status: 'open', outdated: false, createdAt: '2026-01-02', parentId: 'answer' };
  const replyTo = vi.fn(async () => true);
  const context: ReviewCtx = {
    comments: [answered, reply], replies: [{ id: 'reply', commentId: 'answer', batchId: 'batch', revisionId: 'revision', author: 'agent', text: 'Answer' }],
    draft: null, textDrafts: {}, openTextDraft() {}, setTextDraft() {}, cancelTextDraft() {},
    beginDraft() {}, setDraftText() {}, cancelDraft() {}, async submitDraft() { return true; },
    async addFileComment() { return true; }, async editComment() { return true; }, replyTo, async deleteComment() { return true; },
    async changeStatus() { return true; },
  };
  const setTextDraft = vi.fn();
  const view = render(<ReviewContext.Provider value={{ ...context, setTextDraft }}><CommentThread comments={[answered, reply]} /></ReviewContext.Provider>);
  expect(view.container.querySelectorAll('.reply-item')).toHaveLength(1);
  expect(view.container.querySelector('.reply-item')?.textContent).toContain('Follow-up');
  // Answered threads show the reply box directly; typing saves a session draft.
  fireEvent.input(screen.getByRole<HTMLTextAreaElement>('textbox'), { target: { value: 'Why?' } });
  expect(setTextDraft).toHaveBeenCalledWith('reply:answer', 'Why?');
  view.rerender(<ReviewContext.Provider value={{ ...context, textDrafts: { 'reply:answer': { text: 'Why?' } } }}><CommentThread comments={[answered, reply]} /></ReviewContext.Provider>);
  const submit = screen.getAllByRole('button', { name: 'Reply' }).find((b) => !b.closest('.reply-item'));
  await act(async () => { fireEvent.click(submit!); });
  expect(replyTo).toHaveBeenCalledWith(answered, 'Why?');
  const cancelTextDraft = vi.fn();
  view.rerender(<ReviewContext.Provider value={{ ...context, cancelTextDraft, textDrafts: { 'reply:answer': { text: 'Again' } } }}><CommentThread comments={[answered, reply]} /></ReviewContext.Provider>);
  const box = screen.getByRole<HTMLTextAreaElement>('textbox');
  fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
  expect(replyTo).toHaveBeenLastCalledWith(answered, 'Again');
  fireEvent.input(box, { target: { value: '' } });
  expect(cancelTextDraft).toHaveBeenCalledWith('reply:answer');
});

it('collapses resolved root comments and lets the reviewer expand and collapse them', () => {
  const resolved: Comment = { id: 'r1', scope: 'overall', text: 'Done item', status: 'resolved', outdated: false, createdAt: '2026-01-01' };
  const context: ReviewCtx = {
    comments: [resolved], draft: null, textDrafts: {}, openTextDraft() {}, setTextDraft() {}, cancelTextDraft() {},
    beginDraft() {}, setDraftText() {}, cancelDraft() {}, async submitDraft() { return true; },
    async addFileComment() { return true; }, async editComment() { return true; }, async replyTo() { return true; },
    async deleteComment() { return true; }, async changeStatus() { return true; },
  };
  render(<ReviewContext.Provider value={context}><CommentThread comments={[resolved]} /></ReviewContext.Provider>);
  expect(screen.queryByText('You')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show' }));
  expect(screen.getByText('You')).toBeTruthy();
  fireEvent.click(screen.getByTitle('Collapse resolved comment'));
  expect(screen.queryByText('You')).toBeNull();
});

it('shows what the agent did about each thread, and asks for a reply to a question', () => {
  const answered = (id: string): Comment => ({ id, scope: 'overall', text: `Thread ${id}`, status: 'answered', outdated: false, createdAt: '2026-01-01' });
  const reply = (commentId: string, text: string, outcome?: 'fixed' | 'wont-fix' | 'question') => ({
    id: `${commentId}-${text}`, commentId, batchId: 'batch', revisionId: 'revision', author: 'agent' as const, text, ...(outcome ? { outcome } : {}),
  });
  const comments = ['fixed', 'kept', 'asked', 'plain', 'later'].map(answered);
  const context: ReviewCtx = {
    comments,
    replies: [
      reply('fixed', 'Renamed', 'fixed'), reply('kept', 'On purpose', 'wont-fix'), reply('asked', 'Which name?', 'question'),
      reply('plain', 'It is the API'), reply('later', 'Which one?', 'question'), reply('later', 'Done now', 'fixed'),
    ],
    draft: null, textDrafts: {}, openTextDraft() {}, setTextDraft() {}, cancelTextDraft() {},
    beginDraft() {}, setDraftText() {}, cancelDraft() {}, async submitDraft() { return true; },
    async addFileComment() { return true; }, async editComment() { return true; }, async replyTo() { return true; },
    async deleteComment() { return true; }, async changeStatus() { return true; },
  };
  const view = render(<ReviewContext.Provider value={context}><CommentThread comments={comments} /></ReviewContext.Provider>);
  const thread = (id: string) => [...view.container.querySelectorAll('.comment')].find((el) => el.textContent?.includes(`Thread ${id}`))!;
  const status = (id: string) => thread(id).querySelector('.meta .badge');
  const badges = (id: string) => [...thread(id).querySelectorAll('.agent-reply .badge')].map((el) => [el.className, el.textContent]);

  expect([status('fixed')?.className, status('fixed')?.textContent]).toEqual(['badge outcome-fixed', 'fixed']);
  expect([status('kept')?.className, status('kept')?.textContent]).toEqual(['badge warn', "won't fix"]);
  expect([status('asked')?.className, status('asked')?.textContent]).toEqual(['badge attention', 'needs your reply']);
  expect([status('plain')?.className, status('plain')?.textContent]).toEqual(['badge', 'answered']);
  // The latest answer decides the thread's state.
  expect(status('later')?.textContent).toBe('fixed');

  expect(badges('fixed')).toEqual([['badge outcome-fixed', 'Fixed']]);
  expect(badges('kept')).toEqual([['badge outcome-wont-fix', "Won't fix"]]);
  expect(badges('asked')).toEqual([['badge outcome-question', 'Question']]);
  expect(badges('plain')).toEqual([]);
  expect(badges('later')).toEqual([['badge outcome-question', 'Question'], ['badge outcome-fixed', 'Fixed']]);

  const placeholder = (id: string) => thread(id).querySelector('textarea')?.getAttribute('placeholder');
  expect(placeholder('asked')).toBe("Answer the agent's question… Cmd+Enter to send.");
  expect(placeholder('plain')).toBe('Write a reply… Cmd+Enter to send.');
  expect(placeholder('later')).toBe('Write a reply… Cmd+Enter to send.');
});

it('renders agent text as elements only, so markup in a reply cannot inject HTML', () => {
  const answered: Comment = { id: 'a', scope: 'overall', text: 'Thread', status: 'answered', outdated: false, createdAt: '2026-01-01' };
  const context = {
    comments: [answered], textDrafts: {},
    replies: [{ id: 'r', commentId: 'a', batchId: 'b', revisionId: 'v', author: 'agent', outcome: 'fixed', text: '<img src=x onerror="alert(1)"><script>alert(2)</script> **ok**' }],
    setTextDraft() {}, cancelTextDraft() {},
  } as unknown as ReviewCtx;
  const view = render(<ReviewContext.Provider value={context}><CommentThread comments={[answered]} /></ReviewContext.Provider>);
  const text = view.container.querySelector('.agent-reply .text')!;
  expect(text.querySelector('img, script')).toBeNull();
  expect(text.querySelector('strong')?.textContent).toBe('ok');
  expect(text.textContent).toContain('<script>alert(2)</script>');
});
