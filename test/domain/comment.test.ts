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

  it('goes up to the first comment, and ends when the thread turns on itself', () => {
    const at = (id: string, parentId?: string) => ({ ...comment('open'), id, text: id, parentId });
    const [root, middle, leaf] = [at('root'), at('middle', 'root'), at('leaf', 'middle')];
    expect(threadBefore(leaf, [leaf, middle, root]).map((entry) => entry.text)).toEqual(['root', 'middle']);
    expect(threadBefore(root, [root])).toEqual([]);
    expect(threadBefore(at('leaf', 'gone'), [root])).toEqual([]);
    const [a, b, c] = [at('a', 'b'), at('b', 'c'), at('c', 'b')];
    expect(threadBefore(a, [a, b, c]).map((entry) => entry.text)).toEqual(['c', 'b']);
    expect(threadBefore(at('b', 'c'), [b, c]).map((entry) => entry.text)).toEqual(['c']);
  });

  it('answers only a comment that was sent', () => {
    for (const status of ['open', 'answered', 'resolved'] as const) expect(applyCommentCommand(comment(status), { type: 'answer' }).kind).toBe('unchanged');
    expect(applyCommentCommand(comment('sent'), { type: 'answer' })).toMatchObject({ kind: 'updated', comment: { status: 'answered' } });
  });

  it('sets, keeps and removes a label with an edit', () => {
    const labelled = { ...comment('open'), text: 't', label: 'nit' as const };
    const edit = (label?: 'blocking' | 'nit' | null, text = 't') => applyCommentCommand(labelled, { type: 'edit', text, label });
    expect(edit()).toEqual({ kind: 'unchanged', comment: labelled });
    expect(edit('nit').kind).toBe('unchanged');
    expect(edit('blocking')).toMatchObject({ kind: 'updated', comment: { label: 'blocking' } });
    expect(edit(undefined, 'u')).toMatchObject({ kind: 'updated', comment: { text: 'u', label: 'nit' } });
    expect(edit(null)).toEqual({ kind: 'updated', comment: { ...comment('open'), text: 't' } });
  });
});
