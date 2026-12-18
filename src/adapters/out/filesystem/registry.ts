import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { RepoInfo, RepositoryRegistry } from '../../../application/review-model';
import { isNonemptyString, isRecord } from '../../../contracts/review-value';

export function createRegistry(dataDir: string, assertRepo: (path: string) => Promise<void>): RepositoryRegistry {
  const file = join(dataDir, 'registry.json');
  const repos = new Map<string, RepoInfo>();
  let saved: string | undefined;
  try {
    saved = readFileSync(file, 'utf8');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  if (saved !== undefined) {
    const entries: unknown = JSON.parse(saved);
    if (!Array.isArray(entries)) throw new Error('Saved repository registry has an invalid format.');
    for (const entry of entries as unknown[]) {
      if (!isRecord(entry) || !isNonemptyString(entry.id) || !isNonemptyString(entry.path)
        || !isNonemptyString(entry.name) || repos.has(entry.id)) {
        throw new Error('Saved repository registry has an invalid entry.');
      }
      repos.set(entry.id, { id: entry.id, path: entry.path, name: entry.name });
    }
  }

  return {
    list: () => [...repos.values()],
    get: (id: string) => repos.get(id),
    async register(path: string) {
      const fullPath = resolve(path);
      await assertRepo(fullPath);
      const id = createHash('sha1').update(fullPath).digest('hex').slice(0, 10);
      if (repos.has(id)) return id;
      const repo = { id, path: fullPath, name: basename(fullPath) || fullPath };
      const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
      mkdirSync(dataDir, { recursive: true });
      try {
        writeFileSync(tmp, JSON.stringify([...repos.values(), repo], null, 2), { flag: 'wx' });
        renameSync(tmp, file);
      } finally {
        rmSync(tmp, { force: true });
      }
      repos.set(id, repo);
      return id;
    },
  };
}
