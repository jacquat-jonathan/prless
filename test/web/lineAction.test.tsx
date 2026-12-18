// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/preact';
import { UnifiedFile } from '../../src/adapters/in/preact/components/UnifiedFile';
import { SplitFile } from '../../src/adapters/in/preact/components/SplitFile';
import { ReviewContext, type Draft, type ReviewCtx } from '../../src/adapters/in/preact/review-context';
import type { FileDiff } from '../../src/domain/types';

afterEach(cleanup);

// c(1,1) context, d1(old 2) + a1(new 2) paired in split, d2(old 3) with no partner.
const file: FileDiff = {
  path: 'A.kt', status: 'modified', added: 1, removed: 2, collapsedByDefault: false, hash: 'h',
  hunks: [{
    header: '@@',
    lines: [
      { kind: 'context', oldNo: 1, newNo: 1, text: 'c' },
      { kind: 'del', oldNo: 2, text: 'd1' },
      { kind: 'del', oldNo: 3, text: 'd2' },
      { kind: 'add', newNo: 2, text: 'a1' },
    ],
  }],
};

function ctx(draft: Draft | null = null) {
  return {
    comments: [], draft, textDrafts: {}, openTextDraft: vi.fn(), setTextDraft: vi.fn(), cancelTextDraft: vi.fn(), beginDraft: vi.fn(), setDraftText: vi.fn(), cancelDraft: vi.fn(),
    submitDraft: vi.fn(async () => true), addFileComment: vi.fn(async () => true),
    editComment: vi.fn(async () => true), replyTo: vi.fn(async () => true), deleteComment: vi.fn(async () => true), changeStatus: vi.fn(async () => true),
  } satisfies ReviewCtx;
}

function show(view: 'unified' | 'split', c: ReviewCtx) {
  Element.prototype.scrollIntoView = vi.fn();
  const View = view === 'unified' ? UnifiedFile : SplitFile;
  return render(
    <ReviewContext.Provider value={c}>
      <View file={file} index={0} />
    </ReviewContext.Provider>,
  );
}

const names = () => screen.queryAllByRole('button', { name: /^Comment on (old|new) line/ }).map((b) => b.getAttribute('aria-label'));

describe('the + button, unified view', () => {
  it('shows one per line: new side when the line has a new number, old side for a deleted line', () => {
    show('unified', ctx());
    expect(names()).toEqual(['Comment on new line 1', 'Comment on old line 2', 'Comment on old line 3', 'Comment on new line 2']);
  });

  it('starts a draft on that line, and shift-click asks to extend', () => {
    const c = ctx();
    show('unified', c);
    fireEvent.click(screen.getByLabelText('Comment on old line 2'));
    expect(c.beginDraft).toHaveBeenLastCalledWith(file, 'old', 2, false);
    fireEvent.click(screen.getByLabelText('Comment on new line 2'), { shiftKey: true });
    expect(c.beginDraft).toHaveBeenLastCalledWith(file, 'new', 2, true);
  });

  it('marks exactly the rows of the draft range as selected', () => {
    const d: Draft = { path: 'A.kt', side: 'new', start: 1, end: 2, code: ['c', 'a1'], text: '' };
    const { container } = show('unified', ctx(d));
    expect(container.querySelectorAll('.row.selected')).toHaveLength(2);
  });
});

describe('the + button, split view', () => {
  it('shows one per half that has a line, none on an empty half', () => {
    show('split', ctx());
    expect(names()).toEqual([
      'Comment on old line 1', 'Comment on new line 1',
      'Comment on old line 2', 'Comment on new line 2',
      'Comment on old line 3',
    ]);
  });

  it('each half uses its own side', () => {
    const c = ctx();
    show('split', c);
    fireEvent.click(screen.getByLabelText('Comment on old line 1'));
    expect(c.beginDraft).toHaveBeenLastCalledWith(file, 'old', 1, false);
    fireEvent.click(screen.getByLabelText('Comment on new line 1'));
    expect(c.beginDraft).toHaveBeenLastCalledWith(file, 'new', 1, false);
  });

  it('marks only the halves on the draft side as selected', () => {
    const d: Draft = { path: 'A.kt', side: 'new', start: 1, end: 2, code: ['c', 'a1'], text: '' };
    const { container } = show('split', ctx(d));
    expect(container.querySelectorAll('.half.selected')).toHaveLength(2);
    expect(container.querySelectorAll('.split-row .half:first-child.selected')).toHaveLength(0);
  });
});

describe('the draft box', () => {
  it('says which lines it covers and how to extend the range', () => {
    const d: Draft = { path: 'A.kt', side: 'new', start: 1, end: 2, code: ['c', 'a1'], text: '' };
    show('unified', ctx(d));
    expect(screen.getByText('Lines 1–2 (new)')).toBeTruthy();
    expect(screen.getByText(/Shift-click another \+/)).toBeTruthy();
  });
});

describe('shift-click on the +', () => {
  const two: FileDiff = {
    path: 'A.kt', status: 'modified', added: 0, removed: 0, collapsedByDefault: false, hash: 'h',
    hunks: [{ header: '@@', lines: [
      { kind: 'context', oldNo: 1, newNo: 1, text: 'a' },
      { kind: 'context', oldNo: 2, newNo: 2, text: 'b' },
    ] }],
  };

  it('passes the line\'s own side and extend=true; startDraft decides how to extend', () => {
    const d: Draft = { path: 'A.kt', side: 'old', start: 1, end: 1, code: ['a'], text: '' };
    const c = ctx(d);
    Element.prototype.scrollIntoView = vi.fn();
    render(<ReviewContext.Provider value={c}><UnifiedFile file={two} index={0} /></ReviewContext.Provider>);
    fireEvent.click(screen.getByLabelText('Comment on new line 2'), { shiftKey: true });
    expect(c.beginDraft).toHaveBeenLastCalledWith(two, 'new', 2, true);
  });

  it('a plain click still uses the default (new) side', () => {
    const d: Draft = { path: 'A.kt', side: 'old', start: 1, end: 1, code: ['a'], text: '' };
    const c = ctx(d);
    Element.prototype.scrollIntoView = vi.fn();
    render(<ReviewContext.Provider value={c}><UnifiedFile file={two} index={0} /></ReviewContext.Provider>);
    fireEvent.click(screen.getByLabelText('Comment on new line 2'));
    expect(c.beginDraft).toHaveBeenLastCalledWith(two, 'new', 2, false);
  });

  it('shows the draft notice in the box', () => {
    const d: Draft = { path: 'A.kt', side: 'new', start: 2, end: 2, code: ['b'], text: '', notice: 'Cannot extend across a gap.' };
    Element.prototype.scrollIntoView = vi.fn();
    render(<ReviewContext.Provider value={ctx(d)}><UnifiedFile file={two} index={0} /></ReviewContext.Provider>);
    expect(screen.getByText('Cannot extend across a gap.')).toBeTruthy();
  });
});

describe('the + button styling hook', () => {
  it('does not reuse the "plus" class, which already colours the +N added-lines counts green', () => {
    show('unified', ctx());
    const btn = screen.getByLabelText('Comment on new line 1');
    expect(btn.classList.contains('plus')).toBe(false);
    expect(btn.classList.contains('line-add')).toBe(true);
  });
});
