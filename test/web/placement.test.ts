import { describe, it, expect } from 'vitest';
import { codeFor, goneComments, lineKey, placeComments } from '../../src/application/placement';
import type { Comment, FileDiff, Line } from '../../src/domain/types';

const file = (path: string, lines: Line[]): FileDiff => ({
  path, status: 'modified', added: 0, removed: 0, collapsedByDefault: false, hash: 'h', hunks: [{ header: '@@', lines }],
});
const ctx = (o: number, n: number, text: string): Line => ({ kind: 'context', oldNo: o, newNo: n, text });
const del = (o: number, text: string): Line => ({ kind: 'del', oldNo: o, text });
const add = (n: number, text: string): Line => ({ kind: 'add', newNo: n, text });

const base = { status: 'open' as const, outdated: false, createdAt: 'x', text: 't' };
const lineC = (id: string, path: string, side: 'old' | 'new', end: number): Comment => ({
  ...base, id, scope: 'line', anchor: { path, side, startLine: end, endLine: end, code: ['x'] },
});

const f = file('A.kt', [ctx(1, 1, 'a'), del(2, 'old'), add(2, 'new'), ctx(3, 3, 'c')]);

describe('placeComments', () => {
  it('puts line comments under the row that matches side and end line', () => {
    const p = placeComments(f, [lineC('1', 'A.kt', 'new', 2), lineC('2', 'A.kt', 'old', 2)]);
    expect(p.byLine[lineKey('new', 2)].map((c) => c.id)).toEqual(['1']);
    expect(p.byLine[lineKey('old', 2)].map((c) => c.id)).toEqual(['2']);
    expect(p.orphans).toEqual([]);
  });

  it('orphans a line comment whose line is no longer in the diff', () => {
    const p = placeComments(f, [lineC('1', 'A.kt', 'new', 99)]);
    expect(p.orphans.map((c) => c.id)).toEqual(['1']);
    expect(p.byLine).toEqual({});
  });

  it('collects file comments and ignores other files', () => {
    const fileC: Comment = { ...base, id: 'f', scope: 'file', path: 'A.kt' };
    const other: Comment = { ...base, id: 'g', scope: 'file', path: 'B.kt' };
    const p = placeComments(f, [fileC, other, lineC('3', 'B.kt', 'new', 1)]);
    expect(p.fileComments.map((c) => c.id)).toEqual(['f']);
    expect(p.orphans).toEqual([]);
  });
});

describe('goneComments', () => {
  it('lists a historical line comment without an anchor among unplaced comments', () => {
    const comment = { ...lineC('legacy', 'A.kt', 'new', 1), anchor: undefined };
    expect(goneComments([f], [comment])).toEqual([comment]);
  });

  it('returns line and file comments for files no longer in the diff, never overall ones', () => {
    const overall: Comment = { ...base, id: 'o', scope: 'overall' };
    const gone = goneComments([f], [overall, lineC('1', 'Gone.kt', 'new', 1), lineC('2', 'A.kt', 'new', 1)]);
    expect(gone.map((c) => c.id)).toEqual(['1']);
  });
});

describe('codeFor', () => {
  it('returns the text of the lines in range for the given side', () => {
    expect(codeFor(f, 'new', 1, 3)).toEqual(['a', 'new', 'c']);
    expect(codeFor(f, 'old', 1, 3)).toEqual(['a', 'old', 'c']);
    expect(codeFor(f, 'new', 2, 2)).toEqual(['new']);
  });

  it('keeps carriage returns so anchors still match CRLF files', () => {
    expect(codeFor(file('B.txt', [add(1, 'x\r')]), 'new', 1, 1)).toEqual(['x\r']);
  });
});
