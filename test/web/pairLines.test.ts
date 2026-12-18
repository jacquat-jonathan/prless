import { describe, it, expect } from 'vitest';
import { pairLines } from '../../src/adapters/in/preact/pairLines';
import type { Hunk, Line } from '../../src/domain/types';

const del = (o: number, text: string): Line => ({ kind: 'del', oldNo: o, text });
const add = (n: number, text: string): Line => ({ kind: 'add', newNo: n, text });
const ctx = (o: number, n: number, text: string): Line => ({ kind: 'context', oldNo: o, newNo: n, text });
const hunk = (lines: Line[]): Hunk => ({ header: '@@', lines });

describe('pairLines', () => {
  it('pairs a del run with the following add run', () => {
    const rows = pairLines(hunk([del(1, 'a'), del(2, 'b'), add(1, 'A'), add(2, 'B')]));
    expect(rows).toEqual([
      { left: del(1, 'a'), right: add(1, 'A') },
      { left: del(2, 'b'), right: add(2, 'B') },
    ]);
  });

  it('leaves unmatched dels and adds on one side', () => {
    const rows = pairLines(hunk([del(1, 'a'), del(2, 'b'), add(1, 'A')]));
    expect(rows).toEqual([{ left: del(1, 'a'), right: add(1, 'A') }, { left: del(2, 'b') }]);
    const rows2 = pairLines(hunk([add(1, 'x'), add(2, 'y')]));
    expect(rows2).toEqual([{ right: add(1, 'x') }, { right: add(2, 'y') }]);
  });

  it('context lines appear on both sides', () => {
    const c = ctx(1, 1, 'same');
    expect(pairLines(hunk([c]))).toEqual([{ left: c, right: c }]);
  });

  it('handles separate runs between context lines', () => {
    const rows = pairLines(hunk([ctx(1, 1, 'a'), del(2, 'b'), add(2, 'B'), ctx(3, 3, 'c'), add(4, 'd')]));
    expect(rows).toHaveLength(4);
    expect(rows[3]).toEqual({ right: add(4, 'd') });
  });
});
