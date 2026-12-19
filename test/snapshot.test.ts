import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdtemp, readdir, readFile, readlink, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { makeTmpRepo } from './helpers/tmpRepo';
import { diffSnapshots, snapshotTarget, snapshotWorkingTree } from '../src/adapters/out/git/snapshot';
import { parseDiff } from '../src/adapters/out/git/parse';

const exec = promisify(execFile);
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const skipOnWindows = process.platform === 'win32';

const store = () => mkdtemp(join(tmpdir(), 'prless-snapshots-'));

/** Every path under `root` with its size, times, mode and content hash: any write shows up as a difference. */
async function fingerprint(root: string): Promise<string[]> {
  const top = await lstat(root, { bigint: true });
  const out = [`. ${top.mtimeNs} ${top.ctimeNs}`];
  async function walk(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const info = await lstat(path, { bigint: true });
      const rel = relative(root, path);
      const times = `${info.mtimeNs} ${info.ctimeNs} ${info.mode}`;
      if (entry.isDirectory()) {
        out.push(`d ${rel} ${times}`);
        await walk(path);
      } else if (entry.isSymbolicLink()) {
        out.push(`l ${rel} ${await readlink(path)} ${times}`);
      } else {
        out.push(`f ${rel} ${info.size} ${times} ${createHash('sha256').update(await readFile(path)).digest('hex')}`);
      }
    }
  }
  await walk(root);
  return out.sort();
}

