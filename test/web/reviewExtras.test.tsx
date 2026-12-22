// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { AgentNotes } from '../../src/adapters/in/preact/components/AgentNotes';
import { AgentRounds } from '../../src/adapters/in/preact/components/AgentRounds';
import { CommentBox } from '../../src/adapters/in/preact/components/CommentBox';
import { CommentThread } from '../../src/adapters/in/preact/components/CommentThread';
import { CommitBar, CommitDialog, type CommitRange } from '../../src/adapters/in/preact/components/CommitBar';
import { FileFrame } from '../../src/adapters/in/preact/components/FileFrame';
import { ImageDiff } from '../../src/adapters/in/preact/components/ImageDiff';
import { Markdown } from '../../src/adapters/in/preact/components/Markdown';
import { SettingsDialog } from '../../src/adapters/in/preact/components/SettingsDialog';
import { ReviewContext, type ReviewCtx } from '../../src/adapters/in/preact/review-context';
import { DEFAULT_SETTINGS } from '../../src/adapters/in/preact/settings';
import type { AgentRound } from '../../src/domain/agent-review';
import type { Comment, FileDiff } from '../../src/domain/types';

beforeEach(() => { Element.prototype.scrollIntoView = vi.fn(); });
afterEach(cleanup);

const file = (patch: Partial<FileDiff> = {}): FileDiff => ({ path: 'a.ts', status: 'modified', added: 1, removed: 0, hunks: [], collapsedByDefault: false, hash: 'h', ...patch });
const context = (patch: Partial<ReviewCtx> = {}): ReviewCtx => ({
  comments: [], draft: null, textDrafts: {}, openTextDraft: vi.fn(), setTextDraft: vi.fn(), cancelTextDraft: vi.fn(), beginDraft: vi.fn(), setDraftText: vi.fn(),
  cancelDraft: vi.fn(), submitDraft: vi.fn(async () => true), addFileComment: vi.fn(async () => true), editComment: vi.fn(async () => true),
  replyTo: vi.fn(async () => true), deleteComment: vi.fn(async () => true), changeStatus: vi.fn(async () => true), ...patch,
});
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;

it('labels a comment, once, and only says so when the label changed', () => {
  const onSubmit = vi.fn();
  const view = render(<CommentBox initial="text" onSubmit={onSubmit} onCancel={() => undefined} />);
  const add = () => fireEvent.click(screen.getByRole('button', { name: 'Add comment' }));
  const blocking = screen.getByRole('button', { name: 'blocking' });
  add();
  expect(onSubmit).toHaveBeenLastCalledWith('text');
  fireEvent.click(blocking);
  expect(blocking.getAttribute('aria-pressed')).toBe('true');
  add();
  expect(onSubmit).toHaveBeenLastCalledWith('text', 'blocking');
  fireEvent.click(blocking);
  add();
  expect(onSubmit).toHaveBeenLastCalledWith('text');
  view.unmount();
  render(<CommentBox initial="text" initialLabel="nit" onSubmit={onSubmit} onCancel={() => undefined} />);
  fireEvent.click(screen.getByRole('button', { name: 'nit' }));
  add();
  expect(onSubmit).toHaveBeenLastCalledWith('text', null);
  expect(screen.queryByRole('button', { name: 'Suggest change' })).toBeNull();
});

it('starts a suggestion from the commented code, below what is written', () => {
  const onTextChange = vi.fn();
  render(<CommentBox initial="Rename  " code={['a\r', '```']} onTextChange={onTextChange} onSubmit={() => undefined} onCancel={() => undefined} />);
  fireEvent.click(screen.getByRole('button', { name: 'Suggest change' }));
  expect(box().value).toBe('Rename\n\n````suggestion\na\n```\n````');
  expect(onTextChange).toHaveBeenCalledWith(box().value);
});

it('shows a suggestion as a change, and other fences as code', () => {
  const view = render(<Markdown text={'````suggestion\nnew\n```\n\n````\n```ts\ncode\n```'} original={['old']} />);
  expect([...view.container.querySelectorAll('.suggestion pre > div')].map((row) => row.textContent)).toEqual(['− old', '+ new', '+ ```', '+  ']);
  expect(view.container.querySelector('.md > pre')!.textContent).toBe('code');
  view.rerender(<Markdown text={'```suggestion\n```'} />);
  expect(view.container.querySelectorAll('.suggestion pre > div')).toHaveLength(0);
});

