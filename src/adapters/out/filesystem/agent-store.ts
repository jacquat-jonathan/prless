import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentReviewStorage } from '../../../application/agent-review';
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
  return {
    async load(id) {
      if (!/^[a-f0-9-]{36}$/.test(id)) return undefined;
      try {
        return decodeAgentReview(await readFile(join(directory, `${id}.json`), 'utf8'), id);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    },
    async save(review) {
      const stored = encodeAgentReview(review);
      decodeAgentReview(JSON.stringify(stored), review.id);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writePrivateFile(join(directory, `${review.id}.json`), stored);
    },
  };
}