/** The entries of a snapshot tree, read through the snapshot store. */
async function entries(repo: string, dir: string, tree: string): Promise<string[]> {
  const objects = (await exec('git', ['rev-parse', '--git-path', 'objects'], { cwd: repo })).stdout.trim();
  const { stdout } = await exec('git', ['ls-tree', '-r', '-z', tree], {
    cwd: repo,
    env: { ...process.env, GIT_OBJECT_DIRECTORY: join(dir, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: resolve(repo, objects) },
  });
  return stdout.split('\0').filter(Boolean).map(line => {
    const [meta, path] = line.split('\t');
    const [mode] = meta.split(' ');
    return `${mode} ${path}`;
  });
}

describe('snapshotWorkingTree', () => {
  it('leaves the reviewed repository untouched: .git and the working tree, with split index, untracked cache and a clean filter', async () => {
    const markers = await mkdtemp(join(tmpdir(), 'prless-filter-'));
    const marker = join(markers, 'clean-filter-ran');
    const repo = await makeTmpRepo({ 'a.txt': 'one\n', 'b.txt': 'two\n', 'gone.txt': 'bye\n', '.gitignore': 'ignored.log\n', '.gitattributes': '* filter=fake\n' });
    // Packed objects as well as loose ones, so freshening either would show.
    await repo.git('gc', '-q');
    await repo.write('c.txt', 'three\n');
    await repo.git('add', 'c.txt');
    await repo.git('commit', '-q', '-m', 'loose');
    await repo.git('config', 'core.splitIndex', 'true');
    await repo.git('config', 'core.untrackedCache', 'true');
    await repo.git('update-index', '--split-index');
    await repo.git('update-index', '--untracked-cache');
    await repo.git('status', '--porcelain');
    // Configured last, so the commits above never ran it; any later run leaves the marker.
    await repo.git('config', 'filter.fake.clean', `touch '${marker}' && cat`);
    await repo.git('config', 'filter.fake.smudge', 'cat');
    await repo.git('config', 'filter.fake.required', 'true');
    await repo.write('a.txt', 'ONE\n');
    await rm(join(repo.dir, 'gone.txt'));
    await repo.write('new.txt', 'brand new\n');
    await repo.write('ignored.log', 'noise\n');
    const dir = await store();
    const before = await fingerprint(repo.dir);
    const counted = (await repo.git('count-objects', '-v'));

    const first = await snapshotWorkingTree(repo.dir, dir);
    await repo.write('b.txt', 'TWO\n');
    const reviewedBefore = await fingerprint(repo.dir);
    const second = await snapshotWorkingTree(repo.dir, dir);
    const patch = await diffSnapshots(repo.dir, dir, first, second);

    expect(parseDiff(patch).map(file => file.path)).toEqual(['b.txt']);
    expect(await fingerprint(repo.dir)).toEqual(reviewedBefore);
    expect(before.filter(line => !line.includes(' b.txt '))).toEqual(reviewedBefore.filter(line => !line.includes(' b.txt ')));
    expect(await repo.git('count-objects', '-v')).toBe(counted);
    await expect(lstat(marker)).rejects.toThrow();
    expect((await readdir(join(dir, 'objects'))).length).toBeGreaterThan(0);
  });

  it('gives HEAD\'s tree for a clean checkout', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n', 'src/b.ts': 'export {};\n' });
    expect(await snapshotWorkingTree(repo.dir, await store())).toBe((await repo.git('rev-parse', 'HEAD^{tree}')).trim());
  });

  it('gives HEAD\'s tree in a SHA-256 repository', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'prless-sha256-'));
    await exec('git', ['init', '-q', '--object-format=sha256', '-b', 'main'], { cwd: dir });
    await exec('sh', ['-c', 'printf "one\\n" > a.txt && git add a.txt && git -c user.name=t -c user.email=t@t commit -q -m init'], { cwd: dir });
    const tree = await snapshotWorkingTree(dir, await store());
    expect(tree).toMatch(/^[0-9a-f]{64}$/);
    expect(tree).toBe((await exec('git', ['rev-parse', 'HEAD^{tree}'], { cwd: dir })).stdout.trim());
  });

  it('starts from the empty tree in a repository without commits', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' }, { commit: false });
    const dir = await store();
    const tree = await snapshotWorkingTree(repo.dir, dir);
    expect(parseDiff(await diffSnapshots(repo.dir, dir, EMPTY_TREE, tree)).map(({ path, status }) => [path, status])).toEqual([['a.txt', 'added']]);
  });

  it('shows modified, deleted and new files between snapshots and leaves ignored files out', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n', 'b.txt': 'two\n', '.gitignore': '*.log\nbuild/\n' });
    const dir = await store();
    const from = await snapshotWorkingTree(repo.dir, dir);
    await repo.write('a.txt', 'ONE\n');
    await rm(join(repo.dir, 'b.txt'));
    await repo.write('new.txt', 'new\n');
    await repo.write('debug.log', 'noise\n');
    await repo.write('build/out.js', 'built\n');
    const to = await snapshotWorkingTree(repo.dir, dir);
    const files = parseDiff(await diffSnapshots(repo.dir, dir, from, to));
    expect(files.map(({ path, status, added, removed }) => [path, status, added, removed])).toEqual([
      ['a.txt', 'modified', 1, 1],
      ['b.txt', 'deleted', 0, 1],
      ['new.txt', 'added', 1, 0],
    ]);
  });

  it('keeps tracked files in ignored folders and skips nested repositories', async () => {
    const repo = await makeTmpRepo({ 'vendor/kept.txt': 'kept\n', 'a.txt': 'one\n' });
    await repo.write('.gitignore', 'vendor/\n');
    await repo.git('add', '.gitignore');
    await repo.git('commit', '-q', '-m', 'ignore vendor');
    const dir = await store();
    const from = await snapshotWorkingTree(repo.dir, dir);
    await repo.write('vendor/kept.txt', 'changed\n');
    await repo.write('vendor/extra.txt', 'ignored\n');
    await repo.write('nested/file.txt', 'inside\n');
    await exec('git', ['init', '-q'], { cwd: join(repo.dir, 'nested') });
    const to = await snapshotWorkingTree(repo.dir, dir);
    expect(parseDiff(await diffSnapshots(repo.dir, dir, from, to)).map(file => file.path)).toEqual(['vendor/kept.txt']);
  });

  it('records a rename between snapshots', async () => {
    const body = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') + '\n';
    const repo = await makeTmpRepo({ 'old.txt': body });
    const dir = await store();
    const from = await snapshotWorkingTree(repo.dir, dir);
    await rm(join(repo.dir, 'old.txt'));
    await repo.write('new.txt', body);
    const to = await snapshotWorkingTree(repo.dir, dir);
    expect(parseDiff(await diffSnapshots(repo.dir, dir, from, to)).map(({ path, oldPath, status }) => ({ path, oldPath, status })))
      .toEqual([{ path: 'new.txt', oldPath: 'old.txt', status: 'renamed' }]);
  });

  it('records a binary change as binary', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await repo.write('image.bin', '\0\x01\x02');
    const dir = await store();
    const from = await snapshotWorkingTree(repo.dir, dir);
    await repo.write('image.bin', '\0\x03\x04\x05');
    const to = await snapshotWorkingTree(repo.dir, dir);
    expect(parseDiff(await diffSnapshots(repo.dir, dir, from, to)).map(({ path, status }) => [path, status])).toEqual([['image.bin', 'binary']]);
  });

  it.skipIf(skipOnWindows)('records the executable bit and symbolic links with their modes', async () => {
    const repo = await makeTmpRepo({ 'run.sh': 'echo hi\n' });
    const dir = await store();
    const from = await snapshotWorkingTree(repo.dir, dir);
    await chmod(join(repo.dir, 'run.sh'), 0o755);
    await symlink('run.sh', join(repo.dir, 'link'));
    const to = await snapshotWorkingTree(repo.dir, dir);
    expect(await entries(repo.dir, dir, to)).toEqual(['120000 link', '100755 run.sh']);
    const patch = await diffSnapshots(repo.dir, dir, from, to);
    expect(patch).toContain('new file mode 120000');
    expect(patch).toContain('old mode 100644\nnew mode 100755');
  });

  it('keeps the recorded mode when the repository ignores file modes', async () => {
    const repo = await makeTmpRepo({ 'run.sh': 'echo hi\n' });
    await repo.git('config', 'core.fileMode', 'false');
    await chmod(join(repo.dir, 'run.sh'), 0o755);
    expect(await snapshotWorkingTree(repo.dir, await store())).toBe((await repo.git('rev-parse', 'HEAD^{tree}')).trim());
  });

  it('keeps a submodule entry as recorded', async () => {
    const inner = await makeTmpRepo({ 'x.txt': 'x\n' });
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await repo.git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner.dir, 'sub');
    await repo.git('commit', '-q', '-m', 'sub');
    await repo.write('sub/x.txt', 'changed inside\n');
    expect(await snapshotWorkingTree(repo.dir, await store())).toBe((await repo.git('rev-parse', 'HEAD^{tree}')).trim());
  });

  it('shows the working-tree change of a round even when a commit moved HEAD in between', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
    const dir = await store();
    await repo.write('a.txt', 'ONE\n');
    const from = await snapshotWorkingTree(repo.dir, dir);
    await repo.git('commit', '-q', '-am', 'agent commits a');
    await repo.write('b.txt', 'TWO\n');
    const to = await snapshotWorkingTree(repo.dir, dir);
    expect(parseDiff(await diffSnapshots(repo.dir, dir, from, to)).map(file => file.path)).toEqual(['b.txt']);
  });

  it('snapshots a linked worktree through the common object store', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    const worktree = join(await mkdtemp(join(tmpdir(), 'prless-wt-')), 'wt');
    await repo.git('worktree', 'add', '-q', '-b', 'other', worktree);
    const dir = await store();
    const from = await snapshotWorkingTree(worktree, dir);
    expect(from).toBe((await repo.git('rev-parse', 'HEAD^{tree}')).trim());
    await exec('sh', ['-c', 'printf "changed\\n" > a.txt'], { cwd: worktree });
    const to = await snapshotWorkingTree(worktree, dir);
    expect(parseDiff(await diffSnapshots(worktree, dir, from, to)).map(file => file.path)).toEqual(['a.txt']);
  });

  it.skipIf(skipOnWindows)('takes a path with a newline in its name', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await repo.write('odd\nname.txt', 'odd\n');
    const dir = await store();
    expect(await entries(repo.dir, dir, await snapshotWorkingTree(repo.dir, dir))).toEqual(['100644 a.txt', '100644 odd\nname.txt']);
  });

  it('sees a change made after an earlier snapshot of the same files', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    const dir = await store();
    const first = await snapshotWorkingTree(repo.dir, dir);
    expect(await snapshotWorkingTree(repo.dir, dir)).toBe(first);
    await repo.write('a.txt', 'two\n');
    const second = await snapshotWorkingTree(repo.dir, dir);
    expect(second).not.toBe(first);
    expect(parseDiff(await diffSnapshots(repo.dir, dir, first, second)).map(file => file.path)).toEqual(['a.txt']);
  });

  it('gives no changes between identical snapshots', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await repo.write('a.txt', 'changed\n');
    const dir = await store();
    const tree = await snapshotWorkingTree(repo.dir, dir);
    expect(await diffSnapshots(repo.dir, dir, tree, tree)).toBe('');
  });
});

