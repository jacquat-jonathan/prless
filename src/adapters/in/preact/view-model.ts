import { commentsForPrompt } from '../../../domain/prompt';
import { visibleComments } from './comment-visibility';
import { goneComments } from '../../../application/placement';
import type { Session } from '../../../application/session';

/** The last folder of a path, on any system. */
export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** Presentation projections and commands derived from one session snapshot. */
export function reviewViewModel(session: Session, showResolved: boolean) {
  const state = session.getState();
  const all = state.data?.comments ?? [];
  const comments = visibleComments(all, showResolved);
  const open = commentsForPrompt(all);
  const repo = state.repos.find((r) => r.id === state.repoId);
  return {
    ...state,
    comments,
    open,
    repo,
    overall: comments.filter((c) => c.scope === 'overall'),
    gone: state.data ? goneComments(state.data.files, comments) : [],
  };
}
