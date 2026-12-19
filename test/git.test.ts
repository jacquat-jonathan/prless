import { describe, it, expect } from 'vitest';
import { stat, readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeTmpRepo } from './helpers/tmpRepo';
import { captureDiff, getRawDiff, listBranches, currentBranch, assertGitRepo, readWorkingFile, ReviewerError } from '../src/adapters/out/git/git';
import { symlink } from 'node:fs/promises';

describe('getRawDiff', () => {
  it('uncommitted diff includes modified and staged files', async () => {
    const r = await makeTmpRepo({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
    await r.write('a.txt', 'ONE\n');
    await r.write('b.txt', 'TWO\n');
    await r.git('add', 'b.txt');
    const d = await getRawDiff(r.dir, 'uncommitted');
    expect(d).toContain('+ONE');
    expect(d).toContain('+TWO');
  });

  it('untracked file shows as added', async () => {
    const r = await makeTmpRepo({ 'a.txt': 'one\n' });
    await r.write('new.txt', 'brand new\n');
    const d = await getRawDiff(r.dir, 'uncommitted');
    expect(d).toContain('new file mode');
    expect(d).toContain('+brand new');
  });

  it('repo with no commits treats files as added', async () => {
    const r = await makeTmpRepo({ 'a.txt': 'one\n' }, { commit: false });
    const d = await getRawDiff(r.dir, 'uncommitted');
    expect(d).toContain('+one');
  });

  it('branch mode diffs base...HEAD plus uncommitted work', async () => {
    const r = await makeTmpRepo({ 'a.txt': 'one\n' });
    await r.git('checkout', '-q', '-b', 'feature');
    await r.write('c.txt', 'committed\n');
    await r.git('add', '-A');
    await r.git('commit', '-q', '-m', 'c');
    await r.write('a.txt', 'dirty\n');
    const d = await getRawDiff(r.dir, 'branch', 'main');
    expect(d).toContain('+committed');
    expect(d).toContain('+dirty');
  });

  it('getRawDiff leaves .git/index mtime and contents unchanged', async () => {
    const r = await makeTmpRepo({ 'a.txt': 'one\n' });
    await r.write('a.txt', 'two\n');
    await r.git('add', '-N', 'a.txt');
    const idx = join(r.dir, '.git', 'index');
    const before = { m: (await stat(idx)).mtimeMs, c: await readFile(idx) };
    await new Promise((res) => setTimeout(res, 20));
    await getRawDiff(r.dir, 'uncommitted');
    const after = { m: (await stat(idx)).mtimeMs, c: await readFile(idx) };
    expect(after.m).toBe(before.m);
    expect(after.c.equals(before.c)).toBe(true);
  });

  it('non-git path throws ReviewerError "not a git repository"', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reviewer-nogit-'));
    await expect(assertGitRepo(dir)).rejects.toThrow(ReviewerError);
    await expect(assertGitRepo(dir)).rejects.toThrow(/not a git repository/);
  });

  it('missing base throws ReviewerError naming the base', async () => {
    const r = await makeTmpRepo({ 'a.txt': 'one\n' });
    await expect(getRawDiff(r.dir, 'branch', 'nope')).rejects.toThrow(/nope/);
  });

  it('requires a base for a branch review and rejects unrelated history', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await expect(getRawDiff(repo.dir, 'branch')).rejects.toThrow(/base branch is required/);
    await repo.git('checkout', '-q', '--orphan', 'unrelated');
    await repo.git('commit', '-q', '-m', 'Unrelated root');
    await expect(getRawDiff(repo.dir, 'branch', 'main')).rejects.toThrow(/No common ancestor/);
  });

  it('identifies the checked-out branch and detached HEAD', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    expect(await currentBranch(repo.dir)).toBe('main');
    await repo.git('checkout', '-q', '--detach', 'HEAD');
    expect(await currentBranch(repo.dir)).toBe('HEAD');
  });

  it('path with spaces and unicode name works', async () => {
    const r = await makeTmpRepo({ 'dir x/héllo wörld.txt': 'a\n' });
    await r.write('dir x/héllo wörld.txt', 'b\n');
    await r.write('dir x/neu ü.txt', 'n\n');
    const d = await getRawDiff(r.dir, 'uncommitted');
    expect(d).toContain('dir x/héllo wörld.txt');
    expect(d).toContain('dir x/neu ü.txt');
  });
});

