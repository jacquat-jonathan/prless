import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  decodeTarget, isAgentClaim, isAgentClosure, isAgentInvitation, isAgentJoin, isAgentReview, parseInvitation, isAgentReviewerLink, isAgentRoundChanges, isAgentStatus, isAgentSubmission, isAgentTarget,
  isAgentWait,
} from '../src/contracts/http/agent-value';

const status = {
  reviewId: randomUUID(), repoId: 'repo', repoPath: '/repo', branch: 'main',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', closed: false,
  activeBatchId: null, batchDelivered: false, rounds: 0, openComments: 0, reviewerConnected: false, notesWanted: false,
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
    { rounds: -1 }, { rounds: 1.5 }, { openComments: '2' }, { reviewerConnected: undefined }, { notesWanted: undefined },
    ...badTargets.map(target => ({ target })),
  ]) {
    expect(isAgentStatus({ ...status, ...changed }), JSON.stringify(changed)).toBe(false);
  }
});

it('accepts a reviewer link only with a review ID and a URL', () => {
  const reviewId = randomUUID();
  expect(isAgentReviewerLink({ reviewId, url: 'http://127.0.0.1:1/?review=x#reviewer=y', pageOpen: false })).toBe(true);
  expect(isAgentReviewerLink({ reviewId, url: 'not a url', pageOpen: false })).toBe(false);
  expect(isAgentReviewerLink({ reviewId: 'review', url: 'http://127.0.0.1:1/', pageOpen: false })).toBe(false);
  expect(isAgentReviewerLink({ reviewId, url: 1, pageOpen: false })).toBe(false);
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
    target, branch: 'feature', notesWanted: true, pageOpen: false,
  };
  expect(isAgentJoin(join)).toBe(true);
  for (const changed of [{ branch: '' }, { branch: undefined }, { notesWanted: undefined }, { pageOpen: 'no' }, ...badTargets.map(bad => ({ target: bad }))]) {
    expect(isAgentJoin({ ...join, ...changed }), JSON.stringify(changed)).toBe(false);
  }

  const submission = { kind: 'submitted', reviewId: randomUUID(), batchId: randomUUID(), revisionId: randomUUID() };
  expect(isAgentSubmission(submission)).toBe(true);
  expect(isAgentSubmission({ ...submission, warning: 'HEAD moved' })).toBe(true);
  expect(isAgentSubmission({ ...submission, warning: '' })).toBe(false);
  expect(isAgentSubmission({ ...submission, warning: 1 })).toBe(false);
});

it('accepts a review with its target and closure, and refuses a malformed or inconsistent one', () => {
  const review = { id: randomUUID(), repoId: 'repo', closed: false, closure: null, target: { mode: 'uncommitted' }, activeBatchId: null, awaitingAgent: false, revisions: [], replies: [], rounds: [] };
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
    { closed: true, closure: { ...closure, by: 'agent' } },
    ...badTargets.map(target => ({ target })),
    { awaitingAgent: undefined }, { awaitingAgent: 'yes' },
  ]) {
    expect(isAgentReview({ ...review, ...changed }), JSON.stringify(changed)).toBe(false);
  }
});

