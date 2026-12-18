import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { ReviewData, ReviewStorage } from '../src/application/review';
import { createStore, storeKey } from '../src/adapters/out/filesystem/store';
import { decodeReview } from '../src/adapters/out/filesystem/review-json';
import { legacyReview, saveReview } from './helpers/savedReview';

const key = { mode: 'uncommitted' as const };
const empty = { comments: [], viewed: {} };
const load = (store: ReviewStorage, repo = '/r', selection = key) =>
  store.update(repo, selection, (review) => ({ review, result: review }));
const mark = (store: ReviewStorage, path: string) =>
  store.update('/r', key, (review) => ({ review: { ...review, viewed: { ...review.viewed, [path]: 'hash' } }, result: undefined }));
const mk = () => fs.mkdtemp(join(tmpdir(), 'reviewer-data-'));
const fsError = (code: string) => Object.assign(new Error(code), { code });

describe('JSON review storage', () => {
  it('uses the existing review keys across branches and bases', () => {
    expect(storeKey({ mode: 'uncommitted', branch: 'a' })).toBe('uncommitted');
    expect(storeKey({ mode: 'branch', branch: 'a', base: 'develop' })).toBe('branch:a:develop');
    expect(storeKey({ mode: 'branch', branch: 'b' })).toBe('branch:b:');
    expect(storeKey({ mode: 'branch' })).toBe('branch::');
  });

  it('begins with an empty review without writing and persists only real changes', async () => {
    const dir = await mk();
    const store = createStore(dir);
    expect(await load(store)).toEqual(empty);
    expect(await fs.readdir(dir)).toEqual([]);
    await mark(store, 'a.txt');
    expect(await load(createStore(dir))).toEqual({ comments: [], viewed: { 'a.txt': 'hash' } });
    expect(await load(store, '/other')).toEqual(empty);
  });

  it('reads historical JSON unchanged and writes version 1 with the original anchor and identity after an edit', async () => {
    const dir = await mk();
    const raw = await legacyReview();
    const file = await saveReview(dir, '/r', raw);
    const store = createStore(dir);
    const original = decodeReview(raw).comments[0];
    expect(await load(store)).toEqual({ comments: [original], viewed: {} });
    expect(await fs.readFile(file, 'utf8')).toBe(raw);
    await store.update('/r', key, (review) => ({
      review: { ...review, comments: [{ ...review.comments[0], text: 'Edited' }] }, result: undefined,
    }));
    const expected = { comments: [{ ...original, text: 'Edited' }], viewed: {} };
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ version: 1, ...expected });
    expect(await load(createStore(dir))).toEqual(expected);
  });

  it.each([
    ['truncated JSON', '{', 'review_invalid'],
    ['unsupported version', '{"version":2,"comments":[],"viewed":{}}', 'review_unsupported_version'],
    ['anchorless comment', '{"comments":[{"scope":"line","text":"orphan"}]}', 'review_invalid'],
  ])('preserves %s byte for byte on both reads and writes', async (_case, raw, code) => {
    const dir = await mk();
    const file = await saveReview(dir, '/r', raw);
    const store = createStore(dir);
    await expect(load(store)).rejects.toMatchObject({ code });
    await expect(mark(store, 'a.txt')).rejects.toMatchObject({ code });
    expect(await fs.readFile(file, 'utf8')).toBe(raw);
    expect(await fs.readdir(dirname(file))).toEqual([basename(file)]);
  });

  it('does not treat a dangling file as an absent review', async () => {
    const dir = await mk();
    const file = await saveReview(dir, '/r', '{}');
    await fs.rm(file);
    await fs.symlink('not-created', file);
    await expect(mark(createStore(dir), 'a.txt')).rejects.toMatchObject({ code: 'review_io_error' });
    expect(await fs.readlink(file)).toBe('not-created');
  });

  it.each([
    ['EACCES', 'review_access_denied'],
    ['EPERM', 'review_access_denied'],
    ['EIO', 'review_io_error'],
  ])('preserves the source when review reads fail with %s', async (error, code) => {
    const dir = await mk();
    const raw = await legacyReview();
    const file = await saveReview(dir, '/r', raw);
    const store = createStore(dir, { ...fs, readFile: vi.fn().mockRejectedValue(fsError(error)) });
    await expect(mark(store, 'a.txt')).rejects.toMatchObject({ code });
    expect(await fs.readFile(file, 'utf8')).toBe(raw);
  });

  it('reports permission denied when checking absence after ENOENT', async () => {
    const store = createStore(await mk(), { ...fs, lstat: vi.fn().mockRejectedValue(fsError('EACCES')) });
    await expect(mark(store, 'a.txt')).rejects.toMatchObject({ code: 'review_access_denied' });
  });

  it.each(['writeFile', 'rename'] as const)('preserves the source and retries after %s fails', async (operation) => {
    const dir = await mk();
    const raw = await legacyReview();
    const file = await saveReview(dir, '/r', raw);
    const store = createStore(dir, { ...fs, [operation]: vi.fn(fs[operation]).mockRejectedValueOnce(fsError('EIO')) });
    await expect(mark(store, 'a.txt')).rejects.toMatchObject({ code: 'review_io_error' });
    expect(await fs.readFile(file, 'utf8')).toBe(raw);
    expect(await fs.readdir(dirname(file))).toEqual([basename(file)]);
    await mark(store, 'a.txt');
    expect((await load(store)).viewed).toEqual({ 'a.txt': 'hash' });
  });

  it('rejects an invalid replacement before touching the original', async () => {
    const dir = await mk();
    const raw = await legacyReview();
    const file = await saveReview(dir, '/r', raw);
    const store = createStore(dir);
    const invalid = { comments: [], viewed: { 'a.txt': 123 } } as unknown as ReviewData;
    await expect(store.update('/r', key, () => ({ review: invalid, result: null }))).rejects.toMatchObject({ code: 'review_invalid' });
    expect(await fs.readFile(file, 'utf8')).toBe(raw);
  });

  it('serializes concurrent read-modify-write operations', async () => {
    const store = createStore(await mk());
    await Promise.all(Array.from({ length: 25 }, (_, i) => mark(store, `${i}.txt`)));
    expect(Object.keys((await load(store)).viewed)).toHaveLength(25);
  });
});
