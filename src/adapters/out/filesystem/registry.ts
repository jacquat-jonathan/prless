import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { RepoInfo, RepositoryRegistry } from '../../../application/review-model';
import { isNonemptyString, isRecord } from '../../../contracts/review-value';

/** Keeps a registry that cannot be read under another name and starts an empty one: it only lists paths, which
 *  come back as repositories are opened again. */
function setAside(file: string, onCorrupt?: (kept: string) => void) {
  const kept = `${file}.corrupt-${Date.now()}`;
  renameSync(file, kept);
  onCorrupt?.(kept);
}

function decodeRegistry(saved: string): Map<string, RepoInfo> | undefined {
  const repos = new Map<string, RepoInfo>();
  let entries: unknown;
  try {
    entries = JSON.parse(saved);
  } catch {
    return undefined;
  }
  if (!Array.isArray(entries)) return undefined;
  for (const entry of entries as unknown[]) {
    if (!isRecord(entry) || !isNonemptyString(entry.id) || !isNonemptyString(entry.path)
      || !isNonemptyString(entry.name) || repos.has(entry.id)) return undefined;
    repos.set(entry.id, { id: entry.id, path: entry.path, name: entry.name });
  }
  return repos;
}

/** The folder a path leads to, or null when nothing is there. */
function folderAt(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** `locate` refuses a path that is not a repository and may answer with the checkout that holds it. */
export function createRegistry(
  dataDir: string, locate: (path: string) => Promise<string | void>, onCorrupt?: (kept: string) => void,
): RepositoryRegistry {
  const file = join(dataDir, 'registry.json');
  let repos = new Map<string, RepoInfo>();
  let saved: string | undefined;
  try {
    saved = readFileSync(file, 'utf8');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  if (saved !== undefined) {
    const decoded = decodeRegistry(saved);
    if (decoded) repos = decoded;
    else setAside(file, onCorrupt);
  }

  function save(entries: RepoInfo[]) {
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(tmp, JSON.stringify(entries, null, 2), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  return {
    // A repository moved or deleted since it was added is listed as missing, so it can be removed.
    list: () => [...repos.values()].map(repo => (existsSync(repo.path) ? repo : { ...repo, missing: true })),
    get: (id: string) => repos.get(id),
    async register(path: string) {
      const requested = resolve(path);
      const fullPath = (await locate(requested)) ?? requested;
      const id = createHash('sha1').update(fullPath).digest('hex').slice(0, 10);
      if (repos.has(id)) return id;
      // One folder reached by two paths, as through a symlink, is one repository: the path it was added by stays.
      const folder = folderAt(fullPath);
      const known = folder && [...repos.values()].find(repo => folderAt(repo.path) === folder);
      if (known) return known.id;
      const repo = { id, path: fullPath, name: basename(fullPath) || fullPath };
      save([...repos.values(), repo]);
      repos.set(id, repo);
      return id;
    },
    remove(id: string) {
      if (!repos.has(id)) return false;
      save([...repos.values()].filter(repo => repo.id !== id));
      return repos.delete(id);
    },
  };
}
