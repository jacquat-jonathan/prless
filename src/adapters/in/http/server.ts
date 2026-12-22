import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { PickFolder } from '../../out/os/folder-picker';
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { ReviewerError, ReviewStorageError, AgentStorageError } from '../../../application/review-errors';
import type { createReviewUseCases } from '../../../application/review';
import type { Preferences, Query, RepoInfo, RepositoryRegistry } from '../../../application/review-model';
import type { ReviewErrorResponse } from '../../../contracts/http/review-contract';
import type { CommentStatusAction } from '../../../domain/comment';
import type { CommentStatus } from '../../../domain/types';
import { decodeCommentInput, isCommentLabel, isNonemptyString, isRecord } from '../../../contracts/review-value';
import type { createSubscriptions } from './subscriptions';
import type { createAgentReviews } from '../../../application/agent-review';
import { AgentReviewError } from '../../../domain/agent-review';
import { createAgentRoutes } from './agent-routes';
import { imageOf } from './image-query';
import { createPresence } from './presence';
import { createWorkspaceRoutes } from './workspace-routes';
import type { createHistory } from '../../../application/history';
import { KEY_HEADER } from '../../out/filesystem/server-key';

const statusActions = {
  sent: 'confirmCopy',
  resolved: 'resolve',
  open: 'reopen',
} satisfies Record<Exclude<CommentStatus, 'answered'>, CommentStatusAction>;

/** What a repository answers itself, whatever review the request names. */
const KEYED_RESOURCES = new Set(['events', 'branches', 'file']);

function isCommentStatus(value: unknown): value is keyof typeof statusActions {
  return typeof value === 'string' && Object.hasOwn(statusActions, value);
}

class HttpError extends Error {
  constructor(public status: number, message: string, public code = 'invalid_request') {
    super(message);
  }
}

/** Larger bodies are refused; a comment with a long quoted range stays far below. */
const MAX_BODY_BYTES = 10 * 1024 * 1024;

/** The page runs only its own files, talks only to this server and cannot be framed by another page. */
const SECURITY_HEADERS = {
  'content-security-policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'", "img-src 'self' data: blob:",
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
};

const digest = (value: string) => createHash('sha256').update(value).digest();

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon',
};

