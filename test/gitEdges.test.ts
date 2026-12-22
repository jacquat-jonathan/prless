import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkoutRoot, commitsOf, detectStack, getRawDiff, listBranches, readFileAtRef, readWorkingFile, run } from '../src/adapters/out/git/git';
import { parseDiff } from '../src/adapters/out/git/parse';
import { unquotePath } from '../src/adapters/out/git/quote';
import { newFilePatch } from '../src/adapters/out/git/untracked';
import { makeTmpRepo } from './helpers/tmpRepo';

type Repo = Awaited<ReturnType<typeof makeTmpRepo>>;
const commit = async (repo: Repo, file: string, message = file) => {
  await repo.write(file, `${message}\n`);
  await repo.git('add', '-A');
  await repo.git('commit', '-q', '-m', message);
};
const names = async (repo: Repo) => (await listBranches(repo.dir)).stack?.map((layer) => layer.name);
const FIVE_MB = 5 * 1024 * 1024;

describe('running git', () => {
  it('reports what git said and its exit code, and lets a caller accept one', async () => {
    const { dir } = await makeTmpRepo({ 'a.txt': 'a\n' });
    await expect(run(dir, ['rev-parse', '--verify', 'gone'])).rejects.toMatchObject({ gitCode: 128, message: expect.stringContaining('fatal') });
    await expect(run(dir, ['diff', '--no-index', '--quiet', '/dev/null', 'a.txt'])).rejects.toMatchObject({ gitCode: 1, message: expect.stringContaining('git') });
    expect((await run(dir, ['rev-parse', '--verify', '-q', 'gone'], [0, 1])).code).toBe(1);
    await expect(run(join(dir, 'nowhere'), ['status'], [0, 1, 128])).rejects.toMatchObject({ gitCode: 'ENOENT' });
    expect((await run(dir, ['hash-object', '--stdin'], [0], { input: 'x' })).stdout).toHaveLength(41);
  });

  it('names the folder that is no repository, and refuses the inside of .git', async () => {
    const { dir } = await makeTmpRepo({ 'a.txt': 'a\n' });
    await expect(checkoutRoot('/')).rejects.toThrow('/ is not a git repository');
    await expect(getRawDiff(join(dir, '.git'), 'uncommitted')).rejects.toThrow('is not a git repository');
  });
});

describe('ranges', () => {
  it('names a head that does not exist, in either mode', async () => {
    const { dir } = await makeTmpRepo({ 'a.txt': 'a\n' });
    await expect(getRawDiff(dir, 'branch', 'main', 'gone')).rejects.toThrow(`Head ref "gone" does not exist in ${dir}`);
    await expect(getRawDiff(dir, 'uncommitted', undefined, 'gone')).rejects.toThrow(`Head ref "gone" does not exist in ${dir}`);
    await expect(getRawDiff(dir, 'uncommitted', '-x')).rejects.toThrow('base must not start with "-"');
    await expect(getRawDiff(dir, 'uncommitted', undefined, '-x')).rejects.toThrow('head must not start with "-"');
  });

  it('gives the commits of each side, null where a side is no commit', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'a\n' });
    const first = (await repo.git('rev-parse', 'HEAD')).trim();
    await commit(repo, 'b.txt');
    const second = (await repo.git('rev-parse', 'HEAD')).trim();
    expect(await commitsOf(repo.dir, { mode: 'uncommitted' })).toEqual({ base: second, head: null });
    expect(await commitsOf(repo.dir, { mode: 'branch', base: 'HEAD~1', head: 'HEAD' })).toEqual({ base: first, head: second });
    expect(await commitsOf((await makeTmpRepo()).dir, { mode: 'uncommitted' })).toEqual({ base: null, head: null });
  });

  it('keeps every untracked file, in order, when there are many', async () => {
    const files = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`f${String(i).padStart(2, '0')}.txt`, `${i}\n`]));
    const { dir } = await makeTmpRepo(files, { commit: false });
    expect(parseDiff(await getRawDiff(dir, 'uncommitted')).map((file) => file.path)).toEqual(Object.keys(files));
  });

  it('applies .gitattributes to each untracked file it names', async () => {
    const { dir } = await makeTmpRepo({ '.gitattributes': '*.dat -diff\n*.bin diff\n', 'a.dat': 'text\n', 'b.bin': 'x\0\n', 'c.txt': 'c\n' }, { commit: false });
    expect(parseDiff(await getRawDiff(dir, 'uncommitted')).map((file) => [file.path, file.status])).toEqual([
      ['.gitattributes', 'added'], ['a.dat', 'binary'], ['b.bin', 'added'], ['c.txt', 'added'],
    ]);
  });
});