it('shows a label, links the place to the editor, and keeps the label while editing', async () => {
  const comment: Comment = {
    id: 'c', scope: 'line', anchor: { path: 'a.ts', side: 'new', startLine: 4, endLine: 4, code: ['x'] }, text: 'Why', label: 'question',
    status: 'open', outdated: false, createdAt: '2026-01-01T00:00:00.000Z',
  };
  const editComment = vi.fn(async () => true);
  const ctx = context({ comments: [comment], editComment, editorLink: (path, line) => `zed://${path}:${line}` });
  const view = render(<ReviewContext.Provider value={ctx}><CommentThread comments={[comment]} /></ReviewContext.Provider>);
  expect(view.container.querySelector('a.where')!.getAttribute('href')).toBe('zed://a.ts:4');
  expect(view.container.querySelector('.badge.label-question')).not.toBeNull();
  view.rerender(<ReviewContext.Provider value={{ ...ctx, textDrafts: { 'edit:c': { text: 'Why' } } }}><CommentThread comments={[comment]} /></ReviewContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(editComment).toHaveBeenCalledWith('c', 'Why'));
  fireEvent.click(screen.getByRole('button', { name: 'blocking' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(editComment).toHaveBeenLastCalledWith('c', 'Why', 'blocking'));
});

it('puts the agent\'s notes under their line, to comment on or dismiss', () => {
  const note = (id: string, patch = {}, anchor = {}) => ({ id, text: `Note ${id}`, createdAt: '', anchor: { path: 'a.ts', side: 'new' as const, startLine: 2, endLine: 3, code: ['x', 'y'], ...anchor }, ...patch });
  const dismissNote = vi.fn(async () => undefined);
  const notes = [note('one'), note('gone', { outdated: true }), note('other', {}, { path: 'b.ts' }), note('old', {}, { side: 'old', startLine: 3 })];
  const beginDraft = vi.fn<(...args: unknown[]) => void>();
  const ctx = context({ notes, dismissNote, beginDraft });
  const at = (value: ReviewCtx, oldNo?: number, newNo?: number) => <ReviewContext.Provider value={value}><AgentNotes file={file()} oldNo={oldNo} newNo={newNo} /></ReviewContext.Provider>;
  const view = render(at(ctx, 9, 3));
  expect(screen.getAllByRole('note').map((shown) => shown.textContent)).toEqual([expect.stringContaining('Note one')]);
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
  expect(beginDraft.mock.calls.map(([, ...rest]) => rest)).toEqual([['new', 2, false], ['new', 3, true]]);
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  expect(dismissNote).toHaveBeenCalledWith('one');
  view.rerender(at({ ...ctx, readOnly: true, dismissNote: undefined }, 3));
  expect(screen.getByRole('note').textContent).toContain('Note old');
  expect(screen.queryByRole('button')).toBeNull();
  view.rerender(at(context(), 3));
  expect(screen.queryByRole('note')).toBeNull();
});

it('shows both sides of an image, one side of a new one, and a note when it cannot', async () => {
  const image = { type: 'image/png', data: 'AA==' };
  const load = vi.fn(async (path: string) => (path === 'new.png' ? null : image));
  const view = render(<ImageDiff file={file({ path: 'b.png', oldPath: 'a.png', status: 'binary' })} load={load} />);
  await waitFor(() => expect(view.container.querySelectorAll('img')).toHaveLength(2));
  expect(load.mock.calls).toEqual([['a.png', 'old'], ['b.png', 'new']]);
  expect(view.container.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,AA==');
  const added = vi.fn(async (_path: string, side: string) => (side === 'new' ? image : null));
  view.rerender(<ImageDiff file={file({ path: 'c.png', status: 'binary' })} load={added} />);
  await screen.findByText('Added');
  view.rerender(<ImageDiff file={file({ path: 'new.png', status: 'binary' })} load={load} />);
  await screen.findByText('Binary file, not shown.');
  view.rerender(<ImageDiff file={file({ path: 'd.png', status: 'binary' })} load={async () => { throw new Error('too large'); }} />);
  await screen.findByText('Binary file, not shown.');
});

it('links a file to the editor at its first change, but not a deleted one', () => {
  const hunks = [{ header: '@@', lines: [{ kind: 'context' as const, oldNo: 4, newNo: 4, text: '' }, { kind: 'add' as const, newNo: 5, text: 'x' }] }];
  const frame = (shown: FileDiff) => (
    <ReviewContext.Provider value={context({ editorLink: (path, line) => `zed://${path}:${line}` })}>
      <FileFrame file={shown} index={0} placement={{ byLine: {}, fileComments: [], orphans: [] }} whitespaceOnly><div /></FileFrame>
    </ReviewContext.Provider>
  );
  const view = render(frame(file({ hunks })));
  expect(screen.getByRole('link', { name: 'Open a.ts in your editor' }).getAttribute('href')).toBe('zed://a.ts:5');
  expect(view.container.textContent).toContain('Only whitespace changed');
  view.rerender(frame(file({ hunks, status: 'deleted' })));
  expect(screen.queryByRole('link', { name: /in your editor/ })).toBeNull();
});

const commit = (n: number, parent: string | null = `${n - 1}`.repeat(40)) => ({ sha: `${n}`.repeat(40), parent, at: '2026-01-01T00:00:00Z', author: 'Ada', subject: `Step ${n}` });

it('picks one commit or a range, and never the first of a history', async () => {
  const onPick = vi.fn();
  const commits = [commit(4), commit(3), commit(2), commit(1, null)];
  render(<CommitDialog load={async () => commits} onPick={onPick} onClose={() => undefined} />);
  const option = async (name: string) => (await screen.findByText(name)).closest('button')!;
  expect((await option('Step 1')).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Show commit' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(await option('Step 2'));
  fireEvent.click(screen.getByRole('button', { name: 'Show commit' }));
  expect(onPick).toHaveBeenLastCalledWith({ commits, first: 2, last: 2 });
  fireEvent.click(await option('Step 4'), { shiftKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Show 3 commits' }));
  expect(onPick).toHaveBeenLastCalledWith({ commits, first: 0, last: 2 });
});

it('says when there are no commits', async () => {
  render(<CommitDialog load={async () => []} onPick={() => undefined} onClose={() => undefined} />);
  await screen.findByText('No commits to show.');
});

it('steps through commits in the order they were made', () => {
  const onMove = vi.fn();
  const onBack = vi.fn();
  const commits = [commit(4), commit(3), commit(2), commit(1, null)];
  const bar = (range: Partial<CommitRange>) => <CommitBar range={{ commits, first: 1, last: 1, ...range }} onMove={onMove} onBack={onBack} />;
  const view = render(bar({}));
  expect(view.container.textContent).toContain('Commit 3 of 4');
  fireEvent.click(screen.getByRole('button', { name: 'Next commit' }));
  expect(onMove).toHaveBeenLastCalledWith({ commits, first: 0, last: 0 });
  fireEvent.click(screen.getByRole('button', { name: 'Previous commit' }));
  expect(onMove).toHaveBeenLastCalledWith({ commits, first: 2, last: 2 });
  view.rerender(bar({ first: 0, last: 2 }));
  expect(view.container.textContent).toContain('Commits 2–4 of 4');
  expect((screen.getByRole('button', { name: 'Next commit' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Previous commit' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Leave commits' }));
  expect(onBack).toHaveBeenCalled();
});

it('shows the checks an agent reports in its round', () => {
  const round = { batchId: 'b', number: 1, sentRevisionId: 'r', submittedRevisionId: 's', summary: null, sentAt: '2026-01-01T00:00:00Z', answeredAt: '2026-01-01T00:01:00Z', replies: 0, comparable: false,
    checks: [{ name: 'tests', status: 'passed' }, { name: 'lint', status: 'failed', detail: '2 errors' }, { name: 'e2e', status: 'skipped' }] };
  render(<AgentRounds rounds={[round] as AgentRound[]} replies={[]} />);
  expect([...screen.getByRole('list', { name: 'Checks the agent ran' }).children].map((item) => item.textContent)).toEqual(['✓ tests passed', '✕ lint failed2 errors', '– e2e skipped']);
});

it('offers the new settings, and the ones of the server only with a workspace', () => {
  const onChange = vi.fn();
  const change = vi.fn();
  const settings = { ...DEFAULT_SETTINGS, editor: 'custom' as const, editorTemplate: 'https://x' };
  const dialog = (extra = {}) => <SettingsDialog settings={settings} onChange={onChange} onClose={() => undefined} {...extra} />;
  const view = render(dialog());
  expect(screen.queryByLabelText('Ask agents to annotate their changes')).toBeNull();
  expect(screen.queryByLabelText('Show new agent reviews in this tab')).toBeNull();
  fireEvent.click(screen.getByLabelText('Ignore whitespace'));
  expect(onChange).toHaveBeenLastCalledWith({ ignoreWhitespace: true });
  fireEvent.change(screen.getByLabelText('Open files in'), { target: { value: 'zed' } });
  expect(onChange).toHaveBeenLastCalledWith({ editor: 'zed' });
  const link = screen.getByLabelText('Editor link');
  expect(link.getAttribute('aria-invalid')).toBe('true');
  fireEvent.input(link, { target: { value: 'ed://{path}' } });
  expect(onChange).toHaveBeenLastCalledWith({ editorTemplate: 'ed://{path}' });
  view.rerender(dialog({ workspace: true, agentNotes: { on: undefined, change } }));
  expect((screen.getByLabelText('Ask agents to annotate their changes') as HTMLInputElement).disabled).toBe(true);
  view.rerender(dialog({ workspace: true, agentNotes: { on: false, change } }));
  fireEvent.click(screen.getByLabelText('Ask agents to annotate their changes'));
  expect(change).toHaveBeenCalledWith(true);
  fireEvent.click(screen.getByLabelText('Show new agent reviews in this tab'));
  expect(onChange).toHaveBeenLastCalledWith({ openInThisTab: false });
});
