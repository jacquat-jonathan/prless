// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/preact';
import { afterEach, expect, it, vi } from 'vitest';
import type { Comment, FileDiff } from '../../src/domain/types';
import { DiffView } from '../../src/adapters/in/preact/components/DiffView';
import { FileList } from '../../src/adapters/in/preact/components/FileList';
import { ReviewContext, type ReviewCtx } from '../../src/adapters/in/preact/review-context';

afterEach(cleanup);

const file: FileDiff = {
  path: 'src/a.txt', hash: 'current', status: 'modified', added: 2, removed: 1,
  collapsedByDefault: false,
  hunks: [{ header: '@@ -2 +2,2 @@', lines: [
    { kind: 'del', oldNo: 2, text: 'old' },
    { kind: 'add', newNo: 2, text: 'new' },
    { kind: 'add', newNo: 3, text: '' },
  ] }],
};
const other: FileDiff = { ...file, path: 'b.txt', hash: 'b' };
const base = { status: 'open', outdated: false, createdAt: '2026-01-01' } as const;
const comments: Comment[] = [
  { ...base, id: 'old', text: 'Old line comment', scope: 'line', anchor: { path: file.path, side: 'old', startLine: 2, endLine: 2, code: ['old'] } },
  { ...base, id: 'new', text: 'New line comment', scope: 'line', anchor: { path: file.path, side: 'new', startLine: 2, endLine: 2, code: ['new'] } },
  { ...base, id: 'file', text: 'File comment', scope: 'file', path: other.path },
  { ...base, id: 'overall', text: 'Overall comment', scope: 'overall' },
  { ...base, id: 'legacy', text: 'Missing line', scope: 'line' },
];

it('counts viewed hashes and matching comments and reports a checkbox change for its file', () => {
  const onViewed = vi.fn();
  const view = render(<FileList files={[file, other]} comments={comments} viewed={{ [file.path]: 'stale', [other.path]: other.hash }} onViewed={onViewed} mode="flat" />);
  expect(screen.getByRole('heading').textContent).toBe('2 changed files');
  expect(screen.getByText('1 of 2 viewed')).toBeTruthy();
  expect(screen.getByTitle('2 comments').closest('a')?.getAttribute('href')).toBe('#file-0');
  expect(screen.getByTitle('1 comment').closest('a')?.getAttribute('href')).toBe('#file-1');
  expect(document.querySelector('.file-group')?.textContent).toBe('src');
  const [first, second] = screen.getAllByRole<HTMLInputElement>('checkbox');
  expect(first.checked).toBe(false);
  expect(second.checked).toBe(true);
  fireEvent.click(first);
  expect(onViewed).toHaveBeenCalledWith(file, true);
  view.rerender(<FileList files={[file]} comments={[]} viewed={{}} onViewed={onViewed} mode="flat" />);
  expect(screen.getByRole('heading').textContent).toBe('1 changed file');
  expect(screen.getByText('0 of 1 viewed')).toBeTruthy();
  expect(screen.queryByTitle(/comments?/)).toBeNull();
});

it('shows the empty message before rendering any diff', () => {
  render(<DiffView files={[]} layout="unified" />);
  expect(screen.getByText('No changes to review.')).toBeTruthy();
});

it.each(['unified', 'split'] as const)('keeps both anchored comments and opens an old-side draft in %s layout', (layout) => {
  Element.prototype.scrollIntoView = vi.fn();
  const beginDraft = vi.fn();
  const context: ReviewCtx = {
    comments, textDrafts: {}, openTextDraft() {}, setTextDraft() {}, cancelTextDraft() {},
    draft: { path: file.path, side: 'old', start: 2, end: 2, code: ['old'], text: 'Kept draft' },
    beginDraft,
    setDraftText() {}, cancelDraft() {},
    async submitDraft() { return true; },
    async addFileComment() { return true; },
    async editComment() { return true; }, async replyTo() { return true; },
    async deleteComment() { return true; },
    async changeStatus() { return true; },
  };
  const { container } = render(
    <ReviewContext.Provider value={context}><DiffView files={[file, other]} layout={layout} /></ReviewContext.Provider>,
  );
  const firstFile = within(container.querySelector<HTMLElement>('#file-0')!);
  expect(firstFile.getByText('Old line comment')).toBeTruthy();
  expect(firstFile.getByText('New line comment')).toBeTruthy();
  expect(firstFile.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Kept draft');
  expect(container.querySelectorAll('textarea')).toHaveLength(1);
  const oldCode = firstFile.getByText('old');
  const oldNumber = oldCode.parentElement!.querySelector<HTMLElement>('.no')!;
  fireEvent.click(oldNumber, { shiftKey: true });
  expect(beginDraft).toHaveBeenCalledWith(file, 'old', 2, true);
  const newCode = firstFile.getByText('new');
  const newNumber = Array.from(newCode.parentElement!.querySelectorAll<HTMLElement>('.no')).at(-1)!;
  fireEvent.click(newNumber);
  expect(beginDraft).toHaveBeenLastCalledWith(file, 'new', 2, false);
});

it.each(['unified', 'split'] as const)('marks the changed words of a paired line in %s layout', (layout) => {
  const edited: FileDiff = {
    ...file,
    hunks: [{ header: '@@ -1 +1 @@', lines: [
      { kind: 'del', oldNo: 1, text: 'const limit = 100;' },
      { kind: 'add', newNo: 1, text: 'const limit = 50;' },
    ] }],
  };
  const context = { comments: [], textDrafts: {}, draft: null } as unknown as ReviewCtx;
  const { container } = render(
    <ReviewContext.Provider value={context}><DiffView files={[edited]} layout={layout} /></ReviewContext.Provider>,
  );
  const marks = (kind: string) => Array.from(container.querySelectorAll(`.${kind} mark.wd, .row.mod mark.wd-${kind}`)).map((m) => m.textContent);
  expect(marks('del')).toEqual(['100']);
  expect(marks('add')).toEqual(['50']);
});
