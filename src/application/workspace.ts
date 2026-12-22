import type { ReviewListing } from './agent-review';
import type { HistoryEntry, ReviewExport } from './history';
import type { Preferences, RepoInfo } from './review-model';
import { message } from './session-state';

export type { ReviewListing } from './agent-review';
export type { HistoryEntry } from './history';

/** What the page asks the server beyond the review it shows. */
export type WorkspaceClient = {
  /** Every repository and agent review. `page` names a page that shows new reviews itself. */
  workspace: (page?: string) => Promise<{ repos: RepoInfo[]; reviews: ReviewListing[] }>;
  /** The page is closing, or no longer shows new reviews. */
  leave: (page: string) => Promise<unknown>;
  /** A reviewer link for an agent review, for the user's own page. */
  openReview: (id: string) => Promise<{ reviewId: string; repoId: string; reviewerToken: string }>;
  removeRepo: (id: string) => Promise<unknown>;
  history: (search: string) => Promise<HistoryEntry[]>;
  exportReview: (kind: HistoryEntry['kind'], id: string) => Promise<{ review: ReviewExport; markdown: string }>;
  preferences: () => Promise<Preferences>;
  savePreferences: (preferences: Preferences) => Promise<Preferences>;
};

/** Something happened in a review other than the one on screen. */
export type WorkspaceNotice = { kind: 'joined' | 'answered'; review: ReviewListing };
export type WorkspaceState = { repos: RepoInfo[] | null; reviews: ReviewListing[]; notices: WorkspaceNotice[] };

/** What a review waits for, in the words of the review list. */
export function reviewState(review: ReviewListing): string {
  if (review.closed) return 'closed';
  if (review.awaitingAgent) return 'no agent yet';
  if (review.activeBatchId) return 'agent working';
  return 'your turn';
}

/** Everything there is to review, kept up to date, so that one tab serves every repository and agent review. */
export function createWorkspace(client: WorkspaceClient, { page, pollMs = 3000 }: { page: string; pollMs?: number }) {
  let state: WorkspaceState = { repos: null, reviews: [], notices: [] };
  let current: string | null = null;
  let adopts = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let sequence = 0;
  const listeners = new Set<() => void>();
  const publish = (patch: Partial<WorkspaceState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };

  const refresh = async (): Promise<void> => {
    const seq = ++sequence;
    let next: Awaited<ReturnType<WorkspaceClient['workspace']>>;
    try {
      next = await (adopts ? client.workspace(page) : client.workspace());
    } catch {
      return; // The session shows that the server is gone; the next look may work.
    }
    if (seq !== sequence) return;
    const before = new Map(state.reviews.map((review) => [review.reviewId, review]));
    const fresh: WorkspaceNotice[] = [];
    // The first look only learns what is there: nothing in it is news.
    for (const review of state.repos === null ? [] : next.reviews) {
      const known = before.get(review.reviewId);
      if (review.closed || review.reviewId === current) continue;
      if (!known && !review.awaitingAgent && adopts) fresh.push({ kind: 'joined', review });
      else if (known?.activeBatchId && !review.activeBatchId) fresh.push({ kind: 'answered', review });
    }
    const open = new Map(next.reviews.filter((review) => !review.closed).map((review) => [review.reviewId, review]));
    const replaced = new Set(fresh.map((notice) => notice.review.reviewId));
    const kept = state.notices
      .filter(({ review }) => open.has(review.reviewId) && !replaced.has(review.reviewId))
      .map((notice) => ({ ...notice, review: open.get(notice.review.reviewId)! }));
    publish({ repos: next.repos, reviews: next.reviews, notices: [...kept, ...fresh] });
  };
  const dismiss = (reviewId: string) => {
    if (state.notices.some(({ review }) => review.reviewId === reviewId)) {
      publish({ notices: state.notices.filter(({ review }) => review.reviewId !== reviewId) });
    }
  };

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    refresh,
    dismiss,
    start() {
      timer ??= setInterval(() => void refresh(), pollMs);
      void refresh();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
      sequence++;
      if (adopts) void client.leave(page).catch(() => undefined);
    },
    /** Whether new agent reviews are shown here instead of in a tab of their own. */
    adopt(on: boolean) {
      if (adopts === on) return;
      adopts = on;
      if (on) void refresh();
      else void client.leave(page).catch(() => undefined);
    },
    /** The agent review on screen, whose news the review shows itself. */
    show(reviewId: string | null) {
      current = reviewId;
      if (reviewId) dismiss(reviewId);
    },
    /** Resolves an error message, or null once the repository is forgotten. Its reviews stay stored. */
    async removeRepo(id: string): Promise<string | null> {
      try {
        await client.removeRepo(id);
      } catch (error) {
        return message(error);
      }
      await refresh();
      return null;
    },
    openReview: client.openReview,
    history: client.history,
    exportReview: client.exportReview,
    preferences: client.preferences,
    savePreferences: client.savePreferences,
  };
}
export type Workspace = ReturnType<typeof createWorkspace>;