describe('stacks', () => {
  it('are none without a base, on it, on a detached HEAD, with one branch, or without history in common', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'a\n' });
    expect(await detectStack(repo.dir, null)).toEqual([]);
    await repo.git('switch', '-qc', 'one');
    expect(await detectStack(repo.dir, 'main')).toEqual([]);
    await commit(repo, 'one');
    expect(await detectStack(repo.dir, 'main')).toEqual([]);
    await repo.git('switch', '-qc', 'two');
    await commit(repo, 'two');
    expect(await detectStack(repo.dir, 'main')).toHaveLength(2);
    expect(await detectStack(repo.dir, 'two')).toEqual([]);
    await repo.git('checkout', '-q', '--detach');
    expect(await detectStack(repo.dir, 'main')).toEqual([]);
    await repo.git('checkout', '-q', '--orphan', 'alone');
    await commit(repo, 'alone');
    expect(await detectStack(repo.dir, 'main')).toEqual([]);
  });

  it('order layers by commits, not by name, on both sides of HEAD', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'a\n' });
    for (const name of ['z', 'm', 'here', 'y', 'b']) {
      await repo.git('switch', '-qc', name);
      await commit(repo, name);
    }
    await repo.git('branch', 'y-alias', 'y');
    await repo.git('branch', 'at-trunk', 'main');
    await repo.git('switch', '-q', 'here');
    await repo.git('branch', 'here-alias');
    expect(await names(repo)).toEqual(['z', 'm', 'here', 'y', 'b']);
  });

  it('keep one chain when branches part above HEAD, and leave out branches beside it', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'a\n' });
    await repo.git('switch', '-qc', 'beside');
    await commit(repo, 'beside');
    await repo.git('switch', '-qc', 'one', 'main');
    await commit(repo, 'one');
    await repo.git('switch', '-qc', 'near');
    await commit(repo, 'near');
    await repo.git('switch', '-qc', 'far', 'one');
    await commit(repo, 'far-1');
    await commit(repo, 'far-2');
    await repo.git('switch', '-q', 'one');
    expect(await names(repo)).toEqual(['one', 'near']);
  });
});

it('prefers the base of origin, then of another remote, then a local one', async () => {
  const repo = await makeTmpRepo({ 'a.txt': 'a\n' });
  const base = async () => (await listBranches(repo.dir)).defaultBase;
  await repo.git('update-ref', 'refs/remotes/fork/x-main', 'HEAD');
  expect(await base()).toBe('main');
  await repo.git('update-ref', 'refs/remotes/fork/main', 'HEAD');
  expect(await base()).toBe('fork/main');
  await repo.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  expect(await base()).toBe('origin/main');
});

describe('reading files', () => {
  it('names what is wrong with a path', async () => {
    const { dir } = await makeTmpRepo({ 'src/a.txt': 'a\n' });
    await expect(readWorkingFile(dir, 'gone')).rejects.toThrow('gone is not in the working tree');
    await expect(readWorkingFile(dir, '.git/config')).rejects.toThrow('.git/config is not in the working tree');
    await expect(readWorkingFile(dir, 'src')).rejects.toThrow('src is not a file');
    for (const path of ['/etc/passwd', '../x', 'src/../src/a.txt']) await expect(readFileAtRef(dir, path, 'HEAD')).rejects.toThrow(`${path} is not in the repository`);
    await expect(readFileAtRef(dir, 'gone', 'HEAD')).rejects.toThrow('gone does not exist at HEAD');
    await expect(readFileAtRef(dir, 'src/a.txt', '-x')).rejects.toThrow('ref must not start with "-"');
  });

  it('keeps an end without a line break, and stops above five megabytes', async () => {
    const repo = await makeTmpRepo({ 'open.txt': 'a\nb', 'full.txt': 'x'.repeat(FIVE_MB), 'big.txt': 'x'.repeat(FIVE_MB + 1) });
    for (const read of [(path: string) => readWorkingFile(repo.dir, path), (path: string) => readFileAtRef(repo.dir, path, 'HEAD')]) {
      expect(await read('open.txt')).toEqual(['a', 'b']);
      expect(await read('full.txt')).toHaveLength(1);
      await expect(read('big.txt')).rejects.toThrow('big.txt is too large to show');
    }
  });
});

