import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentReviewStorage } from '../../../application/agent-review';
import { AgentStorageError } from '../../../application/review-errors';
import type { ReviewSession } from '../../../domain/agent-review';
import { decodeAgentReview, encodeAgentReview } from './agent-json';

export async function writePrivateFile(path: string, data: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function createAgentReviewStorage(dataDir: string): AgentReviewStorage {
  const directory = join(dataDir, 'agent-reviews');
  async function load(id: string): Promise<ReviewSession | undefined> {
    if (!/^[a-f0-9-]{36}$/.test(id)) return undefined;
    try {
      return decodeAgentReview(await readFile(join(directory, `${id}.json`), 'utf8'), id);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const reduced = new Map<string, { version: string; value: unknown }>();
  return {
    load,
    async list() {
      let names: string[];
      try {
        names = await readdir(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      const found: ReviewSession[] = [];
      for (const name of names) {
        const id = /^([a-f0-9-]{36})\.json$/.exec(name)?.[1];
        // A corrupt file or one of an unsupported version is kept as it is and left out.
        const review = id && await load(id).catch((error: unknown) => {
          if (!(error instanceof AgentStorageError)) throw error;
        });
        if (review) found.push(review);
      }
      return found;
    },
    async summaries<T>(project: (review: ReviewSession) => T): Promise<T[]> {
      const names = await readdir(directory).catch(() => []);
      const found: T[] = [];
      for (const name of names) {
        const id = /^([a-f0-9-]{36})\.json$/.exec(name)?.[1];
        const about = id && await stat(join(directory, name)).catch(() => undefined);
        if (!id || !about) continue;
        const version = `${about.mtimeMs}:${about.size}:${about.ino}`;
        let entry = reduced.get(id);
        if (entry?.version !== version) {
          const review = await load(id).catch(() => undefined);
          entry = { version, value: review && project(review) };
          reduced.set(id, entry);
        }
        if (entry.value !== undefined) found.push(entry.value as T);
      }
      return found;
    },
    async save(review) {
      const stored = encodeAgentReview(review);
      decodeAgentReview(JSON.stringify(stored), review.id);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writePrivateFile(join(directory, `${review.id}.json`), stored);
    },
  };
}
