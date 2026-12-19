import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, type BigIntStats } from 'node:fs';
import { lstat, mkdir, readdir, readFile, readlink, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createDeflate, deflateSync } from 'node:zlib';
import { includesWorkingTree } from '../../../domain/agent-review';
import type { CompareTarget } from '../../../domain/types';
import { ReviewerError, run, type RunOptions } from './git';

/*
 * A snapshot is the tree of a working tree as it is on disk: HEAD's tracked files as they are now, plus
 * untracked files that are not ignored. It is built without writing anything into the reviewed repository.
 *
 * Git is only ever asked to read: HEAD's tree, the ignore rules, and a diff of two trees. Building the tree
 * with git plumbing would write into `.git` even with a private index and object directory: reading a split
 * index touches `.git/sharedindex.*`, and writing an object that already exists in an alternate refreshes the
 * modification time of that object or its pack in the reviewed repository. So blobs and trees are hashed and
 * written here, as loose objects in a store prless owns, and git reads the reviewed repository's objects
 * through GIT_ALTERNATE_OBJECT_DIRECTORIES.
 *
 * Files are hashed as they are on disk, without clean filters or end-of-line conversion, which could write
 * into the repository (git-lfs does). A repository relying on them can show a file first touched in a round
 * as wholly changed against its normalized base; files touched in both snapshots compare fairly.
 *
 * The repository's index is never read, so "tracked" means "in HEAD": a file staged as new and also ignored
 * is left out.
 */

/** Commands that read only; these keep git from starting a file-system monitor or any maintenance. */
const READ_ONLY = ['-c', 'core.fsmonitor=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];
/** In the store, never created: git reads it as an empty index instead of the repository's, whose shared
 *  index file a read would touch. `git diff-tree` reads the index for attributes. */
const NO_INDEX = 'index-never-written';
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** A file changed this close to the start of a snapshot may change again within the same timestamp. */
const RACY_NS = 2_000_000_000n;
const PARALLEL = 16;
const TREE_MODE = '40000';
const SUBMODULE_MODE = '160000';

type Algorithm = 'sha1' | 'sha256';
type Entry = { mode: string; oid: string };
type Base = { files: Map<string, Entry>; dirs: Set<string>; objects: Set<string> };
type Found = { path: string; stat: BigIntStats };
/** Size, modification and change times, inode and mode of a file, then its blob id. */
type StatCache = Record<string, string[]>;

/** Runs a reading command in `repo` with the store at `dir` standing in for the index. */
const git = (repo: string, dir: string, args: string[], okCodes?: number[], options: RunOptions = {}) =>
  run(repo, [...READ_ONLY, ...args], okCodes, { ...options, env: { GIT_INDEX_FILE: join(dir, NO_INDEX), ...options.env } });

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function objectFormat(repo: string, dir: string): Promise<Algorithm> {
  const format = (await git(repo, dir, ['config', '--get', 'extensions.objectformat'], [0, 1])).stdout.trim().toLowerCase();
  if (!format || format === 'sha1') return 'sha1';
  if (format === 'sha256') return 'sha256';
  throw new ReviewerError(`Unsupported object format ${format}`);
}

/** Whether the repository records the executable bit; when it does not, a file keeps its recorded mode. */
async function recordsFileMode(repo: string, dir: string): Promise<boolean> {
  return (await git(repo, dir, ['config', '--bool', '--get', 'core.filemode'], [0, 1])).stdout.trim() !== 'false';
}

/** HEAD's tree: every file with its mode and blob, every folder, and every object id it holds. */
async function readBase(repo: string, dir: string): Promise<Base> {
  const base: Base = { files: new Map(), dirs: new Set(), objects: new Set() };
  const tree = (await git(repo, dir, ['rev-parse', '--verify', '-q', 'HEAD^{tree}'], [0, 1])).stdout.trim();
  if (!tree) return base;
  base.objects.add(tree);
  for (const record of (await git(repo, dir, ['ls-tree', '-r', '-t', '-z', tree])).stdout.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const [mode, type, oid] = record.slice(0, tab).split(' ');
    const path = record.slice(tab + 1);
    base.objects.add(oid);
    if (type === 'tree') base.dirs.add(path);
    else base.files.set(path, { mode, oid });
  }
  return base;
}

/** The paths among `paths` that the repository's ignore rules exclude, read without the index. */
async function ignored(repo: string, dir: string, paths: string[]): Promise<Set<string>> {
  if (!paths.length) return new Set();
  const { stdout } = await git(repo, dir, ['check-ignore', '--no-index', '-z', '--stdin'], [0, 1], { input: paths.join('\0') + '\0' });
  return new Set(stdout.split('\0').filter(Boolean));
}

/** Files and symbolic links of the working tree that a snapshot holds, folder level by folder level.
 *  Inside an ignored folder only paths in HEAD count; untracked repositories and submodules are not entered. */
async function walk(repo: string, store: string, base: Base): Promise<Found[]> {
  const found: Found[] = [];
  let level = [{ dir: '', inIgnored: false }];
  while (level.length) {
    const candidates: { path: string; stat: BigIntStats; tracked: boolean; inIgnored: boolean }[] = [];
    const paths: { path: string; inIgnored: boolean }[] = [];
    for (const { dir, inIgnored } of level) {
      for (const name of await readdir(join(repo, dir))) {
        const path = dir ? `${dir}/${name}` : name;
        const tracked = base.files.has(path) || base.dirs.has(path);
        if (name === '.git' || (inIgnored && !tracked) || base.files.get(path)?.mode === SUBMODULE_MODE) continue;
        paths.push({ path, inIgnored });
      }
    }
    await mapLimit(paths, PARALLEL, async ({ path, inIgnored }) => {
      const stat = await lstat(join(repo, path), { bigint: true });
      if (stat.isDirectory() && !base.dirs.has(path) && (await exists(join(repo, path, '.git')))) return;
      const tracked = base.files.has(path) || base.dirs.has(path);
      if (stat.isDirectory() || stat.isFile() || stat.isSymbolicLink()) candidates.push({ path, stat, tracked, inIgnored });
    });
    const excluded = await ignored(repo, store, candidates.filter(c => !c.inIgnored && (c.stat.isDirectory() || !c.tracked)).map(c => c.path));
    const next: typeof level = [];
    for (const { path, stat, tracked, inIgnored } of candidates) {
      const isIgnored = inIgnored || excluded.has(path);
      if (!stat.isDirectory()) {
        if (tracked || !isIgnored) found.push({ path, stat });
      } else if (tracked || !isIgnored) {
        next.push({ dir: path, inIgnored: isIgnored });
      }
    }
    level = next;
  }
  return found;
}

const header = (type: string, size: number | bigint) => Buffer.from(`${type} ${size}\0`);
const objectPath = (objects: string, oid: string) => join(objects, oid.slice(0, 2), oid.slice(2));

/** Moves a finished temporary object into place, unless the object is already there. */
async function place(objects: string, oid: string, temporary: string) {
  const target = objectPath(objects, oid);
  if (await exists(target)) return;
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await rename(temporary, target);
}

async function writeObject(objects: string, algorithm: Algorithm, type: string, content: Buffer): Promise<string> {
  const data = Buffer.concat([header(type, content.length), content]);
  const oid = createHash(algorithm).update(data).digest('hex');
  if (await exists(objectPath(objects, oid))) return oid;
  const temporary = join(objects, `tmp-${randomUUID()}`);
  try {
    await writeFile(temporary, deflateSync(data), { flag: 'wx', mode: 0o600 });
    await place(objects, oid, temporary);
  } finally {
    await rm(temporary, { force: true });
  }
  return oid;
}

async function* blobStream(file: string, size: bigint, hash: ReturnType<typeof createHash>) {
  const head = header('blob', size);
  hash.update(head);
  yield head;
  let read = 0n;
  for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) {
    hash.update(chunk);
    read += BigInt(chunk.length);
    yield chunk;
  }
  if (read !== size) throw new ReviewerError(`${file} changed while it was read`);
}

