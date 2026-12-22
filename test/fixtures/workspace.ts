import { vi } from 'vitest';
import type { HistoryEntry, ReviewListing, WorkspaceClient } from '../../src/application/workspace';
import type { RepoInfo } from '../../src/application/review-model';

export const listing = (reviewId: string, patch: Partial<ReviewListing> = {}): ReviewListing => ({
  reviewId, repoId: `repo-${reviewId}`, repoPath: `/work/${reviewId}`, target: { mode: 'uncommitted' }, branch: 'main', closed: false,
  activeBatchId: null, openComments: 0, rounds: 0, awaitingAgent: false, agentConnected: true, verdict: null, ...patch,
} as ReviewListing);

export const entry = (id: string, patch: Partial<HistoryEntry> = {}): HistoryEntry => ({
  kind: 'classic', id, repoPath: `/work/${id}`, target: { mode: 'branch', base: 'main' }, title: `topic vs main ${id}`, branch: 'topic',
  updatedAt: '2026-01-05T00:00:00.000Z', comments: 1, unresolved: 1, closed: false, verdict: null, match: null, ...patch,
});

export function workspaceClient(reviews: ReviewListing[] = [], repos: RepoInfo[] = []) {
  return {
    workspace: vi.fn<WorkspaceClient['workspace']>(async () => ({ repos, reviews })),
    leave: vi.fn<WorkspaceClient['leave']>(async () => ({ ok: true })),
    openReview: vi.fn<WorkspaceClient['openReview']>(async (reviewId) => ({ reviewId, repoId: `repo-${reviewId}`, reviewerToken: `token-${reviewId}` })),
    removeRepo: vi.fn<WorkspaceClient['removeRepo']>(async () => ({ ok: true })),
    history: vi.fn<WorkspaceClient['history']>(async () => []),
    exportReview: vi.fn<WorkspaceClient['exportReview']>(async () => ({ review: { ...entry('x'), discussion: { comments: [], replies: [], rounds: [] } }, markdown: '# Review' })),
    preferences: vi.fn<WorkspaceClient['preferences']>(async () => ({ agentNotes: false })),
    savePreferences: vi.fn<WorkspaceClient['savePreferences']>(async (preferences) => preferences),
  };
}