describe('patches of untracked files', () => {
  it('shows a file as binary above twenty megabytes only', async () => {
    const { dir } = await makeTmpRepo();
    await writeFile(join(dir, 'full.txt'), 'x'.repeat(20 * 1024 * 1024));
    await writeFile(join(dir, 'big.txt'), 'x'.repeat(20 * 1024 * 1024 + 1));
    expect(await newFilePatch(dir, 'full.txt', undefined)).toContain('@@ -0,0 +1 @@');
    const big = await newFilePatch(dir, 'big.txt', undefined);
    expect(big).toContain('index 0000000..0000000\n');
    expect(big).toContain('Binary files /dev/null and b/big.txt differ\n');
  });

  it.skipIf(process.getuid?.() === 0)('does not hide a file that cannot be read', async () => {
    const { dir } = await makeTmpRepo({ 'a.txt': 'a\n' }, { commit: false });
    await chmod(join(dir, 'a.txt'), 0);
    await expect(newFilePatch(dir, 'a.txt', undefined)).rejects.toMatchObject({ code: 'EACCES' });
  });

  it('reports a path through a file, and skips a folder', async () => {
    const { dir } = await makeTmpRepo({ 'a.txt': 'a\n' }, { commit: false });
    await mkdir(join(dir, 'folder'));
    await expect(newFilePatch(dir, 'a.txt/b', undefined)).rejects.toMatchObject({ code: 'ENOTDIR' });
    expect(await newFilePatch(dir, 'folder', undefined)).toBe('');
  });
});

describe('parsing', () => {
  const one = (header: string, ...lines: string[]) => parseDiff([`diff --git ${header}`, ...lines, ''].join('\n'))[0];
  it('reads paths that look like headers themselves', () => {
    expect(one('a/x b/y b/x b/y').path).toBe('x b/y');
    expect(one('a/ab b/c').path).toBe('c');
    expect(one('a/abc b/z').path).toBe('z');
    expect(one('nonsense').path).toBe('nonsense');
    expect(one('nonsensical').path).toBe('nonsensical');
    expect(one('odd').path).toBe('odd');
    expect(one('a/"q" x b/"q" x').path).toBe('"q" x');
  });

  it('reads line numbers and counts of any length, only where a hunk begins', () => {
    const file = one('a/a b/a', '@@ -120,34 +456,78 @@ fn', ' same @@ -1 +1 @@', '-GIT binary patch', '+rename to b', '\\ No newline at end of file');
    expect(file).toMatchObject({ path: 'a', status: 'modified', added: 1, removed: 1 });
    expect(file.hunks.map((hunk) => hunk.lines)).toEqual([[
      { kind: 'context', oldNo: 120, newNo: 456, text: 'same @@ -1 +1 @@' }, { kind: 'del', oldNo: 121, text: 'GIT binary patch' }, { kind: 'add', newNo: 457, text: 'rename to b' },
    ]]);
    expect(one('a/a b/a', 'GIT binary patch', 'literal 3').status).toBe('binary');
  });

  it('collapses lock files by their whole name and very long diffs', () => {
    const collapsed = (path: string, ...lines: string[]) => one(`a/${path} b/${path}`, '@@ -1 +1 @@', ...lines).collapsedByDefault;
    for (const path of ['yarn.lock', 'x/package-lock.json', 'poetry.lock', 'App.pbxproj', 'pnpm-lock.yaml']) expect(collapsed(path), path).toBe(true);
    for (const path of ['my-package-lock.json', 'package-lock.json.md', 'App.pbxproj.txt', 'x.lock/a', 'a.ts']) expect(collapsed(path), path).toBe(false);
    const adds = Array<string>(750).fill('+a');
    const dels = Array<string>(750).fill('-a');
    expect(collapsed('a.ts', ...adds, ...dels)).toBe(false);
    expect(collapsed('a.ts', ...adds, ...dels, '-b')).toBe(true);
  });

  it('takes quotes off only when a path has both', () => {
    for (const path of ['"', '"a', 'a"', 'plain']) expect(unquotePath(path)).toBe(path);
    expect(unquotePath('""')).toBe('');
    expect(unquotePath('"a\\tb\\303\\251\\\\\\q"')).toBe('a\tbé\\q');
  });
});
