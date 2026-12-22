import type { IncomingMessage, ServerResponse } from 'node:http';
import type { createAgentReviews } from '../../../application/agent-review';
import { exportMarkdown, type createHistory } from '../../../application/history';
import type { Preferences, RepositoryRegistry } from '../../../application/review-model';
import { isNonemptyString } from '../../../contracts/review-value';
import type { Presence } from './presence';

type Dependencies = {
  registry: RepositoryRegistry;
  agentReviews: ReturnType<typeof createAgentReviews>;
  history: ReturnType<typeof createHistory>;
  preferences: { read: () => Preferences; write: (preferences: Preferences) => Preferences };
  presence: Presence;
  readBody: (request: IncomingMessage) => Promise<Record<string, unknown>>;
  send: (response: ServerResponse, status: number, value: unknown) => void;
  invalid: (message: string, status?: number, code?: string) => Error;
};

/** What the page shows beyond one review: everything there is to review, the history and the user's preferences.
 *  Every route here needs the server's key, which the caller has checked. */
export function createWorkspaceRoutes({ registry, agentReviews, history, preferences, presence, readBody, send, invalid }: Dependencies) {
  /** Answers the request and resolves true, or false when the path is not one of these. */
  return async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => {
    const { method } = request;
    const { pathname, searchParams } = url;

    if (pathname === '/api/workspace' && method === 'GET') {
      // A page that shows new reviews itself says who it is, so a joining agent does not open another tab.
      const page = searchParams.get('page');
      if (page) presence.seen(page);
      send(response, 200, { repos: registry.list(), reviews: await agentReviews.listings() });
      return true;
    }
    if (pathname === '/api/workspace/leave' && method === 'POST') {
      const { page } = await readBody(request);
      if (isNonemptyString(page)) presence.left(page);
      send(response, 200, { ok: true });
      return true;
    }
    const opened = /^\/api\/workspace\/reviews\/([^/]+)\/open$/.exec(pathname);
    if (opened && method === 'POST') {
      await readBody(request);
      response.setHeader('cache-control', 'no-store');
      send(response, 200, { reviewId: opened[1], ...await agentReviews.openAsOwner(opened[1]) });
      return true;
    }
    if (pathname === '/api/preferences' && method === 'GET') {
      send(response, 200, preferences.read());
      return true;
    }
    if (pathname === '/api/preferences' && method === 'PUT') {
      const { agentNotes } = await readBody(request);
      if (typeof agentNotes !== 'boolean') throw invalid('agentNotes must be true or false');
      send(response, 200, preferences.write({ agentNotes }));
      return true;
    }
    if (pathname === '/api/history' && method === 'GET') {
      send(response, 200, await history.list(searchParams.get('search') ?? ''));
      return true;
    }
    const exported = /^\/api\/history\/(classic|agent)\/([^/]+)$/.exec(pathname);
    if (exported && method === 'GET') {
      const review = await history.read(exported[1] as 'classic' | 'agent', exported[2]);
      if (!review) throw invalid('Unknown review', 404, 'not_found');
      send(response, 200, { review, markdown: exportMarkdown(review) });
      return true;
    }
    return false;
  };
}
