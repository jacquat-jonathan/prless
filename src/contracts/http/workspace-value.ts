import type { ReviewListing } from '../../application/agent-review';
import type { HistoryEntry, ReviewExport } from '../../application/history';
import type { Preferences, RepoInfo } from '../../application/review-model';
import { isNonemptyString, isRecord } from '../review-value';
import { isAgentId, isAgentSummary, isTarget } from './agent-value';
import { isRepos } from './review-response';

const VERDICTS: readonly unknown[] = [null, 'approved', 'approved-commit', 'dismissed'];

function isListing(value: unknown): value is ReviewListing {
  return isRecord(value) && isAgentSummary(value) && typeof value.awaitingAgent === 'boolean' && typeof value.agentConnected === 'boolean'
    && VERDICTS.includes(value.verdict);
}

export function isWorkspace(value: unknown): value is { repos: RepoInfo[]; reviews: ReviewListing[] } {
  return isRecord(value) && isRepos(value.repos) && Array.isArray(value.reviews) && value.reviews.every(isListing);
}

export function isOpenedReview(value: unknown): value is { reviewId: string; repoId: string; reviewerToken: string } {
  return isRecord(value) && isAgentId(value.reviewId) && isNonemptyString(value.repoId) && isNonemptyString(value.reviewerToken);
}

export function isPreferences(value: unknown): value is Preferences {
  return isRecord(value) && typeof value.agentNotes === 'boolean';
}

function isEntry(value: unknown): value is HistoryEntry {
  return isRecord(value) && (value.kind === 'classic' || value.kind === 'agent')
    && [value.id, value.repoPath, value.title, value.updatedAt].every(isNonemptyString)
    && isTarget(value.target) && (value.branch === null || typeof value.branch === 'string')
    && Number.isSafeInteger(value.comments) && Number.isSafeInteger(value.unresolved) && typeof value.closed === 'boolean'
    && VERDICTS.includes(value.verdict) && (value.match === null || typeof value.match === 'string');
}

export function isHistory(value: unknown): value is HistoryEntry[] {
  return Array.isArray(value) && value.every(isEntry);
}

export function isExport(value: unknown): value is { review: ReviewExport; markdown: string } {
  return isRecord(value) && typeof value.markdown === 'string' && isEntry(value.review) && isRecord((value.review as Record<string, unknown>).discussion);
}
