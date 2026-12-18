import { describe, it, expect } from 'vitest';
import { startsOpen } from '../../src/application/placement';
import type { Comment, FileDiff } from '../../src/domain/types';

const file = (collapsedByDefault: boolean): FileDiff => ({
  path: 'Podfile.lock', status: 'modified', added: 1, removed: 1, hunks: [], collapsedByDefault, hash: 'h',
});
const c: Comment = { id: '1', scope: 'line', text: 't', status: 'open', outdated: false, createdAt: 'x' };

describe('startsOpen', () => {
  it('a normal file starts open', () => {
    expect(startsOpen(file(false), { byLine: {}, fileComments: [], orphans: [] })).toBe(true);
  });

  it('a collapsed file stays collapsed when it has no line comments', () => {
    expect(startsOpen(file(true), { byLine: {}, fileComments: [], orphans: [] })).toBe(false);
    expect(startsOpen(file(true), { byLine: {}, fileComments: [c], orphans: [] })).toBe(false);
  });

  it('a collapsed file opens when a comment sits on one of its lines, so the comment is not hidden', () => {
    expect(startsOpen(file(true), { byLine: { 'new:3': [c] }, fileComments: [], orphans: [] })).toBe(true);
  });
});
