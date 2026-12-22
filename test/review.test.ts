import { describe, expect, it, vi } from 'vitest';
import { createReviewUseCases, type ReviewData, type ReviewGit, type ReviewKey, type ReviewStorage } from '../src/application/review';
import type { Anchor, FileDiff } from '../src/domain/types';

const file: FileDiff = {
  path: 'a.txt', status: 'modified', hash: 'current', added: 1, removed: 0, collapsedByDefault: false,
  hunks: [{ header: '@@', lines: [{ kind: 'add', newNo: 3, text: 'two' }] }],
};
const changedFile = { ...file, path: 'changed.txt', hash: 'new-hash' };
const branchQuery = { mode: 'branch', base: 'main' } as const;
const workingQuery = { mode: 'uncommitted' } as const;
const repo = '/memory';
const initial = (viewed: Record<string, string> = {}): ReviewData => ({ comments: [], viewed });

function setup(data = initial()) {
  const files = new Map<string, ReviewData>();
  const database = (repo: string, key: ReviewKey) => JSON.stringify([repo, key]);
  const git = {
    currentBranch: vi.fn().mockResolvedValue('feature'),
    readDiff: vi.fn().mockResolvedValue([file, changedFile]),
    readFile: vi.fn().mockResolvedValue(['one', 'two']),
    listBranches: vi.fn().mockResolvedValue({ local: ['main'], remote: [], defaultBase: 'main' }),
    listCommits: vi.fn().mockResolvedValue([]),
    readImage: vi.fn().mockResolvedValue(null),
  } satisfies ReviewGit;
  const writes = vi.fn();
  const storage: ReviewStorage = {
    async update(repo, key, change) {
      const id = database(repo, key);
      const before = files.get(id) ?? data;
      const { review, result } = change(before);
      if (before !== review) {
        writes(key, review);
        files.set(id, review);
      }
      return await Promise.resolve(result);
    },
  };
  let id = 0;
  const checkpoints = { markedAt: vi.fn(async () => null), mark: vi.fn(async () => undefined), since: vi.fn(async () => null) };
  return { git, writes, checkpoints, review: createReviewUseCases(git, storage, () => ({ id: String(++id), createdAt: '2026-01-01' }), checkpoints) };
}

describe('review use cases with in-memory ports', () => {
  it('reads branch data, projects moved anchors and writes only stale view marks', async () => {
    const { git, review, writes } = setup(initial({ 'a.txt': 'current', 'changed.txt': 'old-hash', 'gone.txt': 'previous' }));
    const anchor: Anchor = { path: 'a.txt', side: 'new', startLine: 1, endLine: 1, code: ['two'] };
    const comment = await review.addComment(repo, branchQuery, { scope: 'line', text: 'review', anchor });
    writes.mockClear();

    expect(await review.readReview(repo, branchQuery)).toEqual({
      files: [file, changedFile], branch: 'feature', viewed: { 'a.txt': 'current' }, lookedAt: null,
      comments: [{ ...comment, anchor: { ...anchor, startLine: 3, endLine: 3 } }],
    });
    expect(git.readDiff).toHaveBeenCalledWith(repo, branchQuery);
    expect(writes).toHaveBeenCalledExactlyOnceWith(
      { ...branchQuery, branch: 'feature' },
      { comments: [comment], viewed: { 'a.txt': 'current' } },
    );
    writes.mockClear();
    await review.readReview(repo, branchQuery);
    expect(writes).not.toHaveBeenCalled();
    expect((await review.readReview(repo, workingQuery)).comments).toEqual([]);
  });

  it('reads the stored comments and viewed ticks of a query without reading the diff or writing', async () => {
    const { git, review, writes } = setup(initial({ 'a.txt': 'old' }));
    const comment = await review.addComment(repo, branchQuery, { scope: 'overall', text: 'carry me' });
    writes.mockClear();
    git.readDiff.mockClear();
    expect(await review.readComments(repo, branchQuery)).toEqual({ comments: [comment], viewed: { 'a.txt': 'old' } });
    expect(await review.readComments(repo, workingQuery)).toEqual({ comments: [], viewed: { 'a.txt': 'old' } });
    git.currentBranch.mockResolvedValue('other');
    expect(await review.readComments(repo, branchQuery)).toEqual({ comments: [], viewed: { 'a.txt': 'old' } });
    expect(git.readDiff).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
  });

  it('reads a working-tree file through the Git port', async () => {
    const { git, review } = setup();
    expect(await review.readFileLines(repo, 'src/a.ts')).toEqual({ lines: ['one', 'two'] });
    expect(git.readFile).toHaveBeenCalledWith(repo, 'src/a.ts');
  });

  it('saves edits, applies batched status changes and reports missing IDs', async () => {
    const { review, writes } = setup();
    const a = await review.addComment(repo, workingQuery, { scope: 'overall', text: 'original' });
    const b = await review.addComment(repo, workingQuery, { scope: 'file', path: 'a.txt', text: 'file' });
    expect(a).toMatchObject({ status: 'open', outdated: false });
    expect(b.id).not.toBe(a.id);
    await review.changeComments(repo, workingQuery, [a.id], { type: 'edit', text: 'edited' });
    const ids = [a.id, b.id, b.id, 'missing'];
    const result = await review.changeComments(repo, workingQuery, ids, { type: 'confirmCopy' });
    expect([...result.keys()]).toEqual([a.id, b.id, 'missing']);
    expect(result.get(a.id)).toMatchObject({ kind: 'updated', comment: { status: 'sent', text: 'edited' } });
    expect(result.get('missing')).toEqual({ kind: 'missing' });
    writes.mockClear();
    await review.changeComments(repo, workingQuery, ids, { type: 'confirmCopy' });
    expect(writes).not.toHaveBeenCalled();
    expect((await review.changeComments(repo, workingQuery, [b.id], { type: 'delete' })).get(b.id)).toEqual({ kind: 'deleted' });
    expect((await review.readReview(repo, workingQuery)).comments).toMatchObject([{ id: a.id, status: 'sent', text: 'edited' }]);
  });

  it('sets and removes path keys as data, skips unchanged marks and delegates branch listing', async () => {
    const { review, git, writes } = setup();
    const path = '__proto__';
    await review.setViewed(repo, workingQuery, path, 'hash');
    await review.setViewed(repo, workingQuery, path, 'hash');
    expect(writes).toHaveBeenCalledExactlyOnceWith(workingQuery, {
      comments: [], viewed: { [path]: 'hash' },
    });
    await review.setViewed(repo, workingQuery, path, null);
    expect(writes).toHaveBeenLastCalledWith(workingQuery, initial());
    expect(await review.listBranches(repo)).toMatchObject({ defaultBase: 'main' });
    expect(git.listBranches).toHaveBeenCalledWith(repo);
  });
});
