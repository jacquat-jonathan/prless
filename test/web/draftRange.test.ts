import { describe, it, expect } from 'vitest';
import { describeDraft, inDraftRange, type Draft } from '../../src/application/draft';

const d: Draft = { path: 'A.kt', side: 'new', start: 12, end: 14, code: ['a', 'b', 'c'], text: '' };

describe('inDraftRange', () => {
  it('is true only for lines inside the range, on the draft side of the draft file', () => {
    expect(inDraftRange(d, 'A.kt', 'new', 12)).toBe(true);
    expect(inDraftRange(d, 'A.kt', 'new', 14)).toBe(true);
    expect(inDraftRange(d, 'A.kt', 'new', 15)).toBe(false);
    expect(inDraftRange(d, 'A.kt', 'old', 13)).toBe(false);
    expect(inDraftRange(d, 'B.kt', 'new', 13)).toBe(false);
    expect(inDraftRange(null, 'A.kt', 'new', 13)).toBe(false);
  });
});

describe('describeDraft', () => {
  it('names one line or a range, with its side', () => {
    expect(describeDraft({ ...d, start: 12, end: 12 })).toBe('Line 12 (new)');
    expect(describeDraft(d)).toBe('Lines 12–14 (new)');
    expect(describeDraft({ ...d, side: 'old' })).toBe('Lines 12–14 (old)');
  });
});
