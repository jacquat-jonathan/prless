import { describe, expect, it } from 'vitest';
import {
  checkTarget, closedResult, closeReview, describeTarget, headMoved, includesWorkingTree, sameTarget,
  type Commits, type ReviewSession, type Revision,
} from '../src/domain/agent-review';
import type { CompareTarget } from '../src/domain/types';

describe('checkTarget', () => {
  it.each([
    [{ mode: 'uncommitted' }, { mode: 'uncommitted' }],
    [{ mode: 'uncommitted', head: 'layer-1' }, { mode: 'uncommitted', head: 'layer-1' }],
    [{ mode: 'branch', base: 'main' }, { mode: 'branch', base: 'main' }],
    [{ mode: 'branch', base: 'main', head: 'feature' }, { mode: 'branch', base: 'main', head: 'feature' }],
    [{ mode: 'branch', base: ' main ', head: ' feature\t' }, { mode: 'branch', base: 'main', head: 'feature' }],
    [{ mode: 'uncommitted', base: 'main' }, { mode: 'uncommitted' }],
    [{ mode: 'uncommitted', base: undefined, head: undefined }, { mode: 'uncommitted' }],
    [{ mode: 'branch', base: 'main', head: undefined }, { mode: 'branch', base: 'main' }],
    [{ mode: 'branch', base: 'release-1' }, { mode: 'branch', base: 'release-1' }],
  ] as [CompareTarget, CompareTarget][])('accepts %o as %o', (input, expected) => {
    const checked = checkTarget(input);
    expect(checked).toStrictEqual(expected);
    expect(Object.keys(checked)).toEqual(Object.keys(expected));
    expect(checked).not.toBe(input);
  });

  it.each([
    [{ mode: 'staged' }, 'mode must be uncommitted or branch'],
    [{ mode: 'branch' }, 'A base branch is required in branch mode'],
    [{ mode: 'branch', base: '' }, 'A base branch is required in branch mode'],
    [{ mode: 'branch', base: '   ' }, 'base must not be empty'],
    [{ mode: 'branch', base: 'main', head: '' }, 'head must not be empty'],
    [{ mode: 'uncommitted', head: ' ' }, 'head must not be empty'],
    [{ mode: 'branch', base: '-main' }, 'base must not start with "-"'],
    [{ mode: 'branch', base: ' --output=x' }, 'base must not start with "-"'],
    [{ mode: 'branch', base: 'main', head: '--output=/tmp/x' }, 'head must not start with "-"'],
    [{ mode: 'uncommitted', head: '-p' }, 'head must not start with "-"'],
  ] as [CompareTarget, string][])('rejects %o', (input, message) => {
    expect(() => checkTarget(input)).toThrow(expect.objectContaining({ kind: 'invalid', message }));
  });
});

describe('sameTarget', () => {
  it.each([
    [{ mode: 'uncommitted' }, { mode: 'uncommitted' }, true],
    [{ mode: 'branch', base: 'main', head: 'x' }, { mode: 'branch', base: 'main', head: 'x' }, true],
    [{ mode: 'uncommitted' }, { mode: 'branch', base: undefined }, false],
    [{ mode: 'branch', base: 'main' }, { mode: 'branch', base: 'develop' }, false],
    [{ mode: 'branch', base: 'main' }, { mode: 'branch', base: 'main', head: 'x' }, false],
    [{ mode: 'uncommitted', head: 'a' }, { mode: 'uncommitted', head: 'b' }, false],
  ] as [CompareTarget, CompareTarget, boolean][])('%o and %o: %s', (a, b, same) => {
    expect(sameTarget(a, b)).toBe(same);
    expect(sameTarget(b, a)).toBe(same);
  });
});

describe('describeTarget', () => {
  it.each([
    [{ mode: 'uncommitted' }, undefined, 'uncommitted changes'],
    [{ mode: 'uncommitted', head: 'layer-1' }, undefined, 'uncommitted changes against layer-1'],
    [{ mode: 'branch', base: 'main' }, undefined, 'HEAD against main'],
    [{ mode: 'branch', base: 'main' }, 'feature', 'feature against main'],
    [{ mode: 'branch', base: 'layer-1', head: 'layer-2' }, 'feature', 'layer-2 against layer-1'],
  ] as [CompareTarget, string | undefined, string][])('%o on %s is "%s"', (target, branch, phrase) => {
    expect(describeTarget(target, branch)).toBe(phrase);
  });
});

describe('includesWorkingTree', () => {
  it.each([
    [{ mode: 'uncommitted' }, true],
    [{ mode: 'uncommitted', head: 'layer-1' }, true],
    [{ mode: 'branch', base: 'main' }, true],
    [{ mode: 'branch', base: 'main', head: 'layer-2' }, false],
  ] as [CompareTarget, boolean][])('%o: %s', (target, included) => {
    expect(includesWorkingTree(target)).toBe(included);
  });
});

describe('closeReview', () => {
  it('records the first closure and keeps it against a later one', () => {
    const review = { id: 'review', closure: null } as unknown as ReviewSession;
    const first = { by: 'reviewer', verdict: null, note: null, at: '2026-01-01T00:00:00.000Z' } as const;
    expect(closeReview(review, first)).toBe(first);
    expect(closeReview(review, { by: 'agent', verdict: null, note: 'later', at: '2026-01-02T00:00:00.000Z' })).toBe(first);
    expect(review.closure).toBe(first);
    expect(closedResult(review)).toEqual({ kind: 'closed', reviewId: 'review' });
  });
});

describe('headMoved', () => {
  const revision = (target: CompareTarget, commits?: Commits): Revision => ({
    id: 'revision', branch: 'main', capturedAt: '2026-01-01T00:00:00.000Z', patch: '', target, ...(commits ? { commits } : {}),
  });
  const plain: CompareTarget = { mode: 'uncommitted' };
  const at = (tip: string | null): Commits => ({ base: tip, tip });

  it.each([
    ['HEAD moved under uncommitted changes', revision(plain, at('a')), revision(plain, at('b')), true],
    ['HEAD was born under uncommitted changes', revision(plain, at(null)), revision(plain, at('b')), true],
    ['HEAD stayed', revision(plain, at('a')), revision(plain, at('a')), false],
    ['a branch range keeps commits', revision({ mode: 'branch', base: 'main' }, at('a')), revision({ mode: 'branch', base: 'main' }, at('b')), false],
    ['a stack layer is compared', revision({ mode: 'uncommitted', head: 'layer' }, at('a')), revision({ mode: 'uncommitted', head: 'layer' }, at('b')), false],
    ['the earlier revision has no commits', revision(plain), revision(plain, at('b')), false],
    ['the later revision has no commits', revision(plain, at('a')), revision(plain), false],
  ])('%s: %s', (_name, before, after, moved) => {
    expect(headMoved(before, after)).toBe(moved);
  });
});
