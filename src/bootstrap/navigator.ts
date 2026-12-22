import type { Navigator } from '../adapters/in/preact/Workspace';
import { workspaceApi } from '../adapters/out/http/api';
import type { Query } from '../application/review-model';
import type { DraftStore } from '../application/session';
import { createWorkspace } from '../application/workspace';
import { createBrowserSession, hasReviewerToken, saveView } from './browser';

const repoUrl = (repo?: string | null) => (repo ? `/?${new URLSearchParams({ repo })}` : '/');

/** Moves the tab between reviews without loading the page again. The browser's back and forward buttons work, and text
 *  that was not sent yet is kept for the review it belongs to. */
export function createNavigator(client = workspaceApi, pollMs?: number): Navigator {
  const drafts: DraftStore = new Map();
  const listeners = new Set<() => void>();
  const workspace = createWorkspace(client, { page: crypto.randomUUID(), pollMs });
  let id = 0;
  // One move at a time: an answer that comes after the reader went elsewhere is dropped.
  let moves = 0;
  const open = () => {
    const session = createBrowserSession({ navigate: go, drafts });
    workspace.show(new URLSearchParams(location.search).get('review'));
    return { id: ++id, session };
  };
  let shown: ReturnType<typeof open>;
  const showLocation = () => {
    moves++;
    shown = open();
    listeners.forEach((listener) => listener());
  };
  function go(url: string) {
    history.pushState(null, '', url);
    showLocation();
  }
  // The error belongs to the review on screen, as the action started there.
  const fail = (error: unknown) => shown.session.reportError(error instanceof Error ? error.message : String(error));

  const openReview = (reviewId: string, renew = false) => {
    const listed = workspace.getState().reviews.find((review) => review.reviewId === reviewId);
    if (!renew && listed && hasReviewerToken(reviewId)) {
      go(`/?${new URLSearchParams({ repo: listed.repoId, review: reviewId })}`);
      return;
    }
    const move = ++moves;
    client.openReview(reviewId).then(({ repoId, reviewerToken }) => {
      if (move === moves) go(`/?${new URLSearchParams({ repo: repoId, review: reviewId })}#${new URLSearchParams({ reviewer: reviewerToken })}`);
    }, fail);
  };
  const openRepo = (repoId: string, query?: Query) => {
    if (query) saveView(repoId, query);
    go(repoUrl(repoId));
  };
  shown = open();
  return {
    current: () => shown,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start() {
      const leave = () => workspace.stop();
      // A page brought back from the browser's cache goes on where it was.
      const back = (event: PageTransitionEvent) => {
        if (event.persisted) workspace.start();
      };
      window.addEventListener('popstate', showLocation);
      window.addEventListener('pagehide', leave);
      window.addEventListener('pageshow', back);
      workspace.start();
      return () => {
        window.removeEventListener('popstate', showLocation);
        window.removeEventListener('pagehide', leave);
        window.removeEventListener('pageshow', back);
        workspace.stop();
      };
    },
    hub: {
      workspace,
      openReview,
      openRepo,
      async openEntry(entry) {
        if (entry.kind === 'agent') return openReview(entry.id);
        const { session } = shown;
        const known = workspace.getState().repos?.find((repo) => repo.path === entry.repoPath);
        if (known) openRepo(known.id, entry.target);
        else if (await session.addRepo(entry.repoPath)) openRepo(session.getState().repoId!, entry.target);
      },
      async removeRepo(repoId) {
        const error = await workspace.removeRepo(repoId);
        if (!error && shown.session.getState().repoId === repoId && !shown.session.getState().agentMode) go('/');
        return error;
      },
    },
  };
}
