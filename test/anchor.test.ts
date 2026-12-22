import { describe, it, expect } from 'vitest';
import { reanchor } from '../src/domain/anchor';
import type { Comment, FileDiff, Line } from '../src/domain/types';

function file(path: string, lines: Line[]): FileDiff {
  return {
    path, status: 'modified', hunks: [{ header: '@@', lines }], collapsedByDefault: false, hash: 'h',
    added: lines.filter((l) => l.kind === 'add').length, removed: lines.filter((l) => l.kind === 'del').length,
  };
}
const add = (n: number, text: string): Line => ({ kind: 'add', newNo: n, text });
const ctx = (o: number, n: number, text: string): Line => ({ kind: 'context', oldNo: o, newNo: n, text });

const lineComment = (startLine: number, code: string[], path = 'A.kt'): Comment => ({
  id: 'c1', scope: 'line', text: 't', status: 'open', outdated: false, createdAt: 'x',
  anchor: { path, side: 'new', startLine, endLine: startLine + code.length - 1, code },
});

describe('reanchor', () => {
  it('comment follows its code when lines shift', () => {
    const c = lineComment(2, ['val x = 1', 'val y = 2']);
    const f = file('A.kt', [ctx(1, 1, 'a'), add(2, 'new1'), add(3, 'new2'), ctx(2, 4, 'val x = 1'), ctx(3, 5, 'val y = 2')]);
    const r = reanchor(c, [f]);
    expect(r.anchor).toMatchObject({ startLine: 4, endLine: 5 });
    expect(r.outdated).toBe(false);
  });

  it('comment becomes outdated when its code changes', () => {
    const c = lineComment(2, ['val x = 1']);
    const f = file('A.kt', [ctx(1, 1, 'a'), add(2, 'val x = 99')]);
    const r = reanchor(c, [f]);
    expect(r.outdated).toBe(true);
    expect(r.anchor).toMatchObject({ startLine: 2, endLine: 2 });
  });

  it('comment on a file that left the diff is outdated', () => {
    expect(reanchor(lineComment(2, ['x']), []).outdated).toBe(true);
    const fileScope: Comment = { id: 'f', scope: 'file', path: 'Gone.kt', text: 't', status: 'open', outdated: false, createdAt: 'x' };
    expect(reanchor(fileScope, []).outdated).toBe(true);
    expect(reanchor(fileScope, [file('Gone.kt', [])]).outdated).toBe(false);
  });

  it('picks the occurrence nearest the old position', () => {
    const c = lineComment(10, ['dup']);
    const f = file('A.kt', [add(1, 'dup'), add(9, 'dup'), add(20, 'dup')]);
    expect(reanchor(c, [f]).anchor).toMatchObject({ startLine: 9 });
  });

  it('follows old-side lines and ignores rows that exist only on the new side', () => {
    const original = lineComment(2, ['target']);
    const comment: Comment = { ...original, anchor: { ...original.anchor!, side: 'old' } };
    const f = file('A.kt', [add(2, 'target'), ctx(4, 3, 'target')]);
    expect(reanchor(comment, [f]).anchor).toMatchObject({ startLine: 4, endLine: 4, side: 'old' });
  });

  it('leaves incomplete line comments untouched for tolerant callers', () => {
    const original: Comment = { ...lineComment(2, ['target']), anchor: undefined };
    expect(reanchor(original, [])).toBe(original);
  });

  it('overall comments are never outdated', () => {
    const c: Comment = { id: 'o', scope: 'overall', text: 't', status: 'open', outdated: false, createdAt: 'x' };
    expect(reanchor(c, []).outdated).toBe(false);
  });

  it('needs the whole code on lines that follow each other, in the same file', () => {
    const c = lineComment(2, ['a', 'b']);
    expect(reanchor(c, [file('A.kt', [add(2, 'a'), add(9, 'b')])]).outdated).toBe(true);
    const found = reanchor(c, [file('B.kt', [add(2, 'a'), add(3, 'b')]), file('A.kt', [add(7, 'a'), add(8, 'b')])]);
    expect(found).toMatchObject({ outdated: false, anchor: { startLine: 7, endLine: 8 } });
  });

  it('keeps the first of two places equally near', () => {
    const c = lineComment(5, ['a']);
    expect(reanchor(c, [file('A.kt', [add(1, 'x'), add(4, 'a'), add(6, 'a')])]).anchor?.startLine).toBe(4);
    expect(reanchor(c, [file('A.kt', [add(1, 'a'), add(4, 'a')])]).anchor?.startLine).toBe(4);
  });

  it('a comment on a file is outdated when that file left, whatever others there are', () => {
    const c: Comment = { ...lineComment(1, []), scope: 'file', path: 'A.kt', anchor: undefined };
    expect(reanchor(c, [file('B.kt', [])]).outdated).toBe(true);
    expect(reanchor(c, [file('B.kt', []), file('A.kt', [])]).outdated).toBe(false);
  });

  it('gives an overall comment back as it is, also with an anchor left on it', () => {
    const c: Comment = { ...lineComment(1, ['a']), scope: 'overall' };
    expect(reanchor(c, [])).toBe(c);
  });
});