it('accepts reply outcomes and rounds on a review, and refuses unknown outcomes or malformed rounds', () => {
  const reply = { id: randomUUID(), commentId: randomUUID(), batchId: randomUUID(), revisionId: randomUUID(), text: 'Done', author: 'agent' };
  const round = {
    batchId: reply.batchId, number: 1, sentRevisionId: randomUUID(), submittedRevisionId: reply.revisionId, summary: 'Renamed it.',
    sentAt: '2026-01-01T10:00:00.000Z', answeredAt: '2026-01-01T10:05:00.000Z', replies: 2, checks: [{ name: 'npm test', status: 'passed', detail: '3 tests' }], comparable: true,
  };
  const review = {
    id: randomUUID(), repoId: 'repo', closed: false, closure: null, target: { mode: 'uncommitted' }, activeBatchId: null, awaitingAgent: false,
    revisions: [], replies: [reply, { ...reply, id: randomUUID(), outcome: 'question' }], rounds: [round, { ...round, number: 2, submittedRevisionId: null, summary: null, answeredAt: null, replies: 0, comparable: false }],
  };
  expect(isAgentReview(review)).toBe(true);
  for (const outcome of ['fixed', 'wont-fix', 'question']) expect(isAgentReview({ ...review, replies: [{ ...reply, outcome }] })).toBe(true);
  for (const changed of [
    { rounds: undefined }, { rounds: {} },
    { replies: [{ ...reply, outcome: 'done' }] }, { replies: [{ ...reply, outcome: null }] },
    ...[
      { batchId: 'batch' }, { number: 0 }, { number: 1.5 }, { sentRevisionId: undefined }, { submittedRevisionId: 'revision' },
      { summary: 1 }, { summary: undefined },
      { sentAt: undefined }, { sentAt: 'yesterday' }, { answeredAt: undefined }, { answeredAt: 'later' },
      { replies: -1 }, { replies: 1.5 }, { replies: '1' }, { checks: undefined }, { checks: [{ name: '', status: 'passed' }] }, { checks: [{ name: 'test', status: 'green' }] }, { comparable: 'yes' }, { comparable: undefined },
    ].map(part => ({ rounds: [{ ...round, ...part }] })),
    { rounds: ['round'] },
  ]) {
    expect(isAgentReview({ ...review, ...changed }), JSON.stringify(changed)).toBe(false);
  }
});

it('accepts the outcome of an agent answer in a batched thread', () => {
  const comment = { id: randomUUID(), scope: 'overall', text: 'Thanks', status: 'sent', outdated: false, createdAt: '2026-01-01T00:00:00.000Z' };
  const wait = (thread: unknown) => ({ kind: 'batch', reviewId: randomUUID(), batch: { id: randomUUID(), revisionId: randomUUID(), comments: [{ ...comment, thread }] } });
  expect(isAgentWait(wait([{ author: 'reviewer', text: 'Rename' }, { author: 'agent', text: 'Which?', outcome: 'question' }]))).toBe(true);
  expect(isAgentWait(wait([{ author: 'agent', text: 'Done' }]))).toBe(true);
  expect(isAgentWait(wait([{ author: 'agent', text: 'Done', outcome: 'done' }]))).toBe(false);
  expect(isAgentWait(wait([{ author: 'agent', text: 'Done', outcome: null }]))).toBe(false);
});

it('accepts a closed wait only with who closed it, a known verdict or none, and a note or none', () => {
  const closed = { kind: 'closed', reviewId: randomUUID(), closedBy: 'reviewer', verdict: 'approved-commit', note: 'Squash first' };
  expect(isAgentWait(closed)).toBe(true);
  expect(isAgentWait({ ...closed, closedBy: 'agent', verdict: null, note: null })).toBe(true);
  for (const verdict of ['approved', 'dismissed', null]) expect(isAgentWait({ ...closed, verdict })).toBe(true);
  for (const changed of [
    { closedBy: 'someone' }, { closedBy: undefined }, { closedBy: 'agent' }, { verdict: 'lgtm' }, { verdict: undefined }, { note: 1 }, { note: undefined },
    { reviewId: 'review' },
  ]) {
    expect(isAgentWait({ ...closed, ...changed }), JSON.stringify(changed)).toBe(false);
  }
});

