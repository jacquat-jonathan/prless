import type { AgentReview, Verdict } from '../../../contracts/http/agent-contract';
import { isAgentClosure, isAgentPublication, isAgentReview, isAgentRoundChanges, isAgentTarget } from '../../../contracts/http/agent-value';
import type { NewComment, Query } from '../../../contracts/http/review-contract';
import { isComment } from '../../../contracts/review-value';
import { call } from './api';
import { isAck, isDiff, isEdited, isImage } from '../../../contracts/http/review-response';
import type { SessionClient } from '../../../application/review-client';
import { missingReviewerToken } from '../../../application/session';
import { ReviewHttpError } from '../../../contracts/http/review-response';

/** A reviewer capability is kept in memory and sent only in authorization headers. */
export function createAgentClient(reviewId: string, token: string, base: SessionClient) {
  const review = encodeURIComponent(reviewId);
  const root = `/api/agent/reviews/${review}`;
  function request<T>(url: string, valid: (body: unknown) => body is T, method = 'GET', body?: unknown) {
    return call(url, valid, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  // The review's own target decides the range, so the page's query is not sent.
  const path = (repo: string, resource: string, _q: Query) => `/api/repos/${encodeURIComponent(repo)}/${resource}?review=${review}`;
  const client: SessionClient = {
    ...base,
    // An agent review shows a captured patch; the working tree may have moved on, so its lines cannot fill gaps.
    fileLines: undefined,
    // An agent review is the place an invitation leads to; it does not invite another agent.
    inviteAgent: undefined,
    // The range is the review's, and its rounds say what changed since the last look.
    commits: undefined,
    markLookedAt: undefined,
    changesSince: undefined,
    image: (repo, q, file, side) => request(`${path(repo, 'image', q)}&${new URLSearchParams({ path: file, side })}`, isImage),
    diff: (repo, q) => request(path(repo, 'diff', q), value => isDiff(value, isComment)),
    addComment: (repo, q, comment: NewComment) => request(path(repo, 'comments', q), isComment, 'POST', comment),
    editComment: (repo, q, id, text, label) => request(path(repo, `comments/${encodeURIComponent(id)}`, q), value => isEdited(value, isComment), 'PATCH', { text, label }),
    deleteComment: (repo, q, id) => request(path(repo, `comments/${encodeURIComponent(id)}`, q), isAck, 'DELETE'),
    changeCommentStatus: (repo, q, ids, action) => {
      if (action === 'confirmCopy') return Promise.reject(new Error('Send feedback to the agent instead.'));
      return request(path(repo, 'comments/status', q), isAck, 'POST', { ids, status: action === 'resolve' ? 'resolved' : 'open' });
    },
    setViewed: (repo, q, file, hash) => request(path(repo, 'viewed', q), isAck, 'POST', { path: file, hash }),
    subscribe: (repo, onChange) => {
      const stop = base.subscribe(repo, onChange);
      // Agent replies can arrive without a Git event.
      const timer = setInterval(onChange, 2000);
      return () => { clearInterval(timer); stop(); };
    },
  };
  return {
    client,
    // A refused token (pushed out by newer links, or from another review) gets the way to a fresh link.
    inspect: () => request(root, (value): value is AgentReview => isAgentReview(value) && value.id === reviewId).catch((error: unknown) => {
      throw error instanceof ReviewHttpError && error.status === 403 ? new ReviewHttpError(missingReviewerToken(reviewId), 403, error.code) : error;
    }),
    send: (ids: string[]) => request(`${root}/send`, isAgentPublication, 'POST', { ids }),
    close: (input: { verdict: Verdict; note?: string }) => request(`${root}/close`, isAgentClosure, 'POST', input),
    setTarget: (target: Query) => request(`${root}/target`, isAgentTarget, 'POST', target),
    dismissNotes: (ids: string[]) => request(`${root}/dismiss-notes`, isAck, 'POST', { ids }),
    /** What the agent changed in one answered round. */
    round: (batchId: string) => request(`${root}/rounds/${encodeURIComponent(batchId)}`, isAgentRoundChanges),
  };
}
export type AgentClient = ReturnType<typeof createAgentClient>;
