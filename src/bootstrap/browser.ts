import { api, subscribe } from '../adapters/out/http/api';
import { createAgentClient } from '../adapters/out/http/agent-client';
import { createSession } from '../application/session';
import type { Query } from '../application/review-model';
import type { SessionClient } from '../application/review-client';

type SavedView = { repoId?: string; mode?: 'uncommitted' | 'branch'; base?: string };

/** Assemble one browser session and exchange URL capabilities for tab-local storage. */
export function createBrowserSession() {
  const base: SessionClient = { ...api, subscribe };
  let saved: SavedView = {};
  try {
    const value: unknown = JSON.parse(localStorage.getItem('reviewer.view') ?? '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const candidate = value as Record<string, unknown>;
      saved = {
        repoId: typeof candidate.repoId === 'string' ? candidate.repoId : undefined,
        mode: candidate.mode === 'branch' || candidate.mode === 'uncommitted' ? candidate.mode : undefined,
        base: typeof candidate.base === 'string' ? candidate.base : undefined,
      };
    }
  } catch { /* unavailable or malformed */ }
  const params = new URLSearchParams(location.search);
  const reviewId = params.get('review');
  const preferred = params.get('repo') ?? (reviewId ? undefined : saved.repoId);
  if (!reviewId) {
    const sameRepo = !preferred || preferred === saved.repoId;
    const query: Query = {
      mode: saved.mode ?? 'uncommitted',
      ...(sameRepo && saved.base ? { base: saved.base } : {}),
    };
    return createSession(base, { preferred, query });
  }
  const key = `reviewer.agent.${reviewId}`;
  const token = new URLSearchParams(location.hash.slice(1)).get('reviewer');
  if (token) {
    try { sessionStorage.setItem(key, token); } catch { /* unavailable */ }
    history.replaceState(null, '', `${location.pathname}${location.search}`);
  }
  let stored = '';
  try { stored = sessionStorage.getItem(key) ?? ''; } catch { /* unavailable */ }
  const capability = token ?? stored;
  if (!capability) return createSession(base, { bindingMissing: true, reviewId });
  const agent = createAgentClient(reviewId, capability, base);
  // The review's target decides the range, so the session reads it from the review rather than from a query.
  return createSession(agent.client, { agent, reviewId, preferred });
}
