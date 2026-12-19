import type { Comment, CommentStatus, ReplyOutcome } from './types';

export type CommentInput = Pick<Comment, 'scope' | 'text' | 'anchor' | 'path' | 'parentId'>;

const statusTransitions = {
  open: { confirmCopy: 'sent', resolve: 'resolved', reopen: 'open' },
  sent: { confirmCopy: 'sent', resolve: 'resolved', reopen: 'open' },
  answered: { confirmCopy: 'answered', resolve: 'resolved', reopen: 'open' },
  resolved: { confirmCopy: 'resolved', resolve: 'resolved', reopen: 'open' },
} satisfies Record<CommentStatus, Record<string, CommentStatus>>;

export type CommentStatusAction = keyof (typeof statusTransitions)['open'];
export type CommentCommand =
  | { type: CommentStatusAction }
  | { type: 'edit'; text: string }
  | { type: 'delete' }
  | { type: 'answer' };

export type CommentResult =
  | { kind: 'updated' | 'unchanged'; comment: Comment }
  | { kind: 'deleted' | 'missing' };

export function createComment(input: CommentInput, identity: Pick<Comment, 'id' | 'createdAt'>): Comment {
  return { ...input, ...identity, status: 'open', outdated: false };
}

/** An agent entry carries the outcome its answer was given with, when it had one. */
export type ThreadEntry = { author: 'reviewer' | 'agent'; text: string; outcome?: ReplyOutcome };

/** What came before a reply in its thread, oldest first: each earlier comment, then the agent's answers to it. */
export function threadBefore(
  comment: Comment,
  comments: Comment[],
  answers: { commentId: string; text: string; outcome?: ReplyOutcome }[] = [],
): ThreadEntry[] {
  const byId = new Map(comments.map((c) => [c.id, c]));
  const chain: Comment[] = [];
  const seen = new Set([comment.id]);
  for (let parent = comment.parentId ? byId.get(comment.parentId) : undefined; parent && !seen.has(parent.id);
    parent = parent.parentId ? byId.get(parent.parentId) : undefined) {
    seen.add(parent.id);
    chain.unshift(parent);
  }
  return chain.flatMap((c) => [
    { author: 'reviewer' as const, text: c.text },
    ...answers.filter((a) => a.commentId === c.id)
      .map((a) => ({ author: 'agent' as const, text: a.text, ...(a.outcome ? { outcome: a.outcome } : {}) })),
  ]);
}

export function changesCommentStatus(status: CommentStatus, action: CommentStatusAction): boolean {
  return statusTransitions[status][action] !== status;
}

export function applyCommentCommand(comment: Comment | undefined, command: CommentCommand): CommentResult {
  if (!comment) return { kind: 'missing' };
  if (command.type === 'delete') return { kind: 'deleted' };

  if (command.type === 'edit') {
    return command.text === comment.text
      ? { kind: 'unchanged', comment }
      : { kind: 'updated', comment: { ...comment, text: command.text } };
  }

  const status = command.type === 'answer'
    ? (comment.status === 'sent' ? 'answered' : comment.status)
    : statusTransitions[comment.status][command.type];
  return status === comment.status
    ? { kind: 'unchanged', comment }
    : { kind: 'updated', comment: { ...comment, status } };
}