describe('snapshotTarget', () => {
  it('snapshots the working tree for every target that shows it', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await repo.write('a.txt', 'changed\n');
    const dir = await store();
    const working = await snapshotWorkingTree(repo.dir, dir);
    expect(await snapshotTarget(repo.dir, dir, { mode: 'uncommitted' })).toBe(working);
    expect(await snapshotTarget(repo.dir, dir, { mode: 'branch', base: 'main' })).toBe(working);
    expect(await snapshotTarget(repo.dir, dir, { mode: 'uncommitted', head: 'main' })).toBe(working);
  });

  it('takes the tree of the head commit for a commit range, without the working tree', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await repo.git('checkout', '-q', '-b', 'layer');
    await repo.write('b.txt', 'two\n');
    await repo.git('add', 'b.txt');
    await repo.git('commit', '-q', '-m', 'layer');
    await repo.write('a.txt', 'dirty\n');
    expect(await snapshotTarget(repo.dir, await store(), { mode: 'branch', base: 'main', head: 'layer' }))
      .toBe((await repo.git('rev-parse', 'layer^{tree}')).trim());
  });

  it('refuses a head that Git could read as an option', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await expect(snapshotTarget(repo.dir, await store(), { mode: 'branch', base: 'main', head: '-x' })).rejects.toThrow('must not start with "-"');
  });
});

describe('diffSnapshots', () => {
  it('refuses anything but object ids', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await expect(diffSnapshots(repo.dir, await store(), '--output=x', EMPTY_TREE)).rejects.toThrow('Invalid snapshot id');
    await expect(diffSnapshots(repo.dir, await store(), EMPTY_TREE, 'HEAD')).rejects.toThrow('Invalid snapshot id');
  });
});
