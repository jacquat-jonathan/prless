import type { IncomingMessage, ServerResponse } from 'node:http';
import type { createAgentReviews } from '../../../application/agent-review';
import { AgentReviewError, isReplyOutcome } from '../../../domain/agent-review';
import type { CommentStatusAction } from '../../../domain/comment';
import type { AgentReplyInput } from '../../../contracts/http/agent-contract';
import { resolve } from 'node:path';
import { PROTOCOL } from '../../out/local/server-info';
import { decodeCommentInput, isCommentLabel, isRecord } from '../../../contracts/review-value';
import { decodeTarget, isAgentId } from '../../../contracts/http/agent-value';
import type { AgentNoteInput } from '../../../domain/notes';
import type { Check, CompareTarget, Verdict } from '../../../domain/types';
import type { FileImage } from '../../../application/review-model';
import { decodeNotes } from '../../../contracts/http/agent-value';
import { imageOf } from './image-query';

type AgentReviews = ReturnType<typeof createAgentReviews>;
type Dependencies = {
  key: string | null;
  /** Refuses a request without the server's key. */
  requireKey: (request: IncomingMessage) => void;
  /** Whether a page is open that shows new reviews itself. */
  pageOpen: () => boolean;
  readImage: (repoId: string, target: CompareTarget, path: string, side: 'old' | 'new') => Promise<FileImage | null>;
  reviews: AgentReviews;
  registerRepo: (path: string) => Promise<string>;
  /** The canonical top level of the checkout holding a path. */
  checkoutRoot: (path: string) => Promise<string>;
  readBody: (request: IncomingMessage) => Promise<unknown>;
  send: (response: ServerResponse, status: number, value: unknown) => void;
};

function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new AgentReviewError('invalid', 'Expected a JSON object');
  }
  return value;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new AgentReviewError('invalid', `${field} is required`);
  return value;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item)) {
    throw new AgentReviewError('invalid', 'ids must contain comment IDs');
  }
  return value;
}

/** Replies in the old `{ commentId, text }` shape stay valid; an outcome, when given, must be one of the three. */
function parseReplies(value: unknown): AgentReplyInput[] {
  if (!Array.isArray(value)) throw new AgentReviewError('invalid', 'replies must be an array');
  return value.map(entry => {
    const { commentId, text, outcome } = object(entry);
    if (outcome !== undefined && !isReplyOutcome(outcome)) throw new AgentReviewError('invalid', 'outcome must be fixed, wont-fix or question');
    return { commentId: requiredString(commentId, 'commentId'), text: requiredString(text, 'Reply text'), ...(outcome === undefined ? {} : { outcome }) };
  });
}

function parseNotes(value: unknown): AgentNoteInput[] {
  const notes = decodeNotes(value);
  if (!notes) throw new AgentReviewError('invalid', 'notes must be a list of { path, line, endLine?, side?, text }');
  return notes;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value !== undefined && typeof value !== 'string') throw new AgentReviewError('invalid', `${field} must be a string`);
  return value;
}

function target(value: unknown): CompareTarget {
  const decoded = decodeTarget(value);
  if (!decoded) throw new AgentReviewError('invalid', 'target must be { mode, base?, head? }');
  return decoded;
}

const reviewerActions = { resolved: 'resolve', open: 'reopen' } satisfies Record<string, CommentStatusAction>;

/** The reviewer page of a review; the token and the server's key ride in the fragment, which browsers never send to a server. */
function reviewerUrl(host: string | undefined, repoId: string, reviewId: string, reviewerToken: string, key: string | null): string {
  const url = new URL('/', `http://${host}`);
  url.search = new URLSearchParams({ repo: repoId, review: reviewId }).toString();
  url.hash = new URLSearchParams({ reviewer: reviewerToken, ...(key === null ? {} : { key }) }).toString();
  return url.href;
}

