import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createCheckpoints } from '../src/adapters/out/git/checkpoints';
import { listCommits } from '../src/adapters/out/git/commits';
import { readImage } from '../src/adapters/out/git/image';
import { makeTmpRepo } from './helpers/tmpRepo';

it('lists the commits a review can be narrowed to, newest first', async () => {
  const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
  await repo.git('switch', '-qc', 'topic');
  for (const step of ['two', 'three']) {
    await repo.write('a.txt', `${step}\n`);
    await repo.git('commit', '-qam', `Step ${step}: "quoted"`);
  }
  const branch = await listCommits(repo.dir, { mode: 'branch', base: 'main' });
  expect(branch.map((commit) => commit.subject)).toEqual(['Step three: "quoted"', 'Step two: "quoted"']);
  expect(branch[0]).toMatchObject({ author: 't', parent: branch[1].sha });
  expect(branch[0].at).toMatch(/^\d{4}-\d\d-\d\dT/);
  const recent = await listCommits(repo.dir, { mode: 'uncommitted' });
  expect(recent.map((commit) => commit.parent)).toEqual([branch[1].sha, recent[2].sha, null]);
  expect(await listCommits(repo.dir, { mode: 'branch', base: 'main', head: 'topic~1' })).toHaveLength(1);
  expect(await listCommits(repo.dir, { mode: 'branch', base: '--output=x' })).toEqual([]);
  expect(await listCommits(repo.dir, { mode: 'branch', base: 'gone' })).toEqual([]);
  expect(await listCommits((await makeTmpRepo()).dir, { mode: 'uncommitted' })).toEqual([]);
});

it('reads both sides of an image, from Git and from the working tree', async () => {
  const repo = await makeTmpRepo({ 'logo.png': 'old', 'notes.txt': 'x' });
  await repo.write('logo.png', 'new');
  await repo.write('added.SVG', '<svg/>');
  await repo.write('added.JPG', 'jpg');
  const text = async (path: string, side: 'old' | 'new', query: Parameters<typeof readImage>[1] = { mode: 'uncommitted' }) => {
    const image = await readImage(repo.dir, query, path, side);
    return image && [image.type, Buffer.from(image.data, 'base64').toString()];
  };
  expect(await text('logo.png', 'old')).toEqual(['image/png', 'old']);
  expect(await text('logo.png', 'new')).toEqual(['image/png', 'new']);
  expect(await text('added.JPG', 'old')).toBeNull();
  expect(await text('added.JPG', 'new')).toEqual(['image/jpeg', 'jpg']);
  expect(await text('gone.png', 'new')).toBeNull();
  expect(await text('../outside.png', 'new')).toBeNull();
  // An SVG can hold scripts and is text anyway, so its diff shows.
  await expect(text('added.SVG', 'new')).rejects.toThrow('not an image');
  await expect(text('notes.txt', 'new')).rejects.toThrow('not an image');
  await repo.git('commit', '-qam', 'Change');
  expect(await text('logo.png', 'new', { mode: 'branch', base: 'HEAD~1', head: 'HEAD' })).toEqual(['image/png', 'new']);
});

it('refuses an image too large to show, from Git and from the working tree', async () => {
  const repo = await makeTmpRepo({ 'big.png': 'x'.repeat(10 * 1024 * 1024 + 1) });
  await expect(readImage(repo.dir, { mode: 'uncommitted' }, 'big.png', 'old')).rejects.toThrow('too large');
  await expect(readImage(repo.dir, { mode: 'uncommitted' }, 'big.png', 'new')).rejects.toThrow('too large');
});

it('says what changed since a review was marked, without touching the repository', async () => {
  const repo = await makeTmpRepo({ 'a.txt': 'one\n' });
  const dataDir = await mkdtemp(join(tmpdir(), 'reviewer-data-'));
  const checkpoints = createCheckpoints(dataDir);
  const key = { mode: 'uncommitted' as const };
  await repo.write('a.txt', 'two\n');
  expect(await checkpoints.markedAt(repo.dir, key)).toBeNull();
  expect(await checkpoints.since(repo.dir, key)).toBeNull();
  const before = await repo.git('count-objects');
  await checkpoints.mark(repo.dir, key, '2026-01-01T00:00:00.000Z');
  expect(await checkpoints.markedAt(repo.dir, key)).toBe('2026-01-01T00:00:00.000Z');
  expect(await checkpoints.since(repo.dir, key)).toEqual({ at: '2026-01-01T00:00:00.000Z', files: [] });
  await writeFile(join(repo.dir, 'b.txt'), 'new\n');
  expect((await checkpoints.since(repo.dir, key))!.files.map((file) => [file.path, file.status])).toEqual([['b.txt', 'added']]);
  expect(await repo.git('count-objects')).toBe(before);
  expect(await checkpoints.markedAt(repo.dir, { mode: 'branch', base: 'main', branch: 'x' })).toBeNull();
});