export function createHttpServer({ webDir, reviews, registry, subscriptions, agentReviews, checkoutRoot, key, history, preferences, pickFolder = null }: {
  webDir: string;
  reviews: ReturnType<typeof createReviewUseCases>;
  registry: RepositoryRegistry;
  subscriptions: ReturnType<typeof createSubscriptions>;
  agentReviews: ReturnType<typeof createAgentReviews>;
  /** The canonical top level of the checkout holding a path; an agent review belongs to one checkout. */
  checkoutRoot: (path: string) => Promise<string>;
  history: ReturnType<typeof createHistory>;
  preferences: { read: () => Preferences; write: (preferences: Preferences) => Preferences };
  /** What every request outside a review's own routes must carry; null lets anyone in, for tests only. */
  key: string | null;
  /** The native folder dialog for adding a repository; null where the platform has none. */
  pickFolder?: PickFolder | null;
}) {
  async function subscribe(repo: RepoInfo, res: http.ServerResponse) {
    try {
      const subscription = subscriptions.subscribe(repo.path, () => {
        if (res.headersSent && !res.destroyed) res.write('event: changed\ndata: {}\n\n');
      });
      res.once('close', () => subscription.release());
      await subscription.ready;
    } catch {
      throw new HttpError(503, 'Could not watch the repository', 'watch_unavailable');
    }
    if (res.destroyed) return;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(': connected\n\n');
    const keepAlive = setInterval(() => res.write(': ping\n\n'), 25000);
    res.once('close', () => clearInterval(keepAlive));
  }

  // --- helpers ---
  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY_BYTES) throw new HttpError(413, 'The request is too large', 'too_large');
      chunks.push(chunk as Buffer);
    }
    if (!chunks.length) return {};

    let value: unknown;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new HttpError(400, 'Invalid JSON body');
    }
    if (!isRecord(value)) throw new HttpError(400, 'Expected a JSON object');
    return value;
  }

  const expectedKey = key === null ? null : digest(key);
  function requireKey(req: http.IncomingMessage, given = req.headers[KEY_HEADER]) {
    if (!expectedKey || (typeof given === 'string' && timingSafeEqual(digest(given), expectedKey))) return;
    throw new HttpError(403, 'This page has no valid key for the prless server. Run prless in a repository for a fresh link.', 'key_required');
  }

  const presence = createPresence();
  const workspaceRoutes = createWorkspaceRoutes({
    registry, agentReviews, history, preferences, presence, readBody, send,
    invalid: (message, status = 400, code) => new HttpError(status, message, code),
  });
  const agentRoutes = createAgentRoutes({
    key,
    requireKey,
    pageOpen: () => presence.anyOpen(),
    readImage: (id, target, path, side) => {
      const repo = registry.get(id);
      if (!repo) throw new HttpError(404, `Unknown repo "${id}"`, 'not_found');
      return reviews.readImage(repo.path, target, path, side);
    },
    reviews: agentReviews,
    registerRepo: (path: string) => registry.register(path),
    checkoutRoot,
    readBody,
    send,
  });

  function queryFor(url: URL): Query {
    const mode = url.searchParams.get('mode') ?? 'uncommitted';
    const base = url.searchParams.get('base') ?? undefined;
    const head = url.searchParams.get('head') ?? undefined;
    if (mode === 'uncommitted') return head ? { mode, head } : { mode };
    if (mode !== 'branch') throw new HttpError(400, 'Unknown review mode');
    if (!base) throw new HttpError(400, 'A base branch is required in branch mode');
    return head ? { mode, base, head } : { mode, base };
  }

  async function serveStatic(pathname: string, res: http.ServerResponse) {
    const root = resolve(webDir);
    let file = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    const isFile = (p: string) => existsSync(p) && statSync(p).isFile();
    if (!(file === root || file.startsWith(root + sep)) || !isFile(file)) file = join(root, 'index.html');
    if (!isFile(file)) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('UI not built yet: run `npm run build` in the reviewer folder.');
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(await readFile(file));
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const { pathname } = url;
    const method = req.method ?? 'GET';

    // Binding to loopback is not enough: a web page can still reach the server through the browser
    // (DNS rebinding, or a cross-site POST). Only our own page, opened on this address, may talk to it.
    const port = (server.address() as AddressInfo).port;
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host ?? ''))
      throw new HttpError(403, 'Forbidden host', 'forbidden');
    const origin = req.headers.origin;
    if (origin && ![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(origin))
      throw new HttpError(403, 'Forbidden origin', 'forbidden');
    if (['POST', 'PATCH', 'PUT'].includes(method) && !/^application\/json\b/i.test(req.headers['content-type'] ?? ''))
      throw new HttpError(415, 'Content-Type must be application/json', 'unsupported_media_type');

    if (!pathname.startsWith('/api/')) return serveStatic(pathname, res);

    if (pathname.startsWith('/api/agent/')) return agentRoutes.protocol(req, res, url);

    const m = /^\/api\/repos\/([^/]+)\/(.+)$/.exec(pathname);
    const agentReview = url.searchParams.get('review');
    // An agent review's own data needs that review's reviewer token instead, which its routes check.
    const reviewRoute = !!m && agentReview !== null && !KEYED_RESOURCES.has(m[2]);
    // The browser's EventSource cannot send a header, so the event stream takes the key from its address.
    if (!reviewRoute) requireKey(req, m?.[2] === 'events' ? url.searchParams.get('key') ?? undefined : undefined);

    if (await workspaceRoutes(req, res, url)) return;

    if (pathname === '/api/repos/pick' && method === 'POST') {
      if (!pickFolder) throw new HttpError(501, 'Folder picker is only supported on macOS', 'not_implemented');
      let picked: string | null;
      try {
        picked = await pickFolder();
      } catch (error) {
        throw new HttpError(500, error instanceof Error ? error.message : String(error), 'picker_error');
      }
      return send(res, 200, { path: picked });
    }

    if (pathname === '/api/repos') {
      if (method === 'GET') return send(res, 200, registry.list());
      if (method === 'POST') {
        const { path } = await readBody(req);
        if (typeof path !== 'string' || !path) throw new HttpError(400, 'A repository path is required');
        return send(res, 200, { id: await registry.register(path) });
      }
    }

    const listed = /^\/api\/repos\/([^/]+)$/.exec(pathname);
    if (listed && method === 'DELETE') {
      if (!registry.remove(listed[1])) throw new HttpError(404, `Unknown repo "${listed[1]}"`, 'not_found');
      return send(res, 200, { ok: true });
    }

    if (!m) throw new HttpError(404, 'Not found', 'not_found');
    const repo = registry.get(m[1]);
    if (!repo) throw new HttpError(404, `Unknown repo "${m[1]}"`, 'not_found');
    const rest = m[2];

    if (rest === 'events' && method === 'GET') return subscribe(repo, res);
    if (rest === 'branches' && method === 'GET') return send(res, 200, await reviews.listBranches(repo.path));
    if (rest === 'file' && method === 'GET') {
      const path = url.searchParams.get('path');
      if (!path) throw new HttpError(400, 'A file path is required');
      const ref = url.searchParams.get('ref') ?? undefined;
      return send(res, 200, await reviews.readFileLines(repo.path, path, ref));
    }

    if (agentReview !== null) return agentRoutes.review(req, res, repo.id, rest, agentReview);

    const query = queryFor(url);
    if (rest === 'diff' && method === 'GET') return send(res, 200, await reviews.readReview(repo.path, query));
    if (rest === 'commits' && method === 'GET') return send(res, 200, await reviews.listCommits(repo.path, query));
    if (rest === 'image' && method === 'GET') {
      const { path, side } = imageOf(url.searchParams);
      return send(res, 200, await reviews.readImage(repo.path, query, path, side));
    }
    if (rest === 'since' && method === 'GET') return send(res, 200, await reviews.changesSince(repo.path, query));
    if (rest === 'looked-at' && method === 'POST') {
      await readBody(req);
      return send(res, 200, await reviews.markLookedAt(repo.path, query));
    }
    if (rest === 'agent-review' && method === 'POST') {
      // No token, like every classic route: this creates a new review and hands out credentials for it alone.
      await readBody(req);
      const source = await reviews.readComments(repo.path, query);
      const invited = await agentReviews.invite(repo.id, await checkoutRoot(repo.path), query, source);
      // The review exists either way; if marking fails, the comments stay open here, as before the invite.
      await reviews.changeComments(repo.path, query, invited.carried, { type: 'confirmCopy' }).catch(() => undefined);
      res.setHeader('cache-control', 'no-store');
      const { reviewId, reviewerToken, invitation } = invited;
      return send(res, 201, { reviewId, repoId: repo.id, reviewerToken, invitation });
    }
    if (rest === 'comments' && method === 'POST') {
      const input = decodeCommentInput(await readBody(req));
      if (!input) throw new HttpError(400, 'Invalid comment scope, text or location');
      return send(res, 200, await reviews.addComment(repo.path, query, input));
    }
    if (rest === 'comments/status' && method === 'POST') {
      const { ids, status } = await readBody(req);
      if (!Array.isArray(ids) || !ids.every(isNonemptyString) || !isCommentStatus(status))
        throw new HttpError(400, 'ids and a valid status are required');
      await reviews.changeComments(repo.path, query, ids, { type: statusActions[status] });
      return send(res, 200, { ok: true });
    }
    const comment = /^comments\/([^/]+)$/.exec(rest);
    if (comment && method === 'PATCH') {
      const { text, label } = await readBody(req);
      if (typeof text !== 'string') throw new HttpError(400, 'A comment edit needs text');
      if (label != null && !isCommentLabel(label)) throw new HttpError(400, 'Unknown comment label');
      const results = await reviews.changeComments(repo.path, query, [comment[1]], { type: 'edit', text, label });
      const result = results.get(comment[1]);
      return send(res, 200, result && 'comment' in result ? result.comment : null);
    }
    if (comment && method === 'DELETE') {
      await reviews.changeComments(repo.path, query, [comment[1]], { type: 'delete' });
      return send(res, 200, { ok: true });
    }
    if (rest === 'viewed' && method === 'POST') {
      const { path, hash } = await readBody(req);
      if (!isNonemptyString(path) || (hash != null && !isNonemptyString(hash)))
        throw new HttpError(400, 'A path and a valid hash are required');
      await reviews.setViewed(repo.path, query, path, hash ?? null);
      return send(res, 200, { ok: true });
    }
    throw new HttpError(404, 'Not found', 'not_found');
  }

  const server = http.createServer((req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    handle(req, res).catch((e: unknown) => {
      if (res.destroyed) return;
      if (res.headersSent) return res.end();
      const error = e instanceof Error ? e.message : String(e);
      const reply = (status: number, code: string) => send(res, status, { error, code } satisfies ReviewErrorResponse);
      if (e instanceof AgentReviewError) {
        const statuses = { invalid: 400, forbidden: 403, missing: 404, conflict: 409 };
        return reply(statuses[e.kind], `agent_review_${e.kind}`);
      }
      if (e instanceof AgentStorageError) return reply(500, 'agent_review_storage_invalid');
      if (e instanceof HttpError) return reply(e.status, e.code);
      if (e instanceof ReviewStorageError) return reply(e.code === 'review_unsupported_version' ? 409 : 500, e.code);
      if (e instanceof ReviewerError) return reply(400, 'git_error');
      return reply(500, 'internal_error');
    });
  });

  let closing: Promise<void> | undefined;
  return {
    server,
    registerRepo: (path: string) => registry.register(path),
    start: (port = 0) =>
      new Promise<number>((ok, fail) => {
        server.once('error', fail);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', fail);
          ok((server.address() as AddressInfo).port);
        });
      }),
    close: () => closing ??= (async () => {
      const closed = new Promise<void>((ok) => server.close(() => ok()));
      server.closeAllConnections();
      await subscriptions.closeAll();
      await closed;
    })(),
  };
}
