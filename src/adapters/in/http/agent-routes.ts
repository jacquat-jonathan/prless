import type { IncomingMessage, ServerResponse } from 'node:http';
import type { createAgentReviews } from '../../../application/agent-review';
import { AgentReviewError } from '../../../domain/agent-review';
import type { CommentStatusAction } from '../../../domain/comment';
import type { AgentReplyInput } from '../../../contracts/http/agent-contract';
import { resolve } from 'node:path';
import { decodeCommentInput, isRecord } from '../../../contracts/review-value';

type AgentReviews = ReturnType<typeof createAgentReviews>;
type Dependencies = {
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

function parseReplies(value: unknown): AgentReplyInput[] {
  if (!Array.isArray(value)) throw new AgentReviewError('invalid', 'replies must be an array');
  return value.map(entry => {
    const { commentId, text } = object(entry);
    return { commentId: requiredString(commentId, 'commentId'), text: requiredString(text, 'Reply text') };
  });
}

const reviewerActions = { resolved: 'resolve', open: 'reopen' } satisfies Record<string, CommentStatusAction>;

/** The reviewer page of a review; the token rides in the fragment, which browsers never send to a server. */
function reviewerUrl(host: string | undefined, repoId: string, reviewId: string, reviewerToken: string): string {
  const url = new URL('/', `http://${host}`);
  url.search = new URLSearchParams({ repo: repoId, review: reviewId }).toString();
  url.hash = new URLSearchParams({ reviewer: reviewerToken }).toString();
  return url.href;
}

export function createAgentRoutes({ reviews, registerRepo, checkoutRoot, readBody, send }: Dependencies) {
  function token(request: IncomingMessage): string {
    return /^Bearer (\S+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
  }

  return {
    async protocol(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
      const { method } = request;
      const path = url.pathname;
      response.setHeader('cache-control', 'no-store');
      if (method === 'GET' && path === '/api/agent/health') return send(response, 200, { protocol: 3, pid: process.pid });
      if (method === 'POST' && path === '/api/agent/reviews') {
        const { path: supplied } = object(await readBody(request));
        const repoPath = await checkoutRoot(resolve(requiredString(supplied, 'Repository path')));
        const repoId = await registerRepo(repoPath);
        const { agentToken, reviewerToken, reviewId } = await reviews.join(repoId, repoPath);
        const url = reviewerUrl(request.headers.host, repoId, reviewId, reviewerToken);
        return send(response, 201, { reviewId, url, agentToken, repoId, repoPath });
      }
      const match = /^\/api\/agent\/reviews\/([^/]+)(?:\/(send|wait|submit|close|status|reviewer-link))?$/.exec(path);
      if (!match) throw new AgentReviewError('missing', 'Unknown agent route');
      const [, id, action] = match;
      const bearer = token(request);
      if (method === 'GET' && !action) return send(response, 200, await reviews.inspect(id, bearer));
      if (method === 'GET' && action === 'status') return send(response, 200, await reviews.status(id, bearer));
      if (method !== 'POST' || action === 'status') throw new AgentReviewError('missing', 'Unknown agent route');
      if (action === 'reviewer-link') {
        object(await readBody(request));
        const { reviewerToken, repoId } = await reviews.issueReviewerLink(id, bearer);
        return send(response, 200, { reviewId: id, url: reviewerUrl(request.headers.host, repoId, id, reviewerToken) });
      }
      if (action === 'send') {
        const { ids } = object(await readBody(request));
        return send(response, 200, await reviews.send(id, bearer, stringList(ids)));
      }
      if (action === 'close') return send(response, 200, await reviews.close(id, bearer));
      if (action === 'submit') {
        const { batchId, replies } = object(await readBody(request));
        return send(response, 200, await reviews.submit(id, bearer, requiredString(batchId, 'Batch ID'), parseReplies(replies)));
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
      if (method === 'GET' && rest === 'diff') {
        const params = new URL(request.url ?? '/', 'http://localhost').searchParams;
        const mode = params.get('mode') ?? 'uncommitted';
        const base = params.get('base') ?? undefined;
        const head = params.get('head') ?? undefined;
        if (mode !== 'uncommitted' && mode !== 'branch') throw new AgentReviewError('invalid', 'Unknown review mode');
        if (mode === 'branch' && !base) throw new AgentReviewError('invalid', 'A base branch is required in branch mode');
        const query = mode === 'branch'
          ? (head ? { mode: 'branch' as const, base: base!, head } : { mode: 'branch' as const, base: base! })
          : (head ? { mode: 'uncommitted' as const, head } : { mode: 'uncommitted' as const });
        return send(response, 200, await reviews.snapshot(id, bearer, query));
      }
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
        const { text } = object(await readBody(request));
        const [updated] = await reviews.changeComments(id, bearer, [comment], { type: 'edit', text: requiredString(text, 'Comment text') });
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
