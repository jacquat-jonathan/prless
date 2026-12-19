import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { isAgentReviewerLink, isAgentStatus, isAgentWait } from '../src/contracts/http/agent-value';

const status = {
  reviewId: randomUUID(), repoId: 'repo', repoPath: '/repo', branch: 'main',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', closed: false,
  activeBatchId: null, batchDelivered: false, rounds: 0, openComments: 0, reviewerConnected: false,
};

it('accepts a complete agent status and refuses any malformed field', () => {
  expect(isAgentStatus(status)).toBe(true);
  expect(isAgentStatus({ ...status, activeBatchId: randomUUID(), batchDelivered: true, rounds: 3, openComments: 2, closed: true, reviewerConnected: true })).toBe(true);
  expect(isAgentStatus(null)).toBe(false);
  for (const changed of [
    { reviewId: 'review' }, { repoId: '' }, { repoPath: '' }, { branch: '' },
    { createdAt: 'yesterday' }, { updatedAt: undefined }, { closed: 'no' },
    { activeBatchId: 'batch' }, { batchDelivered: undefined },
    { rounds: -1 }, { rounds: 1.5 }, { openComments: '2' }, { reviewerConnected: undefined },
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