export function createAgentRoutes({ key, requireKey, pageOpen, readImage, reviews, registerRepo, checkoutRoot, readBody, send }: Dependencies) {
  function token(request: IncomingMessage): string {
    return /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
  }

  return {
    async protocol(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
      const { method } = request;
      const path = url.pathname;
      response.setHeader('cache-control', 'no-store');
      if (method === 'GET' && path === '/api/agent/health') return send(response, 200, { protocol: PROTOCOL, pid: process.pid });
      if (method === 'POST' && path === '/api/agent/reviews') {
        requireKey(request);
        const { path: supplied, target: requested } = object(await readBody(request));
        const repoPath = await checkoutRoot(resolve(requiredString(supplied, 'Repository path')));
        const repoId = await registerRepo(repoPath);
        const joined = await reviews.join(repoId, repoPath, requested === undefined ? undefined : target(requested));
        const { agentToken, reviewerToken, reviewId } = joined;
        const url = reviewerUrl(request.headers.host, repoId, reviewId, reviewerToken, key);
        return send(response, 201, { reviewId, url, agentToken, repoId, repoPath, target: joined.target, branch: joined.branch, notesWanted: joined.notesWanted, pageOpen: pageOpen() });
      }
      const match = /^\/api\/agent\/reviews\/([^/]+)(?:\/(send|wait|submit|close|agent-close|status|reviewer-link|target|claim|notes)|\/rounds\/([^/]+))?$/.exec(path);
      if (!match) throw new AgentReviewError('missing', 'Unknown agent route');
      const [, id, action, batchId] = match;
      if (method === 'POST' && action === 'claim') {
        // The invitation code is the credential here: the review has no agent until it is claimed.
        const { code, path: supplied } = object(await readBody(request));
        const repoPath = await checkoutRoot(resolve(requiredString(supplied, 'Repository path')));
        return send(response, 200, await reviews.claim(id, requiredString(code, 'Invitation code'), repoPath));
      }
      const bearer = token(request);
      if (batchId !== undefined) {
        // What the agent changed in one round, for the reviewer page.
        if (method !== 'GET') throw new AgentReviewError('missing', 'Unknown agent route');
        if (!isAgentId(batchId)) throw new AgentReviewError('invalid', 'Unknown batch id');
        return send(response, 200, await reviews.roundChanges(id, bearer, batchId));
      }
      if (method === 'GET' && !action) return send(response, 200, await reviews.inspect(id, bearer));
      if (method === 'GET' && action === 'status') return send(response, 200, await reviews.status(id, bearer));
      if (method !== 'POST' || action === 'status') throw new AgentReviewError('missing', 'Unknown agent route');
      if (action === 'reviewer-link') {
        object(await readBody(request));
        const { reviewerToken, repoId } = await reviews.issueReviewerLink(id, bearer);
        return send(response, 200, { reviewId: id, url: reviewerUrl(request.headers.host, repoId, id, reviewerToken, key), pageOpen: pageOpen() });
      }
      if (action === 'notes') {
        const { notes } = object(await readBody(request));
        return send(response, 200, await reviews.addNotes(id, bearer, parseNotes(notes)));
      }
      if (action === 'send') {
        const { ids } = object(await readBody(request));
        return send(response, 200, await reviews.send(id, bearer, stringList(ids)));
      }
      if (action === 'target') return send(response, 200, await reviews.setTarget(id, bearer, target(await readBody(request))));
      if (action === 'close') {
        // The verdict is checked by the service; the agent has its own route, without one.
        const { verdict, note } = object(await readBody(request));
        return send(response, 200, await reviews.close(id, bearer, { verdict: verdict as Verdict, note: optionalString(note, 'note') }));
      }
      if (action === 'agent-close') {
        // The agent may end a review but can never approve it: a verdict is refused, not ignored.
        const body = object(await readBody(request));
        if ('verdict' in body) throw new AgentReviewError('invalid', 'The agent cannot give a verdict');
        return send(response, 200, await reviews.closeByAgent(id, bearer, { note: optionalString(body.note, 'note') }));
      }
      if (action === 'submit') {
        const { batchId, replies, summary, checks } = object(await readBody(request));
        const input = { replies: parseReplies(replies), summary: optionalString(summary, 'summary'), ...(checks === undefined ? {} : { checks: checks as Check[] }) };
        return send(response, 200, await reviews.submit(id, bearer, requiredString(batchId, 'Batch ID'), input));
      }
      if (action !== 'wait') throw new AgentReviewError('missing', 'Unknown agent route');
      const lifetime = new AbortController();
      const abort = () => lifetime.abort();
      response.once('close', abort);
      try {
        const next = await reviews.wait(id, bearer, lifetime.signal);
        if (!response.destroyed) send(response, 200, next);
      } finally {
        response.off('close', abort);
      }
    },
    async review(request: IncomingMessage, response: ServerResponse, repoId: string, rest: string, id: string): Promise<void> {
      const bearer = token(request);
      await reviews.checkRepo(id, bearer, repoId);
      response.setHeader('cache-control', 'no-store');
      const { method } = request;
      if (method === 'GET' && rest === 'image') {
        const { path, side } = imageOf(new URL(request.url!, 'http://localhost').searchParams);
        return send(response, 200, await readImage(repoId, (await reviews.inspect(id, bearer)).target, path, side));
      }
      if (method === 'POST' && rest === 'notes/dismiss') {
        const { ids } = object(await readBody(request));
        await reviews.dismissNotes(id, bearer, stringList(ids));
        return send(response, 200, { ok: true });
      }
      // The review's target decides the range; the page's mode, base or head in the URL are ignored.
      if (method === 'GET' && rest === 'diff') return send(response, 200, await reviews.snapshot(id, bearer));
      if (method === 'POST' && rest === 'comments') {
        const input = decodeCommentInput(object(await readBody(request)));
        if (!input?.text.trim()) throw new AgentReviewError('invalid', 'Invalid comment scope, text or location');
        return send(response, 200, await reviews.addComment(id, bearer, input));
      }
      if (method === 'POST' && rest === 'viewed') {
        const { path, hash } = object(await readBody(request));
        if (hash !== null && typeof hash !== 'string') throw new AgentReviewError('invalid', 'Invalid file hash');
        await reviews.setViewed(id, bearer, requiredString(path, 'File path'), hash);
        return send(response, 200, { ok: true });
      }
      if (method === 'POST' && rest === 'comments/status') {
        const { ids, status } = object(await readBody(request));
        if (status !== 'resolved' && status !== 'open') {
          throw new AgentReviewError('invalid', 'Send agent feedback through the batch endpoint');
        }
        await reviews.changeComments(id, bearer, stringList(ids), { type: reviewerActions[status] });
        return send(response, 200, { ok: true });
      }
      const comment = /^comments\/([^/]+)$/.exec(rest)?.[1];
      if (comment && method === 'PATCH') {
        const { text, label } = object(await readBody(request));
        if (label != null && !isCommentLabel(label)) throw new AgentReviewError('invalid', 'Unknown comment label');
        const [updated] = await reviews.changeComments(id, bearer, [comment], { type: 'edit', text: requiredString(text, 'Comment text'), label });
        return send(response, 200, updated);
      }
      if (comment && method === 'DELETE') {
        await reviews.changeComments(id, bearer, [comment], { type: 'delete' });
        return send(response, 200, { ok: true });
      }
      throw new AgentReviewError('missing', 'Unknown review route');
    },
  };
}
