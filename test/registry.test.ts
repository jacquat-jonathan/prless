import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRegistry } from '../src/adapters/out/filesystem/registry';

describe('repository registry', () => {
  it('persists the same repository identity across registration and restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reviewer-registry-'));
    const validation = vi.fn(async (_path: string) => undefined);
    const registry = createRegistry(dir, validation);
    expect(registry.list()).toEqual([]);
    const path = join(dir, 'repo');
    const id = await registry.register(path);
    expect(await registry.register(path)).toBe(id);
    expect(validation).toHaveBeenCalledWith(path);
    await mkdir(path);
    expect(createRegistry(dir, validation).get(id)).toEqual({ id, path, name: 'repo' });
    expect(createRegistry(dir, validation).list()).toHaveLength(1);
  });

  it.each([
    '{',
    'null',
    '[null]',
    '[{"id":"","path":"x","name":"x"}]',
    '[{"id":"x","path":"","name":"x"}]',
    '[{"id":"x","path":"x","name":""}]',
    '[{"id":"x","path":"a","name":"a"},{"id":"x","path":"b","name":"b"}]',
  ])('sets an invalid existing registry aside, whole, and starts an empty one (%s)', async (original) => {
    const dir = await mkdtemp(join(tmpdir(), 'reviewer-registry-'));
    const file = join(dir, 'registry.json');
    await writeFile(file, original);
    const kept = vi.fn();
    const registry = createRegistry(dir, vi.fn(), kept);
    expect(registry.list()).toEqual([]);
    expect(await readFile(kept.mock.calls[0][0], 'utf8')).toBe(original);
    const id = await registry.register(join(dir, 'repo'));
    expect(createRegistry(dir, vi.fn()).get(id)).toBeDefined();
  });

  it('lists a repository that is gone as missing and forgets it on request', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reviewer-registry-'));
    const registry = createRegistry(dir, vi.fn());
    const id = await registry.register(join(dir, 'gone'));
    expect(registry.list()).toEqual([{ id, path: join(dir, 'gone'), name: 'gone', missing: true }]);
    expect(registry.remove(id)).toBe(true);
    expect(registry.remove(id)).toBe(false);
    expect(createRegistry(dir, vi.fn()).list()).toEqual([]);
  });

  it('registers the checkout that holds the path when told so', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reviewer-registry-'));
    const registry = createRegistry(dir, async () => dir);
    expect(registry.get(await registry.register(join(dir, 'src')))?.path).toBe(dir);
  });

  it('knows a folder by any path that leads to it, and keeps the path it was added by', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reviewer-registry-'));
    const [folder, link] = [join(dir, 'folder'), join(dir, 'link')];
    await mkdir(folder);
    await symlink(folder, link, 'junction');
    const registry = createRegistry(dir, vi.fn());
    const id = await registry.register(link);
    expect(await registry.register(folder)).toBe(id);
    expect(await registry.register(await realpath(folder))).toBe(id);
    expect(registry.list()).toEqual([{ id, path: link, name: 'link' }]);
    expect(await registry.register(join(dir, 'gone'))).not.toBe(await registry.register(join(dir, 'gone too')));
  });

  it('does not publish an entry if its file cannot be saved', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reviewer-registry-'));
    const registry = createRegistry(dir, vi.fn(async () => undefined));
    await mkdir(join(dir, 'registry.json'));
    await expect(registry.register(join(dir, 'repo'))).rejects.toThrow();
    expect(registry.list()).toEqual([]);
    expect(await readdir(dir)).toEqual(['registry.json']);
    expect(() => createRegistry(dir, vi.fn())).toThrow();
  });
});
