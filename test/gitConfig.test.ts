import { chmod, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { captureDiff, getRawDiff, locateRepo, readFileAtRef } from '../src/adapters/out/git/git';
import { parseDiff } from '../src/adapters/out/git/parse';
import { quotePath, unquotePath } from '../src/adapters/out/git/quote';
import { newFilePatch } from '../src/adapters/out/git/untracked';
import { makeTmpRepo } from './helpers/tmpRepo';

describe('reviews under any Git configuration', () => {
  it.each([
    ['diff.noprefix', 'true'],
    ['diff.mnemonicPrefix', 'true'],
    ['diff.external', '/bin/false'],
    ['diff.srcPrefix', 'x/'],
    ['color.ui', 'always'],
    ['diff.submodule', 'log'],
  ])('reads the same diff with %s=%s', async (key, value) => {
    const repo = await makeTmpRepo({ 'src/a.txt': 'one\n' });
    await repo.write('src/a.txt', 'two\n');
    await repo.write('new.txt', 'new\n');
    const plain = await getRawDiff(repo.dir, 'uncommitted');
    await repo.git('config', key, value);
    expect(await getRawDiff(repo.dir, 'uncommitted')).toBe(plain);
    expect(parseDiff(plain).map(({ path }) => path)).toEqual(['src/a.txt', 'new.txt']);
  });

  it('does not run a textconv command', async () => {
    const repo = await makeTmpRepo({ 'a.doc': 'one\n', '.gitattributes': '*.doc diff=doc\n' });
    await repo.git('config', 'diff.doc.textconv', '/bin/false');
    await repo.write('a.doc', 'two\n');
    expect(parseDiff(await getRawDiff(repo.dir, 'uncommitted'))[0]).toMatchObject({ path: 'a.doc', added: 1, removed: 1 });
  });

  it('reviews a SHA-256 repository before its first commit', async () => {
    const repo = await makeTmpRepo();
    execFileSync('rm', ['-rf', join(repo.dir, '.git')]);
    await repo.git('init', '-q', '--object-format=sha256');
    await repo.write('a.txt', 'one\n');
    await repo.git('add', '-A');
    const { patch, commits } = await captureDiff(repo.dir, { mode: 'uncommitted' });
    expect(parseDiff(patch).map(({ path, status }) => [path, status])).toEqual([['a.txt', 'added']]);
    expect(commits).toEqual({ base: null, tip: null });
  });

  it('registers a folder as the checkout that holds it, and a checkout as it was given', async () => {
    const repo = await makeTmpRepo({ 'src/a.txt': 'one\n' });
    expect(await locateRepo(repo.dir)).toBe(repo.dir);
    expect(await locateRepo(join(repo.dir, 'src'))).toMatch(new RegExp(`${repo.dir.split('/').at(-1)}$`));
  });

  it('refuses a ref that Git would read as an option', async () => {
    const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
    await expect(readFileAtRef(repo.dir, 'a.txt', '--output=x')).rejects.toThrow('ref must not start with "-"');
  });
});

describe('untracked files', () => {
  it('builds the patch git prints, for every kind of file', async () => {
    const repo = await makeTmpRepo();
    const contents: Record<string, string | Buffer> = {
      'a.txt': 'x\ny\n', 'no newline.txt': 'x', 'empty.txt': '', 'run.sh': '1\n', 'crlf.txt': 'a\r\nb\r\n',
      'b.bin': Buffer.from([1, 0, 2]), 'q"u\to\\te.txt': 'z\n', 'spa ce \u00e9.txt': '\u00e9\n', 'blank.txt': '\n\n',
    };
    for (const [name, content] of Object.entries(contents)) await writeFile(join(repo.dir, name), content);
    await chmod(join(repo.dir, 'run.sh'), 0o755);
    await symlink('a.txt', join(repo.dir, 'link'));
    for (const name of [...Object.keys(contents), 'link']) {
      let expected = '';
      try {
        execFileSync('git', ['-c', 'core.quotepath=false', 'diff', '--no-index', '--', '/dev/null', name], { cwd: repo.dir });
      } catch (error) {
        expected = String((error as { stdout: Buffer }).stdout);
      }
      const patch = await newFilePatch(repo.dir, name, undefined);
      expect(patch).toBe(expected);
      expect(parseDiff(patch)[0].path).toBe(name);
    }
  });

  it('follows .gitattributes, and skips folders and files that went away', async () => {
    const repo = await makeTmpRepo({ '.gitattributes': '*.min.js -diff\n' });
    await repo.write('a.min.js', 'x\n');
    expect(parseDiff(await getRawDiff(repo.dir, 'uncommitted'))).toMatchObject([{ path: 'a.min.js', status: 'binary' }]);
    await writeFile(join(repo.dir, 'text.bin'), Buffer.from([97, 0, 10]));
    expect(await newFilePatch(repo.dir, 'text.bin', 'set')).toContain('@@ -0,0 +1 @@');
    expect(await newFilePatch(repo.dir, '.', undefined)).toBe('');
    expect(await newFilePatch(repo.dir, 'gone', undefined)).toBe('');
  });

  it('quotes and unquotes paths as git does', () => {
    for (const path of ['plain é.txt', 'a"b', 'a\\b', 'a\nb\x01\x7f']) expect(unquotePath(quotePath(path))).toBe(path);
    expect(quotePath('a\nb\x01')).toBe('"a\\nb\\001"');
    expect(unquotePath('"')).toBe('"');
  });
});
