import { describe, expect, it } from 'vitest';
import { gapLines, hunkGaps } from '../../src/adapters/in/preact/hiddenLines';
import type { FileDiff, Hunk, Line } from '../../src/domain/types';

const ctx = (oldNo: number, newNo: number): Line => ({ kind: 'context', oldNo, newNo, text: `line ${newNo}` });
const hunk = (header: string, lines: Line[]): Hunk => ({ header, lines });
const file = (hunks: Hunk[], status: FileDiff['status'] = 'modified'): FileDiff =>
  ({ path: 'a.ts', hash: 'h', status, added: 1, removed: 1, hunks, collapsedByDefault: false });

describe('hunkGaps', () => {
  it('finds the lines hidden before, between and after the hunks', () => {
    const gaps = hunkGaps(file([
      hunk('@@ -10,7 +10,8 @@ fn', [ctx(10, 10), ctx(11, 11), ctx(12, 12), { kind: 'add', newNo: 13, text: 'x' }, ctx(13, 14), ctx(14, 15), ctx(15, 16)]),
      hunk('@@ -40,3 +41,2 @@', [ctx(40, 41), { kind: 'del', oldNo: 41, text: 'y' }, ctx(42, 42)]),
      hunk('@@ -60,6 +60,6 @@', [ctx(60, 60), { kind: 'del', oldNo: 61, text: 'a' }, { kind: 'add', newNo: 61, text: 'b' }, ctx(62, 62), ctx(63, 63), ctx(64, 64)]),
    ]));
    expect(gaps).toEqual([
      { before: 0, oldStart: 1, newStart: 1, count: 9 },
      { before: 1, oldStart: 17, newStart: 18, count: 23 },
      { before: 2, oldStart: 43, newStart: 43, count: 17 },
      { before: 3, oldStart: 66, newStart: 66, count: null },
    ]);
  });

  it('has no gap at the end when the last hunk stops short of its usual context, which means the file ends', () => {
    const gaps = hunkGaps(file([hunk('@@ -1,3 +1,3 @@', [ctx(1, 1), { kind: 'del', oldNo: 2, text: 'a' }, { kind: 'add', newNo: 2, text: 'b' }, ctx(3, 3)])]));
    expect(gaps).toEqual([]);
  });

  it('reads one-line and empty ranges of the hunk header', () => {
    // A line added at the very start of an empty side: "-0,0" means no old lines.
    expect(hunkGaps(file([hunk('@@ -5 +5 @@', [{ kind: 'del', oldNo: 5, text: 'a' }, { kind: 'add', newNo: 5, text: 'b' }])])))
      .toEqual([{ before: 0, oldStart: 1, newStart: 1, count: 4 }]);
    expect(hunkGaps(file([hunk('@@ -7,0 +8,1 @@', [{ kind: 'add', newNo: 8, text: 'b' }])])))
      .toEqual([{ before: 0, oldStart: 1, newStart: 1, count: 7 }]);
    expect(hunkGaps(file([hunk('@@ -7,1 +6,0 @@', [{ kind: 'del', oldNo: 7, text: 'a' }])])))
      .toEqual([{ before: 0, oldStart: 1, newStart: 1, count: 6 }]);
  });

  it('offers nothing for added, deleted and binary files or headers it cannot read', () => {
    const h = [hunk('@@ -5,1 +5,1 @@', [ctx(5, 5)])];
    expect(hunkGaps(file(h, 'added'))).toEqual([]);
    expect(hunkGaps(file(h, 'deleted'))).toEqual([]);
    expect(hunkGaps(file(h, 'binary'))).toEqual([]);
    expect(hunkGaps(file([hunk('@@', [ctx(5, 5)])]))).toEqual([]);
    expect(hunkGaps(file([]))).toEqual([]);
    expect(hunkGaps(file(h, 'renamed'))).toHaveLength(1);
  });
});

describe('gapLines', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  it('numbers the hidden lines on both sides', () => {
    expect(gapLines({ before: 1, oldStart: 4, newStart: 6, count: 2 }, lines)).toEqual([
      { kind: 'context', oldNo: 4, newNo: 6, text: 'line 6' },
      { kind: 'context', oldNo: 5, newNo: 7, text: 'line 7' },
    ]);
  });
  it('runs to the end of the file for the gap after the last hunk', () => {
    expect(gapLines({ before: 2, oldStart: 17, newStart: 19, count: null }, lines).map((l) => [l.oldNo, l.newNo])).toEqual([[17, 19], [18, 20]]);
  });
});
