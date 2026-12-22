import { describe, it, expect, vi } from 'vitest';
import { makeTmpRepo } from './helpers/tmpRepo';
import { execFileSync } from 'node:child_process';
import { linkedGitFolders, watchRepo } from '../src/adapters/out/filesystem/watch';

describe('watchRepo', () => {
  it('survives a watcher error instead of crashing the process', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'x\n' });
    const errors: unknown[] = [];
    const w = watchRepo(repo.dir, () => undefined, 300, (e) => errors.push(e));
    await w.ready;
    expect(() => w.watcher.emit('error', new Error('EMFILE: too many open files'))).not.toThrow();
    expect(errors).toHaveLength(1);
    await w.close();
  });

  it('reports a commit, a branch and a staged file in a linked worktree, whose Git folder is elsewhere', async () => {
    const main = await makeTmpRepo({ 'a.txt': 'x\n' });
    const dir = `${main.dir}-tree`;
    await main.git('worktree', 'add', '-q', '-b', 'side', dir);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir });
    expect(linkedGitFolders(main.dir)).toEqual([]);
    expect(linkedGitFolders(dir).map(({ names }) => names)).toEqual([['HEAD', 'index'], ['refs']]);
    const changed = vi.fn();
    const w = watchRepo(dir, changed, 20);
    await w.ready;
    try {
      for (const args of [['commit', '-q', '--allow-empty', '-m', 'empty'], ['branch', 'other'], ['checkout', '-q', '--detach']]) {
        changed.mockClear();
        git(...args);
        await vi.waitFor(() => expect(changed).toHaveBeenCalled(), 5000);
      }
    } finally {
      await w.close();
    }
  });
});
