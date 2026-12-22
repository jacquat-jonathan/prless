import { useEffect, useState } from 'preact/hooks';
import type { Query } from '../../../application/review-model';
import type { HistoryEntry, Workspace, WorkspaceState } from '../../../application/workspace';

/** Everything else there is to review, and the ways to bring it into this tab. */
export type Hub = {
  workspace: Workspace;
  /** Shows an agent review here; `renew` gets a new link when this tab's own no longer works. */
  openReview: (reviewId: string, renew?: boolean) => void;
  openRepo: (repoId: string, query?: Query) => void;
  openEntry: (entry: HistoryEntry) => Promise<void>;
  /** Resolves an error message, or null once the repository is off the list. */
  removeRepo: (repoId: string) => Promise<string | null>;
};

const NOTHING: WorkspaceState = { repos: null, reviews: [], notices: [] };

/** Follows the workspace, and offers this tab for new agent reviews while the setting says so. */
export function useWorkspace(hub: Hub | undefined, adopt: boolean): WorkspaceState {
  const [, render] = useState(0);
  const workspace = hub?.workspace;
  useEffect(() => workspace?.subscribe(() => render((n) => n + 1)), [workspace]);
  useEffect(() => workspace?.adopt(adopt), [workspace, adopt]);
  return workspace?.getState() ?? NOTHING;
}
