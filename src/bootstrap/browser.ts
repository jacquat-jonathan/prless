import { api, setServerKey, subscribe } from '../adapters/out/http/api';
import { createAgentClient } from '../adapters/out/http/agent-client';
import { createSession } from '../application/session';
import type { Query } from '../application/review-model';
import type { AgentInvitation, SessionClient } from '../application/review-client';

type SavedView = { repoId?: string; mode?: 'uncommitted' | 'branch'; base?: string };

/** The page of an agent review: its reviewer token and, from the tab that started it, its invitation ride in the
 *  fragment, which browsers never send to a server, and leave the address bar on load. */
function agentReviewUrl({ repoId, reviewId, reviewerToken, invitation }: AgentInvitation): string {
  return `/?${new URLSearchParams({ repo: repoId, review: reviewId })}#${new URLSearchParams({ reviewer: reviewerToken, invitation })}`;
}

const KEY = 'reviewer.key';

/** The server's key from the link, or the one an earlier link brought: it is kept for this origin, so a bookmarked page
 *  still opens. Returns whether the fragment held one, to be taken out of the address bar. */
function takeServerKey(fragment: URLSearchParams): boolean {
  const given = fragment.get('key');
  let kept: string | null = null;
  try {
    if (given) localStorage.setItem(KEY, given);
    kept = localStorage.getItem(KEY);
  } catch { /* unavailable */ }
  setServerKey(given ?? kept);
  return given !== null;
}

/** Assemble one browser session and exchange URL capabilities for tab-local storage. */
export function createBrowserSession({ navigate = (url: string) => location.assign(url) }: { navigate?: (url: string) => void } = {}) {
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
  const fragment = new URLSearchParams(location.hash.slice(1));
  const keyed = takeServerKey(fragment);
  const cleanAddress = () => history.replaceState(null, '', `${location.pathname}${location.search}`);
  const reviewId = params.get('review');
  const preferred = params.get('repo') ?? (reviewId ? undefined : saved.repoId);
  if (!reviewId) {
    if (keyed) cleanAddress();
    const sameRepo = !preferred || preferred === saved.repoId;
    const query: Query = {
      mode: saved.mode ?? 'uncommitted',
      ...(sameRepo && saved.base ? { base: saved.base } : {}),
    };
    return createSession(base, { preferred, query, enterAgentReview: (invited) => navigate(agentReviewUrl(invited)) });
  }
  const key = `reviewer.agent.${reviewId}`;
  const invitationKey = `reviewer.invitation.${reviewId}`;
  const token = fragment.get('reviewer');
  const offered = fragment.get('invitation');
  // Only an invitation to this review is kept; any other is dropped with the fragment.
  const invitation = offered?.startsWith(`${reviewId}.`) ? offered : null;
  try {
    if (token) sessionStorage.setItem(key, token);
    if (invitation) sessionStorage.setItem(invitationKey, invitation);
  } catch { /* unavailable */ }
  if (keyed || token !== null || offered !== null) cleanAddress();
  let stored = '';
  let storedInvitation = '';
  try {
    stored = sessionStorage.getItem(key) ?? '';
    storedInvitation = sessionStorage.getItem(invitationKey) ?? '';
  } catch { /* unavailable */ }
  const capability = token ?? stored;
  if (!capability) return createSession(base, { bindingMissing: true, reviewId });
  const agent = createAgentClient(reviewId, capability, base);
  // The review's target decides the range, so the session reads it from the review rather than from a query.
  return createSession(agent.client, {
    agent, reviewId, preferred, invitation: invitation ?? (storedInvitation || null),
    leaveAgentReview: (repoId) => navigate(repoId ? `/?${new URLSearchParams({ repo: repoId })}` : '/'),
  });
}
