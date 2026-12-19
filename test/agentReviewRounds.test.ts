import { expect, it } from 'vitest';
import { isReplyOutcome, isVerdict, MAX_TEXT_LENGTH, VERDICTS } from '../src/domain/agent-review';
import { REPLY_OUTCOMES } from '../src/domain/types';

it('knows exactly three reply outcomes and three verdicts', () => {
  expect(REPLY_OUTCOMES).toEqual(['fixed', 'wont-fix', 'question']);
  expect(VERDICTS).toEqual(['approved', 'approved-commit', 'dismissed']);
  for (const outcome of REPLY_OUTCOMES) expect(isReplyOutcome(outcome)).toBe(true);
  for (const verdict of VERDICTS) expect(isVerdict(verdict)).toBe(true);
  for (const value of ['', 'Fixed', 'wontfix', 'answered', 'approved', null, undefined, 1, ['fixed']]) {
    expect(isReplyOutcome(value)).toBe(false);
  }
  for (const value of ['', 'Approved', 'approve', 'fixed', null, undefined, 0, ['approved']]) {
    expect(isVerdict(value)).toBe(false);
  }
  expect(MAX_TEXT_LENGTH).toBe(4000);
});
