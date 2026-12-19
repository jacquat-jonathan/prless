import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  decodeTarget, isAgentJoin, isAgentReview, isAgentReviewerLink, isAgentStatus, isAgentSubmission, isAgentTarget, isAgentWait,
} from '../src/contracts/http/agent-value';

const status = {
  reviewId: randomUUID(), repoId: 'repo', repoPath: '/repo', branch: 'main',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', closed: false,
  activeBatchId: null, batchDelivered: false, rounds: 0, openComments: 0, reviewerConnected: false,
  target: { mode: 'uncommitted' },
};
const badTargets = [
  undefined, null, 'uncommitted', { mode: 'staged' }, { mode: 'branch' }, { mode: 'branch', base: '' },
  { mode: 'uncommitted', base: 'main' }, { mode: 'uncommitted', head: '' }, { mode: 'branch', base: 'main', head: 7 },
];

it('accepts a complete agent status and refuses any malformed field', () => {
  expect(isAgentStatus(status)).toBe(true);
  expect(isAgentStatus({ ...status, activeBatchId: randomUUID(), batchDelivered: true, rounds: 3, openComments: 2, closed: true, reviewerConnected: true })).toBe(true);
  expect(isAgentStatus(null)).toBe(false);
  for (const changed of [
    { reviewId: 'review' }, { repoId: '' }, { repoPath: '' }, { branch: '' },
    { createdAt: 'yesterday' }, { updatedAt: undefined }, { closed: 'no' },
    { activeBatchId: 'batch' }, { batchDelivered: undefined },
    { rounds: -1 }, { rounds: 1.5 }, { openComments: '2' }, { reviewerConnected: undefined },
    ...badTargets.map(target => ({ target })),
  ]) {
    expect(isAgentStatus({ ...status, ...changed }), JSON.stringify(changed)).toBe(false);
  }
});

it('accepts a reviewer link only with a review ID and a URL', () => {
  const reviewId = randomUUID();
  expect(isAgentReviewerLink({ reviewId, url: 'http://127.0.0.1:1/?review=x#reviewer=y' })).toBe(true);
  expect(isAgentReviewerLink({ reviewId, url: 'not a url' })).toBe(false);
  expect(isAgentReviewerLink({ reviewId: 'review', url: 'http://127.0.0.1:1/' })).toBe(false);
  expect(isAgentReviewerLink({ reviewId, url: 1 })).toBe(false);
  expect(isAgentReviewerLink('link')).toBe(false);
});

it('accepts a superseded wait for a review', () => {
  expect(isAgentWait({ kind: 'superseded', reviewId: randomUUID() })).toBe(true);
  expect(isAgentWait({ kind: 'superseded' })).toBe(false);
  expect(isAgentWait({ kind: 'unknown', reviewId: randomUUID() })).toBe(false);
});

it('decodes the shape of a target and leaves its rules to the domain', () => {
  expect(decodeTarget({ mode: 'branch', base: 'main', head: 'x', extra: 1 })).toStrictEqual({ mode: 'branch', base: 'main', head: 'x' });
  expect(decodeTarget({ mode: 'uncommitted' })).toStrictEqual({ mode: 'uncommitted' });
  expect(decodeTarget({ mode: 'staged', base: '' })).toStrictEqual({ mode: 'staged', base: '' });
  expect(decodeTarget({ mode: 'uncommitted', head: 'layer' })).toStrictEqual({ mode: 'uncommitted', head: 'layer' });
  for (const value of [null, 'branch', ['branch'], {}, { mode: 1 }, { mode: 'branch', base: 1 }, { mode: 'branch', base: 'main', head: null }]) {
    expect(decodeTarget(value), JSON.stringify(value)).toBeUndefined();
  }
});

it('accepts a target answer, a join and a submission only in their complete shapes', () => {
  const target = { mode: 'branch', base: 'main', head: 'layer-2' };
  expect(isAgentTarget({ target })).toBe(true);
  expect(isAgentTarget({ target: { mode: 'uncommitted', head: 'layer-1' } })).toBe(true);
  for (const bad of badTargets) expect(isAgentTarget({ target: bad }), JSON.stringify(bad)).toBe(false);
  expect(isAgentTarget(target)).toBe(false);

  const join = {
    reviewId: randomUUID(), url: 'http://127.0.0.1:1/', agentToken: 'a'.repeat(43), repoId: 'repo', repoPath: '/repo',
    target, branch: 'feature',
  };
  expect(isAgentJoin(join)).toBe(true);
  for (const changed of [{ branch: '' }, { branch: undefined }, ...badTargets.map(bad => ({ target: bad }))]) {
    expect(isAgentJoin({ ...join, ...changed }), JSON.stringify(changed)).toBe(false);
  }

  const submission = { kind: 'submitted', reviewId: randomUUID(), batchId: randomUUID(), revisionId: randomUUID() };
  expect(isAgentSubmission(submission)).toBe(true);
  expect(isAgentSubmission({ ...submission, warning: 'HEAD moved' })).toBe(true);
  expect(isAgentSubmission({ ...submission, warning: '' })).toBe(false);
  expect(isAgentSubmission({ ...submission, warning: 1 })).toBe(false);
});

it('accepts a review with its target and closure, and refuses a malformed or inconsistent one', () => {
  const review = { id: randomUUID(), repoId: 'repo', closed: false, closure: null, target: { mode: 'uncommitted' }, activeBatchId: null, revisions: [], replies: [] };
  const closure = { by: 'reviewer', verdict: 'approved', note: 'Thanks', at: '2026-01-01T00:00:00.000Z' };
  expect(isAgentReview(review)).toBe(true);
  expect(isAgentReview({ ...review, closed: true, closure })).toBe(true);
  expect(isAgentReview({ ...review, closed: true, closure: { by: 'agent', verdict: null, note: null, at: null } })).toBe(true);
  for (const changed of [
    { closure: undefined }, { closed: true }, { closure },
    ...[
      { by: 'someone' }, { verdict: 'lgtm' }, { verdict: undefined }, { note: 1 }, { note: undefined }, { at: 'yesterday' }, { at: undefined },
    ].map(part => ({ closed: true, closure: { ...closure, ...part } })),
    { closed: true, closure: 'closed' },
    ...badTargets.map(target => ({ target })),
  ]) {
    expect(isAgentReview({ ...review, ...changed }), JSON.stringify(changed)).toBe(false);
  }
});