it('accepts a closure answer only with a valid closure', () => {
  const closure = { by: 'reviewer', verdict: 'dismissed', note: null, at: '2026-01-01T00:00:00.000Z' };
  expect(isAgentClosure({ closed: true, closure })).toBe(true);
  expect(isAgentClosure({ closed: true, closure: { ...closure, by: 'agent', verdict: null, note: 'Stopping' } })).toBe(true);
  for (const value of [
    { closed: true }, { closed: false, closure }, { closed: true, closure: null }, { closed: true, closure: { ...closure, verdict: 'lgtm' } },
    { closed: true, closure: { ...closure, at: 'yesterday' } }, 'closed', null,
    // The agent can never carry a verdict, so a closure claiming one is refused.
    { closed: true, closure: { ...closure, by: 'agent', verdict: 'approved' } },
  ]) {
    expect(isAgentClosure(value), JSON.stringify(value)).toBe(false);
  }
});

it('accepts the changes of a round or its absence, and refuses anything else', () => {
  const file = { path: 'b.txt', status: 'modified', added: 1, removed: 1, hunks: [], collapsedByDefault: false, hash: 'h' };
  const changes = {
    kind: 'changes', batchId: randomUUID(), number: 2, sentAt: '2026-01-01T10:00:00.000Z', answeredAt: '2026-01-01T10:05:00.000Z', files: [file],
  };
  const unavailable = { kind: 'unavailable', batchId: randomUUID(), number: 1 };
  expect(isAgentRoundChanges(changes)).toBe(true);
  expect(isAgentRoundChanges({ ...changes, files: [] })).toBe(true);
  expect(isAgentRoundChanges(unavailable)).toBe(true);
  for (const value of [
    null, [], { ...changes, kind: 'other' }, { ...changes, batchId: 'batch' }, { ...changes, number: 0 }, { ...changes, number: 1.5 },
    { ...changes, sentAt: 'soon' }, { ...changes, answeredAt: null }, { ...changes, files: undefined }, { ...changes, files: [{ ...file, status: 'gone' }] },
    { ...unavailable, batchId: undefined }, { ...unavailable, number: -1 },
  ]) {
    expect(isAgentRoundChanges(value), JSON.stringify(value)).toBe(false);
  }
});

const code = 'Ab_-'.repeat(10) + 'xyz';

it('parses an invitation as a review id and a code, and refuses anything else', () => {
  const reviewId = randomUUID();
  expect(parseInvitation(`${reviewId}.${code}`)).toStrictEqual({ reviewId, code });
  for (const value of [
    `${reviewId}${code}`, `${reviewId}.${code}.x`, `${reviewId}..${code}`, `review.${code}`, `${reviewId}.${code.slice(1)}`,
    `${reviewId}.${code}=`, ` ${reviewId}.${code}`, '', undefined, 7,
  ]) {
    expect(parseInvitation(value), String(value)).toBeUndefined();
  }
});

it('accepts an invitation answer only when the invitation names the same review', () => {
  const reviewId = randomUUID();
  const invited = { reviewId, repoId: 'repo', reviewerToken: 'r'.repeat(43), invitation: `${reviewId}.${code}` };
  expect(isAgentInvitation(invited)).toBe(true);
  for (const changed of [
    { reviewId: 'review' }, { repoId: '' }, { reviewerToken: 'short' }, { invitation: `${randomUUID()}.${code}` }, { invitation: code },
  ]) {
    expect(isAgentInvitation({ ...invited, ...changed }), JSON.stringify(changed)).toBe(false);
  }
  expect(isAgentInvitation(null)).toBe(false);
});

it('accepts a claim in its complete shape', () => {
  const claim = { reviewId: randomUUID(), agentToken: 'a'.repeat(43), repoId: 'repo', repoPath: '/repo', target: { mode: 'uncommitted' }, branch: 'main' };
  expect(isAgentClaim(claim)).toBe(true);
  for (const changed of [
    { reviewId: 'x' }, { agentToken: 'short' }, { repoId: '' }, { repoPath: '' }, { branch: '' }, ...badTargets.map(target => ({ target })),
  ]) {
    expect(isAgentClaim({ ...claim, ...changed }), JSON.stringify(changed)).toBe(false);
  }
  expect(isAgentClaim('claim')).toBe(false);
});