describe('captureDiff', () => {
  const sha = async (repo: { git: (...args: string[]) => Promise<string> }, ref: string) => (await repo.git('rev-parse', ref)).trim();

  it('names no commits in an unborn repository', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' }, { commit: false });
    const captured = await captureDiff(repo.dir, { mode: 'uncommitted' });
    expect(captured.commits).toEqual({ base: null, tip: null });
    expect(captured.patch).toContain('+one');
  });

  it('compares uncommitted changes from HEAD to HEAD plus the working tree', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await repo.write('a.txt', 'two\n');
    const head = await sha(repo, 'HEAD');
    expect(await captureDiff(repo.dir, { mode: 'uncommitted' })).toEqual({
      patch: await getRawDiff(repo.dir, 'uncommitted'), commits: { base: head, tip: head },
    });
  });

  it('starts a branch range at the merge-base, ends it at HEAD, and keeps a commit made on the branch', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    const fork = await sha(repo, 'main');
    await repo.git('checkout', '-q', '-b', 'feature');
    await repo.write('b.txt', 'feature\n');
    await repo.git('add', '-A');
    await repo.git('commit', '-q', '-m', 'feature');
    await repo.git('checkout', '-q', 'main');
    await repo.write('a.txt', 'moved on\n');
    await repo.git('commit', '-q', '-am', 'main moves');
    await repo.git('checkout', '-q', 'feature');
    await repo.write('c.txt', 'fix\n');
    const before = await captureDiff(repo.dir, { mode: 'branch', base: 'main' });
    expect(before.commits).toEqual({ base: fork, tip: await sha(repo, 'HEAD') });
    expect(before.patch).toContain('+feature');
    expect(before.patch).toContain('+fix');
    expect(before.patch).not.toContain('moved on');

    await repo.git('add', '-A');
    await repo.git('commit', '-q', '-m', 'fix');
    const after = await captureDiff(repo.dir, { mode: 'branch', base: 'main' });
    expect(after.commits).toEqual({ base: fork, tip: await sha(repo, 'HEAD') });
    expect(after.commits.tip).not.toBe(before.commits.tip);
    expect(after.patch).toContain('+fix');
    expect((await captureDiff(repo.dir, { mode: 'uncommitted' })).patch).not.toContain('+fix');

    await repo.git('rebase', '-q', 'main');
    const rebased = await captureDiff(repo.dir, { mode: 'branch', base: 'main' });
    expect(rebased.commits.base).toBe(await sha(repo, 'main'));
    expect(rebased.patch).toContain('+fix');
  });

  it('ends a range with a head at that ref and leaves the working tree out', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await repo.git('checkout', '-q', '-b', 'layer-1');
    await repo.write('b.txt', 'layer\n');
    await repo.git('add', '-A');
    await repo.git('commit', '-q', '-m', 'layer');
    await repo.git('checkout', '-q', '-b', 'layer-2');
    await repo.write('b.txt', 'dirty\n');
    const captured = await captureDiff(repo.dir, { mode: 'branch', base: 'main', head: 'layer-1' });
    expect(captured.commits).toEqual({ base: await sha(repo, 'main'), tip: await sha(repo, 'layer-1') });
    expect(captured.patch).toContain('+layer');
    expect(captured.patch).not.toContain('dirty');
    expect((await captureDiff(repo.dir, { mode: 'uncommitted', head: 'layer-1' })).commits)
      .toEqual({ base: await sha(repo, 'layer-1'), tip: await sha(repo, 'HEAD') });
  });

  it('never passes a ref that starts with a dash to Git', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    for (const target of [
      { mode: 'branch' as const, base: '--output=x' },
      { mode: 'branch' as const, base: 'main', head: '--output=x' },
      { mode: 'uncommitted' as const, head: '-p' },
    ]) {
      await expect(captureDiff(repo.dir, target)).rejects.toThrow(/must not start with "-"/);
    }
    await expect(getRawDiff(repo.dir, 'branch', 'main', '--output=x')).rejects.toBeInstanceOf(ReviewerError);
  });
});

describe('listBranches', () => {
  it('uses a remote default base when local branches offer none and omits remote HEAD', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await repo.git('branch', '-m', 'feature');
    expect((await listBranches(repo.dir)).defaultBase).toBeNull();
    await repo.git('update-ref', 'refs/remotes/origin/master', 'HEAD');
    await repo.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master');
    expect(await listBranches(repo.dir)).toEqual({
      local: ['feature'], remote: ['origin/master'], defaultBase: 'origin/master',
    });
  });

  it('lists local branches and picks develop, else main, as default base', async () => {
    const r = await makeTmpRepo({ 'a.txt': 'one\n' });
    expect((await listBranches(r.dir)).defaultBase).toBe('main');
    await r.git('branch', 'develop');
    const b = await listBranches(r.dir);
    expect(b.local).toContain('develop');
    expect(b.defaultBase).toBe('develop');
  });

  it('prefers remote origin default base over local when both exist', async () => {
    const r = await makeTmpRepo({ 'a.txt': 'one\n' });
    await r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    expect((await listBranches(r.dir)).defaultBase).toBe('origin/main');
  });
});

describe('readWorkingFile', () => {
  it('reads a file of the working tree as lines, from the top folder even when a subfolder is registered', async () => {
    const r = await makeTmpRepo({ 'src/a.ts': 'one\r\ntwo\n\nfour\n', 'b.txt': 'no newline' });
    expect(await readWorkingFile(r.dir, 'src/a.ts')).toEqual(['one\r', 'two', '', 'four']);
    expect(await readWorkingFile(join(r.dir, 'src'), 'b.txt')).toEqual(['no newline']);
    await r.write('untracked.txt', 'new\n');
    expect(await readWorkingFile(r.dir, 'untracked.txt')).toEqual(['new']);
  });

  it('refuses paths outside the working tree, inside .git, folders and missing files', async () => {
    const r = await makeTmpRepo({ 'a.txt': 'one\n' });
    const outside = await mkdtemp(join(tmpdir(), 'reviewer-outside-'));
    await symlink(outside, join(r.dir, 'link'));
    for (const path of ['../secret', '/etc/hosts', '.git/config', 'link/x', 'missing.txt', '.', 'src/..']) {
      await expect(readWorkingFile(r.dir, path), path).rejects.toBeInstanceOf(ReviewerError);
    }
  });
});
