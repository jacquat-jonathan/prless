import { describe, it, expect } from 'vitest';
import { startDraft } from '../../src/application/draft';
import type { FileDiff, Line } from '../../src/domain/types';

const add = (n: number, text: string): Line => ({ kind: 'add', newNo: n, text });
const twoHunks: FileDiff = {
  path: 'A.kt', status: 'modified', added: 4, removed: 0, collapsedByDefault: false, hash: 'h',
  hunks: [
    { header: '@@ a', lines: [add(1, 'a1'), add(2, 'a2')] },
    { header: '@@ b', lines: [add(10, 'b10'), add(11, 'b11')] },
  ],
};

describe('startDraft across a gap between hunks', () => {
  it('extending to a line in another hunk starts a single-line draft (text kept) instead of a broken range', () => {
    const first = { ...startDraft(null, twoHunks, 'new', 2, false), text: 'typed' };
    const d = startDraft(first, twoHunks, 'new', 11, true);
    expect(d).toMatchObject({ start: 11, end: 11, code: ['b11'], text: 'typed' });
  });

  it('extending within one hunk still works', () => {
    const first = startDraft(null, twoHunks, 'new', 10, false);
    expect(startDraft(first, twoHunks, 'new', 11, true)).toMatchObject({ start: 10, end: 11, code: ['b10', 'b11'] });
  });
});
