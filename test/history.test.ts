import { expect, it } from 'vitest';
import { createHistory, exportMarkdown, type StoredReview } from '../src/application/history';
import type { ReviewSession } from '../src/domain/agent-review';
import type { Comment } from '../src/domain/types';

const comment = (id: string, patch: Partial<Comment> = {}): Comment =>
  ({ id, scope: 'overall', text: `Text ${id}`, status: 'open', outdated: false, createdAt: '2026-01-02T00:00:00.000Z', ...patch });
const anchor = { path: 'src/a.ts', side: 'new' as const, startLine: 3, endLine: 3, code: ['x'] };
const classic: StoredReview = {
  id: 'c1', repo: '/work/shop', key: { mode: 'branch', base: 'main', branch: 'topic' }, updatedAt: '2026-01-05T00:00:00.000Z',
  comments: [
    comment('one', { scope: 'line', anchor, label: 'nit', text: `${'filler '.repeat(20)}needle\nin a ${'haystack '.repeat(20)}` }),
    comment('two', { scope: 'line', anchor: { ...anchor, side: 'old', endLine: 5 }, status: 'resolved' }), comment('three', { scope: 'file', path: 'b.ts' }),
  ],
};
const agent = {
  id: 'a1', repoPath: '/work/api', target: { mode: 'uncommitted' }, closure: { by: 'reviewer', verdict: 'approved-commit', note: null, at: '2026-01-09T00:00:00.000Z' },
  revisions: [{ id: 'r1', branch: 'dev', capturedAt: '2026-01-01T00:00:00.000Z' }, { id: 'r2', branch: 'dev', capturedAt: '2026-01-03T00:00:00.000Z' }],
  comments: [comment('p', { text: 'Why?' }), comment('q', { parentId: 'p', text: 'And this?' })],
  replies: [{ id: 'x', batchId: 'b', revisionId: 'r2', author: 'agent', commentId: 'p', text: 'Because.', outcome: 'question' }],
  batches: [{ id: 'b', revisionId: 'r1', comments: [], submission: { revisionId: 'r2', replies: [], summary: 'Explained it.', checks: [{ name: 'tests', status: 'passed' }] } }],
} as unknown as ReviewSession;
const history = createHistory({ classic: async () => [classic], agent: async () => [agent] });

it('lists both kinds of review, the last touched first', async () => {
  const entries = await history.list();
  expect(entries.map(({ kind, id, branch, comments, unresolved, closed, verdict, updatedAt }) => [kind, id, branch, comments, unresolved, closed, verdict, updatedAt])).toEqual([
    ['agent', 'a1', 'dev', 2, 2, true, 'approved-commit', '2026-01-09T00:00:00.000Z'],
    ['classic', 'c1', 'topic', 3, 2, false, null, '2026-01-05T00:00:00.000Z'],
  ]);
  expect(entries[0]).not.toHaveProperty('discussion');
  expect(entries[1].target).toEqual({ mode: 'branch', base: 'main' });
});

it('finds reviews in which every word occurs, and shows where', async () => {
  const [found, ...others] = await history.list('  NEEDLE shop ');
  expect(others).toEqual([]);
  expect(found.match).toMatch(/^….*needle in a haystack.*…$/);
  expect((await history.list('explained')).map((entry) => entry.match)).toEqual(['Explained it.']);
  expect((await history.list('because')).map((entry) => entry.id)).toEqual(['a1']);
  expect((await history.list('api')).map((entry) => entry.match)).toEqual([null]);
  expect(await history.list('needle because')).toEqual([]);
});

it('writes a review as Markdown, with threads under their file', async () => {
  const text = exportMarkdown((await history.read('agent', 'a1'))!);
  expect(text).toContain('# Review of api: ');
  expect(text).toContain('- State: Approved, commit asked for');
  expect(text).toContain('## Round 1\n\nExplained it.\n\nChecks: tests: passed');
  expect(text).toContain('## General\n\n- **Reviewer** (open):\n\n  Why?\n\n  - **Agent** (question):\n\n    Because.\n\n  - **Reviewer**:\n\n    And this?');
  const other = exportMarkdown((await history.read('classic', 'c1'))!);
  expect(other).toContain('- State: Open');
  expect(other).toContain('## src/a.ts\n\n- **Reviewer** line 3 (nit, open):');
  expect(other).toContain('- **Reviewer** lines 3-5 (old) (resolved):');
  expect(other).toContain('## b.ts');
  expect(await history.read('classic', 'a1')).toBeUndefined();
  const closed = createHistory({ classic: async () => [], agent: async () => [{ ...agent, closure: { by: 'agent', verdict: null, note: null, at: null } }] });
  expect(exportMarkdown((await closed.read('agent', 'a1'))!)).toContain('- State: Closed');
});
