// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/preact';
import { useState } from 'preact/hooks';
import { FileFrame, changeBlocks } from '../../src/adapters/in/preact/components/FileFrame';
import { ReviewContext, type ReviewCtx } from '../../src/adapters/in/preact/review-context';
import type { FileDiff } from '../../src/domain/types';

afterEach(cleanup);

const file: FileDiff = { path: 'A.kt', status: 'modified', added: 1, removed: 0, hunks: [], collapsedByDefault: false, hash: 'h' };
const noPlacement = { byLine: {}, fileComments: [], orphans: [] };

function ctxWith(addFileComment: ReviewCtx['addFileComment']): ReviewCtx {
  return {
    comments: [], draft: null, textDrafts: {}, openTextDraft: vi.fn(), setTextDraft: vi.fn(), cancelTextDraft: vi.fn(), beginDraft: vi.fn(), setDraftText: vi.fn(), cancelDraft: vi.fn(),
    submitDraft: vi.fn(async () => true), addFileComment, editComment: vi.fn(async () => true), replyTo: vi.fn(async () => true),
    deleteComment: vi.fn(async () => true), changeStatus: vi.fn(async () => true),
  };
}

function Harness({ add }: { add: ReviewCtx['addFileComment'] }) {
  const [draft, setDraft] = useState<string | null>(null);
  const ctx = ctxWith(async (path, text) => { const ok = await add(path, text); if (ok) setDraft(null); return ok; });
  ctx.textDrafts = draft === null ? {} : { 'file:A.kt': { text: draft } };
  ctx.openTextDraft = () => setDraft('');
  ctx.setTextDraft = (_key, text) => setDraft(text);
  ctx.cancelTextDraft = () => setDraft(null);
  return <ReviewContext.Provider value={ctx}><FileFrame file={file} index={0} placement={noPlacement}><div /></FileFrame></ReviewContext.Provider>;
}
function open(addFileComment: ReviewCtx['addFileComment']) {
  Element.prototype.scrollIntoView = vi.fn();
  render(<Harness add={addFileComment} />);
  fireEvent.click(screen.getByRole('button', { name: 'Comment on whole file' }));
  fireEvent.input(screen.getByRole('textbox'), { target: { value: 'my comment' } });
  fireEvent.click(screen.getByText('Add comment'));
}

describe('file comment box', () => {
  it('stays open with the typed text when saving fails', async () => {
    const add = vi.fn(async () => false);
    open(add);
    await waitFor(() => expect(add).toHaveBeenCalledWith('A.kt', 'my comment'));
    await new Promise((r) => setTimeout(r, 20));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('my comment');
  });

  it('closes after a successful save', async () => {
    const add = vi.fn(async () => true);
    open(add);
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  });
});

describe('file comment button', () => {
  it('is a quiet icon that says it covers the whole file, so line comments stay the main action', () => {
    Element.prototype.scrollIntoView = vi.fn();
    render(
      <ReviewContext.Provider value={ctxWith(vi.fn(async () => true))}>
        <FileFrame file={file} index={0} placement={noPlacement}><div /></FileFrame>
      </ReviewContext.Provider>,
    );
    const button = screen.getByRole('button', { name: 'Comment on whole file' });
    expect(button.className).toContain('icon-button');
    expect(button.getAttribute('title')).toBe('Comment on whole file');
  });
});

describe('file header', () => {
  const frame = (f: FileDiff) => render(
    <ReviewContext.Provider value={ctxWith(vi.fn(async () => true))}>
      <FileFrame file={f} index={0} placement={noPlacement}><div class="body" /></FileFrame>
    </ReviewContext.Provider>,
  );

  it('shows the folder dimmed and the file name in bold', () => {
    frame({ ...file, path: 'src/app/Cart.kt' });
    expect(document.querySelector('.file-head .dir')?.textContent).toBe('src/app/');
    expect(document.querySelector('.file-head .name')?.textContent).toBe('Cart.kt');
    cleanup();
    frame({ ...file, path: 'Cart.kt' });
    expect(document.querySelector('.file-head .dir')).toBeNull();
  });

  it('collapses and expands the diff with a chevron that reports its state', () => {
    frame({ ...file, hunks: [{ header: '@@', lines: [] }] });
    const toggle = screen.getByRole('button', { name: 'Hide diff' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('.body')).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Show diff' }).getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.body')).toBeNull();
  });

  it('has no chevron for a file without a diff', () => {
    frame({ ...file, hunks: [] });
    expect(screen.queryByRole('button', { name: /diff/ })).toBeNull();
  });

  it('draws a five-block change bar in proportion to the added and removed lines', () => {
    expect(changeBlocks(0, 0)).toEqual(['none', 'none', 'none', 'none', 'none']);
    expect(changeBlocks(10, 0)).toEqual(['add', 'add', 'add', 'add', 'add']);
    expect(changeBlocks(3, 2)).toEqual(['add', 'add', 'add', 'del', 'del']);
    expect(changeBlocks(100, 1)).toEqual(['add', 'add', 'add', 'add', 'del']); // a change never disappears
    expect(changeBlocks(1, 100)).toEqual(['add', 'del', 'del', 'del', 'del']);
    expect(changeBlocks(1, 1)).toEqual(['add', 'del', 'none', 'none', 'none']); // small changes stay small
    frame({ ...file, added: 3, removed: 2 });
    expect(screen.getByTitle('3 added, 2 removed').querySelectorAll('.block-add')).toHaveLength(3);
  });
});
