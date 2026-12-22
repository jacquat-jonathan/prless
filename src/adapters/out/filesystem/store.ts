import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import type { ReviewData, ReviewKey, ReviewStorage } from '../../../application/review';
import type { StoredReview } from '../../../application/history';
import { isNonemptyString, isRecord } from '../../../contracts/review-value';
import { decodeReview, encodeReview, ReviewStorageError } from './review-json';

type ReviewFiles = Pick<typeof fs, 'lstat' | 'mkdir' | 'readFile' | 'rename' | 'rm' | 'writeFile'>;

export function storeKey(key: ReviewKey): string {
  // Against a layer the diff differs from the one against HEAD, so its comments are kept apart.
  if (key.mode === 'uncommitted') return key.head ? `uncommitted:${key.head}` : 'uncommitted';
  // A stack layer is a fixed range of refs: its review does not depend on the branch checked out.
  if (key.head) return `range:${key.base ?? ''}:${key.head}`;
  return `branch:${key.branch ?? ''}:${key.base ?? ''}`;
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}

function ioError(operation: 'read' | 'write', cause: unknown): ReviewStorageError {
  const code = errorCode(cause);
  if (code === 'EACCES' || code === 'EPERM') {
    return new ReviewStorageError('review_access_denied', `Permission denied while trying to ${operation} the saved review.`, cause);
  }
  return new ReviewStorageError('review_io_error', `Could not ${operation} the saved review.`, cause);
}

/** The name a review is stored under. */
export function storedReviewId(repo: string, key: ReviewKey): string {
  return createHash('sha1').update(`${repo}|${storeKey(key)}`).digest('hex').slice(0, 20);
}

/** What a stored review is about. It is kept beside the review, whose own file does not say. */
type About = { repo: string; key: ReviewKey };

function decodeAbout(raw: string): About | undefined {
  const value: unknown = JSON.parse(raw);
  if (!isRecord(value) || !isNonemptyString(value.repo) || !isRecord(value.key)) return undefined;
  const { mode, base, head, branch } = value.key;
  const optional = [base, head, branch].every((ref) => ref === undefined || typeof ref === 'string');
  return (mode === 'uncommitted' || mode === 'branch') && optional ? value as About : undefined;
}

export function createStore(dataDir: string, files: ReviewFiles = fs): ReviewStorage & { list: () => Promise<StoredReview[]> } {
  const dir = join(dataDir, 'repos');
  const locks = new Map<string, Promise<void>>();

  const described = new Set<string>();

  const fileFor = (repo: string, key: ReviewKey) => join(dir, `${storedReviewId(repo, key)}.json`);

  /** Notes once what a review with comments is about. The history can do without it, so a failure costs nothing else. */
  async function describe(file: string, about: About) {
    if (described.has(file)) return;
    described.add(file);
    await files.writeFile(file.replace(/\.json$/, '.about.json'), JSON.stringify(about), { mode: 0o600 }).catch(() => described.delete(file));
  }

  async function read(file: string): Promise<ReviewData> {
    let raw: string;
    try {
      raw = await files.readFile(file, 'utf8');
    } catch (cause) {
      if (errorCode(cause) !== 'ENOENT') throw ioError('read', cause);

      // A dangling symlink also reports ENOENT when opened. Confirm that the review path itself is absent.
      try {
        await files.lstat(file);
      } catch (statError) {
        if (errorCode(statError) === 'ENOENT') return { comments: [], viewed: {} };
        throw ioError('read', statError);
      }
      throw ioError('read', cause);
    }
    return decodeReview(raw);
  }

  async function write(file: string, review: ReviewData): Promise<void> {
    const raw = encodeReview(review);
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await files.mkdir(dir, { recursive: true, mode: 0o700 });
      await files.writeFile(tmp, raw, { flag: 'wx', mode: 0o600 });
      await files.rename(tmp, file);
    } catch (cause) {
      await files.rm(tmp, { force: true }).catch(() => undefined);
      throw ioError('write', cause);
    }
  }

  return {
    async update<T>(
      repo: string, key: ReviewKey, change: (review: ReviewData) => { review: ReviewData; result: T },
    ): Promise<T> {
      const file = fileFor(repo, key);
      const run = (locks.get(file) ?? Promise.resolve()).then(async () => {
        const previous = await read(file);
        const { review, result } = change(previous);
        if (review !== previous) await write(file, review);
        if (review.comments.length) await describe(file, { repo, key });
        return result;
      });
      const done = run.then(() => undefined, () => undefined);
      locks.set(file, done);
      try {
        return await run;
      } finally {
        if (locks.get(file) === done) locks.delete(file);
      }
    },
    /** Every readable review that has comments, for the history. */
    async list() {
      const names = await fs.readdir(dir).catch((error: unknown) => {
        if (errorCode(error) === 'ENOENT') return [];
        throw ioError('read', error);
      });
      const found: StoredReview[] = [];
      for (const name of names) {
        const id = /^([a-f0-9]{20})\.about\.json$/.exec(name)?.[1];
        if (!id) continue;
        try {
          const about = decodeAbout(await fs.readFile(join(dir, name), 'utf8'));
          const file = join(dir, `${id}.json`);
          const { comments } = decodeReview(await fs.readFile(file, 'utf8'));
          if (about && comments.length) found.push({ id, ...about, comments, updatedAt: (await fs.stat(file)).mtime.toISOString() });
        } catch { /* unreadable, or deleted meanwhile: left out */ }
      }
      return found;
    },
  };
}
