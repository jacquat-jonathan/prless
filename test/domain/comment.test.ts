import { describe, expect, it } from 'vitest';
import { applyCommentCommand, changesCommentStatus, createComment, threadBefore, type CommentStatusAction } from '../../src/domain/comment';
import type { Comment, CommentStatus } from '../../src/domain/types';

const identity = { id: 'review-comment', createdAt: '2026-12-03T00:00:00.000Z' };
const input = {
  scope: 'line',
  text: 'Original text',
  anchor: { path: 'a.txt', side: 'new', startLine: 4, endLine: 5, code: ['one', 'two'] },
} as const satisfies Parameters<typeof createComment>[0];
const comment = (status: CommentStatus): Comment => ({ ...input, ...identity, status, outdated: true });
const statuses = ['open', 'sent', 'resolved'] as const;
const actions = ['confirmCopy', 'resolve', 'reopen'] as const;
const matrix: Record<CommentStatus, Record<CommentStatusAction, CommentStatus>> = {
  open: { confirmCopy: 'sent', resolve: 'resolved', reopen: 'open' },
  sent: { confirmCopy: 'sent', resolve: 'resolved', reopen: 'open' },
  answered: { confirmCopy: 'answered', resolve: 'resolved', reopen: 'open' },
  resolved: { confirmCopy: 'resolved', resolve: 'resolved', reopen: 'open' },
};

describe('comment commands', () => {
  it('creates an open comment with the new identity and original content', () => {
    expect(createComment(input, identity)).toEqual({ ...input, ...identity, status: 'open', outdated: false });
  });

  describe.each(statuses)('from %s', (status) => {
    it.each(actions)('%s preserves comment data and can be repeated', (action) => {
      const before = Object.freeze(comment(status));
      const nextStatus = matrix[status][action];
      const after = { ...before, status: nextStatus };
      expect(changesCommentStatus(status, action)).toBe(nextStatus !== status);
      expect(applyCommentCommand(before, { type: action })).toEqual({
        kind: nextStatus === status ? 'unchanged' : 'updated',
        comment: after,
      });
      expect(applyCommentCommand(after, { type: action })).toEqual({ kind: 'unchanged', comment: after });
    });

    it('edit changes only text and preserves the original anchor and status', () => {
      const before = Object.freeze(comment(status));
      const after = { ...before, text: 'Edited text' };
      expect(applyCommentCommand(before, { type: 'edit', text: after.text })).toEqual({ kind: 'updated', comment: after });
      expect(applyCommentCommand(after, { type: 'edit', text: after.text })).toEqual({ kind: 'unchanged', comment: after });
    });

    it('delete removes the comment', () => {
      expect(applyCommentCommand(comment(status), { type: 'delete' })).toEqual({ kind: 'deleted' });
    });
  });

  describe('missing comment', () => {
    it.each([...actions.map((type) => ({ type })), { type: 'edit', text: 'Edited text' } as const, { type: 'delete' } as const])(
      '$type reports absence',
      (command) => expect(applyCommentCommand(undefined, command)).toEqual({ kind: 'missing' }),
    );
  });
});

describe('threadBefore', () => {
  it('carries the outcome of each agent answer, and none when the answer has none', () => {
    const root = { ...comment('answered'), id: 'root', text: 'Rename it' };
    const reply = { ...comment('open'), id: 'reply', text: 'Thanks', parentId: 'root' };
    const thread = threadBefore(reply, [root, reply], [
      { commentId: 'root', text: 'Which name?', outcome: 'question' },
      { commentId: 'root', text: 'Renamed' },
      { commentId: 'other', text: 'Elsewhere', outcome: 'fixed' },
    ]);
    expect(thread).toStrictEqual([
      { author: 'reviewer', text: 'Rename it' },
      { author: 'agent', text: 'Which name?', outcome: 'question' },
      { author: 'agent', text: 'Renamed' },
    ]);
    expect(Object.keys(thread[2])).toEqual(['author', 'text']);
  });
});