/** The blob id of a file, read in chunks. */
async function hashFile(algorithm: Algorithm, file: string, size: bigint): Promise<string> {
  const hash = createHash(algorithm);
  // Reading the stream hashes it.
  const chunks = blobStream(file, size, hash);
  while (!(await chunks.next()).done) { /* hashed as read */ }
  return hash.digest('hex');
}

/** Writes a file as a blob and returns the id of what was written, which is what the file held at that moment. */
async function writeFileBlob(objects: string, algorithm: Algorithm, file: string, size: bigint): Promise<string> {
  const hash = createHash(algorithm);
  const temporary = join(objects, `tmp-${randomUUID()}`);
  try {
    await pipeline(blobStream(file, size, hash), createDeflate(), createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
    const oid = hash.digest('hex');
    await place(objects, oid, temporary);
    return oid;
  } finally {
    await rm(temporary, { force: true });
  }
}

const statKey = (stat: BigIntStats) => [stat.size, stat.mtimeNs, stat.ctimeNs, stat.ino, stat.mode].map(String);

async function readStatCache(path: string): Promise<StatCache> {
  try {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as StatCache;
  } catch {
    /* none yet, or unreadable: hash everything */
  }
  return {};
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

type Node = Map<string, Entry | Node>;

function treeOf(entries: Map<string, Entry>): Node {
  const root: Node = new Map();
  for (const [path, entry] of entries) {
    const parts = path.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      let child = node.get(part);
      if (!(child instanceof Map)) {
        child = new Map();
        node.set(part, child);
      }
      node = child;
    }
    node.set(parts.at(-1)!, entry);
  }
  return root;
}

/** Writes a tree and its subtrees in git's format and order; trees HEAD already has are not written again. */
async function writeTree(objects: string, algorithm: Algorithm, node: Node, known: Set<string>): Promise<string> {
  const items: { name: string; mode: string; oid: string }[] = [];
  for (const [name, value] of node) {
    items.push(value instanceof Map ? { name, mode: TREE_MODE, oid: await writeTree(objects, algorithm, value, known) } : { name, ...value });
  }
  // Git orders a folder as if its name ended with "/".
  const sortKey = (item: { name: string; mode: string }) => Buffer.from(item.mode === TREE_MODE ? `${item.name}/` : item.name);
  items.sort((a, b) => Buffer.compare(sortKey(a), sortKey(b)));
  const content = Buffer.concat(items.flatMap(item => [Buffer.from(`${item.mode} ${item.name}\0`), Buffer.from(item.oid, 'hex')]));
  const data = Buffer.concat([header('tree', content.length), content]);
  const oid = createHash(algorithm).update(data).digest('hex');
  return known.has(oid) ? oid : writeObject(objects, algorithm, 'tree', content);
}

/** Writes the tree of the working tree of `repo` into the store at `dir` and returns its id. Nothing is written
 *  into `repo`. A stat cache in `dir` spares hashing files unchanged since the store's previous snapshot. */
export async function snapshotWorkingTree(repo: string, dir: string): Promise<string> {
  const started = BigInt(Date.now()) * 1_000_000n;
  const objects = join(dir, 'objects');
  await mkdir(objects, { recursive: true, mode: 0o700 });
  const [algorithm, fileMode, base] = await Promise.all([objectFormat(repo, dir), recordsFileMode(repo, dir), readBase(repo, dir)]);
  const cachePath = join(dir, 'stat-cache.json');
  const cache = await readStatCache(cachePath);
  const nextCache: StatCache = {};
  const entries = new Map<string, Entry>();
  for (const [path, entry] of base.files) if (entry.mode === SUBMODULE_MODE) entries.set(path, entry);

  const found = await walk(repo, dir, base);
  await mapLimit(found, PARALLEL, async ({ path, stat }) => {
    const file = join(repo, path);
    if (stat.isSymbolicLink()) {
      entries.set(path, { mode: '120000', oid: await writeObject(objects, algorithm, 'blob', await readlink(file, { encoding: 'buffer' })) });
      return;
    }
    const recorded = base.files.get(path);
    const executable = fileMode ? (stat.mode & 0o100n) !== 0n : recorded?.mode === '100755';
    const mode = executable ? '100755' : '100644';
    const key = statKey(stat);
    const cached = cache[path];
    let oid = Array.isArray(cached) && cached.length === key.length + 1 && key.every((value, i) => cached[i] === value)
      ? cached[key.length] : await hashFile(algorithm, file, stat.size);
    if (!base.objects.has(oid) && !(await exists(objectPath(objects, oid)))) oid = await writeFileBlob(objects, algorithm, file, stat.size);
    entries.set(path, { mode, oid });
    if (stat.mtimeNs < started - RACY_NS && stat.ctimeNs < started - RACY_NS) nextCache[path] = [...key, oid];
  });

  const tree = await writeTree(objects, algorithm, treeOf(entries), base.objects);
  const temporary = `${cachePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(nextCache), { flag: 'wx', mode: 0o600 });
    await rename(temporary, cachePath);
  } finally {
    await rm(temporary, { force: true });
  }
  return tree;
}

/** The snapshot of what a target shows: the working tree, or for a commit range the tree of its head commit,
 *  which is already in the repository. */
export async function snapshotTarget(repo: string, dir: string, target: CompareTarget): Promise<string> {
  if (includesWorkingTree(target)) return snapshotWorkingTree(repo, dir);
  const head = target.head!;
  if (head.startsWith('-')) throw new ReviewerError('head must not start with "-"');
  return (await git(repo, dir, ['rev-parse', '--verify', '-q', `${head}^{tree}`])).stdout.trim();
}

/** A path list entry for GIT_ALTERNATE_OBJECT_DIRECTORIES; git reads a quoted entry C-style. */
function alternate(path: string): string {
  return path.includes(delimiter) || path.startsWith('"') ? `"${path.replace(/[\\"]/g, c => `\\${c}`)}"` : path;
}

/** The patch between two snapshots of the store at `dir`, read through the reviewed repository's objects. */
export async function diffSnapshots(repo: string, dir: string, from: string, to: string): Promise<string> {
  if (!OBJECT_ID.test(from) || !OBJECT_ID.test(to)) throw new ReviewerError('Invalid snapshot id');
  const objects = join(dir, 'objects');
  await mkdir(objects, { recursive: true, mode: 0o700 });
  const repoObjects = resolve(repo, (await git(repo, dir, ['rev-parse', '--git-path', 'objects'])).stdout.trim());
  const env = { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: alternate(repoObjects) };
  return (await git(repo, dir, ['diff-tree', '-r', '-M', '-p', '--no-color', '--no-ext-diff', '--no-textconv', from, to], [0], { env })).stdout;
}
