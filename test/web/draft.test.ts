import { describe, it, expect } from 'vitest';
import { startDraft } from '../../src/application/draft';
import type { FileDiff, Line } from '../../src/domain/types';

const add = (n: number, text: string): Line => ({ kind: 'add', newNo: n, text });
const file = (lines: Line[]): FileDiff => ({
  path: 'A.kt', status: 'modified', added: lines.length, removed: 0, collapsedByDefault: false, hash: 'h',
  hunks: [{ header: '@@', lines }],
});
const f1 = file([add(1, 'one'), add(2, 'two'), add(3, 'three')]);

describe('startDraft', () => {
  it('captures the code the user saw when the draft starts', () => {
    const d = startDraft(null, f1, 'new', 2, false);
    expect(d).toEqual({ path: 'A.kt', side: 'new', start: 2, end: 2, code: ['two'], text: '' });
  });

  it('extending widens the range and the code and keeps the typed text', () => {
    const first = { ...startDraft(null, f1, 'new', 1, false), text: 'half written' };
    const d = startDraft(first, f1, 'new', 3, true);
    expect(d).toMatchObject({ start: 1, end: 3, code: ['one', 'two', 'three'], text: 'half written' });
  });

  it('a click without shift moves the draft to that line and keeps the typed text', () => {
    const first = { ...startDraft(null, f1, 'new', 1, false), text: 'old text' };
    expect(startDraft(first, f1, 'new', 2, false)).toEqual({
      path: 'A.kt', side: 'new', start: 2, end: 2, code: ['two'], text: 'old text',
    });
  });

  it('does not extend across files or sides: a single-line draft on the clicked line, text kept', () => {
    const first = { ...startDraft(null, f1, 'new', 1, false), text: 'typed' };
    const otherFile = { ...f1, path: 'B.kt' };
    expect(startDraft(first, otherFile, 'new', 3, true)).toMatchObject({ path: 'B.kt', start: 3, end: 3, text: 'typed' });
    expect(startDraft(first, f1, 'old', 3, true)).toMatchObject({ side: 'old', start: 3, end: 3, text: 'typed' });
  });

  it('moving to another file keeps the typed text', () => {
    const first = { ...startDraft(null, f1, 'new', 1, false), text: 'typed' };
    expect(startDraft(first, { ...f1, path: 'B.kt' }, 'new', 2, false)).toMatchObject({ path: 'B.kt', text: 'typed' });
  });

  it('shift-click with no draft yet starts a normal single-line draft with no text', () => {
    expect(startDraft(null, f1, 'new', 2, true)).toMatchObject({ start: 2, end: 2, text: '' });
  });

  it('keeps its code when the file diff changes afterwards', () => {
    const d = startDraft(null, f1, 'new', 2, false);
    const f2 = file([add(1, 'inserted'), add(2, 'one'), add(3, 'two')]);
    expect(d.code).toEqual(['two']);
    // Extending to line 3 re-reads lines 2-3 from the file as it is now.
    expect(startDraft(d, f2, 'new', 3, true).code).toEqual(['one', 'two']);
  });
});

describe('startDraft notices when a range cannot be extended', () => {
  const typed = { ...startDraft(null, f1, 'new', 1, false), text: 'typed' };

  it('explains why a shift-click started a new comment instead of extending', () => {
    expect(startDraft(typed, { ...f1, path: 'B.kt' }, 'new', 2, true).notice).toMatch(/another file/i);
    expect(startDraft(typed, f1, 'old', 2, true).notice).toMatch(/old.*new|new.*old/i);
    expect(startDraft(typed, f1, 'old', 2, true).notice).toMatch(/new comment on line 2/i);
  });

  it('says so when the lines are not next to each other (gap between changes)', () => {
    const gap = file([add(1, 'a'), add(10, 'b')]);
    const first = startDraft(null, gap, 'new', 1, false);
    expect(startDraft(first, gap, 'new', 10, true).notice).toMatch(/gap/i);
  });

  it('has no notice after a normal click or a successful extension', () => {
    expect(startDraft(typed, f1, 'new', 2, false).notice).toBeUndefined();
    const widened = startDraft({ ...typed, notice: 'stale' }, f1, 'new', 3, true);
    expect(widened.notice).toBeUndefined();
  });
});

describe('startDraft switches side when the draft lines exist on both sides', () => {
  const ctxLine = (o: number, n: number, text: string): Line => ({ kind: 'context', oldNo: o, newNo: n, text });
  const del = (o: number, text: string): Line => ({ kind: 'del', oldNo: o, text });
  const mixed: FileDiff = {
    path: 'A.kt', status: 'modified', added: 1, removed: 1, collapsedByDefault: false, hash: 'h',
    hunks: [{ header: '@@', lines: [ctxLine(1, 1, 'c'), del(2, 'd'), add(2, 'a')] }],
  };

  it('a draft on a context line extends down to a deleted line by moving to the old side', () => {
    const first = { ...startDraft(null, mixed, 'new', 1, false), text: 'typed' };
    const d = startDraft(first, mixed, 'old', 2, true);
    expect(d).toEqual({ path: 'A.kt', side: 'old', start: 1, end: 2, code: ['c', 'd'], text: 'typed' });
  });

  it('cannot switch when a draft line exists on one side only: new single-line draft plus a notice', () => {
    const first = startDraft(null, mixed, 'new', 2, false); // the added line, new side only
    const d = startDraft(first, mixed, 'old', 1, true);
    expect(d).toMatchObject({ side: 'old', start: 1, end: 1 });
    expect(d.notice).toMatch(/new and the old side/i);
  });
});
